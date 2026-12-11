// Single "Draft a proposal" chip with a Quick draft / Full proposal popover menu on the Chat Home composer.
// Fake DOM rig copied from for27b-proposal-ui.test.ts.
// Twin: app/test/single-draft-chip.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../../app/src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

type Listener = { fn: (e: FakeEvent) => void; capture: boolean };
const VOID = new Set(["img", "input", "br", "hr", "meta", "link"]);
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

class FakeEvent {
  defaultPrevented = false;
  stopped = false;
  target: any = null;
  key?: string;
  shiftKey = false;
  detail = 1;
  constructor(public type: string, init: Partial<FakeEvent> = {}) { Object.assign(this, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

class Target {
  listeners: Record<string, Listener[]> = {};
  addEventListener(type: string, fn: (e: FakeEvent) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === "boolean" ? opts : !!(opts && opts.capture);
    (this.listeners[type] ||= []).push({ fn, capture });
  }
  removeEventListener() { /* unused */ }
}

class TextNode {
  nodeType = 3;
  parentElement: El | null = null;
  constructor(public data: string) {}
  get textContent() { return this.data; }
  set textContent(v: string) { this.data = v; }
}

class El extends Target {
  nodeType = 1;
  attrs = new Map<string, string>();
  childNodes: Array<El | TextNode> = [];
  parentElement: El | null = null;
  style: Record<string, string> = {};
  value = "";
  rows = 0;
  scrollTop = 0;
  scrollHeight = 0;
  offsetWidth = 160;
  offsetHeight = 40;
  constructor(public tagName: string, public doc: FakeDocument) { super(); this.tagName = tagName.toUpperCase(); }
  get children() { return this.childNodes.filter((n): n is El => n instanceof El); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
  setAttribute(n: string, v: unknown) { this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  hasAttribute(n: string) { return this.attrs.has(n); }
  get id() { return this.getAttribute("id") || ""; }
  set id(v: string) { this.setAttribute("id", v); }
  get className() { return this.getAttribute("class") || ""; }
  set className(v: string) { this.setAttribute("class", v); }
  get type() { return this.getAttribute("type") || ""; }
  set type(v: string) { this.setAttribute("type", v); }
  get title() { return this.getAttribute("title") || ""; }
  set title(v: string) { this.setAttribute("title", v); }
  get hidden() { return this.hasAttribute("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled() { return this.hasAttribute("disabled"); }
  set disabled(v: boolean) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get classList() {
    const get = () => this.className.split(/\s+/).filter(Boolean);
    const set = (l: string[]) => { this.className = Array.from(new Set(l)).join(" "); };
    return {
      add: (...c: string[]) => set([...get(), ...c]),
      remove: (...c: string[]) => set(get().filter(x => !c.includes(x))),
      contains: (c: string) => get().includes(c),
      toggle: (c: string, force?: boolean) => {
        const on = force === undefined ? !get().includes(c) : !!force;
        set(on ? [...get(), c] : get().filter(x => x !== c));
        return on;
      }
    };
  }
  get dataset(): Record<string, string> {
    const key = (p: string) => "data-" + p.replace(/[A-Z]/g, m => "-" + m.toLowerCase());
    return new Proxy({}, {
      get: (_t, p) => (typeof p === "string" ? this.getAttribute(key(p)) ?? undefined : undefined),
      set: (_t, p, v) => { this.setAttribute(key(String(p)), v); return true; },
      has: (_t, p) => typeof p === "string" && this.hasAttribute(key(p)),
      deleteProperty: (_t, p) => { this.removeAttribute(key(String(p))); return true; }
    });
  }
  appendChild<T extends El | TextNode>(n: T): T {
    if (n.parentElement) n.parentElement.removeChild(n);
    n.parentElement = this;
    this.childNodes.push(n);
    return n;
  }
  insertBefore<T extends El | TextNode>(n: T, ref: El | TextNode | null): T {
    if (!ref) return this.appendChild(n);
    if (n.parentElement) n.parentElement.removeChild(n);
    n.parentElement = this;
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, n);
    return n;
  }
  removeChild<T extends El | TextNode>(n: T): T {
    this.childNodes = this.childNodes.filter(c => c !== n);
    n.parentElement = null;
    return n;
  }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  get textContent(): string { return this.childNodes.map(c => c.textContent).join(""); }
  set textContent(v: string) {
    this.childNodes.forEach(c => { c.parentElement = null; });
    this.childNodes = [];
    if (v !== "") this.appendChild(new TextNode(String(v)));
  }
  get innerHTML(): string {
    return this.childNodes.map(c => c instanceof TextNode ? c.data : c.outerHTML).join("");
  }
  set innerHTML(html: string) {
    this.textContent = "";
    parseInto(this, String(html));
  }
  get outerHTML(): string {
    const a = Array.from(this.attrs).map(([k, v]) => ` ${k}="${v}"`).join("");
    const t = this.tagName.toLowerCase();
    return VOID.has(t) ? `<${t}${a}>` : `<${t}${a}>${this.innerHTML}</${t}>`;
  }
  get isConnected(): boolean {
    let n: El | null = this;
    while (n) { if (n === this.doc.documentElement) return true; n = n.parentElement; }
    return false;
  }
  contains(n: any): boolean {
    while (n) { if (n === this) return true; n = n.parentElement; }
    return false;
  }
  matches(sel: string) { return matchesSelector(this, sel); }
  closest(sel: string): El | null {
    let n: El | null = this;
    while (n) { if (matchesSelector(n, sel)) return n; n = n.parentElement; }
    return null;
  }
  querySelectorAll(sel: string): El[] {
    const out: El[] = [];
    const walk = (e: El) => e.children.forEach(c => { if (matchesSelector(c, sel)) out.push(c); walk(c); });
    walk(this);
    return out;
  }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] || null; }
  focus() { this.doc.activeElement = this; }
  click() { if (!this.disabled) dispatch(this, new FakeEvent("click", { detail: 1 })); }
  getBoundingClientRect() { return { left: 200, top: 100, right: 228, bottom: 128, width: 28, height: 28 }; }
  scrollIntoView() { /* noop */ }
}

function parseInto(root: El, html: string) {
  const stack: El[] = [root];
  const re = /<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === m[1].toUpperCase()) { stack.length = i; break; }
    } else if (m[2]) {
      const el = new El(m[2], root.doc);
      const attrRe = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let a: RegExpExecArray | null;
      while ((a = attrRe.exec(m[3] || ""))) el.setAttribute(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ""));
      top.appendChild(el);
      if (!m[4] && !VOID.has(m[2].toLowerCase())) stack.push(el);
    } else if (m[5]) {
      top.appendChild(new TextNode(decode(m[5])));
    }
  }
}

function splitTop(s: string, sep: RegExp): string[] {
  const out: string[] = [];
  let depth = 0, quote = "", cur = "";
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "[" || ch === "(") depth++;
    if (ch === "]" || ch === ")") depth--;
    if (depth === 0 && sep.test(ch)) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function matchCompound(el: El, c: string): boolean {
  const re = /^([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([~^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]|:not\(([^)]*)\)/y;
  let i = 0;
  while (i < c.length) {
    re.lastIndex = i;
    const m = re.exec(c);
    if (!m) throw new Error(`fake DOM: unsupported selector part "${c.slice(i)}"`);
    i = re.lastIndex;
    if (m[1] && m[1] !== "*" && el.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && el.id !== m[2]) return false;
    if (m[3] && !el.classList.contains(m[3])) return false;
    if (m[4]) {
      const v = el.getAttribute(m[4]);
      if (v === null) return false;
      const want = m[6] ?? m[7] ?? m[8];
      if (m[5] === "=" && v !== want) return false;
    }
    if (m[9] !== undefined && matchesSelector(el, m[9])) return false;
  }
  return true;
}
function matchesSelector(el: El, sel: string): boolean {
  return splitTop(sel, /,/).some(group => {
    const parts = splitTop(group, /\s/);
    if (!matchCompound(el, parts[parts.length - 1])) return false;
    let n = el.parentElement;
    for (let k = parts.length - 2; k >= 0; k--) {
      while (n && !matchCompound(n, parts[k])) n = n.parentElement;
      if (!n) return false;
      n = n.parentElement;
    }
    return true;
  });
}

class FakeDocument extends Target {
  documentElement: El;
  body: El;
  activeElement: El;
  constructor() {
    super();
    this.documentElement = new El("html", this);
    this.body = new El("body", this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(t: string) { return new El(t, this); }
  createTextNode(t: string) { return new TextNode(t); }
  querySelector(s: string) { return this.documentElement.querySelector(s); }
  querySelectorAll(s: string) { return this.documentElement.querySelectorAll(s); }
  getElementById(id: string) { return this.documentElement.querySelector(`#${id}`); }
}

let fakeWindow: Target;
function dispatch(target: El, ev: FakeEvent) {
  ev.target = target;
  const path: Array<El | Target> = [];
  for (let n: El | null = target; n; n = n.parentElement) path.push(n);
  path.push(target.doc, fakeWindow);
  for (const node of [...path].reverse()) {
    for (const l of [...(node.listeners[ev.type] || [])]) if (l.capture) l.fn(ev);
    if (ev.stopped) return;
  }
  for (const node of path) {
    for (const l of [...(node.listeners[ev.type] || [])]) if (!l.capture) l.fn(ev);
    if (ev.stopped) return;
  }
}

interface ApiCall { method: string; url: string; body?: unknown }
async function flush(n = 8) { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); }

interface RigOpts {
  role?: string;
  api?: (method: string, url: string, body?: unknown) => unknown;
  db?: Record<string, unknown>;
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
}

function makeTimers() {
  const timers: Array<{ fn: () => void; id: number }> = [];
  let tid = 0;
  const setTimeoutFn = ((fn: () => void) => {
    const id = ++tid;
    timers.push({ fn, id });
    return id as any;
  }) as typeof setTimeout;
  const clearTimeoutFn = ((id: any) => {
    const i = timers.findIndex(t => t.id === id);
    if (i >= 0) timers.splice(i, 1);
  }) as typeof clearTimeout;
  const drain = async (max = 12) => {
    for (let i = 0; i < max && timers.length; i++) {
      const t = timers.shift()!;
      t.fn();
      await flush(4);
    }
  };
  return { timers, setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn, drain };
}

function rig(o: RigOpts = {}) {
  const doc = new FakeDocument();
  doc.body.className = "chat-shell";
  doc.body.innerHTML =
    `<div id="shell"><nav id="rail"><div id="nav"></div><div class="rail-foot"></div></nav>` +
    `<div class="main"><div id="qc-wrap"></div><main id="view"></main></div></div>` +
    `<button id="rail-toggle"></button><div id="scrim" hidden></div>` +
    `<header class="topbar"><form id="top-search"><input id="top-search-q"></form></header>`;
  const calls: ApiCall[] = [];
  const toasts: string[] = [];
  const location = { hash: "#/" };
  const timers = o.timers || { setTimeout, clearTimeout };
  const A: any = {
    user: { id: 1, name: "Jordan Example", role: o.role || "Admin" },
    db: {
      chatHome: true,
      proposalPro: true,
      pursuits: [{ id: "p1", title: "Sample Cloud Pursuit", agency: "Example Agency", stage: "Qualify" }],
      ...(o.db || {})
    },
    views: {},
    icon: (n: string) => `<svg class="i" data-icon="${n}" viewBox="0 0 24 24" aria-hidden="true"></svg>`,
    toast: (m: string) => { toasts.push(m); },
    confirm: () => {},
    route: () => (location.hash.split("/")[1] || "home").split("?")[0] || "home",
    render: () => {},
    api: async (method: string, url: string, body?: unknown) => {
      calls.push({ method, url, body });
      if (o.api) {
        const r = await o.api(method, url, body);
        if (r !== undefined) return r;
      }
      if (method === "GET" && url.startsWith("/api/chats?")) return { chats: [], total: 0 };
      if (method === "GET" && url === "/api/chats/usage") return { used: 0, cap: 150 };
      return {};
    }
  };
  const store: Record<string, string> = {};
  const win: any = new Target();
  fakeWindow = win;
  Object.assign(win, {
    App: A, document: doc, location,
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    matchMedia: (q: string) => ({ matches: /prefers-reduced-motion/.test(q), addEventListener() {}, addListener() {} }),
    requestAnimationFrame: (fn: (t: number) => void) => setImmediate(() => fn(0)),
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setImmediate, performance, innerWidth: 1280, innerHeight: 800,
    CSS: { escape: (s: string) => s.replace(/"/g, '\\"') },
    console
  });
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read("chat-home.js"), win);
  const $ = (s: string) => doc.querySelector(s) as El;
  const $$ = (s: string) => doc.querySelectorAll(s);
  return { doc, A, win, calls, toasts, location, $, $$, view: $("#view") };
}

async function booted(o?: RigOpts) {
  const r = rig(o);
  r.A.afterRefresh({});
  await flush();
  return r;
}

function fireInput(el: El) { dispatch(el, new FakeEvent("input")); }

// ---------- single "Draft a proposal" chip + popover menu ----------

const draftReply = {
  jobId: "pj_1", sectionId: "sec1", pursuitId: "p1", status: "running",
  chat: { id: "c1", title: "Draft", createdAt: "", updatedAt: "" },
  messages: [
    { role: "user", content: "Draft a full proposal for Sample Cloud Pursuit", sources: [], createdAt: "" },
    { role: "assistant", content: "Writing a full proposal for Sample Cloud Pursuit.", sources: [], createdAt: "" }
  ]
};

function key(el: El, k: string) {
  const ev = new FakeEvent("keydown", { key: k });
  dispatch(el, ev);
  return ev;
}

async function homeRig(o?: RigOpts) {
  const r = await booted(o);
  r.A.views.home.render(r.view);
  await flush();
  return r;
}

async function pin(r: ReturnType<typeof rig>) {
  r.$(".ch-attach-btn").click();
  await flush(6);
  const item = r.$$(".ch-attach-picker-item")[0];
  assert.ok(item);
  item.click();
  await flush();
}

test("exactly one draft chip on the home composer, no separate suggestion button", async () => {
  const r = await homeRig();
  assert.equal(r.$$(".ch-draft-proposal").length, 1);
  assert.equal(r.$$(".ch-suggest-proposal").length, 0);
  const chip = r.$(".ch-draft-proposal");
  assert.equal(chip.textContent, "Draft a proposal");
  assert.equal(chip.getAttribute("aria-haspopup"), "menu");
  assert.equal(chip.getAttribute("aria-expanded"), "false");
  assert.equal(r.$(".ch-draft-menu"), null);
  assert.ok(r.$(".ch-proposal-hint"), "live hint is kept");
});

test("click opens menu with Quick draft + Full proposal; aria-expanded toggles", async () => {
  const r = await homeRig();
  const chip = r.$(".ch-draft-proposal");
  chip.click();
  const menu = r.$(".ch-draft-menu");
  assert.ok(menu);
  assert.equal(menu.getAttribute("role"), "menu");
  assert.ok(menu.getAttribute("aria-label"));
  const items = r.$$(".ch-draft-menu-item");
  assert.deepEqual(items.map(i => i.textContent), ["Quick draft", "Full proposal"]);
  items.forEach(i => {
    assert.equal(i.getAttribute("role"), "menuitem");
    assert.equal(i.getAttribute("tabindex"), "-1");
  });
  assert.equal(chip.getAttribute("aria-expanded"), "true");
  chip.click();
  assert.equal(r.$(".ch-draft-menu"), null);
  assert.equal(chip.getAttribute("aria-expanded"), "false");
});

for (const [idx, name] of [[0, "Quick draft"], [1, "Full proposal"]] as const) {
  test(`${name}: with a pinned pursuit posts to the draft-proposal endpoint and closes the menu`, async () => {
    const r = await homeRig({
      api: async (m, u) => (m === "POST" && u === "/api/chats/draft-proposal" ? draftReply : undefined)
    });
    await pin(r);
    const before = r.calls.length;
    r.$(".ch-draft-proposal").click();
    r.$$(".ch-draft-menu-item")[idx].click();
    await flush(6);
    assert.equal(r.$(".ch-draft-menu"), null);
    assert.equal(r.$(".ch-draft-proposal") ? r.$(".ch-draft-proposal").getAttribute("aria-expanded") : "false", "false");
    const posts = r.calls.slice(before).filter(c => c.method === "POST" && c.url === "/api/chats/draft-proposal");
    assert.equal(posts.length, 1);
    assert.equal((posts[0].body as any).pursuitId, "p1");
  });

  test(`${name}: without a pursuit shows "Attach a pursuit first" and makes no API call`, async () => {
    const r = await homeRig();
    const before = r.calls.length;
    r.$(".ch-draft-proposal").click();
    r.$$(".ch-draft-menu-item")[idx].click();
    await flush();
    assert.equal(r.calls.length, before);
    assert.match(r.$(".ch-error").textContent || "", /Attach a pursuit first/);
    assert.equal(r.$(".ch-draft-menu"), null);
  });
}

test("keyboard: open focuses first option; arrows move; Escape closes and refocuses chip", async () => {
  const r = await homeRig();
  const chip = r.$(".ch-draft-proposal");
  chip.click();
  const items = r.$$(".ch-draft-menu-item");
  assert.equal(r.doc.activeElement, items[0]);
  key(items[0], "ArrowDown");
  assert.equal(r.doc.activeElement, items[1]);
  key(items[1], "ArrowDown");
  assert.equal(r.doc.activeElement, items[0], "wraps");
  key(items[0], "ArrowUp");
  assert.equal(r.doc.activeElement, items[1]);
  key(items[1], "Escape");
  assert.equal(r.$(".ch-draft-menu"), null);
  assert.equal(r.doc.activeElement, chip);
  assert.equal(chip.getAttribute("aria-expanded"), "false");
});

test("keyboard: ArrowDown / ArrowUp on the closed chip open the menu on first / last option", async () => {
  const r = await homeRig();
  const chip = r.$(".ch-draft-proposal");
  key(chip, "ArrowDown");
  assert.equal(r.doc.activeElement, r.$$(".ch-draft-menu-item")[0]);
  key(r.$$(".ch-draft-menu-item")[0], "Escape");
  key(chip, "ArrowUp");
  assert.equal(r.doc.activeElement, r.$$(".ch-draft-menu-item")[1]);
});

test("Tab closes the menu; outside click closes it; opening the attach picker closes it", async () => {
  const r = await homeRig();
  const chip = r.$(".ch-draft-proposal");
  chip.click();
  key(r.$$(".ch-draft-menu-item")[0], "Tab");
  assert.equal(r.$(".ch-draft-menu"), null);

  chip.click();
  assert.ok(r.$(".ch-draft-menu"));
  r.$(".ch-composer-input").click();
  assert.equal(r.$(".ch-draft-menu"), null);
  assert.equal(chip.getAttribute("aria-expanded"), "false");

  chip.click();
  assert.ok(r.$(".ch-draft-menu"));
  r.$(".ch-attach-btn").click();
  await flush(4);
  assert.equal(r.$(".ch-draft-menu"), null);
  assert.ok(r.$(".ch-attach-picker"));
});

test("clicking inside the menu does not count as an outside click", async () => {
  const r = await homeRig();
  r.$(".ch-draft-proposal").click();
  r.$(".ch-draft-menu").click();
  assert.ok(r.$(".ch-draft-menu"));
});

test("neither chip nor menu exists when proposalPro is off or for Viewer", async () => {
  const off = await homeRig({ db: { proposalPro: false } });
  assert.equal(off.$(".ch-draft-proposal"), null);
  assert.equal(off.$(".ch-suggest-proposal"), null);
  assert.equal(off.$(".ch-draft-menu"), null);
  const viewer = await homeRig({ role: "Viewer" });
  assert.equal(viewer.$(".ch-draft-proposal"), null);
  assert.equal(viewer.$(".ch-suggest-proposal"), null);
  assert.equal(viewer.$(".ch-draft-menu"), null);
});

test("static: menu styles use theme variables and respect reduced motion", () => {
  const css = read("chat-home.css");
  const block = css.slice(css.indexOf(".ch-draft-menu {"), css.indexOf(".ch-suggest-proposal {"));
  assert.match(block, /var\(--ch-surface\)/);
  assert.match(block, /var\(--ch-border\)/);
  assert.match(block, /var\(--ch-accent-soft\)/);
  assert.match(block, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,6}\b/);
});

test("keyboard: Enter on the closed chip opens the menu on the first option (like Space)", async () => {
  const r = await homeRig();
  const chip = r.$(".ch-draft-proposal");
  const ev = key(chip, "Enter");
  const menu = r.$(".ch-draft-menu");
  assert.ok(menu, "Enter opens the menu");
  assert.equal(ev.defaultPrevented, true, "Enter is handled explicitly (no second native activation)");
  assert.equal(chip.getAttribute("aria-expanded"), "true");
  assert.equal(r.doc.activeElement, r.$$(".ch-draft-menu-item")[0]);
  // Enter again on the chip while its menu is open closes it, like a click.
  key(chip, "Enter");
  assert.equal(r.$(".ch-draft-menu"), null);
  assert.equal(chip.getAttribute("aria-expanded"), "false");
});

for (const [idx, name] of [[0, "Quick draft"], [1, "Full proposal"]] as const) {
  test(`keyboard: Enter on "${name}" runs it like Space / click`, async () => {
    const r = await homeRig({
      api: async (m, u) => (m === "POST" && u === "/api/chats/draft-proposal" ? draftReply : undefined)
    });
    await pin(r);
    const before = r.calls.length;
    key(r.$(".ch-draft-proposal"), "Enter");
    const items = r.$$(".ch-draft-menu-item");
    if (idx === 1) key(items[0], "ArrowDown");
    assert.equal(r.doc.activeElement, items[idx]);
    const ev = key(items[idx], "Enter");
    await flush(6);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(r.$(".ch-draft-menu"), null);
    const posts = r.calls.slice(before).filter(c => c.method === "POST" && c.url === "/api/chats/draft-proposal");
    assert.equal(posts.length, 1);
    assert.equal((posts[0].body as any).pursuitId, "p1");
  });
}

test("keyboard: Enter on a menu item without a pursuit shows \"Attach a pursuit first\" and makes no API call", async () => {
  const r = await homeRig();
  const before = r.calls.length;
  key(r.$(".ch-draft-proposal"), "Enter");
  key(r.$$(".ch-draft-menu-item")[0], "Enter");
  await flush();
  assert.equal(r.calls.length, before);
  assert.match(r.$(".ch-error").textContent || "", /Attach a pursuit first/);
  assert.equal(r.$(".ch-draft-menu"), null);
});

test("static: draft menu item focus ring keeps its inward offset against the later global focus rule", () => {
  const css = read("chat-home.css");
  const ui = read("chat-home-ui.css");
  assert.match(css, /body\.chat-shell \.ch-composer \.ch-draft-menu-item:focus-visible \{[^}]*outline-offset: -2px !important;/);
  // The global rule is unchanged for every other control.
  assert.match(ui, /outline-offset: 2px;/);
});
