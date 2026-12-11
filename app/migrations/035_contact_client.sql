-- 035: contacts.client_id, so a contact can belong to a client (CLIENTS_ENABLED). Additive only.

ALTER TABLE contacts ADD COLUMN client_id INTEGER NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_client ON contacts(client_id);
