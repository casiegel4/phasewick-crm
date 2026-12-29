// Custom Home dashboards: CRUD, layout validation, privacy, sharing, copies, limits and backup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { validateDashboardLayout } from "../../app/src/dashboards.js";

const URL = "/api/dashboards";
const layout = (widgets: unknown[] = [{ id: "w1", type: "funnel", w: 6 }], filters?: unknown) => ({ widgets, ...(filters ? { filters } : {}) });
const custom = (o: object = {}, w = 6) => layout([{ id: "c", type: "custom", w, opts: { title: "By agency", show: "count", split: "agency", as: "bars", only: "all", ...o } }]);

async function people() {
  const { app, db } = await setup();
  await addUser(db, "viewer@example.com", "Viewer");
  await addUser(db, "member@example.com", "Member");
  return { app, db, admin: await login(app, ADMIN), viewer: await login(app, "viewer@example.com"), member: await login(app, "member@example.com") };
}

test("a person keeps many dashboards: create, list in order, change, delete; Viewers too", async () => {
  const { viewer } = await people();
  assert.deepEqual((await viewer.get(URL)).json(), { items: [] });
  const one = await viewer.send("POST", URL, { name: "  My week ", layout: layout(undefined, { role: "Prime", period: "fq", client: "3" }) });
  assert.equal(one.statusCode, 201, one.body);
  const d = one.json();
  assert.deepEqual([d.name, d.base, d.shared, d.hidden, d.layout.filters.period], ["My week", "", false, false, "fq"]);
  const two = (await viewer.send("POST", URL, { name: "Second", layout: layout([]) })).json();
  assert.equal((await viewer.send("PUT", `${URL}/${two.id}`, { position: 0 })).json().position, 0);
  assert.deepEqual((await viewer.get(URL)).json().items.map((x: any) => x.name), ["Second", "My week"]);
  const put = (await viewer.send("PUT", `${URL}/${d.id}`, { name: "Renamed", layout: custom() })).json();
  assert.deepEqual([put.name, put.layout.widgets[0].opts.split], ["Renamed", "agency"]);
  assert.equal((await viewer.send("DELETE", `${URL}/${d.id}`)).json().ok, true);
  assert.equal((await viewer.get(`${URL}/${d.id}`)).statusCode, 404);
});

test("a ready-made tab has one replacement per person, and Today cannot be hidden", async () => {
  const { member, admin } = await people();
  const t = await member.send("POST", URL, { name: "Today", base: "today", layout: layout() });
  assert.equal(t.statusCode, 201);
  assert.equal((await member.send("POST", URL, { name: "Again", base: "today", layout: layout() })).statusCode, 409);
  assert.equal((await admin.send("POST", URL, { name: "Mine", base: "today", layout: layout() })).statusCode, 201, "per person");
  assert.equal((await member.send("PUT", `${URL}/${t.json().id}`, { hidden: true })).statusCode, 400);
  assert.equal((await member.send("POST", URL, { name: "P", base: "pipeline", hidden: true, layout: layout() })).json().hidden, true);
  assert.equal((await admin.send("POST", URL, { name: "T", base: "constructor", layout: layout() })).statusCode, 400);
});

test("a private dashboard is a 404 to everyone else, Admins included; a shared one can be opened and copied, not changed", async () => {
  const { member, admin } = await people();
  const d = (await member.send("POST", URL, { name: "Mine", layout: custom() })).json(), at = `${URL}/${d.id}`;
  for (const r of [admin.get(at), admin.send("PUT", at, { name: "x" }), admin.send("DELETE", at), admin.send("POST", `${at}/copy`, {})]) assert.equal((await r).statusCode, 404);
  assert.deepEqual((await admin.get(`${URL}/shared`)).json(), { items: [] });
  await member.send("PUT", at, { shared: true });
  const [s] = (await admin.get(`${URL}/shared`)).json().items;
  assert.deepEqual([s.id, s.ownerName, s.mine, s.widgets, s.types], [d.id, "member", false, 1, ["custom"]]);
  assert.equal((await member.get(`${URL}/shared`)).json().items[0].mine, true);
  const seen = (await admin.get(at)).json();
  assert.deepEqual([seen.ownerName, seen.mine], ["member", false]);
  assert.equal((await admin.send("PUT", at, { name: "x" })).statusCode, 404);
  assert.equal((await admin.send("DELETE", at)).statusCode, 404);
  const copy = await admin.send("POST", `${at}/copy`, { name: "My copy" });
  assert.equal(copy.statusCode, 201);
  assert.deepEqual([copy.json().name, copy.json().shared, copy.json().base, copy.json().layout], ["My copy", false, "", d.layout]);
  await member.send("PUT", at, { shared: false });
  assert.equal((await admin.get(at)).statusCode, 404);
});

test("signed out is 401, a missing CSRF token is refused, a role without View records is 403, and 30 is the limit", async () => {
  const { app, admin, viewer } = await people();
  assert.equal((await app.inject({ method: "GET", url: URL })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: URL, payload: { name: "x", layout: layout() }, cookies: { iqsig_sid: viewer.sid } })).statusCode, 403);
  for (let i = 0; i < 30; i++) assert.equal((await viewer.send("POST", URL, { name: `D${i}`, layout: layout([]) })).statusCode, 201);
  const over = await viewer.send("POST", URL, { name: "One more", layout: layout([]) });
  assert.equal(over.statusCode, 400);
  assert.match(over.json().error, /up to 30/);
  const [first] = (await viewer.get(URL)).json().items;
  assert.equal((await viewer.send("POST", `${URL}/${first.id}/copy`, {})).statusCode, 400);
  await admin.send("PUT", "/api/permissions", { overrides: { Viewer: { read: false } } });
  assert.equal((await viewer.get(URL)).statusCode, 403);
});

test("layouts: only known keys, types, widths, options and filters are accepted", () => {
  const ok = (l: unknown) => "json" in validateDashboardLayout(l);
  for (const good of [layout(), layout([]), custom(), custom({ as: "number", split: "none" }, 3), layout([{ id: "h", type: "history", w: 6 }, { id: "i", type: "history", w: 12, opts: { show: "both", days: 365 } }]),
    layout([{ id: "k", type: "kpi-open", w: 3 }, { id: "n", type: "numbers", w: 12 }, { id: "r", type: "roadmap", w: 8 }])]) assert.ok(ok(good), JSON.stringify(good));
  const w = (o: object) => layout([{ id: "a", type: "funnel", w: 6, ...o }]);
  const bad: unknown[] = [null, [], "{", {}, { widgets: {} }, { ...layout(), extra: 1 }, w({ type: "constructor" }), w({ type: "__proto__" }), w({ w: 5 }), w({ w: 3 }), w({ w: "6" }), w({ id: "<b>" }), w({ id: "" }), w({ html: "x" }), w({ opts: {} }),
    layout([{ id: "a", type: "funnel", w: 6 }, { id: "a", type: "best", w: 6 }]), layout([{ id: "r", type: "roadmap", w: 6 }]), layout(Array.from({ length: 31 }, (_, i) => ({ id: `w${i}`, type: "best", w: 6 }))),
    custom({ as: "number" }), custom({ split: "none" }), custom({ title: " " }), custom({ title: "x".repeat(61) }), custom({ show: "salary" }), custom({ evil: 1 }), custom({}, 3), layout([{ id: "c", type: "custom", w: 6 }]),
    layout([{ id: "h", type: "history", w: 6, opts: { days: 31 } }]), layout([], { role: "Boss" }), layout([], { client: "1 OR 1" }), layout([], { period: "ever" }), layout([], { owner: 5 }), layout([], { x: 1 }), layout([], { owner: "x".repeat(65) }), " ".repeat(17000)];
  for (const b of bad) assert.ok(!ok(b), JSON.stringify(b)?.slice(0, 120));
});

test("backup: dashboards and daily totals round trip; a file from before them leaves the site's own in place; bad rows are refused", async () => {
  const { db, admin } = await people();
  const d = (await admin.send("POST", URL, { name: "Kept", layout: custom(), shared: true })).json();
  db.prepare("INSERT INTO pipeline_snapshots (day, groups_json) VALUES ('2026-01-02', ?)").run(JSON.stringify([{ stage: "Capture", role: "Prime", count: 1, value: 5, weighted: 2 }]));
  const backup = (await admin.get("/api/backup/export")).json();
  const restore = (b: unknown) => admin.send("POST", "/api/backup/restore", { backup: b, confirm: "RESTORE" });
  const days = () => (db.prepare("SELECT COUNT(*) n FROM pipeline_snapshots").get() as any).n;
  await admin.send("DELETE", `${URL}/${d.id}`);
  db.prepare("DELETE FROM pipeline_snapshots").run();
  const r = await restore(backup);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await admin.get(`${URL}/${d.id}`)).json().name, "Kept");
  assert.equal(days(), 1);

  const old = structuredClone(backup);
  old.migrations = old.migrations.filter((m: string) => m !== "047_dashboards.sql" && m !== "048_step_up.sql");
  delete old.tables.dashboards; delete old.tables.pipeline_snapshots;
  const dry = (await admin.send("POST", "/api/backup/restore", { backup: old, dryRun: true })).json();
  assert.deepEqual([dry.incoming.dashboards, dry.incoming.pipeline_snapshots], [1, 1]);
  assert.equal((await restore(old)).statusCode, 200);
  assert.equal((await admin.get(`${URL}/${d.id}`)).statusCode, 200);
  assert.equal(days(), 1);

  const elsewhere = structuredClone(backup);
  elsewhere.tables.dashboards[0].user_id = 99999;
  assert.equal((await restore(elsewhere)).statusCode, 200, "a dashboard of someone who does not exist here is left out");
  assert.equal((await admin.get(URL)).json().items.length, 0);
  for (const change of [(t: any) => { t.dashboards[0].layout_json = '{"widgets":[{"id":"a","type":"evil","w":6}]}'; }, (t: any) => { t.dashboards[0].base = "x"; }, (t: any) => { t.dashboards[0].id = "<b>"; },
    (t: any) => { t.pipeline_snapshots[0].day = "soon"; }, (t: any) => { t.pipeline_snapshots[0].groups_json = '[{"stage":"<b>"}]'; }]) {
    const b = structuredClone(backup); change(b.tables);
    assert.equal((await restore(b)).statusCode, 400);
  }
});
