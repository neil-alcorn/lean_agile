const express = require("express");
const path = require("node:path");
const { execFile } = require("node:child_process");
const mammoth = require("mammoth");
const { createHostedAccess } = require("./lib/hosted-access");
const { createHostedState, hash, stateError } = require("./lib/hosted-state");
const { registerEditorSupport } = require("./lib/editor-support");

const {
  ROOT,
  isCatalogChapter,
  listChapters,
  readChapterPair,
  draftPathForChapterPath,
  writeChapter,
  writeDraftChapter,
} = require("./lib/book-files");
const {
  createReviewBlocks,
  createAlignedBlocks,
  applyEditedBlocks,
  parseMarkdownDocument,
  replaceDocumentBody,
} = require("./lib/review-logic");
const {
  readReviewSession,
  writeReviewSession,
  clearReviewSession,
} = require("./lib/review-sessions");

const app = express();
const port = process.env.PORT || 4173;
const host = "127.0.0.1";

if (![undefined, "local", "hosted"].includes(process.env.SANE_EDITOR_MODE)) {
  throw new Error("SANE_EDITOR_MODE must be local or hosted.");
}
const hosted = process.env.SANE_EDITOR_MODE === "hosted";
const hostedState = hosted ? createHostedState(process.env.SANE_EDITOR_DATA_DIR, ROOT) : null;
app.get("/api/health", (req, res, next) => {
  if (hosted && req.hostname !== host) return next();
  res.json({ ok: true });
});
if (hosted) {
  app.use(createHostedAccess({
    issuer: process.env.SANE_ACCESS_ISSUER,
    audience: process.env.SANE_ACCESS_AUDIENCE,
    origin: process.env.SANE_EDITOR_ORIGIN,
    author: process.env.SANE_AUTHOR_EMAIL,
    editors: (process.env.SANE_EDITOR_EMAILS ?? "").split(",").map(email => email.trim()).filter(Boolean),
  }));
}
registerEditorSupport(app, express, {
  hosted, dataDir: hosted ? process.env.SANE_EDITOR_DATA_DIR : undefined,
});
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/book-assets", express.static(path.join(ROOT, "book", "assets")));

function loadAssetCatalog() {
  const catalog = {};
  const read = (file) => {
    try {
      return JSON.parse(
        require("node:fs").readFileSync(path.join(ROOT, "book", "config", file), "utf8")
      );
    } catch {
      return {};
    }
  };
  const figures = read("figures.json");
  for (const [id, fig] of Object.entries(figures)) {
    catalog[id] = {
      src: `/book-assets/${(fig.path || "").replace("book/assets/", "")}`,
      caption: fig.caption || "",
      type: "figure",
    };
  }
  const assets = read("assets.json");
  for (const [id, asset] of Object.entries(assets)) {
    catalog[id] = {
      src: `/book-assets/${(asset.source_path || "").replace("book/assets/", "")}`,
      caption: asset.caption || "",
      type: asset.type || "asset",
    };
  }
  return catalog;
}

function requireChapter(readPath) {
  return (req, res, next) => {
    if (!isCatalogChapter(readPath(req))) {
      return res.status(400).json({ error: "Choose a chapter from the book catalog." });
    }
    next();
  };
}
const queryChapter = requireChapter(req => req.query.path);
const bodyChapter = requireChapter(req => req.body?.chapterPath);

function chapterFromSnapshot(snapshot) {
  const { chapterPath, sourceContent, draftContent, reviewSession, revision } = snapshot;
  return {
    path: chapterPath, sourcePath: chapterPath, draftPath: draftPathForChapterPath(chapterPath),
    sourceContent, draftContent, reviewSession, revision,
    sourceBody: parseMarkdownDocument(sourceContent).body,
    draftBody: parseMarkdownDocument(draftContent).body,
    sourceLastModified: snapshot.sourceLastModified,
    draftLastModified: snapshot.draftLastModified,
  };
}

function getChapter(chapterPath) {
  if (hostedState) return chapterFromSnapshot(hostedState.read(chapterPath));
  return { ...readChapterPair(chapterPath), reviewSession: readReviewSession(chapterPath) };
}

function reviewView(chapter) {
  const source = chapter.sourceBody.trim();
  const draft = chapter.draftBody.trim();
  return {
    chapterPath: chapter.path,
    draftPath: chapter.draftPath,
    sourceContent: chapter.sourceContent,
    draftContent: chapter.draftContent,
    sourceBody: chapter.sourceBody,
    draftBody: chapter.draftBody,
    reviewBlocks: createReviewBlocks(source, draft),
    alignedBlocks: createAlignedBlocks(source, draft),
    reviewSession: chapter.reviewSession,
    revision: chapter.revision,
    assets: loadAssetCatalog(),
  };
}

function chapterWrite(req, action, transform) {
  const { chapterPath, revision, requestId } = req.body;
  if (hostedState) {
    if (req.body.recoveryScope !== hostedState.recoveryScope(req.editorEmail)) {
      throw stateError(403, "account_scope_changed", "Reload the Editing Desk to continue with the authorized account.");
    }
    const fingerprint = hash([req.editorEmail, action, req.body]);
    const result = hostedState.write(chapterPath, { revision, requestId, fingerprint, action },
      snapshot => transform(chapterFromSnapshot(snapshot)));
    return {
      chapter: chapterFromSnapshot(result),
      receipt: { revision: result.revision, replayed: Boolean(result.replayed), appliedRevision: result.appliedRevision },
    };
  }
  const changes = transform(getChapter(chapterPath));
  if (changes.sourceContent !== undefined) writeChapter(chapterPath, changes.sourceContent);
  if (changes.draftContent !== undefined) writeDraftChapter(chapterPath, changes.draftContent);
  let sessionPath;
  if (changes.reviewSession === null) clearReviewSession(chapterPath);
  else if (changes.reviewSession) sessionPath = writeReviewSession(chapterPath, changes.reviewSession).sessionPath;
  return { chapter: getChapter(chapterPath), receipt: { sessionPath } };
}

function updatedSession(chapterPath, blocks) {
  return { chapterPath, savedAt: new Date().toISOString(), blocks };
}

function writeError(res, error) {
  if (!hostedState || error.status) {
    return res.status(error.status || 400).json({ error: error.message, code: error.code });
  }
  console.error("Hosted chapter operation failed:", error.code || error.name);
  return res.status(500).json({ error: "The chapter store is temporarily unavailable. Retry the same save." });
}

app.get("/api/editor-capabilities", (req, res) => {
  res.json({
    canPromote: !hosted || req.editorRole === "author",
    ...(hostedState && { hosted: true, recoveryScope: hostedState.recoveryScope(req.editorEmail) }),
  });
});

app.get("/api/chapters", (_req, res) => {
  try {
    res.json({ chapters: listChapters(hostedState?.read) });
  } catch (error) {
    return writeError(res, error);
  }
});

app.get("/api/chapter", queryChapter, (req, res) => {
  try {
    const chapterPath = req.query.path;
    res.json(getChapter(chapterPath));
  } catch (error) {
    writeError(res, error);
  }
});

app.post("/api/proposal/text", (req, res) => {
  const text = (req.body?.text || "").trim();
  if (!text) {
    return res.status(400).json({ error: "Proposal text is required." });
  }
  return res.json({
    sourceType: "pasted_text",
    text,
  });
});

app.post("/api/proposal/docx", async (req, res) => {
  try {
    const filename = req.body?.filename || "proposal.docx";
    const data = req.body?.data;
    if (!data) {
      return res.status(400).json({ error: "DOCX file data is required." });
    }

    const buffer = Buffer.from(data, "base64");
    const htmlResult = await mammoth.convertToHtml({ buffer });
    const textResult = await mammoth.extractRawText({ buffer });

    return res.json({
      sourceType: "docx_import",
      filename,
      html: htmlResult.value,
      text: textResult.value.trim(),
      messages: [...htmlResult.messages, ...textResult.messages],
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

app.post("/api/compare", bodyChapter, (req, res) => {
  try {
    const chapterPath = req.body?.chapterPath;
    if (!chapterPath) {
      return res.status(400).json({ error: "chapterPath is required." });
    }

    return res.json({
      ...reviewView(getChapter(chapterPath)),
      ...(hostedState && { recoveryScope: hostedState.recoveryScope(req.editorEmail) }),
    });
  } catch (error) {
    return writeError(res, error);
  }
});

function blocksForWrite(req) {
  const blocks = req.body.blocks || [];
  if (hostedState && (!Array.isArray(blocks) || blocks.some(block =>
    !block || typeof block.id !== "string" ||
    !["accepted", "pending", "rejected", "flagged", "needs_ai_revision"].includes(block.status) ||
    [block.note, block.editedText].some(text => text !== undefined && typeof text !== "string")
  ))) throw stateError(400, "invalid_review_blocks", "Save valid review blocks.");
  return blocks;
}

app.post("/api/apply-edits", bodyChapter, (req, res) => {
  try {
    const blocks = blocksForWrite(req);
    let changed = false;
    const { chapter, receipt } = chapterWrite(req, "Apply edits", current => {
      const result = applyEditedBlocks(current.draftBody.trim(), blocks);
      changed = result.changed;
      const remaining = blocks.map(block =>
        block.status === "accepted" && (block.editedText || "").trim()
          ? { ...block, editedText: "" }
          : block
      );
      return {
        ...(changed && { draftContent: replaceDocumentBody(current.draftContent, result.body) }),
        reviewSession: updatedSession(current.path, remaining),
      };
    });
    return res.json({ ok: true, changed, ...reviewView(chapter), ...receipt });
  } catch (error) {
    return writeError(res, error);
  }
});

app.post("/api/promote", bodyChapter, (req, res) => {
  try {
    const { chapter, receipt } = chapterWrite(req, "Promote Book Copy", current => {
      const changed = createAlignedBlocks(current.sourceBody.trim(), current.draftBody.trim()).filter(block => block.changed);
      const blocks = current.reviewSession?.blocks || [];
      const statuses = new Map(blocks.map(block => [block.id, block.status]));
      const unapproved = changed.filter(block => statuses.get(block.id) !== "accepted");
      if (unapproved.length) {
        throw stateError(409, "unapproved_blocks",
          unapproved.length + " block(s) are not accepted yet. Accept every block (or resolve flags) before promoting.");
      }
      const kept = blocks.filter(block => block.status === "flagged" || (block.note || "").trim());
      return {
        sourceContent: current.draftContent,
        reviewSession: kept.length ? updatedSession(current.path, kept) : null,
      };
    });
    return res.json({ ok: true, ...reviewView(chapter), ...receipt });
  } catch (error) {
    return writeError(res, error);
  }
});

app.get("/api/history", queryChapter, (req, res) => {
  const chapterPath = req.query.path;
  if (!chapterPath) {
    return res.status(400).json({ error: "path is required." });
  }
  if (hostedState) {
    try {
      const { receipts } = hostedState.read(chapterPath);
      return res.json({ chapterPath, entries: receipts.slice(-12).reverse().map(entry => ({
        hash: entry.revision.slice(0, 8), date: entry.savedAt, subject: entry.action,
      })) });
    } catch (error) {
      return writeError(res, error);
    }
  }
  const draftPath = chapterPath.replace("book/chapters/", "book/drafts/chapters/");
  execFile(
    "git",
    [
      "log",
      "-n",
      "12",
      "--date=format:%Y-%m-%d %H:%M",
      "--pretty=format:%h%x09%ad%x09%s",
      "--",
      chapterPath,
      draftPath,
    ],
    { cwd: ROOT },
    (error, stdout) => {
      if (error) {
        return res.status(500).json({ error: error.message });
      }
      const entries = stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [hash, date, ...subject] = line.split("\t");
          return { hash, date, subject: subject.join("\t") };
        });
      return res.json({ chapterPath, entries });
    }
  );
});

app.post("/api/review-session/save", bodyChapter, (req, res) => {
  try {
    const blocks = blocksForWrite(req);
    const { chapter, receipt } = chapterWrite(req, "Save review", current => ({
      reviewSession: updatedSession(current.path, blocks),
    }));
    return res.json({
      ok: true, chapterPath: chapter.path, reviewSession: chapter.reviewSession, ...receipt,
    });
  } catch (error) {
    return writeError(res, error);
  }
});

app.post("/api/review-session/clear", bodyChapter, (req, res) => {
  try {
    const { chapter, receipt } = chapterWrite(req, "Clear decisions", () => ({ reviewSession: null }));
    return res.json({ ok: true, chapterPath: chapter.path, ...receipt });
  } catch (error) {
    return writeError(res, error);
  }
});

const server = app.listen(port, host, () => {
  console.log(`Review app listening on http://${host}:${server.address().port}`);
});
