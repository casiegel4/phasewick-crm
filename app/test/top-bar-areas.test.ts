// The Phasewick top bar: one row with the All pages button, the main pages as flat tabs, a wide search and the account.
// The tabs, the page filter and the Pursuits layouts are run from client.js itself; the layout is checked in the sheets.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (...f: string[]) => fs.readFileSync(path.join(APP_ROOT, ...f), "utf8");
const IQ = ["src", "brands", "iqsig", "public"];
const client = read("public", "client.js"), index = read("public", "index.html");
const shell = read(...IQ, "iq-shell.css"), comps = read(...IQ, "iq-components.css");
const part = (re: RegExp) => { const m = re.exec(client); assert.ok(m, String(re)); return m![0]; };
const source = [
  /  const NAV_GROUPS = \[[\s\S]*?\n  \];\n/, /  function navGroupItems\(group, items\) \{[\s\S]*?\n  \}\n/, /  const NAV_ABOUT = \{[\s\S]*?\};\n/, /  const navHref = .*\n/,
  /  const NAV_TABS = \[[\s\S]*?\n  function renderTabs\(\) \{[\s\S]*?\n  \}\n/
].map(part).join("\n");

function bar(route: string, opts: { can?: (cap: string) => boolean; clients?: boolean; urgent?: number; late?: number } = {}) {
  const tabs: any = { innerHTML: "" };
  const $ = (sel: string) => (sel === "#top-tabs" ? tabs : null);
  const A: any = { can: opts.can ?? (() => true), db: { clientsEnabled: opts.clients ?? true }, fmtNum: String, respondUrgent: () => opts.urgent ?? 0, fuLateMine: () => opts.late ?? 0 };
  const ctx = vm.createContext({ A, $, esc: (s: unknown) => String(s ?? ""), icon: (n: string) => `[${n}]`, navRoute: () => route, canViewCompanyKnowledge: () => false });
  vm.runInContext(`${source}\nrenderTabs(); globalThis.out = { pages: NAV_GROUPS.flatMap(g => navGroupItems(...g).map(n => n[0])), about: Object.keys(NAV_ABOUT), tabs: NAV_TABS };`, ctx);
  const links = [...tabs.innerHTML.matchAll(/<a [^>]*href="([^"]*)"([^>]*)>([^<]*)/g)].map((m: any) => ({ href: m[1], on: m[2].includes("aria-current"), label: m[3] }));
  return { out: (ctx as any).out, html: tabs.innerHTML as string, links, on: links.filter(l => l.on).map(l => l.label) };
}

test("the bar is one flat row of the main pages, and every tab is also in All pages", () => {
  const { out, links } = bar("home");
  assert.deepEqual(links.map(l => l.label), ["Home", "Pursuits", "Proposals", "Partners", "Contacts", "Roadmap", "Financials"]);
  for (const t of out.tabs) assert.ok(out.pages.includes(t), t);
  assert.equal(new Set(out.pages).size, out.pages.length, "no page is listed twice");
  assert.deepEqual([...out.pages].sort(), [...out.about].sort(), "every page in All pages has one line saying what it is for");
  for (const gone of ["dashboard", "pipeline"]) assert.ok(!out.pages.includes(gone), `${gone} is folded into Home and Pursuits`);
});

test("the current page is marked, and a page without a tab gets one while it is open", () => {
  assert.deepEqual(bar("contacts").on, ["Contacts"]);
  const cal = bar("calendar");
  assert.deepEqual(cal.on, ["Calendar"]);
  assert.equal(cal.links.length, 8);
  assert.deepEqual(bar("users").on, ["Settings"], "Users is a section of Settings");
  assert.deepEqual(bar("account").on, [], "Account security is in the account menu");
});

test("late work shows as a count on Home, and on its own page while that is open, with words for screen readers", () => {
  assert.match(bar("pursuits", { urgent: 3, late: 2 }).html, /^<a [^>]*>Home<span class="count" title="Needs attention">5<span class="sr-only"> need attention<\/span><\/span><\/a>/);
  assert.match(bar("respond", { urgent: 3 }).html, /Respond-by<span class="count" title="Overdue or due within 24 hours">3/);
  assert.doesNotMatch(bar("home").html, /class="count"/);
});

test("pages a role can't open get no tab", () => {
  assert.deepEqual(bar("settings", { can: () => false, clients: false }).on, []);
  assert.deepEqual(bar("import", { can: c => c === "import" }).on, ["Import"]);
});

test("the markup has the All pages button, the tabs, one search and the panel, each named for screen readers", () => {
  const top = /<header class="topbar">[\s\S]*?<\/header>/.exec(index)![0];
  const order = ['id="rail-toggle"', 'class="brand"', 'id="top-tabs"', 'id="top-search"', 'id="qc-wrap"', 'id="user-wrap"'].map(s => top.indexOf(s));
  assert.ok(order.every(i => i >= 0) && [...order].sort((a, b) => a - b).join() === order.join(), "in reading order");
  assert.match(top, /<nav class="tabs-top" id="top-tabs" aria-label="Main pages"><\/nav>/);
  assert.match(index, /<aside class="rail" id="rail">\s*<div class="rail-head"><h2 class="rail-title">All pages<\/h2><input type="search" class="rail-find" id="rail-find" placeholder="Find a page" aria-label="Find a page"/);
  assert.match(index, /id="rail-none" role="status" hidden>No page matches\./);
  assert.doesNotMatch(index, /id="subnav"|id="areas"/, "no second row of pages");
});

test("All pages: the search box narrows the list by name or description, hides empty groups and says when nothing matches", () => {
  const link = (t: string) => ({ textContent: t, hidden: false });
  const groups = [[link("Pursuits Table, board and timeline"), link("Proposals Pursuits being written")], [link("Roadmap Capabilities on a timeline")]].map(links => ({ links, hidden: false }));
  const none = { hidden: true }, nav = {};
  const $ = (s: string) => (s === "#nav" ? nav : none);
  const $$ = (s: string, root: any) => (s === ".nav-group" ? groups : root.links);
  const fn = vm.runInNewContext(`(${part(/  function filterPages\(q\) \{[\s\S]*?\n  \}\n/).trim()})`, { $, $$ });
  const shown = () => groups.flatMap(g => (g.hidden ? [] : g.links.filter(l => !l.hidden).map(l => l.textContent.split(" ")[0])));
  fn("TIMELINE"); assert.deepEqual(shown(), ["Pursuits", "Roadmap"]);
  fn("board time"); assert.deepEqual(shown(), ["Pursuits"]); assert.equal(groups[1].hidden, true);
  fn("zzz"); assert.deepEqual(shown(), []); assert.equal(none.hidden, false);
  fn(""); assert.equal(shown().length, 3); assert.equal(none.hidden, true);
});

test("one Pursuits page: it opens on the layout used last, and an old #/pipeline link still opens the board", () => {
  const src = part(/  const PIPE_MODES = .*\n  const pipeMode = .*\n/);
  const mode = (route: string, prefs: any) => vm.runInNewContext(`${src}; pipeMode()`, { rawRoute: () => route, A: { prefs } });
  assert.equal(mode("pursuits", { pipeMode: "board" }), "list");
  assert.equal(mode("pipeline", { pipeMode: "board" }), "board");
  assert.equal(mode("pipeline", { pipeMode: "list" }), "list");
  for (const m of ["list", "board", "timeline"]) for (const r of ["pursuits", "pipeline"]) assert.equal(mode(r, { pipeMode: "board", pursuitLayout: m }), m);
  assert.equal(mode("pursuits", { pursuitLayout: "constructor" }), "list");
});

test("the search keeps the room the bar has left, and the tabs fold into All pages at one width in the script and the sheet", () => {
  assert.match(shell, /\.top-search \{ order: 0; flex: 1 1 320px; min-width: 200px; max-width: 720px;/);
  assert.match(shell, /\.top-search input \{\s*height: 40px;/);
  assert.match(client, /matchMedia\("\(max-width: 1100px\)"\)/);
  assert.match(shell, /@media \(max-width: 1100px\) \{\s+\.tabs-top \{ display: none; \}/);
  assert.match(shell, /\.rail-toggle \{ display: inline-flex;/, "the button shows at every width");
});

test("wide tables never break a figure or shrink a column to a letter", () => {
  assert.match(comps, /@container view \(max-width: 1100px\) \{\s+body\.iq-app \.table-wrap:has\(> :is\(\.fin-table, \.fin-brk-table\)\) \{ overflow-x: auto; \}/);
  assert.match(comps, /:is\(\.fin-table, \.fin-brk-table, \.cr-table\) :is\(th, td\) \{ overflow-wrap: normal; \}/);
});
