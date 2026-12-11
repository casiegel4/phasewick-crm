// Batch 3: Cmd+K / Ctrl+K command bar (public/command-bar.js). Runs the real script in a node vm against the tiny fake
// DOM in fake-dom.ts with a fake window.App: the shortcut opens and Esc closes (focus restored), typing in a field is never
// taken over, a query hits the existing GET /api/search and Enter / click opens the record, a create opens the existing
// New flow, disallowed creates and pages are not offered, and every title is escaped. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { El, FakeDocument, FakeEvent, Target, dispatch, flush, keydown } from "./fake-dom.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const HOSTILE = '<img src=x onerror="alert(1)">';
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

const SEARCH_DATA = {
  q: "harbor", limit: 5, groups: [
    { type: "pursuits", label: "Pursuits", total: 1, items: [{ id: "o9", title: `Harborline ${HOSTILE} pursuit`, sub: "Fictional Agency · Capture", href: "#/pursuit/o9" }] },
    { type: "partners", label: "Partners", total: 1, items: [{ id: "p1", title: "Harborline Sample Works", sub: "Sub · FAKEREGID1", href: "#/partner/p1" }] },
    { type: "activity", label: "Activity", total: 1, scope: "mine", items: [{ id: "9", title: "Created partner", sub: "2026-10-01", href: null }] }
  ]
};

interface RigOpts { mac?: boolean; create?: boolean; nav?: Array<[string, string, string]>; memory?: { enabled: boolean; canUse: boolean }; data?: unknown; fail?: number; chatHome?: boolean }
function rig(o: RigOpts = {}) {
  const doc = new FakeDocument();
  doc.body.innerHTML = `<div id="shell"><main id="view" tabindex="-1"><button type="button" id="opener">Somewhere</button>
    <input id="field" type="text"><textarea id="ta"></textarea><select id="sel"><option>a</option></select><div id="ce" contenteditable="true">x</div>
    <textarea id="composer" data-cmdk-ok=""></textarea></main></div>`;
  const calls: string[] = [], announced: string[] = [], ran: string[] = [];
  let fails = o.fail || 0;
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const location = { hash: "#/dashboard" };
  const views: Record<string, object> = {};
  for (const v of ["home", "dashboard", "pipeline", "respond", "followups", "calendar", "partners", "contacts", "settings", "account", "search", "memory"]) views[v] = {};
  const A: any = {
    user: { id: 1, name: "Pat Example", role: o.create === false ? "Viewer" : "Admin" },
    db: { chatHome: o.chatHome !== false },
    views, esc,
    icon: (n: string) => `<svg class="i" data-icon="${n}"></svg>`,
    matches: (q: string, ...fields: unknown[]) => { const w = String(q || "").toLowerCase().split(/\s+/).filter(Boolean); const hay = fields.flat().join(" ").toLowerCase(); return w.every(x => hay.includes(x)); },
    fmtNum: (n: number) => String(n),
    plural: (n: number, w: string, pl?: string) => `${n} ${n === 1 ? w : pl || w + "s"}`,
    can: (perm: string) => perm === "create" ? o.create !== false : false,
    navDestinations: () => o.nav || [["dashboard", "Dashboard", "home"], ["pipeline", "Pipeline", "board"], ["respond", "Respond-by", "timer"], ["followups", "Follow-ups", "checkCircle"], ["calendar", "Calendar", "calendar"], ["partners", "Partners", "partners"], ["contacts", "Contacts", "user"], ["settings", "Settings", "sliders"]],
    quickCreateItems: () => [["new-pursuit", "New pursuit", "board"], ["new-partner", "New partner", "partners"], ["rb-new", "New Respond-by item", "timer"], ["fu-new", "New follow-up", "checkCircle"]],
    actions: { "new-pursuit": () => ran.push("new-pursuit"), "new-partner": () => ran.push("new-partner"), "rb-new": () => ran.push("rb-new"), "fu-new": () => ran.push("fu-new:" + doc.activeElement.id) },
    aiMemory: o.memory ? { enabled: () => o.memory!.enabled, canUse: () => o.memory!.canUse } : undefined,
    api: async (_m: string, url: string) => { calls.push(url); if (fails > 0) { fails--; throw new Error("Network down"); } return o.data || SEARCH_DATA; },
    announce: (s: string) => announced.push(s),
    placeLive() {}, render() {}, restoreFocus() {},
    ui: { errorText: (e: any) => String(e?.message || e) }
  };
  const win: any = new Target();
  doc.defaultView = win;
  Object.assign(win, { App: A, document: doc, location, navigator: { platform: o.mac ? "MacIntel" : "Win32" }, URLSearchParams, setTimeout, clearTimeout, console });
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read("command-bar.js"), win, { filename: "command-bar.js" });
  const $ = (s: string) => doc.querySelector(s) as El;
  return { doc, A, win, calls, announced, ran, location, $ };
}
type Rig = ReturnType<typeof rig>;
const ctrlK = (el: El, init: Partial<FakeEvent> = {}) => keydown(el, "k", { ctrlKey: true, ...init });
const bar = (r: Rig) => r.$("dialog.cmdk");
const input = (r: Rig) => r.$(".cmdk-input");
const options = (r: Rig) => r.doc.querySelectorAll('.cmdk-list [role="option"]');
const optTitles = (r: Rig) => options(r).map(o => o.querySelector(".cmdk-title")!.textContent);
const groupLabels = (r: Rig) => r.doc.querySelectorAll(".cmdk-head").map(h => h.textContent);
async function type(r: Rig, text: string) {
  input(r).value = text;
  dispatch(input(r), new FakeEvent("input"));
  await wait(200);
  await flush();
}

test("Ctrl+K opens the bar (Cmd+K on a Mac); it is a labelled combobox over a listbox; Esc closes and focus goes back", () => {
  const r = rig();
  const opener = r.$("#opener");
  opener.focus();
  const ev = ctrlK(opener);
  assert.equal(ev.defaultPrevented, true, "the browser's own Ctrl+K is not run");
  assert.ok(bar(r), "bar open");
  assert.equal(r.A.commandBar.isOpen(), true);
  assert.equal(bar(r).getAttribute("aria-label"), "Command bar");
  const inp = input(r);
  assert.equal(r.doc.activeElement, inp, "focus moves into the input");
  assert.equal(inp.getAttribute("role"), "combobox");
  assert.equal(inp.getAttribute("aria-controls"), "cmdk-list");
  assert.equal(inp.getAttribute("aria-expanded"), "true");
  assert.equal(r.$("#cmdk-list").getAttribute("role"), "listbox");
  assert.equal(inp.getAttribute("aria-activedescendant"), "cmdk-opt-0", "first row is active so Enter works at once");
  assert.equal(r.$("#cmdk-opt-0").getAttribute("aria-selected"), "true");

  keydown(inp, "Escape");
  assert.equal(bar(r), null, "Esc closes and removes the bar");
  assert.equal(r.A.commandBar.isOpen(), false);
  assert.equal(r.doc.activeElement, opener, "focus restored to where it was");

  // Cmd+K is the Mac shortcut; Ctrl+K there (and Cmd+K elsewhere) is left alone. Shift/Alt variants never open.
  const mac = rig({ mac: true });
  assert.equal(ctrlK(mac.$("#opener")).defaultPrevented, false);
  assert.equal(bar(mac), null);
  keydown(mac.$("#opener"), "k", { metaKey: true });
  assert.ok(bar(mac), "Cmd+K opens on a Mac");
  const win = rig();
  keydown(win.$("#opener"), "k", { metaKey: true });
  assert.equal(bar(win), null, "Cmd+K is not the shortcut off a Mac");
  ctrlK(win.$("#opener"), { shiftKey: true });
  assert.equal(bar(win), null);
  keydown(win.$("#opener"), "K", { ctrlKey: true });
  assert.ok(bar(win), "capital K (caps lock) still opens");
});

test("Tab stays inside the bar; Ctrl+K again or a backdrop click closes it", () => {
  const r = rig();
  r.$("#opener").focus();
  ctrlK(r.$("#opener"));
  const inp = input(r);
  const tab = keydown(inp, "Tab");
  assert.equal(tab.defaultPrevented, true, "the only control wraps to itself");
  assert.equal(r.doc.activeElement, inp);
  ctrlK(inp);
  assert.equal(bar(r), null, "Ctrl+K inside the bar closes it");
  assert.equal(r.doc.activeElement, r.$("#opener"));
  ctrlK(r.$("#opener"));
  dispatch(bar(r), new FakeEvent("click"));
  assert.equal(bar(r), null, "clicking the backdrop (the dialog itself) closes it");
});

test("typing is never taken over: inputs, textareas, selects, contenteditable and open dialogs keep Ctrl+K", () => {
  const r = rig();
  for (const id of ["field", "ta", "sel", "ce"]) {
    const el = r.$(`#${id}`);
    el.value = "half-typed";
    el.focus();
    const ev = ctrlK(el);
    assert.equal(ev.defaultPrevented, false, `${id}: the key is left to the field`);
    assert.equal(bar(r), null, `${id}: bar stays closed`);
    assert.equal(r.doc.activeElement, el, `${id}: focus not stolen`);
  }
  const empty = r.$("#field");
  empty.value = "";
  assert.equal(ctrlK(empty).defaultPrevented, false, "an empty ordinary field still keeps it");
  assert.equal(bar(r), null);

  // A dialog (New pursuit, a confirm…) is open: never on top of it, from inside or outside.
  const dlg = r.doc.createElement("dialog");
  dlg.setAttribute("open", "");
  dlg.innerHTML = `<input id="dlg-field">`;
  r.doc.body.appendChild(dlg);
  ctrlK(r.$("#dlg-field"));
  assert.equal(bar(r), null);
  ctrlK(r.$("#opener"));
  assert.equal(bar(r), null, "not while any dialog is open");
  dlg.remove();

  // The Chat Home landing composer opts in, but only while nothing is typed in it.
  const composer = r.$("#composer");
  composer.value = "draft question";
  composer.focus();
  assert.equal(ctrlK(composer).defaultPrevented, false);
  assert.equal(bar(r), null, "text in the composer: left alone");
  composer.value = "";
  ctrlK(composer);
  assert.ok(bar(r), "empty landing composer: the bar opens");
  keydown(input(r), "Escape");
  assert.equal(r.doc.activeElement, composer, "and focus goes back to the composer");
});

test("empty query: Go to lists reachable pages (Chat Home first), Create lists the allowed New actions", () => {
  const r = rig({ memory: { enabled: true, canUse: true } });
  ctrlK(r.$("#opener"));
  assert.deepEqual(groupLabels(r), ["Go to", "Create"]);
  const titles = optTitles(r);
  assert.equal(titles[0], "Chat Home");
  for (const t of ["Dashboard", "Pipeline", "Respond-by", "Follow-ups", "Calendar", "Partners", "Contacts", "Settings", "What the AI remembers", "Account security", "New pursuit", "New partner", "New Respond-by item", "New follow-up"]) assert.ok(titles.includes(t), t);
  // Words beyond the label find a page: "pursuits" → Pipeline, "rfi" → Respond-by.
  input(r).value = "pursuits";
  dispatch(input(r), new FakeEvent("input"));
  assert.ok(optTitles(r).includes("Pipeline"));
  input(r).value = "rfi";
  dispatch(input(r), new FakeEvent("input"));
  assert.equal(optTitles(r)[0], "Respond-by");
});

test("disallowed creates and pages are not offered", () => {
  // A Viewer (no create permission) whose rail has no Settings, with AI memory off.
  const r = rig({ create: false, nav: [["dashboard", "Dashboard", "home"], ["pipeline", "Pipeline", "board"], ["followups", "Follow-ups", "checkCircle"]], memory: { enabled: false, canUse: false } });
  ctrlK(r.$("#opener"));
  assert.deepEqual(groupLabels(r), ["Go to"], "no Create group at all");
  const titles = optTitles(r);
  assert.ok(!titles.some(t => /^New /.test(t)), titles.join());
  assert.ok(!titles.includes("Settings"));
  assert.ok(!titles.includes("What the AI remembers"));
  input(r).value = "new";
  dispatch(input(r), new FakeEvent("input"));
  assert.ok(!optTitles(r).some(t => /^New /.test(t)));

  // Memory on but not for this role; a nav id with no view is not offered either; no Chat Home without the flag.
  const m = rig({ chatHome: false, memory: { enabled: true, canUse: false }, nav: [["dashboard", "Dashboard", "home"], ["sources", "External feed", "globe"]] });
  ctrlK(m.$("#opener"));
  const t2 = optTitles(m);
  assert.ok(!t2.includes("What the AI remembers"));
  assert.ok(!t2.includes("External feed"), "no view, no jump");
  assert.ok(!t2.includes("Chat Home"));
  // A create whose handler does not exist is never listed.
  const n = rig();
  delete n.A.actions["new-partner"];
  ctrlK(n.$("#opener"));
  assert.ok(!optTitles(n).includes("New partner"));
});

test("a query hits the existing /api/search; records are grouped and escaped; Enter opens the record", async () => {
  const r = rig();
  ctrlK(r.$("#opener"));
  await type(r, "harbor");
  assert.deepEqual(r.calls, ["/api/search?q=harbor&limit=5"]);
  assert.deepEqual(groupLabels(r), ["Pursuits", "Partners"], "linked record groups only (activity rows without a link are skipped)");
  const list = r.$("#cmdk-list");
  assert.equal(list.querySelector("img"), null, "hostile title is text, not markup");
  assert.ok(list.textContent.includes(`Harborline ${HOSTILE} pursuit`));
  assert.ok(list.innerHTML.includes("&lt;img src=x"), list.innerHTML);
  assert.ok(list.textContent.includes("Fictional Agency · Capture"));
  assert.ok(!list.textContent.includes("FAKEREGID1"), "partner sub-lines (registration ids) are not shown");
  const kinds = r.doc.querySelectorAll(".cmdk-kind").map(k => k.textContent);
  assert.deepEqual(kinds, ["Pursuit", "Partner"]);
  assert.equal(optTitles(r).at(-1), "See all results for “harbor”");
  assert.match(r.announced.at(-1)!, /2 records found/);

  // First row is active; ArrowDown moves to the partner; Enter opens it.
  const inp = input(r);
  assert.equal(inp.getAttribute("aria-activedescendant"), "cmdk-opt-0");
  keydown(inp, "ArrowDown");
  assert.equal(inp.getAttribute("aria-activedescendant"), "cmdk-opt-1");
  keydown(inp, "Enter");
  assert.equal(r.location.hash, "#/partner/p1");
  assert.equal(bar(r), null, "bar closes after choosing");

  // Enter right away opens the top record; "See all" opens the results page.
  const e = rig();
  ctrlK(e.$("#opener"));
  await type(e, "harbor");
  keydown(input(e), "Enter");
  assert.equal(e.location.hash, "#/pursuit/o9");
  const s = rig();
  ctrlK(s.$("#opener"));
  await type(s, "harbor");
  keydown(input(s), "ArrowUp");
  keydown(input(s), "Enter");
  assert.equal(s.location.hash, "#/search?q=harbor");
});

test("clicking a record row opens it; one-character queries do not search", async () => {
  const r = rig();
  ctrlK(r.$("#opener"));
  await type(r, "h");
  assert.deepEqual(r.calls, [], "under two characters: no request");
  await type(r, "harbor");
  const row = options(r).find(o => o.textContent.includes("Harborline Sample Works"))!;
  row.querySelector(".cmdk-title")!.click();
  assert.equal(r.location.hash, "#/partner/p1");
});

test("a create action opens the existing New flow, after focus is back where it was", () => {
  const r = rig();
  r.$("#opener").focus();
  ctrlK(r.$("#opener"));
  input(r).value = "follow";
  dispatch(input(r), new FakeEvent("input"));
  assert.equal(optTitles(r)[0], "Follow-ups");
  const i = optTitles(r).indexOf("New follow-up");
  assert.ok(i > 0);
  for (let k = 0; k < i; k++) keydown(input(r), "ArrowDown");
  keydown(input(r), "Enter");
  assert.deepEqual(r.ran, ["fu-new:opener"], "fu-new ran once, with focus already restored (its dialog hands focus back there)");
  assert.equal(bar(r), null);
  assert.equal(r.location.hash, "#/dashboard", "no navigation for a create");
});

test("a failed search shows the error with Retry (no stuck Searching…); Retry searches again", async () => {
  const r = rig({ fail: 1 });
  ctrlK(r.$("#opener"));
  await type(r, "harbor");
  const status = r.$(".cmdk-status");
  assert.match(status.textContent, /Search failed: Network down/);
  assert.ok(!status.textContent.includes("Searching"));
  assert.equal(r.announced.at(-1), "Search failed.");
  r.$(".cmdk-retry").click();
  await flush();
  assert.equal(r.calls.length, 2);
  assert.ok(optTitles(r).includes(`Harborline ${HOSTILE} pursuit`));
  assert.equal(status.textContent, "");
  assert.equal(r.doc.activeElement, input(r), "focus back in the input after Retry");
});

test("no matching records says so calmly; the query itself is escaped everywhere", async () => {
  const r = rig({ data: { q: "x", limit: 5, groups: [{ type: "partners", label: "Partners", total: 0, items: [] }] } });
  ctrlK(r.$("#opener"));
  await type(r, `zz${HOSTILE}`);
  assert.equal(r.$("#cmdk-list").querySelector("img"), null);
  assert.match(r.$(".cmdk-status").textContent, /^No records match “zz<img/);
  assert.equal(r.$(".cmdk-status").querySelector("img"), null);
  assert.equal(optTitles(r).at(-1), `See all results for “zz${HOSTILE}”`);
});

test("static: loaded on every install after clients.js; CSS uses tokens; no new API; one reduced-motion block", () => {
  const index = read("index.html");
  assert.ok(index.indexOf('<script src="/clients.js"></script>') < index.indexOf('<script src="/command-bar.js"></script>'));
  const js = read("command-bar.js");
  assert.ok(!/eval\(|new Function|document\.write/.test(js));
  assert.match(js, /\/api\/search\?/);
  assert.equal((js.match(/A\.api\(/g) || []).length, 1, "the only request is the existing search");
  const client = read("client.js");
  assert.match(client, /A\.navDestinations = \(\) => NAV_GROUPS\.flatMap\(\(\[group, items\]\) => navGroupItems\(group, items\)/);
  assert.match(client, /const shown = navGroupItems\(group, items\);/, "the rail and the bar share one permission gate");
  const css = read("styles.css");
  assert.match(css, /dialog\.cmdk \{/);
  assert.match(css, /\.cmdk-opt:hover, \.cmdk-opt\.active \{ background: var\(--primary-soft\); \}/);
  assert.equal((css.match(/@media \(prefers-reduced-motion: reduce\)/g) || []).length, 1);
  const block = css.slice(css.indexOf("Batch 3: Cmd+K"), css.indexOf("/* ---------- FOR-28 G10: readable small text"));
  assert.ok(block.length > 500);
  assert.doesNotMatch(block, /#[0-9a-f]{3,6}\b/i, "colors come from tokens");
});
