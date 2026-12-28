/** The redesigned pages: match-score rings, the pursuit's stage steps, the Respond-by tiles, the settings rail and
 *  the sign-in page's show-password button. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (...p: string[]) => fs.readFileSync(path.join(APP_ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const client = read("public", "client.js"), respond = read("public", "respond.js"), kit = read("public", "ui-kit.js");
const css = read("src", "brands", "iqsig", "public", "iq-components.css");
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const grab = (src: string, re: RegExp, what: string) => { const m = re.exec(src); assert.ok(m, what); return m![0]; };
const run = (code: string, deps: Record<string, unknown>) => vm.runInNewContext(`(() => { ${code} })()`, { Math, Number, String, Date, ...deps });

test("a match score is a ring with its number, clamped and escaped", () => {
  const ring = run(`const ui = {}; ${grab(kit, /^  const RING = [\s\S]*?^  ui\.scoreRing = [\s\S]*?^  \};$/m, "scoreRing")} return ui.scoreRing;`, { esc }) as (n: unknown, after?: string) => string;
  assert.match(ring(96), /class="fit-ring is-top"[\s\S]*stroke-dasharray="99\.5 103\.67"[\s\S]*>96<span class="sr-only"> out of 100<\/span>/);
  assert.match(ring(85), /class="fit-ring is-good"/);
  assert.match(ring(40), /class="fit-ring"/);
  assert.match(ring(250), /stroke-dasharray="103\.7 /, "never more than a full circle");
  assert.doesNotMatch(ring(0), /fit-ring-arc/);
  assert.match(ring(null), />–</);
  assert.doesNotMatch(ring("<b>"), /<b>/);
});

test("the pursuit record marks its place in the open stages, and a closed one shows no steps", () => {
  const A = { OPEN: ["Identified", "Capture", "Submitted"] };
  const steps = run(`${grab(client, /^  const stagePath = [\s\S]*?^  \};$/m, "stagePath")} return stagePath;`, { A, esc, icon: (n: string) => `[${n}]` }) as (p: { stage: string }) => string;
  const html = steps({ stage: "Capture" });
  assert.match(html, /<li class="is-done">\[check\]<span>Identified<\/span><\/li><li class="is-now" aria-current="step"><span>Capture<\/span><\/li><li class="is-next"><span>Submitted<\/span>/);
  assert.equal(steps({ stage: "Won" }), "");
});

test("each open Respond-by item counts in exactly one tile", () => {
  const now = Date.now(), at = (days: number) => new Date(now + days * 864e5).toISOString();
  const A = { isDT: (s: string) => !!s, dtTime: (s: string) => Date.parse(s) };
  const win = run(`const DAY = 864e5; const countdown = r => ({ level: A.isDT(r.due) && A.dtTime(r.due) < Date.now() ? "late" : "later" }); ${grab(respond, /^  const dueWindow = .*$/m, "dueWindow")} return dueWindow;`, { A }) as (r: { due: string }) => string;
  assert.equal(win({ due: at(-1) }), "late");
  assert.equal(win({ due: at(6.9) }), "week");
  assert.equal(win({ due: at(7.1) }), "later");
  assert.equal(win({ due: "" }), "later", "no due time is not urgent");
  assert.match(respond, /data-rb-tile="\$\{esc\(k\)\}" aria-pressed=/, "the tiles are toggle buttons");
  assert.match(respond, /\(!st\.when \|\| \(!isClosed\(r\) && dueWindow\(r\) === st\.when\)\)/, "a tile filters the queue to what it counts");
});

test("Settings sections sit in a rail on wide screens only", () => {
  assert.match(css, /@media \(min-width: 900px\) \{\s*body\.iq-app #view:has\(> \.set-tabs\) \{ display: grid;/);
});

test("the sign-in page has a labelled show-password button that does not submit the form", () => {
  const html = read("public", "login.html"), js = read("public", "login.js");
  assert.match(html, /<button[^>]*type="button"[^>]*id="login-eye"[^>]*aria-label="Show password"|<button[^>]*id="login-eye"[^>]*type="button"[^>]*aria-label="Show password"/);
  assert.match(js, /login-eye/);
});
