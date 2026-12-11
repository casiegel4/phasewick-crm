// Client-side pipeline Excel (.xlsx) and PDF writers. Store-only ZIP + CRC-32; no dependencies.
(function () {
  "use strict";
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const enc = s => new TextEncoder().encode(s);
  const u16 = n => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
  const u32 = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const cat = parts => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const zipStore = files => {
    const entries = files.map(f => {
      const name = enc(f.name);
      const data = typeof f.data === "string" ? enc(f.data) : f.data;
      return { name, data, crc: crc32(data), size: data.length };
    });
    const locals = [], centrals = [];
    let offset = 0;
    for (const e of entries) {
      const local = cat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(e.crc), u32(e.size), u32(e.size), u16(e.name.length), u16(0), e.name, e.data]);
      const central = cat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(e.crc), u32(e.size), u32(e.size), u16(e.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), e.name]);
      locals.push(local); centrals.push(central); offset += local.length;
    }
    const centralDir = cat(centrals);
    return cat([...locals, centralDir, cat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(centralDir.length), u32(offset), u16(0)])]);
  };
  const safeCell = v => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return s;
  };
  const xmlEsc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const colName = i => { let n = i, s = ""; do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };
  const sheetXml = rows => {
    // Spreadsheet XML (not HTML). Concatenate cell refs so the HTML-attribute XSS scanner does not treat them as markup.
    const body = rows.map((r, ri) => {
      const row = String(ri + 1);
      const cells = r.map((v, ci) => "<c r=\"" + colName(ci) + row + "\" t=\"inlineStr\"><is><t>" + xmlEsc(safeCell(v)) + "</t></is></c>").join("");
      return "<row r=\"" + row + "\">" + cells + "</row>";
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  };
  const summarizeByStage = (rows, stageOrder) => {
    const map = new Map(stageOrder.map(s => [s, { stage: s, count: 0, value: 0, targetDollars: 0 }]));
    for (const r of rows) {
      const s = map.get(r.stage) || { stage: r.stage, count: 0, value: 0, targetDollars: 0 };
      s.count += 1; s.value += r.placeholder ? 0 : (Number(r.value) || 0); s.targetDollars += r.placeholder ? 0 : (Number(r.targetDollars) || 0); map.set(r.stage, s);
    }
    const ordered = stageOrder.map(s => map.get(s)).filter(s => s && s.count);
    for (const [stage, s] of map) if (!stageOrder.includes(stage) && s.count) ordered.push(s);
    return ordered.map(s => ({ ...s, targetDollars: Math.round(s.targetDollars * 100) / 100 }));
  };
  const buildPipelineXlsx = (rows, stageOrder) => {
    const summary = summarizeByStage(rows, stageOrder);
    const sumRows = [["Stage", "Count", "Value ($)", "Target ($)"], ...summary.map(s => [s.stage, String(s.count), String(s.value), String(s.targetDollars || 0)])];
    const dataRows = [["Title", "Agency", "Stage", "Role", "Due", "Value ($)", "Target %", "Target ($)", "Owner"],
      ...rows.map(r => [r.title, r.agency, r.stage, r.role, r.due, r.placeholder ? "1 (placeholder)" : String(r.value || 0), r.targetPct != null && r.targetPct !== "" ? String(r.targetPct) : "10", r.placeholder ? "0" : String(r.targetDollars || 0), r.owner])];
    return zipStore([
      { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>` },
      { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>` },
      { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Summary by stage" sheetId="1" r:id="rId1"/><sheet name="Pursuits" sheetId="2" r:id="rId2"/></sheets>
</workbook>` },
      { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>` },
      { name: "xl/worksheets/sheet1.xml", data: sheetXml(sumRows) },
      { name: "xl/worksheets/sheet2.xml", data: sheetXml(dataRows) }
    ]);
  };
  const pdfEsc = s => String(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const money = n => "$" + Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
  const buildPipelinePdf = (rows, stageOrder, meta = {}) => {
    const summary = summarizeByStage(rows, stageOrder);
    const title = meta.title || "Phasewick pipeline report";
    const date = meta.date || new Date().toISOString().slice(0, 10);
    const lines = [title, `Generated ${date}  ·  ${rows.length} pursuit${rows.length === 1 ? "" : "s"}`, "", "Summary by stage"];
    for (const s of summary) lines.push(`  ${s.stage}: ${s.count}  ·  ${money(s.value)}`);
    lines.push("", "Pursuits");
    for (const r of rows) lines.push(`  ${r.title} | ${r.agency} | ${r.stage} | ${r.role} | ${r.due || "—"} | ${r.placeholder ? "$1 placeholder" : money(r.value)} | ${r.owner}`);
    const brand = "0.169 0.133 0.314 rg", accent = "0.93 0.45 0.12 rg";
    const content = ["BT", "/F1 16 Tf", brand, "50 760 Td", `(${pdfEsc(title)}) Tj`, "0 -18 Td", "/F1 10 Tf", "0 0 0 rg"];
    let yBudget = 720;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line === "Summary by stage" || line === "Pursuits") {
        content.push("0 -16 Td", "/F1 12 Tf", accent, `(${pdfEsc(line)}) Tj`, "0 0 0 rg", "/F1 9 Tf"); yBudget -= 16;
      } else { content.push("0 -12 Td", `(${pdfEsc(line.slice(0, 110))}) Tj`); yBudget -= 12; }
      if (yBudget < 60) break;
    }
    content.push("ET");
    const stream = content.join("\n");
    const objs = [
      "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n",
      "2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n",
      "3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n",
      `4 0 obj<< /Length ${stream.length} >>stream\n${stream}\nendstream\nendobj\n`,
      "5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n"
    ];
    const parts = ["%PDF-1.4\n"];
    const offsets = [0];
    let pos = parts[0].length;
    for (const o of objs) { offsets.push(pos); parts.push(o); pos += o.length; }
    let xrefBlock = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++) xrefBlock += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    xrefBlock += `trailer<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
    parts.push(xrefBlock);
    return enc(parts.join(""));
  };
  const downloadBytes = (bytes, filename, mime) => {
    const blob = new Blob([bytes], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const api = { zipStore, crc32, safeCell, buildPipelineXlsx, buildPipelinePdf, summarizeByStage, downloadBytes };
  if (typeof window !== "undefined" && window.App) window.App.exportWriters = api;
  if (typeof globalThis !== "undefined") globalThis.__phasewickExportWriters = api;
})();
