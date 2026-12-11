// Minimal zero-dependency .xlsx (Office Open XML) reader using node:zlib (available in Node and Cloudflare Workers via nodejs_compat).
// Reads the first worksheet, supporting stored (method 0) and deflated (method 8) ZIP entries, sharedStrings.xml,
// inlineStr cells, string/boolean/number cells, and Excel serial dates (via styles.xml numFmtId).
import { inflateRawSync } from "node:zlib";

const MAX_ENTRIES = 200;
const MAX_ENTRY_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

interface ZipEntry { name: string; method: number; compSize: number; uncompSize: number; localOffset: number }

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const dec = new TextDecoder("utf-8");

/** Store-only and deflated ZIP reader with zip-bomb guards. Shared by the .xlsx importer and .docx preview.
 * Default label "xlsx" keeps the historical import error wording byte-identical to main; other labels (e.g. "docx") get archive-generic messages. */
export function readZip(buf: Uint8Array, label = "xlsx"): Map<string, Uint8Array> {
  const xlsx = label === "xlsx";
  if (buf.length < 22) throw new Error(xlsx ? "Not a valid .xlsx file." : `Not a valid .${label} file.`);
  // Locate End of Central Directory (0x06054b50) scanning backwards.
  const minPos = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(xlsx ? "Not a valid .xlsx (ZIP) file." : `Not a valid .${label} (ZIP) file.`);

  const entryCount = u16(buf, eocd + 10);
  const cdOffset = u32(buf, eocd + 16);
  if (entryCount > MAX_ENTRIES) throw new Error(xlsx ? "Spreadsheet archive has too many entries." : "Archive has too many entries.");

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > buf.length || u32(buf, pos) !== 0x02014b50) throw new Error(xlsx ? "Corrupt .xlsx archive." : `Corrupt .${label} archive.`);
    const method = u16(buf, pos + 10);
    const compSize = u32(buf, pos + 20);
    const uncompSize = u32(buf, pos + 24);
    const nameLen = u16(buf, pos + 28);
    const extraLen = u16(buf, pos + 30);
    const commentLen = u16(buf, pos + 32);
    const localOffset = u32(buf, pos + 42);
    const name = dec.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    entries.push({ name, method, compSize, uncompSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  const out = new Map<string, Uint8Array>();
  let totalBytes = 0;
  for (const e of entries) {
    if (e.name.endsWith("/")) continue;
    if (e.uncompSize > MAX_ENTRY_BYTES) throw new Error(xlsx ? "Spreadsheet is too large to import." : "Archive entry is too large.");
    const lo = e.localOffset;
    if (lo + 30 > buf.length || u32(buf, lo) !== 0x04034b50) throw new Error(xlsx ? "Corrupt .xlsx entry." : `Corrupt .${label} entry.`);
    const nameLen = u16(buf, lo + 26);
    const extraLen = u16(buf, lo + 28);
    const dataStart = lo + 30 + nameLen + extraLen;
    const dataEnd = dataStart + e.compSize;
    if (dataEnd > buf.length) throw new Error(xlsx ? "Corrupt .xlsx entry size." : `Corrupt .${label} entry size.`);
    const slice = buf.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (e.method === 0) {
      data = slice;
    } else if (e.method === 8) {
      const inflated = inflateRawSync(slice, { maxOutputLength: MAX_ENTRY_BYTES });
      data = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } else {
      throw new Error(xlsx ? `Unsupported .xlsx compression method (${e.method}).` : `Unsupported compression method (${e.method}).`);
    }
    totalBytes += data.length;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error(xlsx ? "Spreadsheet is too large to import." : "Archive is too large.");
    out.set(e.name.replace(/^\/+/, ""), data);
  }
  return out;
}

const xmlDecode = (s: string) => s
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&amp;/g, "&");

function attr(tag: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  return m ? xmlDecode(m[1] ?? m[2] ?? "") : "";
}

function colIndex(ref: string): number {
  const m = /^([A-Za-z]+)/.exec(ref);
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml))) {
    const inner = m[1];
    let text = "";
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(inner))) text += xmlDecode(tm[1]);
    out.push(text);
  }
  return out;
}

const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
function parseDateStyleIndexes(xml: string): Set<number> {
  const customDates = new Set<number>();
  const nfRe = /<numFmt\b([^>]*)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = nfRe.exec(xml))) {
    const id = Number(attr(m[1], "numFmtId"));
    const code = attr(m[1], "formatCode").replace(/"[^"]*"/g, "").toLowerCase();
    if (Number.isFinite(id) && /[ymd]/.test(code) && !/[#0]/.test(code)) customDates.add(id);
  }
  const dateStyles = new Set<number>();
  const xfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!xfsMatch) return dateStyles;
  const xfRe = /<xf\b([^>]*)(?:\/>|>[\s\S]*?<\/xf>)/g;
  let idx = 0;
  while ((m = xfRe.exec(xfsMatch[1]))) {
    const nfId = Number(attr(m[1], "numFmtId"));
    if (BUILTIN_DATE_FMTS.has(nfId) || customDates.has(nfId)) dateStyles.add(idx);
    idx++;
  }
  return dateStyles;
}

function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 100000) return null;
  // Excel epoch: 1899-12-30 (accounts for Excel's 1900 leap-year bug).
  const ms = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function findFirstSheetPath(files: Map<string, Uint8Array>): string {
  const wbBytes = files.get("xl/workbook.xml");
  const relsBytes = files.get("xl/_rels/workbook.xml.rels");
  if (wbBytes && relsBytes) {
    const wbXml = dec.decode(wbBytes);
    const relsXml = dec.decode(relsBytes);
    const sheetMatch = /<sheet\b([^>]*)\/?>/.exec(wbXml);
    if (sheetMatch) {
      const rid = attr(sheetMatch[1], "r:id") || attr(sheetMatch[1], "id");
      if (rid) {
        const relRe = /<Relationship\b([^>]*)\/?>/g;
        let rm: RegExpExecArray | null;
        while ((rm = relRe.exec(relsXml))) {
          if (attr(rm[1], "Id") === rid) {
            const target = attr(rm[1], "Target").replace(/^\/+/, "");
            const full = target.startsWith("xl/") ? target : `xl/${target}`;
            if (files.has(full)) return full;
          }
        }
      }
    }
  }
  if (files.has("xl/worksheets/sheet1.xml")) return "xl/worksheets/sheet1.xml";
  for (const k of files.keys()) if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) return k;
  throw new Error("No worksheet found in .xlsx file.");
}

function parseSheetXml(sheetXml: string, shared: string[], dateStyles: Set<number>, maxRows = Infinity, maxCols = Infinity): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(sheetXml))) {
    if (rows.length >= maxRows) break;
    const rowCells: string[] = [];
    let autoCol = 0;
    const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1];
      const inner = cm[2] || "";
      const ref = attr(attrs, "r");
      const ci = ref ? colIndex(ref) : autoCol;
      const col = ci >= 0 ? ci : autoCol;
      autoCol = col + 1;
      if (col >= maxCols) continue;
      const t = attr(attrs, "t");
      const s = attr(attrs, "s");
      let val = "";
      if (t === "inlineStr") {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(inner))) val += xmlDecode(tm[1]);
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vMatch ? xmlDecode(vMatch[1]) : "";
        if (t === "s") {
          const idx = Number(raw);
          val = Number.isInteger(idx) && idx >= 0 && idx < shared.length ? shared[idx] : "";
        } else if (t === "b") {
          val = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
        } else if (t === "str" || t === "e") {
          val = raw;
        } else if (raw && s && dateStyles.has(Number(s))) {
          val = excelSerialToIso(Number(raw)) ?? raw;
        } else {
          val = raw;
        }
      }
      while (rowCells.length <= col) rowCells.push("");
      rowCells[col] = val;
    }
    if (rowCells.some(v => v.trim() !== "")) {
      if (rowCells.length > maxCols) rowCells.length = maxCols;
      rows.push(rowCells);
    }
  }
  return rows;
}

/** Parses the first worksheet of an .xlsx buffer into a 2D array of cell strings (empty rows omitted). */
export function parseXlsx(bytes: Uint8Array): string[][] {
  const files = readZip(bytes);
  const sheetPath = findFirstSheetPath(files);
  const sheetXml = dec.decode(files.get(sheetPath)!);
  const ssBytes = files.get("xl/sharedStrings.xml");
  const shared = ssBytes ? parseSharedStrings(dec.decode(ssBytes)) : [];
  const stylesBytes = files.get("xl/styles.xml");
  const dateStyles = stylesBytes ? parseDateStyleIndexes(dec.decode(stylesBytes)) : new Set<number>();
  return parseSheetXml(sheetXml, shared, dateStyles);
}

export interface XlsxSheetPreview { name: string; rows: string[][] }

/** Preview helper: every worksheet, capped rows/cols. Returns [] on parse failure. */
export function previewXlsxSheets(bytes: Uint8Array, maxRows = 200, maxCols = 30): XlsxSheetPreview[] {
  try {
    const files = readZip(bytes);
    const ssBytes = files.get("xl/sharedStrings.xml");
    const shared = ssBytes ? parseSharedStrings(dec.decode(ssBytes)) : [];
    const stylesBytes = files.get("xl/styles.xml");
    const dateStyles = stylesBytes ? parseDateStyleIndexes(dec.decode(stylesBytes)) : new Set<number>();

    const sheets: XlsxSheetPreview[] = [];
    const wbBytes = files.get("xl/workbook.xml");
    const relsBytes = files.get("xl/_rels/workbook.xml.rels");
    if (wbBytes && relsBytes) {
      const wbXml = dec.decode(wbBytes);
      const relsXml = dec.decode(relsBytes);
      const sheetRe = /<sheet\b([^>]*)\/?>/g;
      let sm: RegExpExecArray | null;
      while ((sm = sheetRe.exec(wbXml))) {
        const name = attr(sm[1], "name") || `Sheet${sheets.length + 1}`;
        const rid = attr(sm[1], "r:id") || attr(sm[1], "id");
        let path = "";
        if (rid) {
          const relRe = /<Relationship\b([^>]*)\/?>/g;
          let rm: RegExpExecArray | null;
          while ((rm = relRe.exec(relsXml))) {
            if (attr(rm[1], "Id") === rid) {
              const target = attr(rm[1], "Target").replace(/^\/+/, "");
              path = target.startsWith("xl/") ? target : `xl/${target}`;
              break;
            }
          }
        }
        if (!path || !files.has(path)) continue;
        sheets.push({ name, rows: parseSheetXml(dec.decode(files.get(path)!), shared, dateStyles, maxRows, maxCols) });
      }
    }
    if (!sheets.length) {
      const path = findFirstSheetPath(files);
      sheets.push({ name: "Sheet1", rows: parseSheetXml(dec.decode(files.get(path)!), shared, dateStyles, maxRows, maxCols) });
    }
    return sheets;
  } catch {
    return [];
  }
}
