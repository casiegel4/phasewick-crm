import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

// Redesign step 11: the CSV import as a four-step stepper (spec 5.7). Runs the real import block of client.js in a node vm
// against a tiny fake App and DOM (no jsdom), plus read-the-public-files checks for the CSS. API calls are mocked and fictional.
const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const client = read("client.js");
const kit = read("ui-kit.js");
const css = read("styles.css");

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const start = client.indexOf("  // ================= CSV import");
const end = client.indexOf("  // ================= activity log");
assert.ok(start > 0 && end > start, "import block found");
const block = client.slice(start, end);

type Rec = Record<string, any>;
const TARGETS = {
  partners: [{ key: "name", label: "Name", synonyms: ["name", "organization"] }, { key: "uei", label: "UEI", synonyms: ["uei"] }, { key: "city", label: "City", synonyms: ["city"] }],
  contacts: [{ key: "name", label: "Name", synonyms: ["name"] }, { key: "email", label: "Email", synonyms: ["email"] }],
};
const PREVIEW = { counts: { new: 2, duplicate: 1, problem: 1 }, rows: [
  { line: 2, status: "new", values: { name: "Fictional Co <b>", uei: "AAA", city: "Springfield" } },
  { line: 3, status: "new", values: { name: "Sample LLC" } },
  { line: 4, status: "duplicate", values: { name: "Dup Inc" }, reason: "Already exists" },
  { line: 5, status: "problem", values: { name: "" }, reason: "Name is required" }] };

function setup(o: { can?: boolean; preview?: Rec; targets?: Rec } = {}) {
  const App: any = { views: {}, esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtNum: (n: unknown) => String(n), plural: (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`, can: () => o.can !== false, demoMode: () => false };
  const win: any = { App };
  vm.runInContext(kit, vm.createContext({ window: win, document: { getElementById: () => null, addEventListener() {}, removeEventListener() {} }, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  const calls: { m: string; u: string; body?: Rec }[] = [];
  App.api = (m: string, u: string, body?: Rec) => {
    calls.push({ m, u, body });
    if (u === "/api/import/targets") return Promise.resolve(o.targets || TARGETS);
    if (u === "/api/import/batches") return Promise.resolve([]);
    if (u === "/api/import/preview") return Promise.resolve(o.preview || PREVIEW);
    if (u === "/api/import/commit") return Promise.resolve({ added: 2, skipped: 1, problems: 1, batchId: "imp_fict01" });
    return Promise.reject(new Error("unexpected " + u));
  };
  App.refresh = async () => {}; App.announce = () => {}; App.toast = () => {}; App.confirm = () => {};
  const el: Rec = { innerHTML: "" };
  const zoneClasses = new Set<string>();
  const handlers: Record<string, Record<string, (e: any) => void>> = { zone: {}, file: {}, kind: {} };
  const zone: Rec = { classList: { toggle: (c: string, on: boolean) => (on ? zoneClasses.add(c) : zoneClasses.delete(c)), contains: (c: string) => zoneClasses.has(c) }, addEventListener: (n: string, f: any) => { handlers.zone[n] = f; }, contains: (x: unknown) => x === zone };
  const mapSelects: Rec[] = [];
  const ctx = vm.createContext({
    A: App, esc, icon: App.icon, empty: (_i: string, t: string) => `<div class="empty">${esc(t)}</div>`, errorCard: (m: string) => `<div class="err">${esc(m)}</div>`, fmtStamp: (s: string) => s,
    actions: {} as Rec, $: (sel: string) => (sel === "#imp-kind" ? { addEventListener: (n: string, f: any) => { handlers.kind[n] = f; } } : sel === "#imp-file" ? { addEventListener: (n: string, f: any) => { handlers.file[n] = f; } } : sel === "[data-dropzone]" ? zone : { isConnected: true, innerHTML: "" }),
    $$: (sel: string) => { if (sel !== "[data-map]") return []; mapSelects.length = 0; for (const m of el.innerHTML.matchAll(/data-map="(\w+)"/g)) mapSelects.push({ dataset: { map: m[1] }, value: "", addEventListener: (_n: string, f: any) => { (mapSelects.find(s => s.dataset.map === m[1]) as Rec).fire = f; } }); return mapSelects; },
    FileReader: class { result = ""; onload: () => void = () => {}; onerror: () => void = () => {}; readAsText(f: Rec) { this.result = f.text; this.onload(); } },
    location: { hash: "#/import" }, URLSearchParams, document: { getElementById: () => null, querySelector: () => null },
    Number, String, Object, Array, Set, Date, Math,
  });
  vm.runInContext(block, ctx, { filename: "client.js" });
  const view = App.views.import;
  const render = async () => { await view.render(el); };
  App.render = render;
  const actions = ctx.actions as Rec;
  const state = () => vm.runInContext("imp", ctx) as Rec;
  const pick = async (name: string, text: string) => { handlers.file.change({ target: { files: [{ name, size: text.length, text }] } }); await new Promise(r => setImmediate(r)); };
  return { App, el, calls, handlers, zoneClasses, mapSelects, actions, render, state, pick, ctx };
}

const CSV = "Organization,UEI,Notes\nFictional Co,AAA,x\n";

test("a role without import still sees the no-access empty state, and no stepper", async () => {
  const t = setup({ can: false });
  await t.render();
  assert.match(t.el.innerHTML, /Import is not available for your role/);
  assert.doesNotMatch(t.el.innerHTML, /stepper|dropzone/);
  assert.deepEqual(t.calls, []);
});

test("step 1: full-width page, ui.stepper with the first step current, and a drop zone as the one file control", async () => {
  const t = setup();
  await t.render();
  const h = t.el.innerHTML;
  assert.match(h, /<div class="imp-wrap">/);
  assert.doesNotMatch(h, /<ol class="steps"/);
  assert.match(h, /<ol class="stepper" aria-label="Import steps">/);
  assert.equal((h.match(/aria-current="step"/g) || []).length, 1);
  assert.match(h, /<li class="step current" aria-current="step">[\s\S]*?Upload file/);
  assert.match(h, /<li class="step todo">[\s\S]*?Map columns/);
  assert.match(h, /<div class="dropzone" data-dropzone>[\s\S]*<input id="imp-file" type="file" accept="\.csv,text\/csv,\.xlsx,application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet" aria-describedby="imp-file-help">/);
  assert.match(h, /<label class="sr-only" for="imp-file">CSV or Excel \(\.xlsx\) file<\/label>/);
  assert.doesNotMatch(h, /Fictional data only in Phase 1/);
  assert.doesNotMatch(h, /class="map-grid|class="imp-tiles/);
  assert.match(css, /\.imp-wrap \{[^}]*max-width: 100%/);
  assert.doesNotMatch(css, /\.imp-wrap \{[^}]*margin: 0 auto/);
  assert.match(css, /\.dropzone input\[type="file"\] \{[^}]*opacity: 0/);
});

test("drag over highlights the zone and a drop loads the file like the picker does", async () => {
  const t = setup();
  await t.render();
  const ev = (extra: Rec = {}) => ({ preventDefault() { (this as Rec).prevented = true; }, ...extra });
  const enter = ev(); t.handlers.zone.dragenter(enter);
  assert.ok(t.zoneClasses.has("is-over")); assert.ok((enter as Rec).prevented);
  t.handlers.zone.dragleave({ relatedTarget: null });
  assert.ok(!t.zoneClasses.has("is-over"));
  t.handlers.zone.dragover(ev());
  assert.ok(t.zoneClasses.has("is-over"));
  t.handlers.zone.drop(ev({ dataTransfer: { files: [{ name: "dropped.csv", size: CSV.length, text: CSV }] } }));
  assert.ok(!t.zoneClasses.has("is-over"));
  await new Promise(r => setImmediate(r));
  assert.equal(t.state().filename, "dropped.csv");
  assert.match(css, /\.dropzone\.is-over \{[^}]*var\(--primary-soft\)/);
});

test("step 2: stepper marks step 1 done with a check, mapping rows show the first value, and guessed fields carry a Matched tag", async () => {
  const t = setup();
  await t.render();
  await t.pick("fict <img src=x onerror=alert(1)>.csv", CSV);
  const h = t.el.innerHTML;
  assert.match(h, /<li class="step done">[\s\S]*?<svg data-i="check"><\/svg>[\s\S]*?Upload file<span class="sr-only"> \(completed\)<\/span>/);
  assert.match(h, /<li class="step current" aria-current="step">[\s\S]*?Map columns/);
  assert.equal((h.match(/class="map-row"/g) || []).length, 3);
  assert.match(h, /<div class="map-head" aria-hidden="true"><span>Phasewick field<\/span><span>Column in your file<\/span><span>First value<\/span><span>Match<\/span><\/div>/);
  // Organization -> name and UEI -> uei are guessed, City is not in the file
  const rows = h.split('class="map-row"').slice(1);
  assert.match(rows[0], /Matched/); assert.match(rows[1], /Matched/); assert.doesNotMatch(rows[2], /Matched/);
  assert.equal((h.match(/>Matched</g) || []).length, 2);
  assert.match(rows[0], /First value: <\/span>Fictional Co</); assert.match(rows[2], />Skipped</);
  assert.match(h, /<option value="0" selected>Organization<\/option>/);
  assert.doesNotMatch(h, /<img src=x/);
  assert.match(h, /&lt;img src=x onerror=alert\(1\)&gt;\.csv/);
  assert.match(h, /data-action="import-preview"/);
});

test("changing a guessed field drops its Matched tag; picking one by hand never adds it", async () => {
  const t = setup();
  await t.render();
  await t.pick("a.csv", CSV);
  t.mapSelects.find(s => s.dataset.map === "uei")!.value = "2"; t.mapSelects.find(s => s.dataset.map === "uei")!.fire();
  await new Promise(r => setImmediate(r));
  assert.equal((t.el.innerHTML.match(/>Matched</g) || []).length, 1);
  t.mapSelects.find(s => s.dataset.map === "city")!.value = "2"; t.mapSelects.find(s => s.dataset.map === "city")!.fire();
  await new Promise(r => setImmediate(r));
  assert.equal((t.el.innerHTML.match(/>Matched</g) || []).length, 1);
  assert.equal(t.state().mapping.city, 2);
});

test("steps 3 and 4: count tiles, one preview table, a sticky bar, then a confirm step that adds the rows", async () => {
  const t = setup();
  await t.render();
  await t.pick("a.csv", CSV);
  await t.actions["import-preview"]();
  const h = t.el.innerHTML;
  const call = t.calls.find(c => c.u === "/api/import/preview")!;
  assert.equal(call.m, "POST"); assert.deepEqual(Object.keys(call.body!).sort(), ["csv", "kind", "mapping"]);
  assert.match(h, /<li class="step done">[\s\S]*Map columns[\s\S]*<li class="step current" aria-current="step">[\s\S]*Preview/);
  assert.match(h, /role="group" aria-label="Preview summary"/);
  const tile = (k: string, n: number) => new RegExp(`data-imp-show="${k}" aria-pressed="false">[\\s\\S]*?<strong class="imp-tile-n">${n}</strong>`);
  assert.match(h, tile("new", 2)); assert.match(h, tile("duplicate", 1)); assert.match(h, tile("problem", 1));
  assert.match(h, /<span class="tag ok">Ready<\/span>/);
  assert.match(h, /<span class="tag warn">Already in the CRM<\/span><div class="line2">Already exists<\/div>/);
  assert.match(h, /<span class="tag bad">Needs a fix<\/span><div class="line2">Name is required<\/div>/);
  assert.match(h, /<div class="table-wrap table-card">/);
  assert.match(h, /Fictional Co &lt;b&gt;/);
  assert.doesNotMatch(h, /Fictional Co <b>/);
  const bar = /<div class="imp-bar"[\s\S]*$/.exec(h)![0];
  assert.match(bar, /2 new rows will be added\./);
  assert.match(bar, /<button type="button" class="btn ghost" data-action="import-reset">Start over<\/button>/);
  assert.match(bar, /<button type="button" class="btn" data-action="import-step" data-id="4">Next: confirm<\/button>/);
  assert.doesNotMatch(h, /import-commit/, "nothing can be saved from the preview");
  t.actions["import-step"]("4");
  const c = t.el.innerHTML;
  assert.match(c, /<h2 id="imp-step-h" tabindex="-1">Add 2 partners\?<\/h2>/);
  assert.match(c, /<button type="button" class="btn" data-action="import-commit">[\s\S]*Add 2 partners<\/button>/);
  assert.ok(!t.calls.some(x => x.u === "/api/import/commit"), "opening the confirm step saves nothing");
  t.actions["import-step"]("3");
  assert.match(t.el.innerHTML, /class="imp-tiles"/, "Back keeps the preview");
  assert.match(css, /\.imp-bar \{[^}]*position: sticky; bottom: 0/);
});

test("the confirm step is out of reach when nothing is new, and a zero-problem count is not a warning", async () => {
  const t = setup({ preview: { counts: { new: 0, duplicate: 2, problem: 0 }, rows: [{ line: 2, status: "duplicate", values: { name: "Dup" }, reason: "Already exists" }] } });
  await t.render();
  await t.pick("a.csv", CSV);
  await t.actions["import-preview"]();
  assert.match(t.el.innerHTML, /data-action="import-step" data-id="4" disabled>/);
  assert.match(t.el.innerHTML, /Nothing new to import\./);
  assert.match(t.el.innerHTML, /class="imp-tile is-problem is-zero"/);
  t.actions["import-step"]("4");
  assert.doesNotMatch(t.el.innerHTML, /import-commit/);
});

test("commit sends the same request as before and ends in a success alert with the batch id and Undo this import", async () => {
  const t = setup();
  await t.render();
  await t.pick("a.csv", CSV);
  await t.actions["import-preview"]();
  await t.actions["import-commit"]();
  const c = t.calls.find(x => x.u === "/api/import/commit")!;
  assert.equal(c.m, "POST");
  assert.deepEqual(Object.keys(c.body!).sort(), ["csv", "filename", "kind", "mapping"]);
  assert.equal(c.body!.filename, "a.csv");
  const h = t.el.innerHTML;
  assert.match(h, /<div class="callout ok imp-result" role="status">/);
  assert.match(h, /Imported 2 partners\./);
  assert.match(h, /Batch <code>imp_fict01<\/code>/);
  assert.match(h, /data-action="undo-import" data-id="imp_fict01">[\s\S]*Undo this import/);
  assert.match(h, /<li class="step current" aria-current="step">[\s\S]*?Upload file/);
  assert.doesNotMatch(h, /imp-bar/);
  assert.equal(JSON.stringify(t.state().guessed), "{}");
});

test("Start over clears the file, mapping and guesses", async () => {
  const t = setup();
  await t.render();
  await t.pick("a.csv", CSV);
  t.actions["import-reset"]();
  await new Promise(r => setImmediate(r));
  const s = t.state();
  assert.equal(s.csv, ""); assert.equal(JSON.stringify(s.guessed), "{}"); assert.equal(JSON.stringify(s.mapping), "{}");
  assert.doesNotMatch(t.el.innerHTML, /class="map-grid/);
});

test("old step list and tile markup are gone, and the drop zone respects reduced motion", () => {
  assert.doesNotMatch(client, /class="steps"/);
  assert.doesNotMatch(css, /^\.steps/m);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\*, \*::before, \*::after \{ transition: none !important; animation: none !important;/);
  assert.match(css, /\.dropzone:focus-within \{ outline/);
});

test("custom field targets: a Custom tag and required mark in step 2, typed values in the preview, labels and values escaped", async () => {
  const xss = "<img src=x onerror=alert(1)>";
  const targets = { ...TARGETS, partners: [...TARGETS.partners,
    { key: "custom.risk", field: "risk", custom: true, type: "text", required: true, help: xss, label: xss, synonyms: ["risk"] },
    { key: "custom.preferred", field: "preferred", custom: true, type: "checkbox", label: "Preferred (Yes or No)", synonyms: ["preferred"] },
    { key: "custom.branches", field: "branches", custom: true, type: "multiselect", label: "Branches (options, separate with ;)", synonyms: ["branches"] }] };
  const preview = { counts: { new: 1, duplicate: 0, problem: 0 }, rows: [{ line: 2, status: "new", values: { name: "Fictional Co", custom: { risk: xss, preferred: false, branches: ["army", "navy"] } } }] };
  const t = setup({ targets, preview });
  await t.render();
  await t.pick("a.csv", "Organization,risk,preferred,branches\nFictional Co,x,no,army\n");
  const h = t.el.innerHTML;
  const rows = h.split('class="map-row"').slice(1);
  assert.equal(rows.length, 6);
  assert.match(rows[3], /<span class="req" aria-hidden="true">\*<\/span> <span class="tag info plain" title="&lt;img src=x onerror=alert\(1\)&gt;">Custom<\/span>/);
  assert.match(rows[4], /Preferred \(Yes or No\) <span class="tag info plain" title="Custom field">Custom<\/span>/);
  assert.equal(t.state().mapping["custom.preferred"], 2);
  await t.actions["import-preview"]();
  const p = t.el.innerHTML;
  assert.match(p, /<th scope="col">&lt;img src=x onerror=alert\(1\)&gt;<\/th><th scope="col">Preferred<\/th><th scope="col">Branches<\/th>/);
  assert.match(p, /<td>&lt;img src=x onerror=alert\(1\)&gt;<\/td><td>No<\/td><td>army; navy<\/td>/);
  assert.doesNotMatch(h + p, /<img src=x/);
});

// Regression: #/import?kind=... preselects the kind once per navigation, so the "Import into" dropdown can change it.
const LI_TARGETS = { ...TARGETS, linkedin: [{ key: "firstName", label: "First name", synonyms: ["first name"] }] };
const selectedKind = (html: string) => (html.match(/name="imp-kind" value="(\w+)" checked>/) || [])[1];
const flush = () => new Promise(r => setImmediate(r));

test("import ?kind= query preselects once: changing Import into survives re-renders", async () => {
  const t = setup({ targets: LI_TARGETS });
  t.ctx.location.hash = "#/import?kind=linkedin";
  await t.render();
  assert.equal(selectedKind(t.el.innerHTML), "linkedin");
  t.handlers.kind.change({ target: { value: "contacts" } });
  await flush();
  assert.equal(selectedKind(t.el.innerHTML), "contacts", "dropdown does not snap back to the query kind");
  await t.render();
  assert.equal(selectedKind(t.el.innerHTML), "contacts", "a plain re-render keeps the user's choice");
  assert.equal(t.App.importQueryApplied, "#/import?kind=linkedin");
});

test("import ?kind= applies again on a new navigation after leaving Import or opening a different query", async () => {
  const t = setup({ targets: LI_TARGETS });
  t.ctx.location.hash = "#/import?kind=linkedin";
  await t.render();
  t.handlers.kind.change({ target: { value: "partners" } });
  await flush();
  assert.equal(selectedKind(t.el.innerHTML), "partners");
  // A different query is a new navigation.
  t.ctx.location.hash = "#/import?kind=contacts";
  await t.render();
  assert.equal(selectedKind(t.el.innerHTML), "contacts");
  // Leaving Import clears the marker (A.render does this when the route is not import), so the same link works again.
  t.App.importQueryApplied = "";
  t.handlers.kind.change({ target: { value: "partners" } });
  await flush();
  assert.equal(selectedKind(t.el.innerHTML), "contacts", "after leaving Import the same link is a new navigation and applies again");
  t.handlers.kind.change({ target: { value: "partners" } });
  await flush();
  assert.equal(selectedKind(t.el.innerHTML), "partners", "and the dropdown then sticks");
});

test("A.render clears the once-per-navigation marker when the route is not import", () => {
  assert.match(client, /if \(r !== "import"\) A\.importQueryApplied = "";/);
});
