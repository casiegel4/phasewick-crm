// Financials: target_pct, computed targetDollars, fiscal year/quarter/month/year bucketing, GET /api/financials, and exports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { cleanPct, computeTargetDollars } from "../../app/src/pipeline.js";
import { aggregateFinancials, bucketOf, calendarQuarterOf, fiscalQuarterOf, fiscalYearOf } from "../../app/src/financials.js";
import { buildPipelineXlsx } from "../../app/src/export-writers.js";

test("fiscal year and quarter math: US Federal FY (Oct 1 - Sep 30) edge cases", () => {
  // Sep 30 vs Oct 1 boundary
  assert.equal(fiscalYearOf("2026-09-30"), 2026);
  assert.equal(fiscalYearOf("2026-10-01"), 2027);
  assert.equal(fiscalYearOf("2027-09-30"), 2027);
  assert.equal(fiscalYearOf("2027-10-01"), 2028);
  assert.equal(fiscalYearOf("2026-01-01"), 2026);
  assert.equal(fiscalYearOf("2026-12-31"), 2027);
  assert.equal(fiscalYearOf("2028-02-29"), 2028, "leap day");
  assert.equal(fiscalYearOf("2026-02-29"), null, "non-leap year invalid date");
  assert.equal(fiscalYearOf("2026-02-30"), null);
  assert.equal(fiscalYearOf(""), null);
  assert.equal(fiscalYearOf("not-a-date"), null);

  // Federal fiscal quarters
  assert.deepEqual(fiscalQuarterOf("2026-10-01"), { fy: 2027, q: 1, key: "FY2027-Q1", label: "FY2027 Q1" });
  assert.deepEqual(fiscalQuarterOf("2026-12-31"), { fy: 2027, q: 1, key: "FY2027-Q1", label: "FY2027 Q1" });
  assert.deepEqual(fiscalQuarterOf("2027-01-01"), { fy: 2027, q: 2, key: "FY2027-Q2", label: "FY2027 Q2" });
  assert.deepEqual(fiscalQuarterOf("2027-04-01"), { fy: 2027, q: 3, key: "FY2027-Q3", label: "FY2027 Q3" });
  assert.deepEqual(fiscalQuarterOf("2027-07-01"), { fy: 2027, q: 4, key: "FY2027-Q4", label: "FY2027 Q4" });
  assert.deepEqual(fiscalQuarterOf("2026-09-30"), { fy: 2026, q: 4, key: "FY2026-Q4", label: "FY2026 Q4" });

  // Calendar quarters
  assert.deepEqual(calendarQuarterOf("2026-01-01"), { year: 2026, q: 1, key: "2026-Q1", label: "2026 Q1" });
  assert.deepEqual(calendarQuarterOf("2026-09-30"), { year: 2026, q: 3, key: "2026-Q3", label: "2026 Q3" });
  assert.deepEqual(calendarQuarterOf("2026-10-01"), { year: 2026, q: 4, key: "2026-Q4", label: "2026 Q4" });

  // Buckets for all 4 periods
  assert.deepEqual(bucketOf("2026-10-01", "month"), { key: "2026-10", label: "Oct 2026" });
  assert.deepEqual(bucketOf("2026-10-01", "quarter"), { key: "2026-Q4", label: "2026 Q4" });
  assert.deepEqual(bucketOf("2026-10-01", "year"), { key: "2026", label: "2026" });
  assert.deepEqual(bucketOf("2026-10-01", "fy"), { key: "FY2027", label: "FY2027" });
  assert.deepEqual(bucketOf("2026-09-30", "fy"), { key: "FY2026", label: "FY2026" });
  assert.deepEqual(bucketOf("", "fy"), { key: "undated", label: "Undated" });
});

test("cleanPct and computeTargetDollars: default 10%, adjustable, IDIQ/$1-placeholder rule respected", () => {
  assert.equal(cleanPct("10"), "10");
  assert.equal(cleanPct("15.5%"), "15.5");
  assert.equal(cleanPct("0"), "0");
  assert.equal(cleanPct("100"), "100");
  for (const bad of ["-1", "100.01", "101", "abc", "10.123", "", "Infinity", "1e2"]) {
    assert.equal(cleanPct(bad), null, bad);
  }

  assert.equal(computeTargetDollars({ role: "Prime", totalValue: "1000000" }), 100000, "default 10%");
  assert.equal(computeTargetDollars({ role: "Prime", totalValue: "1000000", targetPct: "25" }), 250000);
  assert.equal(computeTargetDollars({ role: "Sub", totalValue: "9000000", shareValue: "400000", targetPct: "12.5" }), 50000);
  assert.equal(computeTargetDollars({ role: "Prime", contractType: "IDIQ", totalValue: "50000000", targetPct: "20" }), 0, "IDIQ $1 placeholder -> 0 target dollars");
  assert.equal(computeTargetDollars({ role: "Prime", contractType: "GWAC", totalValue: "50000000", targetPct: "10" }), 0);
  assert.equal(computeTargetDollars({ role: "Prime", contractType: "Unfunded", totalValue: "50000000", targetPct: "10" }), 0);
  assert.equal(computeTargetDollars({ role: "Prime", totalValue: "" }), 0, "missing value $1 placeholder -> 0 target dollars");
});

test("aggregateFinancials: buckets TCV and targetDollars, excludes closed by default, puts undated last", () => {
  const sample = [
    { stage: "Capture", role: "Prime", totalValue: "1000000", targetPct: "10", due: "2026-09-30" },
    { stage: "Proposal", role: "Prime", totalValue: "2000000", targetPct: "25", due: "2026-10-01" },
    { stage: "Capture", role: "Prime", contractType: "IDIQ", totalValue: "99000000", targetPct: "50", due: "2026-10-15" },
    { stage: "Won", role: "Prime", totalValue: "500000", targetPct: "10", due: "2026-10-20" },
    { stage: "Identified", role: "Prime", totalValue: "300000", targetPct: "20", due: "" }
  ];
  const openFy = aggregateFinancials(sample, "fy");
  // No expected award dates here, so every dated pursuit falls back to its response due date. Weighted uses the stage Pwin
  // (Capture 25%, Proposal 35%, Identified 10%) and pGo 100%.
  assert.equal(openFy.dateField, "awardDate");
  assert.equal(openFy.fallbackDateField, "due");
  assert.equal(openFy.includeClosed, false);
  assert.deepEqual(openFy.buckets.map(b => b.key), ["FY2026", "FY2027", "undated"]);
  assert.deepEqual(openFy.buckets[0], { key: "FY2026", label: "FY2026", count: 1, tcv: 1000000, targetDollars: 100000, weighted: 250000, placeholders: 0, dueFallbacks: 1 });
  assert.deepEqual(openFy.buckets[1], { key: "FY2027", label: "FY2027", count: 2, tcv: 2000000, targetDollars: 500000, weighted: 700000, placeholders: 1, dueFallbacks: 2 });
  assert.deepEqual(openFy.buckets[2], { key: "undated", label: "Undated", count: 1, tcv: 300000, targetDollars: 60000, weighted: 30000, placeholders: 0, dueFallbacks: 0 });
  assert.deepEqual(openFy.totals, { count: 4, tcv: 3300000, targetDollars: 660000, weighted: 980000, placeholders: 1, dueFallbacks: 3 });

  const allFy = aggregateFinancials(sample, "fy", { includeClosed: true });
  assert.equal(allFy.totals.count, 5);
  assert.equal(allFy.totals.tcv, 3800000);
  assert.equal(allFy.totals.targetDollars, 710000);
});

test("API: pursuit targetPct, computed targetDollars, GET /api/financials, permissions, dashboard tcvByFy, and exports", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "member-fin@example.com", "Member");
  await addUser(db, "viewer-fin@example.com", "Viewer");
  const m = await login(app, "member-fin@example.com");
  const v = await login(app, "viewer-fin@example.com");

  // Create pursuit with custom targetPct
  const created = await a.send("POST", "/api/pursuits", {
    title: "Fictional FY27 Target Pursuit", stage: "Capture", role: "Prime",
    totalValue: "4000000", targetPct: "15", due: "2026-10-15"
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().targetPct, "15");
  assert.equal(created.json().targetDollars, 600000);

  // Default targetPct is 10 when omitted
  const def = await a.send("POST", "/api/pursuits", {
    title: "Fictional Default Pct", stage: "Capture", role: "Prime", totalValue: "1000000", due: "2026-09-30"
  });
  assert.equal(def.statusCode, 201);
  assert.equal(def.json().targetPct, "10");
  assert.equal(def.json().targetDollars, 100000);

  // Invalid targetPct rejected
  assert.equal((await a.send("PUT", `/api/pursuits/${def.json().id}`, { targetPct: "150" })).statusCode, 400);
  assert.equal((await a.send("PUT", `/api/pursuits/${def.json().id}`, { targetPct: "-5" })).statusCode, 400);

  // GET /api/financials across all periods
  for (const period of ["month", "quarter", "year", "fy"]) {
    const res = await a.get(`/api/financials?period=${period}`);
    assert.equal(res.statusCode, 200, period);
    assert.equal(res.json().period, period);
    assert.ok(Array.isArray(res.json().buckets));
  }
  assert.equal((await a.get("/api/financials?period=decade")).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/financials?period=fy" })).statusCode, 401);

  // Dashboard tcvByFy matches /api/financials?period=fy
  const fyApi = (await a.get("/api/financials?period=fy")).json();
  const dash = (await a.get("/api/dashboard")).json();
  assert.deepEqual(dash.tcvByFy, fyApi.buckets);

  // Member and Viewer read access; revoked read -> 403
  assert.deepEqual((await m.get("/api/financials?period=fy")).json(), fyApi);
  assert.deepEqual((await v.get("/api/financials?period=fy")).json(), fyApi);
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Viewer: { read: false } } })).statusCode, 200);
  assert.equal((await v.get("/api/financials?period=fy")).statusCode, 403);
  assert.equal((await a.send("POST", "/api/permissions/reset")).statusCode, 200);

  // CSV export includes targetPct and targetDollars
  const csv = (await a.get("/api/export/pursuits.csv")).body;
  const header = csv.split(/\r?\n/)[0];
  assert.ok(header.includes("targetPct") && header.includes("targetDollars"), `CSV header: ${header}`);

  // Excel export includes Target % and Target ($)
  const xlsx = buildPipelineXlsx([
    { title: "Test", agency: "DoD", stage: "Capture", role: "Prime", due: "2026-10-15", value: 4000000, targetPct: "15", targetDollars: 600000, owner: "JM" }
  ], ["Capture"]);
  const text = new TextDecoder().decode(xlsx);
  assert.ok(text.includes("Target %") && text.includes("Target ($)") && text.includes("600000"));
});
