import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";

test("seed loads the fictional demo data", async () => {
  const { app } = await setup();
  const c = await login(app, ADMIN);
  const boot = (await c.get("/api/bootstrap")).json();
  assert.equal(boot.partners.length, 8);
  assert.equal(boot.pursuits.length, 18);
  assert.equal(boot.contacts.length, 18);
  assert.equal(boot.team.length, 4);
  assert.match(boot.pursuits.find((p: any) => p.id === "o1").due, /^\d{4}-\d{2}-\d{2}$/);
});

test("Viewer can read but not write or export", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  assert.equal((await v.get("/api/partners")).statusCode, 200);
  assert.equal((await v.send("POST", "/api/partners", { name: "New Co" })).statusCode, 403);
  assert.equal((await v.send("PUT", "/api/pursuits/o1", { stage: "Won" })).statusCode, 403);
  assert.equal((await v.send("DELETE", "/api/partners/p1")).statusCode, 403);
  assert.equal((await v.get("/api/export/partners.csv")).statusCode, 403);
  assert.equal((await v.get("/api/activity")).statusCode, 403);
});

test("Member can add records and edit only their own", async () => {
  const { app, db } = await setup();
  await addUser(db, "mem@example.com", "Member");
  await addUser(db, "mem2@example.com", "Member");
  const m = await login(app, "mem@example.com");
  const m2 = await login(app, "mem2@example.com");
  const created = await m.send("POST", "/api/pursuits", { title: "Sample Member Pursuit", agency: "Office of Demo Programs", stage: "Identified" });
  assert.equal(created.statusCode, 201);
  const id = created.json().id;
  assert.equal((await m.send("PUT", `/api/pursuits/${id}`, { stage: "Capture" })).statusCode, 200);
  assert.equal((await m2.send("PUT", `/api/pursuits/${id}`, { stage: "Proposal" })).statusCode, 404);
  assert.equal((await m.send("PUT", "/api/pursuits/o1", { stage: "Won" })).statusCode, 404, "seeded record belongs to admin");
  assert.equal((await m.get("/api/export/pursuits.csv")).statusCode, 403);
  assert.equal((await m.send("DELETE", `/api/pursuits/${id}`)).statusCode, 200);
});

test("Editor can edit anything and export; Admin can export", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const e = await login(app, "ed@example.com");
  const moved = await e.send("PUT", "/api/pursuits/o1", { stage: "Submitted" });
  assert.equal(moved.statusCode, 200);
  assert.equal(moved.json().stage, "Submitted");
  assert.match(moved.json().history[0].text, /Stage moved from Proposal to Submitted/);
  const csv = await e.get("/api/export/partners.csv");
  assert.equal(csv.statusCode, 200);
  assert.match(String(csv.headers["content-type"]), /text\/csv/);
  assert.match(csv.body, /Example Prime Systems/);
  const a = await login(app, ADMIN);
  assert.equal((await a.get("/api/export/contacts.csv")).statusCode, 200);
  assert.ok(activity(db).filter(r => r.action === "export").length >= 2);
});

test("validation rejects bad input with field messages", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/partners", { name: "", ta: "Maybe" });
  assert.equal(res.statusCode, 400);
  assert.ok(res.json().fields.name);
  assert.ok(res.json().fields.ta);
});

test("CSV export neutralizes spreadsheet formulas", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  await a.send("POST", "/api/partners", { name: "=HYPERLINK(\"x\")" });
  const csv = (await a.get("/api/export/partners.csv")).body;
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
});
