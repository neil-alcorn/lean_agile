const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { generateKeyPairSync, randomUUID, sign } = require("node:crypto");

const issuer = "https://sample.cloudflareaccess.com";
const appOrigin = "https://editor.example.test";
const audience = "synthetic-editor";
const author = "author@example.test";
const editor = "editor@example.test";
const hostedEnv = {
  SANE_EDITOR_MODE: "hosted",
  SANE_ACCESS_ISSUER: issuer,
  SANE_ACCESS_AUDIENCE: audience,
  SANE_EDITOR_ORIGIN: appOrigin,
  SANE_AUTHOR_EMAIL: author,
  SANE_EDITOR_EMAILS: editor,
};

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
  const args = [];
  let stateRoot;
  let token;
  if (configOverrides.SANE_EDITOR_MODE === "hosted") {
    stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sane-hosted-http-"));
    fs.cpSync(path.join(fixture, "book"), path.join(stateRoot, "book"), { recursive: true });
    configOverrides = { ...configOverrides, SANE_EDITOR_DATA_DIR: stateRoot };
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const key = { ...publicKey.export({ format: "jwk" }), kid: "fixture" };
    const preload = path.join(fixture, "fixture-keys.cjs");
    fs.writeFileSync(preload, `global.fetch = async (url) => {
      if (url !== ${JSON.stringify(issuer + "/cdn-cgi/access/certs")}) throw new Error("Unexpected fixture request");
      return Response.json({ keys: [${JSON.stringify(key)}] });
    };`);
    args.push("--require", preload);
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    token = email => {
      const head = encode({ alg: "RS256", kid: "fixture" });
      const body = encode({
        type: "app", iss: issuer, aud: [audience], exp: Math.floor(Date.now() / 1000) + 300, email,
      });
      const contents = `${head}.${body}`;
      return `${contents}.${sign("RSA-SHA256", Buffer.from(contents), privateKey).toString("base64url")}`;
    };
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SANE_")));
  const child = spawn(process.execPath, [...args, "server.js"], {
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
    if (stateRoot) fs.rmSync(stateRoot, { recursive: true, force: true });
  });
  const [message] = await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(() => { throw Error("Local server failed to start."); }),
  ]);
  const addr = message.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(addr, message.toString());
  return { addr, chapterPath, token, stateRoot };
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
  const { addr, chapterPath } = await startEditor(t, hostedEnv);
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

test("hosted product issues are not editorial notes and only the author can read them", { timeout: 10000 }, async (t) => {
  const { addr, token, stateRoot } = await startEditor(t, hostedEnv);
  const call = (route, email, body, origin = appOrigin) => fetch(addr + route, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Origin: origin, ...(email && { "Cf-Access-Jwt-Assertion": token(email) }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const body = { id: randomUUID(), route: "editor", description: "Synthetic editor issue", email: editor, version: "not a build" };
  assert.equal((await call("/api/product-issues", null, body)).status, 401);
  assert.equal((await call("/api/product-issues", editor, body, "https://other.example.test")).status, 403);
  assert.equal((await call("/api/product-issues", editor, body)).status, 201);
  assert.equal((await call("/api/product-issues", editor, body)).status, 200);
  assert.equal((await call("/api/product-issues", editor)).status, 403);
  const { items } = await (await call("/api/product-issues", author)).json();
  assert.equal(items.length, 1);
  assert.match(items[0].version, /^editor-[a-f0-9]{12}$/);
  assert.equal(items[0].role, "editor");
  assert.doesNotMatch(JSON.stringify(items), /example\.test|not a build/);
  assert.deepEqual(fs.readdirSync(path.join(stateRoot, "product-issues")), [body.id + ".json"]);
});

test("hosted edits are revision-checked through HTTP and one of two concurrent saves wins", { timeout: 10000 }, async (t) => {
  const { addr, chapterPath, token, stateRoot } = await startEditor(t, hostedEnv);
  const scopeFor = email => fetch(addr + "/api/editor-capabilities", {
    headers: { "Cf-Access-Jwt-Assertion": token(email) },
  }).then(response => response.json()).then(result => result.recoveryScope);
  const [recoveryScope, authorScope] = await Promise.all([scopeFor(editor), scopeFor(author)]);
  assert.match(recoveryScope, /^[a-f0-9]{64}$/);
  assert.notEqual(recoveryScope, authorScope);
  function post(route, body, email = editor) {
    return fetch(addr + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: appOrigin, "Cf-Access-Jwt-Assertion": token(email) },
      body: JSON.stringify({ chapterPath, recoveryScope, ...body }),
    });
  }
  const initial = await (await post("/api/compare", {})).json();
  assert.match(initial.revision, /^[a-f0-9]{64}$/);
  const saveRoute = "/api/review-session/save";
  const makeSave = note => ({ revision: initial.revision, requestId: randomUUID(), blocks: [{ id: "same-0-0", status: "pending", note }] });
  const first = makeSave("First review");
  const second = makeSave("Second review");
  const responses = await Promise.all([post(saveRoute, first), post(saveRoute, second)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const winner = responses[0].status === 200 ? first : second;
  const saved = await responses.find(response => response.status === 200).json();
  const retry = await (await post(saveRoute, winner)).json();
  assert.equal(retry.appliedRevision, saved.revision);
  assert.equal(retry.replayed, true);
  assert.equal((await post("/api/promote", { revision: saved.revision, requestId: randomUUID() })).status, 403);
  assert.equal((await post("/api/review-session/clear", { ...first, requestId: randomUUID() })).status, 409);
  assert.equal((await post(saveRoute, { ...first, requestId: randomUUID() }, author)).status, 403);
  assert.equal((await post("/api/apply-edits", { blocks: [] })).status, 428);
  const refreshed = await (await post("/api/compare", {})).json();
  assert.deepEqual(refreshed.reviewSession.blocks, winner.blocks);
  const noWording = await (await post("/api/apply-edits", { ...winner, revision: refreshed.revision, requestId: randomUUID() })).json();
  assert.equal(noWording.changed, false);
  assert.match(noWording.draftContent, /Sample text/);
  const editedBlock = noWording.alignedBlocks.find(block => block.proposedText === "Sample text.");
  const applied = await (await post("/api/apply-edits", {
    revision: noWording.revision, requestId: randomUUID(),
    blocks: [{ id: editedBlock.id, status: "accepted", editedText: "Updated synthetic text.", note: "Keep this note" }],
  })).json();
  assert.equal(applied.changed, true);
  assert.match(applied.draftContent, /Updated synthetic text/);
  assert.equal(applied.sourceContent, initial.sourceContent);
  assert.equal(applied.reviewSession.blocks[0].note, "Keep this note");
  const promoted = await (await post("/api/promote", {
    recoveryScope: authorScope, revision: applied.revision, requestId: randomUUID(),
  }, author)).json();
  assert.equal(promoted.ok, true);
  assert.equal(promoted.sourceContent, promoted.draftContent);
  assert.equal(promoted.reviewSession.blocks[0].note, "Keep this note");
  assert.equal(fs.readFileSync(path.join(stateRoot, chapterPath), "utf8"), initial.sourceContent);
});
