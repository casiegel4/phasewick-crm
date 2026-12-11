-- 014: contracts and task orders under a pursuit and/or partner, Admin-saved SAM.gov searches, the SAM.gov notices
-- already imported (dedupe by notice id), and where a pursuit came from. Additive only: new tables, and new pursuit
-- columns with constant defaults, so no existing row or column is rewritten. Independent of 009-013 (other branches), so it is safe in any merge order.

CREATE TABLE contracts (
  id          TEXT PRIMARY KEY,
  number      TEXT NOT NULL CHECK (length(number) BETWEEN 1 AND 60),
  vehicle     TEXT NOT NULL DEFAULT '',
  value       REAL,
  pop_start   TEXT NOT NULL DEFAULT '',
  pop_end     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'Active',
  pursuit     TEXT NOT NULL DEFAULT '',
  partner     TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX contracts_pursuit ON contracts(pursuit);
CREATE INDEX contracts_partner ON contracts(partner);

CREATE TABLE task_orders (
  id           TEXT PRIMARY KEY,
  contract_id  TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  number       TEXT NOT NULL CHECK (length(number) BETWEEN 1 AND 60),
  title        TEXT NOT NULL DEFAULT '',
  value        REAL,
  start_date   TEXT NOT NULL DEFAULT '',
  end_date     TEXT NOT NULL DEFAULT '',
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX task_orders_contract ON task_orders(contract_id);

-- Filters for the SAM.gov Opportunities API. naics is a JSON list of six-digit codes; set_aside is a SAM.gov set-aside code.
CREATE TABLE sam_searches (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  naics               TEXT NOT NULL DEFAULT '[]',
  set_aside           TEXT NOT NULL DEFAULT '',
  keywords            TEXT NOT NULL DEFAULT '',
  posted_within_days  INTEGER NOT NULL DEFAULT 7 CHECK (posted_within_days BETWEEN 1 AND 365),
  active              INTEGER NOT NULL DEFAULT 1,
  created_by          INTEGER REFERENCES users(id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One row per SAM.gov notice ever imported. It stays when the pursuit is deleted (pursuit_id is cleared), so a deleted
-- notice is not imported again.
CREATE TABLE sam_notices (
  notice_id    TEXT PRIMARY KEY,
  pursuit_id   TEXT NOT NULL DEFAULT '',
  search_id    TEXT NOT NULL DEFAULT '',
  title        TEXT NOT NULL DEFAULT '',
  link         TEXT NOT NULL DEFAULT '',
  posted_date  TEXT NOT NULL DEFAULT '',
  imported_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX sam_notices_pursuit ON sam_notices(pursuit_id);

-- Where a pursuit came from: '' for one added in the app, 'SAM.gov' with the notice id and link for an imported one.
ALTER TABLE pursuits ADD COLUMN source TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN source_id TEXT NOT NULL DEFAULT '';
ALTER TABLE pursuits ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
