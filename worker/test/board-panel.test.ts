import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// Redesign steps 5 and 6: the lane board (sticky headers, counts, due in 7 days, compact cards, Board/List switch) and the
// right-side preview panel wired to the pursuit, partner and contact openers. Read-the-public-files checks, plus node vm runs of
// ui-kit.js and of the real preview block of client.js against a tiny fake DOM (no jsdom).
const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const kit = read("ui-kit.js");
const client = read("client.js");
const css = read("styles.css");

// ---------- fake DOM ----------
type L = (e: any) => void;
class El {
  tag: string; attrs: Record<string, string> = {}; listeners: Record<string, L[]> = {}; children: El[] = []; dataset: Record<string, string> = {};
  classes = new Set<string>(); hidden = false; className = ""; textContent = ""; innerHTML = ""; parent: El | null = null; id = ""; removed = false; stubs: Record<string, El> = {};
  constructor(tag = "div", public doc?: Doc) { this.tag = tag; }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t: string, f: L) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
  dispatchEvent(e: any) { e.target ||= this; for (const f of this.listeners[e.type] || []) f(e); return true; }
  focus() { if (this.doc) this.doc.activeElement = this; }
  // closest("dialog") is true for elements flagged as living in a modal dialog.
  closest(sel: string): El | null { return sel === "dialog" && this.inDialog ? this : null; }
  inDialog = false;
  contains(o: El | null) { for (let n = o; n; n = n.parent) if (n === this) return true; return false; }
  appendChild(c: El) { c.parent = this; this.children.push(c); return c; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; this.removed = true; }
  get classList() { const s = this.classes; return { add: (c: string) => s.add(c), toggle: (c: string, on: boolean) => (on ? s.add(c) : s.delete(c)), contains: (c: string) => s.has(c) }; }
  querySelectorAll() { return []; }
  querySelector(sel: string): El | null { return this.stubs[sel] || null; }
}
class Doc {
  activeElement: El | null = null; body = new El("body", this); listeners: Record<string, L[]> = {}; openDialog = false;
  createElement(tag: string) { const e = new El(tag, this); const h2 = new El("h2", this); e.stubs.h2 = h2; h2.parent = e; return e; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t: string, f: L) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
  fire(t: string, e: any) { for (const f of [...(this.listeners[t] || [])]) f(e); }
  querySelector(sel: string) { return sel === "dialog[open]" && this.openDialog ? new El("dialog") : null; }
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const key = (k: string) => ({ type: "keydown", key: k, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });

function loadKit(extra: Record<string, any> = {}) {
  const doc = new Doc();
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtNum: (n: unknown) => String(n), ...extra };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  vm.runInContext(kit, vm.createContext({ window: win, document: doc, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  return { ui: App.ui, doc, App };
}

// ================= step 5: board =================
test("laneHead: sticky header markup with name, count and the due-in-7-days line; text is escaped", () => {
  const { ui } = loadKit();
  const h = ui.laneHead({ name: "Capture", count: 3, due: 2 });
  assert.match(h, /^<header class="col-head">/);
  assert.match(h, /<h2>Capture<\/h2>/);
  assert.match(h, /<span class="n">3<span class="sr-only"> pursuits<\/span><\/span>/);
  assert.match(h, /<p class="col-sum">2 due in 7 days<\/p>/);
  assert.match(ui.laneHead({ name: "Qualifying", count: 1, due: 0 }), /pursuit<\/span>[\s\S]*0 due in 7 days/, "singular noun, zero still shown");
  assert.ok(!ui.laneHead({ name: "Won", count: 4, due: null }).includes("col-sum"), "closed lanes have no due line");
  const x = ui.laneHead({ name: '<img src=x onerror=alert(1)>', count: 1, due: null });
  assert.ok(!x.includes("<img"), x);
  assert.equal(ui.laneLabel({ name: "Proposal", count: 2, due: 1 }), "Proposal, 2 pursuits, 1 due in 7 days");
  assert.equal(ui.laneLabel({ name: "Lost", count: 1, due: null }), "Lost, 1 pursuit");
});

test("dueSoon: counts cards due today through 7 days out; overdue, later, undated and closed (null) never count", () => {
  const { ui } = loadKit();
  const cards = [{ d: 0 }, { d: 1 }, { d: 7 }, { d: 8 }, { d: -1 }, { d: null }, { d: undefined }, { d: 3 }];
  assert.equal(ui.dueSoon(cards, (c: any) => c.d), 4, "0, 1, 3 and 7 count");
  assert.equal(ui.dueSoon(cards, (c: any) => c.d, 1), 2, "custom window");
  assert.equal(ui.dueSoon([], () => 1), 0);
  assert.equal(ui.dueSoon(null, () => 1), 0);
});

test("board: lanes use laneHead and dueSoon; only open stages before Submitted and Pending Award can have deadlines due", () => {
  assert.match(client, /const laneDaysLeft = p => \(A\.isISO\(p\.due\) && countsDown\(p\) \? A\.daysFrom\(p\.due\) : null\);/);
  assert.match(client, /const countsDown = p => A\.isOpen\(p\) && !A\.RESPONDED\.includes\(p\.stage\);/);
  assert.match(client, /due: A\.OPEN\.includes\(s\) \? A\.ui\.dueSoon\(cards, laneDaysLeft\) : null/);
  assert.ok(client.includes("A.ui.laneHead(head)") && client.includes('aria-label="${esc(A.ui.laneLabel(head))}"'));
  assert.ok(client.includes('<section class="col lane" data-stage="${esc(s)}"'), "lane keeps data-stage for drag and drop");
  assert.match(client, /bindDnD\(box\)/);
});

test("lane CSS: 288px lanes, sticky header, scrolling body, compact clamped card, high-priority edge", () => {
  assert.match(css, /\.board \{[^}]*grid-auto-columns: 288px/);
  assert.match(css, /\.col-head \{[^}]*position: sticky; top: 0/);
  assert.match(css, /\.col-body \{[^}]*overflow-y: auto/);
  assert.match(css, /\.col \{[^}]*max-height:/);
  assert.match(css, /\.pcard \.t \{[^}]*-webkit-line-clamp: 2/);
  assert.match(css, /\.pcard\.prio-high \{ border-left: 3px solid var\(--warn-dot\)/);
  assert.match(css, /\.col-sum \{/);
  assert.match(css, /@media \(hover: hover\) \{ \.bcard:not\(:hover\):not\(:focus-within\) \.bcard-actions \{ opacity: 0; \} \}/, "quick actions appear on hover or focus, always on touch");
});

test("compact card: Preview and Move buttons are labelled; Move and dragging keep the edit permission gate; drag-and-drop is untouched", () => {
  const card = client.slice(client.indexOf("const pcard = p =>"), client.indexOf("const laneDaysLeft"));
  assert.ok(card.includes('${A.can("edit", p) ? \' draggable="true"\' : ""}'), "draggable only with edit rights");
  assert.match(card, /\$\{A\.can\("edit", p\) \? `<button type="button" class="icon-btn sm bare" data-action="move-pursuit"[^`]*aria-label="Move \$\{esc\(p\.title\)\} to another stage"/);
  assert.match(card, /data-action="open-pursuit" data-id="\$\{esc\(p\.id\)\}" aria-label="Preview \$\{esc\(p\.title\)\}"/);
  assert.ok(card.includes('class="title-btn card-open t" data-action="open-pursuit"'), "title is still the real button");
  assert.ok(card.includes("data-stop-card"), "quick actions do not trigger the card click");
  assert.ok(card.includes('p.priority === "High" && A.isOpen(p) ? " prio-high"') && card.includes('<span class="badge b-red">High</span>'), "priority is a tag too, not only an edge colour");
  assert.ok(!/border-left:\s*3px solid var\(--stage/.test(css.slice(css.indexOf(".pcard {"), css.indexOf(".pcard:active"))), "no stage stripe on cards");
  for (const needle of ['actions["move-pursuit"]', "function bindDnD", "dragstart", "drop"]) assert.ok(client.includes(needle), needle);
  assert.match(client, /if \(!p \|\| p\.stage === stage\) return;\s*return save\(A\.api\("PUT", `\/api\/pursuits\/\$\{id\}`, \{ stage \}\)/);
});

test("Board/List switch lives in the view-tab row, keeps the pressed state and saves the choice", () => {
  assert.ok(client.includes("${indexTabs({ ...tabs, extra: seg })}"), "seg passed as the tab row's extra");
  assert.match(client, /const seg = `<div class="seg" role="group" aria-label="Layout">[\s\S]*?data-pmode="board"[\s\S]*?Board[\s\S]*?data-pmode="list"[\s\S]*?List/);
  assert.ok(/aria-pressed="\$\{mode === "board"\}"/.test(client) && /aria-pressed="\$\{mode === "list"\}"/.test(client), "aria-pressed reflects the mode");
  assert.match(client, /A\.prefs\.pipeMode = b\.dataset\.pmode; A\.savePrefs\(\);[\s\S]{0,120}?if \(rawRoute\(\) === "pursuits" && b\.dataset\.pmode === "board"\) location\.hash = "#\/pipeline"; else A\.render\(\);/);
  assert.ok(/\.tabs-row \.seg \{/.test(css) && /\.tabs-row \{ display: flex/.test(css));
  assert.match(client, /<div class="tabs-row">\$\{A\.ui\.tabs\([\s\S]*?\$\{o\.extra/, "the tab row hosts the extra control");
});

test("the board hint is a caption that hides for good after the first successful drag", () => {
  assert.ok(client.includes('mode === "board" && A.prefs.boardHint !== "done"'));
  assert.match(client, /\.then\(out => \{ if \(out\) hideBoardHint\(\); \}\)/);
  assert.match(client, /function hideBoardHint\(\) \{[\s\S]*A\.prefs\.boardHint = "done"; A\.savePrefs\(\);/);
});

// ================= step 6: preview panel =================
test("panelActions: Open record always; Move, Edit and Delete only with the matching permission; read-only note otherwise; ids are escaped", () => {
  const { ui } = loadKit();
  const base = { kind: "pursuit", id: "p1", moveAction: "move-pursuit", editAction: "edit-pursuit", deleteAction: "delete-pursuit", note: "Read-only for your role." };
  const full = ui.panelActions({ ...base, canEdit: true, canDelete: true });
  for (const a of ['data-action="open-record" data-kind="pursuit"', 'data-action="move-pursuit"', 'data-action="edit-pursuit"', 'data-action="delete-pursuit"']) assert.ok(full.includes(a), a);
  assert.ok(!full.includes("Read-only"));
  const editOnly = ui.panelActions({ ...base, canEdit: true, canDelete: false });
  assert.ok(editOnly.includes("edit-pursuit") && editOnly.includes("move-pursuit") && !editOnly.includes("delete-pursuit"));
  const viewer = ui.panelActions({ ...base, canEdit: false, canDelete: false });
  assert.ok(viewer.includes("open-record") && !/edit-pursuit|move-pursuit|delete-pursuit/.test(viewer));
  assert.ok(viewer.includes('<p class="small muted panel-note">Read-only for your role.</p>'));
  const hostile = ui.panelActions({ ...base, id: '"><script>x</script>', canEdit: true, canDelete: true });
  assert.ok(!hostile.includes("<script>"), hostile);
});

test("panel.close(false) closes without moving focus (route changes); close() returns focus to the opener", () => {
  const h = loadKit();
  const opener = new El("button", h.doc); const other = new El("button", h.doc); other.focus();
  h.ui.panel.open({ title: "T", opener }); h.ui.panel.close(false);
  assert.ok(!h.ui.panel.isOpen()); assert.notEqual(h.doc.activeElement, opener, "focus is not sent back to the opener");
  h.ui.panel.open({ title: "T", opener }); h.ui.panel.close();
  assert.equal(h.doc.activeElement, opener);
});

// The real preview block from client.js, run against stubs for the helpers it uses.
const start = client.indexOf("// ================= preview panel");
const end = client.indexOf("  const contactForm = rec =>");
assert.ok(start > 0 && end > start, "preview block found");
const block = client.slice(start, end);

type Rec = Record<string, any>;
function wire(role: "Admin" | "Editor" | "Member" | "Viewer", records: Record<string, Rec[]>) {
  const h = loadKit();
  const user = { id: "u1", role };
  const A = h.App;
  A.user = user;
  A.can = (perm: string, rec?: Rec) => (role === "Viewer" ? false : role === "Member" ? !!rec && rec.createdBy === user.id : true) && perm !== "never";
  A.get = (kind: string, id: string) => (records[kind] || []).find(r => r.id === id) || null;
  A.isOpen = (p: Rec) => p.stage !== "Won";
  A.isISO = (s: string) => /^\d{4}-/.test(s || "");
  A.fmtLong = (s: string) => `Long ${s}`;
  A.member = () => ({ name: "Dana Fictional" });
  A.toast = (m: string) => toasts.push(m);
  const toasts: string[] = [], actions: Record<string, (id: string, el?: any) => void> = {};
  const renders: string[] = [];
  A.render = () => renders.push(location.hash);
  const location = { hash: "#/pipeline" };
  const dialogs: any[] = [];
  const $$ = (sel: string) => (sel === "dialog[open]" ? dialogs.filter(d => d.open) : []);
  const wrapper = `(function (A, esc, row, icon, stageBadge, scoreBadge, roleBadge, dueHTML, taBadge, ndaBadge, partnerName, partnerPursuits, contactPursuits, telHref, SCORE_NOTE, actions, document, $$, location, cfPreview, SA, VL) {
    ${block}
    return { showPreview, refreshPreview, PREVIEWS };
  })`;
  const doc = h.doc;
  const fn = vm.runInContext(wrapper, vm.createContext({ Object }));
  const row = (k: string, v: string) => `<div><dt>${k}</dt><dd>${v || "Not set"}</dd></div>`;
  // SA/VL stand in for the per-site instance options (SET_ASIDES_ENABLED, VALUE_LABEL); stubbed to today's default
  // behavior (set-asides shown, "TCV" label) so this preview-panel test exercises the unchanged default.
  const api = fn(A, esc, row, A.icon, (s: string) => `<b>${esc(s)}</b>`, () => "<i>score</i>", () => "<i>role</i>", () => "<i>due</i>", (s: string) => `<b>${esc(s)}</b>`, (s: string) => `<b>${esc(s)}</b>`,
    (id: string) => (records.partner || []).find(p => p.id === id)?.name, () => [], () => [], (s: string) => s, "Sample scoring model only.", actions, doc, $$, location, () => "", () => true, () => "TCV");
  return { ...h, A, api, actions, toasts, records, doc, location, renders, dialogs };
}
const PURSUIT = { id: "p1", title: "Fictional Range Support <b>", agency: "Dept. of Examples", solicitation: "EX-1", setAside: "", route: "Prime", priority: "High", bid: "Bid", bidReason: "", due: "2026-11-02", stage: "Capture", prime: "pa1", partners: ["pa2"], owner: "u1", createdBy: "u1" };
const PARTNER = { id: "pa1", name: "Northwind Sample LLC", type: "Small business", ta: "In draft", nda: "On file", uei: "UEI123", contact: "c1", caps: ["Data"], vehicles: [], createdBy: "u1" };
const PARTNER2 = { ...PARTNER, id: "pa2", name: "Contoso Sample Inc", createdBy: "u9" };
const CONTACT = { id: "c1", name: "Riley Example", kind: "Partner", role: "Capture lead", org: "Northwind Sample LLC", email: "riley@example.test", phone: "555-0100", owner: "u1", createdBy: "u1" };
const DATA = () => ({ pursuit: [PURSUIT, { ...PURSUIT, id: "p2", createdBy: "u9" }], partner: [PARTNER, PARTNER2], contact: [CONTACT, { ...CONTACT, id: "c2", createdBy: "u9" }] });

test("panel wiring: row or card click, Enter and the open actions open the preview for pursuits, partners and contacts", () => {
  for (const [kind, id, title] of [["pursuit", "p1", "Fictional Range Support &lt;b&gt;"], ["partner", "pa1", "Northwind Sample LLC"], ["contact", "c1", "Riley Example"]] as const) {
    const w = wire("Admin", DATA());
    const opener = new El("button", w.doc); opener.focus();
    w.actions[`open-${kind}`](id, opener);
    assert.ok(w.ui.panel.isOpen(), `${kind} opens the panel`);
    const el = w.ui.panel.element() as El;
    assert.equal(el.attrs.role, "dialog"); assert.equal(el.attrs["aria-modal"], "false");
    assert.ok(el.innerHTML.includes(`>${title}</h2>`), `${kind} title is escaped`);
    assert.ok(el.innerHTML.includes(`data-action="open-record" data-kind="${kind}" data-id="${id}"`), `${kind} has Open record`);
    assert.equal(w.doc.activeElement, el.stubs.h2, "focus moved into the panel");
    assert.ok(!el.innerHTML.includes("<b>Fictional") && !el.innerHTML.includes("<script"), "no raw markup from data");
  }
  // the three openers are the only route in, and keep their names for row/card delegation
  for (const k of ["pursuit", "partner", "contact"]) assert.ok(client.includes(`actions["open-${k}"] = (id, el) => openRecord("${k}", id, el);`), k);
  assert.ok(client.includes('bindRowOpen(el.querySelector("#pipe-results"), "open-pursuit")'));
});

test("panel wiring: opened from inside a modal dialog (the page behind is inert), the modal closes and the record page opens instead", () => {
  const w = wire("Admin", DATA());
  const inModal = new El("button", w.doc); inModal.inDialog = true;
  for (const [kind, id] of [["pursuit", "p1"], ["partner", "pa1"], ["contact", "c1"]]) {
    const dlg = { open: true, close() { this.open = false; } };
    w.dialogs.push(dlg);
    w.actions[`open-${kind}`](id, inModal);
    assert.equal(dlg.open, false, `${kind}: the modal is closed first`);
    assert.equal(w.location.hash, `#/${kind}/${id}`);
    assert.ok(!w.ui.panel.isOpen());
  }
});

test("panel: Esc closes and focus returns to the opener; Open record goes to the record page for each kind, with the id URL-encoded", () => {
  const w = wire("Admin", DATA());
  const opener = new El("button", w.doc); opener.focus();
  w.actions["open-pursuit"]("p1", opener);
  (w.ui.panel.element() as El).dispatchEvent(key("Escape"));
  assert.ok(!w.ui.panel.isOpen()); assert.equal(w.doc.activeElement, opener, "Esc returns focus to the opener");

  const btn = (kind: string) => { const b = new El("button", w.doc); b.dataset.kind = kind; return b; };
  for (const [kind, id] of [["pursuit", "p1"], ["partner", "pa1"], ["contact", "c1"]]) {
    w.actions[`open-${kind}`](id, opener);
    w.actions["open-record"](id, btn(kind));
    assert.equal(w.location.hash, `#/${kind}/${id}`, `${kind}: the hashchange handler closes the panel and renders the page`);
  }
  w.actions["open-record"]("a b/#?", btn("pursuit"));
  assert.equal(w.location.hash, "#/pursuit/a%20b%2F%23%3F");
  w.ui.panel.open({ title: "T", opener });
  w.actions["open-record"]("a b/#?", btn("pursuit"));
  assert.ok(!w.ui.panel.isOpen(), "same hash: no hashchange, so the panel is closed here");
  assert.deepEqual(w.renders, ["#/pursuit/a%20b%2F%23%3F"], "and the page re-rendered");
  assert.notEqual(w.doc.activeElement, opener, "close(false): focus is not sent back to the opener, the page render takes it");
  w.actions["open-record"]("x", btn("constructor")); w.actions["open-record"]("x", new El("button", w.doc)); w.actions["open-record"]("", btn("pursuit"));
  assert.equal(w.location.hash, "#/pursuit/a%20b%2F%23%3F", "unknown kinds and empty ids are ignored");
  assert.equal(w.renders.length, 1);
});

test("panel: only one at a time; a team chip inside the panel swaps it and focus still returns to the original opener", () => {
  const w = wire("Admin", DATA());
  const opener = new El("button", w.doc); opener.focus();
  w.actions["open-pursuit"]("p1", opener);
  const first = w.ui.panel.element() as El;
  const chip = new El("button", w.doc); chip.parent = first; // lives inside the open panel
  w.actions["open-partner"]("pa1", chip);
  assert.ok(first.removed, "first panel replaced");
  assert.equal(w.doc.body.children.filter((c: El) => !c.removed).length, 1);
  (w.ui.panel.element() as El).dispatchEvent(key("Escape"));
  assert.equal(w.doc.activeElement, opener);
});

test("panel refresh: shows the saved values, closes when the record is gone, and a missing record only toasts", () => {
  const data = DATA(); const w = wire("Admin", data);
  const opener = new El("button", w.doc);
  w.actions["open-contact"]("c1", opener);
  data.contact[0].name = "Riley Renamed"; w.api.refreshPreview();
  assert.ok((w.ui.panel.element() as El).innerHTML.includes(">Riley Renamed</h2>"));
  data.contact.splice(0, 1); w.api.refreshPreview();
  assert.ok(!w.ui.panel.isOpen(), "deleted record closes the panel");
  w.actions["open-partner"]("gone", opener);
  assert.deepEqual(w.toasts, ["That partner no longer exists."]); assert.ok(!w.ui.panel.isOpen());
  w.api.refreshPreview(); // no panel, no error
});

test("permission gating: Viewer sees no Edit, Move or Delete; Editor sees all; Member only on own records, with the existing note otherwise", () => {
  const mutate = /data-action="(?:edit|delete|move)-(?:pursuit|partner|contact)"|partner-status/;
  for (const [kind, own, other] of [["pursuit", "p1", "p2"], ["partner", "pa1", "pa2"], ["contact", "c1", "c2"]] as const) {
    const v = wire("Viewer", DATA()); v.actions[`open-${kind}`](own, new El("button", v.doc));
    const vh = (v.ui.panel.element() as El).innerHTML;
    assert.ok(!mutate.test(vh), `Viewer ${kind}: no mutating controls`);
    assert.ok(vh.includes("open-record") && vh.includes("Read-only for your role."));

    const e = wire("Editor", DATA()); e.actions[`open-${kind}`](own, new El("button", e.doc));
    const eh = (e.ui.panel.element() as El).innerHTML;
    assert.ok(eh.includes(`data-action="edit-${kind}"`) && eh.includes(`data-action="delete-${kind}"`), `Editor ${kind}: edit and delete`);
    assert.equal(kind === "pursuit", eh.includes('data-action="move-pursuit"'), "Move stage is a pursuit control");

    const m1 = wire("Member", DATA()); m1.actions[`open-${kind}`](own, new El("button", m1.doc));
    assert.ok((m1.ui.panel.element() as El).innerHTML.includes(`data-action="edit-${kind}"`), `Member ${kind}: own record`);
    const m2 = wire("Member", DATA()); m2.actions[`open-${kind}`](other, new El("button", m2.doc));
    const mh = (m2.ui.panel.element() as El).innerHTML;
    assert.ok(!mutate.test(mh) && mh.includes(`Members can edit only ${kind}s they added.`), `Member ${kind}: someone else's record`);
  }
  // partner quick fixes follow the same gate as the modal
  const ed = wire("Editor", DATA()); ed.actions["open-partner"]("pa1", new El("button", ed.doc));
  assert.ok((ed.ui.panel.element() as El).innerHTML.includes('data-action="partner-status"'));
});

test("panel source: permission results come from A.can, every interpolation goes through esc(), and there are no new API calls", () => {
  for (const needle of ['canEdit: A.can("edit", p), canDelete: A.can("delete", p)', 'canEdit: mod, canDelete: A.can("delete", p)', 'canEdit: A.can("edit", c), canDelete: A.can("delete", c)']) assert.ok(block.includes(needle), needle);
  assert.ok(!/A\.api\(|fetch\(|XMLHttpRequest/.test(block), "the panel reads data already loaded");
  assert.ok(!/innerHTML\s*=/.test(block), "markup goes through ui.panel.open");
  assert.match(client, /A\.render\(\);\s*refreshPreview\(\);/, "save() refreshes the open preview");
  assert.ok(client.includes('window.addEventListener("hashchange", () => { A.ui.panel.close(false);'), "route change closes the panel");
});

test("panel CSS: right drawer under the top bar, full-width sheet on narrow screens, single-column fields", () => {
  assert.match(css, /\.panel \{[^}]*position: fixed; top: var\(--topbar-h\); right: 0;[^}]*width: min\(440px, 100vw\)/);
  assert.match(css, /@media \(max-width: 559px\) \{ \.panel \{ top: 0; width: 100vw;/);
  assert.match(css, /\.panel-dl \{ grid-template-columns: 1fr;/);
});
