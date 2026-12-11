-- 040: Saved views may target Respond-by (responses). Recreate saved_searches so the CHECK allows the new entity.
-- Additive: existing rows are copied; no API behavior change for the four prior entities.

CREATE TABLE saved_searches_040 (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity        TEXT NOT NULL CHECK (entity IN ('pursuits', 'partners', 'contacts', 'followups', 'responses')),
  name          TEXT NOT NULL,
  filters       TEXT NOT NULL DEFAULT '{}',
  is_watchlist  INTEGER NOT NULL DEFAULT 0 CHECK (is_watchlist IN (0, 1)),
  last_seen_ids TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO saved_searches_040 (id, user_id, entity, name, filters, is_watchlist, last_seen_ids, created_at, updated_at)
  SELECT id, user_id, entity, name, filters, is_watchlist, last_seen_ids, created_at, updated_at FROM saved_searches;
DROP TABLE saved_searches;
ALTER TABLE saved_searches_040 RENAME TO saved_searches;
CREATE INDEX saved_searches_user_entity ON saved_searches(user_id, entity);
