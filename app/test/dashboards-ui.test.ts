// Dashboards on Home (public/dashboards.js): the tabs, filters, editor, sharing and the New dashboard page. The real core.js,
// ui-kit.js, layout-dnd.js, home.js and dashboards.js run in a node vm against the fake DOM. What widgets draw and the
// "Build your own" dialog have their own tests, so both are small stubs here, as is the server. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { El, FakeDocument, FakeEvent, Target, dispatch, flush } from "./fake-dom.js";

const read = (f: string) => fs.readFileSync(path.join(APP_ROOT, "public", f), "utf8");
const HOSTILE = '<img src=x onerror="alert(1)">';
const w = (id: string, type: string, width: number, opts?: unknown) => ({ id, type, w: width, ...(opts ? { opts } : {}) });

interface Opts { rows?: any[]; shared?: any[]; hash?: string; store?: Record<string, string>; fail?: (m: string, u: string) => { status?: number; message: string } | null; db?: Record<string, unknown> }
function rig(o: Opts = {}) {
  const doc = new FakeDocument();
  doc.body.innerHTML = `<main id="view"></main><div id="live"></div>`;
  const store = o.store || {}, win: any = new Target();
  let hash = o.hash || "#/home";
  // As in a browser: setting the address fires hashchange, replaceState does not, and window's own listeners run in the
  // order they were added, whatever their capture flag.
  const fire = () => { const e = new FakeEvent("hashchange"); for (const l of win.listeners.hashchange || []) l.fn(e); };
  const location = { origin: "https://crm.example.test", pathname: "/", get hash() { return hash; }, set hash(v: string) { if (v !== hash) { hash = v; fire(); } } };
  doc.defaultView = win;
  Object.assign(win, {
    document: doc, location, history: { replaceState: (_a: unknown, _b: unknown, h: string) => { hash = h; } }, console, URLSearchParams, setTimeout, clearTimeout, setImmediate, performance,
    setInterval: () => 0, clearInterval() {}, requestAnimationFrame: (fn: (t: number) => void) => setImmediate(() => fn(0)), Event: FakeEvent,
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } },
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }), innerWidth: 1280, innerHeight: 800, CSS: { escape: (s: string) => s }
  });
  win.window = win;
  vm.createContext(win);
  const run = (f: string) => vm.runInContext(read(f), win, { filename: f });
  run("core.js");
  run("ui-kit.js");
  const A = win.App;
  const said: string[] = [], toasts: string[] = [], drawn: any[] = [], built: any[] = [], dialogs: any[] = [], calls: any[] = [], order: string[] = [];
  Object.assign(A, {
    views: {}, actions: {}, user: { id: 1, name: "Pat Example", role: "Member" }, caps: { read: true }, route: () => "home",
    db: Object.assign({ pursuits: [], team: [] }, o.db), toast: (m: string) => toasts.push(m), announce: (m: string) => said.push(m),
    confirm: (c: any) => dialogs.push(Object.assign({ kind: "confirm" }, c)), confirmDiscard: (fn: () => void) => dialogs.push({ kind: "discard", onConfirm: fn }),
    openDialog: (d: any) => {
      const dlg = doc.createElement("dialog") as El;
      dlg.innerHTML = `${d.body}${d.footer}`;
      doc.body.appendChild(dlg);
      const api = { close: () => dlg.remove(), markClean() {} };
      dialogs.push({ kind: "dialog", ...d, dlg });
      if (d.onMount) d.onMount(dlg, api);
      return api;
    },
    firstRun: { mount: (el: El) => { order.push("firstRun"); el.innerHTML = `<p class="fr">Setup</p>`; } }
  });
  const T = (key: string, name: string, widgets: any[]) => ({ key, name, desc: `${name} things`, layout: { widgets } });
  A.dashWidgets = {
    CATALOG: Object.assign(Object.create(null), {
      "kpi-open": { type: "kpi-open", label: "Open pursuits", group: "Numbers", desc: "How many", min: 3, w: 3 },
      funnel: { type: "funnel", label: "Pipeline by stage", group: "Charts", desc: "Stages", min: 6, w: 6 },
      history: { type: "history", label: "Value over time", group: "Charts", desc: "By day", min: 6, w: 12 },
      today: { type: "today", label: "What needs you today", group: "Lists", desc: "To do", min: 6, w: 8 }
    }),
    GROUPS: ["Numbers", "Charts", "Lists"], WIDTHS: [[3, "Quarter"], [4, "Third"], [6, "Half"], [8, "Two thirds"], [12, "Full"]],
    TEMPLATES: {
      today: T("today", "Today", [w("a", "kpi-open", 3), w("b", "today", 8)]), pipeline: T("pipeline", "Pipeline", [w("a", "funnel", 6)]),
      financials: T("financials", "Financials", [w("a", "history", 12)]), leadership: T("leadership", "Leadership", [w("a", "kpi-open", 3)]),
      partners: T("partners", "Roadmap and partners", [w("a", "funnel", 6)]), blank: T("blank", "Blank", [])
    },
    thumb: () => `<svg aria-hidden="true"></svg>`,
    minWidth: (x: any) => (x.type === "custom" ? (x.opts.as === "number" ? 3 : 6) : A.dashWidgets.CATALOG[x.type].min),
    meta: (x: any) => ({ label: x.type === "custom" ? x.opts.title : A.dashWidgets.CATALOG[x.type].label, min: 3 }),
    context: (filters: any) => ({ filters }),
    html: (x: any, ctx: any) => `<section class="iq-card dash-card"><h2>${A.esc(A.dashWidgets.meta(x).label)}</h2><span class="f">${A.esc(JSON.stringify(ctx.filters))}</span></section>`,
    mount: (_el: El, x: any) => { order.push("widgets"); drawn.push(x.type); },
    filterOptions: () => ({ owner: [{ value: "t1", label: "Avery Example" }], role: [{ value: "Prime", label: "Prime" }], period: [{ value: "fy", label: "This fiscal year" }], client: [{ value: "4", label: "Example Client" }] })
  };
  A.dashBuilder = { open: (x: any) => built.push(x) };
  const server: any[] = JSON.parse(JSON.stringify(o.rows || []));
  let n = 0;
  A.api = async (m: string, u: string, body?: any) => {
    calls.push([m, u, body && JSON.parse(JSON.stringify(body))]);
    const f = o.fail && o.fail(m, u);
    if (f) throw Object.assign(new Error(f.message), { status: f.status });
    if (u === "/api/dashboards/shared") return { items: o.shared || [] };
    if (m === "GET" && u === "/api/dashboards") return { items: server };
    if (m === "POST" && u === "/api/dashboards") { const row = { id: `n${++n}`, base: "", shared: false, hidden: false, ...body }; server.push(row); return row; }
    const id = u.split("/")[3], row = server.find(r => r.id === id) || (o.shared || []).find(r => r.id === id);
    if (!row) throw Object.assign(new Error("Not found."), { status: 404 });
    if (m === "PUT") return Object.assign(row, body), { ...row };
    if (m === "DELETE") { server.splice(server.indexOf(row), 1); return { ok: true }; }
    if (m === "POST") { const c = { id: `c${++n}`, base: "", name: `Copy of ${row.name}`, layout: row.layout, shared: false, hidden: false }; server.push(c); return c; }
    return row;
  };
  // client.js loads first: its listener draws the page through A.render.
  const pages: string[] = [];
  A.render = () => { pages.push(hash); if (hash.startsWith("#/home")) A.views.home.render(doc.querySelector("#view")); };
  win.addEventListener("hashchange", () => A.render());
  run("layout-dnd.js");
  run("home.js");
  run("dashboards.js");
  const view = doc.querySelector("#view") as El;
  const render = async () => { await A.views.home.render(view); await flush(); };
  const $ = (s: string) => view.querySelector(s) as El, $$ = (s: string) => view.querySelectorAll(s);
  const hit = async (act: string, i = 0) => { const b = $$(`[data-dsh="${act}"]`)[i]; assert.ok(b, `button ${act}`); b.click(); await flush(); };
  const set = (sel: string, v: string, type: string, i = 0) => { const e = $$(sel)[i]; e.value = v; dispatch(e, new FakeEvent(type)); };
  const go = async (h: string) => { location.hash = h; await flush(); };
  const types = () => Array.from(A.dashboards.state.draft.layout.widgets, (x: any) => x.type); // an array of this realm
  return { A, win, view, render, $, $$, hit, set, go, types, pages, said, toasts, drawn, built, dialogs, calls, order, store, server, location, last: () => calls[calls.length - 1] };
}
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, name: `Board ${id}`, base: "", layout: { widgets: [w("k", "kpi-open", 3)] }, shared: false, hidden: false, ...over });

test("tabs: the four ready-made ones, then own, then New; a person's version takes the ready-made one's place; hidden ones are left out", async () => {
  const r = rig({ rows: [row("d1", { name: HOSTILE }), row("d2", { base: "pipeline", name: "My pipeline" }), row("d3", { base: "leadership", hidden: true })] });
  await r.render();
  assert.deepEqual(r.$$(".dsh-tabs a").map(a => a.textContent), ["Today", "My pipeline", "Financials", HOSTILE, "New"]);
  assert.deepEqual(r.$$(".dsh-tabs a").map(a => a.getAttribute("href")), ["#/home/today", "#/home/pipeline", "#/home/financials", "#/home/d1", "#/home/new"]);
  assert.equal(r.$(".dsh-tabs [aria-current]").textContent, "Today");
  assert.equal(r.view.querySelector("img"), null, "names are escaped");
  await r.go("#/home/pipeline");
  assert.equal(r.$(".dsh-tabs [aria-current]").textContent, "My pipeline");
  assert.equal(r.$$(".dsh-cell").length, 1);
});

test("setup steps sit above Today and only there; Home reopens the tab last used", async () => {
  const r = rig();
  await r.render();
  assert.deepEqual(r.order.slice(0, 2), ["firstRun", "widgets"]);
  assert.equal(r.$("#home-main").hidden, false);
  await r.go("#/home/financials");
  assert.equal(r.$("#home-main").hidden, true);
  await r.go("#/home");
  assert.equal(r.$(".dsh-tabs [aria-current]").textContent, "Financials");
});

test("if saved dashboards cannot load, the ready-made ones still work and there is a way to try again", async () => {
  let down = true;
  const r = rig({ rows: [row("d1")], fail: (_m, u) => (down && u === "/api/dashboards" ? { message: "Request failed" } : null) });
  await r.render();
  assert.equal(r.$$(".dsh-cell").length, 2);
  assert.match(r.$(".dsh-note").textContent, /could not load\. The ready-made ones still work/);
  down = false;
  await r.hit("reload");
  assert.equal(r.view.querySelector(".dsh-note"), null);
  assert.ok(r.$$(".dsh-tabs a").some(a => a.textContent === "Board d1"));
});

test("a person with their own versions sees a loading line first, never the ready-made one by mistake", async () => {
  const r = rig({ rows: [row("d2", { base: "today", name: "Mine" })], store: { "phasewick-dash-own:1": "1" } });
  const p = r.A.views.home.render(r.view);
  assert.ok(r.$(".dsh-loading"));
  assert.equal(r.$$(".dsh-cell").length, 0);
  await p;
  assert.equal(r.$(".dsh-tabs [aria-current]").textContent, "Mine");
});

test("filter chips: Client only with clients on; a choice redraws the widgets and stays on that tab", async () => {
  const r = rig();
  await r.render();
  assert.deepEqual(r.$$(".dsh-chips select").map(s => s.dataset.filter), ["owner", "role", "period"]);
  r.set('.dsh-chips [data-filter="owner"]', "t1", "input");
  assert.ok(r.$$(".dsh-cell .f").every(f => f.textContent === '{"owner":"t1"}'));
  await r.go("#/home/pipeline");
  assert.equal(r.$(".f").textContent, "{}");
  await r.go("#/home/today");
  assert.equal(r.$(".f").textContent, '{"owner":"t1"}');
  const c = rig({ db: { clientsEnabled: true } });
  await c.render();
  assert.ok(c.$('.dsh-chips [data-filter="client"]'));
});

test("editor: add, move, resize and remove, then Done saves the person's version of a ready-made tab", async () => {
  const r = rig();
  await r.render();
  await r.hit("edit");
  assert.ok(r.$("[data-dsh-editor]"));
  assert.ok(r.$$(".dsh-body").every(b => b.hasAttribute("inert")), "links inside widgets do nothing while editing");
  const added = r.$$('[data-dsh="add"]');
  assert.deepEqual(added.map(b => [b.dataset.type, b.disabled]), [["kpi-open", true], ["funnel", false], ["history", false], ["today", true]]);
  await r.hit("add", 1);
  assert.deepEqual(r.types(), ["kpi-open", "today", "funnel"]);
  assert.equal(r.$$('[data-dsh="add"]')[1].disabled, true, "marked Added");
  await r.hit("earlier", 2);
  assert.deepEqual(r.types(), ["kpi-open", "funnel", "today"]);
  assert.deepEqual(r.$$(".dsh-cell").map(c => c.dataset.layoutLabel), ["Open pursuits", "Pipeline by stage", "What needs you today"], "the page follows");
  await r.hit("earlier", 0);
  assert.match(r.said[r.said.length - 1], /already first/);
  // Widths never go under what the widget needs.
  assert.deepEqual(r.$$("[data-dsh-width]").map(s => s.children.map(o => Number(o.value || o.getAttribute("value")))), [[3, 4, 6, 8, 12], [6, 8, 12], [6, 8, 12]]);
  r.set("[data-dsh-width]", "12", "change", 1);
  assert.ok(r.$$(".dsh-cell")[1].classList.contains("w-12"));
  await r.hit("remove", 0);
  assert.equal(r.$$('[data-dsh="add"]')[0].disabled, false);
  r.set("[data-dsh-name]", "  Morning  ", "input");
  r.set("[data-dsh-vis]", "1", "change");
  await r.hit("done");
  const [m, u, body] = r.last();
  assert.equal(`${m} ${u}`, "POST /api/dashboards");
  assert.equal(body.base, "today");
  assert.equal(body.name, "Morning");
  assert.equal(body.shared, true);
  assert.deepEqual(body.layout.widgets.map((x: any) => [x.type, x.w]), [["funnel", 12], ["today", 8]]);
  assert.equal(r.view.querySelector("[data-dsh-editor]"), null);
  assert.equal(r.$(".dsh-tabs a").textContent, "Morning");
  // Next time it updates the same one.
  await r.hit("edit");
  await r.hit("remove", 0);
  await r.hit("done");
  assert.deepEqual(r.last().slice(0, 2), ["PUT", "/api/dashboards/n1"]);
});

test("a drag that ends saves the new order", async () => {
  const r = rig();
  let sort: any;
  r.A.layoutDnd.makeSortable = (_el: El, o: any) => { sort = o; };
  await r.render();
  await r.hit("edit");
  assert.equal(sort.handleSelector, ".dsh-grip");
  sort.onReorder(["b", "a"]);
  assert.deepEqual(r.types(), ["today", "kpi-open"]);
});

test("a failed save says so and keeps every change; a missing name is caught first", async () => {
  let down = true;
  const r = rig({ fail: m => (down && m === "POST" ? { message: "Failed to fetch" } : null) });
  await r.render();
  await r.hit("edit");
  await r.hit("remove", 0);
  r.set("[data-dsh-name]", " ", "input");
  await r.hit("done");
  assert.match(r.$("[data-dsh-err]").textContent, /name/);
  assert.ok(!r.calls.some(c => c[0] === "POST"));
  r.set("[data-dsh-name]", "Kept", "input");
  await r.hit("done");
  assert.match(r.$("[data-dsh-err]").textContent, /could not be saved.*still here/);
  assert.equal(r.$("[data-dsh-err]").hidden, false);
  assert.deepEqual(r.types(), ["today"]);
  assert.equal(r.$('[data-dsh="done"]').disabled, false);
  down = false;
  await r.hit("done");
  assert.equal(r.view.querySelector("[data-dsh-editor]"), null);
});

test("opening the editor and closing it changes nothing on the server", async () => {
  const r = rig();
  await r.render();
  await r.hit("edit");
  await r.hit("done");
  await r.hit("edit");
  await r.hit("cancel");
  assert.equal(r.dialogs.length, 0);
  assert.ok(r.calls.every(c => c[0] === "GET"));
});

test("filters set before Edit are saved by Done, and alone they never ask about discarding", async () => {
  const r = rig();
  await r.render();
  r.set('.dsh-chips [data-filter="role"]', "Prime", "input");
  await r.hit("edit");
  await r.hit("cancel");
  assert.equal(r.dialogs.length, 0);
  await r.hit("edit");
  await r.hit("done");
  assert.deepEqual(r.last()[2].layout.filters, { role: "Prime" });
});

test("leaving with unsaved changes asks first, by a link, by Cancel and when closing the window", async () => {
  const r = rig();
  await r.render();
  await r.hit("edit");
  await r.hit("remove", 0);
  await r.go("#/pursuits");
  assert.ok(!r.pages.includes("#/pursuits"), "the other page is not drawn behind the question");
  r.dialogs.length = 0;
  await r.go("#/home/pipeline");
  assert.equal(r.dialogs[0].kind, "discard");
  assert.equal(r.location.hash, "#/home/today", "still on the editor");
  assert.ok(r.$("[data-dsh-editor]"));
  const e: any = new FakeEvent("beforeunload");
  r.win.listeners.beforeunload.forEach((l: any) => l.fn(e));
  assert.equal(e.defaultPrevented, true);
  await r.hit("cancel");
  assert.equal(r.dialogs[1].kind, "discard");
  r.dialogs[0].onConfirm();
  await flush();
  assert.equal(r.location.hash, "#/home/pipeline");
  assert.equal(r.view.querySelector("[data-dsh-editor]"), null);
});

test("an unsaved draft survives Home being drawn again", async () => {
  const r = rig();
  await r.render();
  await r.hit("edit");
  await r.hit("remove", 0);
  await r.render();
  assert.deepEqual(r.types(), ["today"]);
  assert.equal(r.$$(".is-editing .dsh-cell").length, 1);
});

test("Start over puts the ready-made widgets back; Hide keeps the tab out until New shows it again; Today cannot be hidden", async () => {
  const r = rig({ rows: [row("d2", { base: "pipeline", name: "Pipe" })], hash: "#/home/pipeline" });
  await r.render();
  await r.hit("edit");
  await r.hit("reset");
  r.dialogs[0].onConfirm();
  assert.deepEqual(r.types(), ["funnel"]);
  await r.hit("hide");
  r.dialogs[1].onConfirm();
  await flush();
  assert.deepEqual(r.last(), ["PUT", "/api/dashboards/d2", { hidden: true }]);
  assert.ok(!r.$$(".dsh-tabs a").some(a => a.textContent === "Pipe"));
  await r.hit("edit");
  assert.equal(r.view.querySelector('[data-dsh="hide"]'), null, "Today");
  await r.hit("cancel");
  await r.go("#/home/new");
  await r.hit("unhide");
  assert.equal(r.$(".dsh-tabs [aria-current]").textContent, "Pipe");
});

test("Build your own adds a widget; Change edits that same one", async () => {
  const r = rig();
  await r.render();
  await r.hit("edit");
  await r.hit("build");
  assert.equal(r.built[0].widget, undefined);
  r.built[0].onSave({ id: "x", type: "custom", w: 6, opts: { title: "By agency", show: "value", split: "agency", as: "bars", only: "all" } });
  assert.deepEqual(r.types(), ["kpi-open", "today", "custom"]);
  await r.hit("change");
  assert.equal(r.built[1].widget.opts.title, "By agency");
  r.built[1].onSave({ ...r.built[1].widget, opts: { ...r.built[1].widget.opts, title: "Renamed" } });
  assert.deepEqual(r.types(), ["kpi-open", "today", "custom"]);
  assert.equal(r.$$(".dsh-cell")[2].dataset.layoutLabel, "Renamed");
});

test("30 widgets is the limit, and the page says so", async () => {
  const r = rig({ rows: [row("d1", { layout: { widgets: Array.from({ length: 30 }, (_, i) => w(`k${i}`, "kpi-open", 3)) } })], hash: "#/home/d1" });
  await r.render();
  await r.hit("edit");
  assert.ok(r.$$('[data-dsh="add"]').every(b => b.disabled));
  assert.equal(r.$('[data-dsh="build"]').disabled, true);
  assert.equal(r.$("[data-dsh-full]").hidden, false);
});

test("New dashboard: starts from a copy with a free name, nothing is saved until Done; deleting asks first", async () => {
  const r = rig({ hash: "#/home/new" });
  await r.render();
  assert.equal(r.$$('[data-dsh="start"]').length, 6);
  await r.hit("start", 1);
  assert.equal(r.$("[data-dsh-name]").getAttribute("value"), "Pipeline 2");
  assert.ok(r.calls.every(c => c[0] === "GET"));
  await r.hit("done");
  assert.equal(r.last()[2].base, undefined);
  assert.equal(r.location.hash, "#/home/n1");
  assert.equal(r.$(".dsh-tabs [aria-current]").textContent, "Pipeline 2");
  await r.hit("edit");
  await r.hit("delete");
  assert.deepEqual(r.last()[0], "POST", "not yet");
  r.dialogs[0].onConfirm();
  await flush();
  assert.equal(r.last()[0], "DELETE");
  assert.equal(r.location.hash, "#/home/today");
});

test("shared dashboards: listed, opened read-only and copied; one that is gone goes back to Today", async () => {
  const s = { ...row("s1", { name: `Review ${HOSTILE}` }), ownerName: "Jordan Example", mine: false, widgets: 7 };
  const r = rig({ shared: [s], hash: "#/home/new" });
  await r.render();
  assert.match(r.$("[data-dsh-shared]").textContent, /Shared by Jordan Example · 7 widgets/);
  await r.go("#/home/s1");
  assert.match(r.$(".dsh-note").textContent, /Shared by Jordan Example/);
  assert.equal(r.view.querySelector('[data-dsh="edit"]'), null);
  assert.equal(r.view.querySelector("img"), null);
  await r.hit("copy");
  assert.deepEqual(r.calls.filter(c => c[0] === "POST")[0].slice(0, 2), ["POST", "/api/dashboards/s1/copy"]);
  assert.equal(r.location.hash, "#/home/c1");
  assert.ok(r.$('[data-dsh="edit"]'));
  await r.go("#/home/gone");
  assert.match(r.toasts[r.toasts.length - 1], /not available/);
  assert.equal(r.location.hash, "#/home/today");
});

test("Share: a ready-made one explains itself; an own one can be shared and gives a link", async () => {
  const r = rig({ rows: [row("d1", { shared: true })] });
  await r.render();
  await r.hit("share");
  assert.match(r.dialogs[0].body, /Everyone already has this/);
  await r.go("#/home/d1");
  await r.hit("share");
  const dlg = r.dialogs[1].dlg as El;
  assert.equal(dlg.querySelector("[data-copy]")!.dataset.copy, "https://crm.example.test/#/home/d1");
  const radios = dlg.querySelectorAll("input") as any[];
  radios.forEach(i => { i.value = i.getAttribute("value"); i.checked = i.value === ""; });
  dlg.querySelector("[data-save]")!.click();
  await flush();
  assert.deepEqual(r.last(), ["PUT", "/api/dashboards/d1", { shared: false }]);
});

test("static: script order, no inline handlers, colors from tokens only", () => {
  assert.match(read("index.html"), /<script src="\/home\.js"><\/script>\s*<script src="\/dash-widgets\.js"><\/script>\s*<script src="\/dash-builder\.js"><\/script>\s*<script src="\/dashboards\.js"><\/script>\s*<script src="\/command-bar\.js"><\/script>/);
  assert.doesNotMatch(read("dashboards.js"), /\son(click|change|drag\w*)=|\u2014/);
  const css = fs.readFileSync(path.join(APP_ROOT, "src", "brands", "iqsig", "public", "iq-dashboards.css"), "utf8");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b(?!-)(?=[;\s,)])/i);
});
