// UX Batch 3, run 2 (stepped New pursuit with saved drafts, first-run checklist), Worker side: the Worker
// serves the same app/public scripts and CSS as embedded assets. Mirrors app/test/ux-batch3-r2.test.ts (the behavior
// tests on app/public live there).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));

test("Batch 3 r2: the embedded scripts and CSS match app/public and carry the stepped form and the first-run checklist", () => {
  for (const f of ["core.js", "client.js", "chat-home.js", "first-run.js", "index.html", "styles.css", "chat-home.css"]) {
    assert.equal(ASSETS[`/${f}`].text, fs.readFileSync(PUBLIC + f, "utf8"), `${f}: run npm run typecheck (build-assets) after editing app/public`);
  }
  assert.match(ASSETS["/core.js"].text!, /const stepped = stepList\.length > 1;/);
  assert.match(ASSETS["/client.js"].text!, /steps: \(rec \|\| singleForm\) \? undefined : PURSUIT_STEPS,/);
  assert.match(ASSETS["/client.js"].text!, /A\.legacy\("pursuit-single-form"\)/);
  assert.match(ASSETS["/first-run.js"].text!, /A\.firstRun = \{ items, shouldShow, mount, storageKey: key \};/);
  assert.match(ASSETS["/chat-home.js"].text!, /A\.firstRun\.mount\(wrap\)/);
  assert.match(ASSETS["/index.html"].text!, /<script src="\/first-run\.js"><\/script>/);
  assert.match(ASSETS["/styles.css"].text!, /\.form-step\[hidden\] \{ display: none; \}/);
});
