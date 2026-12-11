import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const indexHtml = read("index.html");
const clientJs = read("client.js");
const dndJs = read("layout-dnd.js");
const clientsJs = read("clients.js");
const kitJs = read("ui-kit.js");
const css = read("styles.css");

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Minimal fake DOM node for VM tests (no jsdom)
type Listener = (e: any) => void;
class FakeEl {
  tag: string;
  id = "";
  _className = "";
  classes = new Set<string>();
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeEl[] = [];
  parentNode: FakeEl | null = null;
  listeners: Record<string, Listener[]> = {};
  hidden = false;
  checked = false;
  value = "";
  textContent = "";
  innerHTML = "";
  isConnected = true;
  constructor(tag = "div") { this.tag = tag.toLowerCase(); }
  get className() { return this._className; }
  set className(v: string) { this._className = String(v || ""); this.classes = new Set(this._className.split(/\s+/).filter(Boolean)); }
  setAttribute(k: string, v: string) {
    this.attrs[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k === "class") { this.className = String(v); this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  get classList() {
    const self = this;
    return {
      add(...cs: string[]) { cs.forEach(c => self.classes.add(c)); self.className = [...self.classes].join(" "); },
      remove(...cs: string[]) { cs.forEach(c => self.classes.delete(c)); self.className = [...self.classes].join(" "); },
      toggle(c: string, force?: boolean) {
        const on = force === undefined ? !self.classes.has(c) : !!force;
        if (on) self.classes.add(c); else self.classes.delete(c);
        self.className = [...self.classes].join(" ");
        return on;
      },
      contains(c: string) { return self.classes.has(c); }
    };
  }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return i >= 0 && i < this.parentNode.children.length - 1 ? this.parentNode.children[i + 1] : null;
  }
  appendChild(c: FakeEl) {
    if (c.parentNode) c.parentNode.children = c.parentNode.children.filter(x => x !== c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c: FakeEl, ref: FakeEl | null) {
    if (c.parentNode) c.parentNode.children = c.parentNode.children.filter(x => x !== c);
    c.parentNode = this;
    if (!ref) { this.children.push(c); return c; }
    const i = this.children.indexOf(ref);
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  contains(o: FakeEl | null) { for (let n = o; n; n = n.parentNode) if (n === this) return true; return false; }
  matches(sel: string) {
    if (sel.startsWith(".")) return this.classes.has(sel.slice(1));
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith("[")) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
      if (!m) return false;
      return m[2] === undefined ? m[1] in this.attrs : this.attrs[m[1]] === m[2];
    }
    if (sel.includes(".")) {
      const [t, ...cs] = sel.split(".");
      return (!t || this.tag === t) && cs.every(c => this.classes.has(c));
    }
    return this.tag === sel.toLowerCase();
  }
  closest(sel: string): FakeEl | null {
    for (let n: FakeEl | null = this; n; n = n.parentNode) if (n.matches(sel)) return n;
    return null;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const parts = sel.trim().split(/\s+/);
    const last = parts[parts.length - 1];
    const walk = (node: FakeEl) => {
      for (const ch of node.children) {
        if (ch.matches(last)) {
          if (parts.length === 1) out.push(ch);
          else {
            // verify ancestor matches parts[0]
            let p = ch.parentNode, ok = false;
            while (p) { if (p.matches(parts[0])) { ok = true; break; } p = p.parentNode; }
            if (ok) out.push(ch);
          }
        }
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeEl | null {
    if (sel.includes(",")) {
      for (const s of sel.split(",")) { const hit = this.querySelector(s.trim()); if (hit) return hit; }
      return null;
    }
    return this.querySelectorAll(sel)[0] || null;
  }
  addEventListener(t: string, f: Listener) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t: string, f: Listener) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
  dispatchEvent(e: any) {
    e.target ||= this;
    for (const f of this.listeners[e.type] || []) f(e);
    return true;
  }
  focus() { this.attrs["data-focused"] = "1"; }
}

function loadScripts(opts: { clientsEnabled?: boolean; hash?: string; api?: (m: string, u: string, b?: any) => Promise<any>; perms?: string[] } = {}) {
  const perms = opts.perms ?? ["read", "create", "edit", "delete", "export"];
  const announcements: string[] = [];
  const toasts: string[] = [];
  const apiCalls: Array<{ m: string; u: string; b?: any }> = [];
  const App: any = {
    esc,
    icon: (n: string) => `<svg data-i="${n}"></svg>`,
    fmtNum: (n: unknown) => String(n),
    fmtMoney: (n: unknown) => `$${Number(n || 0).toLocaleString("en-US")}`,
    fmtDate: (s: string) => `D:${s}`,
    fmtLong: (s: string) => `Long ${s}`,
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || ""),
    isOpen: (p: any) => !["Won", "Lost", "No-bid"].includes(p.stage),
    byDate: (k: string) => (a: any, b: any) => String(a[k] || "9999").localeCompare(String(b[k] || "9999")),
    plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`,
    matches: (q: string, ...fs: any[]) => !q || fs.join(" ").toLowerCase().includes(q.toLowerCase()),
    member: (id: string) => ({ id, name: id || "Unassigned" }),
    can: (p: string) => perms.includes(p),
    user: { id: 1, name: "Dana Admin", role: "Admin" },
    STAGES: ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Pending Award", "Won", "Lost", "No-bid"],
    OPEN: ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Pending Award"],
    STAGE_COLOR: { Capture: "var(--c2)", Proposal: "var(--c4)", Won: "var(--c5)" },
    views: {},
    actions: {},
    db: {
      clientsEnabled: !!opts.clientsEnabled,
      clients: [{ id: 1, name: "Alpha Co" }, { id: 2, name: "Beta Co" }],
      pursuits: []
    },
    announce: (m: string) => announcements.push(m),
    toast: (m: string) => toasts.push(m),
    render: () => {},
    refresh: () => Promise.resolve(),
    api: (m: string, u: string, b?: any) => {
      apiCalls.push({ m, u, b });
      return opts.api ? opts.api(m, u, b) : Promise.resolve(null);
    },
    // Per-site instance options (SET_ASIDES_ENABLED, VALUE_LABEL): stubbed to today's default behavior ("TCV"
    // label, set-asides shown) so these clients-ui tests exercise the unchanged default, as before the flags existed.
    valueLabel: () => "TCV",
    setAsidesOn: () => true
  };
  const doc: any = {
    createElement: (t: string) => new FakeEl(t),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  const loc = { hash: opts.hash || "#/clients" };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  const ctx = vm.createContext({
    window: win, document: doc, location: loc,
    Date, Intl, String, Array, Object, Number, Set, Map, Promise,
    setTimeout, clearTimeout, encodeURIComponent
  });
  vm.runInContext(kitJs, ctx, { filename: "ui-kit.js" });
  Object.assign(App.ui, {
    empty: (_ic: string, t: string, p: string, btn = "") => `<div class="empty"><strong>${esc(t)}</strong><p>${esc(p)}</p>${btn}</div>`,
    errorCard: (m: string) => `<div class="err">${esc(m)}</div>`,
    readOnlyNote: () => "",
    countLabel: (n: number, tot: number, w: string) => `${n} of ${tot} ${w}s`
  });
  vm.runInContext(dndJs, ctx, { filename: "layout-dnd.js" });
  vm.runInContext(clientsJs, ctx, { filename: "clients.js" });
  return { App, doc, loc, announcements, toasts, apiCalls };
}

test("assets and CSP: index.html loads layout-dnd.js and clients.js; no inline handlers or eval", () => {
  assert.ok(indexHtml.includes('<script src="/layout-dnd.js"></script>'));
  assert.ok(indexHtml.includes('<script src="/clients.js"></script>'));
  assert.ok(indexHtml.indexOf("/layout-dnd.js") < indexHtml.indexOf("/clients.js"));
  for (const [name, src] of [["layout-dnd.js", dndJs], ["clients.js", clientsJs]] as const) {
    assert.doesNotMatch(src, /\bon(?:click|change|input|submit|keydown|dragstart|drop)\s*=/i, `${name}: no inline event handlers`);
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\s*\(/, `${name}: no eval`);
    assert.doesNotMatch(src, /https?:\/\/cdn|unpkg\.com|jsdelivr/i, `${name}: no CDN`);
  }
});

test("flag off: no Clients nav entry, no dashboard handles/API calls, clients view disabled, pursuit client control empty", () => {
  const { App, apiCalls } = loadScripts({ clientsEnabled: false });
  assert.equal(App.clients.pursuitClientControl({ id: "p1" }, true), "");
  const root = new FakeEl("div");
  App.layoutDnd.attachDashboardLayout(root);
  assert.equal(apiCalls.length, 0, "no layout API calls when flag off");
  assert.equal(root.querySelector(".dnd-handle"), null, "no drag handles when flag off");

  const view = new FakeEl("div");
  App.views.clients.render(view);
  assert.ok(view.innerHTML.includes("Clients view is not enabled"));
  assert.ok(clientJs.includes('if (group === "Work" && A.db && A.db.clientsEnabled)'), "Clients nav gated behind clientsEnabled");
});

test("layout-dnd applyOrder: ignores unknown/missing ids and keeps unlisted/new items at default indices", () => {
  const { App } = loadScripts({ clientsEnabled: true });
  const items = [{ id: "new1" }, { id: "a" }, { id: "b" }, { id: "c" }, { id: "new2" }];
  const out = App.layoutDnd.applyOrder(items, ["c", "unknown-id", "a", "b"], (x: any) => x.id);
  assert.deepEqual(out.map((x: any) => x.id), ["new1", "c", "a", "b", "new2"]);

  // Partial saved order preserves default position of unlisted item 'b'
  const out2 = App.layoutDnd.applyOrder(
    [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
    ["c", "a"],
    (x: any) => x.id
  );
  assert.deepEqual(out2.map((x: any) => x.id), ["c", "b", "a", "d"]);
});

test("layout-dnd flag on: attaches Customize layout toggle, keyboard handles with aria-label, and announces keyboard moves", async () => {
  const { App, announcements, apiCalls } = loadScripts({
    clientsEnabled: true,
    api: async (_m, u) => {
      if (u === "/api/layouts/dashboard") return { layout: { order: [] }, shared: false, name: "" };
      if (u === "/api/layouts/respond") return { layout: { order: [] }, shared: false, name: "" };
      return [];
    }
  });

  // Build minimal dashboard DOM structure
  const root = new FakeEl("div");
  const head = new FakeEl("div"); head.classList.add("page-head");
  const acts = new FakeEl("div"); acts.classList.add("actions");
  head.appendChild(acts);
  root.appendChild(head);

  const strip = new FakeEl("div"); strip.classList.add("tiles", "kpi-strip");
  for (const lbl of ["Open pursuits", "Responses due", "Respond-by"]) {
    const t = new FakeEl("div"); t.classList.add("tile");
    const l = new FakeEl("div"); l.classList.add("label"); l.textContent = lbl;
    t.appendChild(l);
    strip.appendChild(t);
  }
  root.appendChild(strip);

  const grid = new FakeEl("div"); grid.classList.add("dash-grid");
  for (const [cid, title] of [["d-rb", "Respond next"], ["d-fu", "Follow-ups due"]]) {
    const wrap = new FakeEl("div"); wrap.classList.add("dash-a");
    const sec = new FakeEl("section"); sec.classList.add("card");
    if (cid === "d-rb") sec.setAttribute("aria-labelledby", "d-rb"); else sec.setAttribute("id", cid);
    const ch = new FakeEl("div"); ch.classList.add("card-head");
    const h2 = new FakeEl("h2"); h2.textContent = title;
    ch.appendChild(h2);
    sec.appendChild(ch);
    wrap.appendChild(sec);
    grid.appendChild(wrap);
  }
  root.appendChild(grid);

  App.layoutDnd.attachDashboardLayout(root);

  const moreBtn = root.querySelector("[data-dash-more]");
  assert.ok(moreBtn, "More dashboard actions menu present (FOR-28 D2)");
  const custBtn = root.querySelector("[data-dash-customize]");
  assert.ok(custBtn, "Customize layout control still present (hidden, driven by the menu)");
  assert.equal(custBtn!.getAttribute("aria-pressed"), "false");
  assert.equal((custBtn as any).hidden, true);

  const bar = root.querySelector(".dash-layout-bar");
  assert.ok(bar && bar.hidden === true, "layout bar hidden until Customize layout clicked");
  assert.ok(bar!.innerHTML.includes("Reset to default"));
  assert.ok(bar!.innerHTML.includes("Share my layout"));
  assert.ok(bar!.innerHTML.includes("Use a shared layout"));

  const handles = root.querySelectorAll(".dnd-handle");
  assert.equal(handles.length, 5, "3 KPI handles + 2 card handles");
  assert.ok(handles.every(h => /Reorder .+ \(use arrow keys or drag\)/.test(h.getAttribute("aria-label") || "")));

  // Keyboard ArrowDown on first card handle moves Respond next after Follow-ups due and announces
  const firstCardHandle = grid.children[0].querySelector(".dnd-handle")!;
  grid.dispatchEvent({ type: "keydown", key: "ArrowDown", target: firstCardHandle, preventDefault() {}, stopPropagation() {} });
  assert.equal(grid.children[0].dataset.layoutId, "card:d-fu");
  assert.equal(grid.children[1].dataset.layoutId, "card:d-rb");
  assert.ok(announcements.some(a => a.includes("Moved Respond next to position 2 of 2")));

  assert.ok(apiCalls.some(c => c.m === "GET" && c.u === "/api/layouts/dashboard"));
  assert.ok(apiCalls.some(c => c.m === "GET" && c.u === "/api/layouts/respond"));
});

test("Clients list view (#/clients): renders client cards, rollups, All clients report button, New client gate, and escapes XSS", async () => {
  const { App } = loadScripts({
    clientsEnabled: true,
    hash: "#/clients",
    api: async (_m, u) => {
      if (u === "/api/clients") {
        return [{
          id: 7, name: "Acme <img src=x onerror=alert(1)>", description: "Desc <b>bold</b>", status: "Active",
          rollups: { pursuitCount: 3, openCount: 2, tcvSum: 500000, targetSum: 75000, byStage: { Capture: 2, Won: 1 }, nextDue: "2026-12-15" }
        }];
      }
      return null;
    }
  });
  const el = new FakeEl("div");
  const body = new FakeEl("div"); body.setAttribute("id", "clients-list-body");
  el.appendChild(body);
  // Capture innerHTML writes to #clients-list-body
  const origQuery = el.querySelector.bind(el);
  el.querySelector = (s: string) => (s === "#clients-list-body" ? body : origQuery(s));

  await App.views.clients.render(el);
  assert.ok(el.innerHTML.includes('href="#/clients/report"'), "All clients report button");
  assert.ok(el.innerHTML.includes('data-action="new-client"'), "New client button for Admin");
  assert.ok(body.innerHTML.includes("Acme &lt;img src=x onerror=alert(1)&gt;"), "client name escaped");
  assert.ok(!body.innerHTML.includes("<img src=x"), "no raw XSS tag");
  assert.ok(body.innerHTML.includes("$500,000") && body.innerHTML.includes("$75,000"));
  assert.ok(body.innerHTML.includes("client-stage-bar"));
});

test("All clients report view (#/clients/report): renders stage matrix, group headers, subtotals, grand total, downloads, and escapes XSS", async () => {
  const { App } = loadScripts({
    clientsEnabled: true,
    hash: "#/clients/report",
    api: async (_m, u) => {
      if (u === "/api/clients/report") {
        return {
          columns: [
            { key: "client", label: "Client" },
            { key: "title", label: "Opportunity" },
            { key: "stage", label: "Stage" },
            { key: "tcv", label: "TCV" },
            { key: "targetDollars", label: "Target $" }
          ],
          groups: [{
            clientId: 1, clientName: "Alpha <script>x</script>",
            rows: [{ pursuitId: "p1", client: "Alpha <script>x</script>", title: "Deal <b>1</b>", stage: "Capture", tcv: 200000, targetDollars: 40000 }],
            subtotal: { count: 1, tcv: 200000, targetDollars: 40000 }
          }],
          stageMatrix: { stages: ["Capture", "Won"], rows: [{ clientId: 1, clientName: "Alpha <script>x</script>", counts: { Capture: 1, Won: 0 }, total: 1 }] },
          grandTotal: { count: 1, tcv: 200000, targetDollars: 40000 }
        };
      }
      return null;
    }
  });
  const el = new FakeEl("div");
  const body = new FakeEl("div"); body.setAttribute("id", "cr-body");
  const colPanel = new FakeEl("div"); colPanel.setAttribute("id", "cr-col-panel");
  const colList = new FakeEl("ul"); colList.setAttribute("id", "cr-col-list");
  const colReset = new FakeEl("button"); colReset.setAttribute("data-cr-col-reset", "1");
  colPanel.appendChild(colList);
  colPanel.appendChild(colReset);
  el.appendChild(colPanel);
  el.appendChild(body);
  el.querySelector = (s: string) => (s === "#cr-body" ? body : s === "#cr-col-panel" ? colPanel : null);

  await App.views.clients.render(el);
  assert.ok(el.innerHTML.includes('href="/api/clients/report.csv"'), "Download CSV link");
  assert.ok(el.innerHTML.includes('href="/api/clients/report.xlsx"'), "Download Excel link");
  assert.ok(body.innerHTML.includes("Summary by client and stage"), "stage matrix present");
  assert.ok(body.innerHTML.includes("cr-group-head"), "group header row");
  assert.ok(body.innerHTML.includes("cr-subtotal"), "subtotal row");
  assert.ok(body.innerHTML.includes("cr-grand-total"), "grand total row");
  assert.ok(!body.innerHTML.includes("<script>"), "XSS escaped in report");
  assert.ok(body.innerHTML.includes("Deal &lt;b&gt;1&lt;/b&gt;"));
});

test("Client page (#/clients/:id): People (contacts/follow-ups/partners) and Files tabs render and escape XSS", async () => {
  const detail = {
    id: 42, name: "Acme Defense", status: "Active", description: "",
    rollups: { pursuitCount: 1, openCount: 1, tcvSum: 0, targetSum: 0, byStage: {}, nextDue: null },
    stages: [],
    pursuits: [{ id: "p1", title: "Pursuit <b>One</b>", stage: "Capture", agency: "", owner: "", due: "", valuation: { value: 0 }, targetDollars: 0 }],
    contacts: [{ id: "k1", name: "Alice <img src=x onerror=alert(1)>", role: "PM", org: "AgencyCo", email: "", phone: "", owner: "", client_id: 42, client_name: "Acme Defense", createdBy: 1 }],
    pursuitContacts: [{ id: "k2", name: "Bob <script>x</script>", role: "", org: "", email: "", phone: "", pursuitIds: ["p1"] }],
    partners: [{ id: "pa1", name: "Northwind <script>x</script>", type: "Teaming partner", pursuitIds: ["p1"] }],
    followups: [{ id: "f1", text: "Call <b>Alice</b>", type: "Call", due: "2026-12-01", owner: "", ownerUser: null, ownerName: "", contact: "k1", pursuit: null, done: false, createdBy: 1 }],
    documents: [{ id: "d1", kind: "overview", filename: "overview <b>.docx</b>", size: 10, pursuitId: "p1", pursuitTitle: "Pursuit <b>One</b>" }],
    recentActivity: []
  };
  const { App } = loadScripts({
    clientsEnabled: true,
    hash: "#/clients/42",
    api: async (_m, u) => (u === "/api/clients/42" ? detail : u.startsWith("/api/board") ? { columns: [] } : null)
  });

    App.db.contacts = [
    { id: "k9", name: "Free <b>Agent</b>", org: "Org9", client_id: null },
    { id: "k8", name: "Taken Elsewhere", org: "", client_id: 7 }
  ];

  const el = new FakeEl("div");
  const panel = new FakeEl("div"); panel.setAttribute("id", "client-tab-panel");
  const tabList = new FakeEl("div"); tabList.setAttribute("id", "client-tabs");
  el.querySelector = (s: string) => (s === "#client-tab-panel" ? panel : s === "#client-tabs" ? tabList : null);

  await App.views.clients.render(el);
  assert.ok(panel.innerHTML.length > 0, "pursuits tab rendered by default");
  assert.match(el.innerHTML, /data-tab="pursuits"/);
  assert.doesNotMatch(el.innerHTML, /data-tab="pipeline"|data-tab="documents"|data-tab="contacts"/);
  assert.match(el.innerHTML, /data-tab="files"/);
  assert.match(el.innerHTML, /data-tab="people"/);
  assert.match(el.innerHTML, /client-summary/);
  // The default Pursuits (board) tab kicks off its own un-awaited GET /api/board render; let it settle
  // before moving on, so it cannot reject after this test ends.
  await new Promise(r => setTimeout(r, 0));

  for (const key of ["people", "files", "overview"]) {
    const btn = new FakeEl("button");
    btn.setAttribute("role", "tab");
    btn.setAttribute("data-tab", key);
    tabList.appendChild(btn);
    tabList.dispatchEvent({ type: "click", target: btn });
    assert.doesNotMatch(panel.innerHTML, /<img src=x|<script>x<\/script>/, `${key} tab: no raw XSS tag`);
  }

  // Re-select each tab individually to assert its own escaped content (innerHTML is overwritten on each switch)
  const select = (key: string) => {
    const btn = tabList.children.find(c => c.dataset.tab === key)!;
    tabList.dispatchEvent({ type: "click", target: btn });
  };

  select("people");
  assert.ok(panel.innerHTML.includes("Alice &lt;img src=x onerror=alert(1)&gt;"), "contact name escaped");
  assert.ok(panel.innerHTML.includes("AgencyCo"));
  assert.ok(panel.innerHTML.includes("Bob &lt;script&gt;x&lt;/script&gt;"), "pursuit-only contact escaped");
  assert.ok(panel.innerHTML.includes('href="#/contact/k1"'));
  assert.ok(panel.innerHTML.includes("data-cc-assign-pick"), "assign-existing control shown");
  assert.ok(panel.innerHTML.includes('<option value="k9">Free &lt;b&gt;Agent&lt;/b&gt; (Org9)</option>'), "untied contact offered, escaped");
  assert.ok(!panel.innerHTML.includes("Taken Elsewhere"), "contact tied to another client is not offered");
  assert.ok(panel.innerHTML.includes("Call &lt;b&gt;Alice&lt;/b&gt;"), "follow-up text escaped on People");
  assert.ok(panel.innerHTML.includes("Northwind &lt;script&gt;x&lt;/script&gt;"), "partner name escaped on People");
  assert.ok(panel.innerHTML.includes('href="#/partner/pa1"'));
  assert.ok(panel.innerHTML.includes("Pursuit &lt;b&gt;One&lt;/b&gt;"), "linked pursuit title escaped");
  assert.ok(panel.innerHTML.includes("client-people-contacts") && panel.innerHTML.includes("client-people-followups") && panel.innerHTML.includes("client-people-partners"));

  select("files");
  assert.ok(!panel.innerHTML.includes("GoColosseum") && !panel.innerHTML.includes("gc-doc"), "no challenge documents list in the Files tab");
  assert.ok(panel.innerHTML.includes("No files here yet"), "files tab shows its empty state when uploads are off");

  select("overview");
  assert.ok(panel.innerHTML.includes("Client pipeline stages") || panel.innerHTML.includes("client-settings-card") || panel.innerHTML.includes("cs-stage"), "settings still reachable in Overview");
});

test("Client page (#/clients/:id): empty People and Files tabs show ui.empty states", async () => {
  const detail = {
    id: 9, name: "Empty Client", status: "Active", description: "",
    rollups: { pursuitCount: 0, openCount: 0, tcvSum: 0, targetSum: 0, byStage: {}, nextDue: null },
    stages: [], pursuits: [], contacts: [], pursuitContacts: [], partners: [], followups: [], documents: [], recentActivity: []
  };
  const { App } = loadScripts({
    clientsEnabled: true,
    hash: "#/clients/9",
    api: async (_m, u) => (u === "/api/clients/9" ? detail : u.startsWith("/api/board") ? { columns: [] } : null)
  });
  const el = new FakeEl("div");
  const panel = new FakeEl("div"); panel.setAttribute("id", "client-tab-panel");
  const tabList = new FakeEl("div"); tabList.setAttribute("id", "client-tabs");
  el.querySelector = (s: string) => (s === "#client-tab-panel" ? panel : s === "#client-tabs" ? tabList : null);
  await App.views.clients.render(el);
  // The default Pursuits (board) tab kicks off its own un-awaited GET /api/board render; let it settle
  // before moving on, so it cannot reject after this test ends.
  await new Promise(r => setTimeout(r, 0));

  for (const key of ["people", "files"]) {
    const btn = new FakeEl("button");
    btn.setAttribute("role", "tab");
    btn.setAttribute("data-tab", key);
    tabList.appendChild(btn);
  }
  for (const key of ["people", "files"]) {
    const btn = tabList.children.find(c => c.dataset.tab === key)!;
    tabList.dispatchEvent({ type: "click", target: btn });
    assert.ok(panel.innerHTML.includes("empty") || panel.innerHTML.includes("None yet") || panel.innerHTML.includes("No files here yet") || panel.innerHTML.includes("No partners"), `${key} tab shows an empty state`);
  }
});

test("Main pipeline helpers: swimlanes group by client and pursuitClientControl respects edit permission", () => {
  const { App } = loadScripts({ clientsEnabled: true });
  const pursuits = [
    { id: "p1", title: "Alpha Opp", stage: "Capture", client_id: 1, client_name: "Alpha Co" },
    { id: "p2", title: "Loose Opp", stage: "Capture", client_id: null, client_name: null }
  ];
  const html = App.clients.renderSwimlanes(["Capture"], pursuits, false, (p: any) => `<div>${esc(p.title)}</div>`, () => null);
  assert.ok(html.includes("Alpha Co") && html.includes("Unassigned"));
  assert.ok(html.includes("Alpha Opp") && html.includes("Loose Opp"));

  const editCtrl = App.clients.pursuitClientControl({ id: "p1", client_id: 1, client_name: "Alpha Co" }, true);
  assert.ok(editCtrl.includes('data-pursuit-client="p1"') && editCtrl.includes("<select"));
  const roCtrl = App.clients.pursuitClientControl({ id: "p1", client_id: 1, client_name: "Alpha Co" }, false);
  assert.ok(!roCtrl.includes("<select") && roCtrl.includes('href="#/clients/1"'));
});

test("CSS: clients and DnD styles use tokens only and support forced-colors and print", () => {
  const section = css.slice(css.indexOf("/* ---------- Clients & Draggable Dashboard"));
  assert.ok(section.length > 500, "Clients CSS section found");
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(section), "no hard-coded hex colors in Clients CSS");
  assert.match(section, /@media \(forced-colors: active\)/);
  assert.ok(css.includes(".no-print, .dnd-handle, .dash-layout-bar, .cr-col-panel"), "print hides DnD and report controls");
});
