import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// Redesign step 9: the activity log as a month/day timeline with a Table toggle (spec 5.8). Runs the real activity block of
// client.js in a node vm against a tiny fake App and DOM (no jsdom), plus read-the-public-files checks for the CSS.
const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const kit = read("ui-kit.js");
const client = read("client.js");
const css = read("styles.css");

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const start = client.indexOf("  // ================= activity log");
const end = client.indexOf("  // ================= settings (Admin)");
assert.ok(start > 0 && end > start, "activity block found");
const block = client.slice(start, end);

type Rec = Record<string, any>;
const loadKit = () => {
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtDate: (s: string) => `D:${s}` };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  vm.runInContext(kit, vm.createContext({ window: win, document: { getElementById: () => null, addEventListener() {}, removeEventListener() {} }, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  return App;
};

const ROWS = (n: number, o: Rec = {}): Rec[] => Array.from({ length: n }, (_, i) => ({
  id: 1000 - i, at: new Date(Date.UTC(2026, 9, 28, 15, 0, 0) - i * 3600e3 * 12).toISOString(), user_email: "dana.fictional@example.test", action: "edit", entity: "pursuit", entity_id: "p1",
  summary: `Edited pursuit "Range <b>${i}</b>"`, changes: { stage: { from: "Capture", to: "Bid" } }, ip: "203.0.113.5", ...o,
}));

function wire(perms: string[], rowsFor: (url: string) => Rec[], prefs: Rec = {}) {
  const App = loadKit();
  const calls: string[] = [], saved: Rec[] = [];
  const S = { activity: { action: "" } };
  Object.assign(App, {
    prefs, savePrefs: () => saved.push({ ...App.prefs }), can: (p: string) => perms.includes(p), initials: (n: string) => String(n).replace(/[^A-Za-z ]/g, " ").split(" ").filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "?",
    plural: (n: number, w: string, pl?: string) => `${n} ${n === 1 ? w : pl || w + "s"}`, views: {} as Rec,
    get: (kind: string, id: string) => (kind === "pursuit" && id === "p1" ? { id: "p1", title: "Range <i>Support</i>" } : undefined),
    api: (m: string, u: string) => { calls.push(`${m} ${u}`); return Promise.resolve(rowsFor(u)); },
  });
  const box: Rec = { innerHTML: "", isConnected: true };
  const count: Rec = { textContent: "" };
  const btns = ["timeline", "table"].map(m => ({ dataset: { amode: m }, pressed: "", setAttribute(_k: string, v: string) { this.pressed = v; }, closest() { return this; } }));
  let segHandler: (e: Rec) => void = () => {};
  let moreHandler: () => void = () => {};
  const more: Rec = { dataset: {}, addEventListener: (_e: string, f: () => void) => { moreHandler = f; } };
  const el: Rec = {
    innerHTML: "",
    querySelector: (sel: string) => (sel === ".toolbar" ? {} : sel === ".seg" ? { addEventListener: (_e: string, f: (e: Rec) => void) => { segHandler = f; } } : null),
  };
  const deps: Rec = {
    A: App, S, esc, icon: App.icon, empty: (ic: string, t: string) => `<div class="empty" data-ic="${ic}"><strong>${esc(t)}</strong></div>`, errorCard: (m: string) => `<div class="err">${esc(m)}</div>`,
    filterSelect: (key: string) => `<select data-filter="${key}"></select>`, bindFilters: (_t: unknown, _st: unknown, fn: () => void) => { deps.refilter = fn; },
    fmtStamp: (iso: string) => `T:${iso}`, recordHref: (kind: string, id: string) => `#/${kind}/${encodeURIComponent(id)}`,
    $: (sel: string, root: Rec) => (sel === "#act-results" ? box : sel === "#act-count" ? count : sel === "#act-more" && root === box ? (box.innerHTML.includes('id="act-more"') ? (more.dataset.before = /data-before="([^"]*)"/.exec(box.innerHTML)![1], more) : null) : null),
    $$: (sel: string) => (sel === "[data-amode]" ? btns : []),
  };
  const names = Object.keys(deps).filter(k => k !== "refilter");
  const fn = vm.runInContext(`(function ({ ${names.join(", ")} }) {\n  const ACTIONS = ${/const ACTIONS = ([\s\S]*?\});\n/.exec(block)![1]};\n${block.slice(block.indexOf("  const fmtVal"))}\nreturn A.views.activity;\n})`, vm.createContext({ Object, Array, String, Date }));
  const view = fn(deps);
  return {
    App, view, el, box, count, calls, saved, btns, deps, more,
    render: async () => { await view.render(el); await new Promise(r => setImmediate(r)); return box.innerHTML as string; },
    toggle: (m: string) => segHandler({ target: { closest: () => btns.find(b => b.dataset.amode === m) } }),
    clickMore: async () => { moreHandler(); await new Promise(r => setImmediate(r)); return box.innerHTML as string; },
  };
}

test("timeline is the phone default (no actMode pref, no matchMedia): month and day headers, avatar and who, action label, record link, time, details", async () => {
  const w = wire(["viewActivity"], () => ROWS(3));
  const html = await w.render();
  assert.deepEqual(w.calls, ["GET /api/activity?limit=100"]);
  assert.ok(html.includes('<div class="card act-timeline tl-compact"><section class="tl-group"><h3 class="tl-month">October 2026</h3><h4 class="tl-day">Wed, Oct 28</h4><ol class="tl">'), "month then day header");
  assert.match(html, /<h4 class="tl-day">Wed, Oct 28<\/h4>[\s\S]*<h4 class="tl-day">Tue, Oct 27<\/h4>/, "newest day first");
  assert.ok(html.includes('<span class="badge tl-label b-blue">Edited</span> Edited pursuit &quot;Range &lt;b&gt;0&lt;/b&gt;&quot;'), "action label and escaped summary");
  assert.ok(html.includes('<a class="rec-link tl-link" href="#/pursuit/p1">Range &lt;i&gt;Support&lt;/i&gt;</a>'), "record link with the escaped name");
  assert.ok(html.includes('<div class="tl-by"><span class="avatar xs" aria-hidden="true">DF</span>dana.fictional@example.test</div>'), "who: avatar and name");
  assert.ok(html.includes('<time class="tl-time" datetime="2026-10-28T15:00:00.000Z">T:2026-10-28T15:00:00.000Z</time>'), "time element");
  assert.ok(html.includes('<details class="changes"><summary>Details</summary><ul><li><strong>stage</strong>: Capture → Bid</li></ul></details>'), "changes kept");
  assert.ok(!html.includes("<b>0</b>") && !html.includes("<i>Support"), "nothing unescaped");
  assert.ok(!html.includes("act-table"));
  assert.equal(w.count.textContent, "3 entries shown");
});

test("header: Timeline/Table toggle with aria-pressed, labelled group", async () => {
  const w = wire(["viewActivity"], () => ROWS(1));
  await w.render();
  assert.ok(w.el.innerHTML.includes('<div class="seg" role="group" aria-label="Layout">'));
  assert.ok(w.el.innerHTML.includes('data-amode="timeline" aria-pressed="true"'));
  assert.ok(w.el.innerHTML.includes('data-amode="table" aria-pressed="false"'));
  const t = wire(["viewActivity"], () => ROWS(1), { actMode: "table" });
  await t.render();
  assert.ok(t.el.innerHTML.includes('data-amode="table" aria-pressed="true"') && t.box.innerHTML.includes('<table class="act-table act-compact">'), "saved Table pref is honoured");
});

test("toggle: saves the pref, flips aria-pressed, redraws the same rows as the existing act-table without a new request", async () => {
  const w = wire(["viewActivity"], () => ROWS(2));
  await w.render();
  w.toggle("table");
  assert.deepEqual(w.saved, [{ actMode: "table" }]);
  assert.deepEqual(w.btns.map(b => b.pressed), ["false", "true"]);
  const table = w.box.innerHTML;
  assert.ok(table.includes('<table class="act-table act-compact"><caption class="sr-only">Activity, newest first</caption><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Record</th><th scope="col">What changed</th></tr></thead>'));
  assert.equal((table.match(/<tr><td class="nowrap small">/g) || []).length, 2, "one row per entry");
  assert.ok(table.includes('<div class="line2">203.0.113.5</div>') && table.includes("Range &lt;b&gt;1&lt;/b&gt;") && !table.includes("tl-item"));
  assert.equal(w.calls.length, 1, "no refetch");
  w.toggle("timeline");
  assert.deepEqual(w.saved[1], { actMode: "timeline" });
  assert.ok(w.box.innerHTML.includes("act-timeline") && !w.box.innerHTML.includes("act-table"));
});

test("paging and filters unchanged: Load older uses ?before=<last id>, rows accumulate in both layouts; the action filter is sent", async () => {
  const w = wire(["viewActivity"], u => (u.includes("before=") ? ROWS(5, { id: 5 }).map((r, i) => ({ ...r, id: 900 - i, summary: `Older ${i}` })) : ROWS(100)));
  const first = await w.render();
  assert.ok(first.includes('<button type="button" class="btn ghost" id="act-more" data-before="901">Load older entries</button>'));
  const second = await w.clickMore();
  assert.equal(w.calls[1], "GET /api/activity?limit=100&before=901");
  assert.equal(w.count.textContent, "105 entries shown");
  assert.ok(second.includes("Older 4") && second.includes("Range &lt;b&gt;99&lt;/b&gt;") && !second.includes("act-more"), "old and new rows, no more button");
  w.toggle("table");
  assert.equal((w.box.innerHTML.match(/<tr><td/g) || []).length, 105, "table shows every loaded entry");
  w.deps.S.activity.action = "edit";
  w.deps.refilter();
  await new Promise(r => setImmediate(r));
  assert.equal(w.calls[2], "GET /api/activity?limit=100&action=edit");
  assert.equal(w.count.textContent, "100 entries shown", "a filter change starts over");
});

test("empty and error states; Viewer and Member without viewActivity get the no-access card and make no request", async () => {
  const e = wire(["viewActivity"], () => []);
  assert.ok((await e.render()).includes("<strong>No activity yet</strong>"));
  const none = wire([], () => ROWS(1));
  await none.render();
  assert.ok(none.el.innerHTML.includes("Your role cannot view the activity log") && none.calls.length === 0);
  assert.ok(!none.el.innerHTML.includes('data-amode'), "no toggle without access");
});

test("deleted or unknown records get no link; non-record entries (sign-ins, users) show the action label and an icon only", async () => {
  const w = wire(["viewActivity"], () => [
    ...ROWS(1, { entity_id: "gone", action: "delete", summary: "Deleted pursuit" }),
    { id: 7, at: "2026-10-01T09:00:00.000Z", user_email: "a@example.test", action: "login", entity: "user", entity_id: "u1", summary: "Signed in", changes: {}, ip: "" },
  ], { actShowSignIns: true });
  const html = await w.render();
  assert.ok(!html.includes("tl-link"), "no link for a deleted record or a user entity");
  assert.ok(html.includes('<li class="tl-item tl-delete"><span class="tl-ic" aria-hidden="true"><svg data-i="trash">') && html.includes('<li class="tl-item tl-other"><span class="tl-ic" aria-hidden="true"><svg data-i="clock">'));
  assert.ok(html.includes('<span class="badge tl-label b-red">Deleted</span>') && html.includes('<span class="badge tl-label ">Signed in</span>'), "meaning is in text, not colour");
});

test("FOR-28 AL1: sign-ins are hidden by default, return when Show sign-ins is on, and stay in the loaded set", async () => {
  const rows = [
    ...ROWS(1),
    { id: 7, at: "2026-10-01T09:00:00.000Z", user_email: "a@example.test", action: "login", entity: "user", entity_id: "u1", summary: "Signed in", changes: {}, ip: "" },
    { id: 6, at: "2026-10-01T08:00:00.000Z", user_email: "a@example.test", action: "logout", entity: "user", entity_id: "u1", summary: "Signed out", changes: {}, ip: "" },
  ];
  const w = wire(["viewActivity"], () => rows);
  const hidden = await w.render();
  assert.ok(hidden.includes("Range &lt;b&gt;0&lt;/b&gt;") && !hidden.includes("Signed in") && !hidden.includes("Signed out"));
  assert.equal(w.count.textContent, "1 of 3 entries shown");
  assert.ok(w.el.innerHTML.includes('data-show-signins') && w.el.innerHTML.includes("Show sign-ins"));
  w.App.prefs.actShowSignIns = true;
  w.view.draw(w.el);
  assert.ok(w.box.innerHTML.includes("Signed in") && w.box.innerHTML.includes("Signed out"));
  assert.equal(w.count.textContent, "3 entries shown");
  assert.equal(w.calls.length, 1, "toggling sign-ins does not refetch");
});

test("FOR-28 AL1: desktop without a saved actMode defaults to Table; phone and saved prefs win", () => {
  assert.match(block, /matchMedia\("\(min-width: 901px\)"\)\.matches \? "table" : "timeline"/);
  assert.match(block, /A\.prefs\.actMode === "table" \|\| A\.prefs\.actMode === "timeline"/);
  const desk = wire(["viewActivity"], () => ROWS(1), { actMode: "table" });
  return desk.render().then(() => {
    assert.ok(desk.el.innerHTML.includes('data-amode="table" aria-pressed="true"'));
    assert.ok(desk.box.innerHTML.includes("act-table act-compact"));
  });
});

test("append-only: the activity view only ever GETs, and the timeline has no edit or delete controls", async () => {
  assert.ok(!/A\.api\("(POST|PUT|PATCH|DELETE)"/.test(block), "no write calls in the activity block");
  assert.ok(!/data-action=/.test(block), "no actions wired in the activity block");
  const w = wire(["viewActivity"], () => ROWS(3));
  const html = await w.render();
  assert.ok(!/<button|data-action=/.test(html.replace(/<button type="button" class="btn ghost" id="act-more"[^>]*>[^<]*<\/button>/, "")), "no buttons in the entries");
});

test("ui.timeline stays reusable: days off by default, optional fields are ignored when absent, unsafe links are dropped, id wrapper passes days through", () => {
  const A = loadKit();
  const plain = A.ui.timeline([{ date: "2026-10-05", text: "Stage moved", by: "Avery", type: "stage" }]);
  assert.ok(!plain.includes("tl-day") && plain.includes('<div class="tl-text">Stage moved</div><div class="tl-by">Avery</div>') && plain.includes('<time class="tl-time" datetime="2026-10-05">D:2026-10-05</time>'), "existing output is unchanged");
  const unsafe = A.ui.timeline([{ date: "2026-10-05", text: "x", href: "javascript:alert(1)", linkText: "bad" }, { date: "2026-10-04", text: "y", href: "https://example.test/", linkText: "ext" }]);
  assert.ok(!unsafe.includes("<a ") && !unsafe.includes("javascript"), "only in-app #/ links render");
  const wrapped = A.ui.timeline([{ date: "2026-10-05T10:00:00Z", text: "x" }], { id: "t", days: true });
  assert.ok(wrapped.includes('id="t-list"') && wrapped.includes('<h4 class="tl-day">Mon, Oct 5</h4>'));
  assert.ok(A.ui.timeline([{ text: "no date" }], { days: true }).includes("Undated") && !A.ui.timeline([{ text: "no date" }], { days: true }).includes("tl-day"));
});

test("styles: day header, avatar size, label spacing and the timeline card exist; the old act-table style stays", () => {
  for (const sel of [".tl-day", ".avatar.xs", ".tl-label", ".tl-link", ".act-timeline"]) assert.ok(css.includes(sel + " ") || css.includes(sel + ","), sel);
  assert.ok(css.includes(".act-table td { vertical-align: top; }"));
});

test("custom-field entries: friendly labels, named property changes instead of raw objects, an Area filter, Data model link for Admins", async () => {
  const xss = "<img src=x onerror=alert(1)>";
  const def = { entity: "partners", key: "clearance", label: xss, type: "select", options: [{ value: "secret", label: "Secret" }], required: false, help: "", sortOrder: 0, showInList: false, showOnRecord: true, searchable: false, archivedAt: null };
  const at = "2026-10-28T15:00:00.000Z";
  const rows = [
    { id: 4, at, user_email: "admin@example.com", action: "field_restore", entity: "custom_field", entity_id: "cf1", summary: "Restored custom field", changes: { before: { ...def, archivedAt: at }, after: def } },
    { id: 3, at, user_email: "admin@example.com", action: "field_archive", entity: "custom_field", entity_id: "cf1", summary: "Archived custom field", changes: { before: def, after: { ...def, archivedAt: at } } },
    { id: 2, at, user_email: "admin@example.com", action: "field_edit", entity: "custom_field", entity_id: "cf1", summary: "Edited custom field",
      changes: { before: def, after: { ...def, required: true, options: [{ value: "secret", label: "Secret", archived: true }, { value: "ts", label: xss }] } } },
    { id: 1, at, user_email: "admin@example.com", action: "field_create", entity: "custom_field", entity_id: "cf1", summary: `Created custom field "${xss}"`, changes: { after: def } },
  ];
  const w = wire(["viewActivity", "manageSchema"], () => rows);
  const html = await w.render();
  for (const label of ["Custom field added", "Custom field edited", "Custom field archived", "Custom field restored"]) assert.ok(html.includes(`>${label}</span>`), label);
  assert.ok(!html.includes("field_") && !html.includes("[object Object]"), "no raw action names or objects");
  assert.ok(html.includes("<li><strong>Required</strong>: No → Yes</li>"));
  assert.ok(html.includes("<li><strong>Options</strong>: Secret → Secret [archived], &lt;img src=x onerror=alert(1)&gt;</li>"));
  assert.ok(html.includes("<li><strong>Archived</strong>: No → Yes</li>") && html.includes("<li><strong>Archived</strong>: Yes → No</li>"));
  assert.ok(html.includes("<li><strong>Label</strong>: &lt;img src=x onerror=alert(1)&gt;</li><li><strong>Record type</strong>: partners</li><li><strong>Type</strong>: Pick one</li><li><strong>Key</strong>: clearance</li>"));
  assert.ok(html.includes('href="#/settings/datamodel">Data model</a>'));
  assert.ok(!html.includes("<img src=x"), "labels and options escaped");
  w.toggle("table");
  assert.ok(w.box.innerHTML.includes('<span class="badge b-amber">Custom field archived</span>') && w.box.innerHTML.includes("<strong>Required</strong>: No → Yes"));
  assert.ok(!w.box.innerHTML.includes("[object Object]"));
  assert.match(w.el.innerHTML, /data-filter="action"[\s\S]*data-filter="entity"/);
  w.deps.S.activity.entity = "custom_field";
  w.deps.refilter();
  await new Promise(r => setImmediate(r));
  assert.equal(w.calls.at(-1), "GET /api/activity?limit=100&entity=custom_field");
  const editor = wire(["viewActivity"], () => rows);
  assert.ok(!(await editor.render()).includes("#/settings/datamodel"), "no Data model link without manageSchema");
});
