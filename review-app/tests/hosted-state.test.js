const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createHostedState } = require("../lib/hosted-state");

const chapter = "book/chapters/01-sample.md";
const sample = "# Sample\n\nOriginal text.\n";
const draft = "# Sample\n\nRevised text.\n";
const session = { chapterPath: chapter, blocks: [{ id: "b1", note: "Keep this", status: "accepted" }] };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sane-hosted-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "book", "chapters"), { recursive: true });
  fs.mkdirSync(path.join(root, "book", "drafts", "chapters"), { recursive: true });
  fs.mkdirSync(path.join(root, "review-app", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(root, chapter), sample);
  fs.writeFileSync(path.join(root, "book/drafts/chapters/01-sample.md"), draft);
  fs.writeFileSync(path.join(root, "review-app/sessions/book__chapters__01-sample.md.json"), JSON.stringify(session));
  return root;
}

test("hosted compare-and-write rejects stale and missing revisions and recognizes an interrupted retry", (t) => {
  const root = fixture(t);
  const store = createHostedState(root);
  const before = store.read(chapter);
  assert.equal(before.sourceContent, sample);
  assert.equal(before.draftContent, draft);
  assert.deepEqual(before.reviewSession, session);
  const receipt = { revision: before.revision, requestId: randomUUID(), fingerprint: "save-one" };
  const change = { reviewSession: { ...session, blocks: [{ id: "b1", note: "Newer note" }] } };
  assert.throws(() => store.write(chapter, { ...receipt, revision: undefined }, change), { status: 428 });
  const saved = store.write(chapter, receipt, change);
  assert.notEqual(saved.revision, before.revision);
  assert.throws(() => store.write(chapter, { ...receipt, requestId: randomUUID() }, { reviewSession: session }), { status: 409 });
  assert.throws(() => store.write(chapter, { ...receipt, fingerprint: "different" }, change), { status: 409 });
  const restarted = createHostedState(root);
  const replay = restarted.write(chapter, receipt, change);
  assert.equal(replay.replayed, true);
  assert.equal(replay.revision, saved.revision);
  assert.deepEqual(restarted.read(chapter).reviewSession, change.reviewSession);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "review-app/sessions/book__chapters__01-sample.md.json"))), session);
});

test("restart and restore a complete snapshot of both copies and decisions", (t) => {
  const root = fixture(t);
  const store = createHostedState(root);
  const before = store.read(chapter);
  const updated = store.write(chapter, { revision: before.revision, requestId: randomUUID(), fingerprint: "apply" }, {
    draftContent: "# New wording\n", reviewSession: null,
  });
  fs.writeFileSync(path.join(root, "chapter-state", "interrupted.tmp"), "{\"partial\":");
  assert.equal(createHostedState(root).read(chapter).revision, updated.revision);
  const backup = fixture(t);
  const restoredSnapshots = path.join(backup, "chapter-state");
  fs.mkdirSync(restoredSnapshots, { mode: 0o700 });
  fs.cpSync(path.join(root, "chapter-state"), restoredSnapshots, { recursive: true });
  if (process.platform !== "win32") {
    fs.chmodSync(restoredSnapshots, 0o755);
    assert.throws(() => createHostedState(backup), /snapshot directory must be private/);
    fs.chmodSync(restoredSnapshots, 0o700);
  }
  const restored = createHostedState(backup).read(chapter);
  assert.equal(restored.revision, updated.revision);
  assert.equal(restored.sourceContent, sample);
  assert.equal(restored.draftContent, "# New wording\n");
  assert.equal(restored.reviewSession, null);
  assert.equal(createHostedState(backup).recoveryScope("editor@example.test"), store.recoveryScope("editor@example.test"));
});
