const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const { createHostedAccess } = require("../lib/hosted-access");

const issuer = "https://sample.cloudflareaccess.com";
const origin = "https://editor.example.test";
const audience = "synthetic-editor";
const author = "author@example.test";
const editor = "editor@example.test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const middleware = createHostedAccess({
  issuer, origin, audience, author, editors: [editor],
  fetchKeys: async () => ({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture" }] }),
});
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims) {
  const payload = { type: "app", iss: issuer, aud: [audience], exp: Math.floor(Date.now() / 1000) + 60, email: editor, ...claims };
  const data = encode({ alg: "RS256", kid: "fixture" }) + "." + encode(payload);
  return data + "." + sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url");
}

async function request(assertion, method = "GET", path = "/", requestOrigin = origin) {
  const headers = { "cf-access-jwt-assertion": assertion, origin: requestOrigin };
  const req = { method, path, get: (header) => headers[header.toLowerCase()] };
  let status;
  let next = false;
  const res = { set() {}, status(code) { status = code; return this; }, json() {} };
  await middleware(req, res, () => { next = true; });
  return { status, next, role: req.editorRole };
}

test("requires complete hosted configuration", () => {
  assert.throws(() => createHostedAccess({ issuer, origin, audience }));
});

test("denies missing or invalid assertions", async () => {
  for (const assertion of [undefined, "broken", token().slice(0, -6), token({ aud: ["other"] }), token({ iss: "https://other.cloudflareaccess.com" }), token({ exp: 1 })]) {
    assert.equal((await request(assertion)).status, 401);
  }
});

test("only configured identities enter the hosted editor", async () => {
  assert.equal((await request(token({ email: "unlisted@example.test" }))).status, 403);
  assert.deepEqual(await request(token()), { status: undefined, next: true, role: "editor" });
});

test("only the author can promote, including Express path variants", async () => {
  assert.equal((await request(token(), "POST", "/API/PROMOTE/")).status, 403);
  assert.deepEqual(await request(token({ email: author }), "POST", "/api/promote"), { status: undefined, next: true, role: "author" });
});

test("rejects cross-origin and missing-origin hosted writes", async () => {
  for (const requestOrigin of ["https://other.example.test", null]) {
    assert.equal((await request(token(), "POST", "/api/review-session/save", requestOrigin)).status, 403);
  }
});
