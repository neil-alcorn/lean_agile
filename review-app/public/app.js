const state = {
  chapters: [],
  selectedChapterPath: "",
  alignedBlocks: [],
  assets: {},
  session: { blocks: [] },
  openBlockId: "",
  saveTimer: null,
  hosted: false,
  recoveryScope: null,
  revision: null,
  recovery: null,
  sending: false,
  loading: false,
};

const els = {
  chapterList: document.getElementById("chapterList"),
  reloadChaptersBtn: document.getElementById("reloadChaptersBtn"),
  emptyState: document.getElementById("emptyState"),
  chapterView: document.getElementById("chapterView"),
  chapterTitle: document.getElementById("chapterTitle"),
  chapterStatus: document.getElementById("chapterStatus"),
  applyBtn: document.getElementById("applyBtn"),
  promoteBtn: document.getElementById("promoteBtn"),
  historyBtn: document.getElementById("historyBtn"),
  clearBtn: document.getElementById("clearBtn"),
  manuscriptBody: document.getElementById("manuscriptBody"),
  reviewSummary: document.getElementById("reviewSummary"),
  saveIndicator: document.getElementById("saveIndicator"),
  recoveryPanel: document.getElementById("recoveryPanel"),
  recoveryMessage: document.getElementById("recoveryMessage"),
  recoveryText: document.getElementById("recoveryText"),
  retrySaveBtn: document.getElementById("retrySaveBtn"),
  discardRecoveryBtn: document.getElementById("discardRecoveryBtn"),
  historyDrawer: document.getElementById("historyDrawer"),
  historyList: document.getElementById("historyList"),
  closeHistoryBtn: document.getElementById("closeHistoryBtn"),
};

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const payload = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || "Request failed"), { code: payload.code });
  }
  return payload;
}

function escapeHtml(value = "") {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function chapterLabel(chapter) {
  if (chapter.chapter === 0) return "Intro";
  if (chapter.slug === "epilogue") return "End";
  return String(chapter.chapter);
}

function shortTitle(chapter) {
  let title = chapter.title || "";
  title = title.replace(/^Chapter\s+\d+:\s*/i, "");
  return title;
}

function peekSessionBlock(blockId) {
  const found = (state.session.blocks || []).find((block) => block.id === blockId);
  if (found && found.status === "needs_ai_revision") found.status = "flagged";
  return found || null;
}

function getSessionBlock(blockId) {
  const found = peekSessionBlock(blockId);
  if (found) return found;
  const fresh = { id: blockId, status: "pending", note: "", editedText: "" };
  state.session.blocks.push(fresh);
  return fresh;
}

function hasAnnotation(sessionBlock) {
  if (!sessionBlock) return false;
  return (
    (sessionBlock.status && sessionBlock.status !== "pending") ||
    (sessionBlock.note || "").trim() !== "" ||
    (sessionBlock.editedText || "").trim() !== ""
  );
}

function changedBlocks() {
  return (state.alignedBlocks || []).filter((b) => b.changed);
}

/* ---------------------------------------------------------- autosave ---- */

const saveRoute = "/api/review-session/save";
const recoveryKey = chapter => `sane-review-recovery:${state.recoveryScope}:${chapter}`;

function draftBlocks() {
  return structuredClone((state.session.blocks || []).filter(hasAnnotation));
}

function persistRecovery() {
  try {
    const key = recoveryKey(state.selectedChapterPath);
    if (state.recovery) sessionStorage.setItem(key, JSON.stringify(state.recovery));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function showRecovery(message) {
  els.recoveryPanel.hidden = false;
  els.recoveryMessage.textContent = message;
  els.retrySaveBtn.hidden = state.recovery.conflict;
  els.recoveryText.value = state.recovery.blocks.map(block =>
    [block.id, block.status, block.note, block.editedText].filter(Boolean).join("\n")
  ).join("\n\n");
  els.manuscriptBody.inert = Boolean(state.recovery.conflict || state.recovery.baseRevision !== state.revision);
}

function restoreRecovery() {
  els.recoveryPanel.hidden = true;
  els.manuscriptBody.inert = false;
  state.recovery = null;
  try {
    state.recovery = JSON.parse(sessionStorage.getItem(recoveryKey(state.selectedChapterPath)) || "null");
  } catch { return; }
  const recovery = state.recovery;
  if (!recovery) return;
  if (recovery.baseRevision === state.revision && !recovery.conflict) {
    state.session = { ...state.session, blocks: recovery.blocks };
    renderManuscript();
  } else if (!recovery.pending) {
    recovery.conflict = true;
  }
  showRecovery(recovery.conflict
    ? "A newer review exists. Copy your unsent changes before opening the latest version."
    : "Review changes are available for recovery. Retry to check whether the last save reached the server.");
}

async function writeHosted(route, fields = {}) {
  if (state.sending || state.loading || !state.revision || state.recovery?.conflict) return;
  const recovery = state.recovery ??= { baseRevision: state.revision, blocks: draftBlocks() };
  if (recovery.pending && recovery.pending.route !== route) {
    showRecovery("Retry the previous save before starting another action.");
    return;
  }
  const operation = recovery.pending ??= {
    route,
    body: {
      chapterPath: state.selectedChapterPath, revision: state.revision, requestId: crypto.randomUUID(),
      recoveryScope: state.recoveryScope, ...fields,
    },
    blocks: draftBlocks(),
  };
  persistRecovery();
  state.sending = true;
  els.retrySaveBtn.disabled = true;
  if (route !== saveRoute) els.manuscriptBody.inert = true;
  els.saveIndicator.textContent = "Saving…";
  els.saveIndicator.classList.remove("saved");
  try {
    const result = await api(operation.route, {
      method: "POST", body: JSON.stringify(operation.body), signal: AbortSignal.timeout(10000),
    });
    const editedMeanwhile = JSON.stringify(operation.blocks) !== JSON.stringify(recovery.blocks);
    recovery.pending = null;
    const laterSave = result.replayed && result.appliedRevision !== result.revision;
    if (laterSave && editedMeanwhile) {
      recovery.conflict = true;
      persistRecovery();
      showRecovery("The earlier save succeeded. A newer review also exists. Copy your remaining changes before opening the latest version.");
      els.saveIndicator.textContent = "Earlier save confirmed";
      return;
    }

    const restoredDifferentView = recovery.baseRevision !== state.revision || laterSave;
    state.revision = result.revision;
    if (route === saveRoute && !restoredDifferentView) {
      if (!editedMeanwhile) state.session = result.reviewSession;
    } else if (result.alignedBlocks) {
      state.openBlockId = "";
      applyCompareResult(result);
    } else if (!restoredDifferentView) {
      state.session = { chapterPath: state.selectedChapterPath, blocks: [] };
      state.openBlockId = "";
      renderManuscript();
    }
    if (editedMeanwhile) {
      recovery.baseRevision = state.revision;
      persistRecovery();
      clearTimeout(state.saveTimer);
      state.saveTimer = setTimeout(saveSession, 0);
    } else {
      state.recovery = null;
      persistRecovery();
    }
    let reloadFailed = false;
    if (restoredDifferentView && !result.alignedBlocks) {
      try {
        await loadSelectedChapter();
      } catch {
        reloadFailed = true;
      }
    }
    els.recoveryPanel.hidden = true;
    els.saveIndicator.textContent = editedMeanwhile ? "Saving…" : result.replayed ? "Previous save confirmed" : "Saved";
    els.saveIndicator.classList.toggle("saved", !editedMeanwhile);
    if (reloadFailed) {
      els.chapterStatus.textContent = "The save succeeded. Reload the chapter to see the latest review.";
      state.revision = null;
      return;
    }
    if (route === "/api/promote") els.chapterStatus.textContent = "Book Copy now matches the Edit Copy.";
    if (route === "/api/apply-edits") els.chapterStatus.textContent = result.changed ? "Your wording is now in the Edit Copy." : "Decisions saved.";
    if (route === "/api/review-session/clear") els.chapterStatus.textContent = "Decisions cleared.";
  } catch (error) {
    state.recovery = recovery;
    if (error.code === "account_scope_changed") {
      state.recovery = null;
      state.revision = null;
      state.session = { blocks: [] };
      state.alignedBlocks = [];
      renderManuscript();
      els.recoveryPanel.hidden = true;
      els.saveIndicator.textContent = error.message;
      return;
    }
    if (error.code === "revision_conflict" || error.code === "request_id_conflict") {
      recovery.pending = null;
      recovery.conflict = true;
    } else if (["unapproved_blocks", "invalid_review_blocks"].includes(error.code)) {
      recovery.pending = null;
    }
    const kept = persistRecovery()
      ? "Your unsent changes are available in this tab."
      : "Your unsent changes are in this view. Keep this tab open.";
    showRecovery(`${error.message.replace(/\.*$/, ".")} ${kept}`);
    els.saveIndicator.textContent = recovery.conflict ? "Review conflict" : "Save not confirmed";
  } finally {
    state.sending = false;
    els.retrySaveBtn.disabled = false;
    if (!state.recovery?.conflict && (!state.recovery || state.recovery.baseRevision === state.revision)) els.manuscriptBody.inert = false;
  }
}

function scheduleSave() {
  if (state.hosted) {
    const recovery = state.recovery ??= { baseRevision: state.revision };
    recovery.blocks = draftBlocks();
    persistRecovery();
    if (recovery.conflict || recovery.pending || state.sending) return;
  }
  els.saveIndicator.textContent = "Saving…";
  els.saveIndicator.classList.remove("saved");
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveSession, 700);
}

async function saveSession() {
  if (!state.selectedChapterPath) return;
  if (state.hosted) return writeHosted(saveRoute, { blocks: draftBlocks() });
  try {
    const result = await api("/api/review-session/save", {
      method: "POST",
      body: JSON.stringify({
        chapterPath: state.selectedChapterPath,
        blocks: (state.session.blocks || []).filter(hasAnnotation),
      }),
    });
    state.session = result.reviewSession;
    const time = new Date(result.reviewSession.savedAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    els.saveIndicator.textContent = `Saved ${time}`;
    els.saveIndicator.classList.add("saved");
  } catch (error) {
    els.saveIndicator.textContent = `Save failed: ${error.message}`;
    els.saveIndicator.classList.remove("saved");
  }
}

/* ---------------------------------------------------------- chapters ---- */

function renderChapterList() {
  els.chapterList.innerHTML = "";
  state.chapters.forEach((chapter) => {
    const button = document.createElement("button");
    button.className = `chapter-item${
      state.selectedChapterPath === chapter.path ? " active" : ""
    }`;
    button.innerHTML = `
      <span class="chapter-no">${escapeHtml(chapterLabel(chapter))}</span>
      <span class="chapter-name">${escapeHtml(shortTitle(chapter))}</span>
    `;
    button.addEventListener("click", async () => {
      if (state.hosted && (state.sending || state.loading)) return;
      const previousChapter = state.selectedChapterPath;
      state.selectedChapterPath = chapter.path;
      state.openBlockId = "";
      closeHistory();
      try {
        await loadSelectedChapter();
      } catch (error) {
        state.selectedChapterPath = previousChapter;
        els.saveIndicator.textContent = `Could not open chapter: ${error.message}`;
        return;
      }
      renderChapterList();
      const selected = els.chapterList.querySelector(".active");
      if (window.matchMedia("(max-width: 1000px)").matches) {
        const title = document.getElementById("chapterTitle");
        title.tabIndex = -1;
        title.scrollIntoView({ block: "start" });
        title.focus({ preventScroll: true });
      } else {
        selected?.focus({ preventScroll: true });
        window.scrollTo({ top: 0 });
      }
    });
    els.chapterList.appendChild(button);
  });
}

async function loadChapters() {
  const capabilities = await api("/api/editor-capabilities");
  state.hosted = Boolean(capabilities.hosted);
  state.recoveryScope = capabilities.recoveryScope ?? null;
  els.promoteBtn.hidden = !capabilities.canPromote;
  const result = await api("/api/chapters");
  state.chapters = result.chapters;
  renderChapterList();
}

async function loadSelectedChapter() {
  if (!state.selectedChapterPath) return;
  if (state.hosted) {
    clearTimeout(state.saveTimer);
    state.loading = true;
  }
  try {
    const result = await api("/api/compare", {
      method: "POST",
      body: JSON.stringify({ chapterPath: state.selectedChapterPath }),
    });
    if (result.recoveryScope) state.recoveryScope = result.recoveryScope;
    applyCompareResult(result);
    const chapter = state.chapters.find((c) => c.path === state.selectedChapterPath);
    els.chapterTitle.textContent = chapter ? shortTitle(chapter) : "";
    els.emptyState.hidden = true;
    els.chapterView.hidden = false;
    els.saveIndicator.textContent = "";
    if (state.hosted) restoreRecovery();
  } finally {
    state.loading = false;
  }
}

function applyCompareResult(result) {
  state.revision = result.revision ?? null;
  state.alignedBlocks = result.alignedBlocks || [];
  state.assets = result.assets || state.assets || {};
  if (result.reviewSession) {
    state.session = result.reviewSession;
  } else {
    state.session = { chapterPath: state.selectedChapterPath, blocks: [] };
  }
  els.chapterStatus.textContent = "";
  renderManuscript();
}

/* ------------------------------------------------------------ figures ---- */

const VISUAL_RE = /<!--\s*VISUAL:\s*[\w.-]+\s*\|\s*id:([\w.-]+)[\s\S]*?-->/g;
const FIGURE_SLOT_RE = /<!--\s*FIGURE_SLOT:\s*([\w.-]+)\s*-->/g;
const EDITORIAL_RE = /<!--\s*EDITORIAL_NOTE:\s*([\s\S]*?)-->/g;

function figureHtml(assetId) {
  const asset = state.assets[assetId];
  if (!asset || !asset.src) {
    return `<span class="figure-missing">[figure &ldquo;${escapeHtml(assetId)}&rdquo; is not registered yet]</span>`;
  }
  return `
    <span class="figure-embed">
      <img src="${escapeHtml(asset.src)}" alt="${escapeHtml(asset.caption || assetId)}" loading="lazy" />
      <span class="figure-caption">${escapeHtml(asset.caption || "")}</span>
      <span class="figure-id">${escapeHtml(assetId)}</span>
    </span>`;
}

function decorateCellHtml(escapedOrDiffHtml, rawText) {
  let html = escapedOrDiffHtml;
  html = html.replaceAll(
    /&lt;!--\s*(?:VISUAL|FIGURE_SLOT):[\s\S]*?--&gt;/g,
    ""
  );
  html = html.replaceAll(
    /&lt;!--\s*EDITORIAL_NOTE:\s*([\s\S]*?)--&gt;/g,
    '<span class="editorial-note">Editorial note: $1</span>'
  );
  const figures = [];
  for (const match of rawText.matchAll(VISUAL_RE)) figures.push(match[1]);
  for (const match of rawText.matchAll(FIGURE_SLOT_RE)) figures.push(match[1]);
  for (const id of figures) {
    html += figureHtml(id);
  }
  return html;
}

/* --------------------------------------------------------- manuscript ---- */

const STATUS_LABELS = {
  pending: "Pending",
  accepted: "Accepted",
  flagged: "Flagged",
};

function renderManuscript() {
  els.manuscriptBody.innerHTML = "";
  const blocks = state.alignedBlocks || [];
  const changed = changedBlocks();
  let changeNumber = 0;

  blocks.forEach((block) => {
    const sessionBlock = peekSessionBlock(block.id);
    const annotated = hasAnnotation(sessionBlock);
    const status = sessionBlock?.status || "pending";
    const isOpen = state.openBlockId === block.id;

    let rowClass;
    let tag = "";
    if (block.changed) {
      changeNumber += 1;
      rowClass = `ms-row changed status-${status}`;
      tag = `<span class="change-tag chip-${status}">${changeNumber}. ${STATUS_LABELS[status]}</span>`;
    } else if (annotated) {
      rowClass = `ms-row same annotated status-${status}`;
      const label = status === "flagged" ? "Flagged" : status === "accepted" ? "Edited" : "Note";
      tag = `<span class="change-tag chip-${status === "pending" ? "note" : status}">${label}</span>`;
    } else {
      rowClass = "ms-row same quiet";
    }
    if (isOpen) rowClass += " open";

    const row = document.createElement("div");
    row.className = rowClass;

    const pair = document.createElement("div");
    pair.className = `ms-pair${block.changed ? "" : " single"}`;
    pair.tabIndex = 0;
    pair.id = `pair-${block.id}`;
    pair.setAttribute("role", "button");
    pair.setAttribute("aria-expanded", String(isOpen));
    pair.title = isOpen
      ? "Click to close the editor"
      : block.changed
        ? "Click to edit this change"
        : "Click to comment or edit this paragraph";

    const leftHtml = block.changed
      ? block.currentHtml || "<span class='ghost'>not in Book Copy</span>"
      : escapeHtml(block.currentText);
    const rightHtml = block.changed
      ? block.editHtml || "<span class='ghost'>removed in Edit Copy</span>"
      : escapeHtml(block.proposedText);

    pair.innerHTML = block.changed
      ? `
        <div class="ms-cell"><span class="mobile-copy-label">Book Copy</span>${decorateCellHtml(leftHtml, block.currentText || "")}</div>
        <div class="ms-cell"><span class="mobile-copy-label">Edit Copy</span>${decorateCellHtml(rightHtml, block.proposedText || "")}</div>
        ${tag}
      `
      : `
        <div class="ms-cell ms-cell-single">${decorateCellHtml(rightHtml, block.proposedText || "")}</div>
        ${tag}
      `;
    function toggleEditor() {
      state.openBlockId = isOpen ? "" : block.id;
      renderManuscript();
      if (!isOpen) {
        const opened = document.getElementById(`editor-${block.id}`);
        opened?.scrollIntoView({ block: "nearest" });
        opened?.querySelector("textarea")?.focus();
      } else {
        document.getElementById(pair.id)?.focus();
      }
    }
    pair.addEventListener("click", toggleEditor);
    pair.addEventListener("keydown", event => {
      if (event.target === pair && ["Enter", " "].includes(event.key)) {
        event.preventDefault();
        toggleEditor();
      }
    });
    row.appendChild(pair);

    if (isOpen) {
      const editor = buildEditor(block, sessionBlock || getSessionBlock(block.id));
      editor.addEventListener("keydown", event => {
        if (event.key === "Escape") toggleEditor();
      });
      row.appendChild(editor);
    }

    els.manuscriptBody.appendChild(row);
  });

  updateSummary(changed);
  updateToolbar(changed);
}

function buildEditor(block, sessionBlock) {
  const editor = document.createElement("div");
  editor.className = "ms-editor";
  editor.id = `editor-${block.id}`;
  editor.innerHTML = `
    <label class="field">
      <span>Your wording <span class="muted">(starts from the Edit Copy)</span></span>
      <textarea data-role="editedText" rows="5">${escapeHtml(
        sessionBlock.editedText || block.proposedText || ""
      )}</textarea>
    </label>
    <div class="editor-foot">
      <div class="decision-group">
        <button data-action="accepted" class="accept-btn${
          sessionBlock.status === "accepted" ? " selected" : ""
        }">Accept</button>
        <button data-action="flagged" class="flag-btn${
          sessionBlock.status === "flagged" ? " selected" : ""
        }">Flag for review</button>
      </div>
      <label class="field note-field">
        <span class="muted">Note (for the AI pass, reasons, or delete requests)</span>
        <textarea data-role="note" rows="1">${escapeHtml(sessionBlock.note || "")}</textarea>
      </label>
    </div>
  `;

  editor.addEventListener("click", (event) => event.stopPropagation());

  editor.querySelectorAll("button[data-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const sb = getSessionBlock(block.id);
      sb.status = sb.status === button.dataset.action ? "pending" : button.dataset.action;
      const textarea = editor.querySelector('[data-role="editedText"]');
      if (
        sb.status === "accepted" &&
        textarea.value.trim() !== (block.proposedText || "").trim()
      ) {
        sb.editedText = textarea.value;
      }
      if (sb.status === "accepted") {
        state.openBlockId = "";
      }
      scheduleSave();
      renderManuscript();
    });
  });

  editor.querySelector('[data-role="editedText"]').addEventListener("input", (event) => {
    getSessionBlock(block.id).editedText = event.target.value;
    scheduleSave();
  });

  editor.querySelector('[data-role="note"]').addEventListener("input", (event) => {
    getSessionBlock(block.id).note = event.target.value;
    scheduleSave();
  });

  return editor;
}

function updateSummary(changed) {
  const changedIds = new Set(changed.map((b) => b.id));
  let sameNotes = 0;
  for (const sb of state.session.blocks || []) {
    if (!changedIds.has(sb.id) && hasAnnotation(sb)) sameNotes += 1;
  }
  const notesSuffix = sameNotes
    ? ` · ${sameNotes} note${sameNotes === 1 ? "" : "s"} on matching text`
    : "";

  if (!changed.length) {
    els.reviewSummary.textContent = `Book Copy and Edit Copy match — nothing to review.${notesSuffix}`;
    return;
  }
  let accepted = 0;
  let flagged = 0;
  for (const block of changed) {
    const sb = peekSessionBlock(block.id);
    if (sb?.status === "accepted") accepted += 1;
    if (sb?.status === "flagged") flagged += 1;
  }
  const pending = changed.length - accepted - flagged;
  els.reviewSummary.textContent = `${changed.length} changes · ${accepted} accepted · ${flagged} flagged · ${pending} pending${notesSuffix}`;
}

function updateToolbar(changed) {
  const allAccepted =
    changed.length > 0 &&
    changed.every((b) => peekSessionBlock(b.id)?.status === "accepted");
  els.promoteBtn.disabled = !allAccepted;
  els.promoteBtn.title = allAccepted
    ? "Copy the Edit Copy over the Book Copy."
    : changed.length === 0
      ? "Nothing to promote — the copies already match."
      : "Accept every change first.";
  els.applyBtn.disabled = changed.length === 0;
}

/* ------------------------------------------------------------ actions ---- */

async function applyEdits() {
  if (!state.selectedChapterPath) return;
  clearTimeout(state.saveTimer);
  if (state.hosted) return writeHosted("/api/apply-edits", { blocks: draftBlocks() });
  try {
    const result = await api("/api/apply-edits", {
      method: "POST",
      body: JSON.stringify({
        chapterPath: state.selectedChapterPath,
        blocks: state.session.blocks || [],
      }),
    });
    state.openBlockId = "";
    applyCompareResult(result);
    els.chapterStatus.textContent = result.changed
      ? "Your wording is now in the Edit Copy."
      : "No wording changes to apply — decisions saved.";
  } catch (error) {
    els.chapterStatus.textContent = `Apply failed: ${error.message}`;
  }
}

async function promoteChapter() {
  if (!state.selectedChapterPath) return;
  const ok = window.confirm(
    "Promote this chapter?\n\nThe Edit Copy will replace the Book Copy. This is the final step for the chapter."
  );
  if (!ok) return;
  if (state.hosted) {
    clearTimeout(state.saveTimer);
    if (state.recovery && !state.recovery.pending) await saveSession();
    if (state.recovery) return;
    return writeHosted("/api/promote");
  }
  try {
    const result = await api("/api/promote", {
      method: "POST",
      body: JSON.stringify({ chapterPath: state.selectedChapterPath }),
    });
    state.openBlockId = "";
    applyCompareResult(result);
    els.chapterStatus.textContent = "Promoted. Book Copy now matches the Edit Copy.";
    await loadChapters();
  } catch (error) {
    els.chapterStatus.textContent = `Promote blocked: ${error.message}`;
  }
}

async function clearDecisions() {
  if (!state.selectedChapterPath) return;
  const ok = window.confirm("Clear all decisions and notes for this chapter?");
  if (!ok) return;
  if (state.hosted) {
    clearTimeout(state.saveTimer);
    return writeHosted("/api/review-session/clear");
  }
  await api("/api/review-session/clear", {
    method: "POST",
    body: JSON.stringify({ chapterPath: state.selectedChapterPath }),
  });
  state.session = { chapterPath: state.selectedChapterPath, blocks: [] };
  state.openBlockId = "";
  renderManuscript();
  els.chapterStatus.textContent = "Decisions cleared.";
}

/* ------------------------------------------------------------ history ---- */

async function openHistory() {
  if (!state.selectedChapterPath) return;
  try {
    const result = await api(
      `/api/history?path=${encodeURIComponent(state.selectedChapterPath)}`
    );
    els.historyList.innerHTML = "";
    if (!result.entries.length) {
      els.historyList.innerHTML = "<li class='muted'>No saved versions yet.</li>";
    }
    result.entries.forEach((entry) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <span class="history-date">${escapeHtml(entry.date)}</span>
        <span class="history-subject">${escapeHtml(entry.subject)}</span>
        <span class="history-hash">${escapeHtml(entry.hash)}</span>
      `;
      els.historyList.appendChild(li);
    });
    els.historyDrawer.hidden = false;
  } catch (error) {
    els.chapterStatus.textContent = `History unavailable: ${error.message}`;
  }
}

function closeHistory() {
  els.historyDrawer.hidden = true;
}

/* -------------------------------------------------------------- wiring ---- */

els.reloadChaptersBtn.addEventListener("click", async () => {
  if (state.hosted && (state.sending || state.loading)) return;
  await loadChapters();
  if (state.selectedChapterPath) {
    await loadSelectedChapter();
  }
});
els.applyBtn.addEventListener("click", applyEdits);
els.promoteBtn.addEventListener("click", promoteChapter);
els.historyBtn.addEventListener("click", openHistory);
els.closeHistoryBtn.addEventListener("click", closeHistory);
els.clearBtn.addEventListener("click", clearDecisions);
els.retrySaveBtn.addEventListener("click", () => {
  if (state.recovery?.pending) return writeHosted(state.recovery.pending.route);
  return saveSession();
});
els.discardRecoveryBtn.addEventListener("click", async () => {
  if (state.sending || !window.confirm("Discard the unsent changes in this tab and reopen the latest saved review?")) return;
  state.recovery = null;
  persistRecovery();
  await loadSelectedChapter();
});
window.addEventListener("online", () => {
  const recovery = state.recovery;
  if (recovery && !recovery.conflict && (!recovery.pending || recovery.pending.route === saveRoute)) saveSession();
});

loadChapters().catch((error) => {
  els.emptyState.innerHTML = `<p class="muted">Could not load chapters: ${escapeHtml(
    error.message
  )}</p>`;
});
