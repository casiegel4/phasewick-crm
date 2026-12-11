// Chat Home R4 (CHAT_HOME_ENABLED only): delete your own chats, Claude-style. chat-home.js runs in a node vm against a
// tiny fake DOM + fake window.App (no jsdom in this repo): the ⋯ "Chat options" button on every Recents row (top 4 and
// Show more) and in the open chat's header, the popover menu (Delete, Esc, arrows, focus return), the confirm dialog
// copy, the DELETE call, Recents/cache removal, navigation to #/ after deleting the open chat, and failure toasts.
// Plus static checks on the gated CSS/JS. Fake data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

// ---------------- tiny fake DOM ----------------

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
  scrollLeft = 0;
  scrollHeight = 0;
  scrollWidth = 0;
  clientWidth = 0;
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
  get src() { return this.getAttribute("src") || ""; }
  set src(v: string) { this.setAttribute("src", v); }
  get placeholder() { return this.getAttribute("placeholder") || ""; }
  set placeholder(v: string) { this.setAttribute("placeholder", v); }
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
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = this.doc.body; }
  click() { if (!this.disabled) dispatch(this, new FakeEvent("click", { detail: 1 })); }
  getBoundingClientRect() { return { left: 200, top: 100, right: 228, bottom: 128, width: 28, height: 28 }; }
  getClientRects() { return this.isConnected ? [this.getBoundingClientRect()] : []; }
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
const key = (el: El, k: string) => dispatch(el, new FakeEvent("keydown", { key: k }));

// ---------------- rig: page skeleton + fake App + chat-home.js in a vm ----------------

interface ApiCall { method: string; url: string; body?: unknown }
const FAKE_CHATS = Array.from({ length: 6 }, (_, i) => ({ id: `chat_fake_${i + 1}`, title: `Fake chat ${i + 1} <b>not html</b>`, updatedAt: "2026-01-01T00:00:00.000Z" }));

async function flush() { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); }

interface RigOpts {
  deleteError?: { status: number; message: string };
  role?: string;
  // R5: per-test API hook (return undefined to fall through to the defaults), fake BDTheme, narrow viewport.
  api?: (method: string, url: string, body?: unknown) => unknown;
  theme?: { get(): string; set(p: string): string; resolve(p: string): string };
  narrow?: boolean;
  db?: Record<string, unknown>;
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
  const confirms: Array<{ title: string; message: string; confirmLabel?: string; danger?: boolean; onConfirm: () => void }> = [];
  const formDialogs: Array<Record<string, unknown>> = [];
  const location = { hash: "#/" };
  const A: any = {
    user: { id: 1, name: "Pat Example", role: o.role || "Admin" },
    db: { chatHome: true, ...(o.db || {}) },
    views: {},
    icon: (n: string) => `<svg class="i" data-icon="${n}" viewBox="0 0 24 24" aria-hidden="true"></svg>`,
    toast: (m: string) => { toasts.push(m); },
    confirm: (opts: any) => { confirms.push(opts); },
    formDialog: (opts: any) => { formDialogs.push(opts); },
    route: () => (location.hash.split("/")[1] || "home").split("?")[0] || "home",
    render: () => {},
    api: async (method: string, url: string, body?: unknown) => {
      calls.push({ method, url, body });
      if (o.api) { const r = await o.api(method, url, body); if (r !== undefined) return r; }
      if (method === "GET" && url.startsWith("/api/chats?")) return { chats: FAKE_CHATS.map(c => ({ ...c })), total: FAKE_CHATS.length };
      if (method === "GET" && url === "/api/chats/usage") return { used: 0, cap: 150 };
      if (method === "GET" && url.startsWith("/api/chats/")) {
        return { chat: { id: decodeURIComponent(url.split("/")[3]), title: "Fake" }, messages: [{ role: "user", content: "Fake question", sources: [] }] };
      }
      if (method === "DELETE") {
        if (o.deleteError) { const err: any = new Error(o.deleteError.message); err.status = o.deleteError.status; throw err; }
        return { ok: true };
      }
      return {};
    }
  };
  const store: Record<string, string> = {};
  const win: any = new Target();
  fakeWindow = win;
  Object.assign(win, {
    App: A, document: doc, location,
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    matchMedia: () => ({ matches: !!o.narrow, addEventListener() {}, addListener() {} }),
    ...(o.theme ? { BDTheme: o.theme } : {}),
    requestAnimationFrame: (fn: (t: number) => void) => setImmediate(() => fn(0)),
    setTimeout, clearTimeout, setImmediate, performance, innerWidth: 1280, innerHeight: 800,
    CSS: { escape: (s: string) => s },
    confirm: () => { throw new Error("window.confirm must not be used when A.confirm exists"); },
    console
  });
  win.window = win;
  vm.createContext(win);
  vm.runInContext(read("chat-home.js"), win);
  const $ = (s: string) => doc.querySelector(s) as El;
  const $$ = (s: string) => doc.querySelectorAll(s);
  const view = $("#view");
  return { doc, A, win, calls, toasts, confirms, formDialogs, location, $, $$, view };
}

async function booted(o?: Parameters<typeof rig>[0]) {
  const r = rig(o);
  r.A.afterRefresh({});
  await flush();
  return r;
}

const rowIds = (r: ReturnType<typeof rig>) => r.$$(".ch-recent-item").map(b => b.dataset.chatId);
const optsFor = (r: ReturnType<typeof rig>, id: string) => r.$$(".ch-recent-row .ch-chat-opts").find(b => b.dataset.chatId === id)!;
const menu = (r: ReturnType<typeof rig>) => r.$("#ch-chat-menu");

// ---------------- behavior ----------------

test("every Recents row (top 4 and Show more) has a ⋯ Chat options button with menu ARIA; titles stay textContent", async () => {
  const r = await booted();
  assert.deepEqual(rowIds(r), FAKE_CHATS.map(c => c.id));
  const top = r.$$("#ch-recents-list .ch-recent-row");
  const more = r.$$("#ch-recents-more .ch-recent-row");
  assert.equal(top.length, 4);
  assert.equal(more.length, 2);
  for (const li of [...top, ...more]) {
    const item = li.querySelector(".ch-recent-item")!;
    const opts = li.querySelector(".ch-chat-opts")!;
    assert.ok(opts, "row has a ⋯ button");
    assert.equal(opts.tagName, "BUTTON");
    assert.equal(opts.getAttribute("type"), "button");
    assert.equal(opts.getAttribute("aria-label"), "Chat options");
    assert.equal(opts.getAttribute("aria-haspopup"), "menu");
    assert.equal(opts.getAttribute("aria-expanded"), "false");
    assert.equal(opts.dataset.chatId, item.dataset.chatId);
    assert.ok(!item.contains(opts), "⋯ sits beside the row button, not inside it (no nested buttons)");
    assert.equal(li.lastChild, opts, "⋯ is at the right end of the row");
    // Server title is text, never parsed as markup.
    assert.match(item.querySelector(".ch-recent-title")!.textContent, /<b>not html<\/b>/);
    assert.equal(item.querySelector("b"), null);
  }
});

test("⋯ opens Rename + Delete menu (role=menu); Esc closes and returns focus; clicking a row's ⋯ never navigates", async () => {
  const r = await booted();
  const opts = optsFor(r, "chat_fake_2");
  opts.click();
  const m = menu(r);
  assert.ok(m && !m.hidden, "menu open");
  assert.equal(m.getAttribute("role"), "menu");
  assert.equal(opts.getAttribute("aria-expanded"), "true");
  assert.equal(r.location.hash, "#/", "⋯ click does not open the chat");
  const items = m.querySelectorAll('[role="menuitem"]');
  assert.equal(items.length, 2);
  assert.equal(items[0].textContent, "Rename");
  assert.equal(items[0].dataset.chatAction, "rename");
  assert.ok(items[0].querySelector('svg[data-icon="edit"]'));
  assert.equal(items[1].textContent, "Delete");
  assert.ok(items[1].classList.contains("ch-danger"));
  assert.ok(items[1].querySelector('svg[data-icon="trash"]'));
  assert.equal(r.doc.activeElement, items[0], "focus moves into the menu");

  key(items[0], "ArrowDown");
  assert.equal(r.doc.activeElement, items[1], "arrow keys cycle within the menu");
  key(items[1], "ArrowUp");
  assert.equal(r.doc.activeElement, items[0]);

  key(items[0], "Escape");
  assert.ok(m.hidden, "Esc closes");
  assert.equal(opts.getAttribute("aria-expanded"), "false");
  assert.equal(r.doc.activeElement, opts, "focus returns to ⋯");

  // Outside click closes without moving focus.
  opts.click();
  assert.ok(!m.hidden);
  r.$("#view").click();
  assert.ok(m.hidden);
  assert.equal(opts.getAttribute("aria-expanded"), "false");
  // Toggle: second click on the same ⋯ closes.
  opts.click();
  opts.click();
  assert.ok(m.hidden);
  assert.equal(r.confirms.length, 0);
  assert.equal(r.calls.filter(c => c.method === "DELETE").length, 0);
});

test("CH2: Rename opens a form dialog and PATCHes /api/chats/:id", async () => {
  const r = await booted({
    api: (m, u, body) => {
      if (m === "PATCH" && String(u).startsWith("/api/chats/")) return { id: "chat_fake_2", title: (body as any).title, updatedAt: "2026-01-02T00:00:00.000Z" };
      return undefined;
    }
  });
  optsFor(r, "chat_fake_2").click();
  menu(r).querySelector('[data-chat-action="rename"]')!.click();
  assert.equal(r.formDialogs.length, 1);
  assert.equal(r.formDialogs[0].title, "Rename chat");
  await (r.formDialogs[0].onSubmit as (v: any) => Promise<void>)({ title: "Renamed fake chat" });
  await flush();
  const patch = r.calls.find(c => c.method === "PATCH")!;
  assert.equal(patch.method, "PATCH");
  assert.equal(patch.url, "/api/chats/chat_fake_2");
  assert.equal((patch.body as any).title, "Renamed fake chat");
  assert.deepEqual(r.toasts, ["Chat renamed"]);
  const title = r.$$(".ch-recent-item").find(b => b.dataset.chatId === "chat_fake_2")!.querySelector(".ch-recent-title")!;
  assert.equal(title.textContent, "Renamed fake chat");
});

test("Delete → confirm dialog with exact copy; Cancel changes nothing; confirm sends DELETE, removes the row and cache, toasts", async () => {
  const r = await booted();
  const opts = optsFor(r, "chat_fake_3");
  opts.click();
  menu(r).querySelector('[data-chat-action="delete"]')!.click();
  assert.ok(menu(r).hidden, "menu closes when Delete is chosen");
  assert.equal(r.doc.activeElement, opts, "focus is back on ⋯ before the dialog opens (dialog restores it on Cancel)");
  assert.equal(r.confirms.length, 1);
  const c = r.confirms[0];
  assert.equal(c.title, "Delete this chat?");
  assert.equal(c.message, "Delete this chat? This can't be undone.");
  assert.equal(c.confirmLabel, "Delete");
  assert.equal(c.danger, true);

  // Cancel = onConfirm never called: no request, row still there.
  await flush();
  assert.equal(r.calls.filter(x => x.method === "DELETE").length, 0);
  assert.ok(rowIds(r).includes("chat_fake_3"));

  c.onConfirm();
  await flush();
  const dels = r.calls.filter(x => x.method === "DELETE");
  assert.deepEqual(dels.map(d => d.url), ["/api/chats/chat_fake_3"]);
  assert.deepEqual(rowIds(r), ["chat_fake_1", "chat_fake_2", "chat_fake_4", "chat_fake_5", "chat_fake_6"]);
  assert.equal(r.$$("#ch-recents-list .ch-recent-row").length, 4, "the next chat moves up into the top 4");
  assert.deepEqual(r.toasts, ["Chat deleted"]);
  assert.equal(r.location.hash, "#/", "not the open chat: no navigation");
  assert.equal(r.doc.activeElement.dataset.chatId, "chat_fake_4", "focus moves to the row now in its place");
});

test("Delete works from the Show more list too", async () => {
  const r = await booted();
  r.$("#ch-recents-toggle").click();
  const opts = r.$$("#ch-recents-more .ch-chat-opts").find(b => b.dataset.chatId === "chat_fake_6")!;
  opts.click();
  menu(r).querySelector('[data-chat-action="delete"]')!.click();
  r.confirms[0].onConfirm();
  await flush();
  assert.deepEqual(r.calls.filter(x => x.method === "DELETE").map(d => d.url), ["/api/chats/chat_fake_6"]);
  assert.ok(!rowIds(r).includes("chat_fake_6"));
  assert.equal(r.$$("#ch-recents-more .ch-recent-row").length, 1);
});

test("open chat: header ⋯ → Delete → DELETE, navigate to #/, row removed, no stale cached messages", async () => {
  const r = await booted();
  r.location.hash = "#/chat/chat_fake_1";
  r.A.views.chat.render(r.view);
  await flush();
  const headOpts = r.$(".ch-chat-head .ch-chat-opts");
  assert.ok(headOpts, "thread header has ⋯");
  assert.equal(headOpts.getAttribute("aria-label"), "Chat options");
  assert.equal(headOpts.getAttribute("aria-haspopup"), "menu");
  assert.equal(headOpts.dataset.chatId, "chat_fake_1");
  assert.ok(headOpts.classList.contains("ch-chat-head-opts"));
  const gets = () => r.calls.filter(c => c.method === "GET" && c.url === "/api/chats/chat_fake_1").length;
  assert.equal(gets(), 1);

  headOpts.click();
  assert.ok(!menu(r).hidden);
  assert.equal(headOpts.getAttribute("aria-expanded"), "true");
  menu(r).querySelector('[data-chat-action="delete"]')!.click();
  assert.equal(r.confirms[0].message, "Delete this chat? This can't be undone.");
  r.confirms[0].onConfirm();
  await flush();
  assert.deepEqual(r.calls.filter(x => x.method === "DELETE").map(d => d.url), ["/api/chats/chat_fake_1"]);
  assert.equal(r.location.hash, "#/", "deleting the open chat goes to chat home");
  assert.ok(!rowIds(r).includes("chat_fake_1"));
  assert.deepEqual(r.toasts, ["Chat deleted"]);

  // Re-opening the deleted id hits the server again (cache dropped) instead of showing stale messages.
  r.location.hash = "#/chat/chat_fake_1";
  r.A.views.chat.render(r.view);
  assert.equal(r.view.querySelector(".ch-msg-user"), null, "no cached messages rendered synchronously");
  assert.equal(gets(), 2);
});

test("failed delete: 403 toasts the plain owner message and keeps the row; other errors toast a plain message", async () => {
  const r = await booted({ deleteError: { status: 403, message: "You can only delete your own chats." } });
  optsFor(r, "chat_fake_2").click();
  menu(r).querySelector('[data-chat-action="delete"]')!.click();
  r.confirms[0].onConfirm();
  await flush();
  assert.deepEqual(r.toasts, ["You can only delete your own chats."]);
  assert.ok(rowIds(r).includes("chat_fake_2"));
  assert.equal(rowIds(r).length, 6);

  const r2 = await booted({ deleteError: { status: 500, message: "SOME_SECRET_ENV leaked" } });
  r2.location.hash = "#/chat/chat_fake_1";
  r2.A.views.chat.render(r2.view);
  await flush();
  r2.$(".ch-chat-head .ch-chat-opts").click();
  menu(r2).querySelector('[data-chat-action="delete"]')!.click();
  r2.confirms[0].onConfirm();
  await flush();
  assert.deepEqual(r2.toasts, ["Could not delete the chat. Try again."]);
  assert.equal(r2.location.hash, "#/chat/chat_fake_1", "stays on the chat when delete fails");
  assert.ok(rowIds(r2).includes("chat_fake_1"));
});

test("failed delete: 404 (missing or someone else's chat) toasts plainly and refreshes Recents", async () => {
  const r = await booted({ deleteError: { status: 404, message: "Not found." } });
  const listGets = () => r.calls.filter(c => c.method === "GET" && c.url.startsWith("/api/chats?")).length;
  const before = listGets();
  optsFor(r, "chat_fake_2").click();
  menu(r).querySelector('[data-chat-action="delete"]')!.click();
  r.confirms[0].onConfirm();
  await flush();
  assert.deepEqual(r.toasts, ["This chat no longer exists."]);
  assert.equal(listGets(), before + 1, "Recents reloaded from the server after a 404");
});

test("source chips: only #/ routes, absolute http(s) and the same-origin client file download route are linked", async () => {
  const URLS: Array<[string, string]> = [
    ["/api/client-files/abc123/download", "/api/client-files/abc123/download"],
    ["/api/client-files/cfile_ab-12/download?x=1&y=a.b%20", "/api/client-files/cfile_ab-12/download?x=1&y=a.b%20"],
    ["https://example.test/doc", "https://example.test/doc"],
    ["http://example.test/", "http://example.test/"],
    ["#/pursuits/p1", "#/pursuits/p1"],
    ["//evil.example/x", "#"],
    ["javascript:alert(1)", "#"],
    ["data:text/html,x", "#"],
    ["vbscript:x", "#"],
    ["/api/client-files/../../etc/passwd", "#"],
    ["/api/client-files/../download", "#"],
    ["/api/client-files/a/b/download", "#"],
    ["/api/client-files/abc/download/../x", "#"],
    ["/api/client-files/abc/download?x=<b>", "#"],
    ["/api/client-files/abc/download\n", "#"],
    ["/api/client-files/abc\\x/download", "#"],
    ["/other/path", "#"],
    ["\\\\evil", "#"],
    ["/\\evil.example", "#"]
  ];
  const sources = URLS.map(([url], i) => ({ sid: `S${i + 1}`, type: "file", id: `f${i + 1}`, title: `Fake source ${i + 1}`, url }));
  const content = sources.map(s => `[${s.sid}]`).join(" ");
  const r = await booted({
    api: (m, u) => (m === "GET" && u === "/api/chats/chat_src")
      ? { chat: { id: "chat_src", title: "Fake" }, messages: [{ role: "user", content: "Q", sources: [] }, { role: "assistant", content, sources }] }
      : undefined
  });
  r.location.hash = "#/chat/chat_src";
  r.A.views.chat.render(r.view);
  await flush();
  // FOR-27b B4: Sources is a collapsed pill on the actions bar; the chip grid stays hidden until expanded.
  const toggle = r.$(".ch-sources-toggle");
  assert.ok(toggle, "Sources toggle on the actions bar");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.textContent, "Sources");
  const list = r.doc.getElementById(toggle.getAttribute("aria-controls")!);
  assert.ok(list);
  assert.equal(list.hidden, true);
  assert.equal(list.className, "ch-sources");
  assert.equal(r.$(".ch-sources-label"), null, "old Sources heading removed");
  const chips = r.$$(".ch-source-chip");
  assert.equal(chips.length, URLS.length);
  assert.ok(!r.view.textContent!.includes("Fake source 1") || list.hidden, "collapsed: list is hidden");
  // Expand to assert chip hrefs (same permission / URL rules as before).
  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(list.hidden, false);
  const bySid = new Map(chips.map(c => [c.getAttribute("data-sid"), c]));
  URLS.forEach(([url, want], i) => {
    const chip = bySid.get(`S${i + 1}`)!;
    assert.equal(chip.getAttribute("href"), want, JSON.stringify(url));
    if (want === "#" || want.startsWith("#/")) assert.notEqual((chip as any).target, "_blank", JSON.stringify(url));
    else { assert.equal((chip as any).target, "_blank", JSON.stringify(url)); assert.equal((chip as any).rel, "noopener noreferrer"); }
  });
});

test("Viewer/Member: no ⋯ in the thread header (they cannot own chats)", async () => {
  const r = await booted({ role: "Viewer" });
  r.location.hash = "#/chat/chat_fake_1";
  r.A.views.chat.render(r.view);
  assert.equal(r.$(".ch-chat-head .ch-chat-opts"), null);
  assert.equal(r.$$(".ch-recent-row").length, 0, "no Recents for roles that cannot chat");
});

// ---------------- static checks (gated files only) ----------------

test("static: exact copy, DELETE via A.api, A.confirm, no innerHTML with server text in the new code", () => {
  const js = read("chat-home.js");
  assert.match(js, /"Delete this chat\?"/);
  assert.match(js, /"Delete this chat\? This can't be undone\."/);
  assert.match(js, /"Chat deleted"/);
  assert.match(js, /"You can only delete your own chats\."/);
  assert.match(js, /A\.api\("DELETE", `\/api\/chats\/\$\{encodeURIComponent\(id\)\}`\)/);
  assert.match(js, /A\.confirm\(/);
  const start = js.indexOf("// ---------------- chat options");
  const end = js.indexOf("async function loadRecents");
  assert.ok(start > 0 && end > start);
  const block = js.slice(start, end);
  const assigns = Array.from(block.matchAll(/\.innerHTML\s*=\s*([^;]+);/g)).map(m => m[1].trim());
  assert.ok(assigns.length >= 2);
  for (const rhs of assigns) {
    // Either a static constant, or a template whose only interpolations are our own icon() markup.
    if (/^[A-Z_]+$/.test(rhs)) continue;
    const interps = Array.from(rhs.matchAll(/\$\{([^}]*)\}/g)).map(m => m[1].trim());
    for (const x of interps) assert.match(x, /^icon\("[a-zA-Z]+"\)$/, `innerHTML only gets static markup: ${rhs}`);
  }
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^;]*\$\{\s*(?:c\.title|title|id|chatId)\b/);
});

test("static CSS: ⋯ shows on row hover / focus / open / current, always on touch & mobile; danger tint uses --bad; --ch-* colors", () => {
  const css = read("chat-home.css");
  const r4 = css.slice(css.indexOf("R4: chat options"));
  assert.ok(r4.length > 100);
  assert.match(r4, /\.ch-recent-row \.ch-chat-opts \{[^}]*opacity: 0/);
  assert.match(r4, /\.ch-recent-row:hover \.ch-chat-opts/);
  assert.match(r4, /\.ch-recent-row:focus-within \.ch-chat-opts/);
  assert.match(r4, /\.ch-chat-opts:focus-visible/);
  assert.match(r4, /\.ch-chat-opts\[aria-expanded="true"\]/);
  assert.match(r4, /@media \(hover: none\), \(pointer: coarse\), \(max-width: 900px\) \{\s*body\.chat-shell \.ch-recent-row \.ch-chat-opts \{ opacity: 1; \}/);
  assert.match(r4, /\.ch-chat-menu-item\.ch-danger \{ color: var\(--bad\); \}/);
  assert.match(r4, /\.ch-chat-menu \{[^}]*var\(--ch-surface\)[^}]*var\(--ch-border\)/);
  // The title keeps its single-line ellipsis.
  assert.match(css, /\.ch-recent-title \{[^}]*text-overflow: ellipsis/);
  // Scoped: every R4 rule is under body.chat-shell.
  for (const line of r4.split("\n")) {
    if (/^\S[^{]*\{/.test(line) && !line.startsWith("@media") && !line.startsWith("/*")) assert.match(line, /body\.chat-shell/, line);
  }
});

// ---------------- R5 (cursor review fixes) ----------------

const fireWin = (r: ReturnType<typeof rig>, type: string) => { for (const l of [...(r.win.listeners[type] || [])]) l.fn(new FakeEvent(type)); };
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function fakeTheme(initial = "dark") {
  let pref = initial;
  const sets: string[] = [];
  return { sets, get: () => pref, set: (p: string) => { pref = p; sets.push(p); return p; }, resolve: (p: string) => (p === "system" ? "dark" : p) };
}
const prefGets = (r: ReturnType<typeof rig>) => r.calls.filter(c => c.method === "GET" && c.url === "/api/me/prefs").length;
const loadUtil = () => { const ctx: any = { window: {} }; vm.runInNewContext(read("chat-home.js"), ctx); return ctx.window.BDChatHomeUtil; };

test("R5 #1: account popover is fixed-positioned at viewport coords (expanded: above the chip; collapsed: beside the rail), on open and resize", async () => {
  const r = await booted();
  const btn = r.$("#ch-account-btn"), m = r.$("#ch-account-menu");
  btn.click();
  assert.equal(m.hidden, false);
  // fake rects: foot/rail {left 200, top 100, right 228, bottom 128, width 28}; viewport 1280x800
  assert.deepEqual({ l: m.style.left, b: m.style.bottom, w: m.style.width, t: m.style.top, r: m.style.right },
    { l: "194px", b: "672px", w: "160px", t: "auto", r: "auto" });
  btn.click();
  assert.equal(m.hidden, true);
  r.$("#shell").classList.add("ch-collapsed");
  btn.click();
  assert.equal(m.style.left, "236px", "collapsed: rail.right + 8, outside the rail scroller");
  assert.equal(m.style.width, "280px");
  r.win.innerWidth = 400;
  fireWin(r, "resize");
  assert.equal(m.style.left, "112px", "resize re-clamps into the viewport (400 - 280 - 8)");
  // still inside the account foot: focusout / drawer Tab trap / click-inside logic unchanged
  assert.ok(r.$("#ch-account-foot").contains(m));
  const css = read("chat-home.css");
  const r5 = css.slice(css.indexOf("/* ---------- R5 ---------- */"));
  assert.match(r5, /body\.chat-shell \.ch-account-menu,\nbody\.chat-shell #shell\.ch-collapsed \.ch-account-menu \{\n  position: fixed;/);
});

test("R5 #1: mobile drawer (narrow) keeps the expanded geometry even if the desktop rail was collapsed", async () => {
  const r = await booted({ narrow: true });
  r.$("#shell").classList.add("ch-collapsed");
  r.$("#ch-account-btn").click();
  assert.equal(r.$("#ch-account-menu").style.left, "194px");
  assert.equal(r.$("#ch-account-menu").style.width, "160px");
});

test("R5 #1: accountMenuPos pure geometry — expanded, collapsed, narrow, tiny viewports", () => {
  const pos = loadUtil().accountMenuPos;
  const foot = { left: 12, top: 720, right: 248, bottom: 790, width: 236 };
  const rail = { left: 0, top: 0, right: 260, bottom: 800, width: 260 };
  assert.deepEqual({ ...pos({ foot, rail, vw: 1280, vh: 800, collapsed: false, narrow: false }) }, { left: 8, bottom: 88, width: 248, maxHeight: 704 });
  const cFoot = { left: 12, top: 720, right: 56, bottom: 790, width: 44 };
  const cRail = { left: 0, top: 0, right: 68, bottom: 800, width: 68 };
  const c = pos({ foot: cFoot, rail: cRail, vw: 1280, vh: 800, collapsed: true, narrow: false });
  assert.deepEqual({ ...c }, { left: 76, bottom: 18, width: 280, maxHeight: 774 });
  assert.ok(c.left >= cRail.right, "collapsed popover starts outside the rail box, so overflow cannot clip it");
  assert.equal(pos({ foot, rail, vw: 1280, vh: 800, collapsed: true, narrow: true }).left, 8, "narrow ignores collapsed");
  const tiny = pos({ foot: cFoot, rail: cRail, vw: 300, vh: 200, collapsed: true, narrow: false });
  assert.ok(tiny.left >= 8 && tiny.left + tiny.width <= 292, "clamped horizontally");
  assert.ok(tiny.bottom >= 8 && tiny.maxHeight >= 120, "never collapses to zero height");
});

test("R5 #7: account popover is a labelled non-modal dialog; Esc closes and returns focus; arrows move through", async () => {
  const r = await booted();
  const btn = r.$("#ch-account-btn"), m = r.$("#ch-account-menu");
  assert.equal(btn.getAttribute("aria-haspopup"), "dialog");
  assert.equal(m.getAttribute("role"), "dialog");
  assert.equal(m.getAttribute("aria-modal"), "false");
  assert.equal(m.getAttribute("aria-label"), "Account");
  key(btn, "ArrowDown");
  assert.equal(m.hidden, false);
  assert.ok(m.contains(r.doc.activeElement), "keyboard open moves focus inside");
  const first = r.doc.activeElement;
  key(first, "ArrowDown");
  assert.notEqual(r.doc.activeElement, first);
  key(r.doc.activeElement, "Escape");
  assert.equal(m.hidden, true);
  assert.equal(r.doc.activeElement, btn);
  assert.equal(btn.getAttribute("aria-expanded"), "false");
});

test("R5 #4: theme sync race — a pick made while GET /api/me/prefs is in flight is never clobbered by the server value", async () => {
  const theme = fakeTheme("dark");
  const get = deferred<unknown>();
  const r = await booted({ theme, api: (m, u) => (m === "GET" && u === "/api/me/prefs" ? get.promise : undefined) });
  assert.equal(prefGets(r), 1);
  r.$("#ch-account-btn").click();
  r.$('[data-theme-pref="light"]').click();
  assert.equal(theme.get(), "light");
  get.resolve({ theme: "system" });
  await flush();
  assert.equal(theme.get(), "light", "fresh local choice wins");
  assert.deepEqual(theme.sets, ["light"]);
  assert.ok(r.calls.some(c => c.method === "PUT" && c.url === "/api/me/prefs"));
  fireWin(r, "focus");
  await flush();
  assert.equal(prefGets(r), 1, "synced after success: no further GETs");
});

test("R5 #4: re-picking the same value during the GET still counts as a fresh choice", async () => {
  const theme = fakeTheme("dark");
  const get = deferred<unknown>();
  const r = await booted({ theme, api: (m, u) => (m === "GET" && u === "/api/me/prefs" ? get.promise : undefined) });
  r.$("#ch-account-btn").click();
  r.$('[data-theme-pref="dark"]').click();
  get.resolve({ theme: "light" });
  await flush();
  assert.equal(theme.get(), "dark");
});

test("R5 #4: no local change → server pref applies once; same value → no set (no flicker); invalid ignored", async () => {
  const t1 = fakeTheme("dark");
  await booted({ theme: t1, api: (m, u) => (m === "GET" && u === "/api/me/prefs" ? { theme: "light" } : undefined) });
  assert.equal(t1.get(), "light");
  assert.deepEqual(t1.sets, ["light"]);
  const t2 = fakeTheme("dark");
  await booted({ theme: t2, api: (m, u) => (m === "GET" && u === "/api/me/prefs" ? { theme: "dark" } : undefined) });
  assert.deepEqual(t2.sets, []);
  const t3 = fakeTheme("dark");
  await booted({ theme: t3, api: (m, u) => (m === "GET" && u === "/api/me/prefs" ? { theme: "neon" } : undefined) });
  assert.deepEqual(t3.sets, []);
});

test("R5 #4: failed GET leaves the sync open; the next focus / navigation retries without clobbering a fresh pick", async () => {
  const theme = fakeTheme("dark");
  let n = 0;
  const second = deferred<unknown>();
  const r = await booted({ theme, api: (m, u) => {
    if (!(m === "GET" && u === "/api/me/prefs")) return undefined;
    n++;
    if (n === 1) return Promise.reject(Object.assign(new Error("offline"), { status: 0 }));
    return second.promise;
  } });
  assert.equal(n, 1);
  assert.equal(theme.get(), "dark");
  fireWin(r, "focus");
  assert.equal(n, 2, "retry on focus");
  fireWin(r, "hashchange");
  assert.equal(n, 2, "no duplicate GET while one is in flight");
  r.$("#ch-account-btn").click();
  r.$('[data-theme-pref="system"]').click();
  second.resolve({ theme: "light" });
  await flush();
  assert.equal(theme.get(), "system");
  fireWin(r, "hashchange");
  await flush();
  assert.equal(n, 2, "synced after the successful retry");
  const f = loadUtil().serverThemeToApply;
  assert.equal(f("light", "dark", "dark", 0, 0), "light");
  assert.equal(f("light", "dark", "light", 0, 0), null);
  assert.equal(f("light", "dark", "system", 0, 1), null);
  assert.equal(f("light", "dark", "dark", 0, 1), null, "same-value re-pick");
  assert.equal(f("dark", "dark", "dark", 0, 0), null);
  assert.equal(f(undefined, "dark", "dark", 0, 0), null);
});

test("R5 #6: usage 403 shows 'Not available for your role' in the popover; allowed roles keep the bar; Viewers never call it", async () => {
  const ok = await booted();
  ok.$("#ch-account-btn").click();
  await flush();
  assert.equal(ok.$("#ch-usage-text").textContent, "0 of 150 today");
  assert.equal(ok.$("#ch-usage-bar").hidden, false);

  const denied = await booted({ api: (m, u) => {
    if (m === "GET" && u === "/api/chats/usage") return Promise.reject(Object.assign(new Error("Only Admins, Editors and Managers can use Chat Home."), { status: 403 }));
    return undefined;
  } });
  denied.$("#ch-account-btn").click();
  await flush();
  assert.equal(denied.$("#ch-usage-text").textContent, "Not available for your role");
  assert.equal(denied.$("#ch-usage-fill").style.width, "0%");
  assert.equal(denied.$("#ch-usage-note").hidden, true);

  const err = await booted({ api: (m, u) => (m === "GET" && u === "/api/chats/usage" ? Promise.reject(Object.assign(new Error("x"), { status: 500 })) : undefined) });
  err.$("#ch-account-btn").click();
  await flush();
  assert.equal(err.$("#ch-usage-text").textContent, "Usage unavailable");

  const viewer = await booted({ role: "Viewer" });
  viewer.$("#ch-account-btn").click();
  await flush();
  assert.equal(viewer.$("#ch-usage-text").textContent, "Not available for your role");
  assert.ok(!viewer.calls.some(c => c.url === "/api/chats/usage"));
});

test("CH1: Attach opens a searchable picker; pinning sends attachments with the question; no coming-soon toast", async () => {
  const r = await booted({
    db: {
      chatHome: true,
      clientsEnabled: true,
      clients: [{ id: 7, name: "Harborline Client" }],
      pursuits: [{ id: "p_orion", title: "Orion Pursuit", agency: "NASA", stage: "Capture" }],
      ai: { enabled: true }
    },
    api: (m, u, body) => {
      if (m === "GET" && String(u).startsWith("/api/search")) {
        return { q: "or", groups: [{ type: "pursuits", label: "Pursuits", total: 1, items: [{ id: "p_orion", title: "Orion Pursuit", sub: "NASA · Capture", href: "#/pursuit/p_orion" }] }] };
      }
      if (m === "POST" && u === "/api/chats") {
        return { chat: { id: "chat_1", title: body.question, createdAt: "", updatedAt: "" }, messages: [
          { role: "user", content: body.question, sources: [], createdAt: "" },
          { role: "assistant", content: "Answer", sources: [], createdAt: "" }
        ] };
      }
      return undefined;
    }
  });
  r.A.views.home.render(r.view);
  await flush();
  const a = r.$(".ch-attach-btn");
  assert.ok(a, "home composer has Attach");
  assert.equal(a.getAttribute("aria-disabled"), null);
  assert.equal(a.title, "Attach a pursuit or client");
  assert.equal(a.getAttribute("aria-label"), "Attach a pursuit or client");
  a.click();
  await flush();
  assert.ok(r.$(".ch-attach-picker"), "picker opens");
  assert.equal(r.toasts.filter(t => /coming soon/i.test(t)).length, 0);
  // Bootstrap suggestions include the client; click to pin.
  const clientBtn = r.$$(".ch-attach-picker-item").find((b: any) => /Harborline/.test(b.textContent || ""));
  assert.ok(clientBtn, "client suggestion listed");
  clientBtn.click();
  await flush();
  assert.ok(r.$(".ch-attach-chip"), "chip shows pinned name");
  assert.match(r.$(".ch-attach-chip").textContent || "", /Harborline Client/);
  r.$(".ch-composer-input").value = "Summarize the attached client";
  r.$(".ch-send-btn").disabled = false;
  r.$(".ch-send-btn").click();
  await flush();
  const post = r.calls.find((c: any) => c.method === "POST" && c.url === "/api/chats");
  assert.ok(post, "create called");
  const attachments = (post.body as any).attachments;
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].type, "client");
  assert.equal(attachments[0].id, "7");
  const css = read("chat-home.css");
  assert.doesNotMatch(css, /ch-attach-btn\[aria-disabled="true"\]/);
  assert.match(css, /\.ch-attach-picker/);
});

test("CH2: Copy copies plain answer text; Retry posts /retry only for the latest answer", async () => {
  const copied: string[] = [];
  const r = await booted({
    api: (m, u) => {
      if (m === "GET" && u === "/api/chats/chat_ans") {
        return {
          chat: { id: "chat_ans", title: "Fake" },
          messages: [
            { role: "user", content: "First question", sources: [] },
            { role: "assistant", content: "First **answer** [S1].", sources: [{ sid: "S1", type: "pursuit", id: "p1", title: "P1", url: "#/pursuit/p1" }] },
            { role: "user", content: "Second question", sources: [] },
            { role: "assistant", content: "Second answer.", sources: [] }
          ]
        };
      }
      if (m === "POST" && u === "/api/chats/chat_ans/retry") {
        return { message: { role: "assistant", content: "Retried second answer.", sources: [], createdAt: "" } };
      }
      return undefined;
    }
  });
  (r.win as any).navigator = { clipboard: { writeText: async (t: string) => { copied.push(t); } } };
  (r.win as any).isSecureContext = true;
  // Reduced motion: revealAssistantMessage finishes synchronously (no rAF), so assertions see the final text.
  (r.win as any).matchMedia = (q: string) => ({
    matches: /prefers-reduced-motion:\s*reduce/.test(q),
    addEventListener() {}, addListener() {}
  });
  (r.win as any).BDMarkdown = {
    plainText: (text: string) => String(text || "").replace(/\*\*/g, "").replace(/\[S\d+\]/g, "").trim(),
    render: (text: string) => {
      const p = r.doc.createElement("p");
      p.textContent = String(text || "").replace(/\*\*/g, "").replace(/\[S\d+\]/g, "").trim();
      return p;
    }
  };
  r.location.hash = "#/chat/chat_ans";
  r.A.views.chat.render(r.view);
  await flush();
  const copies = r.$$(".ch-answer-copy");
  const retries = r.$$(".ch-answer-retry");
  assert.equal(copies.length, 2, "Copy under every assistant answer");
  assert.equal(retries.length, 1, "Retry only on the latest answer");
  copies[0].click();
  await flush();
  assert.match(copied[0] || "", /First answer/);
  assert.doesNotMatch(copied[0] || "", /\*\*|\[S1\]/);
  assert.deepEqual(r.toasts.slice(-1), ["Copied"]);
  retries[0].click();
  await flush();
  const retryCall = r.calls.find(c => c.method === "POST" && c.url === "/api/chats/chat_ans/retry");
  assert.ok(retryCall);
  assert.match(r.view.textContent || "", /Retried second answer/);
  assert.equal(r.$$(".ch-msg-row-user").length, 2, "retry does not duplicate the user message");
  assert.equal(r.$$(".ch-answer-retry").length, 1, "Retry remains only on the latest answer");
});

test("CH3: composer uses one focus ring; thread New uses btn ghost; account menu items share one alignment rule", () => {
  const css = read("chat-home.css");
  const js = read("chat-home.js");
  assert.match(css, /\.ch-composer:focus-within \{ border-color: var\(--ch-accent\); box-shadow: 0 0 0 3px var\(--ch-accent-soft\); \}/);
  assert.match(css, /\.ch-composer :is\(textarea, button, input\):focus-visible/);
  assert.match(css, /outline: none !important; box-shadow: none !important;/);
  assert.match(js, /newBtn\.className = "btn ghost"/);
  assert.doesNotMatch(js, /btn secondary/);
  assert.match(css, /body\.chat-shell \.ch-menu-item \{[\s\S]*display: flex;[\s\S]*appearance: none/);
});

test("R5 search '/': collapsed desktop rail expands and focuses search; closed mobile drawer opens via the rail toggle", async () => {
  const r = await booted();
  const shell = r.$("#shell"), input = r.$("#top-search-q");
  // collapsed rail hides the search row in CSS; model that as no client rects.
  (input as any).getClientRects = () => (shell.classList.contains("ch-collapsed") ? [] : [{}]);
  r.$("#ch-collapse-btn").click();
  assert.ok(shell.classList.contains("ch-collapsed"));
  const ev = new FakeEvent("keydown", { key: "/" });
  ev.defaultPrevented = true; // search.js handled "/" and focused the (hidden) input
  dispatch(r.doc.body, ev);
  assert.equal(shell.classList.contains("ch-collapsed"), false, "rail expanded");
  assert.equal(r.doc.activeElement, input);
  assert.equal(r.$("#ch-collapse-btn").getAttribute("aria-pressed"), "false");

  const m = await booted({ narrow: true });
  const toggle = m.$("#rail-toggle"), rail = m.$("#rail");
  let opened = 0;
  toggle.addEventListener("click", () => { opened++; rail.classList.add("drawer-open"); });
  const ev2 = new FakeEvent("keydown", { key: "/" });
  ev2.defaultPrevented = true;
  dispatch(m.doc.body, ev2);
  assert.equal(opened, 1, "drawer opened through client.js's own toggle");
  assert.equal(m.doc.activeElement, m.$("#top-search-q"));
  // "/" typed inside a field never hijacks
  rail.classList.remove("drawer-open");
  const ev3 = new FakeEvent("keydown", { key: "/" });
  ev3.defaultPrevented = true;
  dispatch(m.$("#top-search-q"), ev3);
  assert.equal(opened, 1);
});
