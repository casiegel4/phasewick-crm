-- 038: Per-user UI prefs (theme) from a retired feature; the table stays, unused. Additive only.
-- One row per signed-in user; never CRM record data. Exported in backups but never restored
-- (same spirit as chats / chat_messages — private to the user, not shared CRM state).

CREATE TABLE IF NOT EXISTS user_prefs (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme       TEXT NOT NULL CHECK (theme IN ('light', 'dark', 'system')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
