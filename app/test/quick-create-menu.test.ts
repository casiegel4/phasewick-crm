import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";
const PUBLIC = path.join(APP_ROOT, "public") + path.sep;
const css = fs.readFileSync(PUBLIC + "styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const html = fs.readFileSync(PUBLIC + "index.html", "utf8");

function mediaBodies(query: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/@media ([^{]+)\{/g)) {
    if (m[1].trim() !== query) continue;
    let depth = 1, i = m.index! + m[0].length;
    while (i < css.length && depth > 0) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; i++; }
    out.push(css.slice(m.index! + m[0].length, i - 1));
  }
  return out;
}

test("the Quick Create menu is never wider than the screen less an 8px margin on each side", () => {
  assert.match(css, /^\.menu \{ position: absolute; right: 0; top: calc\(100% \+ 8px\); min-width: 220px;/m, "the shared menu still hangs off its button's right edge");
  assert.match(css, /^#qc-menu \{ max-width: calc\(100vw - 16px\); \}/m);
});

test("at 560px and under the Quick Create menu hangs off the top bar's right edge, so it cannot run past the left edge", () => {
  const body = mediaBodies("(max-width: 560px)").find(b => b.includes("#qc-menu"));
  assert.ok(body, "a 560px block positions #qc-menu");
  assert.match(body!, /#qc-wrap \{ position: static; \}/, "the wrapper stops being the menu's containing block");
  assert.match(body!, /#qc-menu \{ top: 100%; right: var\(--sp-2\); min-width: min\(220px, calc\(100vw - 16px\)\); \}/);
  // the top bar is the next positioned ancestor, and nothing positioned sits between it and the menu
  assert.match(css, /^\.topbar \{ position: sticky;/m);
  assert.doesNotMatch(/^\.top-right \{([^}]*)\}/m.exec(css)?.[1] ?? "", /position:/);
  assert.match(html, /<header class="topbar">[\s\S]*<div class="top-right">\s*<div class="menu-wrap" id="qc-wrap" hidden>[\s\S]*<div class="menu" id="qc-menu" role="menu" aria-label="Create" hidden><\/div>/);
});

test("from 561 to 900px, where Create sits near the left of the bar, the Quick Create menu hangs off the button's left edge", () => {
  const body = mediaBodies("(min-width: 561px) and (max-width: 900px)").find(b => b.includes("#qc-menu"));
  assert.ok(body, "a 561-900px block positions #qc-menu");
  assert.match(body!, /#qc-menu \{ left: 0; right: auto; \}/);
});

test("the top bar's menus paint above the preview panel, the nav drawer and its scrim, which all start below the bar", () => {
  const z = (re: RegExp) => Number(re.exec(css)?.[1]);
  const bar = z(/^\.topbar \{[^}]*z-index: (\d+);/m);
  assert.ok(bar > z(/^\.panel \{[^}]*z-index: (\d+);/m), "panel");
  assert.ok(bar > z(/\.rail, \.rail:is\(:hover, :focus-within\) \{[^}]*z-index: (\d+);/), "drawer");
  assert.ok(bar > z(/\n {2}\.scrim \{ z-index: (\d+); \}/), "scrim");
  assert.ok(bar < z(/@media \(max-width: 559px\) \{ \.panel \{[^}]*z-index: (\d+);/), "the full-screen phone panel still covers the bar");
});

test("the record-page More menu and the account menu keep their own anchoring", () => {
  assert.match(css, /^\.rec-more \.menu \{ left: 0; right: auto; max-width: calc\(100vw - 2 \* var\(--sp-4\)\); \}/m);
  assert.doesNotMatch(css, /#user-menu \{/);
});
