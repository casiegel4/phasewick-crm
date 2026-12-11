-- 021: Visual capability roadmap items linking pursuits to platforms and COCOMs. Additive only.
-- owner_user_id NULL = shared company roadmap; set = that user's individual roadmap.

CREATE TABLE IF NOT EXISTS roadmap_items (
  id TEXT PRIMARY KEY,
  pursuit_id TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  cocom TEXT NOT NULL DEFAULT 'Other',
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Planned',
  notes TEXT NOT NULL DEFAULT '',
  owner_user_id INTEGER REFERENCES users(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS roadmap_items_owner ON roadmap_items(owner_user_id);
CREATE INDEX IF NOT EXISTS roadmap_items_cocom ON roadmap_items(cocom);
CREATE INDEX IF NOT EXISTS roadmap_items_pursuit ON roadmap_items(pursuit_id);
