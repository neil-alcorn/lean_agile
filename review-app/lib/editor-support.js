const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { issueId, validateIssue, issueBodyLimit } = require('./product-issue.mjs');

function buildVersion() {
  const root = path.resolve(__dirname, '..');
  const content = createHash('sha256');
  const files = ['server.js', ...['lib', 'public'].flatMap(dir =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => `${dir}/${entry.name}`).sort())];
  for (const file of files) content.update(file).update(fs.readFileSync(path.join(root, file)));
  return `editor-${content.digest('hex').slice(0, 12)}`;
}

function registerEditorSupport(app, express, { hosted, dataDir }) {
  const version = buildVersion();
  const directory = dataDir ? path.join(dataDir, 'product-issues') : path.join(os.homedir(), '.sane-editing-desk', 'product-issues');
  const read = id => {
    try { return JSON.parse(fs.readFileSync(path.join(directory, `${id}.json`), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const authorOnly = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (hosted && req.editorRole !== 'author') return res.status(403).json({ error: 'Only the author can read reports.' });
    next();
  };

  app.get('/api/product-info', (req, res) => {
    res.set('Cache-Control', 'private, no-store').json({ version, help: 'static', canReviewIssues: !hosted || req.editorRole === 'author' });
  });

  app.post('/api/product-issues', express.json({ limit: issueBodyLimit }), (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!hosted && req.get('Origin') !== `http://${req.get('Host')}`) return res.status(403).json({ error: 'Send this report from the Editing Desk.' });
    const issue = validateIssue(req.body, ['editor']);
    if (!issue) return res.status(400).json({ error: 'Check the description or the selected screenshot.' });
    const role = req.editorRole ?? 'local';
    const fingerprint = createHash('sha256').update(JSON.stringify([issue, req.editorEmail ?? null])).digest('hex');
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(path.join(directory, `${issue.id}.json`), JSON.stringify({
          ...issue, fingerprint, version, role, createdAt: Date.now(),
        }), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (read(issue.id)?.fingerprint !== fingerprint) return res.status(409).json({ error: 'Start a new report for changed content.' });
        return res.json({ id: issue.id });
      }
      res.status(201).json({ id: issue.id });
    } catch {
      res.status(503).json({ error: 'The private issue queue is temporarily unavailable.' });
    }
  });

  app.get('/api/product-issues', authorOnly, (_req, res) => {
    try {
      const files = fs.existsSync(directory) ? fs.readdirSync(directory) : [];
      const items = files.map(file => file.slice(0, -5)).filter(issueId).map(read).filter(Boolean)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 25)
        .map(({ fingerprint, screenshot, ...item }) => ({ ...item, hasScreenshot: Boolean(screenshot) }));
      res.json({ items });
    } catch {
      res.status(503).json({ error: 'The private issue queue is temporarily unavailable.' });
    }
  });
  app.get('/api/product-issues/:id/screenshot', authorOnly, (req, res) => {
    const screenshot = issueId(req.params.id) && read(req.params.id)?.screenshot;
    if (!screenshot) return res.status(404).end();
    res.type('png').set('X-Content-Type-Options', 'nosniff').send(Buffer.from(screenshot, 'base64'));
  });
}

module.exports = { registerEditorSupport };
