// FOR-27b Run B: Chat Home / Settings proposal UI — progress polling, composer suggestion + hint,
// Sources collapsed pill, company-profile empty prompt. Fake DOM (same pattern as chat-home-delete.test.ts).
// Twin of app/test/for27b-proposal-ui.test.ts.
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

async function pinPursuitAndDraft(r: ReturnType<typeof rig>) {
  r.A.views.home.render(r.view);
  await flush();
  r.$(".ch-attach-btn").click();
  await flush(6);
  const item = r.$$(".ch-attach-picker-item")[0];
  assert.ok(item, "bootstrap pursuits appear in the attach picker");
  item.click();
  await flush();
  r.$(".ch-draft-proposal").click();
  await flush();
  r.$$(".ch-draft-menu-item")[1].click();
  await flush(6);
  // Fake router: navigate + render chat ourselves.
  if (r.location.hash.startsWith("#/chat/")) {
    r.A.views.chat.render(r.view);
    await flush(6);
  }
}

const writingSources = [
  { sid: "S1", type: "pursuit", id: "p1", title: "Sample Cloud Pursuit", url: "#/pursuits/p1" },
  { sid: "S2", type: "proposal", id: "sec1", title: "Full proposal", url: "#/pursuits/p1" }
];

// ---------- Sources pill ----------

test("Sources: collapsed by default, toggle + aria + chevron rotate; no source text while collapsed; cite expands", async () => {
  const hostileTitle = 'Hostile <b>Title</b> & "quotes"';
  const r = await booted({
    api: (m, u) => (m === "GET" && u === "/api/chats/chat_src2")
      ? {
        chat: { id: "chat_src2", title: "Fake" },
        messages: [
          { role: "user", content: "Q", sources: [] },
          { role: "assistant", content: "See [S1] about it.", sources: [{ sid: "S1", type: "pursuit", id: "p1", title: hostileTitle, url: "#/pursuits/p1" }] }
        ]
      }
      : undefined
  });
  (r.win as any).BDMarkdown = {
    plainText: (t: string) => String(t || "").replace(/\[S\d+\]/g, "").trim(),
    render: (text: string, opts: any) => {
      const p = r.doc.createElement("p");
      const re = /\[S(\d+)\]/g;
      let last = 0, m: RegExpExecArray | null;
      const raw = String(text || "");
      while ((m = re.exec(raw))) {
        if (m.index > last) p.appendChild(r.doc.createTextNode(raw.slice(last, m.index)));
        const sid = "S" + m[1];
        if (opts && opts.knownSids && opts.knownSids.has(sid)) {
          const btn = r.doc.createElement("button");
          btn.type = "button";
          btn.className = "ch-cite";
          btn.setAttribute("data-sid", sid);
          btn.textContent = String((opts.sidToNum && opts.sidToNum[sid]) || m[1]);
          p.appendChild(btn);
        } else {
          p.appendChild(r.doc.createTextNode(m[0]));
        }
        last = m.index + m[0].length;
      }
      if (last < raw.length) p.appendChild(r.doc.createTextNode(raw.slice(last)));
      return p;
    }
  };
  r.location.hash = "#/chat/chat_src2";
  r.A.views.chat.render(r.view);
  await flush();

  const actions = r.$(".ch-answer-actions");
  assert.ok(actions);
  const toggle = actions.querySelector(".ch-sources-toggle")!;
  assert.equal(actions.firstChild, toggle, "Sources is first on the actions bar");
  assert.equal(toggle.tagName, "BUTTON");
  assert.equal(toggle.getAttribute("type"), "button");
  assert.equal(toggle.textContent, "Sources");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  const list = r.doc.getElementById(toggle.getAttribute("aria-controls")!)!;
  assert.ok(list);
  assert.equal(list.hidden, true);
  assert.equal(list.className, "ch-sources");
  const chev = toggle.querySelector("svg") as El;
  assert.ok(chev);
  assert.ok(chev.classList.contains("ch-sources-chevron"));
  assert.equal(chev.classList.contains("is-open"), false);

  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(list.hidden, false);
  assert.equal(chev.classList.contains("is-open"), true);
  assert.match(list.textContent || "", /Hostile <b>Title<\/b>/);
  assert.equal(list.querySelector("b"), null, "source title stays textContent");

  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(list.hidden, true);

  const cite = r.$(".ch-cite");
  assert.ok(cite);
  cite.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(list.hidden, false);
  assert.ok(list.querySelector(".ch-source-chip")!.classList.contains("is-hl"));
});

test("Sources: no Sources button when the answer has no sources", async () => {
  const r = await booted({
    api: (m, u) => (m === "GET" && u === "/api/chats/chat_nosrc")
      ? {
        chat: { id: "chat_nosrc", title: "Fake" },
        messages: [
          { role: "user", content: "Q", sources: [] },
          { role: "assistant", content: "No sources here.", sources: [] }
        ]
      }
      : undefined
  });
  r.location.hash = "#/chat/chat_nosrc";
  r.A.views.chat.render(r.view);
  await flush();
  assert.equal(r.$(".ch-sources-toggle"), null);
  assert.equal(r.$(".ch-sources"), null);
  assert.ok(r.$(".ch-answer-copy"));
});

// ---------- Progress polling ----------

test("progress UI: polls job, updates Writing section N of 8, stops on done and refreshes chat", async () => {
  const T = makeTimers();
  let jobStep = 0;
  const r = await booted({
    timers: { setTimeout: T.setTimeout, clearTimeout: T.clearTimeout },
    api: async (m, u, body) => {
      if (m === "POST" && u === "/api/chats/draft-proposal") {
        assert.equal((body as any).async, true);
        return {
          jobId: "pj_1", sectionId: "sec1", pursuitId: "p1", status: "running",
          chat: { id: "c1", title: "Draft", createdAt: "", updatedAt: "" },
          messages: [
            { role: "user", content: "Draft a full proposal for Sample Cloud Pursuit", sources: [], createdAt: "" },
            { role: "assistant", content: "Writing a full proposal for Sample Cloud Pursuit.", sources: writingSources, createdAt: "" }
          ]
        };
      }
      if (m === "GET" && u === "/api/proposal-jobs/pj_1") {
        jobStep++;
        if (jobStep === 1) return { id: "pj_1", status: "running", step: 0, total: 8, message: "…", missing: [], pursuitId: "p1", sectionId: "sec1", chatId: "c1" };
        if (jobStep === 2) return { id: "pj_1", status: "running", step: 3, total: 8, message: "Writing section 3 of 8.", missing: [], pursuitId: "p1", sectionId: "sec1", chatId: "c1" };
        return { id: "pj_1", status: "done", step: 8, total: 8, message: "ready", missing: [], pursuitId: "p1", sectionId: "sec1", chatId: "c1" };
      }
      if (m === "GET" && u === "/api/chats/c1") {
        return {
          chat: { id: "c1", title: "Draft" },
          messages: [
            { role: "user", content: "Draft a full proposal for Sample Cloud Pursuit", sources: [] },
            { role: "assistant", content: "Drafted a full proposal for Sample Cloud Pursuit — open it on the pursuit page.", sources: writingSources }
          ]
        };
      }
      if (m === "GET" && u.startsWith("/api/chats?")) return { chats: [{ id: "c1", title: "Draft", updatedAt: "" }], total: 1 };
      return undefined;
    }
  });
  await pinPursuitAndDraft(r);
  assert.match(r.location.hash, /#\/chat\/c1/);
  // First poll: Starting…; second: Writing section 3 of 8; third: done → refresh.
  await T.drain(1);
  assert.match(r.view.textContent || "", /Starting the proposal|Writing section/);
  await T.drain(1);
  assert.match(r.view.textContent || "", /Writing section 3 of 8/);
  await T.drain(4);
  assert.match(r.view.textContent || "", /Drafted a full proposal for Sample Cloud Pursuit/);
  assert.ok(r.calls.some(c => c.url === "/api/proposal-jobs/pj_1"));
  assert.ok(r.calls.filter(c => c.method === "GET" && c.url === "/api/chats/c1").length >= 1);
  assert.equal(T.timers.length, 0, "polling stopped after done");
});

test("progress UI: partial shows server message; leaving the chat stops polling", async () => {
  const T = makeTimers();
  let polls = 0;
  const r = await booted({
    timers: { setTimeout: T.setTimeout, clearTimeout: T.clearTimeout },
    api: async (m, u, body) => {
      if (m === "POST" && u === "/api/chats/draft-proposal") {
        return {
          jobId: "pj_fail", sectionId: "sec1", pursuitId: "p1", status: "running",
          chat: { id: "c_fail", title: "Draft", createdAt: "", updatedAt: "" },
          messages: [
            { role: "user", content: "Draft a full proposal for Sample Cloud Pursuit", sources: [], createdAt: "" },
            { role: "assistant", content: "Writing a full proposal for Sample Cloud Pursuit.", sources: writingSources, createdAt: "" }
          ]
        };
      }
      if (m === "GET" && u === "/api/proposal-jobs/pj_fail") {
        polls++;
        return {
          id: "pj_fail", status: "partial", step: 2, total: 8,
          message: "Missing Past Performance and Pricing Assumptions.",
          missing: ["Past Performance", "Pricing Assumptions"],
          pursuitId: "p1", sectionId: "sec1", chatId: "c_fail"
        };
      }
      if (m === "GET" && u === "/api/chats/c_fail") {
        return {
          chat: { id: "c_fail", title: "Draft" },
          messages: [
            { role: "user", content: "Draft a full proposal for Sample Cloud Pursuit", sources: [] },
            {
              role: "assistant",
              content: "Partly drafted a full proposal for Sample Cloud Pursuit — missing: Past Performance, Pricing Assumptions. Missing Past Performance and Pricing Assumptions.",
              sources: writingSources
            }
          ]
        };
      }
      if (m === "GET" && u.startsWith("/api/chats?")) return { chats: [], total: 0 };
      return undefined;
    }
  });
  await pinPursuitAndDraft(r);
  await T.drain(4);
  assert.ok(polls >= 1);
  assert.match(r.view.textContent || "", /Partly drafted|Missing Past Performance/);

  // Long-running job, then leave chat.
  const T2 = makeTimers();
  let runningPolls = 0;
  const r2 = await booted({
    timers: { setTimeout: T2.setTimeout, clearTimeout: T2.clearTimeout },
    api: async (m, u) => {
      if (m === "POST" && u === "/api/chats/draft-proposal") {
        return {
          jobId: "pj_run", sectionId: "sec1", pursuitId: "p1", status: "running",
          chat: { id: "c_run", title: "Draft", createdAt: "", updatedAt: "" },
          messages: [
            { role: "user", content: "Draft a full proposal for Sample Cloud Pursuit", sources: [], createdAt: "" },
            { role: "assistant", content: "Writing a full proposal for Sample Cloud Pursuit.", sources: [], createdAt: "" }
          ]
        };
      }
      if (m === "GET" && u === "/api/proposal-jobs/pj_run") {
        runningPolls++;
        return { id: "pj_run", status: "running", step: 1, total: 8, message: "…", missing: [], pursuitId: "p1", sectionId: "sec1", chatId: "c_run" };
      }
      if (m === "GET" && u.startsWith("/api/chats?")) return { chats: [], total: 0 };
      return undefined;
    }
  });
  await pinPursuitAndDraft(r2);
  await T2.drain(1);
  const afterFirst = runningPolls;
  assert.ok(afterFirst >= 1);
  r2.location.hash = "#/";
  r2.A.views.home.render(r2.view);
  await flush();
  const leftover = T2.timers.length;
  await T2.drain(leftover + 2);
  assert.ok(runningPolls <= afterFirst + leftover, "leaving chat stops further polls");
});

// ---------- Composer suggestion + hint ----------

test("draft chip needs a pinned pursuit; hint toggles with typed proposal text", async () => {
  const r = await booted();
  r.A.views.home.render(r.view);
  await flush();
  const chip = r.$(".ch-draft-proposal");
  assert.ok(chip);
  assert.equal(chip.textContent, "Draft a proposal");
  assert.equal(r.$(".ch-suggest-proposal"), null, "separate suggestion button is gone");
  const hint = r.$(".ch-proposal-hint");
  assert.ok(hint);
  assert.equal(hint.getAttribute("role"), "status");
  assert.equal(hint.getAttribute("aria-live"), "polite");
  assert.equal(hint.hidden, true);

  const ta = r.$("textarea")!;
  ta.value = "please write a proposal for our top pursuit";
  fireInput(ta);
  assert.equal(hint.hidden, false);

  ta.value = "what is a proposal?";
  fireInput(ta);
  // "what is a proposal" has no drafting verb → hidden
  assert.equal(hint.hidden, true);

  ta.value = "summarize the proposal";
  fireInput(ta);
  assert.equal(hint.hidden, true);

  const before = r.calls.length;
  chip.click();
  await flush();
  r.$$(".ch-draft-menu-item")[1].click();
  await flush();
  assert.equal(r.calls.length, before, "no API call without a pursuit");
  assert.match(r.$(".ch-error").textContent || "", /Attach a pursuit first/);
});

test("draft chip absent for Viewer / when proposalPro is off", async () => {
  const off = await booted({ db: { proposalPro: false } });
  off.A.views.home.render(off.view);
  await flush();
  assert.equal(off.$(".ch-suggest-proposal"), null);
  assert.equal(off.$(".ch-draft-proposal"), null);

  const viewer = await booted({ role: "Viewer" });
  viewer.A.views.home.render(viewer.view);
  await flush();
  assert.equal(viewer.$(".ch-suggest-proposal"), null);
  assert.equal(viewer.$(".ch-draft-proposal"), null);
});

// ---------- Company profile empty prompt ----------

test("company profile empty prompt shows only when empty and editable", () => {
  const js = read("client.js");
  assert.match(js, /ck-empty-prompt/);
  assert.match(js, /Start with Capabilities and Past performance/);
  assert.match(js, /writes \[TBD\] wherever it is empty/);
  // Prompt is gated on canEdit + every field empty.
  const start = js.indexOf("async companyKnowledge(el)");
  const end = js.indexOf("\n    profile(el)", start);
  assert.ok(start > 0 && end > start);
  const block = js.slice(start, end);
  assert.match(block, /canEdit && COMPANY_KNOWLEDGE_FIELDS\.every/);
  assert.match(block, /emptyPrompt\.hidden/);
});

// ---------- static safety ----------

test("static: new proposal UI uses textContent for progress/hint/sources; no innerHTML with user text", () => {
  const js = read("chat-home.js");
  assert.match(js, /line\.textContent = text/);
  assert.match(js, /hintEl\.textContent = "Looks like a proposal request/);
  assert.match(js, /lbl\.textContent = "Sources"/);
  assert.match(js, /label: "Full proposal"/);
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^;]*(?:job\.message|pursuit\.title|s\.title)/);
  const css = read("chat-home.css");
  assert.match(css, /\.ch-sources-toggle/);
  assert.match(css, /\.ch-sources-chevron\.is-open/);
  assert.match(css, /transform:\s*rotate\(180deg\)/);
  assert.match(css, /\.ch-suggest-proposal/);
  assert.match(css, /\.ch-proposal-hint-slot/);
});
