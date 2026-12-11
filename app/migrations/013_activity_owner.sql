-- 013: the account owner, the one user who sees everyone's activity. Everyone else, Admins included, sees only their own.
-- Additive only: a new column with a constant default, a partial unique index and a trigger. Independent of 009-012 and 014 (other branches), so it is safe in any merge order.
-- The flag is not tied to a role and no user API writes it; OWNER_EMAIL can move it at startup (app/src/owner.ts).

ALTER TABLE users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0;

-- At most one owner.
CREATE UNIQUE INDEX users_one_owner ON users(is_owner) WHERE is_owner = 1;

-- The original bootstrap account (the first Admin created by seed or setup) is the owner.
UPDATE users SET is_owner = 1 WHERE id = (SELECT MIN(id) FROM users);

-- On a fresh install the table is empty here, so the first account created afterwards (the seed's admin) becomes the owner.
CREATE TRIGGER users_first_owner AFTER INSERT ON users
WHEN NOT EXISTS (SELECT 1 FROM users WHERE is_owner = 1)
BEGIN UPDATE users SET is_owner = 1 WHERE id = NEW.id; END;
