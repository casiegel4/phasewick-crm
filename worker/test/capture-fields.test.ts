// Capture fields on pursuits (migration 045): PSC, office, place and period of performance, ceiling, new work or recompete,
// RFI / draft RFP / final RFP / expected award dates and competitors. All data is fictional.
// Paths resolve from app/test and worker/test alike, so this file is shared as-is.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { ADMIN, login, setup } from "./helpers.js";
import { COLLECTIONS, cleanInput, pursuitRuleErrors } from "../../app/src/records.js";
import { TARGETS } from "../../app/src/importer.js";

const MIGRATIONS = new URL("../../app/migrations/", import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, new URL("../../app/", import.meta.url)), "utf8");
const CAPTURE = ["psc", "office", "placeOfPerformance", "popStart", "popEnd", "ceilingValue", "recompete", "incumbentContract", "rfiDate", "draftRfpDate", "rfpDate", "awardDate", "competitors"];

test("migration 045 adds the capture columns to a database that already has pursuits, and every earlier value is kept", () => {
  const files = fs.readdirSync(MIGRATIONS).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
  assert.ok(files.includes("045_capture_fields.sql"));
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const run = (f: string) => db.transaction(() => db.exec(fs.readFileSync(new URL(f, MIGRATIONS), "utf8")))();
  for (const f of files.filter(f => f < "045")) run(f);
  db.exec(`INSERT INTO users (id, email, name, role, password_hash) VALUES (1, 'admin@example.com', 'Admin', 'Admin', 'h');
    INSERT INTO pursuits (id, title, agency, stage, due, total_value, incumbent, notes, created_by) VALUES
      ('o1', 'Fictional One', 'Office of Demo Programs', 'Capture', '2027-03-01', '1200000', 'Sample Incumbent Inc.', 'Kept.', 1);`);
  const before = db.prepare("SELECT * FROM pursuits").get() as Record<string, unknown>;
  run("045_capture_fields.sql");
  const after = db.prepare("SELECT * FROM pursuits").get() as Record<string, unknown>;
  for (const [k, v] of Object.entries(before)) assert.deepEqual(after[k], v, `${k} kept`);
  for (const col of ["psc", "office", "place_of_performance", "pop_start", "pop_end", "ceiling_value", "recompete", "incumbent_contract", "rfi_date", "draft_rfp_date", "rfp_date", "award_date"]) {
    assert.equal(after[col], "", `${col} starts empty`);
  }
  assert.equal(after.competitors, "[]");
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});

test("capture fields are part of the pursuit collection with the right checks", () => {
  const keys = COLLECTIONS.pursuits.fields.map(f => f.key);
  for (const k of CAPTURE) assert.ok(keys.includes(k), k);
  const ok = cleanInput(COLLECTIONS.pursuits, {
    title: "Fictional capture", psc: " d302 ", office: "Office of Demo Programs", placeOfPerformance: "Example City, VA",
    popStart: "2027-01-01", popEnd: "2031-12-31", totalValue: "10,000,000", ceilingValue: "$12,500,000", recompete: "Recompete",
    incumbentContract: "SAMPLE-0001", rfiDate: "2026-09-01", draftRfpDate: "2026-10-01", rfpDate: "2026-11-15", awardDate: "2027-02-01",
    competitors: ["Sample Systems Group", " Demo Federal Solutions ", ""]
  });
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.values.psc, "D302", "PSC stored in capitals");
  assert.equal(ok.values.ceilingValue, "12500000");
  assert.deepEqual(ok.values.competitors, ["Sample Systems Group", "Demo Federal Solutions"]);

  const bad = cleanInput(COLLECTIONS.pursuits, {
    title: "Fictional bad", psc: "D30", popStart: "2027-01-01", popEnd: "2026-12-31", totalValue: "5000000", ceilingValue: "4000000",
    recompete: "Maybe", awardDate: "02/01/2027", rfpDate: "soon"
  });
  assert.match(bad.errors.psc, /four letters or digits/);
  assert.match(bad.errors.popEnd, /ends before it starts/);
  assert.match(bad.errors.ceilingValue, /ceiling is lower/);
  assert.match(bad.errors.recompete, /Must be one of: New work, Recompete/);
  assert.match(bad.errors.awardDate, /YYYY-MM-DD/);
  assert.match(bad.errors.rfpDate, /YYYY-MM-DD/);
  assert.equal(cleanInput(COLLECTIONS.pursuits, { title: "x", psc: "AB-1" }).errors.psc !== undefined, true);
  assert.deepEqual(cleanInput(COLLECTIONS.pursuits, { title: "Same day", popStart: "2027-01-01", popEnd: "2027-01-01", totalValue: "100", ceilingValue: "100" }).errors, {});
  // Edits check only the rules they touch, so an older record that breaks one can still get other edits.
  assert.deepEqual(pursuitRuleErrors({ popStart: "2027-01-02", popEnd: "2027-01-01" }, {}, { notes: "x" }), {});
  assert.ok(pursuitRuleErrors({ popStart: "2027-01-02", popEnd: "2027-01-01" }, {}, { popEnd: "2027-01-01" }).popEnd);
});

test("API: capture fields save, come back, show in history, and edits that break a rule against the saved record are refused", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/pursuits", {
    title: "Fictional Capture Pursuit", psc: "r408", office: "Example Acquisition Division", placeOfPerformance: "Arlington, VA",
    popStart: "2027-04-01", popEnd: "2032-03-31", totalValue: "9000000", ceilingValue: "11000000", recompete: "Recompete",
    incumbentContract: "SAMPLE-0002", rfiDate: "2026-12-01", draftRfpDate: "2027-01-05", rfpDate: "2027-02-01", awardDate: "2027-03-15",
    competitors: ["Illustrative Consulting LLC"]
  });
  assert.equal(res.statusCode, 201, res.body);
  const p = res.json();
  assert.equal(p.psc, "R408");
  assert.equal(p.awardDate, "2027-03-15");
  assert.deepEqual(p.competitors, ["Illustrative Consulting LLC"]);
  const got = (await a.get(`/api/pursuits/${p.id}`)).json();
  for (const k of CAPTURE) assert.deepEqual(got[k], p[k], k);

  const edit = await a.send("PUT", `/api/pursuits/${p.id}`, { awardDate: "2027-04-01", competitors: ["Illustrative Consulting LLC", "Sample Systems Group"] });
  assert.equal(edit.statusCode, 200);
  assert.match(edit.json().history[0].text, /awardDate/);
  assert.deepEqual(edit.json().competitors, ["Illustrative Consulting LLC", "Sample Systems Group"]);

  const early = await a.send("PUT", `/api/pursuits/${p.id}`, { popEnd: "2027-01-01" });
  assert.equal(early.statusCode, 400);
  assert.match(early.json().fields.popEnd, /ends before it starts/);
  const raise = await a.send("PUT", `/api/pursuits/${p.id}`, { totalValue: "12000000" });
  assert.equal(raise.statusCode, 400, "estimate above the saved ceiling");
  assert.match(raise.json().fields.ceilingValue, /ceiling is lower/);
  assert.equal((await a.send("PUT", `/api/pursuits/${p.id}`, { totalValue: "12000000", ceilingValue: "" })).statusCode, 200, "clearing the ceiling is fine");
});

test("CSV export carries the capture columns, and import maps award date, ceiling and the other capture headers", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const csv = (await a.get("/api/export/pursuits.csv")).body;
  const header = csv.split(/\r?\n/)[0].split(",");
  for (const k of CAPTURE) assert.ok(header.includes(k), `export has ${k}`);

  const t = (k: string) => TARGETS.pursuits.find(x => x.key === k)!;
  assert.ok(t("awardDate").synonyms.includes("expected award"), "award date headers now map to the expected award date");
  assert.ok(!t("due").synonyms.includes("award date"), "and no longer to the response due date");
  assert.ok(t("ceilingValue").synonyms.includes("ceiling") && !t("totalValue").synonyms.includes("ceiling"));

  const file = "Title,Agency,Response due,Expected award,Ceiling,TCV,PSC,Office,Place of performance,PoP start,PoP end,Recompete,Incumbent contract,Final RFP,Competitors\n" +
    "Fictional Import Capture,Office of Demo Programs,2027-01-10,03/15/2027,\"5,000,000\",4000000,d399,Demo Analytics Branch,Remote,2027-04-01,2029-03-31,Yes,SAMPLE-0003,2026-12-15,Sample Systems Group; Demo Federal Solutions\n";
  const pre = (await a.send("POST", "/api/import/preview", { kind: "pursuits", csv: file })).json();
  assert.equal(pre.counts.new, 1, JSON.stringify(pre.rows));
  const v = pre.rows[0].values;
  assert.equal(v.due, "2027-01-10");
  assert.equal(v.awardDate, "2027-03-15", "MM/DD/YYYY normalized");
  assert.equal(v.ceilingValue, "5000000");
  assert.equal(v.psc, "D399");
  assert.equal(v.recompete, "Recompete", "Yes reads as Recompete");
  assert.deepEqual(v.competitors, ["Sample Systems Group", "Demo Federal Solutions"]);
  assert.deepEqual([v.office, v.placeOfPerformance, v.popStart, v.popEnd, v.incumbentContract, v.rfpDate], ["Demo Analytics Branch", "Remote", "2027-04-01", "2029-03-31", "SAMPLE-0003", "2026-12-15"]);
});

test("demo data: several sample pursuits carry capture details that pass the same checks", async () => {
  const seed = JSON.parse(read("fixtures/seed.json"));
  const withCapture = seed.pursuits.filter((p: any) => p.awardDate && p.psc && p.office);
  assert.ok(withCapture.length >= 5, "at least five sample pursuits have capture details");
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const o1 = (await a.get("/api/pursuits/o1")).json();
  assert.match(o1.awardDate, /^\d{4}-\d{2}-\d{2}$/, "relative fixture dates resolve to real dates");
  assert.equal(o1.recompete, "Recompete");
  assert.ok(o1.competitors.length >= 1);
});

test("pursuit form and record page show the capture fields", () => {
  const client = read("public/client.js");
  for (const k of CAPTURE) assert.match(client, new RegExp(`name: "${k}"`), `form field ${k}`);
  assert.match(client, /\{ section: "Capture details", collapsible: true, collapsed: true, step: "more" \}/);
  assert.match(client, /recCard\("rec-capture", "Capture"/);
  for (const label of ["RFI or sources sought", "Draft RFP", "Final RFP", "Expected award"]) assert.ok(client.includes(`"${label}"`), label);
  assert.match(client, /x\.competitors = splitList\(x\.competitors\)/, "competitors sent as a list");
});
