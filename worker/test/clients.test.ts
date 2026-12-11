// Worker mirror of app/test/clients.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { STAGES } from "../../app/src/pipeline.js";
import { CLIENT_REPORT_COLUMNS } from "../../app/src/clients.js";
import { buildPipelineXlsx } from "../../app/src/export-writers.js";
import { parseCsv } from "../../app/src/csv.js";

test("Worker CLIENTS_ENABLED config flag defaults false and parses truthy values via flag()", () => {
  assert.equal(loadConfig({}).clientsEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "0" }).clientsEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "false" }).clientsEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1" }).clientsEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "true" }).clientsEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "yes" }).clientsEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "on" }).clientsEnabled, true);
});

test("Worker: when CLIENTS_ENABLED is off, all new routes return 404, bootstrap has only clientsEnabled:false, pursuit create/update ignore client fields, exports unchanged", async () => {
  const { app, db } = await setup({ clientsEnabled: false });
  const a = await login(app, ADMIN);

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.clientsEnabled, false);
  assert.equal("clients" in boot, false);
  assert.equal("client_id" in boot.pursuits[0], false);
  assert.equal("client_name" in boot.pursuits[0], false);

  assert.equal((await a.get("/api/clients")).statusCode, 404);
  assert.equal((await a.send("POST", "/api/clients", { name: "Acme" })).statusCode, 404);
  assert.equal((await a.get("/api/clients/1")).statusCode, 404);
  assert.equal((await a.send("PUT", "/api/clients/1", { name: "Acme" })).statusCode, 404);
  assert.equal((await a.send("DELETE", "/api/clients/1")).statusCode, 404);
  assert.equal((await a.send("PUT", "/api/clients/1/stages", { stages: [] })).statusCode, 404);
  assert.equal((await a.send("PUT", "/api/pursuits/x/client", { client_id: 1 })).statusCode, 404);
  assert.equal((await a.get("/api/board?scope=main")).statusCode, 404);
  assert.equal((await a.send("POST", "/api/board/move", { pursuit_id: "x", scope: "main" })).statusCode, 404);
  assert.equal((await a.get("/api/clients/report")).statusCode, 404);
  assert.equal((await a.get("/api/clients/report.csv")).statusCode, 404);
  assert.equal((await a.get("/api/clients/report.xlsx")).statusCode, 404);
  assert.equal((await a.send("POST", "/api/clients/report/organize", { scope: "all" })).statusCode, 404);
  assert.equal((await a.get("/api/layouts/dashboard")).statusCode, 404);
  assert.equal((await a.send("PUT", "/api/layouts/dashboard", { layout: {} })).statusCode, 404);

  const created = await a.send("POST", "/api/pursuits", { title: "No client flag", client_id: 999 });
  assert.equal(created.statusCode, 201);
  assert.equal("client_id" in created.json(), false);
  const pid = created.json().id;
  assert.equal((db.prepare("SELECT client_id FROM pursuits WHERE id = ?").get(pid) as any).client_id, null);

  const csvRes = await a.get("/api/export/pursuits.csv");
  assert.equal(csvRes.statusCode, 200);
  assert.ok(!parseCsv(csvRes.body)[0].includes("Client"));
});

test("Worker: client CRUD, seeded stages, stage customization, board move + ordering + fallback, report JSON/CSV/XLSX", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);

  const client = (await a.send("POST", "/api/clients", { name: "Worker Apex" })).json();
  assert.deepEqual(client.stages.map((s: any) => s.name), STAGES);
  assert.equal((await a.send("POST", "/api/clients", { name: "worker apex" })).statusCode, 409);

  const p1 = (await a.send("POST", "/api/pursuits", { title: "W1", stage: "Capture", totalValue: "250000", targetPct: "20", client_id: client.id })).json();
  const p2 = (await a.send("POST", "/api/pursuits", { title: "W2", stage: "Capture", client_id: client.id })).json();
  assert.equal(p1.client_id, client.id);
  assert.equal(p1.client_name, "Worker Apex");

  // Delete blocked while pursuits assigned
  assert.equal((await a.send("DELETE", `/api/clients/${client.id}`)).statusCode, 409);

  // Move p2 before p1 on main board, then move p1 to Won -> stamps closed date
  assert.equal((await a.send("POST", "/api/board/move", { pursuit_id: p2.id, scope: "main", before_id: p1.id })).statusCode, 200);
  const mvWon = await a.send("POST", "/api/board/move", { pursuit_id: p1.id, scope: "main", stage: "Won" });
  assert.equal(mvWon.statusCode, 200);
  assert.match(mvWon.json().pursuit.closed, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(activity(db).some(r => r.entity === "pursuit" && r.entity_id === p1.id && r.action === "edit"));

  // Customize stages & verify Unmapped fallback
  const stages = (await a.send("PUT", `/api/clients/${client.id}/stages`, {
    stages: [{ name: "Active Capture", maps_to: "Capture" }]
  })).json().stages;
  const cBoard = (await a.get(`/api/board?scope=client:${client.id}`)).json();
  assert.ok(cBoard.columns.find((c: any) => c.id === stages[0].id).cards.some((c: any) => c.id === p2.id));
  assert.ok(cBoard.columns.find((c: any) => c.name === "Unmapped").cards.some((c: any) => c.id === p1.id));

  // Report JSON, CSV, XLSX
  const rep = (await a.get("/api/clients/report")).json();
  assert.deepEqual(rep.columns, CLIENT_REPORT_COLUMNS);
  assert.equal(rep.groups[0].clientName, "Worker Apex");
  assert.equal(rep.groups[rep.groups.length - 1].clientName, "Unassigned");
  assert.equal(rep.groups[0].subtotal.tcv, 250000);
  assert.equal(rep.groups[0].subtotal.targetDollars, 50000);

  const csv = await a.get("/api/clients/report.csv");
  assert.equal(csv.statusCode, 200);
  assert.deepEqual(parseCsv(csv.body)[0], CLIENT_REPORT_COLUMNS.map(c => c.label));

  const xlsx = await a.get("/api/clients/report.xlsx");
  assert.equal(xlsx.statusCode, 200);
  assert.equal(xlsx.rawPayload[0], 0x50);
  assert.equal(xlsx.rawPayload[1], 0x4b);

  // Pipeline export includes Client column at end when enabled
  const pipeCsv = await a.get("/api/export/pursuits.csv");
  assert.equal(parseCsv(pipeCsv.body)[0].at(-1), "Client");
  assert.ok(Buffer.from(buildPipelineXlsx([{ title: "W1", agency: "", stage: "Won", role: "Prime", due: "", value: 250000, owner: "", client: "Worker Apex" }], STAGES, { includeClient: true })).toString("latin1").includes("Worker Apex"));
});

test("Worker: RBAC, Member isolation, Viewer 403, layout privacy/sharing, CSRF, and backup round-trip + old backup restore", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "m1@example.com", "Member");
  await addUser(db, "v@example.com", "Viewer");
  const m1 = await login(app, "m1@example.com");
  const v = await login(app, "v@example.com");

  const adminClient = (await a.send("POST", "/api/clients", { name: "Admin Only" })).json();
  const adminP = (await a.send("POST", "/api/pursuits", { title: "Admin Deal", totalValue: "400000", client_id: adminClient.id })).json();

  // Member isolation
  assert.equal((await m1.get(`/api/clients/${adminClient.id}`)).statusCode, 404);
  assert.equal((await m1.get(`/api/board?scope=client:${adminClient.id}`)).statusCode, 404);
  assert.equal((await m1.get("/api/clients/report")).json().grandTotal.count, 0);

  // Viewer 403 on client writes, allowed on own layout
  assert.equal((await v.send("POST", "/api/clients", { name: "Nope" })).statusCode, 403);
  const vLay = (await v.send("PUT", "/api/layouts/dashboard", { name: "V Priv", layout: { order: ["a"] } })).json();
  assert.equal(vLay.shared, false);
  // Admin cannot read or use Viewer's private layout
  assert.equal((await a.send("POST", `/api/layouts/dashboard/use/${vLay.id}`, {})).statusCode, 404);
  // Share -> Admin can use
  assert.equal((await v.send("POST", "/api/layouts/dashboard/share", { shared: true })).statusCode, 200);
  assert.equal((await a.send("POST", `/api/layouts/dashboard/use/${vLay.id}`, {})).statusCode, 200);
  // Invalid layout 400
  assert.equal((await v.send("PUT", "/api/layouts/dashboard", { layout: { nope: true } })).statusCode, 400);

  // CSRF required
  assert.equal((await app.inject({ method: "POST", url: "/api/clients", payload: { name: "X" }, cookies: { iqsig_sid: a.sid } })).statusCode, 403);

  // Backup round-trip + old backup restore
  const backup = (await a.get("/api/backup/export")).json();
  assert.equal(backup.tables.clients.length, 1);
  assert.ok(backup.tables.user_layouts.length >= 1);

  const oldBackup = JSON.parse(JSON.stringify(backup));
  delete oldBackup.tables.clients;
  delete oldBackup.tables.client_stages;
  delete oldBackup.tables.board_positions;
  delete oldBackup.tables.user_layouts;
  for (const pr of oldBackup.tables.pursuits) { delete pr.client_id; delete pr.client_stage_id; }

  const r1 = await a.send("POST", "/api/backup/restore", { backup: oldBackup, confirm: "RESTORE" });
  assert.equal(r1.statusCode, 200, r1.body);
  assert.equal((await a.get("/api/clients")).json().length, 0);

  const r2 = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.equal((await a.get("/api/clients")).json().length, 1);
  assert.equal((await a.get(`/api/pursuits/${adminP.id}`)).json().client_id, adminClient.id);
});

test("Worker: Member delete unassigns only-hidden pursuits; visible assigned pursuit still 409", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  await addUser(db, "member-del@example.com", "Member");
  await addUser(db, "editor-del@example.com", "Editor");
  const m = await login(app, "member-del@example.com");
  const e = await login(app, "editor-del@example.com");

  const hiddenClient = (await m.send("POST", "/api/clients", { name: "Hidden-Only Client" })).json();
  const hiddenP = (await e.send("POST", "/api/pursuits", {
    title: "Secret Editor Pursuit", totalValue: "100000"
  })).json();
  db.prepare("UPDATE pursuits SET client_id = ? WHERE id = ?").run(hiddenClient.id, hiddenP.id);
  assert.equal((await m.get(`/api/clients/${hiddenClient.id}`)).json().pursuits.length, 0);

  const delHidden = await m.send("DELETE", `/api/clients/${hiddenClient.id}`);
  assert.equal(delHidden.statusCode, 200, delHidden.body);
  const unassigned = db.prepare("SELECT id, client_id, client_stage_id FROM pursuits WHERE id = ?").get(hiddenP.id) as any;
  assert.ok(unassigned);
  assert.equal(unassigned.client_id, null);
  assert.equal(unassigned.client_stage_id, null);

  const visibleClient = (await m.send("POST", "/api/clients", { name: "Visible Pursuit Client" })).json();
  const ownP = (await m.send("POST", "/api/pursuits", {
    title: "Member Own Deal", totalValue: "50000", client_id: visibleClient.id
  })).json();
  const delVisible = await m.send("DELETE", `/api/clients/${visibleClient.id}`);
  assert.equal(delVisible.statusCode, 409);
  assert.equal((db.prepare("SELECT client_id FROM pursuits WHERE id = ?").get(ownP.id) as any).client_id, visibleClient.id);
});
