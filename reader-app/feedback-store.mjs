// A descendant is visible only while its full ancestry is approved.
const visible = `WITH RECURSIVE visible AS (
  SELECT id, id AS thread_id, closed FROM contributions
    WHERE visibility = 'discussion' AND status = 'approved' AND parent_id IS NULL AND version = ?
  UNION ALL
  SELECT child.id, visible.thread_id, visible.closed FROM contributions child
    JOIN visible ON child.parent_id = visible.id
    WHERE child.visibility = 'discussion' AND child.status = 'approved'
)`;

const inboxFilters = new Map([
  ['all', '1'],
  ['private', "messages.visibility = 'private'"],
  ['discussion', "messages.visibility = 'discussion'"],
  ['pending', "messages.status = 'pending'"],
  ['saved', 'messages.saved = 1'],
]);
const inboxPageSize = 100;

export function feedbackStore(db) {
  const query = (sql, ...values) => db.prepare(sql).bind(...values);
  const publicPosts = version => query(`${visible}
    SELECT c.id, c.parent_id, c.section, c.text, c.display_name, c.created_at, visible.closed
    FROM visible JOIN contributions c ON c.id = visible.id ORDER BY c.created_at, c.rowid`, version).all();

  async function submit(entry, digest, now, expires) {
    const id = crypto.randomUUID();
    const statement = query(`${visible}
      INSERT INTO contributions (id, request_id, payload_digest, version, chapter, section, visibility, status,
        parent_id, root_id, text, quote, display_name, public_consent, reuse, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT thread_id FROM visible WHERE id = ?), ?, ?, ?, ?, ?, ?
      WHERE ? IS NULL OR EXISTS (SELECT 1 FROM visible JOIN contributions c ON c.id = visible.id
        WHERE visible.id = ? AND visible.closed = 0 AND c.section = ? AND c.chapter = ?)
      ON CONFLICT(request_id) DO NOTHING`, entry.version, id, entry.requestId, digest, entry.version, entry.chapter,
    entry.section, entry.visibility, entry.visibility === 'private' ? 'received' : 'pending', entry.parentId,
    entry.parentId, entry.text, entry.quote, entry.displayName, Number(entry.publicConsent), entry.reuse, now,
    entry.parentId, entry.parentId, entry.section, entry.chapter);
    const statements = [statement];
    if (entry.contact) {
      statements.push(query(`INSERT INTO contacts (contribution_id, email, expires_at)
        SELECT id, ?, ? FROM contributions WHERE id = ?`, entry.contact, expires, id));
    }
    statements.push(query('SELECT id, payload_digest FROM contributions WHERE request_id = ?', entry.requestId));
    const results = await db.batch(statements);
    const [stored] = results.at(-1).results;
    if (!stored || stored.payload_digest !== digest) return null;
    return { id: stored.id, created: id === stored.id };
  }

  async function report(version, id, now) {
    const result = await query(`${visible} INSERT INTO reports (id, contribution_id, created_at)
      SELECT ?, visible.id, ? FROM visible WHERE visible.id = ?`, version, crypto.randomUUID(), now, id).run();
    return result.meta.changes > 0;
  }

  async function inbox(now, { scope, before, id }) {
    const filter = id ? 'messages.id = ?' : inboxFilters.get(scope);
    const boundary = before ? 'AND (messages.created_at, messages.rowid) < (?, ?)' : '';
    const { results } = await query(`SELECT messages.rowid AS cursor_row, messages.id, messages.version, messages.chapter, messages.section,
      messages.visibility, messages.status, messages.parent_id, messages.root_id, messages.text,
      messages.quote, messages.display_name, messages.public_consent, messages.reuse, messages.closed,
      messages.saved, messages.created_at, c.email,
      (SELECT COUNT(*) FROM reports r WHERE r.contribution_id = messages.id) AS reports
    FROM contributions messages LEFT JOIN contacts c ON c.contribution_id = messages.id AND c.expires_at > ?
    WHERE ${filter} ${boundary}
    ORDER BY messages.created_at DESC, messages.rowid DESC LIMIT ?`,
    now, ...(id ? [id] : []), ...(before ?? []), id ? 1 : inboxPageSize + 1).all();
    const last = results[inboxPageSize - 1];
    return {
      items: results.slice(0, inboxPageSize).map(({ cursor_row, ...item }) => item),
      nextCursor: results.length > inboxPageSize ? `${last.created_at}:${last.cursor_row}` : null,
    };
  }

  async function moderate(id, action) {
    const updates = {
      save: "UPDATE contributions SET saved = 1 WHERE id = ?",
      approve: "UPDATE contributions SET status = 'approved' WHERE id = ? AND visibility = 'discussion'",
      hide: "UPDATE contributions SET status = 'hidden' WHERE id = ? AND visibility = 'discussion'",
      close: "UPDATE contributions SET closed = 1 WHERE id = ? AND visibility = 'discussion' AND parent_id IS NULL",
    };
    const result = await query(updates[action], id).run();
    return result.meta.changes > 0;
  }

  const purge = now => query('DELETE FROM contacts WHERE expires_at <= ?', now).run();
  return { publicPosts, submit, report, inbox, moderate, purge };
}
