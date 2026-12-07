const discussion = document.querySelector('#discussion');
const discussionForm = discussion.querySelector('form');
const discussionStatus = discussion.querySelector('[data-discussion-status]');
const retryDiscussion = discussion.querySelector('[data-retry-discussion]');
const thread = discussion.querySelector('[data-thread]');
let parent = null;

function clearParent() {
  parent = null;
  discussionForm.elements.section.disabled = false;
  discussionForm.querySelector('[data-reply-context]').hidden = true;
  discussionForm.querySelector('[data-cancel-reply]').hidden = true;
}

async function fetchJson(url, payload) {
  const options = payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {};
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Try again in a moment.');
  return body;
}

function action(label, callback) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', callback);
  return button;
}

function startReply(post) {
  parent = post;
  discussionForm.elements.section.value = post.section;
  discussionForm.elements.section.disabled = true;
  const context = discussionForm.querySelector('[data-reply-context]');
  context.textContent = `Reply to ${post.display_name || 'Anonymous reader'}`;
  context.hidden = false;
  discussionForm.querySelector('[data-cancel-reply]').hidden = false;
  discussionForm.elements.text.focus();
}

function renderPosts(posts) {
  const fragments = new Map();
  const list = document.createDocumentFragment();
  for (const post of posts) {
    const item = document.createElement('article');
    item.id = `comment-${post.id}`;
    item.className = 'thread-post';
    const name = document.createElement('h4');
    name.textContent = post.display_name || 'Anonymous reader';
    const body = document.createElement('p');
    body.textContent = post.text;
    item.append(name, body);
    const reference = document.createElement('a');
    reference.href = post.parent_id ? `#comment-${post.parent_id}` : `#${post.section}`;
    reference.textContent = post.parent_id ? 'Parent comment' : 'Read passage';
    item.append(reference);
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    const report = action('Report comment', async () => {
      report.disabled = true;
      try {
        await fetchJson('/api/reports', { id: post.id });
        status.textContent = 'Comment reported.';
      } catch {
        status.textContent = 'Report could not be sent. Try again.';
        report.disabled = false;
      }
    });
    if (!post.closed) item.append(action('Reply to this comment', () => startReply(post)));
    else status.textContent = 'Thread closed.';
    item.append(report, status);
    fragments.set(post.id, { item, children: [] });
  }
  for (const post of posts) {
    const parentItem = fragments.get(post.parent_id);
    if (parentItem) parentItem.children.push(post.id);
  }
  const pending = posts.filter(post => !post.parent_id).map(post => [post.id, 0]).reverse();
  while (pending.length) {
    const [id, depth] = pending.pop();
    const { item, children } = fragments.get(id);
    item.classList.add(`reply-depth-${Math.min(2, depth)}`);
    list.append(item);
    for (let index = children.length - 1; index >= 0; index--) pending.push([children[index], depth + 1]);
  }
  thread.replaceChildren(list);
}

async function loadDiscussion() {
  retryDiscussion.hidden = true;
  discussionStatus.textContent = 'Loading discussion…';
  try {
    const { posts } = await fetchJson('/api/discussion');
    renderPosts(posts);
    discussionStatus.textContent = posts.length ? '' : 'No discussion yet. You can start a thread or return to the chapter.';
  } catch {
    discussionStatus.textContent = 'Discussion is unavailable right now. You can keep reading or try again.';
    retryDiscussion.hidden = false;
  }
}

discussion.addEventListener('toggle', () => { if (discussion.open) void loadDiscussion(); });
retryDiscussion.addEventListener('click', loadDiscussion);
discussionForm.querySelector('[data-cancel-reply]').addEventListener('click', () => {
  clearParent();
  discussionForm.elements.text.focus();
});

for (const form of document.querySelectorAll('[data-feedback]')) {
  let lastPayload;
  let requestId;
  const button = form.querySelector('[type="submit"]');
  const status = form.querySelector('[data-submit-status]');
  const isDiscussion = form === discussionForm;
  const preparePayload = () => {
    const fields = Object.fromEntries(new FormData(form));
    return { ...fields, version: form.dataset.version, chapter: 'sample', visibility: form.dataset.feedback,
      section: form.elements.section.value, parentId: isDiscussion ? parent?.id : undefined,
      publicConsent: fields.publicConsent === 'on', confirmAudience: fields.confirmAudience === 'on' };
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const payload = preparePayload();
    const key = JSON.stringify(payload);
    if (key !== lastPayload || !requestId) requestId = crypto.randomUUID();
    lastPayload = key;
    button.disabled = true;
    status.textContent = 'Sending…';
    try {
      await fetchJson('/api/submissions', { ...payload, requestId });
      if (JSON.stringify(preparePayload()) === key) {
        form.reset();
        if (isDiscussion) clearParent();
      }
      requestId = undefined;
      status.textContent = isDiscussion ? 'Your comment is awaiting review.' : 'Your note was sent privately to Neil.';
    } catch (error) {
      status.textContent = `Your text is still here. ${error instanceof TypeError || error instanceof SyntaxError ? 'Try again when you’re connected.' : error.message}`;
    } finally {
      button.disabled = false;
    }
  });
}
