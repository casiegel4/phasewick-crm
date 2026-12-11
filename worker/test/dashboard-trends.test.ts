import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { TREND_WEEKS, pipelineByStage, weekStarts, weeklyCounts } from "../../app/src/features.js";
import { CLOSED_STAGES, STAGES } from "../../app/src/pipeline.js";

// Dashboard refresh: the weekly trend counts and the Pipeline-by-stage totals that GET /api/dashboard adds. Fictional data only.
const TODAY = "2026-11-11";
const ago = (n: number) => { const [y, m, d] = TODAY.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10); };

test("weeklyCounts: eight rolling 7-day buckets ending today, oldest first; bad, future and too-old dates are left out", () => {
  assert.equal(TREND_WEEKS, 8);
  assert.deepEqual(weeklyCounts([], TODAY), [0, 0, 0, 0, 0, 0, 0, 0]);
  const got = weeklyCounts([TODAY, ago(6), ago(7), ago(13), ago(14), ago(55), ago(56), ago(-2), "", null, undefined, "not a date", "11/11/2026", `${TODAY}T09:30:00.000Z`], TODAY);
  assert.deepEqual(got, [1, 0, 0, 0, 0, 1, 2, 3], "today, 6 days ago and a full stamp of today land in the newest bucket; 56 days ago and two days ahead are out");
  assert.deepEqual(weeklyCounts([ago(-1)], TODAY), [0, 0, 0, 0, 0, 0, 0, 1], "a UTC date one day ahead of the local day is a record made this evening: newest bucket");
  assert.deepEqual(weeklyCounts([ago(-2), "2026-99-99"], TODAY), [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(weeklyCounts([TODAY, ago(7), ago(20), ago(21)], TODAY, 3), [1, 1, 1], "the window length is a parameter");
  assert.deepEqual(weekStarts(TODAY), ["2026-09-17", "2026-09-24", "2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22", "2026-10-29", "2026-11-05"]);
  assert.equal(weekStarts(TODAY).length, weeklyCounts([], TODAY).length);
});

test("pipelineByStage: every stage in board order, real values added, $1 placeholders counted and never added, closed stages flagged", () => {
  const rows = pipelineByStage([
    { stage: "Capture", role: "Prime", totalValue: "1,000,000", shareValue: "5" },
    { stage: "Capture", role: "Sub", totalValue: "9000000", shareValue: "250000.50" },
    { stage: "Capture", role: "Prime", contractType: "IDIQ", totalValue: "99000000" },
    { stage: "Capture", role: "Prime" },
    { stage: "Proposal", role: "Sub", contractType: "Unfunded", shareValue: "400000" },
    { stage: "Won", role: "Prime", totalValue: "300000" },
    { stage: "No-bid", role: "Prime", totalValue: "700000" },
    { stage: "Not a stage", role: "Prime", totalValue: "123" },
    {}
  ]);
  assert.deepEqual(rows.map(r => r.stage), STAGES);
  assert.deepEqual(rows.filter(r => !r.open).map(r => r.stage), CLOSED_STAGES);
  const by = Object.fromEntries(rows.map(r => [r.stage, r]));
  assert.deepEqual(by.Capture, { stage: "Capture", open: true, count: 4, value: 1250000.5, placeholders: 2 });
  assert.deepEqual(by.Proposal, { stage: "Proposal", open: true, count: 1, value: 0, placeholders: 1 });
  assert.deepEqual(by.Won, { stage: "Won", open: false, count: 1, value: 300000, placeholders: 0 });
  assert.deepEqual(by["No-bid"], { stage: "No-bid", open: false, count: 1, value: 700000, placeholders: 0 });
  assert.deepEqual(by.Identified, { stage: "Identified", open: true, count: 0, value: 0, placeholders: 0 });
  assert.equal(rows.reduce((n, r) => n + r.count, 0), 7, "unknown and missing stages are not counted anywhere");
});

test("GET /api/dashboard: trends and pipelineByStage are numbers only, match the records, and move when records change", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const before = (await a.get("/api/dashboard")).json();
  const pursuits = (await a.get("/api/bootstrap")).json().pursuits as any[];
  assert.deepEqual(Object.keys(before.trends).sort(), ["followupsDone", "pursuitsClosed", "pursuitsCreated", "responsesSent", "weeks"]);
  assert.equal(before.trends.weeks.length, 8);
  assert.ok(before.trends.weeks.every((w: unknown) => typeof w === "string" && /^\d{4}-\d{2}-\d{2}$/.test(w)));
  for (const k of ["followupsDone", "pursuitsClosed", "pursuitsCreated", "responsesSent"]) {
    assert.equal(before.trends[k].length, 8, k);
    assert.ok(before.trends[k].every((n: unknown) => Number.isInteger(n) && (n as number) >= 0), k);
  }
  assert.deepEqual(before.pipelineByStage.map((r: any) => r.stage), STAGES);
  for (const r of before.pipelineByStage) {
    const mine = pursuits.filter(p => p.stage === r.stage);
    assert.deepEqual(Object.keys(r).sort(), ["count", "open", "placeholders", "stage", "value"]);
    assert.equal(r.count, mine.length, r.stage);
    assert.equal(r.placeholders, mine.filter(p => p.valuation.placeholder).length, r.stage);
    assert.equal(r.value, mine.filter(p => !p.valuation.placeholder).reduce((n, p) => n + p.valuation.value, 0), r.stage);
  }
  assert.equal(before.pipelineByStage.filter((r: any) => r.open).reduce((n: number, r: any) => n + r.count, 0), before.counts.openPursuits, "open rows add up to the Open pursuits KPI");

  assert.equal((await a.send("POST", "/api/pursuits", { title: "Fictional Trend Pursuit", stage: "Capture", role: "Prime", totalValue: "250000" })).statusCode, 201);
  assert.equal((await a.send("POST", "/api/pursuits", { title: "Fictional Placeholder Pursuit", stage: "Capture", role: "Prime", contractType: "GWAC", totalValue: "9000000" })).statusCode, 201);
  const fu = (await a.get("/api/bootstrap")).json().followups.find((f: any) => !f.done);
  assert.equal((await a.send("POST", `/api/followups/${fu.id}/done`, { done: true })).statusCode, 200);
  const after = (await a.get("/api/dashboard")).json();
  const cap = (d: any) => d.pipelineByStage.find((r: any) => r.stage === "Capture");
  assert.equal(after.trends.pursuitsCreated[7], before.trends.pursuitsCreated[7] + 2, "new pursuits land in the newest week");
  assert.equal(after.trends.followupsDone[7], before.trends.followupsDone[7] + 1, "a follow-up completed today lands in the newest week");
  assert.equal(cap(after).count, cap(before).count + 2);
  assert.equal(cap(after).value, cap(before).value + 250000, "the GWAC pursuit adds no dollars");
  assert.equal(cap(after).placeholders, cap(before).placeholders + 1);
});

test("GET /api/dashboard: every role reads the same team-wide trend and stage totals; signed-out gets 401; activity scope is unchanged", async () => {
  const { app, db } = await setup();
  const roles = ["Viewer", "Member", "Editor", "Manager", "Admin"] as const;
  for (const r of roles) await addUser(db, `${r.toLowerCase()}-trend@example.com`, r);
  const owner = (await (await login(app, ADMIN)).get("/api/dashboard")).json();
  for (const r of roles) {
    const c = await login(app, `${r.toLowerCase()}-trend@example.com`);
    const res = await c.get("/api/dashboard");
    assert.equal(res.statusCode, 200, r);
    const d = res.json();
    assert.deepEqual(d.trends, owner.trends, r);
    assert.deepEqual(d.pipelineByStage, owner.pipelineByStage, r);
    assert.equal(d.recentActivity.scope, "mine", `${r}: only the account owner sees team activity`);
    assert.ok(d.recentActivity.items.every((i: any) => i.user_email === `${r.toLowerCase()}-trend@example.com`), `${r}: recent activity is their own rows only`);
    assert.ok(!/@example\.com/.test(JSON.stringify([d.trends, d.pipelineByStage])), "no user details in the new fields");
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/dashboard" })).statusCode, 401);
  const v = await login(app, "viewer-trend@example.com");
  assert.equal((await v.send("POST", "/api/pursuits", { title: "Fictional Viewer Pursuit" })).statusCode, 403, "Viewer still cannot write");
  for (const m of ["POST", "PUT", "DELETE"] as const) assert.notEqual((await v.send(m, "/api/dashboard", {})).statusCode, 200, `${m} /api/dashboard is not a route`);
});
