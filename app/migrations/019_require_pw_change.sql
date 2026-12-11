-- 019: flag forcing a password change after first sign-in (e.g. owner_only seed). Existing rows stay 0.
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
