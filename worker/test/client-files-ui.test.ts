// Worker mirror of app/test/client-files-ui.test.ts (static gates + asset bundle checks).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const filesJs = read("client-files.js");
const css = read("styles.css");

test("worker asset bundle includes client-files.js", () => {
  assert.ok(ASSETS["/client-files.js"] && ASSETS["/client-files.js"].text, "/client-files.js bundled");
  assert.equal(ASSETS["/client-files.js"].text, filesJs);
});

test("client-files.js: kebab menu, move via dialog, empty wording; CSP-safe", () => {
  assert.doesNotMatch(filesJs, /\bon(?:click|change|input|submit|keydown)\s*=/i);
  assert.doesNotMatch(filesJs, /\beval\s*\(|new\s+Function\s*\(/);
  assert.doesNotMatch(filesJs, /https?:\/\/cdn|unpkg\.com|jsdelivr/i);
  assert.match(filesJs, /A\.ui\.menu/);
  assert.match(filesJs, /data-cf-more/);
  assert.match(filesJs, /data-cf-move/);
  assert.match(filesJs, /Move to folder/);
  assert.match(filesJs, /openDialog/);
  assert.doesNotMatch(filesJs, /<select data-cf-move=/);
  assert.match(filesJs, /No files in this folder\./);
  assert.match(filesJs, /A\.ui\.empty/);
  assert.match(filesJs, /cf-folder-chip/);
  // FOR-28 C4: rename / new folder use App.prompt modal, not window.prompt
  assert.match(filesJs, /A\.prompt\(/);
  assert.doesNotMatch(filesJs, /window\.prompt/);
  assert.match(css, /\.cf-folder-chip/);
  assert.match(css, /\.ui-select/);
});
