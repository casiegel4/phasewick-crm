// Client-side pipeline Excel (.xlsx) and PDF writers. Store-only ZIP + CRC-32; no dependencies. Mirrored in app/public/export-writers.js.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = (s: string) => new TextEncoder().encode(s);
const u16 = (n: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const cat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** Store-only ZIP (method 0) with CRC-32. */
export function zipStore(files: Array<{ name: string; data: Uint8Array | string }>): Uint8Array {
  const entries = files.map(f => {
    const name = enc(f.name);
    const data = typeof f.data === "string" ? enc(f.data) : f.data;
    const crc = crc32(data);
    return { name, data, crc, size: data.length };
  });
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const local = cat([
      u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(e.crc), u32(e.size), u32(e.size), u16(e.name.length), u16(0),
      e.name, e.data
    ]);
    const central = cat([
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(e.crc), u32(e.size), u32(e.size), u16(e.name.length), u16(0), u16(0), u16(0), u16(0), u32(0),
      u32(offset), e.name
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralDir = cat(centrals);
  const end = cat([
    u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
    u32(centralDir.length), u32(offset), u16(0)
  ]);
  return cat([...locals, centralDir, end]);
}

/** Prefix formula-like cells so Excel does not treat them as formulas. */
export function safeCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return s;
}

const xmlEsc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function sheetXml(rows: string[][]): string {
  const body = rows.map((r, ri) => {
    const cells = r.map((v, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(safeCell(v))}</t></is></c>`;
    }).join("");
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

function colName(i: number): string {
  let n = i, s = "";
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}

export interface PipelineExportRow {
  title: string;
  agency: string;
  stage: string;
  role: string;
  due: string;
  value: number;
  placeholder?: boolean;
  targetPct?: string | number;
  targetDollars?: number;
  owner: string;
  client?: string;
}

export interface StageSummary { stage: string; count: number; value: number; targetDollars?: number }

export function summarizeByStage(rows: PipelineExportRow[], stageOrder: string[]): StageSummary[] {
  const map = new Map(stageOrder.map(s => [s, { stage: s, count: 0, value: 0, targetDollars: 0 }]));
  for (const r of rows) {
    const s = map.get(r.stage) || { stage: r.stage, count: 0, value: 0, targetDollars: 0 };
    s.count += 1;
    s.value += r.placeholder ? 0 : (Number(r.value) || 0);
    s.targetDollars += r.placeholder ? 0 : (Number(r.targetDollars) || 0);
    map.set(r.stage, s);
  }
  const ordered = stageOrder.map(s => map.get(s)!).filter(s => s.count);
  for (const [stage, s] of map) if (!stageOrder.includes(stage) && s.count) ordered.push(s);
  return ordered.map(s => ({ ...s, targetDollars: Math.round(s.targetDollars * 100) / 100 }));
}

/** Build a multi-sheet Office Open XML .xlsx (PK zip) from named 2D string tables. */
export function buildSheetsXlsx(sheets: Array<{ name: string; rows: string[][] }>): Uint8Array {
  const safeName = (s: string, idx: number) => {
    const cleaned = String(s || `Sheet${idx + 1}`).replace(/[:\\/?*[\]]/g, " ").trim().slice(0, 31);
    return cleaned || `Sheet${idx + 1}`;
  };
  const overrides = sheets.map((_, i) =>
    `  <Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  ).join("\n");
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${overrides}
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
  const sheetEntries = sheets.map((s, i) =>
    `    <sheet name="${xmlEsc(safeName(s.name, i))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
  ).join("\n");
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${sheetEntries}
  </sheets>
</workbook>`;
  const wbRelEntries = sheets.map((_, i) =>
    `  <Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
  ).join("\n");
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${wbRelEntries}
</Relationships>`;
  return zipStore([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rels },
    { name: "xl/workbook.xml", data: wb },
    { name: "xl/_rels/workbook.xml.rels", data: wbRels },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows) }))
  ]);
}

/** Real Office Open XML .xlsx (PK zip). */
export function buildPipelineXlsx(rows: PipelineExportRow[], stageOrder: string[], meta: { title?: string; date?: string; includeClient?: boolean } = {}): Uint8Array {
  const summary = summarizeByStage(rows, stageOrder);
  const sumRows = [["Stage", "Count", "Value ($)", "Target ($)"], ...summary.map(s => [s.stage, String(s.count), String(s.value), String(s.targetDollars || 0)])];
  const withClient = !!meta.includeClient;
  const dataRows = [
    ["Title", "Agency", "Stage", "Role", "Due", "Value ($)", "Target %", "Target ($)", "Owner", ...(withClient ? ["Client"] : [])],
    ...rows.map(r => [
      r.title, r.agency, r.stage, r.role, r.due,
      r.placeholder ? "1 (placeholder)" : String(r.value || 0),
      r.targetPct != null && r.targetPct !== "" ? String(r.targetPct) : "10",
      r.placeholder ? "0" : String(r.targetDollars || 0),
      r.owner,
      ...(withClient ? [r.client || ""] : [])
    ])
  ];
  return buildSheetsXlsx([
    { name: "Summary by stage", rows: sumRows },
    { name: "Pursuits", rows: dataRows }
  ]);
}

// ---------- minimal PDF ----------
function pdfEsc(s: string): string {
  return String(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function money(n: number): string {
  return "$" + Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
}

/** Minimal PDF 1.4 report with indigo brand color. */
export function buildPipelinePdf(rows: PipelineExportRow[], stageOrder: string[], meta: { title?: string; date?: string } = {}): Uint8Array {
  const summary = summarizeByStage(rows, stageOrder);
  const title = meta.title || "Phasewick pipeline report";
  const date = meta.date || new Date().toISOString().slice(0, 10);
  const lines: string[] = [];
  lines.push(title);
  lines.push(`Generated ${date}  ·  ${rows.length} pursuit${rows.length === 1 ? "" : "s"}`);
  lines.push("");
  lines.push("Summary by stage");
  for (const s of summary) lines.push(`  ${s.stage}: ${s.count}  ·  ${money(s.value)}`);
  lines.push("");
  lines.push("Pursuits");
  for (const r of rows) {
    const val = r.placeholder ? "$1 placeholder" : money(r.value);
    lines.push(`  ${r.title} | ${r.agency} | ${r.stage} | ${r.role} | ${r.due || "—"} | ${val} | ${r.owner}`);
  }
  // Brand indigo #1b1443 → 0.106 0.078 0.263
  const brand = "0.106 0.078 0.263 rg";
  const accent = "0.64 0.23 0.02 rg"; // the dark orange used for text, #a33a04
  const content: string[] = ["BT", "/F1 16 Tf", brand, "50 760 Td", `(${pdfEsc(title)}) Tj`, "0 -18 Td", "/F1 10 Tf", "0 0 0 rg"];
  let yBudget = 720;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === "Summary by stage" || line === "Pursuits") {
      content.push(`0 -16 Td`, "/F1 12 Tf", accent, `(${pdfEsc(line)}) Tj`, "0 0 0 rg", "/F1 9 Tf");
      yBudget -= 16;
    } else {
      content.push(`0 -12 Td`, `(${pdfEsc(line.slice(0, 110))}) Tj`);
      yBudget -= 12;
    }
    if (yBudget < 60) break;
  }
  content.push("ET");
  const stream = content.join("\n");
  const objs: string[] = [];
  objs.push("1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n");
  objs.push("2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n");
  objs.push("3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n");
  objs.push(`4 0 obj<< /Length ${stream.length} >>stream\n${stream}\nendstream\nendobj\n`);
  objs.push("5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n");
  const parts: string[] = ["%PDF-1.4\n"];
  const offsets = [0];
  let pos = parts[0].length;
  for (const o of objs) {
    offsets.push(pos);
    parts.push(o);
    pos += o.length;
  }
  const xref = pos;
  let xrefBlock = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) xrefBlock += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xrefBlock += `trailer<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  parts.push(xrefBlock);
  return enc(parts.join(""));
}
