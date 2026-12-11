// Chat Home markdown tokenizer / safe renderer (AGENT-D). Loads chat-home-md.js via vm so
// BDMarkdown.parse works without a DOM; asserts structure, escaping, cites, and never-throw caps.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const MD_FILE = path.join(PUBLIC, "chat-home-md.js");

type Inline =
  | { type: "text"; value: string }
  | { type: "br" }
  | { type: "code"; value: string }
  | { type: "bold"; children: Inline[] }
  | { type: "italic"; children: Inline[] }
  | { type: "cite"; sid: string; n: number };
type Block =
  | { type: "p"; inlines: Inline[] }
  | { type: "ul"; items: { inlines: Inline[] }[] }
  | { type: "ol"; items: { inlines: Inline[] }[] };
type Doc = { type: "doc"; blocks: Block[] };

type BDMarkdown = {
  parse(text: string, opts?: { knownSids?: Set<string> | string[] }): Doc;
  plainText(text: string, opts?: { knownSids?: Set<string> | string[] }): string;
  MAX_CHARS: number;
};

function loadBD(): BDMarkdown {
  const code = fs.readFileSync(MD_FILE, "utf8");
  const module = { exports: {} as BDMarkdown | Record<string, never> };
  const window: { BDMarkdown?: BDMarkdown } = {};
  const ctx = { module, exports: module.exports, window, globalThis: { BDMarkdown: undefined as BDMarkdown | undefined } };
  vm.runInNewContext(code, ctx);
  const BD = (module.exports as BDMarkdown).parse
    ? (module.exports as BDMarkdown)
    : window.BDMarkdown;
  assert.ok(BD && typeof BD.parse === "function", "BDMarkdown failed to load");
  return BD!;
}

const BD = loadBD();

function collectTypes(doc: Doc): string[] {
  const out: string[] = [];
  const walkInline = (nodes: Inline[]) => {
    for (const n of nodes) {
      out.push(n.type);
      if (n.type === "bold" || n.type === "italic") walkInline(n.children);
    }
  };
  for (const b of doc.blocks) {
    out.push(b.type);
    if (b.type === "p") walkInline(b.inlines);
    else for (const it of b.items) walkInline(it.inlines);
  }
  return out;
}

function allText(doc: Doc): string {
  const parts: string[] = [];
  const walkInline = (nodes: Inline[]) => {
    for (const n of nodes) {
      if (n.type === "text" || n.type === "code") parts.push(n.value);
      else if (n.type === "bold" || n.type === "italic") walkInline(n.children);
      else if (n.type === "cite") parts.push(`[cite:${n.sid}]`);
    }
  };
  for (const b of doc.blocks) {
    if (b.type === "p") walkInline(b.inlines);
    else for (const it of b.items) walkInline(it.inlines);
  }
  return parts.join("");
}

test("chat-home-md.js passes node --check and exports BDMarkdown via module.exports", () => {
  execFileSync(process.execPath, ["--check", MD_FILE]);
  assert.equal(typeof BD.parse, "function");
  assert.equal(typeof BD.plainText, "function");
  assert.ok(BD.MAX_CHARS >= 1000);
  const src = fs.readFileSync(MD_FILE, "utf8");
  assert.match(src, /window\.BDMarkdown|root\.BDMarkdown/);
  assert.match(src, /module\.exports/);
  assert.doesNotMatch(src, /\.innerHTML\b/);
});

test("bold and lists produce structured AST; well-formed **bold** leaves no literal asterisks", () => {
  const doc = BD.parse("Hello **world**\n\n- one\n- two\n\n1. alpha\n2. beta");
  // Compare via JSON so vm-realm string primitives never trip deepStrictEqual reference quirks.
  assert.equal(JSON.stringify(doc.blocks.map(b => String(b.type))), JSON.stringify(["p", "ul", "ol"]));
  const p = doc.blocks[0] as Extract<Block, { type: "p" }>;
  assert.ok(p.inlines.some(n => n.type === "bold"));
  const bold = p.inlines.find(n => n.type === "bold") as Extract<Inline, { type: "bold" }>;
  assert.equal(allText({ type: "doc", blocks: [{ type: "p", inlines: bold.children }] }), "world");
  assert.equal(allText(doc).includes("**"), false);
  assert.equal((doc.blocks[1] as Extract<Block, { type: "ul" }>).items.length, 2);
  assert.equal((doc.blocks[2] as Extract<Block, { type: "ol" }>).items.length, 2);
  assert.ok(collectTypes(doc).includes("bold"));
});

test("inline code, italic, and single-newline <br> / blank-line paragraph breaks", () => {
  const doc = BD.parse("a `code` line\nsecond\n\n*ital*");
  assert.equal(doc.blocks.length, 2);
  const first = doc.blocks[0] as Extract<Block, { type: "p" }>;
  assert.ok(first.inlines.some(n => n.type === "code"));
  assert.ok(first.inlines.some(n => n.type === "br"));
  const second = doc.blocks[1] as Extract<Block, { type: "p" }>;
  assert.ok(second.inlines.some(n => n.type === "italic"));
});

test("HTML, javascript links, and entities stay inert text in the AST", () => {
  const nasty = `<script>alert(1)</script>\n<img onerror=alert(1)>\n[x](javascript:alert(1))\n&lt;`;
  const doc = BD.parse(nasty);
  const text = allText(doc);
  assert.match(text, /<script>alert\(1\)<\/script>/);
  assert.match(text, /<img onerror=alert\(1\)>/);
  assert.match(text, /\[x\]\(javascript:alert\(1\)\)/);
  assert.match(text, /&lt;/);
  assert.equal(collectTypes(doc).includes("cite"), false);
  assert.ok(!collectTypes(doc).includes("link" as never));
});

test("known [S1] becomes a cite node; unknown [S9] stays plain text", () => {
  const doc = BD.parse("See [S1] and [S9] please", { knownSids: ["S1"] });
  const types = collectTypes(doc);
  assert.ok(types.includes("cite"));
  const textBits = allText(doc);
  assert.match(textBits, /\[cite:S1\]/);
  assert.match(textBits, /\[S9\]/);
  assert.doesNotMatch(textBits, /\[cite:S9\]/);
});

test("unbalanced ** never shows a raw ** (marker dropped, words kept) and never throws", () => {
  assert.doesNotThrow(() => BD.parse("this **is not closed"));
  const doc = BD.parse("this **is not closed");
  assert.doesNotMatch(allText(doc), /\*\*/);
  assert.equal(allText(doc), "this is not closed");
  assert.equal(collectTypes(doc).includes("bold"), false);
  // Balanced pair plus a stray: the pair bolds, the stray disappears.
  const mixed = BD.parse("**Due** soon **maybe");
  assert.doesNotMatch(allText(mixed), /\*\*/);
  assert.ok(collectTypes(mixed).includes("bold"));
  assert.doesNotMatch(BD.plainText("tail **open"), /\*\*/);
});

test("headings become a bold paragraph (no raw #), rules are dropped, indented / • / 1) lists are lists", () => {
  const doc = BD.parse("## Due this week\n\n---\n\n  - one\n  - two\n\n• three\n\n1) alpha\n2) beta");
  assert.equal(JSON.stringify(doc.blocks.map(b => String(b.type))), JSON.stringify(["p", "ul", "ul", "ol"]));
  const head = doc.blocks[0] as Extract<Block, { type: "p" }>;
  assert.equal(head.inlines[0].type, "bold");
  assert.doesNotMatch(allText(doc), /#|---/);
  assert.equal((doc.blocks[1] as Extract<Block, { type: "ul" }>).items.length, 2);
  assert.equal((doc.blocks[3] as Extract<Block, { type: "ol" }>).items.length, 2);
  // A line that merely starts with ** is bold text, not a bullet.
  assert.equal(String(BD.parse("**Bold** lead").blocks[0].type), "p");
});

// ---------- DOM render: only safe elements, model text only ever as text nodes ----------

type FakeNode = { nodeType: number; tagName?: string; data?: string; children: FakeNode[]; attrs: Record<string, string>; className?: string; type?: string; textContent?: string };
function renderWithFakeDom(text: string, opts: { knownSids?: string[]; sidToNum?: Record<string, number> } = {}) {
  const created: string[] = [];
  let innerHTMLWrites = 0;
  const el = (tag: string): FakeNode => {
    created.push(tag);
    const node: FakeNode = { nodeType: 1, tagName: tag.toUpperCase(), children: [], attrs: {} };
    Object.defineProperty(node, "innerHTML", { set() { innerHTMLWrites++; }, get() { return ""; } });
    (node as any).appendChild = (c: FakeNode) => { node.children.push(c); return c; };
    (node as any).setAttribute = (k: string, v: string) => { node.attrs[k] = String(v); };
    return node;
  };
  const document = {
    createElement: el,
    createTextNode: (d: string) => ({ nodeType: 3, data: String(d), children: [], attrs: {} }),
    createDocumentFragment: () => el("#fragment")
  };
  const code = fs.readFileSync(MD_FILE, "utf8");
  const module = { exports: {} as any };
  vm.runInNewContext(code, { module, exports: module.exports, window: {}, document });
  const frag = module.exports.render(text, { knownSids: opts.knownSids, sidToNum: opts.sidToNum });
  const texts: string[] = [];
  const walk = (n: FakeNode) => {
    if (n.nodeType === 3) texts.push(n.data!);
    else if (typeof n.textContent === "string") texts.push(n.textContent);
    n.children.forEach(walk);
  };
  walk(frag);
  return { frag, created, innerHTMLWrites, text: texts.join("") };
}

test("render(): escapes HTML (text nodes only), renders no links/images/scripts, bold + lists as elements", () => {
  const nasty = "**Top** <img src=x onerror=alert(1)> [click](javascript:alert(1)) https://evil.example\n\n- <b>one</b>\n- two";
  const out = renderWithFakeDom(nasty);
  assert.equal(out.innerHTMLWrites, 0, "renderer never assigns innerHTML");
  const allowed = new Set(["#fragment", "p", "ul", "ol", "li", "strong", "em", "code", "br", "button"]);
  for (const tag of out.created) assert.ok(allowed.has(tag), `unexpected element <${tag}>`);
  assert.ok(out.created.includes("strong") && out.created.includes("ul") && out.created.includes("li"));
  assert.ok(!out.created.includes("a") && !out.created.includes("img") && !out.created.includes("script"));
  // The markup survives only as literal text, the bold markers do not.
  assert.match(out.text, /<img src=x onerror=alert\(1\)>/);
  assert.match(out.text, /\[click\]\(javascript:alert\(1\)\)/);
  assert.match(out.text, /<b>one<\/b>/);
  assert.doesNotMatch(out.text, /\*\*/);
});

test("render(): [S#] becomes a numbered cite button only for known ids, renumbered via sidToNum", () => {
  const out = renderWithFakeDom("See [S3] and [S7].", { knownSids: ["S3"], sidToNum: { S3: 1 } });
  const buttons: FakeNode[] = [];
  const walk = (n: FakeNode) => { if (n.tagName === "BUTTON") buttons.push(n); n.children.forEach(walk); };
  walk(out.frag);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].attrs["data-sid"], "S3");
  assert.equal(buttons[0].textContent, "1");
  assert.equal(buttons[0].attrs["aria-label"], "Source 1");
  assert.match(out.text, /\[S7\]/, "unknown id stays plain text");
});

test("very long input is capped; nested/odd input never throws", () => {
  const long = "x".repeat(BD.MAX_CHARS + 5000);
  const capped = BD.parse(long);
  assert.ok(allText(capped).length <= BD.MAX_CHARS);
  const odd = [
    "****",
    "*a **b* c**",
    "`unterminated",
    "- item\nnot list",
    "1. a\n2.b",
    "[S] [S999999]",
    "<><>&\"'",
    "**`code`** and *`x`*",
  ].join("\n\n");
  assert.doesNotThrow(() => BD.parse(odd));
  assert.doesNotThrow(() => BD.plainText(odd));
});

test("plainText strips markers so a reveal never exposes lone **", () => {
  const plain = BD.plainText("Hello **bold** and `code`");
  assert.equal(plain.includes("*"), false);
  assert.equal(plain.includes("`"), false);
  assert.match(plain, /Hello bold and code/);
});
