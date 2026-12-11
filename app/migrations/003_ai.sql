-- 003: AI assistance. One ai_usage row per attempted call (inserted as 'pending' before the request goes out, so
-- concurrent calls count toward the daily cap). `result` holds the feature's JSON output only: never the pasted input, never a secret.

CREATE TABLE ai_usage (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id        INTEGER,
  user_email     TEXT NOT NULL DEFAULT '',
  feature        TEXT NOT NULL,
  model          TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  ms             INTEGER NOT NULL DEFAULT 0,
  error          TEXT NOT NULL DEFAULT '',
  result         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX ai_usage_at ON ai_usage(at);

-- Latest AI fit score per pursuit. basis_updated_at is the pursuit's updated_at when scored, to spot stale suggestions.
CREATE TABLE ai_suggestions (
  pursuit_id        TEXT PRIMARY KEY,
  score             INTEGER NOT NULL,
  reason            TEXT NOT NULL,
  model             TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by        INTEGER,
  basis_updated_at  TEXT NOT NULL DEFAULT ''
);
