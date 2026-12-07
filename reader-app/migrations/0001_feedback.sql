CREATE TABLE contributions (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  payload_digest TEXT NOT NULL,
  version TEXT NOT NULL,
  chapter TEXT NOT NULL,
  section TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'discussion')),
  status TEXT NOT NULL CHECK (status IN ('received', 'pending', 'approved', 'hidden')),
  parent_id TEXT REFERENCES contributions(id),
  root_id TEXT REFERENCES contributions(id),
  text TEXT NOT NULL,
  quote TEXT,
  display_name TEXT,
  public_consent INTEGER NOT NULL DEFAULT 0 CHECK (public_consent IN (0, 1)),
  reuse TEXT NOT NULL CHECK (reuse IN ('none', 'verbatim', 'attributed')),
  closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1)),
  saved INTEGER NOT NULL DEFAULT 0 CHECK (saved IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE INDEX contributions_thread ON contributions (version, visibility, status, parent_id, created_at);

CREATE TABLE contacts (
  contribution_id TEXT PRIMARY KEY REFERENCES contributions(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX contacts_expiry ON contacts (expires_at);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  contribution_id TEXT NOT NULL REFERENCES contributions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE INDEX reports_by_contribution ON reports (contribution_id);
