-- 006: Follow-ups can point at a partner, carry notes, and be owned by a user. Runs after 005_manager_role.sql.
-- Additive only: rows from 002 keep their team-member `owner` and get no owner_user.

ALTER TABLE followups ADD COLUMN partner TEXT NOT NULL DEFAULT '';
ALTER TABLE followups ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE followups ADD COLUMN owner_user INTEGER REFERENCES users(id);
CREATE INDEX followups_owner_user ON followups(owner_user);
CREATE INDEX followups_partner ON followups(partner);
