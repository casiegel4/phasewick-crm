-- 012: 'Market Survey' as a Respond-by kind. SQLite cannot change a CHECK in place, so responses is rebuilt with the same
-- columns, ids and rows, and a CHECK that accepts every earlier kind plus the new one. No table references responses, and
-- foreign keys stay on (Durable Objects cannot turn them off): created_by still points at users, which are not touched.

CREATE TABLE responses_012 AS SELECT * FROM responses;
DROP TABLE responses;

CREATE TABLE responses (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('RFI', 'Market Survey', 'Sources sought', 'Solicitation', 'Partner request')),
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

INSERT INTO responses (id, kind, title, org, pursuit, owner, due, status, draft, sent_by, sent_on, created_by, created_at, updated_at)
  SELECT id, kind, title, org, pursuit, owner, due, status, draft, sent_by, sent_on, created_by, created_at, updated_at FROM responses_012;

DROP TABLE responses_012;
