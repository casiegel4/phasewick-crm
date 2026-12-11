import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { parseCsv } from "../../app/src/csv.js";

const PARTNERS_CSV = [
  "Company Name,Type,UEI,Capabilities,TA,Notes",
  "Fictional Widget Works,Sub,FAKEUEI00001,Widgets; Gadgets,Signed,\"Line with, a comma\"",
  "Example Prime Systems,Prime,,Service desk,,Already in CRM",
  "Fictional Widget Works,Sub,,Duplicate in file,,",
  ",Sub,,Missing name,,",
  "Bad Type Co,Wizard,,,,",
  "Another Sample Firm,Mentor,FAKEUEI00002,,In draft,"
].join("\r\n");

test("CSV parser handles quotes, commas and CRLF", () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","he said ""hi"""\n'), [["a", "b"], ["x, y", 'he said "hi"']]);
});

test("import preview classifies rows and saves nothing", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const before = (db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n;
  const res = await a.send("POST", "/api/import/preview", { kind: "partners", csv: PARTNERS_CSV });
  assert.equal(res.statusCode, 200);
  const p = res.json();
  assert.equal(p.mapping.name, 0);
  assert.equal(p.mapping.uei, 2);
  assert.deepEqual(p.counts, { new: 2, duplicate: 2, problem: 2 });
  assert.match(p.rows.find((r: any) => r.line === 3).reason, /already in the CRM/);
  assert.match(p.rows.find((r: any) => r.line === 4).reason, /line 2 of this file/);
  assert.deepEqual(p.rows[0].values.caps, ["Widgets", "Gadgets"]);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n, before);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM import_batches").get().n, 0);
});

test("custom column mapping is respected", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const csv = "Who,Where,Mail\nCasey Example,Office of Demo Programs,casey@example.gov\n";
  const p = (await a.send("POST", "/api/import/preview", { kind: "contacts", csv, mapping: { name: 0, org: 1, email: 2 } })).json();
  assert.equal(p.counts.new, 1);
  assert.equal(p.rows[0].values.email, "casey@example.gov");
});

test("confirm imports only new rows under one batch; undo removes exactly that batch", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const before = (db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n;
  const done = await a.send("POST", "/api/import/commit", { kind: "partners", csv: PARTNERS_CSV, filename: "sample.csv" });
  assert.equal(done.statusCode, 201);
  const { batchId, added } = done.json();
  assert.equal(added, 2);
  const rows = db.prepare("SELECT name, import_batch_id FROM partners WHERE import_batch_id IS NOT NULL").all() as any[];
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.import_batch_id === batchId));

  // A second batch must survive undo of the first.
  const other = await a.send("POST", "/api/import/commit", { kind: "partners", csv: "name\nSurvivor Sample LLC\n", filename: "second.csv" });
  assert.equal(other.statusCode, 201);
  // A manually added partner must also survive.
  await a.send("POST", "/api/partners", { name: "Hand Entered Sample Co" });

  const undo = await a.send("POST", `/api/import/batches/${batchId}/undo`);
  assert.equal(undo.statusCode, 200);
  assert.equal(undo.json().removed, 2);
  const names = (db.prepare("SELECT name FROM partners").all() as any[]).map(r => r.name);
  assert.ok(!names.includes("Fictional Widget Works"));
  assert.ok(names.includes("Survivor Sample LLC"));
  assert.ok(names.includes("Hand Entered Sample Co"));
  assert.equal(names.length, before + 2);
  assert.equal((await a.send("POST", `/api/import/batches/${batchId}/undo`)).statusCode, 409);

  const log = activity(db);
  assert.ok(log.some(r => r.action === "import" && r.entity_id === batchId));
  assert.ok(log.some(r => r.action === "import_undo" && r.entity_id === batchId));
});

test("viewers cannot import; members can undo only their own imports", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  await addUser(db, "mem@example.com", "Member");
  await addUser(db, "mem2@example.com", "Member");
  const v = await login(app, "view@example.com");
  assert.equal((await v.send("POST", "/api/import/preview", { kind: "partners", csv: PARTNERS_CSV })).statusCode, 403);
  const m = await login(app, "mem@example.com");
  const m2 = await login(app, "mem2@example.com");
  const { batchId } = (await m.send("POST", "/api/import/commit", { kind: "contacts", csv: "name,org\nJamie Sample,Office of Demo Programs\n" })).json();
  assert.equal((await m2.send("POST", `/api/import/batches/${batchId}/undo`)).statusCode, 403);
  assert.equal((await m.send("POST", `/api/import/batches/${batchId}/undo`)).statusCode, 200);
});

test("activity log records create/edit/delete with who and what changed, and is append-only", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const created = (await a.send("POST", "/api/partners", { name: "Logged Sample Co", type: "Sub" })).json();
  await a.send("PUT", `/api/partners/${created.id}`, { ta: "Signed" });
  await a.send("DELETE", `/api/partners/${created.id}`);
  const res = await a.get("/api/activity?limit=10");
  assert.equal(res.statusCode, 200);
  const entries = res.json();
  const edit = entries.find((e: any) => e.action === "edit" && e.entity_id === created.id);
  assert.equal(edit.user_email, ADMIN);
  assert.deepEqual(edit.changes.ta, { from: "Not started", to: "Signed" });
  assert.ok(entries.some((e: any) => e.action === "create" && e.entity_id === created.id));
  assert.ok(entries.some((e: any) => e.action === "delete" && e.entity_id === created.id));
  assert.ok(entries.every((e: any) => e.at));
  assert.throws(() => db.prepare("UPDATE activity_log SET summary = 'x'").run(), /append-only/);
  assert.throws(() => db.prepare("DELETE FROM activity_log").run(), /append-only/);
});
