-- 023: Opportunity (pursuit) CSV/Excel imports. Purely additive: creates pursuit_import_batches
-- (leaving import_batches untouched) and adds import_batch_id on pursuits so pursuit imports can be tracked and undone.

CREATE TABLE IF NOT EXISTS pursuit_import_batches (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL DEFAULT 'pursuits',
  filename    TEXT NOT NULL DEFAULT '',
  row_count   INTEGER NOT NULL DEFAULT 0,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  undone_at   TEXT,
  undone_by   INTEGER REFERENCES users(id)
);

ALTER TABLE pursuits ADD COLUMN import_batch_id TEXT;
CREATE INDEX IF NOT EXISTS pursuits_batch ON pursuits(import_batch_id);
