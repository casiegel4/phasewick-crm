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

test("R1: roadmap edit/delete icons show on hover, focus-within and coarse pointers", () => {
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.gt-acts \{[^}]*opacity: 0; \}/);
  assert.match(css, /\.gt-row:is\(:hover, :focus-within\) \.gt-acts \{ opacity: 1; \}/);
  // Coarse-pointer visibility lives in the one shared @media (pointer: coarse) block (dark-print-motion).
  assert.match(css, /@media \(pointer: coarse\) \{[\s\S]*?\.gt-acts \{ opacity: 1; \}/);
  const rm = read("roadmap.js");
  // They are ordinary buttons beside the name, so the keyboard reaches them without a selection step.
  assert.match(rm, /class="gt-acts"><button type="button"[^`]*data-rm-action="edit"[^`]*aria-label=/);
});

test("R2: a roadmap row has its name, status and dates in words; Today is marked; the view starts near today", () => {
  const rm = read("roadmap.js");
  assert.match(rm, /labelHtml: `<span class="gt-text">/);
  assert.match(rm, /metaHtml: `<span class="stage-dot rm-/, "the status is a word beside the row, so there is no legend to decode");
  assert.match(rm, /A\.charts\.monthRange\(s, e\)/);
  assert.match(read("charts.js"), /class="gt-today"/);
  assert.match(rm, /recentMin = todayMs - 45 \* 864e5/);
  // "All dates" widens the window to the earliest start; "From today" stays the default.
  assert.match(rm, /A\.prefs\.rmRange === "all" \? "all" : "recent"/);
  // Pursuit link remains reachable on the bar (add-only).
  assert.match(rm, /#\/pursuit\/\$\{encodeURIComponent\(it\.pursuitId\)\}/);
});

test("M1: at phone width, Roadmap / Activity / Dashboard contain sideways overflow (no page-wide min-width > 100%)", () => {
  const css = stripComments(read("styles.css"));
  // Roadmap: the timeline fits any width. On a phone the name sits above its track, so nothing scrolls sideways.
  assert.match(css, /\.gt \{[^}]*min-width: 0; \}/);
  assert.match(css, /@container view \(max-width: 720px\) \{\s*\.gt \{[^}]*\}[\s\S]*?\.gt-row \{ display: block;/);
  // The phone row keeps its parts apart: text on the panel's own color (no gridlines through it), room on the right for the
  // status, and Edit and Delete under the status instead of beside the name.
  assert.match(css, /\.gt-name \{ position: relative; z-index: 1; [^}]*padding: 8px 116px 4px[^}]*background: var\(--surface\); \}/);
  assert.match(css, /\.gt-acts \{ position: absolute; top: 20px; right: 2px;/);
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
