-- 037: Chat Home — private per-user AI chat threads, their messages, and a cached text extraction for client files
-- so chat answers can cite file contents without re-reading bytes on every question. Additive only, gated behind
-- CHAT_HOME_ENABLED. chats/chat_messages are private to the user who owns the chat (checked in app code, never a
-- cross-user join); client_file_text is keyed by client_files.id and holds no bytes, only extracted text.

CREATE TABLE IF NOT EXISTS chats (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  title       TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS chats_user_updated ON chats(user_id, updated_at);

CREATE TABLE IF NOT EXISTS chat_messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id       TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content       TEXT NOT NULL,
  sources_json  TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id);

-- Cached best-effort text extraction for a ready client file (see app/src/doc-text.ts), so a chat question does not
-- re-extract the same file's bytes every time. One row per file_id; status mirrors extractText()'s result kind.
CREATE TABLE IF NOT EXISTS client_file_text (
  file_id       TEXT PRIMARY KEY,
  status        TEXT NOT NULL CHECK(status IN ('ok', 'empty', 'unsupported', 'error')),
  text          TEXT NOT NULL DEFAULT '',
  chars         INTEGER NOT NULL DEFAULT 0,
  extracted_at  TEXT
);
