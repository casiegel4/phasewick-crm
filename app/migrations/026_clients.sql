-- 026: Clients, per-client pipeline stages, board card positions, and per-user layouts. Additive only.
-- Tables and columns exist on every instance; features are gated behind CLIENTS_ENABLED.

CREATE TABLE IF NOT EXISTS clients (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'Active',
  owner_user_id  INTEGER NULL REFERENCES users(id),
  created_by     INTEGER NULL REFERENCES users(id),
  sort_order     REAL NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS client_stages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  maps_to    TEXT NOT NULL,
  position   REAL NOT NULL,
  color      TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_stages_client ON client_stages(client_id, position);

ALTER TABLE pursuits ADD COLUMN client_id INTEGER NULL;
ALTER TABLE pursuits ADD COLUMN client_stage_id INTEGER NULL;
CREATE INDEX IF NOT EXISTS idx_pursuits_client ON pursuits(client_id);

CREATE TABLE IF NOT EXISTS board_positions (
  scope       TEXT NOT NULL,
  pursuit_id  TEXT NOT NULL,
  position    REAL NOT NULL,
  PRIMARY KEY (scope, pursuit_id)
);
CREATE INDEX IF NOT EXISTS idx_board_positions_scope ON board_positions(scope, position);

CREATE TABLE IF NOT EXISTS user_layouts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('dashboard', 'respond', 'pipeline', 'client-report')),
  layout_json  TEXT NOT NULL,
  shared       INTEGER NOT NULL DEFAULT 0,
  name         TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(user_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_user_layouts_kind_shared ON user_layouts(kind, shared);
