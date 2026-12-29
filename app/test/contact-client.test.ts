// Client hub: contacts belong to a client (CLIENTS_ENABLED, 035_contact_client.sql). Siloed per client; ADD ONLY.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { buildAssistantContext } from "../src/ai-assistant.js";
import { migrate } from "../src/db.js";

test("migration 035_contact_client.sql is additive only and idempotent", async () => {
  const sql = fs.readFileSync(path.resolve(new URL("../migrations/035_contact_client.sql", import.meta.url).pathname), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(sql, /\bRENAME\b/i);
  assert.doesNotMatch(sql, /\bPRAGMA\b/i);
  assert.match(sql, /ALTER TABLE contacts ADD COLUMN client_id INTEGER NULL/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_contacts_client/i);

  const { db } = await setup();
  const rows = db.prepare("SELECT id, client_id FROM contacts").all() as any[];
  assert.ok(rows.length > 0);
  assert.ok(rows.every(r => r.client_id === null));
  // Re-running migrate() (setup() already ran it once) must not throw: ADD COLUMN is idempotent via the migrations table.
  assert.doesNotThrow(() => migrate(db));
});

test("flags-off: bootstrap contacts have no client_id/client_name key, and POST/PUT with client_id is ignored exactly like an unknown field", async () => {
  const { app, db } = await setup({ clientsEnabled: false });
  const a = await login(app, ADMIN);

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("clients" in boot, false);
  assert.ok(boot.contacts.length > 0);
  assert.ok(boot.contacts.every((c: any) => !("client_id" in c) && !("client_name" in c)));

  const created = await a.send("POST", "/api/contacts", { name: "No Client Flag", client_id: 999 });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal("client_id" in created.json(), false);
  const cid = created.json().id;
  const row = db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(cid) as any;
  assert.equal(row.client_id, null);

  const updated = await a.send("PUT", `/api/contacts/${cid}`, { name: "Updated Name", client_id: 999 });
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal("client_id" in updated.json(), false);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(cid) as any).client_id, null);
});

test("contacts CRUD with client_id: valid assigns and logs activity, invalid 400, unknown client 404, clearing unassigns and logs", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Acme Defense" })).json();

  // Invalid client_id -> 400
  const bad = await a.send("POST", "/api/contacts", { name: "Jordan Example", client_id: "not-a-number" });
  assert.equal(bad.statusCode, 400);

  // Unknown client -> 404
  const unknown = await a.send("POST", "/api/contacts", { name: "Jordan Example", client_id: 999999 });
  assert.equal(unknown.statusCode, 404);

  // Valid create with client_id
  const created = await a.send("POST", "/api/contacts", { name: "Jordan Example", client_id: client.id });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().client_id, client.id);
  assert.equal(created.json().client_name, "Acme Defense");
  const contactId = created.json().id;
  const log1 = activity(db).find(r => r.entity === "contact" && r.entity_id === contactId && r.action === "edit");
  assert.ok(log1, "expected an activity row for the assignment");
  assert.match(log1.summary, /Assigned contact "Jordan Example" to client #/);

  // Create without client_id -> null, no key surprises
  const bare = await a.send("POST", "/api/contacts", { name: "No Client Contact" });
  assert.equal(bare.statusCode, 201);
  assert.equal(bare.json().client_id, null);
  assert.equal(bare.json().client_name, null);

  // PUT with clientId (camelCase) accepted too
  const client2 = (await a.send("POST", "/api/clients", { name: "Beta Corp" })).json();
  const movedPut = await a.send("PUT", `/api/contacts/${contactId}`, { clientId: client2.id });
  assert.equal(movedPut.statusCode, 200, movedPut.body);
  assert.equal(movedPut.json().client_id, client2.id);
  assert.equal(movedPut.json().client_name, "Beta Corp");

  // PUT with invalid client_id -> 400, record unchanged
  const badPut = await a.send("PUT", `/api/contacts/${contactId}`, { client_id: -5 });
  assert.equal(badPut.statusCode, 400);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contactId) as any).client_id, client2.id);

  // Clear via null
  const cleared = await a.send("PUT", `/api/contacts/${contactId}`, { client_id: null });
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal(cleared.json().client_id, null);
  assert.equal(cleared.json().client_name, null);
  const log2 = activity(db).find(r => r.entity === "contact" && r.entity_id === contactId && r.action === "edit" && /Unassigned/.test(r.summary || ""));
  assert.ok(log2, "expected an activity row for the unassignment");

  // Clear via empty string too
  const assignAgain = await a.send("PUT", `/api/contacts/${contactId}`, { client_id: client.id });
  assert.equal(assignAgain.statusCode, 200);
  const clearedEmpty = await a.send("PUT", `/api/contacts/${contactId}`, { client_id: "" });
  assert.equal(clearedEmpty.statusCode, 200, clearedEmpty.body);
  assert.equal(clearedEmpty.json().client_id, null);

  // Bootstrap reflects client_id/client_name on contacts
  const boot = (await a.get("/api/bootstrap")).json();
  const bootContact = boot.contacts.find((c: any) => c.id === bare.json().id);
  assert.equal(bootContact.client_id, null);
  assert.equal(bootContact.client_name, null);
});

test("silo: a Member who cannot see client A gets no A-tied contacts in bootstrap and 404 on GET/PUT/DELETE of one; untied contacts still show", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "m1@example.com", "Member");
  const m1 = await login(app, "m1@example.com");

  const clientA = (await a.send("POST", "/api/clients", { name: "Admin Only Client" })).json();
  const hiddenContact = (await a.send("POST", "/api/contacts", { name: "Hidden Contact", client_id: clientA.id })).json();
  const untiedContact = (await m1.send("POST", "/api/contacts", { name: "Untied Contact" })).json();

  // Member's bootstrap excludes the client-A-tied contact but keeps the untied one
  const bootM1 = (await m1.get("/api/bootstrap")).json();
  assert.ok(!bootM1.contacts.some((c: any) => c.id === hiddenContact.id));
  assert.ok(bootM1.contacts.some((c: any) => c.id === untiedContact.id));

  // Direct GET/PUT/DELETE of the siloed contact all 404 for the Member
  assert.equal((await m1.get(`/api/contacts/${hiddenContact.id}`)).statusCode, 404);
  assert.equal((await m1.send("PUT", `/api/contacts/${hiddenContact.id}`, { name: "Hacked" })).statusCode, 404);
  assert.equal((await m1.send("DELETE", `/api/contacts/${hiddenContact.id}`)).statusCode, 404);

  // Admin (who can see client A) still sees and can operate on it
  assert.equal((await a.get(`/api/contacts/${hiddenContact.id}`)).statusCode, 200);
  assert.equal((await a.get(`/api/contacts/${hiddenContact.id}`)).json().client_name, "Admin Only Client");
});

test("GET /api/clients/:id returns only that client's contacts (no cross-leak), plus pursuitContacts, partners, followups, and contact activity", async () => {
  const { app } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);

  const clientA = (await a.send("POST", "/api/clients", { name: "Client A" })).json();
  const clientB = (await a.send("POST", "/api/clients", { name: "Client B" })).json();
  const contactA = (await a.send("POST", "/api/contacts", { name: "Alice A", role: "PM", org: "AgencyCo", client_id: clientA.id })).json();
  const contactB = (await a.send("POST", "/api/contacts", { name: "Bob B", client_id: clientB.id })).json();
  const untiedContact = (await a.send("POST", "/api/contacts", { name: "Untied Casey" })).json();
  const partnerRes = await a.send("POST", "/api/partners", { name: "Northwind Teaming", type: "Sub" });
  assert.equal(partnerRes.statusCode, 201, partnerRes.body);
  const partner = partnerRes.json();
  const pursuitARes = await a.send("POST", "/api/pursuits", {
    title: "Pursuit For A", client_id: clientA.id, contacts: [untiedContact.id], prime: partner.id
  });
  assert.equal(pursuitARes.statusCode, 201, pursuitARes.body);
  const pursuitA = pursuitARes.json();

  // No cross-leak: Client A's contacts list has only contactA
  const detailA = (await a.get(`/api/clients/${clientA.id}`)).json();
  assert.deepEqual(detailA.contacts.map((c: any) => c.id), [contactA.id]);
  assert.equal(detailA.contacts[0].name, "Alice A");

  // pursuitContacts: untied contact referenced on the pursuit, not contactB
  assert.ok(detailA.pursuitContacts.some((c: any) => c.id === untiedContact.id));
  assert.ok(!detailA.pursuitContacts.some((c: any) => c.id === contactB.id));
  const pc = detailA.pursuitContacts.find((c: any) => c.id === untiedContact.id);
  assert.deepEqual(pc.pursuitIds, [pursuitA.id]);

  // partners: prime partner referenced on the client's pursuit
  assert.ok(detailA.partners.some((p: any) => p.id === partner.id));
  const pEntry = detailA.partners.find((p: any) => p.id === partner.id);
  assert.deepEqual(pEntry.pursuitIds, [pursuitA.id]);

  // Client B has none of Client A's data
  const detailB = (await a.get(`/api/clients/${clientB.id}`)).json();
  assert.deepEqual(detailB.contacts.map((c: any) => c.id), [contactB.id]);
  assert.equal(detailB.pursuitContacts.length, 0);
  assert.equal(detailB.partners.length, 0);

  // followups: one tied to the pursuit, one tied to the contact
  const fuPursuit = (await a.send("POST", "/api/followups", { text: "Send proposal", type: "Email", due: "2026-12-01", pursuit: pursuitA.id })).json();
  const fuContact = (await a.send("POST", "/api/followups", { text: "Call Alice", type: "Call", due: "2026-12-02", contact: contactA.id })).json();
  const detailA2 = (await a.get(`/api/clients/${clientA.id}`)).json();
  const fuIds = detailA2.followups.map((f: any) => f.id);
  assert.ok(fuIds.includes(fuPursuit.id));
  assert.ok(fuIds.includes(fuContact.id));

  // contact activity: assigning contactA logged an entity='contact' row, now visible in the client's recentActivity
  assert.ok(detailA2.recentActivity.some((r: any) => r.entity === "contact" && r.entity_id === contactA.id));

  assert.ok(!("documents" in detailA2));
});

test("client delete unlinks its contacts in the same transaction; contacts are kept on the global Contacts page", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Deletable Client" })).json();
  const contact = (await a.send("POST", "/api/contacts", { name: "Stays Around", client_id: client.id })).json();

  const del = await a.send("DELETE", `/api/clients/${client.id}`);
  assert.equal(del.statusCode, 200, del.body);

  const row = db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contact.id) as any;
  assert.equal(row.client_id, null);
  const refetch = await a.get(`/api/contacts/${contact.id}`);
  assert.equal(refetch.statusCode, 200);
  assert.equal(refetch.json().client_id, null);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.ok(boot.contacts.some((c: any) => c.id === contact.id));
});

test("backup round-trip includes contacts.client_id; old backup without 035 restores; missing client nulls client_id", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Backup Client" })).json();
  const contact = (await a.send("POST", "/api/contacts", { name: "Backup Contact", client_id: client.id })).json();

  const backup = (await a.get("/api/backup/export")).json();
  assert.ok(backup.migrations.includes("035_contact_client.sql"));
  const backedUpContact = backup.tables.contacts.find((c: any) => c.id === contact.id);
  assert.equal(backedUpContact.client_id, client.id);

  // Wipe and restore
  await a.send("PUT", `/api/contacts/${contact.id}`, { client_id: null });
  await a.send("DELETE", `/api/clients/${client.id}`);
  const restored = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  const restoredContact = (await a.get(`/api/contacts/${contact.id}`)).json();
  assert.equal(restoredContact.client_id, client.id);

  // Old backup without 035_contact_client.sql / contacts.client_id still restores (trailing-optional migration).
  // 036_contact_linkedin.sql is newer still, so a backup this old predates it too.
  const oldBackup = JSON.parse(JSON.stringify(backup));
  oldBackup.migrations = oldBackup.migrations.filter((m: string) => m !== "035_contact_client.sql" && m !== "036_contact_linkedin.sql" && m !== "037_chats.sql" && m !== "038_user_prefs.sql" && m !== "039_ai_memory.sql" && m !== "040_saved_views_responses.sql" && m !== "041_proposal_jobs.sql" && m !== "042_session_idle.sql" && m !== "043_ai_providers.sql" && m !== "044_notify_email.sql" && m !== "045_capture_fields.sql" && m !== "046_pwin_pgo.sql" && m !== "047_dashboards.sql" && m !== "048_step_up.sql");
  for (const c of oldBackup.tables.contacts) delete c.client_id;
  const restoredOld = await a.send("POST", "/api/backup/restore", { backup: oldBackup, confirm: "RESTORE" });
  assert.equal(restoredOld.statusCode, 200, restoredOld.body);
  const afterOld = db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contact.id) as any;
  assert.equal(afterOld.client_id, null);

  // Missing client in the backup nulls contacts.client_id (clearMissingLinks), counted in "cleared"
  const assignAgain = await a.send("PUT", `/api/contacts/${contact.id}`, { client_id: client.id });
  assert.equal(assignAgain.statusCode, 200);
  const backup2 = (await a.get("/api/backup/export")).json();
  const cutClient = JSON.parse(JSON.stringify(backup2));
  cutClient.tables.clients = [];
  const dry = await a.send("POST", "/api/backup/restore", { backup: cutClient, dryRun: true });
  assert.equal(dry.statusCode, 200, dry.body);
  assert.ok(dry.json().cleared > 0);
  const restoredCut = await a.send("POST", "/api/backup/restore", { backup: cutClient, confirm: "RESTORE" });
  assert.equal(restoredCut.statusCode, 200, restoredCut.body);
  const afterCut = db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contact.id) as any;
  assert.equal(afterCut.client_id, null);
});

test("backup validation: an invalid contacts.client_id is rejected", async () => {
  const { app } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Validation Client" })).json();
  await a.send("POST", "/api/contacts", { name: "Val Contact", client_id: client.id });
  const backup = (await a.get("/api/backup/export")).json();
  const bad = JSON.parse(JSON.stringify(backup));
  bad.tables.contacts[0].client_id = -3;
  const res = await a.send("POST", "/api/backup/restore", { backup: bad, dryRun: true });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /contacts row \d+ has an invalid client_id/);
});

test("AI client context includes this client's contact names (role, org only); AI contact context includes its Client", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Acme Defense Corp" })).json();
  const contact = (await a.send("POST", "/api/contacts", { name: "Jordan Example", role: "PM", org: "AgencyCo", client_id: client.id })).json();

  const user = { id: 1, email: ADMIN, name: "admin", role: "Admin" as const };
  const clientCtx = buildAssistantContext(db, user, { type: "client", id: client.id }, { clientsEnabled: true });
  assert.equal(clientCtx.ok, true);
  if (clientCtx.ok) {
    assert.match(clientCtx.data, /Contacts:/);
    assert.match(clientCtx.data, /Jordan Example \(PM, AgencyCo\)/);
  }

  const contactCtx = buildAssistantContext(db, user, { type: "contact", id: contact.id }, { clientsEnabled: true });
  assert.equal(contactCtx.ok, true);
  if (contactCtx.ok) assert.match(contactCtx.data, /Client: Acme Defense Corp/);
});

test("AI contact context 404s when the contact is tied to a client the caller cannot see", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const m1Id = await addUser(db, "m1@example.com", "Member");
  const hiddenClient = (await a.send("POST", "/api/clients", { name: "Admin Secret Client" })).json();
  const hiddenContact = (await a.send("POST", "/api/contacts", { name: "Hidden Contact", client_id: hiddenClient.id })).json();

  const memberUser = { id: m1Id, email: "m1@example.com", name: "m1", role: "Member" as const };
  const res = buildAssistantContext(db, memberUser, { type: "contact", id: hiddenContact.id }, { clientsEnabled: true });
  assert.deepEqual(res, { ok: false, status: 404, error: "Not found." });
});

test("silo: contacts CSV export leaves out contacts tied to a client the caller cannot see; columns unchanged", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "m2@example.com", "Member");
  db.prepare("INSERT INTO role_permissions (role, capability, allowed) VALUES ('Member', 'export', 1)").run();
  const m2 = await login(app, "m2@example.com");
  const clientA = (await a.send("POST", "/api/clients", { name: "Admin Only Export Client" })).json();
  await a.send("POST", "/api/contacts", { name: "Hidden Export Contact", client_id: clientA.id });
  await m2.send("POST", "/api/contacts", { name: "Untied Export Contact" });

  const memberCsv = await m2.get("/api/export/contacts");
  assert.equal(memberCsv.statusCode, 200);
  assert.ok(!memberCsv.body.includes("Hidden Export Contact"));
  assert.ok(memberCsv.body.includes("Untied Export Contact"));
  const adminCsv = (await a.get("/api/export/contacts")).body;
  assert.ok(adminCsv.includes("Hidden Export Contact"));

  const { app: appOff } = await setup();
  const offCsv = (await (await login(appOff, ADMIN)).get("/api/export/contacts")).body;
  assert.equal(adminCsv.split(/\r?\n/)[0], offCsv.split(/\r?\n/)[0]);
});

test("contact client_id must be a JSON number: digit strings, fractions, booleans and other strings are 400; null and \"\" clear", async () => {
  const { app } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const cl = (await a.send("POST", "/api/clients", { name: "Typed Client" })).json();
  for (const bad of [String(cl.id), " 1", 1.5, -1, 0, true, "abc", [cl.id], { id: cl.id }]) {
    const r = await a.send("POST", "/api/contacts", { name: "Bad Type", client_id: bad });
    assert.equal(r.statusCode, 400, `POST client_id ${JSON.stringify(bad)}`);
  }
  const ok = await a.send("POST", "/api/contacts", { name: "Good Type", client_id: cl.id });
  assert.equal(ok.statusCode, 201);
  assert.equal(ok.json().client_id, cl.id);
  const id = ok.json().id;
  const badPut = await a.send("PUT", `/api/contacts/${id}`, { client_id: String(cl.id) });
  assert.equal(badPut.statusCode, 400);
  assert.equal((await a.get(`/api/contacts/${id}`)).json().client_id, cl.id, "rejected PUT leaves the link unchanged");
  assert.equal((await a.send("PUT", `/api/contacts/${id}`, { client_id: "" })).json().client_id, null);
  assert.equal((await a.send("PUT", `/api/contacts/${id}`, { client_id: cl.id })).json().client_id, cl.id);
  assert.equal((await a.send("PUT", `/api/contacts/${id}`, { client_id: null })).json().client_id, null);
  // Pursuits keep today's validation (unchanged by this fix).
  const pr = await a.send("POST", "/api/pursuits", { title: "String client pursuit", client_id: String(cl.id) });
  assert.equal(pr.statusCode, 201);
});
