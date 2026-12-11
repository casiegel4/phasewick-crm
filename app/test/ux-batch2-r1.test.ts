// UX Batch 2, run 1: G11 (Undo for deletes, confirm stage removal), G4 leftover (a draft per form), G7 (verify).
// core.js runs in a node vm against a tiny fake DOM with fake timers (no jsdom); the stage editor block of clients.js is
// sliced out and run the same way. All data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const flush = () => new Promise(r => setImmediate(r));

// ---------- fake timers ----------
function fakeTimers() {
  let now = 0, nid = 1;
  let q: { at: number; fn: () => void; id: number }[] = [];
  return {
    setTimeout: (fn: () => void, ms = 0) => { const id = nid++; q.push({ at: now + (ms || 0), fn, id }); return id; },
    clearTimeout: (id: number) => { q = q.filter(t => t.id !== id); },
    tick(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = q.filter(t => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        q = q.filter(t => t !== due);
        now = due.at;
        due.fn();
      }
      now = end;
    }
  };
}

// ---------- a tiny fake DOM ----------
type L = (e: any) => void;
class El {
  listeners: Record<string, L[]> = {};
  attrs: Record<string, string> = {};
  classes = new Set<string>();
  children: El[] = [];
  innerHTML = ""; textContent = ""; open = false; isConnected = true; hidden = false;
  name = ""; type = "text"; value = ""; checked = false; focused = false;
  elements: Record<string, El> = {};
  inputs: El[] = [];
  parts: Record<string, El> = {};
  constructor(public tag: string) {}
  set className(v: string) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this.classes].join(" "); }
  get classList() { const s = this.classes; return { add: (c: string) => s.add(c), remove: (c: string) => s.delete(c), contains: (c: string) => s.has(c), toggle: (c: string, f?: boolean) => (f ?? !s.has(c)) ? s.add(c) : s.delete(c) }; }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  dispatch(t: string, e: any = {}) { const ev = { type: t, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, target: this, ...e }; (this.listeners[t] || []).slice().forEach(f => f(ev)); return ev; }
  matches(sel: string) { return this.tag === "input" && sel === "input, select, textarea"; }
  closest(sel: string) { return sel === "[data-close]" && "data-close" in this.attrs ? this : null; }
  querySelectorAll(sel: string): El[] {
    if (sel === "input, select, textarea") return this.inputs;
    const m = /^input\[name="([^"]+)"\]$/.exec(sel);
    if (m) return this.inputs.filter(i => i.name === m[1]);
    return [];
  }
  querySelector(sel: string): El | null { return this.parts[sel] || null; }
  get firstChild() { return this.children[0] || null; }
  insertBefore(c: El) { this.children.unshift(c); return c; }
  appendChild(c: El) { this.children.push(c); return c; }
  showModal() { this.open = true; }
  close() { if (!this.open) return; this.open = false; this.dispatch("close"); }
  remove() { this.isConnected = false; }
  focus() { this.focused = true; }
}

function loadCore(opts: { form?: () => El } = {}) {
  const timers = fakeTimers();
  const dialogs: El[] = [];
  const toasts = new El("div");
  let lastToast: El | null = null;
  const document: any = {
    activeElement: null,
    body: { appendChild() {} },
    createElement: (tag: string) => {
      const el = new El(tag);
      if (tag === "dialog") {
        dialogs.push(el);
        const discard = new El("button"); discard.attrs["data-discard"] = "";
        el.parts["[data-discard]"] = discard;
        el.parts["[data-ok]"] = new El("button");
        if (opts.form && dialogs.length === 1) { const f = opts.form(); el.parts["form"] = f; el.parts[".modal-body"] = f; el.inputs = f.inputs; }
      }
      if (tag === "div") {
        lastToast = el;
        const btn = new El("button"); btn.classes.add("toast-btn");
        el.parts[".toast-btn"] = btn;
      }
      return el;
    },
    getElementById: (id: string) => (id === "toasts" ? toasts : null),
    querySelector: (sel: string) => (sel === "#toasts .toast-btn" && lastToast ? lastToast.parts[".toast-btn"] : null),
    querySelectorAll: () => []
  };
  const store: Record<string, string> = {};
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } };
  const window: any = {};
  const ctx = vm.createContext({ window, document, localStorage, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, requestAnimationFrame: (f: any) => f(), Intl, Date, Promise });
  vm.runInContext(read("core.js"), ctx, { filename: "core.js" });
  const A = window.App;
  const calls: any[] = [];
  let fail: any = null;
  A.api = async (method: string, url: string, body?: unknown, extra?: any) => { calls.push({ method, url, body, extra }); if (fail) throw fail; return {}; };
  A.announce = () => {};
  return { A, timers, dialogs, store, calls, toasts, setFail: (e: any) => { fail = e; }, toast: () => lastToast as unknown as El };
}
const clickUndo = (t: El) => t.dispatch("click", { target: { closest: () => ({ classList: { contains: (c: string) => c === "toast-btn" }, dataset: { i: "0" } }) } });
const clickX = (t: El) => t.dispatch("click", { target: { closest: () => ({ classList: { contains: () => false }, dataset: {} }) } });

function holdFollowup(x: ReturnType<typeof loadCore>, extra: Record<string, unknown> = {}) {
  const log: string[] = [];
  x.A.db = { followups: [{ id: "f0", text: "Fictional first" }, { id: "f1", text: "Call <b>Acme</b> Test" }, { id: "f2", text: "Fictional third" }] };
  const entry = x.A.undoableDelete(Object.assign({
    kind: "followup", id: "f1", url: "/api/followups/f1", coll: "followups",
    message: 'Follow-up "Call <b>Acme</b> Test" deleted', restoredMessage: "Follow-up restored",
    hide: () => log.push("hide"), restore: () => log.push("restore"), after: () => { log.push("after"); }
  }, extra));
  return { entry, log };
}

// ---------- G11: held deletes with Undo ----------
test("G11: after confirm the row disappears at once, nothing is sent; Undo within the window restores it and never calls the API", async () => {
  const x = loadCore();
  const { log } = holdFollowup(x);
  assert.deepEqual(log, ["hide"]);
  assert.deepEqual(x.A.db.followups.map((f: any) => f.id), ["f0", "f2"], "hidden from the cache right away");
  assert.equal(x.A.isPendingDelete("followup", "f1"), true);
  assert.equal(x.calls.length, 0, "the DELETE is held");
  const t = x.toast();
  assert.equal(t.getAttribute("role"), "status");
  assert.ok(t.innerHTML.includes("Follow-up &quot;Call &lt;b&gt;Acme&lt;/b&gt; Test&quot; deleted"), "name escaped in the toast");
  assert.match(t.innerHTML, /<button type="button" class="toast-btn" data-i="0">Undo<\/button>/);
  x.timers.tick(3000);
  clickUndo(t);
  await flush();
  assert.equal(x.calls.length, 0, "Undo cancels the request");
  assert.deepEqual(x.A.db.followups.map((f: any) => f.id), ["f0", "f1", "f2"], "back in its place");
  assert.deepEqual(log, ["hide", "restore"]);
  assert.equal(x.A.isPendingDelete("followup", "f1"), false);
  x.timers.tick(20000);
  await flush();
  assert.equal(x.calls.length, 0, "never sent later either");
});

test("G11: when the toast times out the DELETE is sent exactly once, then the page refreshes", async () => {
  const x = loadCore();
  const { log } = holdFollowup(x);
  x.timers.tick(6900);
  assert.equal(x.calls.length, 0, "still inside the ~7s window");
  x.timers.tick(200);
  await flush();
  assert.deepEqual(x.calls.map(c => [c.method, c.url]), [["DELETE", "/api/followups/f1"]]);
  assert.deepEqual(log, ["hide", "after"]);
  assert.equal(x.A.isPendingDelete("followup", "f1"), false);
  clickUndo(x.toast()); // a late click does nothing
  x.timers.tick(20000);
  await flush();
  assert.equal(x.calls.length, 1, "only once");
  assert.ok(!x.A.db.followups.some((f: any) => f.id === "f1"));
});

test("G11: dismissing the toast (X) or another toast replacing it commits the delete; Undo is the only way to cancel", async () => {
  const x = loadCore();
  holdFollowup(x);
  clickX(x.toast());
  await flush();
  assert.deepEqual(x.calls.map(c => c.url), ["/api/followups/f1"]);

  const y = loadCore();
  holdFollowup(y);
  y.A.toast("Something else happened");
  await flush();
  assert.deepEqual(y.calls.map(c => c.url), ["/api/followups/f1"], "replaced toast commits, never silently dropped");
});

test("G11: a refused delete (e.g. 409 / 404) puts the record back and shows the server's reason; another user's record is never restored server-side", async () => {
  const x = loadCore();
  const errs: string[] = [];
  const err = Object.assign(new Error("Still has pursuits."), { status: 409 });
  x.setFail(err);
  const { log } = holdFollowup(x, { onError: (e: any) => errs.push(e.message) });
  x.timers.tick(7000);
  await flush();
  assert.deepEqual(x.A.db.followups.map((f: any) => f.id), ["f0", "f1", "f2"]);
  assert.deepEqual(log, ["hide", "restore"]);
  assert.deepEqual(errs, ["Still has pursuits."]);
  assert.ok(x.calls.every(c => c.method === "DELETE"), "Undo / restore never calls a create or restore API");
});

test("G11: leaving the page flushes held deletes with keepalive; a bootstrap refresh inside the window keeps the record hidden", async () => {
  const x = loadCore();
  holdFollowup(x);
  // refresh during the window: the server still has f1, the UI must not show it
  x.A.api = async (method: string, url: string) => {
    x.calls.push({ method, url });
    if (url === "/api/bootstrap") return { followups: [{ id: "f0" }, { id: "f1" }, { id: "f2" }] };
    if (url === "/api/custom-fields") return { fields: [] };
    return {};
  };
  await x.A.refresh();
  assert.deepEqual(x.A.db.followups.map((f: any) => f.id), ["f0", "f2"]);
  const sent: any[] = [];
  x.A.api = async (method: string, url: string, _b: unknown, extra: any) => { sent.push({ method, url, extra }); return {}; };
  await x.A.flushPendingDeletes({ keepalive: true });
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ method: "DELETE", url: "/api/followups/f1", extra: { keepalive: true } }]);
  assert.equal(x.A.pendingDeletes.size, 0);
  const core = read("core.js");
  assert.match(core, /window\.addEventListener\("pagehide", \(\) => \{ App\.flushPendingDeletes\(\{ keepalive: true \}\); \}\);/);
  assert.match(core, /if \(extra && extra\.keepalive\) opts\.keepalive = true;/);
  assert.match(read("welcome-email-ui.js"), /originalApi\.call\(App, method, url, body, extra\)/, "the API wrapper passes keepalive through");
});

test("G11: a failed keepalive flush stays in per-user localStorage and is retried on the next boot; Undo never persists; bad JSON and unsafe URLs are ignored", async () => {
  const x = loadCore();
  x.A.user = { id: 7, name: "Fictional Member" };
  holdFollowup(x);
  const fail = Object.assign(new Error("Could not reach the server."), { status: 0 });
  x.A.api = async (method: string, url: string, _b?: unknown, extra?: any) => { x.calls.push({ method, url, extra }); throw fail; };
  await x.A.flushPendingDeletes({ keepalive: true });
  const stored = JSON.parse(x.store["bd-pending-deletes:7"]);
  assert.deepEqual(stored, [{ kind: "followup", id: "f1", url: "/api/followups/f1" }], "persisted for retry after unload");
  assert.equal(x.store["bd-pending-deletes:9"], undefined, "keyed per user");

  const y = loadCore();
  y.A.user = { id: 7, name: "Fictional Member" };
  y.store["bd-pending-deletes:7"] = JSON.stringify([{ kind: "followup", id: "f1", url: "/api/followups/f1" }]);
  await y.A.retryPersistedDeletes();
  assert.deepEqual(y.calls.map((c: any) => [c.method, c.url]), [["DELETE", "/api/followups/f1"]]);
  assert.equal(y.store["bd-pending-deletes:7"], undefined, "cleared after a successful retry");

  const z = loadCore();
  z.A.user = { id: 7 };
  holdFollowup(z);
  clickUndo(z.toast());
  await flush();
  assert.equal(z.store["bd-pending-deletes:7"], undefined, "Undo does not persist a delete");
  z.store["bd-pending-deletes:7"] = "not-json";
  const bad = z.A.readPersistedDeletes();
  assert.ok(Array.isArray(bad) && bad.length === 0, JSON.stringify(bad));
  z.store["bd-pending-deletes:7"] = JSON.stringify([{ kind: "followup", id: "x", url: "https://evil.example/api/followups/x" }, { kind: "followup", id: "y", url: "/api/followups/y" }]);
  const allowed = z.A.readPersistedDeletes();
  assert.equal(allowed.length, 1, "only same-origin /api paths");
  assert.equal(allowed[0].kind, "followup");
  assert.equal(allowed[0].id, "y");
  assert.equal(allowed[0].url, "/api/followups/y");
  assert.equal(allowed.some((row: any) => String(row.url).includes("evil") || String(row.url).startsWith("https:")), false);
});

test("G11: retryPersistedDeletes skips an in-memory Undo-window entry; a 404 on retry is dropped; a network error is kept and toasted", async () => {
  const x = loadCore();
  x.A.user = { id: 7 };
  const toasts: string[] = [];
  x.A.toast = (msg: string) => { toasts.push(msg); };
  holdFollowup(x);
  x.store["bd-pending-deletes:7"] = JSON.stringify([{ kind: "followup", id: "f1", url: "/api/followups/f1" }]);
  await x.A.retryPersistedDeletes();
  assert.equal(x.calls.length, 0, "still inside the Undo window, not retried yet");
  assert.deepEqual(JSON.parse(x.store["bd-pending-deletes:7"]), [{ kind: "followup", id: "f1", url: "/api/followups/f1" }]);

  const y = loadCore();
  y.A.user = { id: 7 };
  const yToasts: string[] = [];
  y.A.toast = (msg: string) => { yToasts.push(msg); };
  y.store["bd-pending-deletes:7"] = JSON.stringify([{ kind: "followup", id: "gone", url: "/api/followups/gone" }, { kind: "followup", id: "down", url: "/api/followups/down" }]);
  y.A.api = async (_m: string, url: string) => {
    y.calls.push(url);
    if (url.endsWith("/gone")) throw Object.assign(new Error("Not found."), { status: 404 });
    throw Object.assign(new Error("Could not reach the server."), { status: 0 });
  };
  await y.A.retryPersistedDeletes();
  assert.deepEqual(y.calls, ["/api/followups/gone", "/api/followups/down"]);
  assert.deepEqual(JSON.parse(y.store["bd-pending-deletes:7"]), [{ kind: "followup", id: "down", url: "/api/followups/down" }]);
  assert.deepEqual(yToasts, ["Could not reach the server."]);
});

test("G11: FU3 follow-up-done Undo still works through the same toast (run once, no extra calls)", () => {
  const x = loadCore();
  let ran = 0;
  x.A.toast("Follow-up done", [{ label: "Undo", run: () => { ran++; } }], { focusAction: true });
  const t = x.toast();
  assert.equal((t.parts[".toast-btn"] as El).focused, true, "focusAction still focuses Undo");
  clickUndo(t);
  assert.equal(ran, 1);
  x.timers.tick(10000);
  assert.equal(ran, 1);
  const client = read("client.js");
  assert.match(client, /A\.announce\("Follow-up done\. Undo available\."\);/);
  assert.match(client, /run: \(\) => \{ save\(A\.api\("POST", `\/api\/followups\/\$\{encodeURIComponent\(id\)\}\/done`, \{ done: false \}\), "Follow-up reopened"\); \}/);
});

test("G11: every confirm-then-delete path uses the shared helper; chat delete and the blocked client delete are unchanged", () => {
  const client = read("client.js");
  for (const [kind, url] of [["pursuit", "/api/pursuits/"], ["partner", "/api/partners/"], ["contact", "/api/contacts/"]]) {
    assert.match(client, new RegExp(`deleteLater\\(\\{ kind: "${kind}", id, url: \`${url.replace(/\//g, "\\/")}\\$\\{id\\}\``), kind);
    assert.doesNotMatch(client, new RegExp(`save\\(A\\.api\\("DELETE", \`${url.replace(/\//g, "\\/")}`), `${kind} no longer deletes at once`);
  }
  assert.match(client, /const deleteLater = \(\{ kind, id, url, label, then \}\) => A\.undoableDelete\(\{/);
  assert.match(read("followups.js"), /A\.ui\.deleteLater\(\{ kind: "followup", id, url: `\/api\/followups\/\$\{encodeURIComponent\(id\)\}`/);
  assert.match(read("contracts.js"), /A\.ui\.deleteLater\(\{ kind: "contract", id, url: `\/api\/contracts\/\$\{encodeURIComponent\(id\)\}`/);
  assert.match(read("respond.js"), /A\.ui\.deleteLater\(\{ kind: "response", id, url: `\/api\/responses\/\$\{id\}`/);
  const roadmap = read("roadmap.js");
  assert.match(roadmap, /onConfirm: \(\) => A\.undoableDelete\(\{\s*kind: "roadmap"/);
  assert.match(roadmap, /filter\(i => !A\.isPendingDelete\("roadmap", i\.id\)\)/);
  const clients = read("clients.js");
  const start = clients.indexOf("function confirmDeleteClient(");
  const handler = clients.slice(start, clients.indexOf("\n  function ", start + 1));
  // G12 kept: a client with pursuits still gets the disabled Delete and no held delete / fake Undo
  const blocked = handler.slice(0, handler.indexOf("A.confirm({"));
  assert.match(blocked, /disabled aria-disabled="true"/);
  assert.doesNotMatch(blocked, /undoableDelete/);
  assert.match(handler, /kind: "client", id: client\.id, url: `\/api\/clients\/\$\{encodeURIComponent\(client\.id\)\}`, coll: "clients"/);
  assert.match(clients, /filter\(c => !\(A\.isPendingDelete && A\.isPendingDelete\("client", c\.id\)\)\)/);
  // chat delete: owner-only API, unchanged flow
  const chat = read("chat-home.js");
  assert.match(chat, /await A\.api\("DELETE", `\/api\/chats\/\$\{encodeURIComponent\(id\)\}`\);/);
  assert.doesNotMatch(chat, /undoableDelete|deleteLater/);
});

// ---------- G11: stage removal asks first ----------
function stageEditor() {
  const js = read("clients.js");
  const start = js.indexOf("  function renderClientSettings(");
  const end = js.indexOf("  // ---------- View 3");
  const src = js.slice(start, end);
  const listEl = new El("ul"), add = new El("button"), save = new El("button");
  const panel: any = { innerHTML: "", querySelector: (s: string) => (s === "#cs-stage-list" ? listEl : s === "[data-cs-add]" ? add : s === "[data-cs-save]" ? save : null), querySelectorAll: () => [] };
  listEl.querySelectorAll = () => [];
  const confirms: any[] = [], puts: any[] = [];
  const A: any = {
    STAGES: ["Identified", "Capture"], layoutDnd: null,
    confirm: (o: any) => confirms.push(o), announce: () => {}, toast: () => {}, refresh: async () => {},
    api: async (m: string, u: string, b: any) => { puts.push({ m, u, b }); return {}; }
  };
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as any)[c]);
  const fn = vm.runInNewContext(`(function(){ ${src}; return renderClientSettings; })()`, { A, esc, icon: () => "", Array, Number, String });
  fn(panel, { id: 9, name: "Fictional Client", stages: [{ id: 1, name: "Lead", maps_to: "Identified" }, { id: 2, name: "<Shape>", maps_to: "Capture" }] }, true, () => {});
  const del = (i: number) => listEl.dispatch("click", { target: { closest: (s: string) => (s === "[data-cs-del]" ? { dataset: { csDel: String(i) } } : null) } });
  return { panel, confirms, puts, del, save };
}

test("G11: removing a client stage asks 'Remove this stage?'; Cancel keeps it, confirming removes it and Save sends the rest", async () => {
  const s = stageEditor();
  s.del(1);
  assert.equal(s.confirms.length, 1);
  assert.equal(s.confirms[0].title, "Remove this stage?");
  assert.equal(s.confirms[0].confirmLabel, "Remove stage");
  assert.match(s.confirms[0].message, /Remove <strong>&lt;Shape&gt;<\/strong>\?/, "stage name escaped");
  assert.match(s.panel.innerHTML, /value="&lt;Shape&gt;"/, "still listed while the confirm is open");
  // Cancel: onConfirm never runs; saving keeps both stages
  s.save.dispatch("click");
  await flush();
  assert.deepEqual(s.puts[0].b.stages.map((x: any) => x.name), ["Lead", "<Shape>"]);
  // Confirm: removed, and Save sends only the remaining stage
  s.del(1);
  s.confirms[1].onConfirm();
  assert.doesNotMatch(s.panel.innerHTML, /&lt;Shape&gt;/);
  s.save.dispatch("click");
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(s.puts[1].b.stages)), [{ id: 1, name: "Lead", maps_to: "Identified" }]);
});

// ---------- G4: a draft per form ----------
function fakeForm() {
  const f = new El("form");
  const title = Object.assign(new El("input"), { name: "title" });
  const notes = Object.assign(new El("input"), { name: "notes", type: "textarea" });
  const pw = Object.assign(new El("input"), { name: "password", type: "password" });
  f.inputs = [title, notes, pw];
  f.elements = { title, notes, password: pw };
  f.parts[".form-summary"] = new El("div");
  return f;
}
const FIELDS = [{ name: "title", label: "Title", required: true }, { name: "notes", label: "Notes", type: "textarea" }, { name: "password", label: "Password", type: "password" }];
function openForm(x: ReturnType<typeof loadCore>, o: Record<string, unknown> = {}) {
  const before = x.dialogs.length;
  const submits: any[] = [];
  const api = x.A.formDialog(Object.assign({ title: "New pursuit", fields: FIELDS, values: {}, onSubmit: (v: any) => { submits.push(v); return false; } }, o));
  const dlg = x.dialogs[before];
  const form = dlg.parts["form"];
  const type = (name: string, value: string) => {
    const el = form.elements[name];
    el.value = value;
    const e = { target: el, isTrusted: true };
    form.dispatch("input", e);
    dlg.dispatch("input", e);
  };
  return { api, dlg, form, type, submits };
}
function withForms() {
  let form: El | null = null;
  const x = loadCore({ form: () => (form = fakeForm()) });
  x.A.user = { id: 7 };
  return { x, last: () => form! };
}
// each loadCore only wires the first dialog to a form; reopening uses a fresh core sharing the same storage
function reopen(store: Record<string, string>, userId = 7) {
  const y = loadCore({ form: () => fakeForm() });
  Object.assign(y.store, store);
  y.A.user = { id: userId };
  // y.store and the vm's localStorage share the same object
  return y;
}

test("G4: typed values are kept per user and form; Esc then Keep editing, or leaving another way, keeps the draft and reopening restores it as dirty", () => {
  const { x } = withForms();
  const a = openForm(x);
  a.type("title", "Fictional harbor bid");
  a.type("password", "never-stored-123");
  x.timers.tick(500);
  const key = "bd-form-draft:7:New pursuit:new";
  assert.deepEqual(JSON.parse(x.store[key]).values, { title: "Fictional harbor bid", notes: "" }, "debounced save; passwords never stored");
  // Esc asks Discard changes?; Keep editing keeps the dialog and the draft
  assert.equal(a.dlg.dispatch("cancel").defaultPrevented, true);
  const confirm = x.dialogs[x.dialogs.length - 1];
  assert.match(confirm.innerHTML, /Discard changes\?/);
  confirm.dispatch("click", { target: Object.assign(new El("button"), { attrs: { "data-close": "" } }) });
  assert.equal(a.dlg.open, true);
  // the page goes away / the dialog is closed by something other than Save or Discard: the draft stays
  a.dlg.close();
  assert.ok(x.store[key], "draft kept");

  const y = reopen(x.store);
  const b = openForm(y);
  assert.equal(b.form.elements.title.value, "Fictional harbor bid", "restored");
  assert.equal(b.form.elements.password.value, "");
  assert.equal(b.api.isDirty(), true, "restored draft counts as an edit");
  assert.match(b.form.children[0].textContent, /Restored your unsaved changes/);
  assert.equal(b.dlg.dispatch("cancel").defaultPrevented, true, "Discard changes? still asks");
});

test("G4: Discard clears the draft; a successful save clears it and never prompts", () => {
  const { x } = withForms();
  const a = openForm(x);
  a.type("title", "Fictional discard me");
  x.timers.tick(500);
  const key = "bd-form-draft:7:New pursuit:new";
  assert.ok(x.store[key]);
  a.dlg.dispatch("click", { target: a.dlg }); // backdrop
  const confirm = x.dialogs[x.dialogs.length - 1];
  confirm.parts["[data-discard]"].dispatch("click");
  assert.equal(a.dlg.open, false);
  assert.equal(x.store[key], undefined, "Discard clears the draft");

  const y = reopen({});
  const b = openForm(y);
  b.type("title", "Fictional saved title");
  y.timers.tick(500);
  assert.ok(y.store[key]);
  const n = y.dialogs.length;
  b.form.dispatch("submit");
  assert.deepEqual(b.submits.map(s => s.title), ["Fictional saved title"]);
  b.dlg.close(); // save path: closeTopDialog after the API answers
  assert.equal(y.dialogs.length, n, "saving never prompts");
  assert.equal(y.store[key], undefined, "save clears the draft");
});

test("G4: drafts are per record and per user; bad JSON is ignored; draft: false opts out", () => {
  const store: Record<string, string> = {
    "bd-form-draft:7:Edit pursuit:p1": JSON.stringify({ v: 1, values: { title: "Fictional p1 draft" } }),
    "bd-form-draft:7:Edit pursuit:p2": "{not json",
    "bd-form-draft:8:Edit pursuit:p3": JSON.stringify({ v: 1, values: { title: "Other user's draft" } })
  };
  let y = reopen(store);
  let o = openForm(y, { title: "Edit pursuit", values: { id: "p2", title: "Server p2" } });
  assert.equal(o.form.elements.title.value, "", "bad JSON ignored; no other record's draft is loaded");
  assert.equal(o.api.isDirty(), false);
  y = reopen(store);
  o = openForm(y, { title: "Edit pursuit", values: { id: "p3" } });
  assert.equal(o.form.elements.title.value, "", "user 7 never sees user 8's draft");
  y = reopen(store);
  o = openForm(y, { title: "Edit pursuit", values: { id: "p1" } });
  assert.equal(o.form.elements.title.value, "Fictional p1 draft");
  y = reopen(store);
  o = openForm(y, { title: "Edit pursuit", values: { id: "p1" }, draft: false });
  assert.equal(o.form.elements.title.value, "", "opted out");
  const A = reopen({}).A;
  assert.equal(A.formDraftKey("x"), "bd-form-draft:7:x");
  A.user = null;
  assert.equal(A.formDraftKey("x"), "", "no user, no draft");
  assert.equal(A.formDrafts.read("k"), null);
  // forms whose title + id are not unique name themselves
  assert.match(read("client.js"), /draftKey: `touchpoint:\$\{c\.id\}`/);
  assert.match(read("client.js"), /draftKey: `contribution:\$\{p\.id\}:\$\{x\.id\}`/);
  assert.match(read("clients.js"), /draftKey: rec \? `client:\$\{rec\.id\}` : "client:new"/);
  assert.match(read("proposals.js"), /draftKey: `proposal-section:\$\{pursuitId\}:/);
});

// ---------- G7: verify only ----------
test("G7 (already fixed in Batch 1): dropdown rows have no stray icon and titles wrap to two lines; the results page has error + retry", () => {
  const js = read("search.js");
  assert.match(js, /Titles only — no leading icon on record rows/);
  assert.equal((js.match(/icon\("search"\)/g) || []).length, 2, "only the box glyph and See all");
  assert.match(read("styles.css"), /\.gs-title \{[^}]*-webkit-line-clamp: 2;[^}]*white-space: normal;/);
  assert.match(js, /A\.announce\("Search failed\."\)/);
  for (const k of ["clients: \"Client\"", "followups: \"Follow-up\"", "responses: \"Respond-by\"", "roadmap: \"Roadmap\"", "files: \"File\""]) assert.ok(js.includes(k), k);
});
