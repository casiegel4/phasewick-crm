-- 039: Per-user AI memory (AI_MEMORY_ENABLED) and narrative company-profile columns (COMPANY_PROFILE_ENABLED, run 3).
-- Additive only. ai_memories / ai_memory_settings are private to the user (export in backups, never restored —
-- same spirit as chats / user_prefs). company_profile already exists from 002_respond_profile.sql (match-score
-- NAICS / set-asides / vehicles); this migration only ADDs narrative text columns for the company voice profile.

CREATE TABLE IF NOT EXISTS ai_memories (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  text        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('fact', 'preference')),
  source      TEXT NOT NULL CHECK (source IN ('manual', 'chat')),
  chat_id     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS ai_memories_user_id ON ai_memories(user_id);

CREATE TABLE IF NOT EXISTS ai_memory_settings (
  user_id     INTEGER PRIMARY KEY,
  enabled     INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Narrative fields for COMPANY_PROFILE_ENABLED (no seed row; existing id=1 row keeps match-score lists).
ALTER TABLE company_profile ADD COLUMN capabilities TEXT NOT NULL DEFAULT '';
ALTER TABLE company_profile ADD COLUMN past_performance TEXT NOT NULL DEFAULT '';
ALTER TABLE company_profile ADD COLUMN certifications TEXT NOT NULL DEFAULT '';
ALTER TABLE company_profile ADD COLUMN key_people TEXT NOT NULL DEFAULT '';
ALTER TABLE company_profile ADD COLUMN differentiators TEXT NOT NULL DEFAULT '';
ALTER TABLE company_profile ADD COLUMN voice_tone TEXT NOT NULL DEFAULT '';
