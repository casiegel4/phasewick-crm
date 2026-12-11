// Minimal OOXML .docx builder and safe preview reader. No npm deps; ZIP via zipStore / readZip.
// Runs on Cloudflare Workers and Node. All text is XML-escaped; characters invalid in XML 1.0 are stripped.
import { zipStore } from "./export-writers.js";
import { readZip } from "./xlsx.js";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8");

/** Strip characters that are illegal in XML 1.0 (keep tab, LF, CR). */
export function stripInvalidXmlChars(s: string): string {
  return String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F\uFFFE\uFFFF]/g, "");
}

/** Escape text for inclusion in XML element/attribute content. */
export function escapeXml(s: string): string {
  return stripInvalidXmlChars(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export type DocBlockType = "h1" | "h2" | "p" | "li";
export interface DocRun { text: string; bold?: boolean; italic?: boolean; href?: string }
export interface DocBlock { type: DocBlockType; runs: DocRun[] }
export interface DocPreview { blocks: DocBlock[] }

export interface DocSection {
  heading?: string;
  /** Paragraphs of plain text; blank-line separated when built from a blob of text. */
  paragraphs?: string[];
  /** Explicit blocks (used when callers already structured the content). */
  blocks?: DocBlock[];
}

export interface BuildDocxInput {
  title: string;
  subtitle?: string;
  metaLines?: string[];
  link?: { href: string; label: string };
  sections: DocSection[];
  creator?: string;
}

const MAX_DOC_BYTES = 900 * 1024;
const MAX_TEXT_CHARS = 60000;

const isBulletLine = (line: string) => /^[•\-\*\u2022]\s+/.test(line.trim());
const stripBullet = (line: string) => line.trim().replace(/^[•\-\*\u2022]\s+/, "");

/** Split plain text into paragraphs / list items on blank lines; bullet lines become list paragraphs. */
export function textToBlocks(text: string, heading?: string): DocBlock[] {
  const blocks: DocBlock[] = [];
  if (heading) blocks.push({ type: "h2", runs: [{ text: heading, bold: true }] });
  const raw = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (!raw) return blocks;
  const chunks = raw.split(/\n{2,}/);
  for (const chunk of chunks) {
    const lines = chunk.split("\n").map(l => l.trimEnd()).filter(l => l.trim());
    if (!lines.length) continue;
    if (lines.every(isBulletLine)) {
      for (const line of lines) blocks.push({ type: "li", runs: [{ text: stripBullet(line) }] });
      continue;
    }
    // Mixed: emit bullet lines as li, others join into paragraphs.
    let buf: string[] = [];
    const flush = () => {
      if (!buf.length) return;
      blocks.push({ type: "p", runs: [{ text: buf.join("\n") }] });
      buf = [];
    };
    for (const line of lines) {
      if (isBulletLine(line)) {
        flush();
        blocks.push({ type: "li", runs: [{ text: stripBullet(line) }] });
      } else buf.push(line.trim());
    }
    flush();
  }
  return blocks;
}

function truncateBlocks(blocks: DocBlock[], maxChars: number): DocBlock[] {
  let used = 0;
  const out: DocBlock[] = [];
  for (const b of blocks) {
    const next: DocRun[] = [];
    for (const r of b.runs) {
      const left = maxChars - used;
      if (left <= 0) break;
      const t = r.text.length > left ? r.text.slice(0, left) + "…" : r.text;
      next.push({ ...r, text: t });
      used += t.length;
    }
    if (next.length) out.push({ type: b.type, runs: next });
    if (used >= maxChars) break;
  }
  return out;
}

const tRun = (text: string, opts: { bold?: boolean; italic?: boolean } = {}) => {
  const rPr = [
    opts.bold ? "<w:b/>" : "",
    opts.italic ? "<w:i/>" : ""
  ].filter(Boolean).join("");
  const pr = rPr ? `<w:rPr>${rPr}</w:rPr>` : "";
  // xml:space preserve when leading/trailing whitespace matters
  const space = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : "";
  return `<w:r>${pr}<w:t${space}>${escapeXml(text)}</w:t></w:r>`;
};

const pStyle = (style: string) => `<w:pPr><w:pStyle w:val="${escapeXml(style)}"/></w:pPr>`;

function blockXml(block: DocBlock, hyperlinkIds: Map<string, string>): string {
  const style = block.type === "h1" ? "Heading1" : block.type === "h2" ? "Heading2" : block.type === "li" ? "ListParagraph" : "Normal";
  const parts: string[] = [];
  for (const run of block.runs) {
    if (run.href && /^https:\/\//i.test(run.href)) {
      let id = hyperlinkIds.get(run.href);
      if (!id) {
        id = `rIdH${hyperlinkIds.size + 1}`;
        hyperlinkIds.set(run.href, id);
      }
      parts.push(`<w:hyperlink r:id="${id}">${tRun(run.text, { bold: run.bold, italic: run.italic })}</w:hyperlink>`);
    } else {
      parts.push(tRun(run.text, { bold: run.bold, italic: run.italic }));
    }
  }
  return `<w:p>${pStyle(style)}${parts.join("")}</w:p>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>
  <w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:u w:val="single"/><w:color w:val="0563C1"/></w:rPr></w:style>
</w:styles>`;

function coreXml(title: string, creator: string): string {
  const now = new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:dcterms="http://purl.org/dc/terms/"
  xmlns:dcmitype="http://purl.org/dc/dcmitype/"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title)}</dc:title>
  <dc:creator>${escapeXml(creator)}</dc:creator>
  <cp:lastModifiedBy>${escapeXml(creator)}</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
}

/** Build a minimal valid .docx (OOXML) as a store-only ZIP. */
export function buildDocx(input: BuildDocxInput, _depth = 0): { bytes: Uint8Array; preview: DocPreview } {
  const blocks: DocBlock[] = [];
  blocks.push({ type: "h1", runs: [{ text: input.title.slice(0, 500), bold: true }] });
  if (input.subtitle) blocks.push({ type: "p", runs: [{ text: input.subtitle.slice(0, 300), italic: true }] });
  for (const line of input.metaLines || []) {
    if (line.trim()) blocks.push({ type: "p", runs: [{ text: line.slice(0, 500) }] });
  }
  if (input.link && /^https:\/\//i.test(input.link.href)) {
    blocks.push({
      type: "p",
      runs: [
        { text: "Challenge page: " },
        { text: input.link.label || input.link.href, href: input.link.href }
      ]
    });
  }
  for (const sec of input.sections) {
    if (sec.blocks) {
      blocks.push(...sec.blocks);
    } else if (sec.paragraphs) {
      if (sec.heading) blocks.push({ type: "h2", runs: [{ text: sec.heading, bold: true }] });
      for (const p of sec.paragraphs) {
        blocks.push(...textToBlocks(p));
      }
    } else if (sec.heading) {
      blocks.push({ type: "h2", runs: [{ text: sec.heading, bold: true }] });
    }
  }

  const trimmed = truncateBlocks(blocks, MAX_TEXT_CHARS);
  const hyperlinkIds = new Map<string, string>();
  const body = trimmed.map(b => blockXml(b, hyperlinkIds)).join("");
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>${body}<w:sectPr/></w:body>
</w:document>`;

  const relEntries = [
    `  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  ];
  for (const [href, id] of hyperlinkIds) {
    relEntries.push(
      `  <Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(href)}" TargetMode="External"/>`
    );
  }
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${relEntries.join("\n")}
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;

  const packageRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

  const bytes = zipStore([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: packageRels },
    { name: "word/document.xml", data: documentXml },
    { name: "word/_rels/document.xml.rels", data: docRels },
    { name: "word/styles.xml", data: STYLES_XML },
    { name: "docProps/core.xml", data: coreXml(input.title, input.creator || "Phasewick") }
  ]);

  if (bytes.length > MAX_DOC_BYTES && _depth < 1) {
    // Extremely long input: return a stub under the Durable Object row limit.
    return buildDocx({
      title: input.title.slice(0, 200),
      sections: [{ paragraphs: ["(Document truncated to stay under size limits.)"] }],
      creator: input.creator || "Phasewick"
    }, _depth + 1);
  }

  return { bytes, preview: { blocks: trimmed } };
}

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

const attr = (tag: string, name: string): string => {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = tag.match(re);
  return m ? (m[1] ?? m[2] ?? "") : "";
};

const MAX_PREVIEW_BLOCKS = 400;
const MAX_PREVIEW_CHARS = 80000;

/**
 * Safe docx → structure preview. Never returns HTML.
 * Hyperlinks become text+href only when the target is https.
 */
export function previewDocx(bytes: Uint8Array): DocPreview {
  if (bytes.length > 2 * 1024 * 1024) throw new Error("Document is too large to preview.");
  const files = readZip(bytes, "docx");
  const docBytes = files.get("word/document.xml");
  if (!docBytes) throw new Error("Document is missing word/document.xml.");
  if (docBytes.length > MAX_ENTRY_SOFT) throw new Error("Document body is too large to preview.");
  const xml = dec.decode(docBytes);

  // Map r:id → external https href from document.xml.rels
  const hrefById = new Map<string, string>();
  const rels = files.get("word/_rels/document.xml.rels");
  if (rels) {
    const relXml = dec.decode(rels);
    const relRe = /<Relationship\b([^>]*)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relXml))) {
      const tag = rm[1];
      const id = attr(tag, "Id");
      const type = attr(tag, "Type");
      const target = attr(tag, "Target");
      const mode = attr(tag, "TargetMode");
      if (id && mode === "External" && /hyperlink/i.test(type) && /^https:\/\//i.test(target)) {
        hrefById.set(id, target);
      }
    }
  }

  const blocks: DocBlock[] = [];
  let chars = 0;
  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pRe.exec(xml))) {
    if (blocks.length >= MAX_PREVIEW_BLOCKS || chars >= MAX_PREVIEW_CHARS) break;
    const inner = pm[1];
    const styleM = inner.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/);
    const style = styleM ? styleM[1] : "Normal";
    const type: DocBlockType =
      style === "Heading1" || style === "Title" ? "h1"
        : style === "Heading2" ? "h2"
          : style === "ListParagraph" ? "li"
            : "p";

    const runs: DocRun[] = [];
    // Walk hyperlinks and bare runs in order
    const pieceRe = /<w:hyperlink\b([^>]*)>([\s\S]*?)<\/w:hyperlink>|<w:r\b[^>]*>([\s\S]*?)<\/w:r>/gi;
    let piece: RegExpExecArray | null;
    while ((piece = pieceRe.exec(inner))) {
      if (piece[1] !== undefined) {
        const rid = attr(piece[1], "r:id") || attr(piece[1], "id");
        const href = rid && hrefById.get(rid);
        const runInner = piece[2];
        const text = collectRunText(runInner);
        if (text) {
          const bold = /<w:b\b/.test(runInner);
          const italic = /<w:i\b/.test(runInner);
          runs.push(href ? { text, bold, italic, href } : { text, bold, italic });
          chars += text.length;
        }
      } else {
        const runInner = piece[3];
        const text = collectRunText(runInner);
        if (text) {
          runs.push({
            text,
            bold: /<w:b\b/.test(runInner),
            italic: /<w:i\b/.test(runInner)
          });
          chars += text.length;
        }
      }
    }
    if (runs.length) blocks.push({ type, runs });
  }
  return { blocks };
}

const MAX_ENTRY_SOFT = 2 * 1024 * 1024;

function collectRunText(runInner: string): string {
  let out = "";
  const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi;
  let m: RegExpExecArray | null;
  while ((m = tRe.exec(runInner))) out += xmlDecode(m[1]);
  return out;
}

/** Safe ASCII download filename (no path separators / control chars). Preserves an existing extension; otherwise defaults to .docx (challenge docs). */
export function safeAsciiFilename(name: string, fallback = "document.docx"): string {
  const base = stripInvalidXmlChars(name)
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  const cleaned = base.replace(/^\.+/, "") || "";
  if (/\.[A-Za-z0-9]{1,16}$/.test(cleaned)) return cleaned;
  const withExt = `${cleaned || "document"}.docx`;
  return withExt.replace(/^\.+/, "") || fallback;
}

/** RFC 5987 filename* UTF-8 value. */
export function filenameStar(name: string): string {
  const cleaned = stripInvalidXmlChars(name).replace(/[\r\n"]/g, "_").slice(0, 180);
  const encoded = encodeURIComponent(cleaned || "document.docx").replace(/['()]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `UTF-8''${encoded}`;
}

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Required OOXML parts present in a generated docx. */
export function docxPartsPresent(bytes: Uint8Array): string[] {
  const files = readZip(bytes, "docx");
  return [...files.keys()].sort();
}

// Silence unused enc (kept for potential binary helpers)
void enc;
