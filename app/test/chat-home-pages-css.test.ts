// Static checks for the Chat Home per-page layer (public/chat-home-pages.css, CHAT_HOME_ENABLED only).
// The sheet is pure CSS: these tests keep it scoped, anchored to real markup, theme-complete, non-destructive
// (never hides or re-wires a control, never touches scroll/sticky containers) and free of sideways overflow.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const cssPath = path.join(PUBLIC, "chat-home-pages.css");
const css = fs.readFileSync(cssPath, "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");
const body = stripComments(css);

type Rule = { selector: string; decls: string; media: string[] };

/** Flat list of style rules (selector + declarations), descending into @media / @supports blocks. */
function parseRules(src: string): Rule[] {
  const s = stripComments(src);
  const rules: Rule[] = [];
  const media: string[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (i >= s.length) break;
    if (s[i] === "}") { media.pop(); i++; continue; }
    const start = i;
    while (i < s.length && s[i] !== "{" && s[i] !== "}") i++;
    if (s[i] !== "{") break;
    const prelude = s.slice(start, i).trim();
    i++;
    if (/^@(media|supports|container|layer)\b/i.test(prelude)) { media.push(prelude); continue; }
    let depth = 1;
    const declStart = i;
    while (i < s.length && depth) { if (s[i] === "{") depth++; else if (s[i] === "}") depth--; i++; }
    if (prelude.startsWith("@")) continue;
    rules.push({ selector: prelude, decls: s.slice(declStart, i - 1), media: media.slice() });
  }
  return rules;
}

/** Splits a selector list on top-level commas (commas inside :is()/:not()/:has() stay put). */
function splitSelectors(sel: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of sel) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const rules = parseRules(css);
const selectors = rules.flatMap(r => splitSelectors(r.selector));

// Markup sources: every public script and HTML page plus the server page builder (it injects the footer note).
// The stylesheets themselves are NOT sources, so a class that only exists in CSS cannot validate itself.
const markup = [
  ...fs.readdirSync(PUBLIC).filter(f => f.endsWith(".js") || f.endsWith(".html")).map(read),
  fs.readFileSync(path.join(APP_ROOT, "src", "pages.ts"), "utf8"),
].join("\n");
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("size sanity: substantive, under 64KB, braces balanced, no stray at-rules", () => {
  const bytes = Buffer.byteLength(css, "utf8");
  assert.ok(bytes > 10_000, `expected a substantive page layer, got ${bytes} bytes`);
  assert.ok(bytes < 64 * 1024, `page layer must stay under 64KB, got ${bytes}`);
  let depth = 0;
  for (const ch of body) { if (ch === "{") depth++; else if (ch === "}") depth--; assert.ok(depth >= 0, "unbalanced braces"); }
  assert.equal(depth, 0, "braces must be balanced");
  assert.ok(rules.length > 150, `expected many page rules, got ${rules.length}`);
  // @media, plus queries against the existing `view` container styles.css declares on #view (never a new container).
  for (const m of body.matchAll(/@([a-z-]+)/g)) assert.ok(["media", "container"].includes(m[1]!), `unexpected at-rule @${m[1]}`);
  for (const m of body.matchAll(/@container\s+([\w-]+)/g)) assert.equal(m[1], "view", "only the existing view container is queried");
});

test("every selector (each part of every list, inside media blocks too) is scoped under body.chat-shell", () => {
  const bad = selectors.filter(s => !/^(html\[data-theme="dark"\] )?body\.chat-shell(?=[\s.:#[]|$)/.test(s));
  assert.deepEqual(bad, [], "every selector must start with body.chat-shell or html[data-theme=\"dark\"] body.chat-shell");
  assert.ok(selectors.every(s => !/^:root|^html(?!\[data-theme="dark"\] body\.chat-shell)/.test(s)), "no unscoped root selectors");
});

test("every class in a selector is emitted by real markup (public JS/HTML or the server page builder)", () => {
  const classes = new Set<string>();
  for (const s of selectors) for (const m of s.matchAll(/\.([a-zA-Z_][\w-]*)/g)) classes.add(m[1]!);
  // Classes the scripts build from a template, e.g. `ai-msg-${m.role}` or `rm-tone-${tone}`.
  const templated = [...markup.matchAll(/([a-z][\w-]*-)\$\{/g)].map(m => m[1]!);
  const missing = [...classes].filter(c => {
    if (new RegExp(`(^|[^\\w-])${reEsc(c)}(?![\\w-])`).test(markup)) return false;
    return !templated.some(p => c.startsWith(p) && c.length > p.length);
  });
  assert.deepEqual(missing, [], `selectors name classes no markup emits:\n${missing.join("\n")}`);
});

test("every #id in a selector exists in the markup", () => {
  const ids = new Set<string>();
  for (const s of selectors) for (const m of s.replace(/\[[^\]]*\]/g, "").matchAll(/#([a-zA-Z_][\w-]*)/g)) ids.add(m[1]!);
  const missing = [...ids].filter(id => !new RegExp(`id\\s*=\\s*\\\\?["'\`]${reEsc(id)}["'\`\\\\]|\\.id\\s*=\\s*["']${reEsc(id)}["']`).test(markup));
  assert.deepEqual(missing, [], `unknown ids: ${missing.join(", ")}`);
});

test("never hides, disables or re-wires anything: no display:none, visibility:hidden, pointer-events:none, content swaps", () => {
  for (const r of rules) {
    assert.doesNotMatch(r.decls, /display\s*:\s*none/i, `display:none in ${r.selector}`);
    assert.doesNotMatch(r.decls, /visibility\s*:\s*hidden/i, `visibility:hidden in ${r.selector}`);
    assert.doesNotMatch(r.decls, /pointer-events\s*:\s*none/i, `pointer-events:none in ${r.selector}`);
    assert.doesNotMatch(r.decls, /(^|;)\s*content\s*:/i, `content: in ${r.selector}`);
    assert.doesNotMatch(r.decls, /(^|[;\s])(opacity\s*:\s*0(\.0*)?\s*(;|$)|clip\s*:|clip-path\s*:)/i, `invisible control in ${r.selector}`);
  }
});

test("scroll and sticky containers are untouched: no position or overflow declarations at all", () => {
  for (const r of rules) {
    assert.doesNotMatch(r.decls, /(^|[;\s])position\s*:/i, `position set in ${r.selector}`);
    assert.doesNotMatch(r.decls, /(^|[;\s])overflow(-[xy])?\s*:/i, `overflow set in ${r.selector}`);
    assert.doesNotMatch(r.decls, /(^|[;\s])(top|max-height|container(-type|-name)?)\s*:/i, `sticky/scroll geometry set in ${r.selector}`);
  }
});

test("!important only inside the reduced-motion block", () => {
  for (const r of rules) {
    if (!/!important/.test(r.decls)) continue;
    assert.ok(r.media.some(m => /prefers-reduced-motion:\s*reduce/.test(m)), `!important outside reduced motion: ${r.selector}`);
    assert.match(r.decls, /^\s*transition\s*:\s*none\s*!important;?\s*$/, "only `transition: none !important` is allowed");
  }
});

test("reduced motion: every selector that adds a transition is switched off under prefers-reduced-motion", () => {
  const withTransition = rules.filter(r => /(^|[;\s])transition\s*:\s*(?!none)/.test(r.decls)).flatMap(r => splitSelectors(r.selector));
  assert.ok(withTransition.length > 0);
  const rm = rules.filter(r => r.media.some(m => /prefers-reduced-motion:\s*reduce/.test(m)) && /transition\s*:\s*none/.test(r.decls));
  assert.equal(rm.length, 1, "one reduced-motion block");
  const covered = rm[0]!.selector;
  const STATES = new Set(["today", "outside", "selected", "has-overdue", "cal-qa", "cal-fu", "overdue", "clickable-card", "prio-high", "is-active"]);
  for (const s of withTransition) {
    const classes = [...s.matchAll(/\.([\w-]+)/g)].map(m => m[1]!).filter(c => c !== "chat-shell" && !STATES.has(c));
    const last = classes[classes.length - 1]!;
    assert.ok(new RegExp(`\\.${reEsc(last)}(?![\\w-])`).test(covered), `reduced motion does not cover "${s}" (looked for .${last})`);
  }
});

test("no sideways overflow at 360px: no fixed widths or grid tracks over 360px on page containers", () => {
  for (const r of rules) {
    for (const m of r.decls.matchAll(/(^|[;\s])(width|min-width|flex-basis|grid-template-columns|grid-auto-columns|flex)\s*:\s*([^;]+)/gi)) {
      const prop = m[2]!.toLowerCase(), val = m[3]!;
      // Anything wrapped in min() can always shrink; px values in calc() with % are relative.
      const bare = val.replace(/min\([^()]*(\([^()]*\))?[^()]*\)/g, "").replace(/calc\([^()]*(\([^()]*\))?[^()]*\)/g, "");
      for (const px of bare.matchAll(/(\d+(?:\.\d+)?)px/g)) {
        const n = Number(px[1]);
        // A minmax() floor above 360px, or any fixed width above 360px, would push a 360px screen sideways.
        assert.ok(n <= 360, `${prop}: ${val} in ${r.selector} can overflow a 360px screen`);
      }
      if (/grid-template-columns/.test(prop) && /repeat\(\s*auto-(fill|fit)/.test(val)) {
        assert.match(val, /minmax\(\s*min\(/, `${r.selector}: auto-fill/auto-fit tracks must use minmax(min(Npx, 100%), 1fr)`);
      }
    }
  }
  // Page containers are capped, never fixed.
  assert.match(body, /body\.chat-shell #view \{[^}]*width: 100%;[^}]*max-width: var\(--pg-max\);/);
});

// ---------- tokens ----------
const SOURCES = ["styles.css", "chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css"];
type Defs = { light: Map<string, string>; dark: Set<string> };
function tokenDefs(): Defs {
  const light = new Map<string, string>(), dark = new Set<string>();
  for (const f of SOURCES) {
    for (const r of parseRules(read(f))) {
      if (r.media.some(m => /print/.test(m))) continue;
      const isDark = /data-theme="dark"/.test(r.selector);
      for (const m of r.decls.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) {
        if (isDark) dark.add(m[1]!);
        else if (!light.has(m[1]!)) light.set(m[1]!, m[2]!.trim());
      }
    }
  }
  return { light, dark };
}

test("every var() token used is defined (stylesheets, or inline style tokens set by the scripts)", () => {
  const { light, dark } = tokenDefs();
  const inline = new Set([...markup.matchAll(/(--[a-z][\w-]*)\s*:/g)].map(m => m[1]!));
  const used = new Set([...body.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]!));
  const missing = [...used].filter(t => !light.has(t) && !dark.has(t) && !inline.has(t));
  assert.deepEqual(missing, [], `undefined tokens: ${missing.join(", ")}`);
});

test("light/dark parity: every literal-color token used has a dark value, and the file itself has no color literals", () => {
  const { light, dark } = tokenDefs();
  const used = new Set([...body.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]!));
  const lightOnly = [...used].filter(t => {
    const v = light.get(t);
    return v && /#[0-9a-f]{3,8}\b|rgba?\(/i.test(v) && !dark.has(t);
  });
  assert.deepEqual(lightOnly, [], `tokens with a light-only color value: ${lightOnly.join(", ")}`);
  for (const r of rules) {
    assert.doesNotMatch(r.decls, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `color literal in ${r.selector}; use a token`);
    assert.doesNotMatch(r.decls, /\b(white|black)\b/i, `named color in ${r.selector}; use a token`);
  }
  // The page tokens this file adds are set for both themes.
  for (const t of ["--pg-col-bg", "--pg-tint", "--pg-tint-strong"]) {
    assert.match(body, new RegExp(`body\\.chat-shell \\{[^}]*${t}:`), `${t} light value`);
    assert.match(body, new RegExp(`html\\[data-theme="dark"\\] body\\.chat-shell \\{[^}]*${t}:`), `${t} dark value`);
  }
});

test("every dark-theme selector is paired with its light selector in the same rule (no dark-only styling)", () => {
  for (const r of rules) {
    const parts = splitSelectors(r.selector);
    for (const p of parts) {
      if (!p.startsWith('html[data-theme="dark"] ')) continue;
      if (p === 'html[data-theme="dark"] body.chat-shell') continue; // token block
      const light = p.replace('html[data-theme="dark"] ', "");
      assert.ok(parts.includes(light), `dark selector without its light pair: ${p}`);
    }
  }
});

test("does not restate shared component chrome owned by chat-home-ui.css", () => {
  // Plain component selectors (no page context) are R2a's; this layer only adds page context.
  const owned = [".btn", ".btn.ghost", ".icon-btn", ".card", ".tile", ".badge", ".tag", ".chip", ".fchip", ".seg button", ".menu", ".modal-card", ".toast", ".empty", ".table-wrap", ".view-tabs [role=\"tab\"]", ".set-tabs a[aria-current=\"page\"]"];
  for (const s of selectors) {
    const tail = s.replace(/^html\[data-theme="dark"\] /, "").replace(/^body\.chat-shell /, "");
    assert.ok(!owned.includes(tail), `restates shared component ${tail}`);
  }
});

test("page anchors: centered column, gutters, header rhythm, board, cards, calendar, roadmap, settings, drawer", () => {
  assert.match(body, /--pg-max: 1280px;/);
  assert.match(body, /--pg-gutter: 32px;/);
  assert.match(body, /@media \(max-width: 1180px\) \{ body\.chat-shell \{ --pg-gutter: 24px; \} \}/);
  assert.match(body, /@media \(max-width: 560px\) \{ body\.chat-shell \{ --pg-gutter: 16px;/);
  assert.match(body, /body\.chat-shell #view \{[^}]*margin-inline: auto;[^}]*padding: 24px var\(--pg-gutter\) 48px;/);
  assert.match(body, /body\.chat-shell \.page-head \{ margin-bottom: var\(--pg-section\); \}/);
  assert.match(body, /body\.chat-shell \.tiles > \.tile \.value \{[^}]*font-size: 30px;/);
  assert.match(body, /body\.chat-shell \.pcard \{[^}]*border-radius: 14px;/);
  assert.match(body, /body\.chat-shell \.board \.col,\s*body\.chat-shell \.rm-board \.col \{[^}]*border-radius: 16px;/);
  assert.match(body, /body\.chat-shell \.col-head \.n,/);
  assert.match(body, /body\.chat-shell \.board \.col\.drop-ok,/);
  assert.match(body, /body\.chat-shell \.cal-day\.today \.cal-day-num,[^{]*\{[^}]*background: var\(--ch-accent\);/);
  assert.match(body, /body\.chat-shell \.rm-track \.rm-bar,[^{]*\{[^}]*border-radius: var\(--ui-radius-pill\);/);
  assert.match(body, /body\.chat-shell \.clients-grid \{[^}]*minmax\(min\(300px, 100%\), 1fr\)/);
  assert.match(body, /body\.chat-shell \.set-sec \{/);
  assert.match(body, /body\.chat-shell \.ai-drawer \{/);
  // The chat landing and thread keep their own box.
  assert.match(body, /body\.chat-shell #view:has\(> :is\(\.ch-home, \.ch-chat-wrap\)\) \{\s*max-width: none;/);
});

test("shared page layer names no product", () => {
  assert.doesNotMatch(css, /Phasewick/i);
  assert.doesNotMatch(css, /IQ\s*Sig/i);
});
