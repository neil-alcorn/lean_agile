import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { readerEmail } from '../access.mjs';

test('reader access checks signature, application audience, issuer and expiry', async () => {
  const env = { READER_ACCESS_ISSUER: 'https://fixture.cloudflareaccess.com', READER_ACCESS_AUDIENCE: 'reader-test' };
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: ['reader-test'], email: 'Reader@example.test', type: 'app', iss: env.READER_ACCESS_ISSUER,
    exp: Math.floor(Date.now() / 1000) + 600 };
  const jwt = overrides => {
    const data = `${encode({ alg: 'RS256', kid: 'fixture' })}.${encode({ ...claims, ...overrides })}`;
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  const fetchKeys = async url => {
    assert.equal(url, `${env.READER_ACCESS_ISSUER}/cdn-cgi/access/certs`);
    return Response.json({ keys: [{ kid: 'fixture', ...publicKey.export({ format: 'jwk' }) }] });
  };
  const request = token => new Request('https://reader.example.test', {
    headers: token ? { 'cf-access-jwt-assertion': token } : {},
  });
  assert.equal(await readerEmail(request(jwt()), env, fetchKeys), 'reader@example.test');
  assert.equal(await readerEmail(request(), env, fetchKeys), null);
  assert.equal(await readerEmail(request(jwt({ aud: ['editing-desk'] })), env, fetchKeys), null);
  assert.equal(await readerEmail(request(jwt({ iss: 'https://other.cloudflareaccess.com' })), env, fetchKeys), null);
  assert.equal(await readerEmail(request(jwt({ exp: 1 })), env, fetchKeys), null);
  assert.equal(await readerEmail(request(`${jwt().split('.').slice(0, 2).join('.')}.invalid`), env, fetchKeys), null);
});
