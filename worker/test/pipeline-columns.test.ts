// Twin of app/test/pipeline-columns.test.ts (static CSS/JS assertions against app/public).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(PUBLIC + f, "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

test("CSS: unreachable max-width:1279px hide is gone; new threshold is below #view max inner width", () => {
  const ch = read("chat-home.css");
  const stripped = stripComments(ch);
  assert.doesNotMatch(stripped, /@container view \(max-width: 1279px\)/);
  assert.match(stripped, /@container view \(max-width: 1099px\)[\s\S]*?\[data-col="setAside"\]/);
  assert.match(stripped, /@container view \(max-width: 1099px\)[\s\S]*?\[data-col="cf"\]/);
  assert.match(stripped, /#pipe-results:not\(\[data-cols\]\)/);
  assert.doesNotMatch(stripped, /@container view \(max-width: 1099px\)[\s\S]*?\[data-col="agency"\]/);
  assert.match(ch, /1280\s*[−-]\s*2\s*[×x*]\s*32\s*=\s*1216/);
  assert.ok(1099 < 1280 - 2 * 32);
});

test("client.js marks optional columns with data-col and ships a Columns control", () => {
  const client = read("client.js");
  for (const key of ["agency", "setAside", "cf"]) {
    assert.match(client, new RegExp(`data-col="${key}"`));
  }
  assert.doesNotMatch(client, /data-col="(consortium|otaPhase|origin)"/);
  assert.match(client, /data-pipe-cols/);
  assert.match(client, /bd-pipe-cols:/);
  assert.match(client, /aria-haspopup="true"/);
});
