// UX Batch 2, run 2 (D1 dashboard card folding, P8 phone Filters button on Pipeline, M2 pursuit score first on
// phones), Worker side: the Worker serves the same app/public scripts and CSS as embedded assets. Mirrors
// app/test/ux-batch2-r2.test.ts (the behavior tests on app/public live there).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));

test("D1/P8/M2: the embedded scripts and CSS match app/public and carry the fold, Filters and pursuit-order rules", () => {
  for (const f of ["ui-kit.js", "client.js", "layout-dnd.js", "styles.css"]) {
    assert.equal(ASSETS[`/${f}`].text, fs.readFileSync(PUBLIC + f, "utf8"), `${f}: run npm run typecheck (build-assets) after editing app/public`);
  }
  assert.match(ASSETS["/ui-kit.js"].text!, /ui\.foldCards = /);
  assert.match(ASSETS["/client.js"].text!, /foldDashboard\(el\);/);
  assert.match(ASSETS["/client.js"].text!, /data-pipe-filters aria-expanded=/);
  assert.match(ASSETS["/layout-dnd.js"].text!, /dash-layout-applied/);
  const css = ASSETS["/styles.css"].text!;
  assert.match(css, /\.pipe-layout > \.pipe-chrome \{ order: 4; display: none; \}/);
  assert.match(css, /\.record-grid\[data-kind="pursuit"\] > \.rec-right \{ display: contents; \}/);
  assert.match(css, /\.record-grid\[data-kind="pursuit"\] > \.rec-right > #rec-score, \.record-grid\[data-kind="pursuit"\] > \.rec-right > #rec-dates \{ order: 1; \}/);
});
