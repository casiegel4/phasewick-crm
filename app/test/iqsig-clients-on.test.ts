// iqsig turns client files on later (CLIENTS_ENABLED + CLIENT_FILES_ENABLED). This pins what must NOT change for a database that
// was booted with them off: every existing record stays visible, the seeded proposal template stays, a Viewer still reads, and
// only the new Clients area and file upload appear. ADD ONLY.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, addUser, login, noNetwork, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { buildApp } from "../src/app.js";
import { loadAiConfig } from "../src/ai.js";
import { loadSamConfig } from "../src/sam.js";
import { DEFAULTED_PROPOSAL_TEMPLATE_SETTING } from "../src/default-proposal-template.js";
import { IQSIG_PROPOSAL_TEMPLATE_ID as DEFAULT_PROPOSAL_TEMPLATE_ID, shouldSeedIqsigProposalTemplate as shouldSeedDefaultProposalTemplate } from "../src/brands/iqsig/proposal-template.js";

const ids = (rows: any[]) => rows.map(r => r.id).sort();

test("clients turned on later: existing records, seeded template and Viewer reads are unchanged; the seed gate stays off", async () => {
  const before = await setup({ clientsEnabled: false });
  await addUser(before.db, "viewer@example.com", "Viewer");
  const a0 = await login(before.app, ADMIN);
  const boot0 = (await a0.get("/api/bootstrap")).json();
  const tpl0 = (await a0.get("/api/proposal-templates")).json();
  const tplRows = Array.isArray(tpl0) ? tpl0 : tpl0.templates;
  assert.ok(tplRows.some((t: any) => t.id === DEFAULT_PROPOSAL_TEMPLATE_ID), "template seeded before the flag");
  const csv0 = (await a0.get("/api/export/pursuits")).body.split("\n").length;

  const config = loadConfig({}, { dbFile: ":memory:", logLevel: "silent", loginRateLimit: 1000, clientsEnabled: true, clientFilesEnabled: true });
  assert.equal(shouldSeedDefaultProposalTemplate(config), false);
  const app2 = await buildApp(config, before.db, {
    ai: { config: loadAiConfig({}), apiKey: () => undefined, fetch: noNetwork }, auth: { mfaKey: null, ssoRequired: false, oidc: null, oidcProblem: "" }, fetch: noNetwork,
    sam: { config: loadSamConfig({}), apiKey: () => undefined, fetch: noNetwork }, govwin: { credentials: () => ({}) }
  });

  for (const who of [ADMIN, "viewer@example.com"]) {
    const c = await login(app2, who, PW);
    const boot = (await c.get("/api/bootstrap")).json();
    assert.equal(boot.clientsEnabled, true);
    assert.equal(boot.clientFilesEnabled, true);
    assert.equal(boot.financialsByClient, undefined, "financials-by-client stays off");
    for (const k of ["pursuits", "partners", "contacts", "responses", "followups"]) assert.deepEqual(ids(boot[k]), ids(boot0[k]), `${k} all still visible`);
    assert.ok(boot.pursuits.every((p: any) => p.client_id === null && p.client_name === null));
    assert.ok(boot.contacts.every((p: any) => p.client_id === null));
    assert.equal((await c.get("/api/clients")).statusCode, 200);
    const t = (await c.get("/api/proposal-templates")).json();
    assert.ok((Array.isArray(t) ? t : t.templates).some((x: any) => x.id === DEFAULT_PROPOSAL_TEMPLATE_ID), "template still listed");
  }
  assert.equal(before.db.prepare("SELECT COUNT(*) n FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID).n, 1);
  assert.ok(before.db.prepare("SELECT 1 FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING));
  const admin2 = await login(app2, ADMIN);
  const csv1 = (await admin2.get("/api/export/pursuits")).body;
  assert.equal(csv1.split("\n").length, csv0, "same number of exported pursuit rows");
  assert.match(csv1.split("\n")[0], /,Client\r?$/, "export gains one trailing Client column only");

  // Viewer: can read the new area, cannot create a client or upload.
  const v = await login(app2, "viewer@example.com", PW);
  assert.equal((await v.send("POST", "/api/clients", { name: "Nope" })).statusCode, 403);
  // Admin creates a client: then files can be listed.
  const made = await admin2.send("POST", "/api/clients", { name: "Test Client" });
  assert.equal(made.statusCode, 201, made.body);
  assert.equal((await admin2.get(`/api/clients/${made.json().id}/files`)).statusCode, 200);
});
