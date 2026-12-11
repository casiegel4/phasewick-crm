-- 044: Forgot password (one-time emailed reset links) and the morning follow-up reminder email.
-- password_resets holds only a SHA-256 of each link's token, never the token itself. Like sessions, it is a login
-- secret: never exported in a backup and never restored. users.followup_emails is each person's own switch for the
-- reminder email (on by default; the email only goes out when FOLLOWUP_EMAILS_ENABLED is on for the site).
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
ALTER TABLE users ADD COLUMN followup_emails INTEGER NOT NULL DEFAULT 1;
