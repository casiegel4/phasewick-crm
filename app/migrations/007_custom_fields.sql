-- 007: Admin-defined custom fields on partners, contacts and pursuits (Phase 1). Additive only: one new table and a JSON
-- column per record table with a constant default, so no existing row or column is rewritten. Runs after
-- 005_manager_role.sql and 006_followups.sql. The manageSchema capability is Admin-only and lives in app/src/permissions.ts (no rows needed).

CREATE TABLE custom_fields (
  id             TEXT PRIMARY KEY,
  entity         TEXT NOT NULL CHECK (entity IN ('partners','contacts','pursuits')),
  key            TEXT NOT NULL,
  label          TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  type           TEXT NOT NULL CHECK (type IN ('text','longtext','number','date','select','multiselect','checkbox','url','email','phone')),
  options        TEXT NOT NULL DEFAULT '[]',
  required       INTEGER NOT NULL DEFAULT 0,
  help           TEXT NOT NULL DEFAULT '' CHECK (length(help) <= 200),
  sort_order     INTEGER NOT NULL DEFAULT 0,
  show_in_list   INTEGER NOT NULL DEFAULT 0,
  show_on_record INTEGER NOT NULL DEFAULT 1,
  searchable     INTEGER NOT NULL DEFAULT 0,
  archived_at    TEXT,
  created_by     INTEGER,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (entity, key)
);

ALTER TABLE partners ADD COLUMN custom TEXT NOT NULL DEFAULT '{}';
ALTER TABLE contacts ADD COLUMN custom TEXT NOT NULL DEFAULT '{}';
ALTER TABLE pursuits ADD COLUMN custom TEXT NOT NULL DEFAULT '{}';
