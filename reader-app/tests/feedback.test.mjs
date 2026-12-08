import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createReader } from '../worker.mjs';

const origin = 'https://reader.example.test';
const passage = { version: 'synthetic-1', chapter: 'sample', section: 'the-exception' };

function fixture(t) {
  const database = new DatabaseSync(':memory:');
  database.exec(readFileSync(new URL('../migrations/0001_feedback.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../migrations/0002_product_issues.sql', import.meta.url), 'utf8'));
  t.after(() => database.close());
  function prepared(sql, values = []) {
    const stmt = database.prepare(sql);
    return {
      bind: (...next) => prepared(sql, next),
      first: async () => stmt.get(...values) ?? null,
      all: async () => ({ results: stmt.all(...values) }),
      run: async () => stmt.columns().length ? ({ results: stmt.all(...values) }) : ({ meta: stmt.run(...values) }),
    };
  }
  const db = {
    prepare: prepared,
    async batch(statements) {
      database.exec('BEGIN');
      try {
        const results = await Promise.all(statements.map(stmt => stmt.run()));
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const app = createReader({
    authorize: async request => request.headers.get('x-test-email'),
    now: () => Date.parse('2026-12-06T00:00:00Z'),
  });
  const env = {
    DB: db, READER_ORIGIN: origin, READER_AUTHOR_EMAIL: 'owner@example.test',
    PILOT_CLOSE_AT: '2027-01-01T00:00:00Z', ASSETS: { fetch: async request =>
      new URL(request.url).pathname === '/product-meta.json' ? Response.json({ version: 'reader-a123b456c789' }) : new Response('Synthetic chapter') },
    SUBMISSION_LIMITER: { limit: async () => ({ success: true }) },
  };
  const call = (path, { role = 'reader', body, requestOrigin = origin } = {}) => app.fetch(new Request(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(role && { 'x-test-email': `${role}@example.test` }), Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
  const post = async (visibility, fields = {}) => {
    const body = { ...passage, visibility, requestId: crypto.randomUUID(), text: 'A useful observation.', ...fields };
    return call('/api/submissions', { body });
  };
  const moderate = (id, action) => call('/api/inbox', { role: 'owner', body: { id, action } });
  const thread = async () => (await (await call('/api/discussion')).json()).posts;
  return { call, post, moderate, thread, database, app, env };
}

test('product reports stay separate, private and safe to retry', async t => {
  const { call, thread } = fixture(t);
  const screenshot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XGR8AAAAASUVORK5CYII=';
  const body = { id: crypto.randomUUID(), route: 'reader', description: 'A synthetic UI issue',
    email: 'do-not-store@example.test', version: 'fake version' };
  assert.equal((await call('/api/product-issues', { body, role: '' })).status, 401);
  assert.equal((await call('/api/product-issues', { body, requestOrigin: 'https://other.example.test' })).status, 403);
  assert.equal((await call('/api/product-issues', { body: { ...body, screenshot } })).status, 400);
  assert.equal((await call('/api/product-issues', { body: { ...body, route: 'inbox' } })).status, 400);
  const withScreenshot = { ...body, screenshot, shareScreenshot: true };
  assert.equal((await call('/api/product-issues', { body: withScreenshot })).status, 201);
  assert.equal((await call('/api/product-issues', { body: withScreenshot })).status, 200);
  assert.equal((await call('/api/product-issues', { body })).status, 409);
  assert.equal((await call('/api/product-issues')).status, 403);
  const attachment = `/api/product-issues/${body.id}/screenshot`;
  assert.equal((await call(attachment)).status, 403);
  assert.equal((await call(attachment, { role: 'owner' })).headers.get('content-type'), 'image/png');
  const { items } = await (await call('/api/product-issues', { role: 'owner' })).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].version, 'reader-a123b456c789');
  assert.equal(items[0].role, 'reader');
  assert.equal(items[0].hasScreenshot, 1);
  assert.doesNotMatch(JSON.stringify(items), /example\.test|fake version|iVBOR/);
  assert.deepEqual(await thread(), []);
  assert.deepEqual((await (await call('/api/inbox', { role: 'owner' })).json()).items, []);
});

test('private feedback stays private and retry does not duplicate it', async t => {
  const { call, post, thread } = fixture(t);
  assert.equal((await call('/', { role: '' })).status, 401);
  assert.equal((await call('/inbox.html')).status, 403);
  assert.equal((await call('/api/inbox')).status, 403);
  const requestId = crypto.randomUUID();
  assert.equal((await post('private', { requestId })).status, 201);
  assert.equal((await post('private', { requestId })).status, 200);
  assert.equal((await post('private', { requestId, text: 'Different text' })).status, 409);
  assert.equal((await post('private', { displayName: 'Private name', reuse: 'attributed' })).status, 201);
  assert.deepEqual(await thread(), []);
  const inbox = await (await call('/api/inbox', { role: 'owner' })).json();
  assert.equal(inbox.items.length, 2);
  const anonymous = inbox.items.find(item => item.display_name === null);
  assert.equal(anonymous.section, passage.section);
  assert.equal(anonymous.email, null);
  assert.equal(inbox.items.find(item => item.display_name === 'Private name').reuse, 'attributed');
  assert.ok(!JSON.stringify(inbox).includes('reader@example.test'));
});

test('nested replies require a visible parent, moderation, and an open thread', async t => {
  const { post, call, moderate, thread } = fixture(t);
  assert.equal((await post('discussion')).status, 400);
  const eligible = { confirmAudience: true, displayName: 'Guest', contact: 'private@example.test' };
  const { id: root } = await (await post('discussion', eligible)).json();
  assert.equal((await post('discussion', { ...eligible, parentId: root })).status, 409);
  assert.deepEqual(await thread(), []);
  assert.equal((await moderate(root, 'approve')).status, 200);
  const { id: reply } = await (await post('discussion', { ...eligible, parentId: root })).json();
  await moderate(reply, 'approve');
  const { id: nested } = await (await post('discussion', { ...eligible, parentId: reply })).json();
  await moderate(nested, 'approve');
  const rows = await thread();
  assert.equal(rows.find(x => x.id === nested).parent_id, reply);
  assert.ok(!JSON.stringify(rows).includes('private@example.test'));
  assert.equal((await call('/api/reports', { body: { id: reply } })).status, 201);
  assert.equal((await moderate(root, 'close')).status, 200);
  assert.equal((await post('discussion', { ...eligible, parentId: reply })).status, 409);
  await moderate(reply, 'hide');
  assert.deepEqual((await thread()).map(x => x.id), [root]);
});

test('reuse and public consent stay separate, and contact is removed at the retention cutoff', async t => {
  const { post, call, moderate, app, env, database } = fixture(t);
  const { id } = await (await post('discussion', { confirmAudience: true, publicConsent: true,
    contact: 'person@example.test', quote: 'One field is blank.', reuse: 'verbatim' })).json();
  assert.equal((await moderate(id, 'save')).status, 200);
  const inbox = await (await call('/api/inbox', { role: 'owner' })).json();
  const item = inbox.items.find(row => row.id === id);
  assert.equal(item.saved, 1);
  assert.equal(item.public_consent, 1);
  assert.equal(item.reuse, 'verbatim');
  assert.equal(item.quote, 'One field is blank.');
  assert.equal(item.email, 'person@example.test');
  await app.scheduled({ scheduledTime: Date.parse('2027-04-01T00:00:00Z') }, env);
  assert.equal(database.prepare('SELECT COUNT(*) AS total FROM contacts').get().total, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS total FROM contributions').get().total, 1);
});

test('saved feedback stays reachable beyond the first inbox page', async t => {
  const { call, post, moderate, database } = fixture(t);
  const { id: saved } = await (await post('private', { reuse: 'verbatim', text: 'An older saved note.' })).json();
  await moderate(saved, 'save');
  const insert = database.prepare(`INSERT INTO contributions (id, request_id, payload_digest, version, chapter, section,
    visibility, status, text, reuse, created_at) VALUES (?, ?, 'test', ?, ?, ?, 'private', 'received', 'Fixture', 'none', ?)`);
  for (let i = 0; i < 261; i++) {
    insert.run(crypto.randomUUID(), crypto.randomUUID(), passage.version, passage.chapter, passage.section, Date.parse('2026-12-06T00:00:00Z') + i);
  }
  const owner = { role: 'owner' };
  const response = await call('/api/inbox?scope=saved', owner);
  assert.equal(response.status, 200);
  const { items, nextCursor } = await response.json();
  assert.deepEqual(items.map(item => [item.id, item.reuse]), [[saved, 'verbatim']]);
  assert.equal(nextCursor, null);

  let cursor = null;
  const seen = new Set();
  do {
    const page = await (await call(`/api/inbox?scope=private${cursor ? `&before=${cursor}` : ''}`, owner)).json();
    assert.ok(page.items.length <= 100);
    for (const item of page.items) {
      assert.ok(!seen.has(item.id));
      seen.add(item.id);
    }
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.size, 262);
  const direct = await (await call(`/api/inbox?id=${saved}`, owner)).json();
  assert.equal(direct.items[0].id, saved);
  assert.equal((await call(`/api/inbox?id=${saved}`)).status, 403);
  assert.equal((await call('/api/inbox?before=invalid', owner)).status, 400);
});
