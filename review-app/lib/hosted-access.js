const { createPublicKey, verify } = require("node:crypto");

const KEY_TTL = 5 * 60 * 1000;
const MIN_REFRESH_INTERVAL = 30 * 1000;
const emailPattern = /^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/;

function createHostedAccess({ issuer, audience, origin, author, editors, fetchKeys }) {
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
      !audience?.trim() || !origin || new URL(origin).origin !== origin ||
      !origin.startsWith("https://") || !emailPattern.test(author ?? "") ||
      !Array.isArray(editors) || !editors.length || !editors.every(email => emailPattern.test(email))) {
    throw new Error("Hosted Editing Desk requires a valid Access issuer, audience, origin, author and editor allowlist.");
  }
  const roles = new Map(editors.map(email => [email.toLowerCase(), "editor"]));
  roles.set(author.toLowerCase(), "author");
  const loadKeys = fetchKeys ?? (async () => {
    const response = await fetch(issuer + "/cdn-cgi/access/certs", {
      redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Could not load Access keys.");
    return response.json();
  });

  let keys = new Map();
  let expires = 0;
  let lastAttempt = -Infinity;
  let refresh;
  async function signingKey(kid) {
    const now = Date.now();
    if (now < expires && keys.has(kid)) return keys.get(kid);
    if (!refresh && now - lastAttempt >= MIN_REFRESH_INTERVAL) {
      lastAttempt = now;
      refresh = Promise.resolve().then(loadKeys).then(({ keys: jwks }) => {
        const replacement = new Map();
        for (const jwk of jwks) {
          if (jwk.kty === "RSA" && typeof jwk.kid === "string" &&
              (!jwk.alg || jwk.alg === "RS256") && (!jwk.use || jwk.use === "sig")) {
            replacement.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
          }
        }
        keys = replacement;
        expires = Date.now() + KEY_TTL;
      }).finally(() => { refresh = undefined; });
    }
    await refresh;
    return Date.now() < expires ? keys.get(kid) : undefined;
  }

  async function authenticatedEmail(assertion) {
    if (!assertion || assertion.length > 8192 ||
        !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(assertion)) return;
    const [head, body, signature] = assertion.split(".");
    const decode = part => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const header = decode(head);
    const claim = decode(body);
    const now = Math.floor(Date.now() / 1000);
    if (header?.alg !== "RS256" || typeof header.kid !== "string" ||
        claim?.type !== "app" || claim.iss !== issuer ||
        !Array.isArray(claim.aud) || !claim.aud.includes(audience) ||
        !Number.isSafeInteger(claim.exp) || claim.exp <= now ||
        (claim.nbf !== undefined && (!Number.isSafeInteger(claim.nbf) || claim.nbf > now)) ||
        typeof claim.email !== "string") return;
    const key = await signingKey(header.kid);
    if (!key || !verify("RSA-SHA256", Buffer.from(head + "." + body), key,
      Buffer.from(signature, "base64url"))) return;
    return claim.email.toLowerCase();
  }

  return async function hostedAccess(req, res, next) {
    res.set("Cache-Control", "no-store");
    let email;
    try {
      email = await authenticatedEmail(req.get("Cf-Access-Jwt-Assertion"));
    } catch {
      // Invalid assertions and an unavailable key provider both fail closed.
    }
    if (!email) return res.status(401).json({ error: "A valid Access session is required." });
    const role = roles.get(email);
    if (!role) return res.status(403).json({ error: "This account cannot use the Editing Desk." });
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("Origin") !== origin) {
      return res.status(403).json({ error: "This request must originate from the Editing Desk." });
    }
    if (req.method === "POST" && /^\/api\/promote\/?$/i.test(req.path) && role !== "author") {
      return res.status(403).json({ error: "Only the author can promote the Book Copy." });
    }
    req.editorRole = role;
    req.editorEmail = email;
    next();
  };
}

module.exports = { createHostedAccess };
