// UX Batch 3, run 3: client page redesign + shared list pattern (search, tabs, Filters, Saved views).
// Static source pins + a few light checks. All fixture data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";
import { SAVED_ENTITIES } from "../src/saved-searches.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const clients = read("clients.js");
const client = read("client.js");
const respond = read("respond.js");
const followups = read("followups.js");
const saved = read("saved-searches.js");
const css = read("styles.css");
const mig040 = fs.readFileSync(path.join(APP_ROOT, "migrations/040_saved_views_responses.sql"), "utf8");

test("B3-CLIENT: summary on top; tabs Pursuits, Files, People, Activity (+ Overview); old hashes alias", () => {
  assert.match(clients, /class="client-summary"/);
  // Default (LEGACY_FEATURES unset) uses CLIENT_TABS_MAIN; client-tabs restores the #49 set.
  assert.match(clients, /CLIENT_TABS_MAIN = \["pursuits", "files", "people", "activity", "overview"\]/);
  assert.match(clients, /A\.legacy\("client-tabs"\)/);
  // Main tabDefs order (Files / People / Overview). Pursuits also appears in the client-tabs branch.
  const iFiles = clients.indexOf('{ key: "files", label: "Files"');
  const iPeople = clients.indexOf('{ key: "people", label: "People"');
  const iOverview = clients.indexOf('{ key: "overview", label: "Overview"');
  assert.ok(iFiles > 0 && iPeople > iFiles && iOverview > iPeople, "main tab order");
  assert.match(clients, /\{ key: "pursuits", label: "Pursuits"/);
  // Activity gated
  assert.match(clients, /const canActivity = A\.can\("viewActivity"\)/);
  assert.match(clients, /\.\.\.\(canActivity \? \[\{ key: "activity"/);
  // People merges contacts / follow-ups / partners
  assert.match(clients, /function renderClientPeople/);
  assert.match(clients, /renderClientContacts/);
  assert.match(clients, /renderClientFollowups/);
  assert.match(clients, /renderClientPartners/);
  assert.match(clients, /function renderClientOverview/);
  assert.match(clients, /renderClientSettings/);
  // Board/List + Files kept
  assert.match(clients, /function renderClientPursuitsTab/);
  assert.match(clients, /function renderClientFilesTab/);
  assert.match(clients, /data-cpmode="board"/);
  // Old hashes (main alias map)
  assert.match(clients, /pipeline: \["pursuits", "board"\]/);
  assert.match(clients, /documents: \["files"\]/);
  assert.match(clients, /contacts: \["people"\]/);
  assert.match(clients, /followups: \["people"\]/);
  assert.match(clients, /partners: \["people"\]/);
  assert.match(clients, /settings: \["overview"\]/);
  assert.match(clients, /PEOPLE_FOCUS/);
  // Escaping still used for name / description / people rows
  assert.match(clients, /\$\{esc\(client\.name\)\}/);
  assert.match(clients, /\$\{esc\(client\.description\)\}/);
});

test("B3-LIST: five lists share search + tabs + Filters + Saved views wording", () => {
  // Pipeline: search, tabs, phone Filters (P8), More filters on desktop, Saved views via bar
  assert.match(client, /data-filter="q".*Search pursuits|aria-label="Search pursuits"/);
  assert.match(client, /data-pipe-filters/);
  assert.match(client, /A\.savedSearchBar\("pursuits"\)/);
  assert.match(client, /More filters/);

  // Follow-ups: search added; Filters + Saved views kept
  assert.match(followups, /aria-label="Search follow-ups"/);
  assert.match(followups, /data-filter="q"/);
  assert.match(followups, /data-fu-filters/);
  assert.match(followups, /A\.savedSearchBar\("followups"\)/);
  assert.match(followups, /q: ""/);

  // Respond-by: search, Filters, Saved views
  assert.match(respond, /aria-label="Search Respond-by"/);
  assert.match(respond, /data-rb-filters/);
  assert.match(respond, /id="rb-filters-panel"/);
  assert.match(respond, /A\.savedSearchBar\("responses"\)/);
  assert.match(respond, /A\.listMatch\.responses = rowMatch/);
  assert.match(respond, /A\.listFilters\.respond = S/);

  // Partners + Contacts: search, Filters disclosure, Saved views
  assert.match(client, /data-pa-filters/);
  assert.match(client, /id="pa-filters-panel"/);
  assert.match(client, /A\.savedSearchBar\("partners"\)/);
  assert.match(client, /data-ct-filters/);
  assert.match(client, /id="ct-filters-panel"/);
  assert.match(client, /A\.savedSearchBar\("contacts"\)/);

  // Saved views label (not "Save search")
  assert.match(saved, /Save view/);
  assert.match(saved, /Saved views/);
  assert.match(saved, /A\.legacy\("saved-search-label"\)/);
  assert.match(saved, /Save search/);
  assert.match(saved, /responses: "respond"/);
  assert.ok(SAVED_ENTITIES.includes("responses"));
  assert.match(mig040, /'responses'/);
  assert.match(css, /\.list-filters-panel/);
});

test("B3-LIST: every filter chip stays reachable inside Filters panels; P8 phone Pipeline unchanged", () => {
  // Partners filters still include type + TA + custom fields
  const pa = client.slice(client.indexOf('A.views.partners = {'), client.indexOf('A.views.contacts = {'));
  assert.match(pa, /filterChip\("type", "Partner type"/);
  assert.match(pa, /filterChip\("ta", "Teaming agreement"/);
  assert.match(pa, /cfChips\("partners"/);
  assert.match(pa, /typeChip\.hidden = true/);

  const ct = client.slice(client.indexOf('A.views.contacts = {'), client.indexOf('actions["delete-contact"]'));
  assert.match(ct, /filterChip\("kind", "Contact type"/);
  assert.match(ct, /filterChip\("owner", "Owner"/);
  assert.match(ct, /cfChips\("contacts"/);

  const rb = respond.slice(respond.indexOf("A.views.respond = {"), respond.indexOf("results(el)"));
  assert.match(rb, /filterChip\("owner"/);
  assert.match(rb, /filterChip\("status"/);
  assert.match(rb, /filterChip\("group"/);
  assert.match(rb, /toggleChip\("late"/);
  assert.match(rb, /toggleChip\("hide", "Hide sent and skipped"/);
  assert.match(rb, /rb-hide-sent/);

  // P8: phone Filters still wraps chrome; cards first via CSS order
  assert.match(client, /data-pipe-filters aria-expanded=/);
  assert.match(css, /\.pipe-layout > #pipe-results \{ order: 3; \}/);
  assert.match(css, /\.pipe-layout > \.pipe-chrome \{ order: 4; display: none; \}/);
  assert.equal((css.match(/@media \(prefers-reduced-motion: reduce\)/g) || []).length, 1);
});

test("B3-CLIENT review: People deep-link scroll respects prefers-reduced-motion", () => {
  const js = fs.readFileSync(new URL("../public/clients.js", import.meta.url), "utf8");
  assert.match(js, /scrollIntoView\(\{ block: "start", behavior: \(typeof matchMedia === "function" && matchMedia\("\(prefers-reduced-motion: reduce\)"\)\.matches\) \? "auto" : "smooth" \}\)/);
});
