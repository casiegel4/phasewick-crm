// Pwin and pGo on pursuits (migration 046), weighted value, and the forecast by expected award date with the response
// due date as a marked fallback. All data is fictional. Paths resolve from app/test and worker/test alike, so this file is
// shared as-is.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { ADMIN, login, setup } from "./helpers.js";
import { STAGE_PWIN, STAGES, forecastDateOf, probabilityOf, weightedValue } from "../../app/src/pipeline.js";
import { aggregateFinancials } from "../../app/src/financials.js";
import { COLLECTIONS, cleanInput } from "../../app/src/records.js";
import { TARGETS } from "../../app/src/importer.js";

const MIGRATIONS = new URL("../../app/migrations/", import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, new URL("../../app/", import.meta.url)), "utf8");

test("migration 046 adds pwin and pgo, empty, and keeps every earlier value", () => {
  const files = fs.readdirSync(MIGRATIONS).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
  assert.ok(files.includes("046_pwin_pgo.sql"));
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const run = (f: string) => db.transaction(() => db.exec(fs.readFileSync(new URL(f, MIGRATIONS), "utf8")))();
  for (const f of files.filter(f => f < "046")) run(f);
  db.exec(`INSERT INTO users (id, email, name, role, password_hash) VALUES (1, 'admin@example.com', 'Admin', 'Admin', 'h');
    INSERT INTO pursuits (id, title, stage, total_value, target_pct, award_date, created_by) VALUES ('o1', 'Fictional One', 'Proposal', '1000000', '20', '2027-05-01', 1);`);
  const before = db.prepare("SELECT * FROM pursuits").get() as Record<string, unknown>;
  run("046_pwin_pgo.sql");
  const after = db.prepare("SELECT * FROM pursuits").get() as Record<string, unknown>;
  for (const [k, v] of Object.entries(before)) assert.deepEqual(after[k], v, `${k} kept`);
  assert.equal(after.pwin, "");
  assert.equal(after.pgo, "");
});

test("probabilityOf: typed values win, otherwise stage default Pwin and 100% pGo (0% for no-bid); Won and Lost are known", () => {
  for (const s of STAGES) assert.ok(s in STAGE_PWIN, `default for ${s}`);
  assert.deepEqual(probabilityOf({ stage: "Proposal" }), { pwin: 35, pwinSource: "stage", pgo: 100, pgoSource: "default" });
  assert.deepEqual(probabilityOf({ stage: "Proposal", pwin: "60", pgo: "80" }), { pwin: 60, pwinSource: "set", pgo: 80, pgoSource: "set" });
  assert.deepEqual(probabilityOf({ stage: "Capture", pwin: "0" }), { pwin: 0, pwinSource: "set", pgo: 100, pgoSource: "default" }, "0% is a real value");
  assert.equal(probabilityOf({ stage: "Capture", bid: "No-bid" }).pgo, 0);
  assert.equal(probabilityOf({ stage: "No-bid" }).pgo, 0);
  assert.equal(probabilityOf({ stage: "Won", pwin: "30" }).pwin, 100, "a win is a win");
  assert.equal(probabilityOf({ stage: "Lost", pwin: "30" }).pwin, 0);
  assert.equal(probabilityOf({ stage: "Capture", pwin: "abc" }).pwinSource, "stage", "a bad stored value falls back");
});

test("weightedValue: value used x Pwin x pGo; placeholders weigh nothing", () => {
  assert.equal(weightedValue({ stage: "Proposal", role: "Prime", totalValue: "1000000", pwin: "40", pgo: "50" }), 200000);
  assert.equal(weightedValue({ stage: "Proposal", role: "Prime", totalValue: "1000000" }), 350000, "stage default 35%, pGo 100%");
  assert.equal(weightedValue({ stage: "Capture", role: "Sub", totalValue: "9000000", shareValue: "2000000", pwin: "50" }), 1000000, "a sub uses its work share");
  assert.equal(weightedValue({ stage: "Capture", role: "Prime", contractType: "IDIQ", totalValue: "50000000", pwin: "90" }), 0);
  assert.equal(weightedValue({ stage: "Capture", role: "Prime", totalValue: "" }), 0);
});

test("forecastDateOf: expected award date first, response due date as a fallback, else none", () => {
  assert.deepEqual(forecastDateOf({ awardDate: "2027-05-01", due: "2026-12-01" }), { date: "2027-05-01", basis: "award" });
  assert.deepEqual(forecastDateOf({ awardDate: "", due: "2026-12-01" }), { date: "2026-12-01", basis: "due" });
  assert.deepEqual(forecastDateOf({ awardDate: "soon", due: "" }), { date: "", basis: "none" });
});

test("aggregateFinancials places revenue by expected award date, counts due-date fallbacks, and sums weighted value", () => {
  const pursuits = [
    // Response due in FY2027 Q1, award in FY2027 Q3: the award quarter is the one that counts.
    { stage: "Proposal", role: "Prime", totalValue: "1000000", pwin: "50", due: "2026-12-01", awardDate: "2027-05-01" },
    // No award date: placed by its due date and counted as a fallback.
    { stage: "Capture", role: "Prime", totalValue: "2000000", due: "2027-01-15" },
    { stage: "Identified", role: "Prime", totalValue: "400000", due: "", awardDate: "" }
  ];
  const q = aggregateFinancials(pursuits, "quarter");
  assert.equal(q.dateField, "awardDate");
  assert.equal(q.fallbackDateField, "due");
  assert.deepEqual(q.buckets.map(b => [b.key, b.count, b.weighted, b.dueFallbacks]), [
    ["2027-Q1", 1, 500000, 1],
    ["2027-Q2", 1, 500000, 0],
    ["undated", 1, 40000, 0]
  ]);
  assert.deepEqual(q.totals, { count: 3, tcv: 3400000, targetDollars: 340000, weighted: 1040000, placeholders: 0, dueFallbacks: 1 });
});

test("API: pwin and pgo save and validate; pursuits carry probability, weightedValue and forecast; Financials and the dashboard follow the award date", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/pursuits", {
    title: "Fictional Weighted Pursuit", stage: "Proposal", role: "Prime", totalValue: "2000000", pwin: "45%", pgo: "80",
    due: "2027-01-10", awardDate: "2027-06-01"
  });
  assert.equal(res.statusCode, 201, res.body);
  const p = res.json();
  assert.equal(p.pwin, "45");
  assert.deepEqual(p.probability, { pwin: 45, pwinSource: "set", pgo: 80, pgoSource: "set" });
  assert.equal(p.weightedValue, 720000);
  assert.deepEqual(p.forecast, { date: "2027-06-01", basis: "award" });
  assert.equal((await a.send("PUT", `/api/pursuits/${p.id}`, { pwin: "120" })).statusCode, 400);
  assert.equal((await a.send("PUT", `/api/pursuits/${p.id}`, { pgo: "-1" })).statusCode, 400);
  const cleared = (await a.send("PUT", `/api/pursuits/${p.id}`, { pwin: "", awardDate: "" })).json();
  assert.equal(cleared.probability.pwinSource, "stage");
  assert.deepEqual(cleared.forecast, { date: "2027-01-10", basis: "due" });

  const fin = (await a.get("/api/financials?period=quarter")).json();
  assert.equal(fin.dateField, "awardDate");
  assert.ok(fin.totals.dueFallbacks >= 1, "the cleared pursuit is now a fallback");
  assert.equal(typeof fin.totals.weighted, "number");
  const dash = (await a.get("/api/dashboard")).json();
  assert.deepEqual(dash.tcvByFy, (await a.get("/api/financials?period=fy")).json().buckets);

  const header = (await a.get("/api/export/pursuits.csv")).body.split(/\r?\n/)[0].split(",");
  for (const k of ["pwin", "pgo", "weightedValue", "forecastDate"]) assert.ok(header.includes(k), `CSV has ${k}`);
});

test("import maps Pwin and pGo headers, and Target % keeps its own headers", () => {
  const t = (k: string) => TARGETS.pursuits.find(x => x.key === k)!;
  assert.ok(t("pwin").synonyms.includes("pwin") && t("pwin").synonyms.includes("win probability"));
  assert.ok(t("pgo").synonyms.includes("pgo"));
  assert.ok(!t("targetPct").synonyms.includes("pwin"), "pwin no longer lands in Target %");
  assert.equal(cleanInput(COLLECTIONS.pursuits, { title: "x", pwin: "101" }).errors.pwin, "Enter a percentage from 0 to 100.");
});

test("demo data sets Pwin on some pursuits and leaves others on the stage default", () => {
  const seed = JSON.parse(read("fixtures/seed.json"));
  const open = seed.pursuits.filter((p: any) => !["Won", "Lost", "No-bid"].includes(p.stage));
  assert.ok(open.some((p: any) => p.pwin) && open.some((p: any) => !p.pwin));
  for (const p of seed.pursuits) {
    const { errors } = cleanInput(COLLECTIONS.pursuits, p);
    assert.ok(!errors.pwin && !errors.pgo, p.id);
  }
});

test("Financials page and pursuit page show Pwin, pGo, weighted value and the forecast date with the due-date fallback marked", () => {
  const client = read("public/client.js");
  assert.match(client, /name: "pwin", label: "Pwin %"/);
  assert.match(client, /name: "pgo", label: "pGo %"/);
  assert.match(client, /\{ label: "Weighted value", html:/);
  assert.match(client, /\{ label: "Forecast date", html:/);
  assert.match(client, /no expected award date yet, so/);
  assert.match(client, /<th scope="col" class="num">Weighted<\/th>/);
  assert.match(client, /A\.ui\.tag\("Due date", \{ tone: "warn"/);
  assert.match(client, /pwin: x\.pwin, pgo: x\.pgo/, "the Financials edit dialog saves both");
  assert.match(read("public/styles.css"), /\.chart-bar-c \{ fill: var\(--funnel-3\); \}/);
});
