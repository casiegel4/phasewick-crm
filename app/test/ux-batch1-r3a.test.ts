// FOR-28 Batch 1, run 3a: Pipeline P1–P7 + Dashboard D2.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

test("P4: Pipeline list floors + truncate/ellipsis without a sticky-trapping scroller above 720px", () => {
  const css = stripComments(read("styles.css"));
  // List sticky headers require .table-wrap to stay overflow:visible above 720px; no pipe card scroller.
  assert.doesNotMatch(css, /#pipe-results\s*>\s*\.table-wrap(?:\.ch-x-scroll)?\s*\{[^}]*overflow(-x)?:\s*(auto|scroll)/);
  assert.match(css, /#pipe-results \.list-table \{ table-layout: fixed; width: 100%; \}/);
  assert.match(css, /#pipe-results \.list-table td \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis/);
  assert.match(css, /#pipe-results \.list-table th\[data-w="due"\] \{ width: 164px; \}/, "the fixed layout gives the short columns their width, so the title gets the rest");
  const client = read("client.js");
  assert.match(client, /cellTip\("Agency"/);
  assert.match(client, /title="\$\{esc\(p\.title\)\}"/);
  assert.match(client, /data-col="agency">Agency</);
  assert.match(client, /class="hide-sm" data-w="role">Role and route</);
  assert.match(client, /data-pipe-cols/);
  assert.match(client, /applyPipeColsAttr/);
  const ch = css;
  assert.doesNotMatch(ch, /min-width:\s*980px/);
  assert.doesNotMatch(ch, /#pipe-results\s*>\s*\.table-wrap(?:\.ch-x-scroll)?\s*\{[^}]*overflow\s*:\s*(auto|scroll)/);
  assert.doesNotMatch(ch, /@container view \(max-width: 1279px\)/);
  assert.match(ch, /@container view \(max-width: 1099px\)[\s\S]*?#pipe-results:not\(\[data-cols\]\) \.list-table \[data-col="setAside"\]/);
  assert.match(ch, /@container view \(max-width: 1099px\)[\s\S]*?#pipe-results:not\(\[data-cols\]\) \.list-table \[data-col="cf"\]/);
  assert.match(stripComments(read("styles.css")), /#pipe-results\[data-cols~="agency"\] \.list-table \[data-col="agency"\]/);
  assert.doesNotMatch(read("client.js"), /syncTableScroll|ch-x-scroll/);
});

test("P1+P2: More filters disclosure with count badge; Show closed wording; tabs hide duplicate chips", () => {
  const client = read("client.js");
  assert.match(client, /data-pipe-more/);
  assert.match(client, /More filters/);
  assert.match(client, /pipe-more-n/);
  assert.match(client, /pipeMoreActiveCount/);
  assert.match(client, /syncPipeMore/);
  assert.match(client, /label: "Show closed"/);
  assert.match(client, /toggleChip\("closed", "Show closed"/);
  assert.match(client, /roleChip\.hidden = tab === "prime" \|\| tab === "sub"/);
  assert.match(client, /closedChip\.hidden = tab === "closed"/);
  // Primary filters stay outside More filters
  assert.match(client, /filterChip\("owner", "Owner"/);
  assert.match(client, /Search pursuits/);
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.pipe-more-panel\.is-collapsed > :not\(\.is-set\)/);
});

test("P3: Pipeline header Export menu keeps CSV/Excel/PDF; New pursuit stays primary", () => {
  const client = read("client.js");
  assert.match(client, /data-action="pipe-export-menu"/);
  assert.match(client, /actions\["pipe-export-menu"\]/);
  assert.match(client, /label: "Export CSV"/);
  assert.match(client, /label: "Export Excel"/);
  assert.match(client, /label: "Export PDF"/);
  assert.match(client, /data-action="new-pursuit"/);
  assert.doesNotMatch(client, /data-action="export-pipe-xlsx"><svg[^>]*>Export Excel/);
});

test("P5: board cards lightened; Match muted unless profile has content; disclaimer on info control", () => {
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.pcard \{[^}]*box-shadow: none/);
  assert.match(css, /\.badge\.score\.score-muted/);
  const client = read("client.js");
  assert.match(client, /profileSparse/);
  assert.match(client, /scoreToneCls/);
  assert.match(client, /score-info/);
  assert.match(client, /icon\("info"\)/);
  // Long disclaimer is not a permanent paragraph under the score head anymore
  assert.doesNotMatch(client, /why-how/);
});

test("P6: New pursuit form leads with Title, Client, Stage, Owner, Due; rest collapsed", () => {
  const client = read("client.js");
  assert.match(client, /section: "Basics"/);
  assert.match(client, /name: "title", label: "Title", required: true/);
  assert.match(client, /section: "Opportunity details", collapsible: true, collapsed: true/);
  assert.match(client, /section: "Partners and contacts", collapsible: true, collapsed: true/);
  assert.match(client, /section: "Status details", collapsible: true, collapsed: true/);
  assert.doesNotMatch(client, /Other Transaction Authority/);
  // formDialog opens collapsed sections that hold errors
  const core = read("core.js");
  assert.match(core, /details\.open = true/);
  assert.match(core, /form-sec-err/);
});

test("P7: empty props behind Show empty fields; one AI menu; direct Delete; proposal card gap", () => {
  const kit = read("ui-kit.js");
  assert.match(kit, /emptyMode === "toggle"/);
  assert.match(kit, /Show empty fields/);
  const client = read("client.js");
  assert.match(client, /emptyMode: "toggle"/);
  assert.match(client, /data-action="pursuit-ai-menu"/);
  assert.match(client, /actions\["pursuit-ai-menu"\]/);
  // Prompt 5: Ask AI is a box in the right column now, not an item in this menu.
  assert.doesNotMatch(client, /label: "Ask AI"/);
  assert.match(client, /recDelete\("delete-pursuit"/);
  assert.doesNotMatch(client, /recMore\("delete-pursuit"/);
  const css = stripComments(read("styles.css"));
  assert.match(css, /#rec-proposal-host \{ display: grid; gap: var\(--sp-4\); \}/);
});

test("D2: Customize layout under More menu; in-app partner chips removed", () => {
  const dnd = read("layout-dnd.js");
  assert.match(dnd, /data-dash-more/);
  assert.match(dnd, /More dashboard actions/);
  assert.match(dnd, /Customize layout/);
  assert.match(dnd, /toggleBtn\.hidden = true/);
  const client = read("client.js");
  assert.doesNotMatch(client, /cobrand/);
  assert.doesNotMatch(client, /Partner brand/);
});
