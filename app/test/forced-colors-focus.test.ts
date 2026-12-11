import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";
const PUBLIC = path.join(APP_ROOT, "public") + path.sep;
const css = fs.readFileSync(PUBLIC + "styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const html = fs.readFileSync(PUBLIC + "index.html", "utf8");

test("top-bar focus rings are box-shadows with no outline, which forced colors (Windows high contrast) removes", () => {
  assert.match(css, /^:focus-visible \{ outline: none; box-shadow: var\(--focus\); \}/m);
  assert.match(css, /^\.topbar :focus-visible \{ box-shadow: 0 0 0 2px var\(--topbar-bg\), 0 0 0 4px var\(--topbar-ring\); \}/m);
});

test("in forced colors every focused top-bar control draws a 2px system-color outline with an offset", () => {
  const m = /@media \(forced-colors: active\) \{ \.topbar :focus-visible \{ ([^}]*)\} \}/.exec(css);
  assert.ok(m, "a forced-colors rule targets .topbar :focus-visible");
  assert.match(m![1], /outline: 2px solid (CanvasText|Highlight);/);
  assert.match(m![1], /outline-offset: 2px;/);
  // it comes after the global outline: none, and its .topbar prefix outranks it
  assert.ok(css.indexOf("@media (forced-colors: active)") > css.indexOf(":focus-visible { outline: none;"));
  // no top-bar rule removes the outline with !important
  for (const r of css.matchAll(/^([^{}@]*\.(topbar|top-btn|top-create|user-btn|rail-toggle)[^{}]*)\{([^}]*)\}/gm)) {
    assert.doesNotMatch(r[3], /outline:\s*(none|0)[^;]*!important/, `${r[1].trim()} removes the outline`);
  }
});

test("the top-bar controls the outline covers are all inside header.topbar", () => {
  const bar = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? "";
  for (const id of ["rail-toggle", "qc-btn", "theme-btn", "user-btn"]) assert.match(bar, new RegExp(`id="${id}"`), id);
  assert.match(bar, /<a class="brand" href="#\/dashboard"/);
});
