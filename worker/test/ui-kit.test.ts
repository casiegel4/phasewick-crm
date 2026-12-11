import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const src = read("ui-kit.js");
const index = read("index.html");
const css = read("styles.css");

// ---------- wiring ----------
test("ui-kit.js loads after core.js and before client.js, and client.js extends A.ui instead of replacing it", () => {
  const order = ["core.js", "ui-kit.js", "client.js", "respond.js"].map(f => index.indexOf(`<script src="/${f}"></script>`));
  assert.ok(order.every(i => i > 0), "all four scripts present");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "load order");
  assert.ok(read("client.js").includes("Object.assign(A.ui, {"), "client.js merges into A.ui");
  assert.ok(!/\bA\.ui = \{/.test(read("client.js")), "no replacing assignment");
});

test("ui-kit.js escapes through App.esc, uses textContent for counts and has no eval or document.write", () => {
  assert.match(src, /const esc = s => A\.esc\(s\);/);
  assert.ok(!/document\.write|eval\(|new Function/.test(src));
  assert.ok(src.includes("n.textContent = num(counts[t.dataset.tab])"), "tab counts are set with textContent");
});

test("component CSS exists: view tabs, chips, table card, panel, stepper, timeline", () => {
  for (const sel of [".view-tabs", ".fchip", ".table-card", ".panel", ".panel.open", ".stepper", ".tl-item", ".tag.hollow"]) assert.ok(css.includes(sel), sel);
  assert.match(css, /\.view-tabs \[role="tab"\]\[aria-selected="true"\]/);
});

// ---------- a tiny fake DOM, enough to run ui-kit.js in a node vm (no jsdom) ----------
type L = (e: any) => void;
class El {
  tag: string; attrs: Record<string, string> = {}; listeners: Record<string, L[]> = {}; children: El[] = [];
  dataset: Record<string, string> = {}; classes = new Set<string>(); hidden = false; value = ""; className = ""; textContent = ""; innerHTML = ""; tabIndex = 0;
  parent: El | null = null; checked = false; id = ""; stubs: Record<string, El> = {};
  constructor(tag = "div", public doc?: Doc) { this.tag = tag; }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t: string, f: L) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
  dispatchEvent(e: any) { e.target ||= this; for (const f of this.listeners[e.type] || []) f(e); if (e.bubbles && this.parent) this.parent.dispatchEvent(e); return true; }
  focus() { if (this.doc) this.doc.activeElement = this; }
  closest(sel: string): El | null { let n: El | null = this; while (n) { if (n.matches(sel)) return n; n = n.parent; } return null; }
  matches(sel: string) { return sel === `[role="tab"]` ? this.attrs.role === "tab" : sel === "[data-chip-clear]" ? "data-chip-clear" in this.attrs : sel === "[data-chip]" ? "data-chip" in this.attrs : sel === "[data-panel-close]" ? "data-panel-close" in this.attrs : false; }
  contains(o: El | null) { for (let n = o; n; n = n.parent) if (n === this) return true; return false; }
  appendChild(c: El) { c.parent = this; this.children.push(c); return c; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; this.removed = true; }
  removed = false;
  get classList() { const s = this.classes; return { add: (c: string) => s.add(c), toggle: (c: string, on: boolean) => (on ? s.add(c) : s.delete(c)), contains: (c: string) => s.has(c) }; }
  querySelectorAll(sel: string): El[] { return this.stubs[`*${sel}`] ? [this.stubs[`*${sel}`]] : (this as any)._all?.[sel] || []; }
  querySelector(sel: string): El | null { return this.stubs[sel] || null; }
}
class Doc {
  activeElement: El | null = null; body = new El("body", this); listeners: Record<string, L[]> = {}; byId: Record<string, El> = {}; openDialog = false;
  createElement(tag: string) { const e = new El(tag, this); const orig = e.appendChild.bind(e); void orig; const h2 = new El("h2", this); e.stubs.h2 = h2; h2.parent = e; return e; }
  getElementById(id: string) { return this.byId[id] || null; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t: string, f: L) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
  fire(t: string, e: any) { for (const f of [...(this.listeners[t] || [])]) f(e); }
  querySelector(sel: string) { return sel === "dialog[open]" && this.openDialog ? new El("dialog") : null; }
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const key = (k: string, extra: any = {}) => ({ type: "keydown", key: k, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...extra });

function load(extra: Record<string, any> = {}) {
  const doc = new Doc();
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtDate: (s: string) => `D:${s}`, ...extra };
  const win: any = { App, Event: class { constructor(public type: string, o: any = {}) { Object.assign(this, o); } }, requestAnimationFrame: (f: () => void) => f() };
  const ctx = vm.createContext({ window: win, document: doc, Date, Intl, String, Array, Object, Number, Set });
  win.window = win;
  vm.runInContext(src, ctx, { filename: "ui-kit.js" });
  return { ui: App.ui, doc, App };
}

// ---------- tag / stage tone ----------
test("tag: dot tones, hollow and AI variants, text always escaped", () => {
  const { ui } = load();
  assert.equal(ui.tag("Won", { tone: "ok" }), '<span class="tag ok">Won</span>');
  assert.equal(ui.tag("x", { tone: "nope" }), '<span class="tag neutral">x</span>');
  assert.match(ui.tag("No-bid", { tone: "neutral", hollow: true }), /class="tag neutral hollow"/);
  assert.match(ui.tag("AI suggestion", { ai: true }), /class="tag ai"/);
  const x = ui.tag('<img src=x onerror=alert(1)>', { tone: "bad", title: '"><script>' });
  assert.ok(!x.includes("<img") && !x.includes("<script>"), x);
  assert.equal(ui.stageTag("Lost"), '<span class="tag bad">Lost</span>');
  assert.match(ui.stageTag("Unknown stage"), /class="tag neutral"/);
  for (const s of ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Won", "Lost", "No-bid"]) assert.ok(ui.STAGE_TONE[s], s);
});

// ---------- tabs ----------
function tabsFixture(selected: string | null = "a") {
  const h = load();
  const markup = h.ui.tabs({ id: "t", label: "Views", tabs: [{ key: "a", label: "All", count: 3 }, { key: "b", label: "Mine", count: 1 }, { key: "c", label: "Closed" }], selected, panel: "pnl" });
  const list = new El("div", h.doc);
  const tabs = ["a", "b", "c"].map((k, i) => {
    const t = new El("button", h.doc); t.setAttribute("role", "tab"); t.setAttribute("id", `t-${k}`); t.setAttribute("aria-controls", "pnl"); t.dataset.tab = k;
    t.setAttribute("aria-selected", String(k === selected)); t.tabIndex = k === (selected || "a") ? 0 : -1; t.parent = list; void i; return t;
  });
  (list as any)._all = { '[role="tab"]': tabs };
  const panel = new El("div", h.doc); h.doc.byId.pnl = panel;
  const picked: string[] = [];
  const api = h.ui.bindTabs(list, (k: string) => picked.push(k));
  const press = (from: El, k: string) => { const e = key(k, { target: from }); list.dispatchEvent(e); return e; };
  return { ...h, markup, list, tabs, panel, picked, api, press };
}

test("tabs markup: tablist, tab, aria-selected, roving tabindex, aria-controls, counts, escaped labels", () => {
  const { markup } = tabsFixture("b");
  assert.match(markup, /role="tablist" id="t" aria-label="Views"/);
  assert.equal((markup.match(/role="tab"/g) || []).length, 3);
  assert.match(markup, /id="t-b" data-tab="b" aria-selected="true" tabindex="0" aria-controls="pnl"/);
  assert.match(markup, /id="t-a" data-tab="a" aria-selected="false" tabindex="-1"/);
  assert.match(markup, /Mine <span class="n">1<\/span>/);
  const { ui } = load();
  const evil = ui.tabs({ id: "t", label: "x", tabs: [{ key: "k", label: "<b>x</b>", count: "<i>" }], selected: "k" });
  assert.ok(!evil.includes("<b>") && !evil.includes("<i>"), evil);
  assert.match(ui.tabs({ id: "t", label: "x", tabs: [{ key: "a", label: "A" }, { key: "b", label: "B" }], selected: "zzz" }), /data-tab="a" aria-selected="false" tabindex="0"/, "no selection keeps the first tab as the tab stop");
});

test("tabs keyboard: arrows wrap, Home/End jump, focus and selection move together, tabindex roves", () => {
  const f = tabsFixture("a");
  const [a, b, c] = f.tabs;
  let e = f.press(a, "ArrowRight");
  assert.ok(e.defaultPrevented);
  assert.equal(f.doc.activeElement, b);
  assert.deepEqual(f.tabs.map(t => [t.attrs["aria-selected"], t.tabIndex]), [["false", -1], ["true", 0], ["false", -1]]);
  assert.equal(f.panel.attrs["aria-labelledby"], "t-b", "panel is labelled by the selected tab");
  f.press(b, "ArrowRight"); assert.equal(f.doc.activeElement, c);
  f.press(c, "ArrowRight"); assert.equal(f.doc.activeElement, a, "wraps forward");
  f.press(a, "ArrowLeft"); assert.equal(f.doc.activeElement, c, "wraps back");
  f.press(c, "Home"); assert.equal(f.doc.activeElement, a);
  f.press(a, "End"); assert.equal(f.doc.activeElement, c);
  assert.deepEqual(f.picked, ["b", "c", "a", "c", "a", "c"]);
  e = f.press(c, "Tab"); assert.ok(!e.defaultPrevented, "Tab is left alone");
  e = f.press(c, "ArrowUp"); assert.ok(!e.defaultPrevented, "horizontal tablist ignores Up/Down");
});

test("tabs: click selects, setSelected(null) leaves none selected, setCounts updates with textContent", () => {
  const f = tabsFixture("a");
  f.list.dispatchEvent({ type: "click", target: f.tabs[2], bubbles: false });
  assert.deepEqual(f.picked, ["c"]);
  assert.equal(f.tabs[2].attrs["aria-selected"], "true");
  f.api.setSelected(null);
  assert.deepEqual(f.tabs.map(t => t.attrs["aria-selected"]), ["false", "false", "false"]);
  assert.deepEqual(f.tabs.map(t => t.tabIndex), [0, -1, -1]);
  assert.equal(f.panel.attrs["aria-labelledby"], undefined);
  const n = new El("span", f.doc); f.tabs[0].stubs[".n"] = n;
  f.api.setCounts({ a: 12 });
  assert.equal(n.textContent, "12");
});

// ---------- chips ----------
test("chips: select chip shows its label, is-set styling and an escaped clear button; toggle chip is a labelled checkbox", () => {
  const { ui } = load();
  const html = ui.chips([
    { key: "owner", label: "Owner", value: "", options: [{ value: "JM", label: "Jordan <b>" }], allLabel: "All owners" },
    { key: "role", label: "Prime or sub", value: "Prime", options: ["Prime", "Sub"] },
    { key: "closed", label: "Include closed", type: "toggle", checked: true, hint: "(won, lost and no-bid)" },
  ]);
  assert.match(html, /<span class="fchip" data-chip="owner">/);
  assert.match(html, /<select data-filter="owner" aria-label="Owner"><option value="">All owners<\/option>/);
  assert.match(html, /data-chip-clear="owner" aria-label="Clear Owner filter" hidden/);
  assert.match(html, /<span class="fchip is-set" data-chip="role">/);
  assert.match(html, /<option value="Prime" selected>/);
  assert.match(html, /data-chip-clear="role" aria-label="Clear Prime or sub filter">/);
  assert.match(html, /<input type="checkbox" data-filter="closed" checked>/);
  assert.ok(!html.includes("<b>"), "option label escaped");
});

test("chips: the x clears one filter through a normal input event and returns focus to the select", () => {
  const h = load();
  const root = new El("div", h.doc), chip = new El("span", h.doc), sel = new El("select", h.doc), x = new El("button", h.doc);
  chip.setAttribute("data-chip", "owner"); x.setAttribute("data-chip-clear", "owner");
  sel.parent = chip; x.parent = chip; chip.parent = root; sel.value = "JM";
  chip.stubs.select = sel; chip.stubs["[data-chip-clear]"] = x; (chip as any)._all = { "select, input": [sel] }; (root as any)._all = { "[data-chip]": [chip], ".fchip-toggle": [] };
  h.ui.bindChips(root);
  assert.ok(chip.classes.has("is-set") && x.hidden === false, "set chip is styled and shows its x");
  let inputs = 0; root.addEventListener("input", () => inputs++);
  root.dispatchEvent({ type: "click", target: x, bubbles: false });
  assert.equal(sel.value, "");
  assert.equal(inputs, 1, "bubbling input event reaches bindFilters");
  assert.equal(h.doc.activeElement, sel);
  assert.ok(!chip.classes.has("is-set") && x.hidden === true);
  sel.value = "AP"; root.dispatchEvent({ type: "filters-reset", target: root }); assert.ok(chip.classes.has("is-set"), "filters-reset re-syncs");
});

// ---------- card / timeline / stepper ----------
test("card: heading labels the section; title and sub are escaped; a plain card has no collapse toggle", () => {
  const { ui } = load();
  const html = ui.card({ id: "c1", title: "Notes <x>", sub: "2 items", bodyHtml: "<p>ok</p>", footerHtml: "foot" });
  assert.match(html, /<section class="card ui-card" id="c1" aria-labelledby="c1-t">/);
  assert.match(html, /<h2 class="card-title" id="c1-t">Notes &lt;x&gt;<\/h2>/);
  assert.match(html, /<div class="card-body" id="c1-body"><p>ok<\/p><\/div><footer class="card-foot">foot<\/footer>/);
  assert.ok(!html.includes("<x>"));
  assert.ok(!/card-toggle|data-card-toggle/.test(html));
});

test("collapsible card: the heading holds a chevron button with aria-expanded and aria-controls; closed cards start hidden", () => {
  const { ui } = load();
  const open = ui.card({ id: "c2", title: "About <b>", bodyHtml: "<p>b</p>", collapsible: true });
  assert.match(open, /<section class="card ui-card is-collapsible" id="c2" aria-labelledby="c2-t">/);
  assert.match(open, /<h2 class="card-title" id="c2-t"><button type="button" class="card-toggle" data-card-toggle aria-expanded="true" aria-controls="c2-body"><svg data-i="chevronDown"><\/svg><span>About &lt;b&gt;<\/span><\/button><\/h2>/);
  assert.match(open, /<div class="card-body" id="c2-body"><p>b<\/p><\/div>/);
  const shut = ui.card({ id: "c3", title: "Notes", collapsible: true, open: false });
  assert.match(shut, /aria-expanded="false" aria-controls="c3-body"/);
  assert.match(shut, /<div class="card-body" id="c3-body" hidden><\/div>/);
  assert.ok(!/<b>/.test(open));
});

test("bindCards: click, Enter (keydown) and Space (keyup) toggle aria-expanded and the body; native key clicks are suppressed; other keys ignored", () => {
  const h = load();
  const root = new El("section", h.doc), btn = new El("button", h.doc), body = new El("div", h.doc);
  btn.setAttribute("data-card-toggle", ""); btn.setAttribute("aria-expanded", "true"); btn.setAttribute("aria-controls", "c-body");
  btn.parent = root; h.doc.byId["c-body"] = body;
  (btn as any).matches = (sel: string) => sel === "[data-card-toggle]";
  h.ui.bindCards(root);
  root.dispatchEvent({ type: "click", target: btn });
  assert.equal(btn.attrs["aria-expanded"], "false"); assert.equal(body.hidden, true);
  const enter = key("Enter", { target: btn }); enter.type = "keydown"; root.dispatchEvent(enter);
  assert.ok(enter.defaultPrevented, "Enter's native click is cancelled");
  assert.equal(btn.attrs["aria-expanded"], "true"); assert.equal(body.hidden, false);
  const spaceDown = key(" ", { target: btn }); root.dispatchEvent(spaceDown);
  assert.ok(spaceDown.defaultPrevented); assert.equal(btn.attrs["aria-expanded"], "true", "Space toggles on keyup, not keydown");
  const spaceUp = { ...key(" ", { target: btn }), type: "keyup" }; root.dispatchEvent(spaceUp);
  assert.ok(spaceUp.defaultPrevented); assert.equal(btn.attrs["aria-expanded"], "false"); assert.equal(body.hidden, true);
  const other = key("a", { target: btn }); root.dispatchEvent(other);
  assert.ok(!other.defaultPrevented); assert.equal(btn.attrs["aria-expanded"], "false");
  const outside = new El("button", h.doc); (outside as any).matches = (sel: string) => sel === "[data-card-toggle]";
  root.dispatchEvent({ type: "click", target: outside });
  assert.equal(btn.attrs["aria-expanded"], "false", "toggles outside the root are ignored");
});

test("timeline: newest first, grouped by month, <time datetime>, empty state, escaped text", () => {
  const { ui } = load();
  const html = ui.timeline([
    { date: "2026-08-02", text: "Created", type: "create" },
    { date: "2026-10-05", text: "Stage <b>moved</b>", by: "Avery Patel", type: "stage" },
    { date: "2026-10-20", text: "Note added" },
  ]);
  assert.ok(html.indexOf("October 2026") < html.indexOf("August 2026"), "newest month first");
  assert.ok(html.indexOf("Note added") < html.indexOf("Stage"), "newest day first inside a month");
  assert.match(html, /<time class="tl-time" datetime="2026-10-05">D:2026-10-05<\/time>/);
  assert.equal((html.match(/<ol class="tl">/g) || []).length, 2);
  assert.ok(!html.includes("<b>moved"), "text escaped");
  assert.match(ui.timeline([]), /No activity yet\./);
  assert.match(ui.timeline([{ text: "no date" }]), /Undated/);
});

test("stepper: ordered list, aria-current on the current step, done steps announce completion", () => {
  const { ui } = load();
  const html = ui.stepper(["Identified", "Capture", "Proposal"], 1, { label: "Pursuit stage" });
  assert.match(html, /<ol class="stepper" aria-label="Pursuit stage">/);
  assert.equal((html.match(/aria-current="step"/g) || []).length, 1);
  assert.match(html, /<li class="step current" aria-current="step">/);
  assert.match(html, /Identified<span class="sr-only"> \(completed\)<\/span>/);
  assert.match(html, /<li class="step todo"><span class="step-dot" aria-hidden="true">3<\/span>/);
});

// ---------- panel ----------
test("panel: dialog semantics, focus moves to the title, Esc closes, focus returns to the opener", () => {
  const h = load();
  const opener = new El("button", h.doc); opener.focus();
  const handle = h.ui.panel.open({ title: "Acme <Corp>", tagsHtml: "<span>t</span>", bodyHtml: "<p>b</p>", opener });
  const el = handle.el as El;
  assert.equal(el.tag, "aside");
  assert.equal(el.attrs.role, "dialog"); assert.equal(el.attrs["aria-modal"], "false");
  assert.ok(/aria-labelledby/.test(JSON.stringify(el.attrs)) && el.innerHTML.includes(`id="${el.attrs["aria-labelledby"]}" tabindex="-1">Acme &lt;Corp&gt;</h2>`));
  assert.match(el.innerHTML, /data-panel-close aria-label="Close preview"/);
  assert.match(el.innerHTML, /Press Esc to close/);
  assert.ok(h.doc.body.children.includes(el) && el.classes.has("open"));
  assert.equal(h.doc.activeElement, el.stubs.h2, "focus moved into the panel, onto the title");
  assert.ok(h.ui.panel.isOpen());
  const esc = key("Escape"); el.dispatchEvent(esc);
  assert.ok(!h.ui.panel.isOpen() && el.removed, "Esc closes");
  assert.equal(h.doc.activeElement, opener, "focus returned to the opener");
});

test("panel: Esc outside the panel closes it too, but a modal dialog on top keeps its own Esc; close button works; one panel at a time", () => {
  const h = load();
  const opener = new El("button", h.doc); opener.focus();
  const a = h.ui.panel.open({ title: "A", opener });
  h.doc.openDialog = true; h.doc.fire("keydown", key("Escape")); assert.ok(h.ui.panel.isOpen(), "open dialog takes the Esc");
  h.doc.openDialog = false; h.doc.fire("keydown", key("Escape")); assert.ok(!h.ui.panel.isOpen());
  assert.equal(h.doc.activeElement, opener);
  assert.equal((h.doc.listeners.keydown || []).length, 0, "document listener removed on close");

  const o2 = new El("button", h.doc); o2.focus();
  h.ui.panel.open({ title: "One", opener: o2 });
  const inside = new El("button", h.doc); const two = h.ui.panel.open({ title: "Two", opener: inside });
  void two;
  assert.equal(h.doc.body.children.filter(c => !c.removed).length, 1, "second open replaces the first");
  const closeBtn = new El("button", h.doc); closeBtn.setAttribute("data-panel-close", ""); closeBtn.parent = h.ui.panel.element();
  h.ui.panel.element().dispatchEvent({ type: "click", target: closeBtn });
  assert.ok(!h.ui.panel.isOpen());
  void a;
});

test("panel: restores focus through App.restoreFocus when core.js provides it", () => {
  const seen: any[] = [];
  const h = load({ restoreFocus: (n: any) => seen.push(n) });
  const opener = new El("button", h.doc);
  h.ui.panel.open({ title: "T", opener }); h.ui.panel.close();
  assert.deepEqual(seen, [opener]);
});

test("ui.menu helper exists, escapes labels, and CSS float-menu / styled select tokens are present", () => {
  assert.match(src, /ui\.menu\s*=/);
  assert.match(src, /ui-float-menu/);
  assert.match(src, /role="menu"/);
  assert.match(src, /aria-expanded/);
  assert.match(src, /Object\.hasOwn/);
  assert.match(src, /it\.danger \? "danger"/);
  assert.match(css, /\.ui-float-menu\s*\{/);
  assert.match(css, /\.menu-item\.danger/);
  assert.match(css, /\.ui-select\s*\{/);
  assert.match(css, /\.ui-select\.sm\s*\{/);
  assert.match(css, /data:image\/svg\+xml/);
  const h = load();
  assert.equal(typeof h.ui.menu, "function");
  assert.equal(h.ui.menu(null, []), null);
  assert.equal(h.ui.menu({} as any, []), null);
});
