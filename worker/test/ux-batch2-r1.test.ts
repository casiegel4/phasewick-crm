// UX Batch 2, run 1 (G11 Undo for deletes + stage-removal confirm, G4 per-form drafts), Worker side: the
// Worker serves the same app/public scripts as embedded assets. Mirrors app/test/ux-batch2-r1.test.ts (the behavior
// tests on app/public live there).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));

test("G11/G4: the embedded scripts match app/public and carry the held-delete, stage-confirm and draft helpers", () => {
  for (const f of ["core.js", "client.js", "clients.js", "followups.js", "contracts.js", "respond.js", "roadmap.js", "welcome-email-ui.js", "proposals.js", "chat-home.js"]) {
    assert.equal(ASSETS[`/${f}`].text, fs.readFileSync(PUBLIC + f, "utf8"), `${f}: run npm run typecheck (build-assets) after editing app/public`);
  }
  const core = ASSETS["/core.js"].text!;
  assert.match(core, /App\.undoableDelete = /);
  assert.match(core, /App\.flushPendingDeletes = /);
  assert.match(core, /App\.retryPersistedDeletes = /);
  assert.match(core, /bd-pending-deletes:\$\{App\.user\.id\}/);
  assert.match(core, /bd-form-draft:\$\{App\.user\.id\}:\$\{formKey\}/);
  assert.match(ASSETS["/clients.js"].text!, /title: "Remove this stage\?", confirmLabel: "Remove stage"/);
  assert.doesNotMatch(ASSETS["/chat-home.js"].text!, /undoableDelete/, "chat delete unchanged");
});
