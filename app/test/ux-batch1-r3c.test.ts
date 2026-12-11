// FOR-28 Batch 1, run 3c: IM1, AL1, S1 (remaining), A1.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

test("IM1: Import page matches other pages; drop zone is the one control; no demo line", () => {
  const client = read("client.js");
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.imp-wrap \{[^}]*max-width: 100%/);
  assert.doesNotMatch(css, /\.imp-wrap \{[^}]*margin:\s*0 auto/);
  assert.match(css, /\.dropzone input\[type="file"\] \{[^}]*opacity:\s*0/);
  assert.match(client, /label class="sr-only" for="imp-file"/);
  assert.match(client, /First row must contain column names/);
  assert.doesNotMatch(client, /Fictional data only in Phase 1/);
});

test("AL1: Show sign-ins switch; compact rows; Table default on desktop", () => {
  const client = read("client.js");
  const css = stripComments(read("styles.css"));
  assert.match(client, /Show sign-ins/);
  assert.match(client, /data-show-signins/);
  assert.match(client, /actShowSignIns/);
  assert.match(client, /SIGN_IN_ACTIONS/);
  assert.match(client, /matchMedia\("\(min-width: 901px\)"\)\.matches \? "table" : "timeline"/);
  assert.match(client, /act-table act-compact/);
  assert.match(client, /act-timeline tl-compact/);
  assert.match(css, /\.act-table\.act-compact td \{[^}]*padding-block:\s*6px/);
});

test("S1: four Settings tabs; in-app icons; FOR-22 owner sentence said once", () => {
  const client = read("client.js");
  assert.match(client, /\["General", "sliders", \["profile", "ai", "agreements", "datamodel", "backup"\]\]/);
  assert.match(client, /\["People", "user", \["users", "permissions"\]\]/);
  assert.match(client, /\["Connections", "list", \["integrations"\]\]/);
  assert.doesNotMatch(client, /A\.legacy\(|\["Integrations", "external"/);
  assert.match(client, /\["integrations", "Integrations", intIcon/);
  assert.doesNotMatch(client, /"Quick links"/);
  // FOR-22: the owner sentence is said once, in the permissions intro, not again in the help line above it.
  assert.equal(client.split("The account owner always keeps full access").length - 1, 1);
});

test("A1: Account security spacing after MFA / Last changed copy", () => {
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.sec-card > p \+ \.sec-row/);
  assert.match(css, /\.sec-card > p \+ \.form/);
  assert.match(css, /margin-top:\s*var\(--sp-3\)/);
  const account = read("account.js");
  assert.match(account, /Set up MFA/);
  assert.match(account, /Last changed/);
});
