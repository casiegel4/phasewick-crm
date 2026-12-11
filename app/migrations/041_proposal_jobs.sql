-- 041: Background pro proposal draft jobs (PROPOSAL_PRO_ENABLED, FOR-27b). Additive only.
-- One row per sectioned "full proposal" run started with `async: true` (ai-draft style "pro" or Chat Home's
-- draft-proposal / proposal-intent paths). The run persists progress here after every model call so the client can
-- poll GET /api/proposal-jobs/:id; the draft text itself lives only in pursuit_proposals. Private to the user who
-- started it (owner-only reads in app code); exported in backups like chats / ai_memories, never restored.
-- At most one status='running' row per user (partial unique index); races on start get SQLITE_CONSTRAINT → 409.

CREATE TABLE IF NOT EXISTS proposal_draft_jobs (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL,
  pursuit_id    TEXT NOT NULL,
  section_id    TEXT NOT NULL,
  chat_id       TEXT,
  status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'partial', 'failed')),
  step          INTEGER NOT NULL DEFAULT 0,
  total         INTEGER NOT NULL DEFAULT 8,
  message       TEXT NOT NULL DEFAULT '',
  missing_json  TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS proposal_draft_jobs_user_created ON proposal_draft_jobs(user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS proposal_draft_jobs_one_running ON proposal_draft_jobs(user_id) WHERE status = 'running';
