const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

async function startEditor(t, configOverrides = {}) {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "sane-local-"));
  const app = path.join(fixture, "review-app");
  fs.mkdirSync(app);
  for (const entry of ["server.js", "lib", "public"]) {
    fs.cpSync(path.join(__dirname, "..", entry), path.join(app, entry), { recursive: true });
  }
  const config = path.join(fixture, "book", "config");
  const chapterPath = "book/chapters/01-sample.md";
  fs.mkdirSync(config, { recursive: true });
  fs.mkdirSync(path.join(fixture, "book", "chapters"));
  fs.writeFileSync(path.join(config, "book.json"), JSON.stringify({ chapters: [{ chapter: 1, path: chapterPath }] }));
  fs.writeFileSync(path.join(fixture, chapterPath), "# Synthetic chapter\n\nSample text.\n");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SANE_")));
  const child = spawn(process.execPath, ["server.js"], {
    cwd: app,
    env: { ...env, ...configOverrides, NODE_PATH: path.join(__dirname, "..", "node_modules"), PORT: "0" },
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  const [message] = await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(() => { throw Error("Local server failed to start."); }),
  ]);
  const addr = message.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(addr, message.toString());
  return { addr, chapterPath };
}

test("standalone server compares and saves without hosted credentials", { timeout: 10000 }, async (t) => {
  const { addr, chapterPath } = await startEditor(t);
  function post(route, body) {
    return fetch(addr + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  const compare = async () => {
    const response = await post("/api/compare", { chapterPath });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.match((await compare()).draftBody, /Sample text/);
  const blocks = [{ id: "block-0", status: "pending", note: "Local note" }];
  assert.equal((await post("/api/review-session/save", { chapterPath, blocks })).status, 200);
  assert.deepEqual((await compare()).reviewSession.blocks, blocks);
  assert.equal((await post("/api/compare", { chapterPath: "unlisted.md" })).status, 400);
  assert.deepEqual(await (await fetch(addr + "/api/editor-capabilities")).json(), { canPromote: true });
});

test("hosted server guards static files and chapter APIs before loading editor data", { timeout: 10000 }, async (t) => {
  const { addr, chapterPath } = await startEditor(t, {
    SANE_EDITOR_MODE: "hosted",
    SANE_ACCESS_ISSUER: "https://sample.cloudflareaccess.com",
    SANE_ACCESS_AUDIENCE: "synthetic-editor",
    SANE_EDITOR_ORIGIN: "https://editor.example.test",
    SANE_AUTHOR_EMAIL: "author@example.test",
    SANE_EDITOR_EMAILS: "editor@example.test",
  });
  for (const route of ["/", "/app.js", "/api/chapters", "/api/editor-capabilities"]) {
    const response = await fetch(addr + route);
    assert.equal(response.status, 401, route);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
  const compare = await fetch(addr + "/api/compare", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://editor.example.test" },
    body: JSON.stringify({ chapterPath }),
  });
  assert.equal(compare.status, 401);
  assert.doesNotMatch(await compare.text(), /Sample text/);
});
