const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const script = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const samplePath = "book/chapters/01-sample.md";
const oldRevision = "0".repeat(64);
const newRevision = "1".repeat(64);

function client(storage, route, recoveryScope = "first-account") {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: element }, window: { addEventListener() {} },
    sessionStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    fetch: (url, request) => {
      if (url === "/api/editor-capabilities") return Promise.resolve(Response.json({ hosted: true, recoveryScope }));
      if (url === "/api/chapters") return Promise.resolve(Response.json({ chapters: [] }));
      return route(url, JSON.parse(request.body));
    },
    structuredClone, AbortSignal, crypto: webcrypto, clearTimeout, setTimeout,
    samplePath, oldRevision, newRevision, recoveryScope,
  });
  const run = expression => vm.runInContext(expression, context);
  run(script);
  run(`state.hosted = true; state.recoveryScope = recoveryScope; state.selectedChapterPath = samplePath; state.revision = oldRevision;
       state.session.blocks = [{ id: "sample", status: "pending", note: "My unsent review" }];`);
  return { run, element };
}

test("a stale save preserves and exposes the unsent text without issuing a fresh write", async () => {
  const storage = new Map();
  let calls = 0;
  const tab = client(storage, () => {
    calls += 1;
    return Promise.resolve(Response.json({ error: "A newer review exists", code: "revision_conflict" }, { status: 409 }));
  });
  await tab.run("saveSession()");
  assert.equal(tab.element("saveIndicator").textContent, "Review conflict");
  assert.equal(tab.element("recoveryPanel").hidden, false);
  assert.equal(tab.element("retrySaveBtn").hidden, true);
  assert.match(tab.element("recoveryText").value, /My unsent review/);
  const reopened = client(storage, () => { throw new Error("Must not write automatically"); });
  reopened.run("state.revision = newRevision; restoreRecovery();");
  await reopened.run("saveSession()");
  assert.equal(calls, 1);
  assert.match(reopened.element("recoveryText").value, /My unsent review/);
  const other = client(storage, () => { throw new Error("Must not write automatically"); }, "second-account");
  other.run("state.revision = newRevision; restoreRecovery();");
  assert.equal(other.element("recoveryPanel").hidden, true);
});

test("reopening after a lost response resends the original request and confirms the prior save", async () => {
  const storage = new Map();
  let original;
  const tab = client(storage, (_url, payload) => {
    original = payload;
    return Promise.reject(new Error("Connection interrupted"));
  });
  await tab.run("saveSession()");
  assert.equal(tab.element("saveIndicator").textContent, "Save not confirmed");
  const reopened = client(storage, (url, payload) => {
    if (url === "/api/compare") return Promise.resolve(Response.json({ revision: newRevision }));
    assert.deepEqual(payload, original);
    return Promise.resolve(Response.json({ replayed: true, appliedRevision: newRevision, revision: newRevision }));
  });
  reopened.run("state.revision = newRevision; restoreRecovery();");
  await reopened.run("saveSession()");
  assert.equal(reopened.element("saveIndicator").textContent, "Previous save confirmed");
  assert.equal(storage.size, 0);
});
