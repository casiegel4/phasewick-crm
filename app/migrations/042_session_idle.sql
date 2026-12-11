-- Idle sign-out: when the session was last used by a person. NULL means not yet touched; created_at counts instead.
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
