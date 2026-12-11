import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";

const pad = (n: number) => String(n).padStart(2, "0");
const inHours = (h: number) => { const t = new Date(Date.now() + h * 36e5); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`; };
const item = (over: Record<string, unknown> = {}) => ({ title: "Sample RFI questions", kind: "RFI", due: inHours(30), owner: "JM", org: "Office of Demo Programs", ...over });

test("seed loads respond-by items, follow-ups and the company profile", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.responses.length, 8);
  assert.equal(boot.followups.length, 29);
  assert.deepEqual(boot.profile.naics, ["541512", "541511", "541519", "541611", "541330"]);
  assert.match(boot.responses[0].due, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  const o1 = boot.pursuits.find((p: any) => p.id === "o1");
  assert.equal(o1.score.factors.length, 5);
  assert.equal(o1.score.factors.reduce((s: number, f: any) => s + f.weight, 0), 100);
  assert.ok(o1.score.total >= 0 && o1.score.total <= 100);
  assert.ok(o1.score.factors.every((f: any) => typeof f.reason === "string" && f.reason.length > 0));
});

test("Viewer can read the queue, profile and dashboard but change nothing", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  assert.equal((await v.get("/api/responses")).statusCode, 200);
  assert.equal((await v.get("/api/profile")).json().canEdit, false);
  assert.equal((await v.get("/api/dashboard")).statusCode, 200);
  assert.equal((await v.send("POST", "/api/responses", item())).statusCode, 403);
  assert.equal((await v.send("PUT", "/api/responses/r1", { title: "Changed" })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/responses/r1/status", { status: "Skipped" })).statusCode, 403);
  assert.equal((await v.send("DELETE", "/api/responses/r1")).statusCode, 403);
  assert.equal((await v.send("PUT", "/api/profile", { naics: ["541512"] })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/followups/f1/done", { done: true })).statusCode, 403);
});

test("Member adds and changes only their own respond-by items and cannot edit the profile", async () => {
  const { app, db } = await setup();
  await addUser(db, "mem@example.com", "Member");
  await addUser(db, "mem2@example.com", "Member");
  const m = await login(app, "mem@example.com");
  const m2 = await login(app, "mem2@example.com");
  const created = await m.send("POST", "/api/responses", item());
  assert.equal(created.statusCode, 201);
  const id = created.json().id;
  assert.equal(created.json().status, "New");
  assert.equal((await m.send("PUT", `/api/responses/${id}`, { title: "Sample RFI questions, v2" })).statusCode, 200);
  assert.equal((await m2.send("PUT", `/api/responses/${id}`, { title: "Not mine" })).statusCode, 404);
  assert.equal((await m2.send("POST", `/api/responses/${id}/status`, { status: "Skipped" })).statusCode, 404);
  assert.equal((await m.send("PUT", "/api/responses/r1", { title: "Seeded by admin" })).statusCode, 404);
  assert.equal((await m.send("PUT", "/api/profile", { naics: ["541512"] })).statusCode, 403);
  assert.equal((await m2.send("DELETE", `/api/responses/${id}`)).statusCode, 404);
  assert.equal((await m.send("DELETE", `/api/responses/${id}`)).statusCode, 200);
  const del = activity(db).filter(r => r.entity === "response" && r.action === "delete");
  assert.equal(del.length, 1);
  assert.match(del[0].summary, /Sample RFI questions, v2/);
});

test("respond-by validation returns field messages", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/responses", { title: "", kind: "Fax", due: "tomorrow", owner: "ZZ", pursuit: "nope" });
  assert.equal(res.statusCode, 400);
  const f = res.json().fields;
  for (const k of ["title", "kind", "due", "owner", "pursuit"]) assert.ok(f[k], `expected an error for ${k}`);
  assert.equal((await a.send("POST", "/api/responses", item({ status: "Sent" }))).statusCode, 400, "cannot create as Sent");
  assert.equal((await a.send("POST", "/api/responses", item({ title: "x".repeat(121) }))).statusCode, 400);
  assert.equal((await a.send("PUT", "/api/responses/r1", { due: "2026-02-30T10:00" })).statusCode, 400);
});

test("status flow: New > Drafting > Ready for review > Sent (confirmed, nothing sent) > undo > Skipped", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const id = (await a.send("POST", "/api/responses", item())).json().id;
  const drafted = await a.send("PUT", `/api/responses/${id}`, { draft: "Hello team, [edit me]" });
  assert.equal(drafted.json().status, "Drafting", "saving a draft on a New item moves it to Drafting");
  const step = (status: string, extra = {}) => a.send("POST", `/api/responses/${id}/status`, { status, ...extra });
  assert.equal((await step("Ready for review")).json().item.status, "Ready for review");
  assert.equal((await a.send("PUT", `/api/responses/${id}`, { status: "Sent" })).statusCode, 400, "edit form cannot mark as sent");
  const unconfirmed = await step("Sent");
  assert.equal(unconfirmed.statusCode, 400);
  assert.match(unconfirmed.json().error, /Nothing is sent/);
  const sent = await step("Sent", { confirm: true });
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.json().nothingSent, true);
  assert.match(sent.json().message, /Nothing was sent/);
  assert.equal(sent.json().item.status, "Sent");
  assert.equal(sent.json().item.sentBy, "Sample Admin");
  assert.match(sent.json().item.sentOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(sent.json().previous, "Ready for review");
  const undone = await step("Ready for review", { undo: true });
  assert.equal(undone.json().item.status, "Ready for review");
  assert.equal(undone.json().item.sentBy, "", "leaving Sent clears the sent record");
  assert.equal((await step("Skipped")).json().item.status, "Skipped");
  assert.equal((await step("Bogus")).statusCode, 400);
  const log = activity(db).filter(r => r.entity === "response" && r.entity_id === id);
  assert.deepEqual(log.map(r => r.action), ["create", "edit", "status", "status", "status", "status"]);
  assert.match(log[3].summary, /recorded only; nothing was sent/);
  assert.match(log[4].summary, /\(undo\)/);
  assert.deepEqual(JSON.parse(log[5].changes), { status: { from: "Ready for review", to: "Skipped" } });
});

test("saving the profile rescores pursuits on the server and logs the edit", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const e = await login(app, "ed@example.com");
  const before = (await e.get("/api/pursuits/o1")).json().score;
  assert.equal(before.factors.find((f: any) => f.key === "naics").points, 30, "541512 is on the seeded list");

  const bad = await e.send("PUT", "/api/profile", { naics: ["54151"], setAsides: ["Imaginary"] });
  assert.equal(bad.statusCode, 400);
  assert.ok(bad.json().fields.naics);
  assert.ok(bad.json().fields.setAsides);

  const res = await e.send("PUT", "/api/profile", { naics: "611710\n611710", setAsides: ["Small Business"], vehicles: ["Sample Agency Support BPA"] });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(body.profile.naics, ["611710"], "duplicates removed");
  assert.deepEqual(body.changed.sort(), ["naics", "setAsides"]);
  const o1 = body.rescored.find((r: any) => r.id === "o1");
  assert.deepEqual(o1, { id: "o1", title: "Enterprise Service Desk Modernization", from: before.total, to: before.total - 30 });
  const after = (await e.get("/api/pursuits/o1")).json().score;
  assert.equal(after.total, before.total - 30);
  assert.match(after.factors.find((f: any) => f.key === "naics").reason, /outside our capabilities list/);
  const boot = (await e.get("/api/bootstrap")).json();
  assert.equal(boot.profile.updatedBy, "ed@example.com");
  assert.equal(boot.pursuits.find((p: any) => p.id === "o1").score.total, after.total);

  const log = activity(db).filter(r => r.action === "profile_edit");
  assert.equal(log.length, 1);
  assert.equal(log[0].user_email, "ed@example.com");
  assert.deepEqual(JSON.parse(log[0].changes).naics.to, ["611710"]);

  const again = await e.send("PUT", "/api/profile", body.profile);
  assert.deepEqual(again.json().changed, []);
  assert.equal(activity(db).filter(r => r.action === "profile_edit").length, 1, "no-op save is not logged");
});

test("dashboard returns counts, top 5 matches, respond-next and scoped recent activity", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const a = await login(app, ADMIN);
  const d = (await a.get("/api/dashboard")).json();
  assert.equal(d.bestMatches.length, 5);
  const totals = d.bestMatches.map((p: any) => p.score.total);
  assert.deepEqual(totals, totals.slice().sort((x: number, y: number) => y - x));
  assert.ok(d.respondNext.length <= 3 && d.respondNext.every((r: any) => r.status !== "Sent" && r.status !== "Skipped"));
  assert.ok(d.counts.openPursuits > 0);
  assert.ok(d.counts.respondUrgent >= 2, "seed has overdue and under-24-hour items");
  assert.ok(d.counts.followupsOverdue > 0);
  assert.ok(d.followupsDue.items.every((f: any) => !f.done));
  assert.equal(d.recentActivity.scope, "team");
  assert.ok(d.recentActivity.items.every((r: any) => !["login", "logout"].includes(r.action) && !("ip" in r)));
  const v = await login(app, "view@example.com");
  const vd = (await v.get("/api/dashboard")).json();
  assert.equal(vd.recentActivity.scope, "mine");
  assert.equal(vd.recentActivity.items.length, 0);
});

test("marking a follow-up done is permission-checked and logged", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/followups/f1/done", { done: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().done, true);
  const back = await a.send("POST", "/api/followups/f1/done", { done: false });
  assert.equal(back.json().done, false);
  const log = activity(db).filter(r => r.entity === "followup");
  assert.equal(log.length, 2);
  assert.match(log[0].summary, /Completed follow-up/);
});

// FOR-28 RB1: Owner may be a real user (assignee), not only a team-roster id — needed when team is empty (owner-only seed).
test("RB1: respond-by Owner accepts a real user id from assignees, and still accepts a legacy team id", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.ok(Array.isArray(boot.assignees) && boot.assignees.length >= 1, "bootstrap lists assignees");
  const uid = boot.assignees[0].id;
  const asUser = await a.send("POST", "/api/responses", item({ owner: String(uid), title: "User-owned RFI" }));
  assert.equal(asUser.statusCode, 201, asUser.body);
  assert.equal(asUser.json().owner, String(uid));
  const asTeam = await a.send("POST", "/api/responses", item({ owner: "JM", title: "Team-owned RFI" }));
  assert.equal(asTeam.statusCode, 201, "legacy team ids still work");
  assert.equal(asTeam.json().owner, "JM");
  const bad = await a.send("POST", "/api/responses", item({ owner: "999999" }));
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().fields.owner, /user list/);
  // Empty team + user owner: still creatable (owner-only installs).
  db.prepare("DELETE FROM team").run();
  const emptyTeam = await a.send("POST", "/api/responses", item({ owner: String(uid), title: "No team roster" }));
  assert.equal(emptyTeam.statusCode, 201, emptyTeam.body);
});
