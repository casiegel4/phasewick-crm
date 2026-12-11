// A tiny fake DOM for running public/*.js in a node vm (no jsdom in this repo). Same model as the one in
// chat-home-delete.test.ts (copied, not shared, so that file stays untouched): innerHTML parsing, a small selector
// engine (tag, #id, .class, [attr], [attr="v"], :not(), descendant and comma lists), capture/bubble dispatch,
// focus tracking and hidden/disabled/dataset/classList. Fake data only.

type Listener = { fn: (e: FakeEvent) => void; capture: boolean };
const VOID = new Set(["img", "input", "br", "hr", "meta", "link"]);
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export class FakeEvent {
  defaultPrevented = false;
  stopped = false;
  target: any = null;
  key?: string;
  shiftKey = false;
  ctrlKey = false;
  metaKey = false;
  altKey = false;
  detail = 1;
  constructor(public type: string, init: Partial<FakeEvent> = {}) { Object.assign(this, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

export class Target {
  listeners: Record<string, Listener[]> = {};
  addEventListener(type: string, fn: (e: FakeEvent) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === "boolean" ? opts : !!(opts && opts.capture);
    (this.listeners[type] ||= []).push({ fn, capture });
  }
  removeEventListener() { /* unused */ }
}

export class TextNode {
  nodeType = 3;
  parentElement: El | null = null;
  constructor(public data: string) {}
  get textContent() { return this.data; }
  set textContent(v: string) { this.data = v; }
}

export class El extends Target {
  nodeType = 1;
  attrs = new Map<string, string>();
  childNodes: Array<El | TextNode> = [];
  parentElement: El | null = null;
  style: Record<string, string> = {};
  value = "";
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
    const a = Array.from(this.attrs).map(([k, v]) => ` ${k}="${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`).join("");
    const t = this.tagName.toLowerCase();
    const inner = this.childNodes.map(c => c instanceof TextNode ? c.data.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") : c.outerHTML).join("");
    return VOID.has(t) ? `<${t}${a}>` : `<${t}${a}>${inner}</${t}>`;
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
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 }; }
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
  const re = /^([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([~^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]|:not\(([^)]*)\)|(:checked)/y;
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
    // :checked (Batch 3 r2): a `checked` property when a test defines one, else the attribute
    if (m[10] && !((el as unknown as { checked?: boolean }).checked ?? el.hasAttribute("checked"))) return false;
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

export class FakeDocument extends Target {
  documentElement: El;
  body: El;
  activeElement: El;
  defaultView: Target | null = null;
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

/** Capture then bubble through the element's ancestors, the document and its window. */
export function dispatch(target: El, ev: FakeEvent) {
  ev.target = target;
  const path: Array<El | Target> = [];
  for (let n: El | null = target; n; n = n.parentElement) path.push(n);
  path.push(target.doc);
  if (target.doc.defaultView) path.push(target.doc.defaultView);
  for (const node of [...path].reverse()) {
    for (const l of [...(node.listeners[ev.type] || [])]) if (l.capture) l.fn(ev);
    if (ev.stopped) return ev;
  }
  for (const node of path) {
    for (const l of [...(node.listeners[ev.type] || [])]) if (!l.capture) l.fn(ev);
    if (ev.stopped) return ev;
  }
  return ev;
}
export const keydown = (el: El, key: string, init: Partial<FakeEvent> = {}) => dispatch(el, new FakeEvent("keydown", { key, ...init }));
export async function flush() { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); }
