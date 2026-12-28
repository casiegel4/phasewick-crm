import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { buildPipelinePdf, buildPipelineXlsx, safeCell } from "../../app/src/export-writers.js";

const rows = [
  { title: "Alpha", agency: "Agency A", stage: "Proposal", role: "Prime", due: "2026-12-01", value: 100000, owner: "Dana" },
  { title: "=CMD", agency: "Agency B", stage: "Capture", role: "Sub", due: "2026-11-20", value: 1, placeholder: true, owner: "Sam" },
  { title: "Closed", agency: "Agency C", stage: "Won", role: "Prime", due: "2026-01-01", value: 50000, owner: "Dana" }
];
const stages = ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Pending Award", "Won", "Lost", "No-bid"];

test("XLSX: valid zip with Content_Types and worksheets, summary + filtered rows, formula-safe", () => {
  const filtered = rows.filter(r => r.stage !== "Won");
  const buf = buildPipelineXlsx(filtered, stages);
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  const text = Buffer.from(buf).toString("latin1");
  assert.ok(text.includes("[Content_Types].xml"));
  assert.ok(text.includes("xl/worksheets/sheet1.xml"));
  assert.ok(text.includes("xl/worksheets/sheet2.xml"));
  assert.ok(text.includes("Summary by stage") || text.includes("Stage"));
  assert.ok(text.includes("Alpha") && text.includes("Agency A") && text.includes("Proposal"));
  assert.ok(text.includes("Capture"));
  assert.ok(!text.includes(">Closed<") && !text.includes("Agency C"), "filtered-out Won row absent");
  assert.ok(text.includes("'=CMD") || text.includes("&apos;=CMD") || text.includes("&#39;=CMD") || /'=CMD/.test(text), "formula guard");
  assert.equal(safeCell("=1+1"), "'=1+1");
  assert.equal(safeCell("+cmd"), "'+cmd");
});

test("PDF: starts with %PDF, includes summary, table data and brand color", () => {
  const buf = buildPipelinePdf(rows.filter(r => r.stage === "Proposal" || r.stage === "Capture"), stages, { title: "Phasewick pipeline report", date: "2026-11-19" });
  const text = Buffer.from(buf).toString("latin1");
  assert.ok(text.startsWith("%PDF"));
  assert.ok(text.includes("Summary by stage"));
  assert.ok(text.includes("Proposal") && text.includes("Capture"));
  assert.ok(text.includes("Alpha") && text.includes("Agency A"));
  assert.ok(text.includes("0.106 0.078 0.263"), "indigo brand fill");
  assert.ok(text.includes("Phasewick pipeline report"));
});

test("Export Excel/PDF buttons: visible with export, hidden for Viewer; CSV still works", async () => {
  const client = fs.readFileSync(new URL("../../app/public/client.js", import.meta.url), "utf8");
  // FOR-28 P3: one Export menu still reaches CSV, Excel and PDF (and archived CSV when present).
  assert.match(client, /data-action="pipe-export-menu"/);
  assert.match(client, /actions\["export-pipe-xlsx"\]/);
  assert.match(client, /actions\["export-pipe-pdf"\]/);
  assert.match(client, /actions\["pipe-export-menu"\]/);
  assert.match(client, /Export CSV/);
  assert.match(client, /Export Excel/);
  assert.match(client, /Export PDF/);

  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  await addUser(db, "view@example.com", "Viewer");
  const e = await login(app, "ed@example.com");
  assert.equal((await e.get("/api/export/pursuits.csv")).statusCode, 200);
  const v = await login(app, "view@example.com");
  assert.equal((await v.get("/api/export/pursuits.csv")).statusCode, 403);

  assert.match(client, /\$\{A\.can\("export"\) \? `<button type="button" class="btn ghost" data-action="pipe-export-menu"/);
});
