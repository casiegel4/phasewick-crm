// Opportunity (pursuit) CSV and .xlsx import: Admin-only by default (importPursuits capability),
// column mapping synonyms, custom fields, normalized title+agency deduplication, deflated sharedStrings .xlsx,
// activity log, and undo.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { crc32 } from "../src/export-writers.js";
import { parseXlsx } from "../src/xlsx.js";
import { APP_ROOT } from "../src/config.js";

/** Builds a real deflated (method 8) .xlsx buffer with sharedStrings.xml and styles.xml (date cell). */
function buildDeflatedXlsx(): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const u16 = (n: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
  const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const cat = (parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const strings = ["Opportunity Title", "Customer", "Stage", "Award Date", "TCV", "Target %", "Contract Type", "Notes", "XLSX Radar Upgrade", "US Navy", "Capture", "Standard", "Imported via xlsx"];
  const ssXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map(s => `<si><t>${s}</t></si>`).join("")}</sst>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
  // Excel serial 46388 = 2027-01-01
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c><c r="G1" t="s"><v>6</v></c><c r="H1" t="s"><v>7</v></c></row>
    <row r="2"><c r="A2" t="s"><v>8</v></c><c r="B2" t="s"><v>9</v></c><c r="C2" t="s"><v>10</v></c><c r="D2" s="1"><v>46388</v></c><c r="E2"><v>2500000</v></c><c r="F2"><v>25</v></c><c r="G2" t="s"><v>11</v></c><c r="H2" t="s"><v>12</v></c></row>
  </sheetData></worksheet>`;
  const wbXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Opps" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const files = [
    { name: "xl/workbook.xml", data: enc(wbXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc(wbRels) },
    { name: "xl/sharedStrings.xml", data: enc(ssXml) },
    { name: "xl/styles.xml", data: enc(stylesXml) },
    { name: "xl/worksheets/sheet1.xml", data: enc(sheetXml) }
  ];
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc(f.name);
    const comp = new Uint8Array(deflateRawSync(f.data));
    const crc = crc32(f.data);
    const local = cat([u32(0x04034b50), u16(20), u16(0), u16(8), u16(0), u16(0), u32(crc), u32(comp.length), u32(f.data.length), u16(name.length), u16(0), name, comp]);
    const central = cat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(8), u16(0), u16(0), u32(crc), u32(comp.length), u32(f.data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]);
    locals.push(local); centrals.push(central); offset += local.length;
  }
  const cd = cat(centrals);
  const eocd = cat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(offset), u16(0)]);
  return cat([...locals, cd, eocd]);
}

test("pursuit import is Admin-only by default (importPursuits) and editable in Role permissions", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "editor-imp@example.com", "Editor");
  await addUser(db, "member-imp@example.com", "Member");
  await addUser(db, "viewer-imp@example.com", "Viewer");
  const e = await login(app, "editor-imp@example.com");
  const m = await login(app, "member-imp@example.com");
  const v = await login(app, "viewer-imp@example.com");

  const csv = "Title,Agency\nFictional Cyber Opp,USAF\n";
  for (const c of [e, m, v]) {
    assert.equal((await c.send("POST", "/api/import/preview", { kind: "pursuits", csv })).statusCode, 403);
    assert.equal((await c.send("POST", "/api/import/commit", { kind: "pursuits", csv })).statusCode, 403);
  }
  assert.equal((await a.send("POST", "/api/import/preview", { kind: "pursuits", csv })).statusCode, 200);

  // Role permissions matrix includes importPursuits with label 'Import opportunities'
  const matrix = (await a.get("/api/permissions")).json();
  const row = matrix.rows.find((r: any) => r.key === "importPursuits");
  assert.ok(row);
  assert.equal(row.label, "Import opportunities");
  assert.equal(row.allowed.Admin, true);
  assert.equal(row.allowed.Editor, false);

  // Admin grants importPursuits to Editor -> Editor can now preview pursuits
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Editor: { importPursuits: true } } })).statusCode, 200);
  assert.equal((await e.send("POST", "/api/import/preview", { kind: "pursuits", csv })).statusCode, 200);
});

test("pursuit CSV import: synonyms, custom fields, dedupe by normalized title+agency, commit, activity log, undo", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);

  // Add a custom field on pursuits to verify custom field import support
  const cf = await a.send("POST", "/api/custom-fields", { entity: "pursuits", type: "text", label: "Program Office" });
  assert.equal(cf.statusCode, 201, cf.body);

  const csv = [
    "Opportunity Title,Customer,Stage,Award Date,TCV,Target %,Contract Type,Notes,Program Office",
    "Fictional NextGen Mesh,US Army,capture,06/15/2027,\"$4,500,000\",30%,Standard,Key capture,PEO C3T",
    "  fictional nextgen mesh!! ,US Army,Capture,2027-06-15,4500000,30,Standard,Duplicate in file,PEO C3T",
    ",US Navy,Identified,2027-08-01,1000000,10,IDIQ,Missing title,NAVWAR"
  ].join("\n");

  const prev = await a.send("POST", "/api/import/preview", { kind: "pursuits", csv });
  assert.equal(prev.statusCode, 200, prev.body);
  const p = prev.json();
  assert.deepEqual(p.counts, { new: 1, duplicate: 1, problem: 1 });
  assert.match(p.rows[1].reason, /title and agency/i);
  assert.match(p.rows[2].reason, /Title: Required/i);

  const commit = await a.send("POST", "/api/import/commit", { kind: "pursuits", csv, filename: "opps.csv" });
  assert.equal(commit.statusCode, 201, commit.body);
  const res = commit.json();
  assert.equal(res.added, 1);
  assert.equal(res.skipped, 1);
  assert.equal(res.problems, 1);

  const pursuits = (await a.get("/api/pursuits")).json();
  const added = pursuits.find((x: any) => x.title === "Fictional NextGen Mesh");
  assert.ok(added);
  assert.equal(added.agency, "US Army");
  assert.equal(added.stage, "Capture");
  assert.equal(added.awardDate, "2027-06-15", "an Award Date column now fills the expected award date");
  assert.equal(added.due, "");
  assert.equal(added.totalValue, "4500000");
  assert.equal(added.targetPct, "30");
  assert.equal(added.targetDollars, 1350000);
  assert.equal(added.custom.program_office, "PEO C3T");

  // Re-importing the same CSV flags the row as duplicate against CRM
  const prev2 = (await a.send("POST", "/api/import/preview", { kind: "pursuits", csv })).json();
  assert.equal(prev2.counts.new, 0);
  assert.equal(prev2.counts.duplicate, 2);

  // Activity log recorded the confirmed import
  assert.ok(activity(db).some(r => r.action === "import" && r.entity === "pursuits" && r.entity_id === res.batchId));

  // Pursuit batch is stored in pursuit_import_batches (import_batches untouched) and merged into GET /api/import/batches
  assert.equal((db.prepare("SELECT COUNT(*) n FROM pursuit_import_batches WHERE id = ?").get(res.batchId) as any).n, 1);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM import_batches WHERE id = ?").get(res.batchId) as any).n, 0);
  const partnerImp = await a.send("POST", "/api/import/commit", { kind: "partners", csv: "name\nFictional Batch Partner\n", filename: "p.csv" });
  assert.equal(partnerImp.statusCode, 201);
  const batches = (await a.get("/api/import/batches")).json();
  assert.ok(batches.some((b: any) => b.id === res.batchId && b.kind === "pursuits"));
  assert.ok(batches.some((b: any) => b.id === partnerImp.json().batchId && b.kind === "partners"));

  // Undo removes the imported pursuit and marks pursuit_import_batches undone
  const undo = await a.send("POST", `/api/import/batches/${res.batchId}/undo`);
  assert.equal(undo.statusCode, 200, undo.body);
  assert.equal(undo.json().removed, 1);
  assert.equal((await a.get("/api/pursuits")).json().some((x: any) => x.id === added.id), false);
  assert.ok((db.prepare("SELECT undone_at FROM pursuit_import_batches WHERE id = ?").get(res.batchId) as any).undone_at);
});

test("pursuit .xlsx import: deflated sharedStrings + Excel serial date parsed and committed", async () => {
  const bytes = buildDeflatedXlsx();
  const table = parseXlsx(bytes);
  assert.equal(table.length, 2);
  assert.equal(table[1][0], "XLSX Radar Upgrade");
  assert.equal(table[1][3], "2027-01-01");

  const { app } = await setup();
  const a = await login(app, ADMIN);
  const xlsxBase64 = Buffer.from(bytes).toString("base64");

  const prev = await a.send("POST", "/api/import/preview", { kind: "pursuits", xlsxBase64 });
  assert.equal(prev.statusCode, 200, prev.body);
  assert.deepEqual(prev.json().counts, { new: 1, duplicate: 0, problem: 0 });

  const commit = await a.send("POST", "/api/import/commit", { kind: "pursuits", xlsxBase64, filename: "pipeline.xlsx" });
  assert.equal(commit.statusCode, 201, commit.body);
  assert.equal(commit.json().added, 1);

  const added = (await a.get("/api/pursuits")).json().find((x: any) => x.title === "XLSX Radar Upgrade");
  assert.ok(added);
  assert.equal(added.agency, "US Navy");
  assert.equal(added.awardDate, "2027-01-01", "an Award Date column now fills the expected award date");
  assert.equal(added.due, "");
  assert.equal(added.totalValue, "2500000");
  assert.equal(added.targetPct, "25");
  assert.equal(added.targetDollars, 625000);
});

test("GET /api/import/batches hides Admin pursuit_import_batches from Members", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "member-batch@example.com", "Member");
  const m = await login(app, "member-batch@example.com");

  const adminImp = await a.send("POST", "/api/import/commit", {
    kind: "pursuits", csv: "Title,Agency\nSecret Admin Import Opp,DoD\n", filename: "secret-admin.csv"
  });
  assert.equal(adminImp.statusCode, 201, adminImp.body);
  const memImp = await m.send("POST", "/api/import/commit", {
    kind: "partners", csv: "name\nMember Own Partner\n", filename: "member-partners.csv"
  });
  assert.equal(memImp.statusCode, 201, memImp.body);

  const mBatchesRes = await m.get("/api/import/batches");
  assert.equal(mBatchesRes.statusCode, 200);
  const mBatches = mBatchesRes.json();
  assert.equal(mBatches.length, 1);
  assert.equal(mBatches[0].id, memImp.json().batchId);
  assert.equal(mBatchesRes.body.includes("secret-admin.csv"), false);
});

/** Minimal ZIP builders for .xlsx import error-message regressions (exact main wording). */
function zipParts() {
  const enc = (s: string) => new TextEncoder().encode(s);
  const u16 = (n: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
  const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const cat = (parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  return { enc, u16, u32, cat };
}

function zipWithEntry(opts: { method?: number; uncompSize?: number; name?: string; data?: Uint8Array }): Uint8Array {
  const { enc, u16, u32, cat } = zipParts();
  const name = enc(opts.name || "xl/workbook.xml");
  const data = opts.data || enc("<workbook/>");
  const method = opts.method ?? 0;
  const uncomp = opts.uncompSize ?? data.length;
  const local = cat([u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(data.length), u32(uncomp), u16(name.length), u16(0), name, data]);
  const central = cat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(data.length), u32(uncomp), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), name]);
  const eocd = cat([u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(central.length), u32(local.length), u16(0)]);
  return cat([local, central, eocd]);
}

function zipTooManyEntries(count: number): Uint8Array {
  const { u16, u32, cat } = zipParts();
  return cat([u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), u32(0), u32(0), u16(0)]);
}

test("xlsx import preview keeps historical error messages for bomb/corrupt inputs", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const preview = async (bytes: Uint8Array) =>
    a.send("POST", "/api/import/preview", { kind: "pursuits", xlsxBase64: Buffer.from(bytes).toString("base64") });

  const nonZip = await preview(new TextEncoder().encode("not-a-zip-file!!!!!!!!!!!!"));
  assert.equal(nonZip.statusCode, 400);
  assert.equal(nonZip.json().error, "Not a valid .xlsx (ZIP) file.");

  const tooMany = await preview(zipTooManyEntries(201));
  assert.equal(tooMany.statusCode, 400);
  assert.equal(tooMany.json().error, "Spreadsheet archive has too many entries.");

  const huge = await preview(zipWithEntry({ uncompSize: 16 * 1024 * 1024 + 1 }));
  assert.equal(huge.statusCode, 400);
  assert.equal(huge.json().error, "Spreadsheet is too large to import.");

  const badMethod = await preview(zipWithEntry({ method: 99 }));
  assert.equal(badMethod.statusCode, 400);
  assert.equal(badMethod.json().error, "Unsupported .xlsx compression method (99).");
});

test("the browser knows every permission the server sends, so none is hidden from someone who has it", () => {
  const keys = (file: string, re: RegExp) => JSON.parse(`[${re.exec(fs.readFileSync(path.join(APP_ROOT, file), "utf8"))![1]}]`);
  assert.deepEqual(keys("public/core.js", /const CAP_KEYS = \[(.*?)\];/), keys("src/permissions.ts", /const CAPABILITIES = \[(.*?)\] as const/));
});
