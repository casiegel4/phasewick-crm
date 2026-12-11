-- 005: Manager role (every record right, no Settings; rights in app/src/permissions.ts). SQLite cannot change a CHECK
-- in place, so users is rebuilt with the same columns, ids and rows. Foreign keys stay on (Durable Objects cannot turn
-- them off): checks are deferred to commit, the new users table restores every parent row, and sessions are copied
-- back because dropping users cascades to them.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE users_005 AS SELECT * FROM users;
CREATE TABLE sessions_005 AS SELECT * FROM sessions;
DROP TABLE users;

CREATE TABLE users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name             TEXT NOT NULL,
  role             TEXT NOT NULL CHECK (role IN ('Admin', 'Manager', 'Editor', 'Member', 'Viewer')),
  password_hash    TEXT NOT NULL,
  active           INTEGER NOT NULL DEFAULT 1,
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     INTEGER,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO users (id, email, name, role, password_hash, active, failed_attempts, locked_until, created_at)
  SELECT id, email, name, role, password_hash, active, failed_attempts, locked_until, created_at FROM users_005;
INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at)
  SELECT token_hash, user_id, csrf_token, created_at, expires_at FROM sessions_005 WHERE user_id IN (SELECT id FROM users);

DROP TABLE sessions_005;
DROP TABLE users_005;
