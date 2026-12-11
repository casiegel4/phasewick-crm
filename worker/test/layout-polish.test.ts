import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const css = read("styles.css");
const rule = (sel: string) => {
  const m = new RegExp(`^${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`, "m").exec(css);
  assert.ok(m, sel);
  return m![1];
};

test("KPI tiles: every tile grid shares one row height, and label, value and hint are centered in each tile", () => {
  assert.match(rule(".tiles"), /grid-template-columns: repeat\(5, minmax\(0, 1fr\)\); grid-auto-rows: 1fr;/);
  const tile = rule(".tile");
  for (const d of ["display: grid;", "grid-template-rows: 1fr auto 1fr;", "justify-items: center;", "text-align: center;"]) assert.ok(tile.includes(d), d);
  assert.match(rule(".tile .label"), /align-self: end;/);
  assert.match(rule(".tile .hint"), /align-self: start;/);
  assert.doesNotMatch(rule(".tile .value"), /margin/, "no one-sided margin pulls the value off center");
  assert.match(css, /^\.fu-tiles \{ grid-template-columns: repeat\(auto-fit, minmax\(168px, 1fr\)\); \}/m);
  const respond = read("respond.js");
  // Batch 2 RB2: Respond-by KPI tiles are one .rb-tiles.rb-summary line (still no inline grid style).
  assert.ok(respond.includes('class="rb-tiles rb-summary"') && !/class="tiles"[^>]*style=/.test(respond), "Respond-by summary uses the shared class, not an inline grid");
});

test("pills and rows: badges, tags and chips center their content at one 20px height, and the rows that hold them center too", () => {
  assert.match(rule(".badge"), /display: inline-flex; align-items: center;[^}]*line-height: 18px; padding: 1px var\(--sp-2\);/);
  assert.match(rule(".tag"), /display: inline-flex; align-items: center;[^}]*line-height: var\(--lh-label\); padding: 2px var\(--sp-2\);/);
  assert.match(rule(".chip"), /display: inline-flex; align-items: center;[^}]*line-height: 18px; padding: 1px 10px;/);
  for (const sel of [".badges", ".chip-list", ".row-actions", ".imp-chips", ".table-card .tags-cell", ".panel-tags"]) assert.match(rule(sel), /align-items: center;/, sel);
  assert.match(css, /^th, td \{[^}]*vertical-align: middle; \}/m);
  assert.match(rule(".btn"), /display: inline-flex; align-items: center; justify-content: center;/);
});

test("spacing: no inline margins in the app scripts; stacked pieces use the 4px-grid spacing classes", () => {
  for (const f of ["client.js", "respond.js", "account.js", "followups.js", "search.js", "ui-kit.js", "core.js"]) assert.doesNotMatch(read(f), /style="(margin|padding)/, f);
  assert.match(css, /^\.dlg-lead \{ margin-bottom: var\(--sp-3\); \}\n\.note-gap \{ margin-top: var\(--sp-2\); \}\n\.block-gap \{ margin-top: var\(--sp-3\); \}/m);
  assert.ok(css.indexOf(".block-gap {") > css.indexOf(".recovery-codes {"), "block-gap comes after .recovery-codes { margin: 0 } so it wins");
  assert.doesNotMatch(css, /\.(tiles|kpi-strip) \{[^}]*gap: 10px/);
});
