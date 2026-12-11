// Chat Home R5 (CHAT_HOME_ENABLED only): CSS fixes from the Cursor review, checked through a tiny cascade engine
// rather than by grepping single rules. styles.css + the four chat-home stylesheets are parsed in page load order
// (pages.ts renderPage), top-level rules only (@media / @container / @supports blocks are skipped — none of the rules
// under test live in them). For an element path we pick the winning declaration by !important, specificity, then
// source order, and resolve var() through inherited custom properties. Then WCAG contrast is computed on the result.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const LOAD_ORDER = ["styles.css", "chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css"];

// ---------------- parse ----------------

interface Decl { prop: string; value: string; important: boolean }
interface Rule { selectors: string[]; decls: Decl[]; order: number; file: string }

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = "", cur = "";
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && ch === sep) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}

function parseCss(src: string, file: string, start: number): Rule[] {
  const css = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  let i = 0, order = start;
  const skipBlock = (from: number) => {
    let depth = 0;
    for (let k = from; k < css.length; k++) {
      if (css[k] === "{") depth++;
      else if (css[k] === "}") { depth--; if (depth === 0) return k + 1; }
    }
    return css.length;
  };
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    if (prelude.startsWith("@")) { i = skipBlock(open); continue; }
    const close = skipBlock(open);
    const body = css.slice(open + 1, close - 1);
    const decls = splitTop(body, ";").map(d => {
      const c = d.indexOf(":");
      if (c < 0) return null;
      let value = d.slice(c + 1).trim();
      const important = /!important\s*$/.test(value);
      value = value.replace(/!important\s*$/, "").trim();
      return { prop: d.slice(0, c).trim(), value, important };
    }).filter((d): d is Decl => !!d);
    rules.push({ selectors: splitTop(prelude, ","), decls, order: order++, file });
    i = close;
  }
  return rules;
}

const RULES: Rule[] = (() => {
  const all: Rule[] = [];
  for (const f of LOAD_ORDER) all.push(...parseCss(read(f), f, all.length));
  return all;
})();

// ---------------- match + specificity ----------------

interface Node { tag: string; id?: string; classes?: string[]; attrs?: Record<string, string>; hover?: boolean }
type Spec = [number, number, number];
const add = (a: Spec, b: Spec): Spec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cmp = (a: Spec, b: Spec) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// Returns the specificity if the compound matches, else null.
function matchCompound(n: Node, c: string, isRoot: boolean): Spec | null {
  const re = /^([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]|::?([\w-]+)(?:\(((?:[^()]|\([^()]*\))*)\))?/y;
  let i = 0;
  let spec: Spec = [0, 0, 0];
  while (i < c.length) {
    re.lastIndex = i;
    const m = re.exec(c);
    if (!m) return null; // unsupported syntax: treat as not matching
    i = re.lastIndex;
    if (m[1]) {
      if (m[1] !== "*") { if (n.tag !== m[1].toLowerCase()) return null; spec = add(spec, [0, 0, 1]); }
    } else if (m[2]) {
      if (n.id !== m[2]) return null; spec = add(spec, [1, 0, 0]);
    } else if (m[3]) {
      if (!(n.classes || []).includes(m[3])) return null; spec = add(spec, [0, 1, 0]);
    } else if (m[4]) {
      const v = (n.attrs || {})[m[4]];
      if (v === undefined) return null;
      const want = m[6] ?? m[7] ?? m[8];
      if (m[5] === "=" && v !== want) return null;
      if (m[5] && m[5] !== "=") return null;
      spec = add(spec, [0, 1, 0]);
    } else if (m[9]) {
      const name = m[9];
      if (c.slice(re.lastIndex - m[0].length).startsWith("::")) return null; // pseudo-element
      if (name === "hover") { if (!n.hover) return null; spec = add(spec, [0, 1, 0]); }
      else if (name === "root") { if (!isRoot) return null; spec = add(spec, [0, 1, 0]); }
      else if (name === "not") {
        const parts = splitTop(m[10] || "", ",");
        let best: Spec = [0, 0, 0];
        for (const p of parts) {
          const s = matchCompound(n, p, isRoot);
          if (s) return null;
          const ps = specOfCompound(p);
          if (cmp(ps, best) > 0) best = ps;
        }
        spec = add(spec, best);
      } else return null; // :focus-visible, :disabled, :is(), ... — state not modelled
    }
  }
  return spec;
}
function specOfCompound(c: string): Spec {
  const ids = (c.match(/#[\w-]+/g) || []).length;
  const cls = (c.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
  const types = (c.replace(/\[[^\]]*\]|\([^)]*\)/g, "").match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) || []).length;
  return [ids, cls, types];
}

// chain[0] = html ... chain[last] = the element. Returns specificity or null.
function matchSelector(chain: Node[], sel: string): Spec | null {
  if (/[+~]/.test(sel.replace(/\([^)]*\)|\[[^\]]*\]/g, ""))) return null;
  const parts = sel.replace(/\s*>\s*/g, " ").split(/\s+/).filter(Boolean);
  const last = chain.length - 1;
  let spec = matchCompound(chain[last], parts[parts.length - 1], last === 0);
  if (!spec) return null;
  let k = last - 1;
  for (let p = parts.length - 2; p >= 0; p--) {
    let s: Spec | null = null;
    while (k >= 0 && !(s = matchCompound(chain[k], parts[p], k === 0))) k--;
    if (k < 0 || !s) return null;
    spec = add(spec, s);
    k--;
  }
  return spec;
}

interface Winner { value: string; rule: Rule; selector: string; spec: Spec; important: boolean }
function winning(chain: Node[], prop: string): Winner | null {
  let best: Winner | null = null;
  for (const r of RULES) {
    const decl = [...r.decls].reverse().find(d => d.prop === prop || (prop === "background-color" && d.prop === "background"));
    if (!decl) continue;
    for (const sel of r.selectors) {
      const spec = matchSelector(chain, sel);
      if (!spec) continue;
      const cand: Winner = { value: decl.value, rule: r, selector: sel, spec, important: decl.important };
      if (!best || (cand.important !== best.important ? cand.important : cmp(spec, best.spec) > 0 || (cmp(spec, best.spec) === 0 && r.order >= best.rule.order))) best = cand;
    }
  }
  return best;
}

// Custom properties inherit: look on the element, then up the chain.
function customProp(chain: Node[], name: string): string | undefined {
  for (let i = chain.length; i > 0; i--) {
    const w = winning(chain.slice(0, i), name);
    if (w) return resolveVars(chain.slice(0, i), w.value);
  }
  return undefined;
}
function resolveVars(chain: Node[], v: string): string {
  let out = v;
  for (let guard = 0; guard < 10 && /var\(/.test(out); guard++) {
    out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/, (_m, n: string, fb?: string) => customProp(chain, n) ?? (fb ?? "").trim());
  }
  return out.trim();
}
function computed(chain: Node[], prop: string): { value: string; w: Winner } {
  const w = winning(chain, prop);
  assert.ok(w, `no rule sets ${prop}`);
  let value = resolveVars(chain, w!.value);
  if (prop === "background-color") value = value.split(/\s+/)[0];
  return { value: value.toLowerCase(), w: w! };
}

// ---------------- WCAG ----------------

function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const hex = (h: string) => (h === "#fff" ? "#ffffff" : h);
  assert.match(hex(a), /^#[0-9a-f]{6}$/, `not a hex color: ${a}`);
  assert.match(hex(b), /^#[0-9a-f]{6}$/, `not a hex color: ${b}`);
  const [x, y] = [lum(hex(a)), lum(hex(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// ---------------- element paths ----------------

const root = (theme: "dark" | "light"): Node => ({ tag: "html", attrs: { "data-theme": theme } });
const shellPath = (theme: "dark" | "light"): Node[] => [
  root(theme),
  { tag: "body", classes: ["chat-shell"] },
  { tag: "div", id: "shell", classes: ["shell"] },
  { tag: "div", classes: ["main"] }
];
const createBtn = (theme: "dark" | "light", state: "rest" | "hover" | "open"): Node[] => [
  ...shellPath(theme),
  { tag: "div", id: "qc-wrap", classes: ["menu-wrap", "ch-qc-float"] },
  { tag: "button", id: "qc-btn", classes: ["top-create"], attrs: { type: "button", "aria-haspopup": "menu", "aria-expanded": state === "open" ? "true" : "false" }, hover: state === "hover" }
];
const thread = (theme: "dark" | "light"): Node[] => [
  ...shellPath(theme),
  { tag: "main", id: "view" },
  { tag: "div", classes: ["ch-msg", "ch-msg-assistant"] }
];
const cite = (theme: "dark" | "light", hover: boolean): Node[] => [...thread(theme), { tag: "p" }, { tag: "button", classes: ["ch-cite"], attrs: { type: "button" }, hover }];
const srcNum = (theme: "dark" | "light"): Node[] => [...thread(theme), { tag: "a", classes: ["ch-source-chip"], attrs: { href: "#/x" } }, { tag: "span", classes: ["ch-src-num"] }];
const accountMenu = (theme: "dark" | "light"): Node[] => [
  root(theme), { tag: "body", classes: ["chat-shell"] }, { tag: "div", id: "shell", classes: ["shell"] },
  { tag: "nav", id: "rail", classes: ["rail"] }, { tag: "div", id: "ch-account-foot", classes: ["ch-account-foot"] },
  { tag: "div", id: "ch-account-menu", classes: ["ch-account-menu"], attrs: { role: "dialog" } }
];
const usageNote = (theme: "dark" | "light"): Node[] => [...accountMenu(theme), { tag: "div", id: "ch-usage", classes: ["ch-usage"] }, { tag: "p", id: "ch-usage-note", classes: ["ch-usage-note"] }];

// ---------------- engine self-check ----------------

test("cascade engine sanity: ID beats classes, later wins ties, !important wins, :not adds its argument's specificity", () => {
  assert.deepEqual(matchSelector(createBtn("dark", "rest"), "body.chat-shell #qc-wrap.ch-qc-float .top-create"), [1, 3, 1]);
  assert.deepEqual(matchSelector(createBtn("dark", "rest"), 'html[data-theme="dark"] body.chat-shell #qc-wrap.ch-qc-float .top-create'), [1, 4, 2]);
  assert.deepEqual(matchSelector(createBtn("dark", "hover"), 'html[data-theme="dark"] body.chat-shell .top-create:hover'), [0, 4, 2]);
  assert.equal(matchSelector(createBtn("dark", "rest"), "body.chat-shell .top-create:hover"), null);
  assert.equal(matchSelector(createBtn("light", "rest"), '[data-theme="dark"] .top-create'), null);
  assert.deepEqual(matchSelector(createBtn("dark", "rest"), ".top-create:not(.ghost)"), [0, 2, 0]);
  assert.ok(RULES.length > 500, "all five stylesheets parsed");
});

// ---------------- #2 dark Create ----------------

test("R5 #2: dark Create keeps the AA teal fill (#0b7a87 / #096a75 + white) resting, hover and open — the ID-qualified dark rule wins", () => {
  for (const state of ["rest", "hover", "open"] as const) {
    const chain = createBtn("dark", state);
    const bg = computed(chain, "background-color");
    const fg = computed(chain, "color");
    assert.match(bg.w.selector, /^html\[data-theme="dark"\] body\.chat-shell #qc-wrap\.ch-qc-float \.top-create/, `${state}: winner ${bg.w.selector} (${bg.w.rule.file})`);
    assert.equal(bg.value, state === "rest" ? "#0b7a87" : "#096a75", state);
    assert.equal(fg.value, "#ffffff", state);
    assert.ok(contrast(fg.value, bg.value) >= 4.5, `${state}: ${contrast(fg.value, bg.value).toFixed(2)}:1`);
  }
});

test("R5 #2/#3 regression proof: without the R5 dark rules the engine reproduces the review's ~2.3:1 failures", () => {
  const removed = RULES.filter(r => r.file === "chat-home-dark.css" && r.selectors.some(s => /#qc-wrap\.ch-qc-float \.top-create|\.ch-cite:hover|\.ch-src-num/.test(s)));
  assert.ok(removed.length >= 3);
  const saved = RULES.slice();
  try {
    RULES.splice(0, RULES.length, ...saved.filter(r => !removed.includes(r)));
    const create = createBtn("dark", "rest");
    const bg = computed(create, "background-color");
    assert.match(bg.w.selector, /^body\.chat-shell #qc-wrap\.ch-qc-float \.top-create$/, "light ID rule beats the class-only dark rule");
    assert.equal(bg.value, "#4db6c2");
    assert.ok(contrast("#ffffff", bg.value) < 3);
    assert.equal(computed(srcNum("dark"), "background-color").value, "#4db6c2");
    assert.equal(computed(cite("dark", true), "background-color").value, "#4db6c2");
  } finally {
    RULES.splice(0, RULES.length, ...saved);
  }
});

test("R5 #2: light Create is unchanged (white on #035d68 / #024a53 from the light #qc-wrap rule)", () => {
  for (const state of ["rest", "hover", "open"] as const) {
    const chain = createBtn("light", state);
    const bg = computed(chain, "background-color");
    assert.match(bg.w.selector, /^body\.chat-shell #qc-wrap\.ch-qc-float \.top-create/, bg.w.selector);
    assert.equal(bg.value, state === "rest" ? "#035d68" : "#024a53");
    assert.equal(computed(chain, "color").value, "#fff");
    assert.ok(contrast("#ffffff", bg.value) >= 4.5);
  }
});

// ---------------- #3 cite + source number ----------------

test("R5 #3: dark citation hover + source-number badges are white on #0b7a87 (≥4.5:1); light keeps white on #035d68", () => {
  for (const chain of [cite("dark", true), srcNum("dark")]) {
    const bg = computed(chain, "background-color"), fg = computed(chain, "color");
    assert.equal(bg.value, "#0b7a87", bg.w.selector);
    assert.equal(fg.value, "#ffffff");
    assert.ok(contrast(fg.value, bg.value) >= 4.5);
  }
  for (const chain of [cite("light", true), srcNum("light")]) {
    const bg = computed(chain, "background-color"), fg = computed(chain, "color");
    assert.equal(bg.value, "#035d68", bg.w.selector);
    assert.equal(fg.value, "#fff");
    assert.ok(contrast("#ffffff", bg.value) >= 4.5);
  }
  // resting cite chip (accent text on soft tint) is untouched by R5
  assert.equal(computed(cite("dark", false), "color").value, "#4db6c2");
});

// ---------------- #9 usage note ----------------

test("R5 #9: near-cap usage note is ≥4.5:1 on the popover surface in both themes (no undefined --warn-ink fallback)", () => {
  for (const theme of ["light", "dark"] as const) {
    const fg = computed(usageNote(theme), "color").value;
    const bg = computed(accountMenu(theme), "background-color").value;
    const ratio = contrast(fg, bg);
    assert.ok(ratio >= 4.5, `${theme}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1`);
  }
  assert.equal(computed(usageNote("dark"), "color").value, "#f0c060");
  assert.doesNotMatch(read("chat-home.css"), /--warn-ink/);
});

// ---------------- #5 search focus ring ----------------

test("R5 #5: sidebar search shows a solid accent ring on focus (≥3:1 vs the sidebar in both themes)", () => {
  const css = read("chat-home.css");
  assert.match(css, /body\.chat-shell #top-search:focus-within \{ box-shadow: inset 0 0 0 2px var\(--ch-accent\); \}/);
  // the later R5 rule must not be overridden by the earlier soft-wash :focus-within rule's box-shadow
  const ring = css.indexOf("body.chat-shell #top-search:focus-within { box-shadow");
  const wash = css.indexOf("body.chat-shell #top-search:hover, body.chat-shell #top-search:focus-within");
  assert.ok(wash >= 0 && ring > wash);
  const rail = (theme: "dark" | "light"): Node[] => [root(theme), { tag: "body", classes: ["chat-shell"] }, { tag: "div", id: "shell", classes: ["shell"] }, { tag: "nav", id: "rail", classes: ["rail"] }];
  for (const theme of ["light", "dark"] as const) {
    const accent = customProp(rail(theme), "--ch-accent")!.toLowerCase();
    const sidebar = computed(rail(theme), "background-color").value;
    assert.ok(contrast(accent, sidebar) >= 3, `${theme}: ${accent} on ${sidebar}`);
  }
});

// ---------------- #12 selection ----------------

test("R5 #12: themed ::selection (teal tint) already exists under body.chat-shell for both themes", () => {
  const dark = read("chat-home-dark.css");
  assert.match(dark, /body\.chat-shell ::selection \{\n  background: color-mix\(in srgb, var\(--primary\) 35%, transparent\);/);
  assert.match(dark, /html\[data-theme="dark"\] body\.chat-shell ::selection \{\n  background: color-mix\(in srgb, var\(--primary\) 45%, transparent\);\n  color: #ffffff;/);
});

// ---------------- #1 static guard ----------------

test("R5 #1: the account popover rule is position:fixed in every rail state and nothing later re-absolutes it", () => {
  const menu = accountMenu("dark");
  assert.equal(computed(menu, "position").value, "fixed");
  const collapsed = menu.map(n => (n.id === "shell" ? { ...n, classes: ["shell", "ch-collapsed"] } : n));
  assert.equal(computed(collapsed, "position").value, "fixed");
});
