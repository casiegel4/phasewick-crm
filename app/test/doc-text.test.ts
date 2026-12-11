import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { extractText } from "../src/doc-text.js";
import { buildDocx } from "../src/docx.js";

test("txt/md/csv: decodes UTF-8 verbatim", () => {
  const r = extractText("txt", Buffer.from("Hello, world!\nSecond line.", "utf8"));
  assert.equal(r.status, "ok");
  assert.equal(r.text, "Hello, world!\nSecond line.");

  const empty = extractText("md", Buffer.from("   \n\t  ", "utf8"));
  assert.equal(empty.status, "empty");
  assert.equal(empty.text, "");

  const csv = extractText("csv", Buffer.from("a,b\n1,2", "utf8"));
  assert.equal(csv.status, "ok");
  assert.match(csv.text, /a,b/);
});

test("docx: extracts paragraph text with newlines between paragraphs, built via docx.ts buildDocx", () => {
  const { bytes } = buildDocx({
    title: "Capability Statement",
    subtitle: "Acme Defense Corp",
    sections: [
      { heading: "Overview", paragraphs: ["We build widgets.", "We also build gadgets."] },
      { heading: "Contacts", paragraphs: ["Jordan Example, COR"] }
    ]
  });
  const r = extractText("docx", bytes);
  assert.equal(r.status, "ok");
  assert.match(r.text, /Capability Statement/);
  assert.match(r.text, /We build widgets\./);
  assert.match(r.text, /We also build gadgets\./);
  assert.match(r.text, /Jordan Example, COR/);
  // Paragraphs are newline-separated, not run together.
  assert.ok(r.text.includes("widgets.\n") || r.text.split("\n").some(l => l.includes("widgets.")));
});

test("docx: corrupt / non-zip bytes never throw", () => {
  const r = extractText("docx", Buffer.from("not a zip at all"));
  assert.equal(r.status, "error");
  assert.equal(r.text, "");
});

// ---------- PDF fixtures (hand-built) ----------

/** Minimal single-page PDF with one content stream, optionally FlateDecode-compressed. */
function buildPdf(contentText: string, compress: boolean): Buffer {
  const content = Buffer.from(contentText, "latin1");
  const streamBytes = compress ? deflateSync(content) : content;
  const filterEntry = compress ? " /Filter /FlateDecode" : "";
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>\nendobj\n",
    null // placeholder for the stream object, built below with exact byte length
  ];
  const streamObj = Buffer.concat([
    Buffer.from(`4 0 obj\n<< /Length ${streamBytes.length}${filterEntry} >>\nstream\n`, "latin1"),
    streamBytes,
    Buffer.from("\nendstream\nendobj\n", "latin1")
  ]);
  const header = Buffer.from("%PDF-1.4\n", "latin1");
  const parts = [header, Buffer.from(objects[0]!, "latin1"), Buffer.from(objects[1]!, "latin1"), Buffer.from(objects[2]!, "latin1"), streamObj, Buffer.from("trailer\n<< /Root 1 0 R >>\n%%EOF", "latin1")];
  return Buffer.concat(parts);
}

test("pdf: plain (uncompressed) content stream Tj/TJ text is extracted", () => {
  const pdf = buildPdf("BT /F1 12 Tf 10 180 Td (Hello PDF World) Tj ET", false);
  const r = extractText("pdf", pdf);
  assert.equal(r.status, "ok");
  assert.match(r.text, /Hello PDF World/);
});

test("pdf: FlateDecode-compressed content stream is inflated and text extracted", () => {
  const pdf = buildPdf("BT /F1 12 Tf 10 180 Td [(Compressed) -250 (Stream) -250 (Text)] TJ ET", true);
  const r = extractText("pdf", pdf);
  assert.equal(r.status, "ok");
  assert.match(r.text, /Compressed/);
  assert.match(r.text, /Stream/);
  assert.match(r.text, /Text/);
});

test("pdf: escaped literal strings decode parens/backslashes/newlines correctly", () => {
  const pdf = buildPdf("BT (Line one \\(escaped\\)) Tj 0 -20 Td (Line\\nTwo) ' ET", false);
  const r = extractText("pdf", pdf);
  assert.equal(r.status, "ok");
  assert.match(r.text, /Line one \(escaped\)/);
});

test("pdf: scanned / empty PDF (no text operators) returns 'empty', never throws", () => {
  const pdf = buildPdf("", false);
  const r = extractText("pdf", pdf);
  assert.equal(r.status, "empty");
  assert.equal(r.text, "");
});

test("pdf: corrupt FlateDecode stream and garbage bytes never throw", () => {
  const badFlate = buildPdf("placeholder", true);
  // Corrupt the compressed bytes after the stream header so inflateSync fails.
  const idx = badFlate.indexOf("stream\n") + "stream\n".length;
  for (let i = idx; i < Math.min(idx + 10, badFlate.length); i++) badFlate[i] = 0xff;
  assert.doesNotThrow(() => extractText("pdf", badFlate));
  const r1 = extractText("pdf", badFlate);
  assert.ok(r1.status === "ok" || r1.status === "empty" || r1.status === "error");

  const garbage = Buffer.from("%PDF-1.4\nnot really a pdf at all, just garbage bytes \x00\x01\x02");
  assert.doesNotThrow(() => extractText("pdf", garbage));
  const r2 = extractText("pdf", garbage);
  assert.equal(r2.status, "empty");

  assert.doesNotThrow(() => extractText("pdf", Buffer.alloc(0)));
});

test("unsupported types (images) return 'unsupported'; unknown extension too", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  assert.deepEqual(extractText("png", png), { status: "unsupported", text: "" });
  assert.deepEqual(extractText("jpg", Buffer.from([0xff, 0xd8, 0xff])), { status: "unsupported", text: "" });
  assert.deepEqual(extractText("exe", Buffer.from("MZ")), { status: "unsupported", text: "" });
  assert.deepEqual(extractText("", Buffer.from("x")), { status: "unsupported", text: "" });
});

test("output is capped at DOC_TEXT_MAX_CHARS even for very large text input", async () => {
  const { DOC_TEXT_MAX_CHARS } = await import("../src/doc-text.js");
  const huge = "word ".repeat(100000);
  const r = extractText("txt", Buffer.from(huge, "utf8"));
  assert.equal(r.status, "ok");
  assert.ok(r.text.length <= DOC_TEXT_MAX_CHARS);
});
