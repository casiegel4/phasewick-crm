// FOR-28 Batch 1, run 2c: RB1 (Respond-by Owner = users), R1/R2 (roadmap bars), M1 (phone overflow CSS).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

test("RB1: Respond-by Owner picker uses bootstrap assignees (real users), keeps legacy team ids, defaults to the signed-in user", () => {
  const js = read("respond.js");
  assert.match(js, /const rbOwnerOpts = \(\) =>/);
  assert.match(js, /A\.db\.assignees/);
  assert.match(js, /options: rbOwnerOpts/);
  assert.match(js, /filterChip\("owner", "Owner", rbOwnerOpts/);
  assert.match(js, /myRespondOwner = \(\) => \(A\.user \? String\(A\.user\.id\) : myTeamId\(\)\)/);
  assert.match(js, /owner: myRespondOwner\(\)/);
  // Create menu still reaches the form (dead end was the empty Owner list, not a missing action).
  assert.match(js, /actions\["rb-new"\] = \(\) => respondForm\(null\)/);
  const core = read("core.js");
  assert.match(core, /App\.db\.assignees/);
  assert.match(core, /App\.member = id =>/);
});

test("R1: roadmap edit/delete icons show on hover, focus-within, selection, and coarse pointers", () => {
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.rm-track \.rm-bar \.rm-bar-acts \{ opacity: 0; \}/);
  assert.match(css, /\.rm-track \.rm-bar:hover \.rm-bar-acts/);
  assert.match(css, /\.rm-track \.rm-bar:focus-within \.rm-bar-acts/);
  assert.match(css, /\.rm-track \.rm-bar\.is-selected \.rm-bar-acts/);
  // Coarse-pointer visibility lives in the one shared @media (pointer: coarse) block (dark-print-motion).
  assert.match(css, /@media \(pointer: coarse\) \{[\s\S]*?\.rm-track \.rm-bar \.rm-bar-acts \{ opacity: 1; \}/);
  const rm = read("roadmap.js");
  assert.match(rm, /classList\.add\("is-selected"\)/);
  assert.match(rm, /tabindex="0"/);
  assert.match(rm, /e\.key !== "Enter" && e\.key !== " "/);
});

test("R2: roadmap bars named by platform with pursuit as a second line; Today off the axis ticks; view starts near today; legend kept", () => {
  const rm = read("roadmap.js");
  assert.match(rm, /rm-bar-platform/);
  assert.match(rm, /rm-bar-pursuit/);
  assert.match(rm, /No linked pursuit/);
  assert.match(rm, /rm-legend/);
  assert.match(rm, /Rows<\/strong> are platforms/);
  assert.match(rm, /Bars<\/strong> show that platform timeline/);
  assert.match(rm, /rm-today-row/);
  assert.match(rm, /recentMin = todayMs - 45 \* 864e5/);
  // "All dates" widens the window to the earliest start; "From today" stays the default.
  assert.match(rm, /A\.prefs\.rmRange === "all" \? "all" : "recent"/);
  // Pursuit link remains reachable on the bar (add-only).
  assert.match(rm, /#\/pursuit\/\$\{encodeURIComponent\(it\.pursuitId\)\}/);
  // Row still names the platform.
  assert.match(rm, /rm-plat-v/);
});

test("M1: at phone width, Roadmap / Activity / Dashboard contain sideways overflow (no page-wide min-width > 100%)", () => {
  const css = stripComments(read("styles.css"));
  // Roadmap: scroll on the timeline card, never the page; inner track can be wider.
  assert.match(css, /\.rm-timeline-card \{[^}]*overflow-x:\s*auto;[^}]*max-width:\s*100%;[^}]*min-width:\s*0/);
  assert.match(css, /\.rm-timeline-scroll \{ min-width: max\(100%, 560px\); \}/);
  // Activity table + timeline (table scroll stays in the existing @container view rule; we constrain + wrap).
  assert.match(css, /\.table-wrap:has\(> table\.act-table\) \{ max-width: 100%; min-width: 0; \}/);
  assert.match(css, /\.act-timeline \{ max-width: 100%; min-width: 0; overflow-x: auto/);
  assert.match(css, /@media \(max-width: 560px\) \{\s*\.table-wrap:has\(> table\.act-table\) :is\(th, td\) \{ overflow-wrap: anywhere; \}/);
  assert.match(css, /@container view \(max-width: 720px\) \{[\s\S]*?\.table-wrap:not\(\.rec-table\) \{ overflow: auto;/);
  // Dashboard containers shrink; no fixed min-width wider than the phone content area on page shells.
  assert.match(css, /\.dash-grid \{[^}]*max-width: 100%;[^}]*min-width: 0/);
  assert.match(css, /\.kpi-strip, \.tiles \{ max-width: 100%; min-width: 0; \}/);
  assert.match(css, /\.page-head \{ max-width: 100%; min-width: 0; \}/);
  assert.doesNotMatch(css, /cobrand/);
  // Guard: do not "fix" overflow by hiding it on the page shell alone.
  assert.doesNotMatch(css, /#view\s*\{[^}]*overflow-x\s*:\s*hidden/i);
  assert.doesNotMatch(css, /body\s*\{[^}]*overflow-x\s*:\s*hidden/i);

  // No page-container rule pins a bare min-width above 390px without min()/max-width:100%.
  const phoneBlocks = [...css.matchAll(/@media\s*\(\s*max-width:\s*(390|400|560)px\s*\)\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)];
  assert.ok(phoneBlocks.length >= 1, "expected phone-width media queries");
  for (const m of phoneBlocks) {
    const body = m[2]!;
    for (const decl of body.matchAll(/(?:^|[;\s{])min-width\s*:\s*([^;]+)/gi)) {
      const val = decl[1]!.trim();
      if (!/px/i.test(val)) continue;
      if (/min\(|max\(|100%|100vw/.test(val)) continue;
      const px = Number((val.match(/(\d+(?:\.\d+)?)px/) || [])[1]);
      if (!Number.isFinite(px)) continue;
      assert.ok(px <= 390, `min-width: ${val} in max-width:${m[1]}px block can force sideways page scroll`);
    }
  }
});
