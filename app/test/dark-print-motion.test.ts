import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

// Redesign step 13: dark theme tokens only, breakpoints, print, reduced motion, coarse pointers. Reads styles.css (no browser).
const css = fs.readFileSync(path.join(APP_ROOT, "public", "styles.css"), "utf8");

/** The text of the first `{ ... }` block that follows `head`, with nested braces handled. */
function blockAt(from: number) {
  let depth = 0;
  for (let i = css.indexOf("{", from); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return { start: from, end: i + 1 };
  }
  throw new Error("unbalanced braces");
}
const rootBlock = blockAt(css.indexOf(":root {"));
const darkBlock = blockAt(css.indexOf('[data-theme="dark"] {'));
const printAt = css.indexOf("@media print {\n  /* a dark theme still prints on white */");
const printBlock = blockAt(printAt);
assert.ok(printAt > 0);
const mediaBlocks = (query: RegExp) => [...css.matchAll(/@media ([^{]+)\{/g)].filter(m => query.test(m[1])).map(m => css.slice(m.index!, blockAt(m.index!).end));
const rest = [rootBlock, darkBlock, printBlock].sort((a, b) => b.start - a.start).reduce((t, b) => t.slice(0, b.start) + t.slice(b.end), css);

test("every var(--token) used without a fallback is defined somewhere (no dark-theme gaps from typos)", () => {
  const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  const used = new Set([...css.matchAll(/var\((--[\w-]+)\s*\)/g)].map(m => m[1]));
  // set inline by client code (style="--w:40%") or by a chart builder, so no CSS declaration exists
  const INLINE = new Set(["--stage", "--w", "--bar", "--g", "--h", "--st"]);
  const missing = [...used].filter(t => !defined.has(t) && !INLINE.has(t));
  assert.deepEqual(missing, []);
});

test("every hex color token in :root has a dark value, except the documented ones that are the same in both themes", () => {
  // same in both themes on purpose: text on the orange fill, the brand mark, and the white behind an MFA QR code (scanners need dark on light)
  const SAME_IN_BOTH = new Set(["--on-orange", "--brand-ink", "--qr-bg"]);
  const hexTokens = (b: { start: number; end: number }) => new Map([...css.slice(b.start, b.end).matchAll(/(--[\w-]+):\s*(#[0-9a-f]{3,8})\s*[;}]/gi)].map(m => [m[1], m[2].toLowerCase()]));
  const light = hexTokens(rootBlock), dark = hexTokens(darkBlock);
  const gaps = [...light.keys()].filter(t => !dark.has(t) && !SAME_IN_BOTH.has(t));
  assert.deepEqual(gaps, []);
});

test("no hardcoded colors outside :root, the dark block and the print block, except a documented allowlist", () => {
  const ALLOW: [RegExp, string][] = [
    [/rgba\(/, "alpha overlays and shadows (scrim, dialog backdrop, shadows) read the same on both themes"],
    [/color-mix\(.*#(fff|000)\b/, "hover lightening and darkening mixes"],
  ];
  const bad: string[] = [];
  for (const line of rest.split("\n")) {
    const colors = line.match(/#[0-9a-fA-F]{3,8}\b|\b(white|black)\b(?![-\w])(?=\s*[;,)}])/g);
    const named = /(?:^|[;{\s])(?:color|background|background-color|border(?:-\w+)?|fill|stroke|outline(?:-color)?)\s*:[^;]*\b(white|black)\b/.test(line);
    if (!colors && !named) continue;
    if (!ALLOW.some(([re]) => re.test(line))) bad.push(line.trim().slice(0, 120));
  }
  assert.deepEqual(bad, []);
  const rgba = rest.split("\n").filter(l => /rgba\(/.test(l));
  assert.ok(rgba.length <= 12, `the rgba allowlist stays small (${rgba.length})`);
});

test("dark-only overrides never repeat a literal color; light-on-fill text uses the --on-solid, --on-orange and toast tokens", () => {
  for (const line of rest.split("\n").filter(l => /^\[data-theme="dark"\]/.test(l))) assert.doesNotMatch(line, /#[0-9a-fA-F]{3,8}\b/, line);
  for (const t of ["--on-solid", "--on-orange", "--toast-bg", "--toast-ink"]) {
    assert.ok(css.slice(rootBlock.start, rootBlock.end).includes(`${t}:`), `${t} in :root`);
  }
  assert.ok(css.slice(darkBlock.start, darkBlock.end).includes("--on-solid:"), "--on-solid in dark");
  assert.ok(css.slice(darkBlock.start, darkBlock.end).includes("--toast-bg:"), "--toast-bg in dark");
});

test("breakpoints 1180, 900, 560 and 400 exist, and the redesigned components have rules at each", () => {
  for (const w of [1180, 900, 560, 400]) assert.ok(mediaBlocks(new RegExp(`max-width: ${w}px`)).length > 0, `@media (max-width: ${w}px)`);
  const joined = (w: number) => mediaBlocks(new RegExp(`max-width: ${w}px`)).join("\n");
  assert.match(joined(1180), /\.record-grid/);
  assert.match(joined(900), /\.record-grid/);
  assert.match(joined(900), /\.rail/);
  assert.match(joined(900), /\.set-menu|\.rec-scores/);
  assert.match(joined(560), /\.step:not\(\.current\) \.step-label/);
  assert.match(joined(560), /\.map-row|\.modal-card/);
  assert.match(joined(400), /\.kpi-strip/);
  assert.match(joined(400), /\.rec-scores/);
  assert.match(joined(400), /\.panel-body/);
});

test("pointer: coarse raises every tap target to 44px", () => {
  const coarse = mediaBlocks(/pointer: coarse/).join("\n");
  assert.equal(mediaBlocks(/pointer: coarse/).length, 1, "one consolidated coarse-pointer block");
  for (const sel of [".btn", ".btn.sm", ".icon-btn", ".seg button", ".fchip", ".check-btn", ".fchip-x", ".perm-toggle", ".toast-x", ".rec-act-ic", ".rail a", ".menu-item", ".card-toggle", '.view-tabs [role="tab"]', ".top-btn"]) {
    assert.ok(coarse.includes(sel), `${sel} is in the coarse block`);
  }
  assert.doesNotMatch(coarse, /(?:height|width): (?:[0-3]\d|4[0-3])px/, "no coarse-pointer size under 44px");
  assert.match(coarse, /min-height: 44px/);
  assert.match(coarse, /width: 44px; height: 44px/);
});

test("print: light paper, no chrome, toasts or panel, tables and record pages flow in full", () => {
  const print = css.slice(printBlock.start, printBlock.end);
  assert.match(print, /\[data-theme="dark"\] \{[^}]*color-scheme: light;[^}]*--surface: #ffffff;[^}]*--text: #1b2033;/);
  for (const sel of [".rail", ".scrim", ".topbar", "#toasts", ".panel", "dialog.modal", ".rail-toggle", ".rec-actions", ".footer"]) assert.ok(print.includes(sel), `${sel} hidden in print`);
  assert.match(print, /display: none !important/);
  assert.match(print, /\.table-wrap \{ overflow: visible; \}/);
  assert.match(print, /thead \{ display: table-header-group; \}/);
  assert.match(print, /thead th, \.imp-bar \{ position: static; \}/);
  assert.match(print, /\.record-grid, \.dash-grid \{ display: block; \}/);
  assert.match(print, /\.card-body\[hidden\] \{ display: block !important; \}/);
  assert.match(print, /tr, \.tl-item \{ break-inside: avoid; \}/);
  assert.equal(mediaBlocks(/^print/).length, 1, "one print block");
});

test("reduced motion removes every transition and animation (spinner, skeletons, slides, shimmer, modal pop)", () => {
  const [rm] = mediaBlocks(/prefers-reduced-motion: reduce/);
  assert.equal(mediaBlocks(/prefers-reduced-motion: reduce/).length, 1, "one reduced-motion block");
  assert.match(rm, /transition: none !important/);
  assert.match(rm, /animation: none !important/);
  assert.match(rm, /scroll-behavior: auto !important/);
  assert.match(rm, /\*, \*::before, \*::after/);
  assert.doesNotMatch(css, /\.01ms/);
  // every @keyframes is declared (and every animation: used) only for people who have not asked for less motion, apart from the spinner, which the block above stills
  for (const m of css.matchAll(/^\s*animation:\s*(\w[\w-]*)/gm)) {
    const line = css.slice(css.lastIndexOf("\n", m.index!) + 1, css.indexOf("\n", m.index!));
    const inNoPref = mediaBlocks(/prefers-reduced-motion: no-preference/).some(b => b.includes(line.trim()));
    assert.ok(inNoPref, `animation ${m[1]} is under no-preference`);
  }
  for (const m of css.matchAll(/animation: ([\w-]+) [^;]*;/g)) if (m[1] === "spin") assert.match(css, /\.spinner \{[^}]*animation: spin/);
});
