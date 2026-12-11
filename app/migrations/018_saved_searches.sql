-- 018: Per-user saved searches and watchlists for list pages. Additive only.

CREATE TABLE saved_searches (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity        TEXT NOT NULL CHECK (entity IN ('pursuits', 'partners', 'contacts', 'followups')),
  name          TEXT NOT NULL,
  filters       TEXT NOT NULL DEFAULT '{}',
  is_watchlist  INTEGER NOT NULL DEFAULT 0 CHECK (is_watchlist IN (0, 1)),
  last_seen_ids TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX saved_searches_user_entity ON saved_searches(user_id, entity);
