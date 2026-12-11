// UX Batch 3, run 3 (client page redesign + shared list pattern).
// Worker side: embedded assets must match app/public. Behavior tests live in app/test/ux-batch3-r3.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));

test("Batch 3 r3: embedded scripts and CSS match app/public and carry client redesign + list pattern markers", () => {
  for (const f of ["clients.js", "client.js", "respond.js", "followups.js", "saved-searches.js", "styles.css"]) {
    assert.equal(ASSETS[`/${f}`].text, fs.readFileSync(PUBLIC + f, "utf8"), `${f}: run npm run typecheck (build-assets) after editing app/public`);
  }
  assert.match(ASSETS["/clients.js"].text!, /CLIENT_TABS_MAIN = \["pursuits", "files", "people", "activity", "overview"\]/);
  assert.match(ASSETS["/clients.js"].text!, /A\.legacy\("client-tabs"\)/);
  assert.match(ASSETS["/clients.js"].text!, /function renderClientPeople/);
  assert.match(ASSETS["/clients.js"].text!, /canActivity/);
  assert.match(ASSETS["/saved-searches.js"].text!, /Saved views/);
  assert.match(ASSETS["/saved-searches.js"].text!, /Save view/);
  assert.match(ASSETS["/saved-searches.js"].text!, /A\.legacy\("saved-search-label"\)/);
  assert.match(ASSETS["/saved-searches.js"].text!, /Save search/);
  assert.match(ASSETS["/followups.js"].text!, /aria-label="Search follow-ups"/);
  assert.match(ASSETS["/respond.js"].text!, /data-rb-filters/);
  assert.match(ASSETS["/client.js"].text!, /data-pa-filters/);
  assert.match(ASSETS["/client.js"].text!, /data-ct-filters/);
  assert.match(ASSETS["/styles.css"].text!, /\.list-filters-panel/);
  assert.equal((ASSETS["/styles.css"].text!.match(/@media \(prefers-reduced-motion: reduce\)/g) || []).length, 1);
});
