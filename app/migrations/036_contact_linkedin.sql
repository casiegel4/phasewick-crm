-- 036: LinkedIn connections import (LINKEDIN_IMPORT_ENABLED). Additive only.
-- contacts.linkedin_url / connected_on: blank for every existing contact; exposed on the contacts API and record
-- page only when the flag is on (see src/linkedin.ts). import_batches.source distinguishes a LinkedIn import
-- ("linkedin") from a plain contacts import in the import history, while batch.kind stays "contacts" so it keeps
-- satisfying the existing `kind IN ('partners', 'contacts')` check and the contacts/partners import_batch_id
-- foreign keys below without widening either.

ALTER TABLE contacts ADD COLUMN linkedin_url TEXT NOT NULL DEFAULT '';
ALTER TABLE contacts ADD COLUMN connected_on TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_contacts_linkedin_url ON contacts(linkedin_url);

ALTER TABLE import_batches ADD COLUMN source TEXT NOT NULL DEFAULT '';
