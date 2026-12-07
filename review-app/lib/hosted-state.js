const fs = require("node:fs");
const path = require("node:path");
const { createHash, createHmac, randomBytes, randomUUID } = require("node:crypto");
const { draftPathForChapterPath } = require("./book-files");

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function stateError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function readOptional(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function replaceSnapshot(file, snapshot) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(snapshot), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
    if (process.platform !== "win32") {
      const directory = fs.openSync(path.dirname(file), "r");
      try {
        fs.fsyncSync(directory);
      } finally {
        fs.closeSync(directory);
      }
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function createHostedState(dataDir, excludedRoot) {
  if (!dataDir || !path.isAbsolute(dataDir)) throw new Error("Hosted mode requires an absolute SANE_EDITOR_DATA_DIR.");
  const root = fs.realpathSync(dataDir);
  if (excludedRoot) {
    const checkout = fs.realpathSync(excludedRoot);
    const contains = (parent, child) => {
      const relative = path.relative(parent, child);
      return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    };
    if (contains(checkout, root) || contains(root, checkout)) {
      throw new Error("The hosted state directory must be outside the application checkout.");
    }
  }
  const directory = fs.statSync(root);
  if (!directory.isDirectory() || (process.platform !== "win32" && (directory.mode & 0o077))) {
    throw new Error("The hosted state directory must be private to the service account.");
  }
  const snapshots = path.join(root, "chapter-state");
  fs.mkdirSync(snapshots, { recursive: true, mode: 0o700 });
  const snapshotDirectory = fs.lstatSync(snapshots);
  if (!snapshotDirectory.isDirectory() || snapshotDirectory.isSymbolicLink() ||
      (process.platform !== "win32" && (snapshotDirectory.mode & 0o077))) {
    throw new Error("The chapter snapshot directory must be private to the service account.");
  }
  const secretFile = path.join(snapshots, "recovery-scope.key");
  let secret = JSON.parse(readOptional(secretFile) ?? "null");
  if (secret === null) {
    secret = randomBytes(32).toString("hex");
    replaceSnapshot(secretFile, secret);
  }
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret)) throw new Error("Invalid recovery scope key.");

  function recoveryScope(email) {
    return createHmac("sha256", Buffer.from(secret, "hex")).update(email).digest("hex");
  }

  function fileFor(chapterPath) {
    return path.join(snapshots, `${hash(chapterPath)}.json`);
  }

  function read(chapterPath) {
    const saved = readOptional(fileFor(chapterPath));
    if (saved !== null) {
      const snapshot = JSON.parse(saved);
      if (snapshot.chapterPath !== chapterPath || typeof snapshot.sourceContent !== "string" ||
          typeof snapshot.draftContent !== "string" || !Array.isArray(snapshot.receipts) ||
          !/^[a-f0-9]{64}$/.test(snapshot.revision)) {
        throw new Error("Invalid hosted chapter snapshot.");
      }
      return snapshot;
    }

    const draftPath = draftPathForChapterPath(chapterPath);
    const source = path.resolve(root, chapterPath);
    const draft = path.resolve(root, draftPath);
    if (!source.startsWith(root + path.sep) || !draft.startsWith(root + path.sep)) {
      throw new Error("The chapter is outside the hosted data directory.");
    }
    const original = fs.readFileSync(source, "utf8");
    const workingCopy = readOptional(draft);
    const sessionName = `${chapterPath.replaceAll("/", "__")}.json`;
    const session = readOptional(path.join(root, "review-app", "sessions", sessionName));
    const initial = {
      chapterPath,
      sourceContent: original,
      draftContent: workingCopy ?? original,
      reviewSession: JSON.parse(session ?? "null"),
      sourceLastModified: fs.statSync(source).mtime.toISOString(),
      draftLastModified: workingCopy === null ? null : fs.statSync(draft).mtime.toISOString(),
      receipts: [],
    };
    return { ...initial, revision: hash(initial) };
  }

  // The single hosted Node process is the only writer. These synchronous operations
  // compare and replace the whole chapter without an async gap or intermediate state.
  function write(chapterPath, receipt, change) {
    if (typeof receipt.revision !== "string" || !/^[a-f0-9]{64}$/.test(receipt.revision)) {
      throw stateError(428, "revision_required", "Load the chapter before saving changes.");
    }
    if (typeof receipt.requestId !== "string" || !/^[\w-]{16,96}$/.test(receipt.requestId)) {
      throw stateError(400, "request_id_required", "A save identifier is required.");
    }
    const current = read(chapterPath);
    const previous = current.receipts.find(entry => entry.requestId === receipt.requestId);
    if (previous) {
      if (previous.fingerprint !== receipt.fingerprint) {
        throw stateError(409, "request_id_conflict", "This save identifier was already used for another change.");
      }
      return { ...current, replayed: true, appliedRevision: previous.revision };
    }
    if (receipt.revision !== current.revision) {
      throw stateError(409, "revision_conflict", "This chapter changed since you opened it.");
    }
    const updates = typeof change === "function" ? change(current) : change;
    const now = new Date().toISOString();
    const next = {
      ...current,
      ...updates,
      sourceLastModified: updates.sourceContent === undefined ? current.sourceLastModified : now,
      draftLastModified: updates.draftContent === undefined ? current.draftLastModified : now,
      revision: hash([current.revision, receipt.requestId, updates]),
    };
    next.receipts = [...current.receipts.slice(-63), {
      requestId: receipt.requestId, fingerprint: receipt.fingerprint, revision: next.revision,
      savedAt: now, action: receipt.action,
    }];
    replaceSnapshot(fileFor(chapterPath), next);
    return next;
  }

  return { read, write, recoveryScope };
}

module.exports = { createHostedState, hash, stateError };
