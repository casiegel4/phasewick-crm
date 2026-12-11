// UX Batch 2, run 2: D1 (dashboard cards fold; empty cards to one line; lower cards folded on a phone),
// P8 + M2 (phones: one Filters button on Pipeline with the board or list first; pursuit match score above the OTA card).
// ui-kit.js, layout-dnd.js and the dashboard fold block of client.js run in a node vm against a tiny fake DOM (no jsdom).
// All data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const kit = read("ui-kit.js");
const dnd = read("layout-dnd.js");
const client = read("client.js");
const css = read("styles.css");
const chCss = read("chat-home-pages.css");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ---------- a tiny fake DOM: compound selectors (tag.class#id[attr]) joined by spaces or ">" ----------
type L = (e: any) => void;
class El {
  id = ""; classes = new Set<string>(); attrs: Record<string, string> = {}; dataset: Record<string, string> = {};
  children: El[] = []; parentNode: El | null = null; listeners: Record<string, L[]> = {};
  hidden = false; type = ""; tabIndex = 0; title = ""; isConnected = true; innerHTML = ""; _text = "";
  constructor(public tag = "div") { this.tag = tag.toLowerCase(); }
  get className() { return [...this.classes].join(" "); }
  set className(v: string) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() { const s = this.classes; return { add: (...c: string[]) => c.forEach(x => s.add(x)), remove: (...c: string[]) => c.forEach(x => s.delete(x)), contains: (c: string) => s.has(c), toggle: (c: string, f?: boolean) => { const on = f === undefined ? !s.has(c) : !!f; if (on) s.add(c); else s.delete(c); return on; } }; }
  get textContent(): string { return this._text + this.children.map(c => c.textContent).join(""); }
  set textContent(v: string) { this._text = String(v); }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); if (k.startsWith("data-")) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v); }
  getAttribute(k: string) { return k === "id" ? (this.id || null) : k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  dispatchEvent(e: any) { const ev = { target: this, preventDefault() {}, stopPropagation() {}, ...e }; (this.listeners[ev.type] || []).slice().forEach(f => f(ev)); return true; }
  click() { this.dispatchEvent({ type: "click" }); }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() { const p = this.parentNode; if (!p) return null; const i = p.children.indexOf(this); return p.children[i + 1] || null; }
  detach() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(x => x !== this); }
  appendChild(c: El) { c.detach(); c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c: El, ref: El | null) { c.detach(); c.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  contains(o: El | null) { for (let n = o; n; n = n.parentNode) if (n === this) return true; return false; }
  is(simple: string) {
    const m = /^([a-z0-9]*)((?:[.#][\w-]+|\[[^\]]+\])*)$/i.exec(simple);
    if (!m) return false;
    if (m[1] && this.tag !== m[1].toLowerCase()) return false;
    for (const p of m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) || []) {
      if (p[0] === ".") { if (!this.classes.has(p.slice(1))) return false; }
      else if (p[0] === "#") { if (this.id !== p.slice(1)) return false; }
      else { const a = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(p)!; if (a[2] === undefined ? !(a[1] in this.attrs) : this.attrs[a[1]] !== a[2]) return false; }
    }
    return true;
  }
  matches(sel: string): boolean {
    return sel.split(",").some(one => {
      const parts = one.trim().replace(/\s*>\s*/g, " > ").split(/\s+/);
      const match = (node: El | null, i: number): boolean => {
        if (!node || !node.is(parts[i])) return false;
        if (i === 0) return true;
        if (parts[i - 1] === ">") return match(node.parentNode, i - 2);
        for (let a = node.parentNode; a; a = a.parentNode) if (match(a, i - 1)) return true;
        return false;
      };
      return match(this, parts.length - 1);
    });
  }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  all(): El[] { return this.children.flatMap(c => [c, ...c.all()]); }
  querySelectorAll(sel: string) { return this.all().filter(n => n.matches(sel)); }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] || null; }
}
const h = (tag: string, cls = "", kids: (El | string)[] = [], attrs: Record<string, string> = {}) => {
  const e = new El(tag);
  if (cls) e.className = cls;
  Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
  kids.forEach(k => { if (typeof k === "string") e._text += k; else e.appendChild(k); });
  return e;
};

function makeEnv(o: { phone?: boolean; storage?: Record<string, string>; clientsEnabled?: boolean } = {}) {
  const store: Record<string, string> = { ...(o.storage || {}) };
  const media: string[] = [];
  const App: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, user: { id: 7, name: "Dana Fictional" }, db: { clientsEnabled: o.clientsEnabled !== false },
    api: () => Promise.resolve(null), announce() {}, toast() {},
  };
  const document: any = { createElement: (t: string) => new El(t), getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  const window: any = {
    App, document, Event: class { constructor(public type: string) {} },
    requestAnimationFrame: (f: () => void) => f(),
    matchMedia: (q: string) => { media.push(q); return { matches: !!o.phone }; },
    localStorage: { getItem: (k: string) => (k in store ? store[k] : null), setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } },
  };
  const ctx = vm.createContext({ window, document, setTimeout, clearTimeout, Object, Array, String, Number, JSON, Set, Promise });
  vm.runInContext(kit, ctx, { filename: "ui-kit.js" });
  vm.runInContext(dnd, ctx, { filename: "layout-dnd.js" });
  // The dashboard fold block of client.js, exactly as shipped.
  const start = client.indexOf("  const dashFoldKey = ");
  const end = client.indexOf("  A.views.dashboard = {");
  assert.ok(start > 0 && end > start, "fold block found");
  const fold = vm.runInContext(`(function (A) {\n${client.slice(start, end)}\nreturn foldDashboard;\n})`, ctx)(App);
  return { App, store, media, fold, window };
}

// The dashboard as client.js draws it: head, KPI strip, Respond next (respond.js markup), then ui.card cards.
function dashboardDom(o: { respondEmpty?: boolean } = {}) {
  const root = h("div");
  root.appendChild(h("div", "page-head", [h("div", "", [h("h1", "", ["Good morning, Dana"])]), h("div", "actions", [h("button", "btn", ["New pursuit"])])]));
  root.appendChild(h("div", "tiles kpi-strip", ["Open pursuits", "Respond-by"].map(l => h("a", "tile", [h("div", "label", [l])]))));
  const grid = root.appendChild(h("div", "dash-grid"));
  const respond = h("section", "card", [
    h("div", "card-head", [h("h2", "", ["Respond next ", h("span", "sub", ["· soonest due, whole team"])], { id: "d-rb" }), h("a", "small", ["Respond-by queue"], { href: "#/respond" })]),
    h("div", "rb-groups-mini", [h("button", "link-btn small", ["0 due"], { "data-action": "rb-view" })]),
    o.respondEmpty !== false
      ? h("div", "empty sm", [h("strong", "", ["Nothing waiting for a response"]), h("p", "", ["New RFIs, notices and partner requests show up here."])])
      : h("ol", "rb-next", [h("li", "rb-mini", [h("div", "rb-head"), h("button", "title-btn", ["Fictional RFI"], { "data-id": "r1" })])]),
  ], { "aria-labelledby": "d-rb" });
  const uiCard = (id: string, title: string, body: El, foot?: El) => h("section", "card ui-card", [
    h("header", "card-head", [h("h2", "card-title", [title], { id: `${id}-t` })]), h("div", "card-body", [body], { id: `${id}-body` }), ...(foot ? [foot] : [])], { id });
  const cells: [string, El][] = [
    ["dash-a dash-7", respond],
    ["dash-a dash-5", uiCard("d-fu", "Follow-ups due", h("ul", "rows", [h("li", "", ["Call the made-up office"])]))],
    ["dash-a dash-6", uiCard("d-best", "Best matches", h("ul", "rows", [h("li", "", ["Fictional range support"])]), h("footer", "card-foot", [h("button", "link-btn small", ["Match-score profile"], { "data-action": "edit-profile" })]))],
    ["dash-a dash-6", uiCard("d-due", "Upcoming response deadlines", h("div", "empty sm", [h("strong", "", ["No deadlines in the next 30 days"]), h("p", "", ["New pursuits with due dates show up here."])]))],
    ["dash-a dash-12", uiCard("d-act", "Recent activity", h("div", "tl-compact", ["Edited a made-up record"]), h("footer", "card-foot", [h("a", "small", ["Activity log"], { href: "#/activity" })]))],
  ];
  cells.forEach(([cls, sec]) => grid.appendChild(h("div", cls, [sec])));
  return { root, grid };
}
const card = (root: El, id: string) => root.querySelector(`section#${id}`) || root.querySelector(`section[aria-labelledby="${id}"]`)!;
const foldBtn = (sec: El) => sec.querySelector("[data-card-fold]")!;
const bodyOf = (sec: El) => sec.querySelector(".card-fold-body")!;
const isOpen = (sec: El) => foldBtn(sec).getAttribute("aria-expanded") === "true";

test("D1: an empty Respond next card renders as one line that says what is empty, with a Show button wired to its body", () => {
  const env = makeEnv();
  const { root } = dashboardDom();
  env.fold(root);
  const rb = card(root, "d-rb");
  const btn = foldBtn(rb), body = bodyOf(rb);
  assert.equal(btn.tag, "button");
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(btn.getAttribute("aria-controls"), body.id);
  assert.equal(body.id, "d-rb-fold");
  assert.equal(body.hidden, true, "the empty state is hidden, not removed");
  assert.ok(rb.classList.contains("is-folded") && rb.classList.contains("is-empty"));
  assert.ok(rb.querySelector(".card-head")!.contains(btn), "the one line is the card head: title, queue link and the button");
  assert.match(btn.innerHTML, /<span class="card-fold-lbl">Nothing waiting for a response<\/span><span class="sr-only">, show Respond next<\/span>/);
  assert.ok(rb.parentNode!.classList.contains("has-folded"), "the grid cell stops stretching to its neighbour's height");
  // Only the head stays outside the body; the group counts and the empty state moved inside it.
  assert.deepEqual(rb.children.map(c => c.className), ["card-head", "card-fold-body"]);
  assert.ok(body.querySelector(".rb-groups-mini") && body.querySelector(".empty"));
  // A card with something in it does not fold on a desktop.
  assert.equal(isOpen(card(root, "d-fu")), true);
  assert.match(foldBtn(card(root, "d-fu")).innerHTML, /<span class="card-fold-lbl">Hide<\/span><span class="sr-only"> Follow-ups due<\/span>/);
  // Another empty card folds the same way, with its own empty title.
  const due = card(root, "d-due");
  assert.equal(isOpen(due), false);
  assert.match(foldBtn(due).innerHTML, /No deadlines in the next 30 days<\/span><span class="sr-only">, show Upcoming response deadlines<\/span>/);
});

test("D1: expanding the one line shows the previous empty state and its actions; the choice is remembered per user", () => {
  const env = makeEnv();
  const { root } = dashboardDom();
  env.fold(root);
  const rb = card(root, "d-rb");
  foldBtn(rb).click();
  assert.equal(isOpen(rb), true);
  const body = bodyOf(rb);
  assert.equal(body.hidden, false);
  assert.ok(!rb.classList.contains("is-folded") && !rb.parentNode!.classList.contains("has-folded"));
  assert.equal(body.querySelector(".empty strong")!.textContent, "Nothing waiting for a response");
  assert.ok(body.querySelector('[data-action="rb-view"]'), "the per-type due/overdue buttons are back");
  assert.match(foldBtn(rb).innerHTML, /Hide<\/span><span class="sr-only"> Respond next<\/span>/);
  assert.deepEqual(JSON.parse(env.store["bd-dash-fold:7"]), { "d-rb": 1 });
  // Next render: the saved choice wins over the empty default; another user still gets the default.
  const again = dashboardDom();
  const env2 = makeEnv({ storage: env.store });
  env2.fold(again.root);
  assert.equal(isOpen(card(again.root, "d-rb")), true);
  const other = makeEnv({ storage: env.store });
  other.App.user = { id: 8, name: "Sam Example" };
  const third = dashboardDom();
  other.fold(third.root);
  assert.equal(isOpen(card(third.root, "d-rb")), false);
  // Folding a full card is remembered too.
  foldBtn(card(again.root, "d-best")).click();
  assert.equal(isOpen(card(again.root, "d-best")), false);
  assert.deepEqual(JSON.parse(env2.store["bd-dash-fold:7"]), { "d-rb": 1, "d-best": 0 });
});

test("D1: on a phone the cards below the top row start folded; the top row and KPI strip stay open", () => {
  const env = makeEnv({ phone: true });
  const { root } = dashboardDom({ respondEmpty: false });
  env.fold(root);
  assert.ok(env.media.includes("(max-width: 720px), (pointer: coarse) and (max-width: 900px)"), "phone = 720px or narrower, or touch up to 900px");
  assert.equal(isOpen(card(root, "d-rb")), true, "Respond next (top row, has items) open");
  assert.equal(isOpen(card(root, "d-fu")), true, "Follow-ups (top row) open");
  for (const id of ["d-best", "d-due", "d-act"]) {
    assert.equal(isOpen(card(root, id)), false, `${id} folded on a phone`);
    assert.equal(bodyOf(card(root, id)).hidden, true);
  }
  assert.match(foldBtn(card(root, "d-act")).innerHTML, /<span class="card-fold-lbl">Show<\/span><span class="sr-only"> Recent activity<\/span>/);
  // Footer links (Activity log, Match-score profile) are inside the folded body, one tap away.
  assert.ok(bodyOf(card(root, "d-act")).querySelector('a[href="#/activity"]'));
  assert.ok(bodyOf(card(root, "d-best")).querySelector('[data-action="edit-profile"]'));
  assert.ok(!root.querySelector(".kpi-strip")!.querySelector("[data-card-fold]"), "the KPI strip does not fold");
  // Expanding works and sticks on the next phone render.
  foldBtn(card(root, "d-act")).click();
  assert.equal(isOpen(card(root, "d-act")), true);
  const again = dashboardDom({ respondEmpty: false });
  makeEnv({ phone: true, storage: env.store }).fold(again.root);
  assert.equal(isOpen(card(again.root, "d-act")), true);
  assert.equal(isOpen(card(again.root, "d-best")), false);
  // The same cards stay open on a desktop.
  const desk = dashboardDom({ respondEmpty: false });
  makeEnv({ phone: false }).fold(desk.root);
  for (const id of ["d-rb", "d-fu", "d-best", "d-act"]) assert.equal(isOpen(card(desk.root, id)), true, `${id} open on desktop`);
});

test("D1: Customize layout is still there with folding on; a saved layout that moves a card re-applies the phone default", async () => {
  const env = makeEnv({ phone: true });
  const { root, grid } = dashboardDom({ respondEmpty: false });
  // A saved layout that puts Recent activity first.
  env.App.api = (m: string, u: string) => Promise.resolve(u === "/api/layouts/dashboard" ? { layout: { order: ["card:d-act", "card:d-rb", "card:d-fu", "card:d-best", "card:d-due"] }, shared: false, name: "" } : null);
  env.App.layoutDnd.attachDashboardLayout(root);
  env.fold(root);
  assert.ok(root.querySelector("[data-dash-customize]"), "Customize layout control present");
  assert.ok(root.querySelector("[data-dash-more]"), "the … menu that opens it is present");
  assert.equal(root.querySelectorAll(".card-head .dnd-handle").length, 5, "every card keeps its reorder handle");
  assert.equal(root.querySelectorAll("[data-card-fold]").length, 5, "and every card has a fold button");
  assert.equal(isOpen(card(root, "d-act")), false);
  await new Promise(r => setImmediate(r));
  assert.equal(grid.children[0].querySelector("section")!.id, "d-act", "saved order applied");
  assert.equal(isOpen(card(root, "d-act")), true, "now in the top row, so open");
  assert.equal(isOpen(card(root, "d-fu")), false, "pushed out of the top row, so folded");
  // A card the person already chose keeps their choice through a layout change.
  foldBtn(card(root, "d-act")).click();
  grid.dispatchEvent({ type: "dash-layout-applied" });
  assert.equal(isOpen(card(root, "d-act")), false);
  assert.match(dnd, /dashGrid\.dispatchEvent\(new window\.Event\("dash-layout-applied"\)\)/);
  assert.match(client, /A\.layoutDnd\.attachDashboardLayout\(el\);\n {6}\}\n {6}foldDashboard\(el\);/, "fold runs after the layout handles are in place, on every instance");
});

test("D1: fold CSS uses tokens, keeps 44px touch targets, and the chat shell drops the head gap when folded", () => {
  assert.match(css, /\.card-fold \{ display: inline-flex;[^}]*color: var\(--muted\);[^}]*\}/);
  assert.match(css, /\.card-fold:focus-visible \{ outline: none; box-shadow: var\(--focus\); \}/);
  assert.match(css, /\.card\.is-folded > \.card-head \{ margin-bottom: 0; \}/);
  assert.match(css, /\.card-fold-body\[hidden\] \{ display: none !important; \}/);
  assert.match(css, /\.dash-a\.has-folded \{ align-self: start; \}/);
  assert.match(css, /@media \(pointer: coarse\) \{[\s\S]*?\.card-fold, \.pipe-filters-btn \{ min-height: 44px; \}/);
  assert.match(chCss, /body\.chat-shell \.dash-a > \.card\.is-folded \.card-head \{ margin-bottom: 0; \}/);
  assert.match(chCss, /body\.chat-shell \.dash-a > \.ui-card > \.card-fold-body \{ flex: 1 1 auto; \}/);
  assert.equal((css.match(/prefers-reduced-motion: reduce/g) || []).length, 1, "still one reduced-motion block");
});

// ---------- P8 + M2 ----------
const pipeStart = client.indexOf("  A.views.pipeline = {");
const pipeEnd = client.indexOf("    results(el) {", pipeStart);
const pipe = client.slice(pipeStart, pipeEnd);
const phoneBlock = (() => {
  const i = css.indexOf("@media (max-width: 720px) {\n  .pipe-layout");
  assert.ok(i > 0, "pipeline phone block");
  return css.slice(i, css.indexOf("\n}\n", i));
})();

test("P8: Pipeline has one Filters button that discloses the tabs, Board/List and every filter control", () => {
  assert.equal((pipe.match(/data-pipe-filters/g) || []).length, 2, "one button in the markup (plus its click binding)");
  assert.match(pipe, /<button type="button" class="btn ghost sm pipe-filters-btn" data-pipe-filters aria-expanded="\$\{esc\(pipeFiltersOpen\)\}" aria-controls="pipe-chrome">\$\{icon\("filter"\)\}Filters<span class="pipe-more-n pipe-filters-n" hidden><\/span><\/button>/);
  const chromeStart = pipe.indexOf('<div class="pipe-chrome" id="pipe-chrome" role="group" aria-label="Pipeline views and filters">');
  const chromeEnd = pipe.indexOf('<p class="board-hint"');
  assert.ok(chromeStart > 0 && chromeEnd > chromeStart);
  const chrome = pipe.slice(chromeStart, chromeEnd);
  for (const piece of ["${indexTabs({ ...tabs, extra: seg })}", 'data-filter="q"', 'filterChip("client"', 'filterChip("owner"', "data-pipe-more", 'id="pipe-more-panel"', 'filterChip("agency"', 'filterChip("role"',
    'toggleChip("closed"', "cfChips(\"pursuits\", st)", "pipeColsControlHtml()", "data-clear", 'A.savedSearchBar("pursuits")', 'id="pipe-count" aria-live="polite"']) {
    assert.ok(chrome.includes(piece), `inside the Filters disclosure: ${piece}`);
  }
  // DOM order: page head, Filters bar, chrome, hint, results. The toggle keeps aria-expanded and the layout class in step.
  const order = ['class="page-head"', 'class="pipe-filterbar"', 'class="pipe-chrome"', 'class="board-hint"', 'id="pipe-results"'].map(s => pipe.indexOf(s));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), "markup order");
  assert.match(pipe, /pipeFiltersOpen = filtersBtn\.getAttribute\("aria-expanded"\) !== "true";\n\s+filtersBtn\.setAttribute\("aria-expanded", String\(pipeFiltersOpen\)\);\n\s+el\.querySelector\("\[data-pipe-layout\]"\)\.classList\.toggle\("filters-open", pipeFiltersOpen\);/);
  assert.match(pipe, /const update = \(\) => \{ this\.results\(el\); refresh\(\); syncPipeMore\(toolbar, st\); syncPipeFilters\(el, st\); \};/);
  assert.match(client, /btn\.setAttribute\("aria-label", n \? `Filters, \$\{n\} active` : "Filters"\);/, "active filter count on the button");
});

test("P8: at phone width the board or list comes before the filter chrome; desktop shows the chrome as before", () => {
  // Desktop: the Filters bar is hidden; nothing else about the chrome changes outside the phone block.
  assert.match(css, /^\.pipe-filterbar \{ display: none; \}$/m);
  assert.ok(!/^\.pipe-chrome|^\.pipe-layout/m.test(css), "no desktop rules on the wrappers");
  assert.match(phoneBlock, /\.pipe-layout \{ display: flex; flex-direction: column; \}/);
  assert.match(phoneBlock, /\.pipe-layout > \.pipe-filterbar \{ display: flex;[^}]*order: 0;/);
  const orderOf = (sel: string) => Number(new RegExp(`${sel.replace(/[.#>]/g, m => `\\${m}`)} \\{[^}]*order: (\\d+);`).exec(phoneBlock)![1]);
  assert.ok(orderOf(".pipe-layout > #pipe-results") < orderOf(".pipe-layout > .pipe-chrome"), "results before the chrome");
  assert.match(phoneBlock, /\.pipe-layout > \.pipe-chrome \{ order: 4; display: none; \}/, "chrome hidden until Filters is pressed");
  assert.match(phoneBlock, /\.pipe-layout\.filters-open > \.pipe-chrome \{ order: 1; display: block;[^}]*border: 1px solid var\(--line\);[^}]*background: var\(--surface\); \}/, "opened, it sits right under the button");
  assert.ok(!/\.pipe-results|table-wrap[^}]*overflow/.test(phoneBlock), "no new scroll container for the list");
});

test("M2: on a phone the pursuit page shows the title, then the match score, before the About card (all kept)", () => {
  const i = css.indexOf("@media screen and (max-width: 900px) {\n  .record-grid[data-kind=\"pursuit\"]");
  assert.ok(i > 0);
  const block = css.slice(i, css.indexOf("\n}\n", i));
  assert.match(block, /\.record-grid\[data-kind="pursuit"\] > \.rec-left \{ display: contents; \}/);
  assert.match(block, /> \.rec-left > \* \{ order: 2; \}/);
  assert.match(block, /> \.rec-left > \.rec-title, \.record-grid\[data-kind="pursuit"\] > \.rec-left > \.rec-note \{ order: 0; \}/);
  assert.match(block, /> \.rec-main \{ order: 1; \}/);
  assert.match(block, /> \.rec-right \{ order: 3; \}/);
  // The score card is still rendered on the pursuit page, and About leads the left column on desktop.
  assert.ok(client.includes('recCard("rec-score", "Match score", whyScore(p))'));
  assert.ok(client.includes("leftHtml: recCard(\"rec-about\", \"About this pursuit\""), "About card leads the left column on desktop");
  assert.ok(!client.includes("rec-ota"), "no OTA card");
});
