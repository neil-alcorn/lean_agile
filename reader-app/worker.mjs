import chapter from './sample.json' with { type: 'json' };
import { readerEmail } from './access.mjs';
import { feedbackStore } from './feedback-store.mjs';
import { issueBodyLimit, validateIssue } from '../review-app/lib/product-issue.mjs';

const chapterId = 'sample';
// Allow a day for the cleanup job and up to 30 days of D1 Time Travel within the 90-day policy.
const retention = 59 * 24 * 60 * 60 * 1000;
const maxBody = 16_384;
const assets = new Set(['/', '/index.html', '/styles.css', '/participation.js', '/inbox.html', '/inbox.js', '/robots.txt', '/product-support.js', '/product-support.css']);
const mutations = new Set(['/api/submissions', '/api/reports', '/api/inbox', '/api/product-issues']);
const id = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function respond(data, status = 200) {
  return Response.json(data, { status });
}

function protect(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
  return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
}

async function readJson(request, limit = maxBody) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '') || !request.body) {
    throw new RequestError(415, 'Send this request as JSON.');
  }
  const stream = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let input = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new RequestError(413, 'This message is too long.');
      input += decoder.decode(value, { stream: true });
    }
    const result = JSON.parse(input + decoder.decode());
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'This message could not be read.');
  } finally {
    if (size > limit) await stream.cancel().catch(() => {});
    stream.releaseLock();
  }
}

function field(value, max, name, required = false) {
  if ((value === undefined || value === null) && !required) return null;
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new RequestError(400, `Check the ${name} field.`);
  }
  return value.trim() || null;
}

function entryFrom(body) {
  const { version, chapter: chapterInput, section, visibility, requestId, confirmAudience, publicConsent } = body;
  const passage = chapter.sections.find(item => item.id === section);
  if (version !== chapter.version || chapterInput !== chapterId || !passage) {
    throw new RequestError(400, 'Choose a passage from the current chapter.');
  }
  if (!id(requestId) || !['private', 'discussion'].includes(visibility)) throw new RequestError(400, 'Choose a feedback audience.');
  if (visibility === 'discussion' && confirmAudience !== true) throw new RequestError(400, 'Confirm the discussion audience.');
  const parentId = body.parentId ?? null;
  if (parentId !== null && (!id(parentId) || visibility !== 'discussion')) throw new RequestError(400, 'Choose a valid reply.');
  const reuse = body.reuse ?? 'none';
  const displayName = field(body.displayName, 80, visibility === 'discussion' ? 'display name' : 'name');
  if (!['none', 'verbatim', 'attributed'].includes(reuse) || (reuse === 'attributed' && !displayName)) {
    throw new RequestError(400, 'Choose a reuse permission that matches your display name.');
  }
  const quote = field(body.quote, 400, 'quote');
  if (quote && !passage.paragraphs.some(paragraph => paragraph.includes(quote))) {
    throw new RequestError(400, 'Choose an exact quote from the selected passage.');
  }
  const contact = field(body.contact, 254, 'contact email');
  if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) throw new RequestError(400, 'Enter a valid contact email.');
  return { version, chapter: chapterId, section, visibility, requestId, parentId, displayName, reuse, quote, contact,
    publicConsent: visibility === 'discussion' && publicConsent === true, text: field(body.text, 3000, 'message', true) };
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function productVersion(request, env) {
  const response = await env.ASSETS.fetch(new Request(new URL('/product-meta.json', request.url)));
  const metadata = await response.json();
  if (!response.ok || !/^reader-[a-f0-9]{12}$/.test(metadata.version)) throw new Error('Reader build metadata missing');
  return metadata.version;
}

async function readProductIssues(pathname, env) {
  if (pathname === '/api/product-issues') {
    const { results } = await env.DB.prepare(`SELECT id, route, description, version, role,
      created_at AS createdAt, screenshot IS NOT NULL AS hasScreenshot
      FROM product_issues ORDER BY created_at DESC, id DESC LIMIT 25`).all();
    return respond({ items: results });
  }
  const screenshotId = pathname.match(/^\/api\/product-issues\/([^/]+)\/screenshot$/)?.[1];
  if (!id(screenshotId)) return respond({ error: 'Report not found.' }, 404);
  const result = await env.DB.prepare('SELECT screenshot FROM product_issues WHERE id = ?').bind(screenshotId).first();
  if (!result?.screenshot) return respond({ error: 'Screenshot not found.' }, 404);
  const bytes = Uint8Array.from(atob(result.screenshot), char => char.charCodeAt(0));
  return new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
}

export function createReader({ authorize = readerEmail, now = Date.now } = {}) {
  async function route(request, env) {
    const { pathname, origin, searchParams } = new URL(request.url);
    if (origin !== env.READER_ORIGIN) return respond({ error: 'Reader address unavailable.' }, 404);
    const email = await authorize(request, env);
    if (!email) return respond({ error: 'Sign in with an invitation to read this preview.' }, 401);
    const isAuthor = email === env.READER_AUTHOR_EMAIL?.trim().toLowerCase();
    if (['/api/inbox', '/inbox.html', '/inbox.js'].includes(pathname) && !isAuthor) {
      return respond({ error: 'This inbox is private.' }, 403);
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (assets.has(pathname)) {
        const asset = pathname === '/' ? new Request(new URL('/index.html', request.url), request) : request;
        return env.ASSETS.fetch(asset);
      }
      if (request.method === 'GET' && pathname === '/api/product-info') {
        return respond({ version: await productVersion(request, env), help: 'static', canReviewIssues: isAuthor });
      }
      if (request.method === 'GET' && /^\/api\/product-issues(?:\/|$)/.test(pathname)) {
        return isAuthor ? readProductIssues(pathname, env) : respond({ error: 'Only the author can read reports.' }, 403);
      }
      if (request.method === 'GET' && pathname === '/api/discussion') {
        return respond({ posts: (await feedbackStore(env.DB).publicPosts(chapter.version)).results });
      }
      if (request.method === 'GET' && pathname === '/api/inbox') {
        const scope = searchParams.get('scope') ?? 'all';
        const itemId = searchParams.get('id');
        const cursor = searchParams.get('before');
        const before = cursor?.split(':').map(Number);
        if (!['all', 'private', 'discussion', 'pending', 'saved'].includes(scope) ||
            (itemId !== null && (!id(itemId) || cursor !== null)) ||
            (cursor !== null && (!/^\d{1,16}:\d{1,16}$/.test(cursor) || !before.every(Number.isSafeInteger)))) {
          return respond({ error: 'Choose a valid inbox page.' }, 400);
        }
        const result = await feedbackStore(env.DB).inbox(now(), { scope, before, id: itemId });
        return itemId && !result.items.length ? respond({ error: 'Contribution not found.' }, 404) : respond(result);
      }
    }
    if (request.method !== 'POST' || !mutations.has(pathname)) return respond({ error: 'Page not found.' }, 404);
    if (request.headers.get('origin') !== origin) return respond({ error: 'Open the reader and try again.' }, 403);
    const store = feedbackStore(env.DB);
    const body = await readJson(request, pathname === '/api/product-issues' ? issueBodyLimit : maxBody);
    if (pathname === '/api/inbox') {
      if (!id(body.id) || !['approve', 'hide', 'close', 'save'].includes(body.action)) {
        return respond({ error: 'Choose a valid inbox action.' }, 400);
      }
      return (await store.moderate(body.id, body.action)) ? respond({ ok: true }) : respond({ error: 'Contribution not found.' }, 404);
    }
    const { success } = await env.SUBMISSION_LIMITER.limit({ key: await digest(email) });
    if (!success) return respond({ error: 'Too many submissions. Wait a minute and try again.' }, 429);
    if (pathname === '/api/product-issues') {
      const role = isAuthor ? 'author' : 'reader';
      const issue = validateIssue(body, isAuthor ? ['reader', 'inbox'] : ['reader']);
      if (!issue) return respond({ error: 'Check the description or the selected screenshot.' }, 400);
      const fingerprint = await digest(JSON.stringify([issue, email]));
      const version = await productVersion(request, env);
      const [insert, lookup] = await env.DB.batch([
        env.DB.prepare(`INSERT INTO product_issues (id, fingerprint, route, description, version, role, screenshot, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
          .bind(issue.id, fingerprint, issue.route, issue.description, version, role, issue.screenshot, now()),
        env.DB.prepare('SELECT fingerprint FROM product_issues WHERE id = ?').bind(issue.id),
      ]);
      if (lookup.results[0]?.fingerprint !== fingerprint) return respond({ error: 'Start a new report for changed content.' }, 409);
      return respond({ id: issue.id }, insert.meta.changes ? 201 : 200);
    }
    if (pathname === '/api/reports') {
      if (!id(body.id)) return respond({ error: 'Choose a visible comment to report.' }, 400);
      return await store.report(chapter.version, body.id, now()) ? respond({ ok: true }, 201) : respond({ error: 'Comment not found.' }, 404);
    }
    const cutoff = Date.parse(env.PILOT_CLOSE_AT);
    const time = now();
    if (!Number.isFinite(cutoff) || time >= cutoff) return respond({ error: 'The friends’ pilot is closed to new submissions.' }, 409);
    const entry = entryFrom(body);
    const { contact, ...receipt } = entry;
    const result = await store.submit(entry, await digest(JSON.stringify(receipt)), time, cutoff + retention);
    if (!result) return respond({ error: 'This submission changed during retry, or the thread is no longer open.' }, 409);
    return respond({ id: result.id }, result.created ? 201 : 200);
  }

  return {
    async fetch(request, env) {
      try {
        return protect(await route(request, env));
      } catch (error) {
        if (error instanceof RequestError) return protect(respond({ error: error.message }, error.status));
        console.error('Sane reader request failed.');
        return protect(respond({ error: 'The reader is temporarily unavailable. Try again shortly.' }, 503));
      }
    },
    async scheduled(controller, env) {
      await feedbackStore(env.DB).purge(controller.scheduledTime);
    },
  };
}

export default createReader();
