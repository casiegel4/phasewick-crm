-- 016: The capability a partner contributed to each pursuit we went after together (with an optional link to a technical
-- write-up), and the ledger that keeps automatic agreement-expiry follow-ups to one per partner, agreement and date.
-- Additive only: two new tables. Rows go with their partner or pursuit when either is deleted.

CREATE TABLE partner_contributions (
  id          TEXT PRIMARY KEY,
  partner     TEXT NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  pursuit     TEXT NOT NULL REFERENCES pursuits(id) ON DELETE CASCADE,
  capability  TEXT NOT NULL DEFAULT '',
  writeup     TEXT NOT NULL DEFAULT '',
  updated_by  INTEGER REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (partner, pursuit)
);
CREATE INDEX partner_contributions_pursuit ON partner_contributions(pursuit);

-- One row per reminder made. A rerun finds the row and adds nothing; a new expiration date is a new key. Deleting the
-- follow-up keeps the row, so a dismissed reminder does not come back for the same date.
CREATE TABLE agreement_reminders (
  partner     TEXT NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('ta', 'nda')),
  expires     TEXT NOT NULL,
  followup    TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (partner, kind, expires)
);
