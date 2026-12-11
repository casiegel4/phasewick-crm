import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { buildCalendarEvents } from "../../app/src/calendar.js";

test("qaCutoff: accepts YYYY-MM-DD or empty, rejects bad dates, round-trips on create/update and bootstrap", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const bad = await a.send("POST", "/api/pursuits", { title: "Cutoff bad", agency: "Demo Agency", qaCutoff: "11/19/2026" });
  assert.equal(bad.statusCode, 400);
  assert.ok(bad.json().fields.qaCutoff);

  const created = await a.send("POST", "/api/pursuits", { title: "Cutoff ok", agency: "Demo Agency", due: "2026-12-01", qaCutoff: "2026-11-20" });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().qaCutoff, "2026-11-20");

  const cleared = await a.send("PUT", `/api/pursuits/${created.json().id}`, { qaCutoff: "" });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().qaCutoff, "");

  const set = await a.send("PUT", `/api/pursuits/${created.json().id}`, { qaCutoff: "2026-11-25" });
  assert.equal(set.json().qaCutoff, "2026-11-25");

  const boot = (await a.get("/api/bootstrap")).json();
  const row = boot.pursuits.find((p: any) => p.id === created.json().id);
  assert.equal(row.qaCutoff, "2026-11-25");
  const listed = (await a.get("/api/pursuits")).json().find((p: any) => p.id === created.json().id);
  assert.equal(listed.qaCutoff, "2026-11-25");
});

test("calendar events: dues, Q&A, follow-ups; overdue rules; record links", () => {
  const today = "2026-11-19";
  const events = buildCalendarEvents([
    { id: "o1", title: "Open Proposal", stage: "Proposal", due: "2026-11-10", qaCutoff: "2026-11-01" },
    { id: "o2", title: "Submitted", stage: "Submitted", due: "2026-11-01", qaCutoff: "2026-10-01" },
    { id: "o3", title: "Won deal", stage: "Won", due: "2026-10-01", qaCutoff: "2026-09-01" },
    { id: "o4", title: "Future", stage: "Capture", due: "2026-12-01", qaCutoff: "" },
  ], [
    { id: "f1", text: "Late call", due: "2026-11-01", done: false, pursuit: "o1" },
    { id: "f2", text: "Done task", due: "2026-11-01", done: true, partner: "p1" },
    { id: "f3", text: "Upcoming", due: "2026-11-25", done: false, contact: "k1" },
  ], today);

  const byId = Object.fromEntries(events.map(e => [e.id, e]));
  assert.equal(byId["due:o1"].overdue, true, "open not-responded proposal due before today");
  assert.equal(byId["qa:o1"].overdue, true, "open Q&A cutoff before today");
  assert.equal(byId["due:o2"].overdue, false, "Submitted proposal due is not overdue");
  assert.equal(byId["qa:o2"].overdue, true, "Submitted is still open, so Q&A can be overdue");
  assert.equal(byId["due:o3"].overdue, false, "Won not overdue");
  assert.equal(byId["qa:o3"].overdue, false, "closed pursuit Q&A not overdue");
  assert.equal(byId["due:o4"].overdue, false);
  assert.ok(!byId["qa:o4"], "empty qaCutoff omitted");
  assert.equal(byId["fu:f1"].overdue, true);
  assert.equal(byId["fu:f2"].overdue, false);
  assert.equal(byId["fu:f3"].overdue, false);
  assert.equal(byId["due:o1"].href, "#/pursuit/o1");
  assert.equal(byId["fu:f1"].href, "#/pursuit/o1");
  assert.equal(byId["fu:f2"].href, "#/partner/p1");
  assert.equal(byId["fu:f3"].href, "#/contact/k1");
  assert.ok(events.every(e => e.recordId && e.kind && e.date));
});

test("Viewer can read calendar data via bootstrap (qaCutoff present)", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const a = await login(app, ADMIN);
  await a.send("PUT", "/api/pursuits/o1", { qaCutoff: "2026-11-15" });
  const v = await login(app, "view@example.com");
  const boot = (await v.get("/api/bootstrap")).json();
  assert.equal(boot.pursuits.find((p: any) => p.id === "o1").qaCutoff, "2026-11-15");
});
