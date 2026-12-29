-- 047: Custom Home dashboards, and one row per day of pipeline totals for the over-time charts. Additive only.
-- dashboards: many per person. `base` is '' for a person's own dashboard, or the key of the ready-made tab it replaces.
-- layout_json holds widget choices only (types, widths, filters), never record data; app/src/dashboards.ts validates it.
CREATE TABLE IF NOT EXISTS dashboards (
  id           TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  base         TEXT NOT NULL DEFAULT '',
  layout_json  TEXT NOT NULL,
  shared       INTEGER NOT NULL DEFAULT 0,
  hidden       INTEGER NOT NULL DEFAULT 0,
  position     REAL NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_dashboards_user ON dashboards(user_id, position);
CREATE INDEX IF NOT EXISTS idx_dashboards_shared ON dashboards(shared);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboards_user_base ON dashboards(user_id, base) WHERE base <> '';

-- groups_json: [{ stage, role, count, value, weighted }] for the open stages, totals only (no names or record ids).
CREATE TABLE IF NOT EXISTS pipeline_snapshots (
  day          TEXT PRIMARY KEY,
  groups_json  TEXT NOT NULL,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
