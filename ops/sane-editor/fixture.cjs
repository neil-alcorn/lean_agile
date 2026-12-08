const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generateKeyPairSync, randomUUID, sign } = require("node:crypto");

const issuer = "https://sane-rehearsal.cloudflareaccess.com";
const origin = "https://editor.example.test";
const audience = "sane-service-rehearsal";
const editor = "reviewer@example.test";
const chapterPath = "book/chapters/01-fixture.md";
const draftPath = "book/drafts/chapters/01-fixture.md";
const source = "# Fixture\n\nOriginal synthetic wording.\n";
const draft = "# Fixture\n\nSeed edit copy.\n";

function seed(root, files) {
  for (const [entry, content] of Object.entries(files)) {
    const destination = path.join(root, entry);
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.writeFileSync(destination, content, { mode: 0o600 });
  }
}

function prepare(root) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: "jwk" }), kid: "rehearsal" };
  seed(root, {
    "synthetic-private.pem": privateKey.export({ type: "pkcs8", format: "pem" }),
    "app/book/config/book.json": JSON.stringify({ chapters: [{ chapter: 1, path: chapterPath }] }),
    [`seed/${chapterPath}`]: source,
    [`seed/${draftPath}`]: draft,
    "access-fixture.cjs": `
const nativeFetch = global.fetch;
global.fetch = (url, options) => url === ${JSON.stringify(issuer + "/cdn-cgi/access/certs")}
  ? Promise.resolve(Response.json({ keys: [${JSON.stringify(key)}] }))
  : nativeFetch(url, options);
`,
  });
}

function token(root) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const assertion = [
    encode({ alg: "RS256", kid: "rehearsal" }),
    encode({ type: "app", iss: issuer, aud: [audience], exp: Math.floor(Date.now() / 1000) + 300, email: editor }),
  ].join(".");
  const key = fs.readFileSync(path.join(root, "synthetic-private.pem"));
  return assertion + "." + sign("RSA-SHA256", Buffer.from(assertion), key).toString("base64url");
}

async function check(root, url, action, value) {
  const auth = { "Cf-Access-Jwt-Assertion": token(root) };
  const request = async (endpoint, body) => {
    const response = await fetch(url + endpoint, body ? {
      method: "POST",
      headers: { ...auth, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ chapterPath, ...body }),
    } : { headers: auth });
    assert.equal(response.status, 200, endpoint);
    return response.json();
  };
  assert.equal((await fetch(url + "/api/chapters")).status, 401);
  const current = await request("/api/compare", {});
  assert.equal(current.sourceContent, source);
  if (action === "save") {
    const { recoveryScope } = await request("/api/editor-capabilities");
    const block = current.alignedBlocks.find(row => row.proposedText);
    assert.ok(block);
    const updated = await request("/api/apply-edits", {
      revision: current.revision, recoveryScope, requestId: randomUUID(),
      blocks: [{ id: block.id, status: "accepted", editedText: value, note: value }],
    });
    assert.ok(updated.changed);
    assert.equal(updated.sourceContent, source);
    assert.match(updated.draftContent, new RegExp(value));
    assert.equal(updated.reviewSession.blocks[0].note, value);
  } else if (value === "seed") {
    assert.equal(current.draftContent, draft);
    assert.equal(current.reviewSession, null);
  } else {
    assert.match(current.draftContent, new RegExp(value));
    assert.equal(current.reviewSession.blocks[0].note, value);
    assert.equal(current.reviewSession.blocks[0].status, "accepted");
  }
  console.log(`Synthetic ${action} ${value}: passed`);
}

const [action, root, url, value] = process.argv.slice(2);
if (action === "prepare") prepare(root);
else check(root, url, action, value).catch(error => { console.error(error); process.exitCode = 1; });
