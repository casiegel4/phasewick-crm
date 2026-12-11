import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN, login, setup } from "./helpers.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const css = read("styles.css");
const html = read("index.html");
const rule = (sel: string) => new RegExp("^" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}", "m").exec(css)?.[1] ?? "";

test("record-page tables keep a 640px floor with a 220px Pursuit column and break only at spaces", () => {
  assert.match(css, /^\.rec-table table \{ min-width: 640px; \}/m);
  assert.match(css, /^\.rec-table td:first-child, \.rec-table th:first-child \{ min-width: 220px; \}/m);
  assert.match(css, /^\.rec-table \.rec-link \{ overflow-wrap: normal; word-break: normal; \}/m, "the generic .rec-link anywhere-wrap must not apply inside tables");
  assert.match(css, /^\.table-wrap\.rec-table \{ overflow-x: auto; \}/m, "the card scrolls sideways when the table is wider than it");
  assert.doesNotMatch(css, /\.rec-table[^{]*\{[^}]*(word-break: break-all|overflow-wrap: anywhere)/);
});

test("narrow record cards fold Agency under the title so the table fits at 1024 to 1440px; phones keep the 640px floor", () => {
  assert.match(css, /^\.table-wrap\.rec-table \{ container-type: inline-size; \}/m);
  const q = /@container \(max-width: 699px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(q, /\.rec-table \.rec-ag \{ display: none !important; \}/);
  assert.match(q, /\.rec-agency \{ display: block; \}/);
  assert.match(q, /\.rec-table th, \.rec-table td \{ padding: 8px 10px; \}/);
  assert.match(css, /@container \(min-width: 480px\) and \(max-width: 699px\) \{\s+\.rec-table table \{ min-width: 0; \}\s+\.rec-table td:first-child, \.rec-table th:first-child \{ min-width: 180px; \}/);
  assert.match(css, /^\.rec-agency \{ display: none; \}/m, "wide cards show the Agency column, not the folded line");
});

test("both record tables carry the folded agency line, escaped, and the matching column class", () => {
  const client = read("client.js");
  const tables = client.match(/table-wrap table-card rec-table[\s\S]*?<\/tbody><\/table><\/div>/g) ?? [];
  assert.equal(tables.length, 2, "partner and contact record tables are the only record-page tables");
  for (const t of tables) {
    assert.match(t, /<th scope="col" class="hide-sm rec-ag">Agency<\/th>/);
    assert.match(t, /<div class="line2 rec-agency">\$\{esc\(x\.agency\)\}<\/div>/);
    assert.match(t, /<td class="hide-sm rec-ag">\$\{esc\(x\.agency\)\}<\/td>/);
  }
});

test("the Sample data pill never shrinks, shows 'Sample' on phones, keeps the full words for screen readers, and shows only in demo mode (DEMO_MODE=1)", async () => {
  assert.match(rule(".sample-badge"), /white-space: nowrap;/);
  assert.match(rule(".sample-badge"), /flex-shrink: 0;/);
  // The badge itself is a renderPage placeholder (see pr8-lows.test.ts), so the raw file just carries the token.
  assert.match(html, /\{\{SAMPLE_BADGE\}\}/);

  const { app: demoApp } = await setup({ demoMode: true }); // DEMO_MODE=1: notices show (FOR-28 G3)
  const demoPage = (await (await login(demoApp, ADMIN)).get("/")).body;
  assert.match(demoPage, /<span class="sb-text">Sample<span class="sb-more"> data<\/span><\/span>/, "full text 'Sample data' stays in the DOM");
  assert.match(demoPage, /<span class="sample-badge" title="Every name, agency, partner and number here is made up">/);

  const { app: liveApp } = await setup({ sampleNotices: false }); // DEMO_MODE=0 (live site)
  const livePage = (await (await login(liveApp, ADMIN)).get("/")).body;
  assert.doesNotMatch(livePage, /sample-badge/, "no sample badge when DEMO_MODE=0");
  const { app: unsetApp } = await setup(); // DEMO_MODE unset: real-data wording too
  assert.doesNotMatch((await (await login(unsetApp, ADMIN)).get("/")).body, /sample-badge/, "no sample badge when DEMO_MODE is unset");

  const small = /@media \(max-width: 560px\) \{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? "";
  assert.match(small, /\.sb-more, \.qc-label \{ position: absolute;/, "only ' data' is visually hidden");
  assert.doesNotMatch(small, /\.sb-text[,{ ]/, "the visible 'Sample' label is not hidden");
  assert.match(small, /\.top-right \.sample-badge \{ padding: 2px 5px; font-size: 11px; \}/);
  assert.match(small, /\.top-create \.caret \{ display: none; \}/, "room kept for the brand name at 360px");
});

test("dashboard cards size to their content instead of stretching to the tallest card in the row", () => {
  assert.match(css, /^\.dash-grid \{[^}]*align-items: start;/m);
  assert.doesNotMatch(css, /^\.dash-grid \{[^}]*align-items: stretch;/m);
});
