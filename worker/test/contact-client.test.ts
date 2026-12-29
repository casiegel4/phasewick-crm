// Worker mirror of app/test/contact-client.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { buildAssistantContext } from "../../app/src/ai-assistant.js";

test("Worker: migration 035_contact_client.sql is additive only and idempotent", async () => {
  const sql = fs.readFileSync(path.resolve(new URL("../../app/migrations/035_contact_client.sql", import.meta.url).pathname), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(sql, /\bRENAME\b/i);
  assert.doesNotMatch(sql, /\bPRAGMA\b/i);
  assert.match(sql, /ALTER TABLE contacts ADD COLUMN client_id INTEGER NULL/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_contacts_client/i);

  const { db } = await setup();
  const rows = db.prepare("SELECT id, client_id FROM contacts").all() as any[];
  assert.ok(rows.length > 0);
  assert.ok(rows.every(r => r.client_id === null));
});

test("Worker: flags-off bootstrap contacts have no client_id/client_name; POST/PUT with client_id is ignored", async () => {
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
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(cid) as any).client_id, null);

  const updated = await a.send("PUT", `/api/contacts/${cid}`, { name: "Updated Name", client_id: 999 });
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal("client_id" in updated.json(), false);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(cid) as any).client_id, null);
});

test("Worker: contacts CRUD with client_id (valid assigns + logs, invalid 400, unknown 404, clear unassigns + logs)", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Acme Defense" })).json();

  assert.equal((await a.send("POST", "/api/contacts", { name: "Jordan Example", client_id: "not-a-number" })).statusCode, 400);
  assert.equal((await a.send("POST", "/api/contacts", { name: "Jordan Example", client_id: 999999 })).statusCode, 404);

  const created = await a.send("POST", "/api/contacts", { name: "Jordan Example", client_id: client.id });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().client_id, client.id);
  assert.equal(created.json().client_name, "Acme Defense");
  const contactId = created.json().id;
  const log1 = activity(db).find(r => r.entity === "contact" && r.entity_id === contactId && r.action === "edit");
  assert.ok(log1, "expected an activity row for the assignment");
  assert.match(log1.summary, /Assigned contact "Jordan Example" to client #/);

  const bare = await a.send("POST", "/api/contacts", { name: "No Client Contact" });
  assert.equal(bare.json().client_id, null);
  assert.equal(bare.json().client_name, null);

  const client2 = (await a.send("POST", "/api/clients", { name: "Beta Corp" })).json();
  const movedPut = await a.send("PUT", `/api/contacts/${contactId}`, { clientId: client2.id });
  assert.equal(movedPut.statusCode, 200, movedPut.body);
  assert.equal(movedPut.json().client_id, client2.id);

  assert.equal((await a.send("PUT", `/api/contacts/${contactId}`, { client_id: -5 })).statusCode, 400);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contactId) as any).client_id, client2.id);

  const cleared = await a.send("PUT", `/api/contacts/${contactId}`, { client_id: null });
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal(cleared.json().client_id, null);
  const log2 = activity(db).find(r => r.entity === "contact" && r.entity_id === contactId && r.action === "edit" && /Unassigned/.test(r.summary || ""));
  assert.ok(log2, "expected an activity row for the unassignment");

  await a.send("PUT", `/api/contacts/${contactId}`, { client_id: client.id });
  const clearedEmpty = await a.send("PUT", `/api/contacts/${contactId}`, { client_id: "" });
  assert.equal(clearedEmpty.json().client_id, null);
});

test("Worker: silo: Member cannot see client A -> no A-tied contacts in bootstrap, 404 on GET/PUT/DELETE; untied contacts still show", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "m1@example.com", "Member");
  const m1 = await login(app, "m1@example.com");

  const clientA = (await a.send("POST", "/api/clients", { name: "Admin Only Client" })).json();
  const hiddenContact = (await a.send("POST", "/api/contacts", { name: "Hidden Contact", client_id: clientA.id })).json();
  const untiedContact = (await m1.send("POST", "/api/contacts", { name: "Untied Contact" })).json();

  const bootM1 = (await m1.get("/api/bootstrap")).json();
  assert.ok(!bootM1.contacts.some((c: any) => c.id === hiddenContact.id));
  assert.ok(bootM1.contacts.some((c: any) => c.id === untiedContact.id));

  assert.equal((await m1.get(`/api/contacts/${hiddenContact.id}`)).statusCode, 404);
  assert.equal((await m1.send("PUT", `/api/contacts/${hiddenContact.id}`, { name: "Hacked" })).statusCode, 404);
  assert.equal((await m1.send("DELETE", `/api/contacts/${hiddenContact.id}`)).statusCode, 404);
  assert.equal((await a.get(`/api/contacts/${hiddenContact.id}`)).statusCode, 200);
});

test("Worker: GET /api/clients/:id returns only that client's contacts (no cross-leak), plus pursuitContacts, partners, followups, and contact activity", async () => {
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

  const detailA = (await a.get(`/api/clients/${clientA.id}`)).json();
  assert.deepEqual(detailA.contacts.map((c: any) => c.id), [contactA.id]);
  assert.ok(detailA.pursuitContacts.some((c: any) => c.id === untiedContact.id));
  assert.ok(!detailA.pursuitContacts.some((c: any) => c.id === contactB.id));
  assert.ok(detailA.partners.some((p: any) => p.id === partner.id));

  const detailB = (await a.get(`/api/clients/${clientB.id}`)).json();
  assert.deepEqual(detailB.contacts.map((c: any) => c.id), [contactB.id]);
  assert.equal(detailB.pursuitContacts.length, 0);
  assert.equal(detailB.partners.length, 0);

  const fuPursuit = (await a.send("POST", "/api/followups", { text: "Send proposal", type: "Email", due: "2026-12-01", pursuit: pursuitA.id })).json();
  const fuContact = (await a.send("POST", "/api/followups", { text: "Call Alice", type: "Call", due: "2026-12-02", contact: contactA.id })).json();
  const detailA2 = (await a.get(`/api/clients/${clientA.id}`)).json();
  const fuIds = detailA2.followups.map((f: any) => f.id);
  assert.ok(fuIds.includes(fuPursuit.id));
  assert.ok(fuIds.includes(fuContact.id));
  assert.ok(detailA2.recentActivity.some((r: any) => r.entity === "contact" && r.entity_id === contactA.id));

  assert.ok(!("documents" in detailA2));
});

test("Worker: client delete unlinks its contacts; contacts are kept on the global Contacts page", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Deletable Client" })).json();
  const contact = (await a.send("POST", "/api/contacts", { name: "Stays Around", client_id: client.id })).json();

  assert.equal((await a.send("DELETE", `/api/clients/${client.id}`)).statusCode, 200);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contact.id) as any).client_id, null);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.ok(boot.contacts.some((c: any) => c.id === contact.id));
});

test("Worker: backup round-trip includes contacts.client_id; old backup without 035 restores; missing client nulls client_id", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Backup Client" })).json();
  const contact = (await a.send("POST", "/api/contacts", { name: "Backup Contact", client_id: client.id })).json();

  const backup = (await a.get("/api/backup/export")).json();
  assert.ok(backup.migrations.includes("035_contact_client.sql"));
  assert.equal(backup.tables.contacts.find((c: any) => c.id === contact.id).client_id, client.id);

  await a.send("PUT", `/api/contacts/${contact.id}`, { client_id: null });
  await a.send("DELETE", `/api/clients/${client.id}`);
  assert.equal((await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" })).statusCode, 200);
  assert.equal((await a.get(`/api/contacts/${contact.id}`)).json().client_id, client.id);

  // 036_contact_linkedin.sql is newer still, so a backup this old predates it too.
  const oldBackup = JSON.parse(JSON.stringify(backup));
  oldBackup.migrations = oldBackup.migrations.filter((m: string) => m !== "035_contact_client.sql" && m !== "036_contact_linkedin.sql" && m !== "037_chats.sql" && m !== "038_user_prefs.sql" && m !== "039_ai_memory.sql" && m !== "040_saved_views_responses.sql" && m !== "041_proposal_jobs.sql" && m !== "042_session_idle.sql" && m !== "043_ai_providers.sql" && m !== "044_notify_email.sql" && m !== "045_capture_fields.sql" && m !== "046_pwin_pgo.sql" && m !== "047_dashboards.sql" && m !== "048_step_up.sql");
  for (const c of oldBackup.tables.contacts) delete c.client_id;
  assert.equal((await a.send("POST", "/api/backup/restore", { backup: oldBackup, confirm: "RESTORE" })).statusCode, 200);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contact.id) as any).client_id, null);

  await a.send("PUT", `/api/contacts/${contact.id}`, { client_id: client.id });
  const backup2 = (await a.get("/api/backup/export")).json();
  const cutClient = JSON.parse(JSON.stringify(backup2));
  cutClient.tables.clients = [];
  const dry = await a.send("POST", "/api/backup/restore", { backup: cutClient, dryRun: true });
  assert.ok(dry.json().cleared > 0);
  assert.equal((await a.send("POST", "/api/backup/restore", { backup: cutClient, confirm: "RESTORE" })).statusCode, 200);
  assert.equal((db.prepare("SELECT client_id FROM contacts WHERE id = ?").get(contact.id) as any).client_id, null);
});

test("Worker: backup validation rejects an invalid contacts.client_id", async () => {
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

test("Worker: AI client context includes contact names; AI contact context includes its Client; 404s when client is hidden", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  const client = (await a.send("POST", "/api/clients", { name: "Acme Defense Corp" })).json();
  const contact = (await a.send("POST", "/api/contacts", { name: "Jordan Example", role: "PM", org: "AgencyCo", client_id: client.id })).json();

  const user = { id: 1, email: ADMIN, name: "admin", role: "Admin" as const };
  const clientCtx = buildAssistantContext(db, user, { type: "client", id: client.id }, { clientsEnabled: true });
  assert.equal(clientCtx.ok, true);
  if (clientCtx.ok) assert.match(clientCtx.data, /Jordan Example \(PM, AgencyCo\)/);

  const contactCtx = buildAssistantContext(db, user, { type: "contact", id: contact.id }, { clientsEnabled: true });
  assert.equal(contactCtx.ok, true);
  if (contactCtx.ok) assert.match(contactCtx.data, /Client: Acme Defense Corp/);

  const m1Id = await addUser(db, "m1@example.com", "Member");
  const hiddenClient = (await a.send("POST", "/api/clients", { name: "Admin Secret Client" })).json();
  const hiddenContact = (await a.send("POST", "/api/contacts", { name: "Hidden Contact", client_id: hiddenClient.id })).json();
  const memberUser = { id: m1Id, email: "m1@example.com", name: "m1", role: "Member" as const };
  assert.deepEqual(
    buildAssistantContext(db, memberUser, { type: "contact", id: hiddenContact.id }, { clientsEnabled: true }),
    { ok: false, status: 404, error: "Not found." }
  );
});

test("Worker: silo: contacts CSV export leaves out contacts tied to a client the caller cannot see; columns unchanged", async () => {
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

test("Worker: contact client_id must be a JSON number: digit strings, fractions, booleans and other strings are 400; null and \"\" clear", async () => {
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
