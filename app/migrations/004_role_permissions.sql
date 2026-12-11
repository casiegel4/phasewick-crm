-- 004: Per-role permission overrides set by an Admin in Settings. Only cells that differ from the built-in defaults
-- (app/src/permissions.ts) are stored; no rows means every role has its default rights.

CREATE TABLE role_permissions (
  role        TEXT NOT NULL,
  capability  TEXT NOT NULL,
  allowed     INTEGER NOT NULL,
  updated_by  INTEGER,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (role, capability)
);
