// Zero-dependency, best-effort text extraction for client files, used to build AI context from a client's files
// (stored by app/src/client-files.ts). Never throws: every path returns a status and (possibly empty) text. Runs on Node and
// Cloudflare Workers (node:zlib only, same as xlsx.ts/docx.ts). Shared by app/src/app.ts and worker/src/app.ts.
import { inflateSync } from "node:zlib";
import { readZip } from "./xlsx.js";
import { previewXlsxSheets } from "./xlsx.js";

export type DocTextStatus = "ok" | "empty" | "unsupported" | "error";
export interface DocTextResult { status: DocTextStatus; text: string }

/** Hard cap on returned text, regardless of source size. */
export const DOC_TEXT_MAX_CHARS = 200_000;
/** Per-stream inflate guard for PDFs (node:zlib maxOutputLength). "A few MB", well under any single client file. */
const PDF_MAX_INFLATE_BYTES = 6 * 1024 * 1024;
/** Stop reading more PDF streams once decoded text would exceed this (before the final char cap, as a cheap early-out). */
const PDF_MAX_RAW_CHARS = DOC_TEXT_MAX_CHARS * 2;

/** Same text/UTF-8 extensions client-files.ts allows verbatim (txt, csv, md). */
const PLAIN_TEXT_EXTS = new Set(["txt", "csv", "md"]);

const xmlDecode = (s: string) => s
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
    const cp = parseInt(h, 16);
    return cp >= 32 || cp === 9 || cp === 10 || cp === 13 ? String.fromCodePoint(cp) : "";
  })
  .replace(/&#(\d+);/g, (_, d) => {
    const cp = Number(d);
    return cp >= 32 || cp === 9 || cp === 10 || cp === 13 ? String.fromCodePoint(cp) : "";
  })
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&amp;/g, "&");

const cap = (s: string) => (s.length > DOC_TEXT_MAX_CHARS ? s.slice(0, DOC_TEXT_MAX_CHARS) : s);
const finish = (text: string): DocTextResult => {
  const t = cap(String(text ?? "").trim());
  return t ? { status: "ok", text: t } : { status: "empty", text: "" };
};

// ---------- plain text ----------

function extractPlainText(bytes: Uint8Array): DocTextResult {
  try {
    return finish(new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(bytes));
  } catch {
    return { status: "error", text: "" };
  }
}

// ---------- docx ----------

function extractDocx(bytes: Uint8Array): DocTextResult {
  try {
    const files = readZip(bytes, "docx");
    const docBytes = files.get("word/document.xml");
    if (!docBytes) return { status: "error", text: "" };
    const xml = new TextDecoder("utf-8").decode(docBytes);
    const paragraphs: string[] = [];
    const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(xml))) {
      let para = "";
      const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(pm[1]))) para += xmlDecode(tm[1]);
      paragraphs.push(para);
    }
    return finish(paragraphs.join("\n"));
  } catch {
    return { status: "error", text: "" };
  }
}

// ---------- xlsx ----------

function extractXlsxText(bytes: Uint8Array): DocTextResult {
  try {
    // Generous caps here; the shared DOC_TEXT_MAX_CHARS cap in finish() is what actually bounds the result.
    const sheets = previewXlsxSheets(bytes, 5000, 60);
    const lines: string[] = [];
    for (const sheet of sheets) {
      for (const row of sheet.rows) {
        const line = row.map(c => c.trim()).filter(Boolean).join(" ");
        if (line) lines.push(line);
      }
    }
    return finish(lines.join("\n"));
  } catch {
    return { status: "error", text: "" };
  }
}

// ---------- pptx ----------

function extractPptxText(bytes: Uint8Array): DocTextResult {
  try {
    const files = readZip(bytes, "pptx");
    const slideNames = [...files.keys()]
      .filter(n => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
      .sort((a, b) => Number(/(\d+)/.exec(a)![1]) - Number(/(\d+)/.exec(b)![1]));
    const lines: string[] = [];
    for (const name of slideNames) {
      const xml = new TextDecoder("utf-8").decode(files.get(name)!);
      let slideText = "";
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(xml))) slideText += xmlDecode(tm[1]) + " ";
      slideText = slideText.trim();
      if (slideText) lines.push(slideText);
    }
    return finish(lines.join("\n"));
  } catch {
    return { status: "error", text: "" };
  }
}

// ---------- pdf (best-effort) ----------

/** Reads one literal string `(...)`, handling nested parens and the standard backslash escapes. `s[i]` must be `(`. */
function readLiteralString(s: string, i: number): { text: string; next: number } {
  let depth = 1, j = i + 1, out = "";
  while (j < s.length && depth > 0) {
    const c = s[j];
    if (c === "\\") {
      const n = s[j + 1];
      if (n === "n") { out += "\n"; j += 2; continue; }
      if (n === "r") { out += "\r"; j += 2; continue; }
      if (n === "t") { out += "\t"; j += 2; continue; }
      if (n === "b" || n === "f") { j += 2; continue; }
      if (n === "(" || n === ")" || n === "\\") { out += n; j += 2; continue; }
      if (n === "\r") { j += s[j + 2] === "\n" ? 3 : 2; continue; } // line continuation
      if (n === "\n") { j += 2; continue; } // line continuation
      if (n != null && /[0-7]/.test(n)) {
        let oct = "", k = j + 1;
        while (k < s.length && oct.length < 3 && /[0-7]/.test(s[k])) { oct += s[k]; k++; }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        j = k;
        continue;
      }
      out += n ?? "";
      j += 2;
      continue;
    }
    if (c === "(") { depth++; out += c; j++; continue; }
    if (c === ")") {
      depth--;
      j++;
      if (depth === 0) break;
      out += c;
      continue;
    }
    out += c;
    j++;
  }
  return { text: out, next: j };
}

/** Reads one hex string `<...>`. `s[i]` must be `<`. Non-hex characters (including whitespace) are skipped. */
function readHexString(s: string, i: number): { text: string; next: number } {
  let j = i + 1, hex = "";
  while (j < s.length && s[j] !== ">") {
    if (/[0-9a-fA-F]/.test(s[j])) hex += s[j];
    j++;
  }
  j++; // skip '>'
  if (hex.length % 2 === 1) hex += "0";
  let out = "";
  for (let k = 0; k < hex.length; k += 2) out += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
  return { text: out, next: j };
}

/** Text-showing operators (Tj, TJ, ', ") inside one BT..ET block. */
function textShowOpsIn(block: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < block.length) {
    const c = block[i];
    if (c === "(" || c === "<") {
      const read = c === "(" ? readLiteralString : readHexString;
      const { text, next } = read(block, i);
      let k = next;
      while (k < block.length && /\s/.test(block[k])) k++;
      const m = /^(Tj|'|")/.exec(block.slice(k));
      if (m) { out.push(text); i = k + m[0].length; continue; }
      i = next;
      continue;
    }
    if (c === "[") {
      const parts: string[] = [];
      let j = i + 1;
      while (j < block.length && block[j] !== "]") {
        if (block[j] === "(") { const r = readLiteralString(block, j); parts.push(r.text); j = r.next; }
        else if (block[j] === "<") { const r = readHexString(block, j); parts.push(r.text); j = r.next; }
        else j++;
      }
      j++; // skip ']'
      let k = j;
      while (k < block.length && /\s/.test(block[k])) k++;
      if (/^TJ/.test(block.slice(k))) { out.push(parts.join("")); i = k + 2; continue; }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

const LATIN1 = new TextDecoder("latin1");

/** Finds `stream`...`endstream` bodies via /Length when present (falling back to the endstream marker), inflating
 * FlateDecode streams with a per-stream size guard. Bad/corrupt streams are skipped, never thrown. */
function pdfStreamTexts(bytes: Uint8Array): string[] {
  const text = LATIN1.decode(bytes); // byte-preserving: text[i] corresponds 1:1 to bytes[i]
  const out: string[] = [];
  let total = 0;
  const streamRe = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = streamRe.exec(text)) && guard < 5000) {
    guard++;
    const streamStart = m.index + m[0].length;
    const endIdx = text.indexOf("endstream", streamStart);
    if (endIdx === -1) continue;
    const dictStart = text.lastIndexOf("<<", m.index);
    const dict = dictStart >= 0 ? text.slice(Math.max(dictStart, m.index - 4000), m.index) : "";
    const lenMatch = /\/Length\s+(\d+)/.exec(dict);
    let streamEnd = endIdx;
    const declaredLen = lenMatch ? Number(lenMatch[1]) : NaN;
    if (Number.isFinite(declaredLen) && declaredLen >= 0 && streamStart + declaredLen <= bytes.length) {
      streamEnd = streamStart + declaredLen;
    }
    const raw = bytes.subarray(streamStart, streamEnd);
    const isFlate = /\/Filter\s*\/FlateDecode/.test(dict) || /\/Filter\s*\[[^\]]*\/FlateDecode/.test(dict);
    let data: Uint8Array = raw;
    if (isFlate) {
      try {
        data = inflateSync(Buffer.from(raw), { maxOutputLength: PDF_MAX_INFLATE_BYTES });
      } catch {
        continue; // corrupt/truncated flate stream: skip it, never throw
      }
    }
    let decoded: string;
    try {
      decoded = LATIN1.decode(data);
    } catch {
      continue;
    }
    const btRe = /BT([\s\S]*?)ET/g;
    let bm: RegExpExecArray | null;
    while ((bm = btRe.exec(decoded))) {
      const ops = textShowOpsIn(bm[1]);
      if (ops.length) out.push(ops.join(" "));
    }
    total += decoded.length;
    if (total > PDF_MAX_RAW_CHARS || out.join("\n").length > DOC_TEXT_MAX_CHARS) break;
  }
  return out;
}

function extractPdfText(bytes: Uint8Array): DocTextResult {
  try {
    return finish(pdfStreamTexts(bytes).join("\n"));
  } catch {
    return { status: "error", text: "" };
  }
}

// ---------- entry point ----------

/** Best-effort text extraction for one client file. `ext` is the lowercase file extension (client-files.ts' ext
 * column). Never throws; unknown/binary types (images, etc.) are `unsupported`. */
export function extractText(ext: string, bytes: Uint8Array): DocTextResult {
  try {
    const e = String(ext || "").trim().toLowerCase();
    if (PLAIN_TEXT_EXTS.has(e)) return extractPlainText(bytes);
    if (e === "docx") return extractDocx(bytes);
    if (e === "xlsx") return extractXlsxText(bytes);
    if (e === "pptx") return extractPptxText(bytes);
    if (e === "pdf") return extractPdfText(bytes);
    return { status: "unsupported", text: "" };
  } catch {
    return { status: "error", text: "" };
  }
}
