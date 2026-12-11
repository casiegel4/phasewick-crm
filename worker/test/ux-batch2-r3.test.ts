// UX Batch 2, run 3 (C1/C2 client Files+Pursuits, RB2 Respond-by, FU1 follow-ups, CA1 calendar),
// Worker side: embedded assets must match app/public. Behavior tests live in app/test/ux-batch2-r3.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));

test("C1/C2/RB2/FU1/CA1: embedded scripts and CSS match app/public and carry the Batch 2 run 3 markers", () => {
  for (const f of ["clients.js", "respond.js", "followups.js", "calendar.js", "styles.css", "chat-home-pages.css"]) {
    assert.equal(ASSETS[`/${f}`].text, fs.readFileSync(PUBLIC + f, "utf8"), `${f}: run npm run typecheck (build-assets) after editing app/public`);
  }
  assert.match(ASSETS["/clients.js"].text!, /function renderClientFilesTab/);
  assert.match(ASSETS["/clients.js"].text!, /function renderClientPursuitsTab/);
  assert.match(ASSETS["/respond.js"].text!, /rb-tiles rb-summary/);
  assert.match(ASSETS["/respond.js"].text!, /data-action="rb-more"/);
  assert.match(ASSETS["/followups.js"].text!, /data-fu-filters/);
  assert.match(ASSETS["/followups.js"].text!, /data-action="fu-preset"/);
  assert.match(ASSETS["/calendar.js"].text!, /cal-legend/);
  assert.match(ASSETS["/calendar.js"].text!, /cal-day-titles/);
  const css = ASSETS["/styles.css"].text!;
  assert.match(css, /\.rb-summary/);
  assert.match(css, /\.cal-week-col[^}]*min-width:\s*9\.5rem/);
  assert.equal((css.match(/@media \(prefers-reduced-motion: reduce\)/g) || []).length, 1);
});
