const list = document.querySelector('#inbox-items');
const filter = document.querySelector('#inbox-filter');
const status = document.querySelector('#inbox-status');
let items = [];

const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

async function doAction(button, item, action) {
  button.disabled = true;
  try {
    const response = await fetch('/api/inbox', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id, action }),
    });
    if (!response.ok) throw new Error('Action failed');
    if (!await refresh()) {
      status.textContent = 'Change saved. Refresh the inbox to see it.';
      return;
    }
    status.textContent = 'Change saved.';
    status.setAttribute('tabindex', '-1');
    status.focus();
  } catch {
    status.textContent = 'The change could not be confirmed. Refresh the inbox and try again.';
    button.disabled = false;
  }
}

function render() {
  const selection = filter.value;
  list.replaceChildren();
  const matching = items.filter(item => {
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
      parent.href = `#item-${item.parent_id}`;
      parent.addEventListener('click', () => { filter.value = 'discussion'; render(); });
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

async function refresh() {
  status.textContent = 'Loading feedback…';
  try {
    const response = await fetch('/api/inbox');
    if (!response.ok) throw new Error();
    ({ items } = await response.json());
    render();
    status.textContent = '';
  } catch {
    status.textContent = 'The inbox couldn’t load. Try again; nothing changed.';
    return false;
  }
  return true;
}

filter.addEventListener('change', render);
document.querySelector('#inbox-reload').addEventListener('click', refresh);
void refresh();
