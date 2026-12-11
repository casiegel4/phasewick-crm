-- 008: multi-factor authentication (authenticator-app codes and recovery codes), single sign-on links, and how each
-- session was signed in. Additive only: new nullable columns with no default rewrite, a session column with a constant
-- default, and new tables. Runs after 007_custom_fields.sql.

-- TOTP secret, sealed with MFA_ENCRYPTION_KEY when set ("enc1:..."), otherwise "plain:...". NULL means MFA is off.
ALTER TABLE users ADD COLUMN mfa_secret TEXT;
ALTER TABLE users ADD COLUMN mfa_enabled_at TEXT;
-- Highest time step accepted so far, so a code cannot be used twice.
ALTER TABLE users ADD COLUMN mfa_last_step INTEGER;
-- Secret shown on the setup screen, kept until the first code confirms it.
ALTER TABLE users ADD COLUMN mfa_pending_secret TEXT;
ALTER TABLE users ADD COLUMN sso_issuer TEXT;
ALTER TABLE users ADD COLUMN sso_subject TEXT;
ALTER TABLE users ADD COLUMN password_changed_at TEXT;
CREATE UNIQUE INDEX users_sso_identity ON users(sso_issuer, sso_subject) WHERE sso_subject IS NOT NULL;

-- password, mfa (password plus a second factor) or sso. Sessions from before this migration were password sessions.
ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password';

-- One-time recovery codes: only SHA-256 hashes are stored.
CREATE TABLE mfa_recovery_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  used_at     TEXT
);
CREATE INDEX mfa_recovery_codes_user ON mfa_recovery_codes(user_id);

-- The step between a correct password and a full session: enter a code (mfa) or set up MFA first (enroll).
CREATE TABLE auth_challenges (
  token_hash      TEXT PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('mfa', 'enroll')),
  pending_secret  TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL
);
CREATE INDEX auth_challenges_user ON auth_challenges(user_id);

-- One row per SSO sign-in in progress (state, nonce and PKCE verifier), deleted when the provider sends the user back.
CREATE TABLE sso_states (
  state_hash     TEXT PRIMARY KEY,
  nonce          TEXT NOT NULL,
  code_verifier  TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL
);
