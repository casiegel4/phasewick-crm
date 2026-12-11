-- 001: users, sessions, CRM records, import batches, append-only activity log.

CREATE TABLE users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name             TEXT NOT NULL,
  role             TEXT NOT NULL CHECK (role IN ('Admin', 'Editor', 'Member', 'Viewer')),
  password_hash    TEXT NOT NULL,
  active           INTEGER NOT NULL DEFAULT 1,
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     INTEGER,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE team (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  role  TEXT NOT NULL DEFAULT ''
);

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

CREATE TABLE import_batches (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('partners', 'contacts')),
  filename    TEXT NOT NULL DEFAULT '',
  row_count   INTEGER NOT NULL DEFAULT 0,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  undone_at   TEXT,
  undone_by   INTEGER REFERENCES users(id)
);

CREATE TABLE partners (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  type             TEXT NOT NULL DEFAULT 'Sub',
  uei              TEXT NOT NULL DEFAULT '',
  caps             TEXT NOT NULL DEFAULT '[]',
  vehicles         TEXT NOT NULL DEFAULT '[]',
  ta               TEXT NOT NULL DEFAULT 'Not started',
  nda              TEXT NOT NULL DEFAULT 'Not started',
  contact          TEXT NOT NULL DEFAULT '',
  notes            TEXT NOT NULL DEFAULT '',
  history          TEXT NOT NULL DEFAULT '[]',
  created_by       INTEGER REFERENCES users(id),
  import_batch_id  TEXT REFERENCES import_batches(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX partners_batch ON partners(import_batch_id);

CREATE TABLE contacts (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  role             TEXT NOT NULL DEFAULT '',
  org              TEXT NOT NULL DEFAULT '',
  kind             TEXT NOT NULL DEFAULT 'Government',
  owner            TEXT NOT NULL DEFAULT '',
  email            TEXT NOT NULL DEFAULT '',
  phone            TEXT NOT NULL DEFAULT '',
  notes            TEXT NOT NULL DEFAULT '',
  log              TEXT NOT NULL DEFAULT '[]',
  created_by       INTEGER REFERENCES users(id),
  import_batch_id  TEXT REFERENCES import_batches(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX contacts_batch ON contacts(import_batch_id);

CREATE TABLE pursuits (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  agency        TEXT NOT NULL DEFAULT '',
  solicitation  TEXT NOT NULL DEFAULT '',
  naics         TEXT NOT NULL DEFAULT '',
  type          TEXT NOT NULL DEFAULT '',
  set_aside     TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'Prime',
  route         TEXT NOT NULL DEFAULT 'Own bid',
  vehicle       TEXT NOT NULL DEFAULT '',
  prime         TEXT NOT NULL DEFAULT '',
  partners      TEXT NOT NULL DEFAULT '[]',
  contacts      TEXT NOT NULL DEFAULT '[]',
  stage         TEXT NOT NULL DEFAULT 'Identified',
  owner         TEXT NOT NULL DEFAULT '',
  priority      TEXT NOT NULL DEFAULT 'Medium',
  due           TEXT NOT NULL DEFAULT '',
  bid           TEXT NOT NULL DEFAULT 'Pending',
  bid_reason    TEXT NOT NULL DEFAULT '',
  incumbent     TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  created       TEXT NOT NULL DEFAULT '',
  closed        TEXT NOT NULL DEFAULT '',
  history       TEXT NOT NULL DEFAULT '[]',
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE activity_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id     INTEGER,
  user_email  TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL DEFAULT '',
  entity_id   TEXT NOT NULL DEFAULT '',
  summary     TEXT NOT NULL DEFAULT '',
  changes     TEXT NOT NULL DEFAULT '{}',
  ip          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX activity_at ON activity_log(at);

CREATE TRIGGER activity_log_no_update BEFORE UPDATE ON activity_log
BEGIN SELECT RAISE(ABORT, 'activity_log is append-only'); END;
CREATE TRIGGER activity_log_no_delete BEFORE DELETE ON activity_log
BEGIN SELECT RAISE(ABORT, 'activity_log is append-only'); END;
