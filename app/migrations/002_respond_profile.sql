-- 002: Respond-by queue, follow-ups, and the company profile that drives match scoring.

CREATE TABLE responses (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('RFI', 'Sources sought', 'Solicitation', 'Partner request')),
  title       TEXT NOT NULL,
  org         TEXT NOT NULL DEFAULT '',
  pursuit     TEXT NOT NULL DEFAULT '',
  owner       TEXT NOT NULL DEFAULT '',
  due         TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Drafting', 'Ready for review', 'Sent', 'Skipped')),
  draft       TEXT NOT NULL DEFAULT '',
  sent_by     TEXT NOT NULL DEFAULT '',
  sent_on     TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX responses_due ON responses(due);

CREATE TABLE followups (
  id          TEXT PRIMARY KEY,
  text        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'Task',
  due         TEXT NOT NULL DEFAULT '',
  owner       TEXT NOT NULL DEFAULT '',
  contact     TEXT NOT NULL DEFAULT '',
  pursuit     TEXT NOT NULL DEFAULT '',
  done        INTEGER NOT NULL DEFAULT 0,
  done_on     TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX followups_due ON followups(due);

-- Single-row table. Lists are JSON arrays.
CREATE TABLE company_profile (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  naics       TEXT NOT NULL DEFAULT '[]',
  set_asides  TEXT NOT NULL DEFAULT '[]',
  vehicles    TEXT NOT NULL DEFAULT '[]',
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO company_profile (id, naics, set_asides, vehicles)
  SELECT 1, COALESCE(json_extract(value, '$.naics'), '[]'), COALESCE(json_extract(value, '$.setAsides'), '[]'), COALESCE(json_extract(value, '$.vehicles'), '[]')
  FROM settings WHERE key = 'profile';
DELETE FROM settings WHERE key = 'profile';
