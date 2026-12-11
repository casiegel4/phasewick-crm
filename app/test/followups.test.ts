import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";

const pad = (n: number) => String(n).padStart(2, "0");
const inDays = (d: number) => { const t = new Date(Date.now() + d * 864e5); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const fu = (over: Record<string, unknown> = {}) => ({ text: "Call about teaming <b>redlines</b>", type: "Call", due: inDays(2), pursuit: "o1", notes: "Fictional note", ...over });

test("migration 006 adds partner, notes and owner_user to followups without touching existing rows", async () => {
  const { db } = await setup();
  assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE version = '006_followups.sql'").get());
  const cols = (db.prepare("PRAGMA table_info(followups)").all() as any[]).map(c => c.name);
  for (const c of ["partner", "notes", "owner_user", "text", "owner", "contact", "pursuit", "done"]) assert.ok(cols.includes(c), c);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM followups").get() as any).n, 29);
});

test("Admin creates, edits, completes and deletes a follow-up; every change is logged", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/followups", fu({ partner: "p1" }));
  assert.equal(res.statusCode, 201);
  const f = res.json();
  assert.match(f.id, /^f[0-9a-f]{12}$/);
  assert.equal(f.text, "Call about teaming <b>redlines</b>");
  assert.equal(f.partner, "p1");
  assert.equal(f.pursuit, "o1");
  assert.equal(f.notes, "Fictional note");
  assert.equal(f.done, false);
  assert.equal(typeof f.ownerUser, "number");
  assert.ok(f.ownerName);

  const ed = await a.send("PUT", `/api/followups/${f.id}`, { notes: "Updated note", due: inDays(5) });
  assert.equal(ed.statusCode, 200);
  assert.equal(ed.json().notes, "Updated note");
  assert.equal(ed.json().text, f.text);

  assert.equal((await a.send("POST", `/api/followups/${f.id}/done`, { done: true })).json().done, true);
  assert.equal((await a.send("DELETE", `/api/followups/${f.id}`)).statusCode, 200);
  assert.equal((await a.send("DELETE", `/api/followups/${f.id}`)).statusCode, 404);

  const log = activity(db).filter(r => r.entity === "followup" && r.entity_id === f.id).map(r => r.action);
  assert.deepEqual(log, ["create", "edit", "edit", "delete"]);
  assert.match(activity(db).filter(r => r.entity_id === f.id)[1].summary, /Edited follow-up .*notes, due|Edited follow-up .*due, notes/);
});

test("validation: text, type, date, owner, and a link to a partner, contact or pursuit that exists", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const bad = async (body: unknown) => { const r = await a.send("POST", "/api/followups", body); assert.equal(r.statusCode, 400, JSON.stringify(body)); return r.json().fields; };
  assert.ok((await bad(fu({ text: " " }))).text);
  assert.ok((await bad(fu({ type: "Fax" }))).type);
  assert.ok((await bad(fu({ due: "2026-02-30" }))).due);
  assert.ok((await bad(fu({ due: "" }))).due);
  assert.ok((await bad(fu({ ownerUser: 99999 }))).ownerUser);
  assert.ok((await bad(fu({ pursuit: "" }))).pursuit, "needs one link");
  assert.ok((await bad(fu({ pursuit: "", partner: "nope" }))).partner);
  assert.ok((await bad(fu({ contact: "nope" }))).contact);
  assert.ok((await bad(fu({ notes: "x".repeat(2001) }))).notes);
  const ok = await a.send("POST", "/api/followups", fu({ pursuit: "", contact: "k1" }));
  assert.equal(ok.statusCode, 201);
  assert.equal((await a.send("PUT", `/api/followups/${ok.json().id}`, { contact: "" })).statusCode, 400, "cannot remove the last link");
});

test("Viewer gets 403 on every follow-up write, and writes without the CSRF token are refused", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  assert.equal((await v.get("/api/followups")).statusCode, 200);
  assert.equal((await v.send("POST", "/api/followups", fu())).statusCode, 403);
  assert.equal((await v.send("PUT", "/api/followups/f1", { text: "Changed" })).statusCode, 403);
  assert.equal((await v.send("DELETE", "/api/followups/f1")).statusCode, 403);
  assert.equal((await v.send("POST", "/api/followups/f1/done", { done: true })).statusCode, 403);
  const a = await login(app, ADMIN);
  const noCsrf = await app.inject({ method: "POST", url: "/api/followups", payload: fu(), cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrf.statusCode, 403);
  const noCsrfDel = await app.inject({ method: "DELETE", url: "/api/followups/f1", cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrfDel.statusCode, 403);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM followups").get() as any).n, 29);
});

test("Manager can create, edit, complete and delete any follow-up, and can be an owner; Viewer writes stay 403", async () => {
  const { app, db } = await setup();
  const gid = await addUser(db, "mgr@example.com", "Manager");
  await addUser(db, "view@example.com", "Viewer");
  const a = await login(app, ADMIN), g = await login(app, "mgr@example.com"), v = await login(app, "view@example.com");
  assert.ok((await a.get("/api/bootstrap")).json().assignees.some((u: any) => u.id === gid), "a Manager can own a follow-up");
  assert.equal((await g.get("/api/auth/me")).json().capabilities.edit, true, "Manager keeps edit at the default matrix");
  const made = await g.send("POST", "/api/followups", fu());
  assert.equal(made.statusCode, 201);
  assert.equal(made.json().ownerUser, gid);
  const others = (await a.send("POST", "/api/followups", fu({ text: "Admin follow-up" }))).json();
  assert.equal((await g.send("PUT", `/api/followups/${others.id}`, { text: "Edited by a Manager" })).statusCode, 200);
  assert.equal((await g.send("POST", `/api/followups/${others.id}/done`, { done: true })).json().done, true);
  assert.equal((await g.send("DELETE", `/api/followups/${others.id}`)).statusCode, 200);
  assert.equal((await v.send("POST", "/api/followups", fu())).statusCode, 403);
  assert.equal((await v.send("DELETE", `/api/followups/${made.json().id}`)).statusCode, 403);
});

test("Member edits and deletes only their own follow-ups, and can complete one assigned to them", async () => {
  const { app, db } = await setup();
  const mid = await addUser(db, "member@example.com", "Member");
  const a = await login(app, ADMIN), m = await login(app, "member@example.com");
  const mine = (await m.send("POST", "/api/followups", fu())).json();
  assert.equal(mine.ownerUser, mid);
  assert.equal((await m.send("PUT", `/api/followups/${mine.id}`, { text: "Mine, edited" })).statusCode, 200);
  const assigned = (await a.send("POST", "/api/followups", fu({ ownerUser: mid }))).json();
  assert.equal((await m.send("PUT", `/api/followups/${assigned.id}`, { text: "Not mine" })).statusCode, 404);
  assert.equal((await m.send("DELETE", `/api/followups/${assigned.id}`)).statusCode, 404);
  assert.equal((await m.send("POST", `/api/followups/${assigned.id}/done`, { done: true })).json().done, true, "owner completes");
  assert.equal((await m.send("POST", "/api/followups/f1/done", { done: true })).statusCode, 404, "not owner, not creator");
  assert.equal((await m.send("DELETE", `/api/followups/${mine.id}`)).statusCode, 200);
});

test("a Member whose edit right is turned off in Settings cannot change follow-ups", async () => {
  const { app, db } = await setup();
  await addUser(db, "member@example.com", "Member");
  const a = await login(app, ADMIN), m = await login(app, "member@example.com");
  const mine = (await m.send("POST", "/api/followups", fu())).json();
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Member: { edit: false } } })).statusCode, 200);
  assert.equal((await m.send("PUT", `/api/followups/${mine.id}`, { text: "Blocked" })).statusCode, 403);
  assert.equal((await m.send("POST", `/api/followups/${mine.id}/done`, { done: true })).statusCode, 403);
});

test("list filters: mine/all, open/done, overdue, and by linked record", async () => {
  const { app, db } = await setup();
  const mid = await addUser(db, "member@example.com", "Member");
  const a = await login(app, ADMIN), m = await login(app, "member@example.com");
  const late = (await a.send("POST", "/api/followups", fu({ ownerUser: mid, due: inDays(-3), partner: "p2" }))).json();
  const soon = (await a.send("POST", "/api/followups", fu({ ownerUser: mid, due: inDays(3) }))).json();
  await a.send("POST", `/api/followups/${soon.id}/done`, { done: true });
  const ids = async (q: string) => (await m.get(`/api/followups?${q}`)).json().map((f: any) => f.id).sort();
  assert.deepEqual(await ids("scope=mine"), [late.id, soon.id].sort());
  assert.deepEqual(await ids("scope=mine&status=open"), [late.id]);
  assert.deepEqual(await ids("scope=mine&status=done"), [soon.id]);
  assert.deepEqual(await ids("scope=mine&overdue=1"), [late.id]);
  assert.deepEqual(await ids("partner=p2"), [late.id]);
  const allOverdue = (await m.get("/api/followups?scope=all&overdue=1")).json();
  assert.ok(allOverdue.length > 1 && allOverdue.every((f: any) => !f.done && f.due < inDays(0)));
  assert.equal((await m.get("/api/followups")).json().length, 31);
});

test("bootstrap lists assignees by id and name only, and dashboard counts include new follow-ups", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.ok(boot.assignees.length >= 1);
  for (const u of boot.assignees) assert.deepEqual(Object.keys(u).sort(), ["id", "name"]);
  const before = (await a.get("/api/dashboard")).json().counts;
  await a.send("POST", "/api/followups", fu({ due: inDays(-1) }));
  const after = (await a.get("/api/dashboard")).json();
  assert.equal(after.counts.followupsOverdue, before.followupsOverdue + 1);
  assert.equal(after.counts.followupsOpen, before.followupsOpen + 1);
  assert.ok(after.followupsDue.items.some((f: any) => f.text === fu().text) || after.followupsDue.total > 8);
});

test("deleting a record clears its id from follow-ups; a follow-up linked only to it is deleted with it and logged", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const pa = (await a.send("POST", "/api/partners", { name: "Fictional Dangling Partner" })).json().id;
  const only = (await a.send("POST", "/api/followups", fu({ pursuit: "", partner: pa }))).json();
  const both = (await a.send("POST", "/api/followups", fu({ partner: pa }))).json();
  assert.equal((await a.send("DELETE", `/api/partners/${pa}`)).statusCode, 200);
  const list = (await a.get("/api/followups")).json();
  assert.ok(!list.some((f: any) => f.id === only.id), "linked only to the partner: deleted");
  const kept = list.find((f: any) => f.id === both.id);
  assert.equal(kept.partner, "");
  assert.equal(kept.pursuit, "o1");
  assert.equal((await a.get(`/api/followups?partner=${pa}`)).json().length, 0);
  const log = activity(db).filter(r => r.entity === "followup" && r.entity_id === only.id).map(r => r.action);
  assert.deepEqual(log, ["create", "delete"]);
  const k = (await a.send("POST", "/api/followups", fu({ pursuit: "", contact: "k1" }))).json();
  assert.equal((await a.send("DELETE", "/api/contacts/k1")).statusCode, 200);
  assert.ok(!(await a.get("/api/followups")).json().some((f: any) => f.id === k.id));
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM followups WHERE contact = 'k1' OR partner = ?").get(pa) as any).n, 0);
});

test("owners are users who can complete follow-ups: Viewers, and roles with edit turned off, are not assignable", async () => {
  const { app, db } = await setup();
  const vid = await addUser(db, "view@example.com", "Viewer");
  const mid = await addUser(db, "member@example.com", "Member");
  const a = await login(app, ADMIN);
  const ids = async () => (await a.get("/api/bootstrap")).json().assignees.map((u: any) => u.id);
  assert.ok(!(await ids()).includes(vid));
  assert.ok((await ids()).includes(mid));
  assert.ok((await a.send("POST", "/api/followups", fu({ ownerUser: vid }))).json().fields.ownerUser);
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Member: { edit: false } } })).statusCode, 200);
  assert.ok(!(await ids()).includes(mid));
  assert.equal((await a.send("POST", "/api/followups", fu({ ownerUser: mid }))).statusCode, 400);
});

test("owner and link ids must be plain values: booleans and arrays are refused", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const r1 = await a.send("POST", "/api/followups", fu({ ownerUser: true }));
  assert.equal(r1.statusCode, 400);
  assert.ok(r1.json().fields.ownerUser);
  const r2 = await a.send("POST", "/api/followups", fu({ pursuit: ["o1"] }));
  assert.equal(r2.statusCode, 400);
  assert.ok(r2.json().fields.pursuit);
  const me = (await a.get("/api/auth/me")).json().user.id;
  assert.equal((await a.send("POST", "/api/followups", fu({ ownerUser: String(me) }))).statusCode, 201, "a numeric string id still works");
});
