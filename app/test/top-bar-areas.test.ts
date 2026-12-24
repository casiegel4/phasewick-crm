// The Phasewick top bar: five areas across the top, the pages of the current area under them, and a full-width indigo
// band behind every page's title. The areas are run from client.js itself; the layout is checked in the sheets.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (...f: string[]) => fs.readFileSync(path.join(APP_ROOT, ...f), "utf8");
const IQ = ["src", "brands", "iqsig", "public"];
const client = read("public", "client.js"), index = read("public", "index.html");
const shell = read(...IQ, "iq-shell.css"), comps = read(...IQ, "iq-components.css"), tokens = read(...IQ, "iq-tokens.css");
const part = (re: RegExp) => { const m = re.exec(client); assert.ok(m, String(re)); return m![0]; };
const source = [
  /  const NAV_GROUPS = \[[\s\S]*?\n  \];\n/, /  function navGroupItems\(group, items\) \{[\s\S]*?\n  \}\n/, /  const navHref = .*\n/,
  /  const NAV_AREAS = \[[\s\S]*?\n  function renderAreas\(\) \{[\s\S]*?\n  \}\n/
].map(part).join("\n");

function bar(route: string, opts: { can?: (cap: string) => boolean; clients?: boolean; urgent?: number; late?: number } = {}) {
  const els: Record<string, any> = {};
  const $ = (sel: string, root?: unknown) => (root ? null : (els[sel] ??= { innerHTML: "", hidden: false }));
  const A: any = { can: opts.can ?? (() => true), db: { clientsEnabled: opts.clients ?? true }, fmtNum: String, respondUrgent: () => opts.urgent ?? 0, fuLateMine: () => opts.late ?? 0 };
  const ctx = vm.createContext({ A, $, esc: (s: unknown) => String(s ?? ""), icon: (n: string) => `[${n}]`, navRoute: () => route, canViewCompanyKnowledge: () => false });
  vm.runInContext(`${source}\nrenderAreas(); globalThis.out = { groups: NAV_GROUPS.flatMap(g => g[1].map(n => n[0])), areas: NAV_AREAS };`, ctx);
  const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"([^>]*)>([^<]*)/g)].map(m => ({ href: m[1], on: m[2].includes("aria-current"), label: m[3] }));
  return { out: (ctx as any).out, areas: links(els["#areas"].innerHTML), html: els["#areas"].innerHTML as string, sub: links(els["#subnav"].innerHTML), subHtml: els["#subnav"].innerHTML as string, subHidden: els["#subnav"].hidden as boolean, admin: els["#area-admin"].innerHTML as string };
}

test("every page in the navigation belongs to exactly one area, so nothing is lost without the sidebar", () => {
  const { out } = bar("home");
  const inAreas = out.areas.flatMap((a: any) => [...a[2]]) as string[];
  assert.equal(new Set(inAreas).size, inAreas.length, "no page is in two areas");
  // Clients is not in NAV_GROUPS: navGroupItems adds it when the Clients flag is on.
  assert.deepEqual([...inAreas].sort(), [...out.groups, "clients"].sort());
});

test("the bar marks the current area and the row under it lists that area's pages", () => {
  const p = bar("contacts");
  assert.deepEqual(p.areas.map(a => a.label), ["Home", "Pursuits", "Proposals", "Relationships", "Planning"]);
  assert.deepEqual(p.areas.filter(a => a.on).map(a => a.label), ["Relationships"]);
  assert.deepEqual(p.sub.map(a => a.label), ["Clients", "Partners", "Contacts"]);
  assert.deepEqual(p.sub.filter(a => a.on).map(a => a.href), ["#/contacts"]);
  assert.match(p.admin, /href="#\/settings\/profile"[^>]*aria-label="Data and settings"/);
  assert.deepEqual(bar("home").sub.map(a => a.label), ["Today", "Dashboard", "Respond-by", "Follow-ups", "Calendar"]);
  assert.deepEqual(bar("users").sub.map(a => a.label), ["Settings", "Users", "Integrations", "Import", "Activity log"]);
  assert.match(bar("users").admin, /aria-current="true"/);
});

test("an area with one page, and a page in no area, show no second row", () => {
  assert.equal(bar("proposals").subHidden, true);
  const account = bar("account");
  assert.equal(account.subHidden, true);
  assert.ok(!account.areas.some(a => a.on));
});

test("late work shows as a count on its page and on its area, with words for screen readers", () => {
  const p = bar("pipeline", { urgent: 3, late: 2 });
  assert.match(p.html, /^<a [^>]*>Home<span class="count" title="Needs attention">5<span class="sr-only"> need attention<\/span><\/span><\/a>/);
  assert.match(bar("home", { urgent: 3 }).subHtml, /Respond-by<span class="count" title="Overdue or due within 24 hours">3/);
  assert.doesNotMatch(bar("home").html, /class="count"/);
});

test("pages a role can't open are left out, and an area with none of its pages goes with them", () => {
  const p = bar("home", { can: () => false, clients: false });
  assert.equal(p.admin, "", "no Data and settings button");
  assert.deepEqual(bar("contacts", { can: () => false, clients: false }).sub.map(a => a.label), ["Partners", "Contacts"]);
  assert.deepEqual(bar("import", { can: c => c === "import" }).sub.map(a => a.label), []);
  assert.match(bar("home", { can: c => c === "import" }).admin, /href="#\/import"/);
});

test("the markup has the bar, the row and the drawer, each named for screen readers", () => {
  assert.match(index, /<nav class="areas" id="areas" aria-label="Main areas"><\/nav>/);
  assert.match(index, /<nav class="subnav" id="subnav" aria-label="Pages in this area" hidden><\/nav>/);
  assert.match(index, /<aside class="rail" id="rail">/);
  assert.ok(index.indexOf('id="subnav"') < index.indexOf('id="view"'), "the row comes before the page");
});

test("the areas and the drawer swap at one width, the same in the script and the sheet", () => {
  assert.match(client, /matchMedia\("\(max-width: 1100px\)"\)/);
  assert.match(shell, /@media \(min-width: 1101px\) \{\s+body\.iq-app:not\(\.iq-auth\) #rail \{ display: none; \}/);
  assert.match(shell, /@media \(max-width: 1100px\) \{\s+\.areas, \.area-admin \{ display: none; \}\s+body\.iq-app:not\(\.iq-auth\) \.rail-toggle \{ display: inline-flex; \}/);
});

test("the band reaches both edges of the window without a sideways scroll", () => {
  const before = /:is\(\.page-head, \.iq-hero, \.rec-title\)::before \{([^}]*)\}/.exec(shell)?.[1] ?? "";
  for (const d of ["left: -100vw;", "right: -100vw;", "background: var(--iq-band);"]) assert.ok(before.includes(d), d);
  // clip, not hidden: hidden would make .main a scroll box and unpin the sticky table headers.
  assert.match(shell, /\.main \{ overflow-x: clip; \}/);
});

test("wide tables never break a figure or shrink a column to a letter", () => {
  assert.match(comps, /@container view \(max-width: 1100px\) \{\s+body\.iq-app \.table-wrap:has\(> :is\(\.fin-table, \.fin-brk-table\)\) \{ overflow-x: auto; \}/);
  assert.match(comps, /:is\(\.fin-table, \.fin-brk-table, \.cr-table\) :is\(th, td\) \{ overflow-wrap: normal; \}/);
});

test("titles use a self-hosted condensed cut of IBM Plex Sans", () => {
  const urls = [...tokens.matchAll(/url\("(\/fonts\/[^"]+\.woff2)"\)/g)].map(m => m[1]);
  assert.deepEqual(urls, ["medium", "semibold"].map(w => `/fonts/ibm-plex-sans-condensed-${w}.woff2`));
  for (const u of urls) assert.equal(fs.readFileSync(path.join(APP_ROOT, ...IQ, u)).subarray(0, 4).toString("latin1"), "wOF2", u);
});
