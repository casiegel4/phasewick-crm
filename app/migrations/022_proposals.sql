-- 022: Proposal templates and per-pursuit proposal sections. Additive only.

CREATE TABLE IF NOT EXISTS proposal_templates (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS pursuit_proposals (
  id          TEXT PRIMARY KEY,
  pursuit_id  TEXT NOT NULL REFERENCES pursuits(id),
  kind        TEXT NOT NULL DEFAULT 'Proposal' CHECK (kind IN ('RFI response', 'Market survey', 'White paper', 'Solution brief', 'Pitch deck outline', 'Proposal')),
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'In review', 'Final')),
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS pursuit_proposals_pursuit ON pursuit_proposals(pursuit_id);
