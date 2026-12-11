import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const cssPath = path.join(APP_ROOT, "public", "chat-home-dark.css");
const css = fs.readFileSync(cssPath, "utf8");

const PURPLE_HEX = [
  "#33286b", "#453a8c", "#4a3d9a", "#2b2250", "#5d45b8", "#6a7fd9",
  "#efedf8", "#eeeafb", "#f5f4fb", "#a99ef0", "#c0b7f6", "#b9b0f6",
  "#b0a6ee", "#b0a0f5", "#27224a", "#2a2546", "#20203c", "#5a4da3", "#a3b0f5",
];

/** Relative luminance (sRGB), WCAG 2.x. */
function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two hex colors (order-independent). */
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

function tokensFromBlock(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing block for ${selector}`);
  // Find matching closing brace for this block (handles nested rules poorly; token blocks are flat).
  let i = css.indexOf("{", start) + 1;
  let depth = 1;
  while (i < css.length && depth > 0) {
    const ch = css[i++];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
  }
  const body = css.slice(css.indexOf("{", start) + 1, i - 1);
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

function hexToken(t: Record<string, string>, name: string): string {
  const v = t[name];
  assert.match(v ?? "", /^#[0-9a-fA-F]{6}$/, `${name} must be a 6-digit hex (got ${v})`);
  return v!;
}

test("chat-home-dark.css exists and braces are balanced", () => {
  let depth = 0;
  for (const ch of css) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    assert.ok(depth >= 0, "closing brace without opener");
  }
  assert.equal(depth, 0, "unbalanced braces");
});

test("every selector is scoped under body.chat-shell; :root-level unscoped count is 0", () => {
  const lines = css.split("\n");
  const offenders: string[] = [];
  let unscopedRoot = 0;
  let selectorMentionsShell = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("/*")) continue;
    if (trimmed.includes("body.chat-shell")) selectorMentionsShell = true;
    if (!trimmed.includes("{")) continue;
    // @media / @supports wrappers open a block without a selector of their own
    if (trimmed.startsWith("@") && !trimmed.includes("body.chat-shell")) {
      selectorMentionsShell = false;
      continue;
    }
    if (!trimmed.includes("body.chat-shell") && !selectorMentionsShell) {
      offenders.push(trimmed);
      if (/^:root\b/.test(trimmed) || trimmed === "* {" || /^html\s*\{/.test(trimmed) || /^body\s*\{/.test(trimmed)) {
        unscopedRoot++;
      }
    }
    selectorMentionsShell = false;
  }
  assert.deepEqual(offenders, [], "every rule selector must mention body.chat-shell");
  assert.equal(unscopedRoot, 0, ":root-level (unscoped) selector count must be 0");
});

test("teal accent tokens present for light and dark", () => {
  const light = tokensFromBlock("body.chat-shell");
  assert.equal(hexToken(light, "--primary").toLowerCase(), "#035d68");
  assert.equal(hexToken(light, "--primary-hover").toLowerCase(), "#024a53");
  assert.match(light["--primary-soft"] ?? "", /#e6f3f4/i);
  assert.equal(hexToken(light, "--link").toLowerCase(), "#036a75");
  assert.equal(hexToken(light, "--focus-ring").toLowerCase(), "#035d68");
  assert.equal(hexToken(light, "--brand").toLowerCase(), "#035d68");
  assert.equal(hexToken(light, "--wm-a").toLowerCase(), "#035d68");
  assert.equal(hexToken(light, "--purple").toLowerCase(), "#08707c");
  assert.match(css, /--c1:\s*#035d68/i);
  assert.match(css, /--topbar-ring:\s*#035d68/i);
  assert.match(css, /--wn-link:\s*#035d68/i);
  assert.match(css, /accent-color:\s*var\(--primary\)/);

  const dark = tokensFromBlock('html[data-theme="dark"] body.chat-shell');
  assert.match(dark["--primary"] ?? "", /#4db6c2/i);
  assert.match(dark["--link"] ?? "", /#4db6c2/i);
  assert.match(css, /#0b7a87/); // solid button fill
  assert.match(css, /#3aa7b3/i);
});

test("dark Claude palette values present", () => {
  const dark = tokensFromBlock('html[data-theme="dark"] body.chat-shell');
  assert.equal(hexToken(dark, "--bg").toLowerCase(), "#1f1f1f");
  assert.equal(hexToken(dark, "--surface").toLowerCase(), "#2a2a2a");
  assert.equal(hexToken(dark, "--surface-3").toLowerCase(), "#303030");
  assert.equal(hexToken(dark, "--rail").toLowerCase(), "#181818");
  assert.equal(hexToken(dark, "--text").toLowerCase(), "#ececec");
  assert.equal(hexToken(dark, "--muted").toLowerCase(), "#a8a8a8");
  assert.equal(hexToken(dark, "--ch-bg").toLowerCase(), "#1f1f1f");
  assert.equal(hexToken(dark, "--ch-surface").toLowerCase(), "#2a2a2a");
  assert.match(css, /#1f1f1f/);
  assert.match(css, /#2a2a2a/);
  assert.match(css, /#303030/);
});

test("scrollbar thumb tokens remap for chat shell light and dark (overlay rules live in styles.css)", () => {
  assert.match(css, /body\.chat-shell\s*\{\s*--sb-thumb:/);
  assert.match(css, /html\[data-theme="dark"\] body\.chat-shell\s*\{\s*--sb-thumb:/);
  assert.doesNotMatch(css, /::-webkit-scrollbar/);
  assert.doesNotMatch(css, /scrollbar-color:\s*rgba\(/);
});

test("no leftover purple/indigo hex literals in this override file", () => {
  const lower = css.toLowerCase();
  for (const hex of PURPLE_HEX) {
    assert.ok(!lower.includes(hex.toLowerCase()), `must not keep purple literal ${hex}`);
  }
});

test("WCAG AA 4.5:1 for text vs bg/surface tokens (light + dark)", () => {
  const light = tokensFromBlock("body.chat-shell");
  // Light neutrals inherit from styles.css :root; assert teal brand pairs + known light surfaces.
  const lightSurface = {
    "--bg": "#f4f5f9",
    "--surface": "#ffffff",
    "--surface-2": "#f8f9fc",
    "--surface-3": "#eef0f6",
    "--text": "#1b2033",
    "--muted": "#4f586f",
    "--faint": "#636c80",
    ...light,
  };
  const dark = tokensFromBlock('html[data-theme="dark"] body.chat-shell');

  const pairs: [string, string, Record<string, string>, string][] = [
    ["--text", "--bg", lightSurface, "light"],
    ["--text", "--surface", lightSurface, "light"],
    ["--muted", "--bg", lightSurface, "light"],
    ["--muted", "--surface", lightSurface, "light"],
    ["--faint", "--bg", lightSurface, "light"],
    ["--faint", "--surface", lightSurface, "light"],
    ["--primary", "--surface", lightSurface, "light"],
    ["--link", "--surface", lightSurface, "light"],
    ["--on-primary", "--primary", lightSurface, "light"],
    ["--text", "--bg", dark, "dark"],
    ["--text", "--surface", dark, "dark"],
    ["--text", "--surface-2", dark, "dark"],
    ["--text", "--surface-3", dark, "dark"],
    ["--muted", "--bg", dark, "dark"],
    ["--muted", "--surface", dark, "dark"],
    ["--muted", "--surface-2", dark, "dark"],
    ["--muted", "--surface-3", dark, "dark"],
    ["--faint", "--bg", dark, "dark"],
    ["--faint", "--surface", dark, "dark"],
    ["--faint", "--surface-3", dark, "dark"],
    ["--primary", "--bg", dark, "dark"],
    ["--primary", "--surface", dark, "dark"],
    ["--link", "--bg", dark, "dark"],
    ["--link", "--surface", dark, "dark"],
  ];

  for (const [fg, bg, theme, label] of pairs) {
    const r = contrast(hexToken(theme, fg), hexToken(theme, bg));
    assert.ok(r >= 4.5, `${label}: ${fg} on ${bg} is ${r.toFixed(2)}:1, needs 4.5:1`);
  }

  // Dark solid button fill (override, not a token): white on #0b7a87
  assert.ok(contrast("#ffffff", "#0b7a87") >= 4.5, "dark primary button white on #0b7a87");
  // Light soft teal
  assert.ok(contrast(hexToken(light, "--primary"), hexToken(light, "--primary-soft")) >= 4.5);
});

/** Trimmed styles.css audit: light background literals that must be dark-overridden. */
const LIGHT_BG_LIT = /#fff(?:fff)?\b|#f[0-9a-f]{5}\b|\bwhite\b/i;

function parseFlatRules(src: string): { selector: string; media: string | null; decls: { prop: string; val: string }[] }[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: { selector: string; media: string | null; decls: { prop: string; val: string }[] }[] = [];
  const stack: string[] = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (i >= text.length) break;
    if (text[i] === "}") {
      stack.pop();
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && text[i] !== "{" && text[i] !== "}") i++;
    if (i >= text.length) break;
    if (text[i] === "}") {
      stack.pop();
      i++;
      continue;
    }
    const prelude = text.slice(start, i).trim();
    i++;
    if (/^@(media|supports|document|container|layer)\b/i.test(prelude)) {
      stack.push(prelude);
      continue;
    }
    if (prelude.startsWith("@")) {
      let depth = 1;
      while (i < text.length && depth) {
        if (text[i] === "{") depth++;
        else if (text[i] === "}") depth--;
        i++;
      }
      continue;
    }
    const bodyStart = i;
    let depth = 1;
    while (i < text.length && depth) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    const body = text.slice(bodyStart, i - 1);
    if (body.includes("{")) continue;
    const decls: { prop: string; val: string }[] = [];
    for (const chunk of body.split(";")) {
      const idx = chunk.indexOf(":");
      if (idx < 0) continue;
      const prop = chunk.slice(0, idx).trim().toLowerCase();
      const val = chunk.slice(idx + 1).trim();
      if (prop && val) decls.push({ prop, val });
    }
    out.push({ selector: prelude, media: stack.length ? stack[stack.length - 1]! : null, decls });
  }
  return out;
}

function darkCoversSelector(overrideCss: string, selector: string, media: string | null): boolean {
  const leaf = selector
    .replace(/\[data-theme=["']dark["']\]\s*/g, "")
    .replace(/^html\s*/i, "")
    .trim();
  const parts = leaf.split(/[\s,>]+/).filter(Boolean);
  const last = parts[parts.length - 1] || leaf;

  // Print paper whites are intentionally light under the shell print block.
  if (media && /print/i.test(media)) {
    return /@media\s+print[\s\S]*body\.chat-shell/.test(overrideCss);
  }

  // Body/html-level bg covered by dark shell root.
  if (leaf === "body" || leaf === "html" || leaf === "") {
    return /html\[data-theme="dark"\] body\.chat-shell\s*\{[^}]*\bbackground\b/.test(overrideCss);
  }

  // Exact or ancestor-qualified: dark rule mentions the leaf and sets background*.
  const darkBlocks = [
    ...overrideCss.matchAll(
      /html\[data-theme="dark"\][^{]*body\.chat-shell[^{]*\{[^}]*\}/g
    ),
    ...overrideCss.matchAll(
      /html\[data-theme="dark"\] body\.chat-shell[^{]*:is\(([^)]+)\)\s*\{([^}]*)\}/g
    ),
  ];
  for (const m of darkBlocks) {
    const block = m[0];
    const isList = m[1] || "";
    const hit =
      block.includes(leaf) ||
      block.includes(last) ||
      (isList && (isList.includes(leaf) || isList.includes(last)));
    if (!hit) continue;
    if (/\bbackground(-color)?\s*:/.test(block) || /\bbackground(-color)?\s*:/.test(m[2] || "")) {
      return true;
    }
  }

  // Class/id token search inside any dark background rule.
  const simple = last.replace(/::?[a-zA-Z-]+/g, "");
  if (simple && simple.startsWith(".")) {
    const re = new RegExp(
      `html\\[data-theme="dark"\\][\\s\\S]{0,400}?${simple.replace(/\./g, "\\.")}[\\s\\S]{0,400}?\\{[^}]*background`,
      "i"
    );
    if (re.test(overrideCss)) return true;
  }
  return false;
}

test("coverage: every styles.css hardcoded light background is overridden in dark under body.chat-shell", () => {
  const stylesPath = path.join(APP_ROOT, "public", "styles.css");
  const styles = fs.readFileSync(stylesPath, "utf8");
  const rules = parseFlatRules(styles);
  const lightBg: { selector: string; media: string | null; prop: string; val: string }[] = [];
  for (const rule of rules) {
    for (const d of rule.decls) {
      if (d.prop !== "background" && d.prop !== "background-color") continue;
      if (!LIGHT_BG_LIT.test(d.val)) continue;
      // Ignore pure var(--token) values (no hardcoded literal outside var()).
      const withoutVars = d.val.replace(/var\(--[\w-]+\)/g, "").trim();
      if (!withoutVars || !LIGHT_BG_LIT.test(withoutVars)) continue;
      lightBg.push({ selector: rule.selector, media: rule.media, prop: d.prop, val: d.val });
    }
  }

  const missing: string[] = [];
  for (const item of lightBg) {
    if (!darkCoversSelector(css, item.selector, item.media)) {
      missing.push(`${item.selector} { ${item.prop}: ${item.val} }${item.media ? " /* " + item.media + " */" : ""}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `light backgrounds lacking dark body.chat-shell override (${lightBg.length} audited):\n${missing.join("\n")}`
  );
  // Sanity: styles.css still has the known print paper white (regression anchor).
  assert.ok(
    lightBg.some((x) => x.selector.trim() === "body" && /#fff/i.test(x.val)),
    "expected styles.css print body #ffffff in the audited set"
  );
});

test("coverage polish: selection, calendar picker, clients teal, charts, dialogs", () => {
  assert.match(css, /body\.chat-shell ::selection/);
  assert.match(css, /::-webkit-calendar-picker-indicator/);
  assert.match(css, /\[data-action="new-client"\]\.btn/);
  assert.match(css, /href="#\/clients\/report"/);
  assert.match(css, /body\.chat-shell dialog\.modal::backdrop/);
  assert.match(css, /\.chart-axis/);
  assert.ok(!/nth-child\((even|odd)\)/.test(css), "no zebra striping");
  assert.match(css, /html\[data-theme="dark"\] body\.chat-shell tbody tr:hover \{/);
  assert.match(css, /\.whats-new\s*\{/);
  assert.match(css, /\.cal-item\b/);
  assert.match(css, /\.rm-track \.rm-bar/);
  assert.match(css, /\.ai-drawer\b/);
  assert.match(css, /\.client-files/);
  assert.match(css, /filter:\s*invert\(1\)/);
  assert.match(css, /html\[data-theme="dark"\] body\.chat-shell/);
});

test("overscroll canvas, native controls and <dialog> backdrop follow the theme (flag-gated)", () => {
  const block = (sel: string) => {
    const i = css.indexOf(`${sel} {`);
    assert.ok(i >= 0, `missing ${sel}`);
    return css.slice(i, css.indexOf("}", i));
  };
  // html is only matched when the chat shell body exists, i.e. only when the flag injected this file
  const lightHtml = block("html:has(body.chat-shell)");
  assert.match(lightHtml, /background-color:\s*#f7f4ef/i);
  assert.match(lightHtml, /color-scheme:\s*light/);
  const darkHtml = block('html[data-theme="dark"]:has(body.chat-shell)');
  assert.match(darkHtml, /background-color:\s*#1f1f1f/i);
  assert.match(darkHtml, /color-scheme:\s*dark/);
  assert.match(block('html[data-theme="dark"] body.chat-shell'), /color-scheme:\s*dark/);
  assert.ok(!/(^|\n)\s*html\s*\{/.test(css) && !/(^|\n)\s*html\[data-theme="dark"\]\s*\{/.test(css), "no ungated html rules");

  const lightBackdrop = block("body.chat-shell dialog.modal::backdrop");
  assert.match(lightBackdrop, /background:\s*rgba\(44,\s*39,\s*31,/);
  assert.match(lightBackdrop, /backdrop-filter:\s*blur\(/);
  assert.match(block('html[data-theme="dark"] body.chat-shell dialog.modal::backdrop'), /background:\s*rgba\(0,\s*0,\s*0,\s*\.6\)/);
  assert.equal((css.match(/html\[data-theme="dark"\] body\.chat-shell dialog\.modal::backdrop/g) || []).length, 1, "one dark backdrop rule");
  assert.match(css, /prefers-reduced-transparency:\s*reduce[\s\S]*backdrop-filter:\s*none/);
});

test("input borders meet 3:1 and dead selectors are gone", () => {
  const light = tokensFromBlock("body.chat-shell");
  const dark = tokensFromBlock('html[data-theme="dark"] body.chat-shell');
  for (const bg of ["--surface", "--bg"]) {
    const r = contrast(hexToken(light, "--ch-input-border"), hexToken(light, bg));
    assert.ok(r >= 3, `light input border on ${bg}: ${r.toFixed(2)}`);
  }
  for (const bg of ["--surface", "--bg", "--ch-input-bg"]) {
    const r = contrast(hexToken(dark, "--ch-input-border"), hexToken(dark, bg));
    assert.ok(r >= 3, `dark input border on ${bg}: ${r.toFixed(2)}`);
  }
  assert.match(css, /border-color:\s*var\(--ch-input-border\)/);
  assert.match(css, /\.fchip :is\(select, input/);
  for (const dead of [".btn.primary", ".btn-primary", ".cr-sticky"]) assert.ok(!css.includes(dead), `dead selector ${dead}`);
});

test("light theme neutrals are the warm chat-shell palette and stay AA", () => {
  const light = tokensFromBlock("body.chat-shell");
  assert.equal(hexToken(light, "--bg").toLowerCase(), "#f7f4ef");
  assert.equal(hexToken(light, "--text").toLowerCase(), "#2c271f");
  for (const [fg, bg] of [["--text", "--surface-3"], ["--muted", "--surface-3"], ["--muted", "--neutral-soft"], ["--faint", "--surface-2"], ["--toast-ink", "--toast-bg"], ["--wn-ink", "--wn-bg"], ["--purple", "--purple-soft"]]) {
    const r = contrast(hexToken(light, fg!), hexToken(light, bg!));
    assert.ok(r >= 4.5, `light ${fg} on ${bg}: ${r.toFixed(2)}`);
  }
});
