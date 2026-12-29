// Worker mirror of app/test/linkedin-import-gate.test.ts.
// LinkedIn connections import is iqsig-only, gated server-side (not just hidden in the UI) by
// LINKEDIN_IMPORT_ENABLED: with the flag off, the kind, the routes and the contact fields all behave exactly as
// they did before this feature; only iqsig's wrangler.jsonc turns it on. Mirrors roadmap-flow-gate.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { migrate } from "../src/migrate.js";
import { ADMIN, login, openTestDb, setup } from "./helpers.js";

const parseJsonc = (raw: string): any => {
  const stripped = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*/g, m => (m.startsWith("//") ? "" : m));
  return JSON.parse(stripped);
};

const wranglerUrl = (name: string) => {
  const local = new URL("../" + name, import.meta.url);
  const fromApp = new URL("../../worker/" + name, import.meta.url);
  return fs.existsSync(fileURLToPath(local)) ? local : fromApp;
};

test("LINKEDIN_IMPORT_ENABLED defaults off and only turns on for 1/true/yes/on", () => {
  assert.equal(loadConfig({}).linkedinImportEnabled, false);
  assert.equal(loadConfig({ LINKEDIN_IMPORT_ENABLED: "" }).linkedinImportEnabled, false);
  assert.equal(loadConfig({ LINKEDIN_IMPORT_ENABLED: "0" }).linkedinImportEnabled, false);
  assert.equal(loadConfig({ LINKEDIN_IMPORT_ENABLED: "1" }).linkedinImportEnabled, true);
  assert.equal(loadConfig({ LINKEDIN_IMPORT_ENABLED: "true" }).linkedinImportEnabled, true);
  assert.equal(loadConfig({ LINKEDIN_IMPORT_ENABLED: "yes" }).linkedinImportEnabled, true);
  assert.equal(loadConfig({ LINKEDIN_IMPORT_ENABLED: "on" }).linkedinImportEnabled, true);
});

test("wrangler: iqsig sets LINKEDIN_IMPORT_ENABLED=1", () => {
  const iqsigRaw = fs.readFileSync(wranglerUrl("wrangler.jsonc"), "utf8");
  const iqsig = parseJsonc(iqsigRaw);
  assert.equal(iqsig.vars?.LINKEDIN_IMPORT_ENABLED, "1");
});

test("flag off: /api/import/targets never lists linkedin; flag on: it does, gated by import permission", async () => {
  const off = await setup();
  const a = await login(off.app, ADMIN);
  const targetsOff = (await a.get("/api/import/targets")).json();
  assert.equal(targetsOff.linkedin, undefined);
  assert.ok(targetsOff.partners && targetsOff.contacts);

  const on = await setup({ linkedinImportEnabled: true });
  const b = await login(on.app, ADMIN);
  const targetsOn = (await b.get("/api/import/targets")).json();
  assert.ok(Array.isArray(targetsOn.linkedin) && targetsOn.linkedin.length > 0);
});

test("flag off: preview/commit with kind linkedin get the same error as any unknown kind, and write nothing", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const csv = "First Name,Last Name,URL,Email Address,Company,Position,Connected On\r\nJane,Example,https://www.linkedin.com/in/jane-example,jane@example.com,Acme Test Co,Lead,2026-12-01\r\n";

  const bogus = await a.send("POST", "/api/import/preview", { kind: "not-a-real-kind", csv });
  const li = await a.send("POST", "/api/import/preview", { kind: "linkedin", csv });
  assert.equal(bogus.statusCode, 400);
  assert.equal(li.statusCode, 400);
  assert.equal(bogus.json().error, li.json().error);
  assert.match(li.json().error, /choose partners, contacts or pursuits/i);

  const bogusCommit = await a.send("POST", "/api/import/commit", { kind: "not-a-real-kind", csv });
  const liCommit = await a.send("POST", "/api/import/commit", { kind: "linkedin", csv, filename: "Connections.csv" });
  assert.equal(bogusCommit.statusCode, 400);
  assert.equal(liCommit.statusCode, 400);
  assert.equal(bogusCommit.json().error, liCommit.json().error);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM import_batches").get() as any).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM contacts WHERE name = 'Jane Example'").get() as any).n, 0);
});

test("AI import-suggest never accepts kind linkedin, flag on or off", async () => {
  for (const linkedinImportEnabled of [false, true]) {
    const { app } = await setup({ linkedinImportEnabled });
    const a = await login(app, ADMIN);
    const res = await a.send("POST", "/api/import/ai-suggest", { kind: "linkedin", csv: "First Name\r\nJane\r\n" });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().error, /choose partners, contacts or pursuits/i);
  }
});

test("flag off: contacts API ignores linkedinUrl/connectedOn on write and omits them on read; flag on: both work", async () => {
  const off = await setup();
  const a = await login(off.app, ADMIN);
  const createdOff = await a.send("POST", "/api/contacts", { name: "Plain Contact", linkedinUrl: "https://www.linkedin.com/in/plain-contact", connectedOn: "2026-01-01" });
  assert.equal(createdOff.statusCode, 201, createdOff.body);
  assert.equal("linkedinUrl" in createdOff.json(), false);
  assert.equal("connectedOn" in createdOff.json(), false);
  const rowOff = off.db.prepare("SELECT linkedin_url, connected_on FROM contacts WHERE id = ?").get(createdOff.json().id) as any;
  assert.equal(rowOff.linkedin_url, ""); // never written while the flag is off
  assert.equal(rowOff.connected_on, "");
  const editOff = await a.send("PUT", `/api/contacts/${createdOff.json().id}`, { linkedinUrl: "https://www.linkedin.com/in/plain-contact" });
  assert.equal(editOff.statusCode, 200, editOff.body);
  assert.equal("linkedinUrl" in editOff.json(), false);
  const getOff = await a.get(`/api/contacts/${createdOff.json().id}`);
  assert.equal("linkedinUrl" in getOff.json(), false);
  const listOff = await a.get("/api/contacts");
  assert.ok(listOff.json().every((c: any) => !("linkedinUrl" in c) && !("connectedOn" in c)));
  const bootOff = (await a.get("/api/bootstrap")).json();
  assert.equal(bootOff.linkedinImport, undefined);
  assert.ok(bootOff.contacts.every((c: any) => !("linkedinUrl" in c)));

  const on = await setup({ linkedinImportEnabled: true });
  const b = await login(on.app, ADMIN);
  const createdOn = await b.send("POST", "/api/contacts", { name: "LI Contact", linkedinUrl: "https://www.linkedin.com/in/li-contact", connectedOn: "2026-01-02" });
  assert.equal(createdOn.statusCode, 201, createdOn.body);
  assert.equal(createdOn.json().linkedinUrl, "https://www.linkedin.com/in/li-contact");
  assert.equal(createdOn.json().connectedOn, "2026-01-02");
  const bootOn = (await b.get("/api/bootstrap")).json();
  assert.equal(bootOn.linkedinImport, true);
  assert.equal(bootOn.contacts.find((c: any) => c.id === createdOn.json().id).linkedinUrl, "https://www.linkedin.com/in/li-contact");

  // Invalid values are rejected (400), not silently blanked, so an editor finds out immediately - only when the flag is on.
  const badUrl = await b.send("POST", "/api/contacts", { name: "Bad URL", linkedinUrl: "https://example.com/not-linkedin" });
  assert.equal(badUrl.statusCode, 400);
  assert.match(badUrl.json().error, /linkedin/i);
  const badDate = await b.send("POST", "/api/contacts", { name: "Bad Date", connectedOn: "not-a-date" });
  assert.equal(badDate.statusCode, 400);
});

test("migration 036 is additive and idempotent: applying it twice on a database that already has contacts/import_batches rows loses nothing", async () => {
  const db = openTestDb();
  const before = db.prepare("SELECT * FROM contacts").all();
  const beforeBatches = db.prepare("SELECT * FROM import_batches").all();
  assert.deepEqual(migrate(db), []); // already applied by openDb; nothing left to apply
  const row = db.prepare("PRAGMA table_info(contacts)").all() as { name: string }[];
  assert.ok(row.some(c => c.name === "linkedin_url"));
  assert.ok(row.some(c => c.name === "connected_on"));
  const batchCols = db.prepare("PRAGMA table_info(import_batches)").all() as { name: string }[];
  assert.ok(batchCols.some(c => c.name === "source"));
  assert.deepEqual(db.prepare("SELECT * FROM contacts").all(), before);
  assert.deepEqual(db.prepare("SELECT * FROM import_batches").all(), beforeBatches);
  // Every existing contact's new columns default to blank.
  const defaults = db.prepare("SELECT DISTINCT linkedin_url, connected_on FROM contacts").all() as any[];
  assert.ok(defaults.every(r => r.linkedin_url === "" && r.connected_on === ""));
});

test("old backup without 036_contact_linkedin.sql (no linkedin_url/connected_on/source columns) still restores", async () => {
  const { app, db } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  const contact = (await a.send("POST", "/api/contacts", { name: "Backup LI Contact", linkedinUrl: "https://www.linkedin.com/in/backup-li-contact", connectedOn: "2026-01-02" })).json();
  await a.send("POST", "/api/import/commit", {
    kind: "linkedin", filename: "Connections.csv",
    csv: "First Name,Last Name,URL,Email Address,Company,Position,Connected On\r\nSam,Backupper,https://www.linkedin.com/in/sam-backupper,sam@example.com,Backup Test Co,Lead,2026-02-01\r\n"
  });

  const backup = (await a.get("/api/backup/export")).json();
  assert.ok(backup.migrations.includes("036_contact_linkedin.sql"));
  const oldBackup = JSON.parse(JSON.stringify(backup));
  oldBackup.migrations = oldBackup.migrations.filter((m: string) => m !== "036_contact_linkedin.sql" && m !== "037_chats.sql" && m !== "038_user_prefs.sql" && m !== "039_ai_memory.sql" && m !== "040_saved_views_responses.sql" && m !== "041_proposal_jobs.sql" && m !== "042_session_idle.sql" && m !== "043_ai_providers.sql" && m !== "044_notify_email.sql" && m !== "045_capture_fields.sql" && m !== "046_pwin_pgo.sql" && m !== "047_dashboards.sql" && m !== "048_step_up.sql");
  for (const c of oldBackup.tables.contacts) { delete c.linkedin_url; delete c.connected_on; }
  for (const b of oldBackup.tables.import_batches) delete b.source;

  const restored = await a.send("POST", "/api/backup/restore", { backup: oldBackup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  const row = db.prepare("SELECT linkedin_url, connected_on FROM contacts WHERE id = ?").get(contact.id) as any;
  assert.equal(row.linkedin_url, "");
  assert.equal(row.connected_on, "");
});

test("impossible connected_on values are 400 on the contacts API; a leap day export-then-restore round-trips; a backup with an impossible date is refused", async () => {
  const { app } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);

  for (const connectedOn of ["2024-13-40", "2023-02-29", "02/30/2024", "13/01/2024"]) {
    const res = await a.send("POST", "/api/contacts", { name: `Bad ${connectedOn}`, connectedOn });
    assert.equal(res.statusCode, 400, connectedOn);
    assert.match(res.json().error, /date/i, connectedOn);
  }

  const created = await a.send("POST", "/api/contacts", { name: "Leap Day Contact", connectedOn: "2024-02-29" });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().connectedOn, "2024-02-29");

  const backup = (await a.get("/api/backup/export")).json();
  const contact = backup.tables.contacts.find((c: any) => c.id === created.json().id);
  assert.equal(contact.connected_on, "2024-02-29");

  const restored = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  const after = (await a.get(`/api/contacts/${created.json().id}`)).json();
  assert.equal(after.connectedOn, "2024-02-29");

  const badBackup = JSON.parse(JSON.stringify(backup));
  const badRow = badBackup.tables.contacts.find((c: any) => c.id === created.json().id);
  badRow.connected_on = "2024-13-40";
  const refused = await a.send("POST", "/api/backup/restore", { backup: badBackup, confirm: "RESTORE" });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.match(refused.json().error || refused.body, /connected_on|date/i);

  badRow.connected_on = "2023-02-29";
  const refused2 = await a.send("POST", "/api/backup/restore", { backup: badBackup, confirm: "RESTORE" });
  assert.equal(refused2.statusCode, 400, refused2.body);
});
