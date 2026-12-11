import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { STAGES } from "../src/pipeline.js";
import { CLIENT_REPORT_COLUMNS } from "../src/clients.js";
import { buildPipelineXlsx } from "../src/export-writers.js";
import { parseCsv } from "../src/csv.js";

test("CLIENTS_ENABLED config flag defaults false and parses truthy values via flag()", () => {
  assert.equal(loadConfig({}).clientsEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "0" }).clientsEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "false" }).clientsEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1" }).clientsEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "true" }).clientsEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "yes" }).clientsEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "on" }).clientsEnabled, true);
});

test("migration 026_clients.sql is additive only and existing pursuits keep client_id NULL", async () => {
  const sql = fs.readFileSync(path.resolve(new URL("../migrations/026_clients.sql", import.meta.url).pathname), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(sql, /\bRENAME\b/i);
  assert.doesNotMatch(sql, /\bPRAGMA\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS clients/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS client_stages/i);
  assert.match(sql, /ALTER TABLE pursuits ADD COLUMN client_id INTEGER NULL/i);
  assert.match(sql, /ALTER TABLE pursuits ADD COLUMN client_stage_id INTEGER NULL/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS board_positions/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_layouts/i);

  const { db } = await setup();
  const rows = db.prepare("SELECT id, client_id, client_stage_id FROM pursuits").all() as any[];
  assert.ok(rows.length > 0);
  assert.ok(rows.every(r => r.client_id === null && r.client_stage_id === null));
});

test("when CLIENTS_ENABLED is off: all new routes return 404, bootstrap has only clientsEnabled:false, pursuit create/update ignore client fields, exports unchanged", async () => {
  const { app, db } = await setup({ clientsEnabled: false });
  const a = await login(app, ADMIN);

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.clientsEnabled, false);
  assert.equal("clients" in boot, false);
  assert.equal("client_id" in boot.pursuits[0], false);
  assert.equal("client_name" in boot.pursuits[0], false);

  // New routes all 404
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
  assert.equal((await a.send("POST", "/api/layouts/dashboard/share", { shared: true })).statusCode, 404);
  assert.equal((await a.get("/api/layouts/dashboard/shared")).statusCode, 404);
  assert.equal((await a.send("POST", "/api/layouts/dashboard/use/1", {})).statusCode, 404);

  // Pursuit create/update ignore client_id when flag off
  const created = await a.send("POST", "/api/pursuits", { title: "No client flag", client_id: 999 });
  assert.equal(created.statusCode, 201);
  assert.equal("client_id" in created.json(), false);
  const pid = created.json().id;
  const row = db.prepare("SELECT client_id FROM pursuits WHERE id = ?").get(pid) as any;
  assert.equal(row.client_id, null);

  const updated = await a.send("PUT", `/api/pursuits/${pid}`, { title: "Updated title", client_id: 999 });
  assert.equal(updated.statusCode, 200);
  assert.equal("client_id" in updated.json(), false);
  assert.equal((db.prepare("SELECT client_id FROM pursuits WHERE id = ?").get(pid) as any).client_id, null);

  // CSV export unchanged (no Client column)
  const csvRes = await a.get("/api/export/pursuits.csv");
  assert.equal(csvRes.statusCode, 200);
  const headers = parseCsv(csvRes.body)[0];
  assert.ok(!headers.includes("Client"));
});

test("create client seeds stages matching main stages, enforces unique name, blocks delete with pursuits (409), and customizes stages", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);

  // Create client -> seeds default STAGES
  const res = await a.send("POST", "/api/clients", { name: "Apex Defense", description: "Key client" });
  assert.equal(res.statusCode, 201, res.body);
  const client = res.json();
  assert.equal(client.name, "Apex Defense");
  assert.deepEqual(client.stages.map((s: any) => s.name), STAGES);
  assert.deepEqual(client.stages.map((s: any) => s.maps_to), STAGES);

  // Duplicate case-insensitive name rejected
  const dup = await a.send("POST", "/api/clients", { name: "apex defense" });
  assert.equal(dup.statusCode, 409);

  // Assign a pursuit to client
  const p = (await a.send("POST", "/api/pursuits", { title: "Apex Effort", stage: "Capture", totalValue: "500000", targetPct: "20" })).json();
  const assign = await a.send("PUT", `/api/pursuits/${p.id}/client`, { client_id: client.id });
  assert.equal(assign.statusCode, 200, assign.body);
  assert.equal(assign.json().client_id, client.id);
  assert.equal(assign.json().client_name, "Apex Defense");

  // Delete client with assigned pursuit -> 409, pursuit untouched
  const delBlocked = await a.send("DELETE", `/api/clients/${client.id}`);
  assert.equal(delBlocked.statusCode, 409);
  assert.ok(db.prepare("SELECT 1 FROM pursuits WHERE id = ?").get(p.id));

  // Set pursuit's client_stage_id to the Capture stage
  const captureStage = client.stages.find((s: any) => s.maps_to === "Capture");
  db.prepare("UPDATE pursuits SET client_stage_id = ? WHERE id = ?").run(captureStage.id, p.id);

  // Customize stages: bad maps_to -> 400
  const badStage = await a.send("PUT", `/api/clients/${client.id}/stages`, {
    stages: [{ name: "Fake", maps_to: "NotARealStage" }]
  });
  assert.equal(badStage.statusCode, 400);

  // Empty stages -> 400
  assert.equal((await a.send("PUT", `/api/clients/${client.id}/stages`, { stages: [] })).statusCode, 400);

  // Rename, reorder, add, remove (removing captureStage clears pursuit's client_stage_id)
  const identifiedStage = client.stages.find((s: any) => s.maps_to === "Identified");
  const wonStage = client.stages.find((s: any) => s.maps_to === "Won");
  const cust = await a.send("PUT", `/api/clients/${client.id}/stages`, {
    stages: [
      { id: wonStage.id, name: "Awarded", maps_to: "Won", color: "#16a34a" },
      { id: identifiedStage.id, name: "New Lead", maps_to: "Identified" },
      { name: "Active Pursuit", maps_to: "Capture", color: "#2b2250" }
    ]
  });
  assert.equal(cust.statusCode, 200, cust.body);
  const newStages = cust.json().stages;
  assert.deepEqual(newStages.map((s: any) => s.name), ["Awarded", "New Lead", "Active Pursuit"]);
  assert.equal(newStages[0].id, wonStage.id);
  assert.equal(newStages[1].id, identifiedStage.id);
  // Removed stage cleared client_stage_id on pursuit
  const pRow = db.prepare("SELECT client_stage_id FROM pursuits WHERE id = ?").get(p.id) as any;
  assert.equal(pRow.client_stage_id, null);

  // Unassign pursuit, then delete client succeeds
  const unassign = await a.send("PUT", `/api/pursuits/${p.id}/client`, { client_id: null });
  assert.equal(unassign.statusCode, 200);
  assert.equal(unassign.json().client_id, null);
  assert.equal((await a.send("DELETE", `/api/clients/${client.id}`)).statusCode, 200);
});


test("board move reuses pursuit stage update path (stamps close date on Won) and persists card ordering; client board fallback works", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);

  const client = (await a.send("POST", "/api/clients", { name: "Board Client" })).json();
  const p1 = (await a.send("POST", "/api/pursuits", { title: "Card 1", stage: "Capture", client_id: client.id })).json();
  const p2 = (await a.send("POST", "/api/pursuits", { title: "Card 2", stage: "Capture", client_id: client.id })).json();
  const p3 = (await a.send("POST", "/api/pursuits", { title: "Card 3", stage: "Capture", client_id: client.id })).json();

  // Move p3 before p1 on main board -> ordering persists
  const mv1 = await a.send("POST", "/api/board/move", { pursuit_id: p3.id, scope: "main", before_id: p1.id });
  assert.equal(mv1.statusCode, 200, mv1.body);
  const mainBoard = (await a.get("/api/board?scope=main")).json();
  const capCol = mainBoard.columns.find((c: any) => c.name === "Capture");
  const capIds = capCol.cards.map((c: any) => c.id);
  assert.ok(capIds.indexOf(p3.id) < capIds.indexOf(p1.id), "p3 should appear before p1");

  // Move p2 between p3 and p1
  const mv2 = await a.send("POST", "/api/board/move", { pursuit_id: p2.id, scope: "main", after_id: p3.id, before_id: p1.id });
  assert.equal(mv2.statusCode, 200, mv2.body);
  const mainBoard2 = (await a.get("/api/board?scope=main")).json();
  const capIds2 = mainBoard2.columns.find((c: any) => c.name === "Capture").cards.map((c: any) => c.id);
  assert.ok(capIds2.indexOf(p3.id) < capIds2.indexOf(p2.id) && capIds2.indexOf(p2.id) < capIds2.indexOf(p1.id));

  // Move p1 to Won -> stamps closed date and logs activity
  assert.equal(p1.closed, "");
  const mvWon = await a.send("POST", "/api/board/move", { pursuit_id: p1.id, scope: "main", stage: "Won" });
  assert.equal(mvWon.statusCode, 200, mvWon.body);
  assert.equal(mvWon.json().pursuit.stage, "Won");
  assert.match(mvWon.json().pursuit.closed, /^\d{4}-\d{2}-\d{2}$/, "close date stamped on Won");
  const log = activity(db).filter(r => r.entity === "pursuit" && r.entity_id === p1.id && r.action === "edit");
  assert.ok(log.some(r => JSON.parse(r.changes).stage?.to === "Won"));

  // Invalid stage rejected with 400
  assert.equal((await a.send("POST", "/api/board/move", { pursuit_id: p2.id, scope: "main", stage: "Bogus" })).statusCode, 400);

  // Client board column fallback logic:
  // Configure 2 Capture stages (Capture A, Capture B) and remove Won so p1 falls into Unmapped
  const updStages = (await a.send("PUT", `/api/clients/${client.id}/stages`, {
    stages: [
      { name: "Capture A", maps_to: "Capture" },
      { name: "Capture B", maps_to: "Capture" }
    ]
  })).json().stages;
  const stageA = updStages[0];
  const stageB = updStages[1];

  // Move p2 specifically into Capture B via client_stage_id
  const mvB = await a.send("POST", "/api/board/move", { pursuit_id: p2.id, scope: `client:${client.id}`, client_stage_id: stageB.id });
  assert.equal(mvB.statusCode, 200, mvB.body);

  // p3 has client_stage_id NULL -> falls back to first matching stage (Capture A)
  // p2 has client_stage_id = stageB.id -> goes to Capture B
  // p1 has stage = "Won" (no matching client stage) -> goes to "Unmapped"
  const cBoard = (await a.get(`/api/board?scope=client:${client.id}`)).json();
  const colA = cBoard.columns.find((c: any) => c.id === stageA.id);
  const colB = cBoard.columns.find((c: any) => c.id === stageB.id);
  const colUnmapped = cBoard.columns.find((c: any) => c.name === "Unmapped");
  assert.ok(colA.cards.some((c: any) => c.id === p3.id), "p3 falls back to first matching stage");
  assert.ok(colB.cards.some((c: any) => c.id === p2.id), "p2 uses its explicit client_stage_id");
  assert.ok(colUnmapped && colUnmapped.cards.some((c: any) => c.id === p1.id), "p1 falls into Unmapped");
});

test("All clients report (JSON, CSV, XLSX) grouping, subtotals, grand totals, and pipeline export Client column", async () => {
  const { app } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);

  const c1 = (await a.send("POST", "/api/clients", { name: "Alpha Co", sort_order: 1 })).json();
  const c2 = (await a.send("POST", "/api/clients", { name: "Beta Co", sort_order: 2 })).json();
  await a.send("POST", "/api/pursuits", { title: "Alpha Deal", stage: "Capture", totalValue: "200000", targetPct: "25", client_id: c1.id });
  await a.send("POST", "/api/pursuits", { title: "=Beta Formula", stage: "Proposal", totalValue: "100000", targetPct: "10", client_id: c2.id });

  const rep = (await a.get("/api/clients/report")).json();
  assert.deepEqual(rep.columns, CLIENT_REPORT_COLUMNS);
  assert.equal(rep.groups[0].clientName, "Alpha Co");
  assert.equal(rep.groups[1].clientName, "Beta Co");
  assert.equal(rep.groups[rep.groups.length - 1].clientName, "Unassigned");
  assert.equal(rep.groups[0].subtotal.count, 1);
  assert.equal(rep.groups[0].subtotal.tcv, 200000);
  assert.equal(rep.groups[0].subtotal.targetDollars, 50000);
  assert.equal(rep.groups[1].subtotal.count, 1);
  assert.equal(rep.groups[1].subtotal.tcv, 100000);
  assert.equal(rep.groups[1].subtotal.targetDollars, 10000);
  const sumCounts = rep.groups.reduce((n: number, g: any) => n + g.subtotal.count, 0);
  assert.equal(rep.grandTotal.count, sumCounts);
  assert.ok(rep.stageMatrix.stages.includes("Capture"));
  assert.equal(rep.stageMatrix.rows.length, rep.groups.length);

  // CSV report
  const csvRes = await a.get("/api/clients/report.csv");
  assert.equal(csvRes.statusCode, 200);
  assert.match(String(csvRes.headers["content-type"]), /^text\/csv/);
  const parsed = parseCsv(csvRes.body);
  assert.deepEqual(parsed[0], CLIENT_REPORT_COLUMNS.map(c => c.label));
  assert.equal(parsed.length, rep.grandTotal.count + 1);
  // Formula guard on "=Beta Formula"
  assert.ok(csvRes.body.includes("'=Beta Formula"));

  // XLSX report
  const xlsxRes = await a.get("/api/clients/report.xlsx");
  assert.equal(xlsxRes.statusCode, 200);
  assert.match(String(xlsxRes.headers["content-type"]), /spreadsheetml/);
  const raw = xlsxRes.rawPayload;
  assert.equal(raw[0], 0x50);
  assert.equal(raw[1], 0x4b);
  const text = raw.toString("latin1");
  assert.ok(text.includes("Summary by client") && text.includes("All clients"));
  assert.ok(text.includes("Alpha Co") && text.includes("Alpha Deal"));

  // Bootstrap includes clientsEnabled:true and clients list
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.clientsEnabled, true);
  assert.ok(boot.clients.some((c: any) => c.id === c1.id && c.name === "Alpha Co"));

  // Pipeline CSV export appends Client column at the end
  const pipeCsv = await a.get("/api/export/pursuits.csv");
  const pipeRows = parseCsv(pipeCsv.body);
  assert.equal(pipeRows[0][pipeRows[0].length - 1], "Client");
  const alphaRow = pipeRows.find(r => r.includes("Alpha Deal"));
  assert.ok(alphaRow);
  assert.equal(alphaRow![alphaRow!.length - 1], "Alpha Co");

  // Pipeline XLSX export helper appends Client only when includeClient:true
  const sample = [{ title: "Alpha Deal", agency: "DoD", stage: "Capture", role: "Prime", due: "2026-12-01", value: 200000, owner: "Dana", client: "Alpha Co" }];
  const xlsxOff = Buffer.from(buildPipelineXlsx(sample, STAGES)).toString("latin1");
  const xlsxOn = Buffer.from(buildPipelineXlsx(sample, STAGES, { includeClient: true })).toString("latin1");
  assert.ok(!xlsxOff.includes(">Client<"));
  assert.ok(xlsxOn.includes(">Client<") && xlsxOn.includes("Alpha Co"));
});

test("RBAC & isolation: Member cannot see others' clients/pursuits (404) and rollups/report exclude not-owned; Viewer 403 on writes; CSRF enforced", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "m1@example.com", "Member");
  await addUser(db, "m2@example.com", "Member");
  await addUser(db, "v@example.com", "Viewer");
  const m1 = await login(app, "m1@example.com");
  const m2 = await login(app, "m2@example.com");
  const v = await login(app, "v@example.com");

  // Admin creates a secret client + pursuit
  const adminClient = (await a.send("POST", "/api/clients", { name: "Admin Secret Client" })).json();
  const adminPursuit = (await a.send("POST", "/api/pursuits", { title: "Admin Secret Deal", totalValue: "900000", client_id: adminClient.id })).json();

  // Member 1 creates their own client + pursuit
  const m1Client = (await m1.send("POST", "/api/clients", { name: "M1 Client" })).json();
  const m1Pursuit = (await m1.send("POST", "/api/pursuits", { title: "M1 Deal", totalValue: "100000", client_id: m1Client.id })).json();

  // Admin also adds a pursuit into M1's client (not owned by M1)
  await a.send("POST", "/api/pursuits", { title: "Admin Deal Inside M1 Client", totalValue: "500000", client_id: m1Client.id });

  // Member 1 cannot see Admin's client (404)
  assert.equal((await m1.get(`/api/clients/${adminClient.id}`)).statusCode, 404);
  assert.equal((await m1.get(`/api/board?scope=client:${adminClient.id}`)).statusCode, 404);
  assert.equal((await m1.send("PUT", `/api/clients/${adminClient.id}`, { name: "Hack" })).statusCode, 404);
  assert.equal((await m1.send("DELETE", `/api/clients/${adminClient.id}`)).statusCode, 404);
  assert.equal((await m1.send("PUT", `/api/pursuits/${m1Pursuit.id}/client`, { client_id: adminClient.id })).statusCode, 404);
  assert.equal((await m1.send("PUT", `/api/pursuits/${adminPursuit.id}/client`, { client_id: m1Client.id })).statusCode, 404);

  // Member 1 list & detail & report NEVER include Admin's pursuit or value
  const m1List = (await m1.get("/api/clients")).json();
  assert.equal(m1List.length, 1);
  assert.equal(m1List[0].id, m1Client.id);
  assert.equal(m1List[0].rollups.pursuitCount, 1);
  assert.equal(m1List[0].rollups.tcvSum, 100000);

  const m1Detail = (await m1.get(`/api/clients/${m1Client.id}`)).json();
  assert.equal(m1Detail.pursuits.length, 1);
  assert.equal(m1Detail.pursuits[0].title, "M1 Deal");
  assert.equal(m1Detail.rollups.tcvSum, 100000);

  const m1Report = (await m1.get("/api/clients/report")).json();
  assert.equal(m1Report.grandTotal.count, 1);
  assert.equal(m1Report.grandTotal.tcv, 100000);
  assert.ok(!JSON.stringify(m1Report).includes("Admin Secret"));
  assert.ok(!JSON.stringify(m1Report).includes("Admin Deal Inside M1 Client"));

  // Member 2 sees 0 clients and 0 pursuits in report
  assert.equal((await m2.get("/api/clients")).json().length, 0);
  assert.equal((await m2.get(`/api/clients/${m1Client.id}`)).statusCode, 404);
  assert.equal((await m2.get("/api/clients/report")).json().grandTotal.count, 0);

  // Viewer gets 403 on all writes and exports
  assert.equal((await v.send("POST", "/api/clients", { name: "Nope" })).statusCode, 403);
  assert.equal((await v.send("PUT", `/api/clients/${adminClient.id}`, { name: "Nope" })).statusCode, 403);
  assert.equal((await v.send("DELETE", `/api/clients/${adminClient.id}`)).statusCode, 403);
  assert.equal((await v.send("PUT", `/api/clients/${adminClient.id}/stages`, { stages: [{ name: "X", maps_to: "Won" }] })).statusCode, 403);
  assert.equal((await v.send("PUT", `/api/pursuits/${adminPursuit.id}/client`, { client_id: null })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/board/move", { pursuit_id: adminPursuit.id, scope: "main", stage: "Won" })).statusCode, 403);
  assert.equal((await v.get("/api/clients/report.csv")).statusCode, 403);
  assert.equal((await v.get("/api/clients/report.xlsx")).statusCode, 403);

  // CSRF required on writes
  const noCsrf = await app.inject({ method: "POST", url: "/api/clients", payload: { name: "NoCSRF" }, cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");
  const noCsrfLayout = await app.inject({ method: "PUT", url: "/api/layouts/dashboard", payload: { layout: {} }, cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrfLayout.statusCode, 403);
  assert.equal(noCsrfLayout.json().code, "csrf");
});

test("layouts: save/get, Viewer can save own, strict privacy (Admin/Member 404 on private), sharing & use, validation 400", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "m@example.com", "Member");
  await addUser(db, "v@example.com", "Viewer");
  const m = await login(app, "m@example.com");
  const v = await login(app, "v@example.com");

  // Empty initially -> null
  const empty = await v.get("/api/layouts/dashboard");
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.json(), null);

  // Viewer CAN save own layout
  const vSave = await v.send("PUT", "/api/layouts/dashboard", {
    name: "Viewer Private",
    layout: { order: ["kpi", "pipeline"], hidden: ["trend"], widths: { kpi: 12, pipeline: 6 }, groupBy: "stage", clientFilter: null }
  });
  assert.equal(vSave.statusCode, 200, vSave.body);
  const vLayout = vSave.json();
  assert.deepEqual(vLayout.layout.order, ["kpi", "pipeline"]);
  assert.equal(vLayout.shared, false);

  // Admin and Member CANNOT see or use Viewer's private layout (404)
  assert.equal((await a.get("/api/layouts/dashboard")).json(), null);
  assert.equal((await a.get("/api/layouts/dashboard/shared")).json().length, 0);
  assert.equal((await a.send("POST", `/api/layouts/dashboard/use/${vLayout.id}`, {})).statusCode, 404);
  assert.equal((await m.send("POST", `/api/layouts/dashboard/use/${vLayout.id}`, {})).statusCode, 404);

  // Viewer shares layout -> now listed and usable by others
  const shared = await v.send("POST", "/api/layouts/dashboard/share", { shared: true, name: "Shared Dash" });
  assert.equal(shared.statusCode, 200);
  assert.equal(shared.json().shared, true);

  const listShared = (await m.get("/api/layouts/dashboard/shared")).json();
  assert.equal(listShared.length, 1);
  assert.equal(listShared[0].id, vLayout.id);
  assert.equal(listShared[0].name, "Shared Dash");
  assert.equal(listShared[0].ownerName, "v");
  assert.equal("email" in listShared[0], false);

  const copied = await m.send("POST", `/api/layouts/dashboard/use/${vLayout.id}`, {});
  assert.equal(copied.statusCode, 200, copied.body);
  assert.deepEqual(copied.json().layout.order, ["kpi", "pipeline"]);
  assert.equal(copied.json().shared, false);

  // Invalid layout_json -> 400
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: { unknownKey: 1 } })).statusCode, 400);
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: { widths: { a: 13 } } })).statusCode, 400);
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: { widths: { a: 0 } } })).statusCode, 400);
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: { clientFilter: "bad" } })).statusCode, 400);
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: { order: Array.from({ length: 201 }, (_, i) => `c${i}`) } })).statusCode, 400);
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: "not-json" })).statusCode, 400);
  assert.equal((await m.send("PUT", "/api/layouts/bogus", { layout: {} })).statusCode, 400);
  // > 16 KB rejected
  const huge = { order: Array.from({ length: 200 }, (_, i) => `item_${i}_${"x".repeat(55)}`), hidden: Array.from({ length: 200 }, (_, i) => `hid_${i}_${"y".repeat(55)}`) };
  assert.equal((await m.send("PUT", "/api/layouts/dashboard", { layout: huge })).statusCode, 400);
});

test("backup round-trip includes new tables and old backup without new tables still restores", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);

  const client = (await a.send("POST", "/api/clients", { name: "Backup Client" })).json();
  const p = (await a.send("POST", "/api/pursuits", { title: "Backup Pursuit", client_id: client.id })).json();
  await a.send("POST", "/api/board/move", { pursuit_id: p.id, scope: `client:${client.id}`, client_stage_id: client.stages[0].id });
  await a.send("PUT", "/api/layouts/pipeline", { name: "My Pipe", layout: { order: ["col1"] } });

  const backup = (await a.get("/api/backup/export")).json();
  assert.ok(backup.tables.clients.length === 1);
  assert.ok(backup.tables.client_stages.length === STAGES.length);
  assert.ok(backup.tables.board_positions.length >= 1);
  assert.ok(backup.tables.user_layouts.length === 1);

  // Wipe and restore full backup
  await a.send("PUT", `/api/pursuits/${p.id}/client`, { client_id: null });
  await a.send("DELETE", `/api/clients/${client.id}`);
  assert.equal((await a.get("/api/clients")).json().length, 0);

  const restored = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal((await a.get("/api/clients")).json().length, 1);
  assert.equal((await a.get("/api/layouts/pipeline")).json().name, "My Pipe");
  const pRestored = (await a.get(`/api/pursuits/${p.id}`)).json();
  assert.equal(pRestored.client_id, client.id);

  // Old backup without the 4 new tables and without client_id/client_stage_id on pursuits still restores
  const oldBackup = JSON.parse(JSON.stringify(backup));
  delete oldBackup.tables.clients;
  delete oldBackup.tables.client_stages;
  delete oldBackup.tables.board_positions;
  delete oldBackup.tables.user_layouts;
  for (const pr of oldBackup.tables.pursuits) {
    delete pr.client_id;
    delete pr.client_stage_id;
  }
  const restoredOld = await a.send("POST", "/api/backup/restore", { backup: oldBackup, confirm: "RESTORE" });
  assert.equal(restoredOld.statusCode, 200, restoredOld.body);
  assert.equal((await a.get("/api/clients")).json().length, 0);
  const pOld = db.prepare("SELECT client_id, client_stage_id FROM pursuits WHERE id = ?").get(p.id) as any;
  assert.equal(pOld.client_id, null);
  assert.equal(pOld.client_stage_id, null);
});

test("Member delete: only-hidden assigned pursuits unassign silently; visible assigned pursuit still 409", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "member-del@example.com", "Member");
  await addUser(db, "editor-del@example.com", "Editor");
  const m = await login(app, "member-del@example.com");
  const e = await login(app, "editor-del@example.com");

  // Client owned by Member with only a hidden Editor pursuit assigned -> delete succeeds, pursuit unassigned
  const hiddenClient = (await m.send("POST", "/api/clients", { name: "Hidden-Only Client" })).json();
  const hiddenP = (await e.send("POST", "/api/pursuits", {
    title: "Secret Editor Pursuit", totalValue: "100000"
  })).json();
  // Editor cannot see Member's client via API; assign server-side to model the privacy edge case.
  db.prepare("UPDATE pursuits SET client_id = ? WHERE id = ?").run(hiddenClient.id, hiddenP.id);
  // Hidden from Member's client view (rollups/detail), even though raw pursuit GET is not own-scoped.
  assert.equal((await m.get(`/api/clients/${hiddenClient.id}`)).json().pursuits.length, 0);
  assert.equal((await m.get(`/api/clients/${hiddenClient.id}`)).json().rollups.pursuitCount, 0);

  const delHidden = await m.send("DELETE", `/api/clients/${hiddenClient.id}`);
  assert.equal(delHidden.statusCode, 200, delHidden.body);
  assert.equal((await m.get(`/api/clients/${hiddenClient.id}`)).statusCode, 404);
  const unassigned = db.prepare("SELECT id, client_id, client_stage_id, title FROM pursuits WHERE id = ?").get(hiddenP.id) as any;
  assert.ok(unassigned);
  assert.equal(unassigned.client_id, null);
  assert.equal(unassigned.client_stage_id, null);
  assert.equal(unassigned.title, "Secret Editor Pursuit");
  assert.ok(!JSON.stringify(delHidden.json()).includes("Secret Editor Pursuit"));

  // Member with a visible assigned pursuit -> 409 as before
  const visibleClient = (await m.send("POST", "/api/clients", { name: "Visible Pursuit Client" })).json();
  const ownP = (await m.send("POST", "/api/pursuits", {
    title: "Member Own Deal", totalValue: "50000", client_id: visibleClient.id
  })).json();
  const delVisible = await m.send("DELETE", `/api/clients/${visibleClient.id}`);
  assert.equal(delVisible.statusCode, 409);
  assert.match(delVisible.json().error, /Cannot delete a client while pursuits are still assigned/);
  assert.equal((db.prepare("SELECT client_id FROM pursuits WHERE id = ?").get(ownP.id) as any).client_id, visibleClient.id);
});
