// Daily pipeline totals: what is recorded, the live point for today, ranges and who may see them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { localToday } from "../../app/src/pipeline.js";
import { pipelineGroups, recordPipelineSnapshot, startPipelineSnapshots } from "../../app/src/pipeline-history.js";

const URL = "/api/pipeline-history";
const ago = (n: number) => new Date(Date.parse(`${localToday()}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
const sum = (g: any[], k: string) => g.reduce((n, x) => n + x[k], 0);

test("totals match the dashboard and Financials, count unvalued pursuits, and leave out closed ones", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const groups = pipelineGroups(db), money = (await a.get("/api/financials")).json().totals, counts = (await a.get("/api/dashboard")).json().counts;
  assert.equal(sum(groups, "count"), counts.openPursuits);
  assert.deepEqual([sum(groups, "value"), sum(groups, "weighted")], [money.tcv, money.weighted]);
  assert.ok(money.placeholders > 0, "the sample data has pursuits without a counted value");
  assert.ok(groups.every(g => !["Won", "Lost", "No-bid"].includes(g.stage)));
});

test("one row per day: a later run the same day replaces it, and the timer records at start", async () => {
  const { app, db } = await setup();
  recordPipelineSnapshot(db);
  const before = pipelineGroups(db);
  const a = await login(app, ADMIN);
  await a.send("POST", "/api/pursuits", { title: "Fictional extra", agency: "Example Agency", stage: "Capture", role: "Prime", totalValue: "1000000" });
  clearInterval(startPipelineSnapshots(db, () => assert.fail("no failure")));
  const rows = db.prepare("SELECT day, groups_json FROM pipeline_snapshots").all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].day, localToday());
  assert.equal(sum(JSON.parse(rows[0].groups_json), "count"), sum(before, "count") + 1);
});

test("history is oldest first with today live; ranges are 30, 90 or 365 days", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const empty = (await a.get(URL)).json();
  assert.equal(empty.since, null);
  assert.deepEqual(empty.days.map((d: any) => d.day), [localToday()]);
  for (const n of [200, 60, 5, 0]) recordPipelineSnapshot(db, ago(n));
  await a.send("POST", "/api/pursuits", { title: "Fictional extra", agency: "Example Agency", stage: "Capture", role: "Prime" });
  const days = async (q: string) => (await a.get(URL + q)).json().days.map((d: any) => d.day);
  assert.deepEqual(await days("?days=30"), [ago(5), ago(0)]);
  assert.deepEqual(await days(""), [ago(60), ago(5), ago(0)]);
  assert.deepEqual(await days("?days=365"), [ago(200), ago(60), ago(5), ago(0)]);
  const h = (await a.get(URL)).json();
  assert.equal(h.since, ago(200));
  assert.equal(sum(h.days.at(-1).groups, "count"), sum(h.days.at(-2).groups, "count") + 1, "today is worked out live");
  assert.equal((await a.get(`${URL}?days=31`)).statusCode, 400);
});

test("history needs View records and See everyone's pursuits", async () => {
  const { app, db } = await setup();
  await addUser(db, "member@example.com", "Member");
  const a = await login(app, ADMIN), m = await login(app, "member@example.com");
  assert.equal((await app.inject({ method: "GET", url: URL })).statusCode, 401);
  assert.equal((await m.get(URL)).statusCode, 200);
  for (const cap of ["viewTeam", "read"]) {
    await a.send("PUT", "/api/permissions", { overrides: { Member: { [cap]: false } } });
    assert.equal((await m.get(URL)).statusCode, 403, cap);
  }
});
