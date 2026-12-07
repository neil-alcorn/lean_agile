const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
const parse = value => JSON.parse(new TextDecoder().decode(decode(value)));
const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

export async function readerEmail(request, env, fetchKeys = fetch) {
  const issuer = env.READER_ACCESS_ISSUER;
  const audience = env.READER_ACCESS_AUDIENCE;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !audience ||
      !token || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;

  try {
    const [head, body, signature] = token.split('.');
    const header = parse(head);
    const claims = parse(body);
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid ||
        claims.iss !== issuer || claims.type !== 'app' || !Array.isArray(claims.aud) ||
        !claims.aud.includes(audience) || !Number.isInteger(claims.exp) || claims.exp <= now ||
        (claims.nbf !== undefined && (!Number.isInteger(claims.nbf) || claims.nbf > now)) ||
        typeof claims.email !== 'string' || !claims.email.trim()) return null;

    const response = await fetchKeys(`${issuer}/cdn-cgi/access/certs`, {
      redirect: 'error', signal: AbortSignal.timeout(5000), cf: { cacheEverything: true, cacheTtl: 300 },
    });
    if (!response.ok) return null;
    const { keys } = await response.json();
    const jwk = keys.find(key => key.kty === 'RSA' && key.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
    if (!await crypto.subtle.verify(algorithm.name, key, decode(signature), new TextEncoder().encode(`${head}.${body}`))) return null;
    return claims.email.trim().toLowerCase();
  } catch {
    return null;
  }
}
