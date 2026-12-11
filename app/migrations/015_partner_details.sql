-- 015: Partner details. Main contact name, phone and email; a SharePoint partnership folder link; current customers; an
-- expiration or renewal date beside each agreement status; requested support for subcontracts; and the consortium fields
-- (type, date joined, owner, official website). Additive only: new columns with constant defaults, so every existing row
-- keeps its values. Independent of 014 (another branch), so it is safe in any merge order.

ALTER TABLE partners ADD COLUMN contact_name TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN contact_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN contact_email TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN sharepoint TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN customers TEXT NOT NULL DEFAULT '[]';
ALTER TABLE partners ADD COLUMN ta_expires TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN nda_expires TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN requested_support TEXT NOT NULL DEFAULT '[]';
ALTER TABLE partners ADD COLUMN consortium_type TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN date_joined TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN consortium_owner TEXT NOT NULL DEFAULT '';
ALTER TABLE partners ADD COLUMN website TEXT NOT NULL DEFAULT '';
