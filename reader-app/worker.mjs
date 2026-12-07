import chapter from './sample.json' with { type: 'json' };
import { readerEmail } from './access.mjs';
import { feedbackStore } from './feedback-store.mjs';

const chapterId = 'sample';
// Allow a day for the cleanup job and up to 30 days of D1 Time Travel within the 90-day policy.
const retention = 59 * 24 * 60 * 60 * 1000;
const maxBody = 16_384;
const assets = new Set(['/', '/index.html', '/styles.css', '/participation.js', '/inbox.html', '/inbox.js', '/robots.txt']);
const mutations = new Set(['/api/submissions', '/api/reports', '/api/inbox']);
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

async function readJson(request) {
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
      if (size > maxBody) throw new RequestError(413, 'This message is too long.');
      input += decoder.decode(value, { stream: true });
    }
    const result = JSON.parse(input + decoder.decode());
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'This message could not be read.');
  } finally {
    if (size > maxBody) await stream.cancel().catch(() => {});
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
    const body = await readJson(request);
    if (pathname === '/api/inbox') {
      if (!id(body.id) || !['approve', 'hide', 'close', 'save'].includes(body.action)) {
        return respond({ error: 'Choose a valid inbox action.' }, 400);
      }
      return (await store.moderate(body.id, body.action)) ? respond({ ok: true }) : respond({ error: 'Contribution not found.' }, 404);
    }
    const { success } = await env.SUBMISSION_LIMITER.limit({ key: await digest(email) });
    if (!success) return respond({ error: 'Too many submissions. Wait a minute and try again.' }, 429);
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
