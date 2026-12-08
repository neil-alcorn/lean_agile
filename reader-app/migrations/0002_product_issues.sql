CREATE TABLE product_issues (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  route TEXT NOT NULL CHECK (route IN ('reader', 'inbox')),
  description TEXT NOT NULL,
  version TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('reader', 'author')),
  screenshot TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX product_issues_recent ON product_issues (created_at);
