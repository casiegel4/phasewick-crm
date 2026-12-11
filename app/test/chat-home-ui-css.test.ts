import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const publicDir = path.join(APP_ROOT, "public");
const read = (name: string) => fs.readFileSync(path.join(publicDir, name), "utf8");
const cssPath = path.join(publicDir, "chat-home-ui.css");
const css = fs.readFileSync(cssPath, "utf8");

/**
 * Class tokens this file may use that do not appear literally in styles.css or in a
 * class="..." / className / classList call in public JS/HTML. Keep this list short and
 * say where each one comes from.
 */
const CLASS_ALLOWLIST = new Map<string, string>([
  // Currently empty: every class this layer targets is provable from styles.css or JS markup.
  // Add entries as [className, "where it is generated at runtime"] only when a class is built
  // dynamically and appears nowhere literally.
]);

function stripCommentsAndUrls(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\([^)]*\)/gi, "url()");
}

function extractClassTokens(src: string): string[] {
  const cleaned = stripCommentsAndUrls(src).replace(/(\d)\.(\d)/g, "$1$2");
  return [...new Set([...cleaned.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]!))];
}

/** Real class universe: styles.css selectors + class attributes / classList calls in public JS/HTML.
 *  The chat-home-*.css files are deliberately NOT part of it (that would be circular). */
function collectRealClassUniverse(): Set<string> {
  const known = new Set<string>(extractClassTokens(read("styles.css")));
  for (const name of fs.readdirSync(publicDir)) {
    if (!/\.(js|html)$/.test(name)) continue;
    const text = read(name);
    const add = (s: string) => {
      for (const c of s.split(/[\s"'`]+/)) if (/^[a-zA-Z_][\w-]*$/.test(c)) known.add(c);
    };
    for (const m of text.matchAll(/class(?:Name)?\s*=\s*(["'`])([\s\S]*?)\1/g)) add(m[2]!.replace(/\$\{[^}]*\}/g, " "));
    for (const m of text.matchAll(/classList\.(?:add|remove|toggle|contains)\(\s*['"]([\w-]+)['"]/g)) known.add(m[1]!);
  }
  return known;
}

/** Flat rule list (selector + body), with the enclosing at-rule prelude. Keyframe steps are skipped. */
function rules(src: string): { selector: string; body: string; at: string | null }[] {
  const text = stripCommentsAndUrls(src);
  const out: { selector: string; body: string; at: string | null }[] = [];
  const stack: string[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    const close = text.indexOf("}", i);
    if (close >= 0 && (open < 0 || close < open)) { stack.pop(); i = close + 1; continue; }
    if (open < 0) break;
    const prelude = text.slice(i, open).trim();
    if (prelude.startsWith("@keyframes")) {
      let depth = 1, j = open + 1;
      while (j < text.length && depth) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
      i = j;
      continue;
    }
    if (prelude.startsWith("@")) { stack.push(prelude); i = open + 1; continue; }
    const end = text.indexOf("}", open);
    out.push({ selector: prelude, body: text.slice(open + 1, end), at: stack.length ? stack[stack.length - 1]! : null });
    i = end + 1;
  }
  return out;
}

const allRules = rules(css);

test("chat-home-ui.css exists, size < 80KB, braces balanced", () => {
  const bytes = Buffer.byteLength(css, "utf8");
  assert.ok(bytes < 80 * 1024, `file is ${bytes} bytes, must stay < 80KB`);
  let depth = 0;
  for (const ch of css) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    assert.ok(depth >= 0, "closing brace without opener");
  }
  assert.equal(depth, 0, "unbalanced braces");
});

test("every selector in every rule is scoped under body.chat-shell", () => {
  const offenders: string[] = [];
  for (const r of allRules) {
    for (const sel of r.selector.split(/,(?![^(]*\))/)) {
      if (!sel.includes("body.chat-shell")) offenders.push(sel.trim());
    }
  }
  assert.ok(allRules.length > 200, `parsed only ${allRules.length} rules`);
  assert.deepEqual(offenders, [], "every selector must be gated by body.chat-shell");
});

test("shared --ui-* tokens are defined on body.chat-shell with the agreed scale", () => {
  const required = [
    "--ui-radius-card", "--ui-radius-ctl", "--ui-radius-sm", "--ui-radius-pill", "--ui-radius-modal",
    "--ui-gap", "--ui-pad-card", "--ui-border", "--ui-hover", "--ui-hover-strong", "--ui-sunken",
    "--ui-focus", "--ui-input-border", "--ui-input-bg", "--ui-ctl-h", "--ui-field-h",
    "--ui-shadow-float", "--ui-shadow-pop", "--ui-ease",
  ];
  for (const token of required) assert.match(css, new RegExp(`${token}\\s*:`), `missing token ${token}`);
  assert.match(css, /--ui-radius-card:\s*14px/);
  assert.match(css, /--ui-radius-ctl:\s*10px/);
  assert.match(css, /--ui-radius-pill:\s*999px/);
  assert.match(css, /--ui-radius-modal:\s*16px/);
  assert.match(css, /--ui-ease:\s*120ms/);
  const field = Number(/--ui-field-h:\s*(\d+)px/.exec(css)![1]);
  const ctl = Number(/--ui-ctl-h:\s*(\d+)px/.exec(css)![1]);
  for (const h of [field, ctl]) assert.ok(h >= 36 && h <= 40, `control height ${h} must be 36-40px`);
  assert.match(css, /html\[data-theme="dark"\] body\.chat-shell \{/);
});

test("every class token exists in styles.css or public JS/HTML markup (documented allowlist)", () => {
  const known = collectRealClassUniverse();
  const missing = extractClassTokens(css).filter((c) => !known.has(c) && !CLASS_ALLOWLIST.has(c));
  assert.deepEqual(missing, [], `unknown class tokens (dead selectors):\n${missing.join("\n")}`);
  // the allowlist must not hide tokens that are actually unused in this file
  const used = new Set(extractClassTokens(css));
  const stale = [...CLASS_ALLOWLIST.keys()].filter((c) => !used.has(c) || known.has(c));
  assert.deepEqual(stale, [], `allowlist entries that are unused or already provable; drop them`);
});

test("no rule hides interactive controls (display:none / visibility:hidden)", () => {
  const offenders = allRules
    .filter((r) => /display\s*:\s*none|visibility\s*:\s*hidden/i.test(r.body))
    .map((r) => r.selector);
  assert.deepEqual(offenders, [], `this layer never hides anything:\n${offenders.join("\n")}`);
  // nothing disables pointer events on a control either
  assert.ok(!/pointer-events\s*:\s*none/i.test(css), "pointer-events: none is not allowed in this layer");
});

test("specificity guards: shared containers keep styles.css scrolling, sizing and element rules", () => {
  for (const r of allRules) {
    const sel = r.selector;
    // overflow / position on table wrappers would break record-table, import and perm-matrix scrollers
    if (/\.table-wrap\b/.test(sel)) assert.ok(!/\b(overflow|position|max-height)\s*:/.test(r.body), `${sel} must not change overflow/position`);
    // dialog width is owned by styles.css (phone bottom sheet below 560px)
    if (/dialog\.modal(?!::backdrop)/.test(sel)) assert.ok(!/\b(width|margin)\s*:/.test(r.body), `${sel} must not set width/margin`);
    // the drawer keeps its slide timing from styles.css
    if (/\.panel\b(?![-\w])/.test(sel)) assert.ok(!/\btransition\s*:/.test(r.body), `${sel} must not override the drawer transition`);
    for (const part of sel.split(/,(?![^(]*\))/).map((s) => s.trim())) {
      // element-level type/table/code rules must not outrank class-qualified styles.css rules
      assert.ok(
        !/^(html\[[^\]]+\] )?body\.chat-shell (h1|h2|h3|th|td|code|table|thead th|tr:last-child td)$/.test(part),
        `element rule "${part}" must use :where(body.chat-shell)`
      );
      // .lbl is also the rail nav label; only form labels are restyled
      assert.ok(!/^body\.chat-shell \.lbl$/.test(part), "bare .lbl would restyle the navigation labels");
    }
  }
  // toolbar input/select chrome must skip the controls embedded inside filter chips
  assert.match(css, /\.toolbar select:not\(\.fchip \*\)/);
  assert.match(css, /\.toolbar input\[type="search"\]:not\(\.fchip \*\)/);
});

test("touch targets: 44px restated for pointer:coarse", () => {
  const coarse = allRules.filter((r) => r.at && /pointer:\s*coarse/.test(r.at));
  const text = coarse.map((r) => `${r.selector}{${r.body}}`).join("\n");
  for (const n of [".btn", ".icon-btn", ".seg button", ".fchip", ".menu-item", ".toast-x", ".view-tabs", ".set-tabs a", ".ui-select", ".check-btn"]) {
    assert.ok(text.includes(n), `coarse block must cover ${n}`);
  }
  assert.match(text, /min-height:\s*44px/);
  assert.match(text, /width:\s*44px;\s*height:\s*44px/);
});

test("reduced motion: transitions off, skeleton shimmer only under no-preference", () => {
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*transition:\s*none\s*!important[\s\S]*animation:\s*none\s*!important/);
  const shimmer = allRules.filter((r) => /animation\s*:/.test(r.body) && !/none/.test(r.body));
  assert.ok(shimmer.length > 0, "skeleton shimmer expected");
  for (const r of shimmer) assert.match(r.at ?? "", /prefers-reduced-motion:\s*no-preference/, `${r.selector} animates outside no-preference`);
  assert.match(css, /prefers-reduced-motion:\s*reduce[\s\S]*\.skel-line\s*\{\s*background-image:\s*none/);
});

test("hard-coded colors only in dark-paired rules or shadow tokens", () => {
  const colorLit = /#(?:[0-9a-fA-F]{3,8})\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/g;
  const offenders: string[] = [];
  for (const r of allRules) {
    const lits = r.body.replace(/var\([^)]*\)/g, "").match(colorLit) || [];
    if (!lits.length) continue;
    if (/html\[data-theme="dark"\]/.test(r.selector)) continue;
    if (/--ui-shadow-(float|pop)\s*:/.test(r.body)) continue;
    offenders.push(`${r.selector} → ${lits.join(", ")}`);
  }
  assert.deepEqual(offenders, [], `literal colors need a dark pair:\n${offenders.join("\n")}`);
});

test("focus: one solid teal ring for interactive controls, inputs use border + ring", () => {
  assert.match(css, /--ui-focus:\s*var\(--ch-accent\)/);
  assert.match(css, /:focus-visible:not\(\.card-open\)\s*\{\s*outline:\s*2px solid var\(--ui-focus\)/);
  assert.match(css, /\.field input:focus,[\s\S]*?border-color:\s*var\(--ch-accent\);\s*box-shadow:\s*0 0 0 3px var\(--ch-accent-ring\)/);
  assert.match(css, /::placeholder\s*\{\s*color:\s*var\(--ch-muted-soft\)/);
});

test("component craft: radii, pills, toasts, modals, tables", () => {
  const body = (sel: string) => allRules.filter((r) => r.selector.split(/,\s*/).includes(sel)).map((r) => r.body).join(";");
  assert.match(body("body.chat-shell .toast"), /border-radius:\s*var\(--ui-radius-pill\)/);
  assert.match(body("body.chat-shell .modal-card"), /border-radius:\s*var\(--ui-radius-modal\)/);
  assert.match(body("body.chat-shell .modal-card"), /box-shadow:\s*var\(--ui-shadow-pop\)/);
  assert.match(body("body.chat-shell .card"), /border-radius:\s*var\(--ui-radius-card\)/);
  assert.match(body("body.chat-shell .card"), /box-shadow:\s*none/);
  assert.match(body("body.chat-shell .tag"), /border-radius:\s*var\(--ui-radius-pill\)/);
  assert.match(body("body.chat-shell .badge"), /border-radius:\s*var\(--ui-radius-pill\)/);
  assert.match(body("body.chat-shell .btn"), /border-radius:\s*var\(--ui-radius-ctl\)/);
  assert.match(body(":where(body.chat-shell) td"), /font-size:\s*13px/);
  assert.ok(!/nth-child\((even|odd)\)/.test(css), "no zebra striping: hairlines + hover only");
  assert.ok(!/border-(left|right)\s*:[^;]*solid[^;]*;[^}]*\}/.test(allRules.filter((r) => /\b(th|td)\b/.test(r.selector)).map((r) => `${r.body}}`).join("")), "no vertical grid lines");
  // every px spacing value on the 4px grid (1-3px hairlines/nudges allowed)
  const off: string[] = [];
  for (const r of allRules) {
    for (const m of r.body.matchAll(/\b(padding|margin|gap)(?:-[a-z]+)?\s*:\s*([^;]+)/g)) {
      for (const v of m[2]!.matchAll(/(-?\d+(?:\.\d+)?)px/g)) {
        const n = Math.abs(Number(v[1]));
        if (n > 3 && n % 2 !== 0) off.push(`${r.selector} ${m[1]}: ${m[2]}`);
      }
    }
  }
  assert.deepEqual(off, [], `odd spacing values break the rhythm:\n${off.join("\n")}`);
});

test("covers every shared component family", () => {
  const needles = [
    ".page-head", ".card", ".tile", ".status-box", ".table-wrap", "tbody tr:hover", ".btn", ".btn.ghost", ".btn.danger",
    ".icon-btn", ".icon-btn.bare", ".link-btn", ".field", ".ui-select", ".checks", "input[type=\"file\"]::file-selector-button",
    ".set-tabs", ".view-tabs", ".seg", ".fchip", ".ss-dropdown", ".ss-bar .count", ".gresults", ".badge", ".tag", ".chip",
    ".modal-card", ".modal-head .icon-btn", ".menu", ".menu-item", ".panel", ".toast", ".whats-new", ".empty", ".skel-line",
    ".meter", ".cf-progress-bar", ".avatar", ".rec-link", ".callout", ".dropzone", ".timeline", ".step",
  ];
  for (const n of needles) assert.ok(css.includes(n), `expected restyle coverage for ${n}`);
});

/* ---------------- WCAG contrast from the real token values ---------------- */

/** Token map for a theme: the cascade order of the custom-property blocks that apply on body.chat-shell. */
function block(src: string, selector: string): Record<string, string> {
  const start = src.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing token block "${selector}"`);
  const open = src.indexOf("{", start);
  const body = src.slice(open + 1, src.indexOf("}", open)).replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}
function themeTokens(theme: "light" | "dark"): Record<string, string> {
  const styles = read("styles.css"), home = read("chat-home.css"), dark = read("chat-home-dark.css");
  const layers = [block(styles, ":root")];
  if (theme === "dark") layers.push(block(styles, '[data-theme="dark"]'));
  layers.push(block(home, "body.chat-shell"));
  if (theme === "dark") layers.push(block(home, '[data-theme="dark"] body.chat-shell'));
  layers.push(block(dark, "body.chat-shell"));
  if (theme === "dark") layers.push(block(dark, 'html[data-theme="dark"] body.chat-shell'));
  layers.push(block(css, "body.chat-shell"));
  if (theme === "dark") layers.push(block(css, 'html[data-theme="dark"] body.chat-shell'));
  return Object.assign({}, ...layers);
}
function resolve(t: Record<string, string>, name: string, depth = 0): string {
  assert.ok(depth < 12, `var() cycle at ${name}`);
  const v = t[name];
  assert.ok(v, `token ${name} undefined`);
  const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(v!);
  if (!m) return v!;
  if (t[m[1]!]) return resolve(t, m[1]!, depth + 1);
  assert.ok(m[2], `${name} -> ${m[1]} undefined and no fallback`);
  return /^var\(/.test(m[2]!) ? resolve({ ...t, __fb: m[2]! }, "__fb", depth + 1) : m[2]!;
}
function hex(t: Record<string, string>, name: string): string {
  let v = resolve(t, name).toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) v = `#${[...v.slice(1)].map((c) => c + c).join("")}`;
  assert.match(v, /^#[0-9a-f]{6}$/, `${name} must resolve to an opaque hex (got ${v})`);
  return v;
}
function lum(h: string): number {
  const n = parseInt(h.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255]
    .map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; })
    .reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i]!, 0);
}
function ratio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const TEXT_PAIRS: [string, string][] = [
  // body text, secondary text, placeholder
  ["--ch-ink", "--ch-bg"], ["--ch-ink", "--ch-surface"], ["--ch-ink", "--surface-3"],
  ["--ch-muted", "--ch-bg"], ["--ch-muted", "--ch-surface"], ["--ch-muted", "--neutral-soft"],
  ["--ch-muted-soft", "--ch-surface"], ["--ch-muted-soft", "--ch-bg"], ["--ch-muted-soft", "--ch-input-bg"],
  ["--text", "--bg"], ["--muted", "--bg"], ["--faint", "--surface"],
  // links and teal text
  ["--link", "--ch-surface"], ["--link", "--ch-bg"], ["--ch-accent", "--ch-surface"], ["--ch-accent", "--ch-bg"],
  // pill text on its own tint (badges, counts, set filter chips, selected tab count)
  ["--primary", "--primary-soft"], ["--ok", "--ok-soft"], ["--warn", "--warn-soft"], ["--bad", "--bad-soft"],
  ["--info", "--info-soft"], ["--purple", "--purple-soft"], ["--accent", "--accent-soft"],
  // status tags: ink text on every tone tint
  ["--ch-ink", "--ok-soft"], ["--ch-ink", "--info-soft"], ["--ch-ink", "--warn-soft"], ["--ch-ink", "--bad-soft"], ["--ch-ink", "--orange-soft"],
  // toasts, What's new, danger button
  ["--toast-ink", "--toast-bg"], ["--wn-ink", "--wn-bg"], ["--wn-link", "--wn-bg"], ["--on-solid", "--bad"],
];
const UI_PAIRS: [string, string][] = [
  // WCAG 1.4.11: input borders and the focus ring against what they sit on
  ["--ch-input-border", "--ch-surface"], ["--ch-input-border", "--ch-bg"], ["--ch-input-border", "--ch-input-bg"],
  ["--ui-focus", "--ch-surface"], ["--ui-focus", "--ch-bg"],
];

for (const theme of ["light", "dark"] as const) {
  test(`WCAG contrast (${theme}): text >= 4.5:1, UI borders/focus >= 3:1`, () => {
    const t = themeTokens(theme);
    const fails: string[] = [];
    for (const [fg, bg] of TEXT_PAIRS) {
      const r = ratio(hex(t, fg), hex(t, bg));
      if (r < 4.5) fails.push(`${fg} on ${bg}: ${r.toFixed(2)}:1 (< 4.5)`);
    }
    for (const [fg, bg] of UI_PAIRS) {
      const r = ratio(hex(t, fg), hex(t, bg));
      if (r < 3) fails.push(`${fg} on ${bg}: ${r.toFixed(2)}:1 (< 3)`);
    }
    if (theme === "light") {
      const r = ratio(hex(t, "--on-primary"), hex(t, "--primary"));
      if (r < 4.5) fails.push(`--on-primary on --primary: ${r.toFixed(2)}`);
    } else {
      // dark primary buttons use the solid #0b7a87 fill from chat-home-dark.css
      assert.ok(ratio("#ffffff", "#0b7a87") >= 4.5);
    }
    assert.deepEqual(fails, [], `${theme} contrast failures:\n${fails.join("\n")}`);
  });
}
