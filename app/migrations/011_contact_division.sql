-- 011: Division supported on contacts. Additive only. Touchpoints need no schema change: they are entries in the existing
-- contacts.log JSON list ({ id, d, type, by, text } plus an optional followup id), so earlier entries are kept as they are.

ALTER TABLE contacts ADD COLUMN division TEXT NOT NULL DEFAULT '';
