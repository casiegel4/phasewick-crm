import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const JS_FILES = fs.readdirSync(PUBLIC).filter(f => f.endsWith(".js")).sort();

// ---------- static scanner ----------
// Finds every `${...}` that sits inside a quoted HTML attribute value of a template literal
// (e.g. data-id="${x}", style='--a:${y}'), plus any unquoted attr=${x}.

interface Hit { file: string; line: number; attr: string; expr: string; unquoted: boolean }

const REGEX_PREV = new Set("(,=:[!&|?{};+-*%<>~^".split(""));
const REGEX_KEYWORD = /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|void|delete|new|throw|yield|await)\s*$/;

function scan(src: string, file: string): Hit[] {
  const hits: Hit[] = [];
  const lineAt = (i: number) => src.slice(0, i).split("\n").length;
  const fail = (what: string, i: number) => { throw new Error(`${file}:${lineAt(i)}: scanner found an unterminated ${what}`); };

  const skipString = (i: number) => {
    const q = src[i];
    for (i++; i < src.length; i++) {
      if (src[i] === "\\") i++;
      else if (src[i] === q) return i + 1;
    }
    return fail("string", i);
  };
  const skipRegex = (start: number) => {
    let cls = false;
    for (let i = start + 1; i < src.length; i++) {
      const c = src[i];
      if (c === "\\") i++;
      else if (c === "\n") break;
      else if (cls) { if (c === "]") cls = false; }
      else if (c === "[") cls = true;
      else if (c === "/") { i++; while (/[a-z]/i.test(src[i] || "")) i++; return i; }
    }
    return fail("regex", start);
  };

  // Walks code from i. Inside a template expression it returns the index of the closing "}".
  function code(i: number, inExpr: boolean): number {
    let depth = 0, last = "", tail = "";
    while (i < src.length) {
      const c = src[i], n = src[i + 1];
      if (c === "/" && n === "/") { const e = src.indexOf("\n", i); i = e < 0 ? src.length : e; continue; }
      if (c === "/" && n === "*") { const e = src.indexOf("*/", i + 2); if (e < 0) fail("comment", i); i = e + 2; continue; }
      if (c === '"' || c === "'") { i = skipString(i); last = c; tail = ""; continue; }
      if (c === "`") { i = template(i + 1); last = "`"; tail = ""; continue; }
      if (c === "/" && (!last || REGEX_PREV.has(last) || REGEX_KEYWORD.test(tail))) { i = skipRegex(i); last = "a"; tail = ""; continue; }
      if (c === "{") depth++;
      else if (c === "}") { if (depth === 0 && inExpr) return i; depth--; }
      if (/\s/.test(c)) tail += " ";
      else { last = c; tail = (tail + c).slice(-16); }
      i++;
    }
    return inExpr ? fail("template expression", i) : i;
  }

  // i is just past the opening backtick. Tracks HTML tags and attribute quoting across the literal text.
  function template(i: number): number {
    let buf = "", quote = "", attr = "", selector = false, inTag = false;
    while (i < src.length) {
      let c = src[i];
      if (c === "`") return i + 1;
      if (c === "$" && src[i + 1] === "{") {
        const start = i + 2, end = code(start, true);
        const expr = src.slice(start, end).trim();
        // Outside a tag, name=${x} is a URL query or plain text, not an attribute.
        const bare = !quote && inTag && /([\w:-]+)=$/.exec(buf.slice(-64));
        // A [name="${x}"] inside a querySelector string is a CSS selector, not markup.
        if (quote && !selector) hits.push({ file, line: lineAt(start), attr, expr, unquoted: false });
        else if (bare) hits.push({ file, line: lineAt(start), attr: bare[1], expr, unquoted: true });
        buf += "\0";
        i = end + 1;
        continue;
      }
      if (c === "\\") { i++; c = src[i]; }
      if (quote) { if (c === quote) quote = ""; }
      else if (c === "<" && /[a-z]/i.test(src[i + 1] || "")) inTag = true;
      else if (c === ">") inTag = false;
      else if (c === '"' || c === "'") {
        const m = /(\[?)([\w:-]+)=$/.exec(buf.slice(-64));
        if (m) { quote = c; attr = m[2]; selector = m[1] === "["; }
      }
      buf += c;
      i++;
    }
    return fail("template literal", i);
  }

  code(0, false);
  return hits;
}

/** True when the whole expression is a single esc(...) / A.esc(...) / App.esc(...) call. */
function wrappedInEsc(expr: string): boolean {
  const m = /^(?:A\.|App\.)?esc\(/.exec(expr);
  if (!m) return false;
  let depth = 1;
  for (let i = m[0].length; i < expr.length; i++) {
    const c = expr[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < expr.length && expr[i] !== c; i++) if (expr[i] === "\\") i++;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i === expr.length - 1;
  }
  return false;
}

// A string literal with no quote, markup or escape characters, so it can never break out of an attribute.
const LIT = String.raw`(?:"[^"'<>&\x60\\]*"|'[^"'<>&\x60\\]*')`;
const SAFE_FORMS: Array<{ re: RegExp; why: string }> = [
  // cond ? "a" : "b" (or a chain of them): only the literals are ever emitted; the condition's value never reaches the markup.
  { re: new RegExp(String.raw`^(?:[^?:\x60]+\?\s*${LIT}\s*:\s*)+${LIT}$`), why: "ternary of plain string literals" },
  // x === "lit" / x !== "lit": a strict comparison always evaluates to the boolean true or false.
  { re: new RegExp(String.raw`^[\w.]+\s*[!=]==\s*${LIT}$`), why: "strict comparison, always a boolean" },
  // !x: logical not always evaluates to the boolean true or false.
  { re: /^![\w.]+$/, why: "logical not, always a boolean" }
];

const isSafe = (expr: string) => wrappedInEsc(expr) || SAFE_FORMS.some(f => f.re.test(expr));
const fmt = (h: Hit) => `${h.file}:${h.line} ${h.attr}=${h.unquoted ? "" : '"'}\${${h.expr}}`;

test("scanner self-check: flags the pre-fix pursuit team chip and accepts escaped or provably safe forms", () => {
  const preFix = 'const x = `<button type="button" class="chip link-btn" data-action="open-partner" data-id="${t}">${esc(partnerName(t) || "Removed partner")}</button>`;';
  const hits = scan(preFix, "pre-fix");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].attr, "data-id");
  assert.equal(hits[0].expr, "t");
  assert.equal(isSafe(hits[0].expr), false, "data-id=\"${t}\" must be flagged");

  const flagged = (s: string) => scan(s, "sample").filter(h => h.unquoted || !isSafe(h.expr)).map(h => h.expr);
  assert.deepEqual(flagged('`<a data-id="${esc(t)}" class="x ${on ? "a" : "b"}" aria-pressed="${m === "list"}">`'), []);
  assert.deepEqual(flagged("`<a data-patch='{\"active\":${!u.active}}'>`"), []);
  assert.deepEqual(flagged('`<a title="${esc(a) + b}" style="--c:${MAP[k]}" data-x=${y}>`'), ["esc(a) + b", "MAP[k]", "y"]);
  assert.deepEqual(flagged('`<a class="${ok ? cls : ""}">`'), ["ok ? cls : \"\""]);
  assert.deepEqual(flagged('`<a title="${x ? `n ${y}` : ""}">`'), ['x ? `n ${y}` : ""'], "nested template inside an attribute");
  assert.deepEqual(flagged("`<a data-focus-after='[data-id=\"${r.id}\"]'>`"), ["r.id"], "selector inside an attribute is still markup");
  assert.deepEqual(flagged('q(`[data-field="${f.name}"]`); const re = /["\']/g; `<b data-a="${esc(z)}">`'), [], "querySelector strings and regex literals are skipped");
  assert.deepEqual(flagged('api(`/api/x?id=${encodeURIComponent(id)}&n=${n}`)'), [], "URL query strings are not attributes");
});

test("every ${...} inside an HTML attribute in public/*.js is escaped or provably safe", () => {
  const hits = JS_FILES.flatMap(f => scan(read(f), f));
  assert.ok(hits.length > 100, `scanner found ${hits.length} attribute interpolations; expected the full set`);
  const bad = hits.filter(h => h.unquoted || !isSafe(h.expr));
  assert.deepEqual(bad.map(fmt), [], "wrap these in esc(...)");
});

test("public HTML pages build no markup from data", () => {
  for (const f of fs.readdirSync(PUBLIC).filter(x => x.endsWith(".html"))) {
    const html = read(f);
    assert.ok(!/\$\{|innerHTML|document\.write|\son[a-z]+\s*=/i.test(html), `${f} has no inline script sinks or handlers`);
    const holes = html.match(/\{\{\w+\}\}/g) || [];
    for (const h of holes) assert.ok(["{{APP_NAME}}", "{{APP_WORDMARK}}", "{{PUBLIC_URL}}", "{{DEMO_FOOTER}}", "{{SAMPLE_BADGE}}", "{{SAMPLE_FOOTNOTE}}", "{{LOGIN_SAMPLE_NOTE}}", "{{LOGIN_NOTICE}}", "{{FOOTER_DATA_NOTE}}"].includes(h), `${f}: ${h} is filled (escaped) by src/pages.ts`);
  }
});

// ---------- App.esc from core.js ----------
const loadEsc = (): ((s: unknown) => string) => {
  const window: Record<string, any> = {};
  const storage = { getItem: () => null, setItem: () => undefined };
  vm.runInNewContext(read("core.js"), { window, document: {}, localStorage: storage, matchMedia: () => ({ matches: false }) }, { filename: "core.js" });
  assert.equal(typeof window.App.esc, "function");
  return window.App.esc;
};
const esc = loadEsc();
const unesc = (s: string) => s.replace(/&(quot|#39|lt|gt|amp);/g, (_, e) => ({ quot: '"', "#39": "'", lt: "<", gt: ">", amp: "&" } as Record<string, string>)[e]);
const attrsOf = (tag: string) => Array.from(tag.matchAll(/\s([^\s=>]+)(?:="([^"]*)"|='([^']*)')?/g), m => [m[1], unesc(m[2] ?? m[3] ?? "")] as const);

test("App.esc escapes & < > \" ' and handles null, undefined and numbers", () => {
  assert.equal(esc(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
  assert.equal(esc(`<img src=x onerror="alert('x')">`), "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;");
  assert.equal(esc("&amp;"), "&amp;amp;", "already-escaped text is escaped again, not passed through");
  assert.equal(esc("plain text 123"), "plain text 123");
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(0), "0");
  assert.equal(esc(42), "42");
  assert.equal(esc(-1.5), "-1.5");
  assert.equal(esc(false), "false");
});

test("regression: a hostile partner id cannot add attributes to the pursuit team chip", () => {
  const hostile = `x" data-action="user-patch" data-patch='{"role":"Admin"}' data-id="2`;
  const chip = (id: string) => `<button type="button" class="chip link-btn" data-action="open-partner" data-id="${id}">`;

  const unsafe = attrsOf(chip(hostile));
  assert.ok(unsafe.some(([k]) => k === "data-patch"), "sanity: unescaped, the id injects data-patch");

  const out = esc(hostile);
  assert.ok(!out.includes('"') && !out.includes("'"), "no raw quote survives esc()");
  const attrs = attrsOf(chip(out));
  assert.deepEqual(attrs.map(([k]) => k), ["type", "class", "data-action", "data-id"]);
  assert.equal(Object.fromEntries(attrs)["data-action"], "open-partner");
  assert.equal(Object.fromEntries(attrs)["data-id"], hostile, "the id round-trips as plain data");
});

test("privileged click actions only run from the elements the app renders for them", () => {
  const client = read("client.js");
  assert.match(client, /Object\.prototype\.hasOwnProperty\.call\(actions, a\)/, "dispatch ignores inherited names like constructor");
  const userPatch = client.slice(client.indexOf('actions["user-patch"]'), client.indexOf('actions["reset-password"]'));
  assert.match(userPatch, /el\.closest\("#user-results"\)/, "user-patch only from the Settings users table");
  assert.match(userPatch, /USER_PATCH_KEYS/, "data-patch keys are limited to what the table renders");
  const reset = client.slice(client.indexOf('actions["reset-password"]'), client.indexOf("function showTempPassword"));
  assert.match(reset, /el\.closest\("#user-results"\)/, "reset-password only from the Settings users table");
  const partnerStatus = client.slice(client.indexOf('actions["partner-status"]'), client.indexOf('actions["open-partner"]'));
  assert.match(partnerStatus, /PARTNER_STATUS/, "partner-status only sets the two fields its buttons render");
});
