const list = document.querySelector('#inbox-items');
const filter = document.querySelector('#inbox-filter');
const status = document.querySelector('#inbox-status');
const older = document.querySelector('#inbox-older');
let items = [];
let nextCursor = null;
let loadVersion = 0;
const linkedId = new URLSearchParams(location.search).get('id');
if (linkedId) {
  document.querySelector('#inbox-back').hidden = false;
  filter.closest('label').hidden = true;
}

const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

async function doAction(button, item, action) {
  const version = loadVersion;
  button.disabled = true;
  try {
    const response = await fetch('/api/inbox', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id, action }),
    });
    if (!response.ok) throw new Error('Action failed');
    const updated = await fetch(`/api/inbox?id=${encodeURIComponent(item.id)}`).catch(() => null);
    const latest = updated?.ok ? await updated.json().catch(() => null) : null;
    if (version !== loadVersion) return;
    if (!latest?.items?.[0]) {
      status.textContent = 'Change saved. Refresh the inbox to see it.';
      return;
    }
    items = items.map(current => current.id === item.id ? latest.items[0] : current);
    render();
    status.textContent = 'Change saved.';
    status.setAttribute('tabindex', '-1');
    status.focus();
  } catch {
    if (version !== loadVersion) return;
    status.textContent = 'The change could not be confirmed. Refresh the inbox and try again.';
    button.disabled = false;
  }
}

function render() {
  const selection = filter.value;
  list.replaceChildren();
  const matching = linkedId ? items : items.filter(item => {
    if (selection === 'saved') return item.saved;
    if (selection === 'pending') return item.status === 'pending';
    return item.visibility === selection;
  });
  if (!matching.length) list.append(element('p', 'No feedback waiting for review.'));
  for (const item of matching) {
    const card = document.createElement('article');
    card.id = `item-${item.id}`;
    card.className = 'thread-post';
    const passage = element('a', `Read passage · ${item.section.replaceAll('-', ' ')}`);
    passage.href = `/#${item.section}`;
    card.append(element('h2', item.display_name || 'Anonymous reader'), passage,
      element('p', `${item.version} · ${item.status}${item.closed ? ' · thread closed' : ''}${item.reports ? ` · ${item.reports} reports` : ''}`),
      element('p', item.text));
    if (item.quote) card.append(element('blockquote', item.quote));
    if (item.parent_id) {
      const parent = element('a', 'Review parent comment');
      parent.href = `?id=${encodeURIComponent(item.parent_id)}#item-${item.parent_id}`;
      card.append(parent);
    }
    if (item.email) card.append(element('p', `Private contact: ${item.email}`));
    const reuse = { none: 'Ask before quoting', verbatim: 'May quote without attribution', attributed: 'May quote with the provided name' };
    card.append(element('p', reuse[item.reuse]));
    if (item.visibility === 'discussion') card.append(element('p', item.public_consent ? 'Public discussion permission given' : 'Invited audience only'));
    const actions = document.createElement('div');
    actions.className = 'inbox-toolbar';
    const action = (label, actionName) => {
      const button = element('button', label);
      button.type = 'button';
      button.addEventListener('click', () => doAction(button, item, actionName));
      actions.append(button);
    };
    if (item.visibility === 'discussion') {
      if (item.status !== 'approved') action('Approve for discussion', 'approve');
      if (item.status !== 'hidden') action('Hide comment', 'hide');
      if (!item.parent_id && !item.closed) action('Close thread', 'close');
    }
    if (!item.saved) action('Save for book review', 'save');
    else actions.append(element('span', 'Saved for book review'));
    card.append(actions);
    list.append(card);
  }
}

async function refresh({ append = false } = {}) {
  const version = ++loadVersion;
  const params = new URLSearchParams(linkedId ? { id: linkedId } : { scope: filter.value });
  if (append) params.set('before', nextCursor);
  else {
    nextCursor = null;
    older.hidden = true;
    list.replaceChildren();
  }
  older.disabled = true;
  status.textContent = 'Loading feedback…';
  try {
    const response = await fetch(`/api/inbox?${params}`);
    if (!response.ok) throw new Error();
    const page = await response.json();
    if (version !== loadVersion) return;
    items = append ? items.concat(page.items) : page.items;
    nextCursor = page.nextCursor;
    render();
    status.textContent = append ? `Loaded ${page.items.length} older contributions.` : linkedId ? 'Showing the linked contribution.' : '';
    if (append) {
      const first = document.getElementById(`item-${page.items[0]?.id}`);
      first?.setAttribute('tabindex', '-1');
      first?.focus();
    }
  } catch {
    if (version === loadVersion) status.textContent = 'The inbox couldn’t load. Try again.';
  } finally {
    if (version === loadVersion) {
      older.hidden = !nextCursor;
      older.disabled = false;
    }
  }
}

filter.addEventListener('change', () => void refresh());
document.querySelector('#inbox-reload').addEventListener('click', () => void refresh());
older.addEventListener('click', () => void refresh({ append: true }));
void refresh();
