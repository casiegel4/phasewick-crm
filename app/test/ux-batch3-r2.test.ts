// UX Batch 3, run 2: step-by-step New pursuit (basics, partners, money, more) with saved drafts,
// and a first-run checklist for an empty site (plus a calmer Match look while the profile is empty).
// The real core.js form engine and the real pursuitForm source run in a node vm on the shared fake DOM. Fake data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { El, FakeDocument, FakeEvent, dispatch } from "./fake-dom.ts";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const read = (f: string) => fs.readFileSync(PUBLIC + f, "utf8");

// ---------- fake DOM extras the form engine needs: dialogs, form.elements, select options, checkbox checked ----------
const proto = El.prototype as any;
if (!Object.getOwnPropertyDescriptor(proto, "elements")) {
  Object.defineProperty(proto, "elements", {
    get(this: El) {
      const out: Record<string, El> = {};
      this.querySelectorAll("input, select, textarea").forEach(c => { const n = c.getAttribute("name"); if (n && !(n in out)) out[n] = c; });
      return out;
    }
  });
  Object.defineProperty(proto, "options", { get(this: El) { return this.tagName === "SELECT" ? this.querySelectorAll("option") : undefined; } });
  Object.defineProperty(proto, "checked", {
    get(this: any) { return this._checked !== undefined ? this._checked : this.hasAttribute("checked"); },
    set(this: any, v: boolean) { this._checked = !!v; }
  });
  Object.defineProperty(proto, "open", { get(this: El) { return this.hasAttribute("open"); } });
  Object.defineProperty(proto, "nextElementSibling", {
    get(this: El) { const p = this.parentElement; if (!p) return null; const k = p.children; return k[k.indexOf(this) + 1] || null; }
  });
  proto.showModal = function (this: El) {
    this.setAttribute("open", "");
    this.querySelectorAll("input, textarea, select, option").forEach(c => {
      if (c.tagName === "TEXTAREA") c.value = c.textContent;
      else if (c.tagName === "OPTION") c.value = c.getAttribute("value") ?? c.textContent;
      else if (c.tagName === "INPUT") c.value = c.getAttribute("value") ?? "";
    });
    this.querySelectorAll("select").forEach(s => { const o = s.querySelectorAll("option"); const sel = o.find(x => x.hasAttribute("selected")) || o[0]; s.value = sel ? sel.value : ""; });
  };
  proto.close = function (this: El) { if (!this.hasAttribute("open")) return; this.removeAttribute("open"); dispatch(this, new FakeEvent("close")); };
}

function fakeTimers() {
  let q: Array<{ id: number; fn: () => void }> = [], n = 0;
  return {
    setTimeout: (fn: () => void) => { q.push({ id: ++n, fn }); return n; },
    clearTimeout: (id: number) => { q = q.filter(t => t.id !== id); },
    tick: () => { const run = q; q = []; run.forEach(t => t.fn()); }
  };
}

function loadApp(store: Record<string, string> = {}) {
  const doc = new FakeDocument();
  const view = doc.createElement("main"); view.id = "view"; doc.body.appendChild(view);
  const timers = fakeTimers();
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } };
  const window: any = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  const ctx = vm.createContext({ window, document: doc, localStorage, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, requestAnimationFrame: (f: any) => f(), Intl, Date, Promise, JSON, Math, Array, Object, String, Number, Set, Map, RegExp });
  vm.runInContext(read("core.js"), ctx, { filename: "core.js" });
  const A = window.App;
  A.user = { id: 7, name: "Dana Fict", role: "Admin" };
  return { A, doc, ctx, store, timers, window };
}
type App = ReturnType<typeof loadApp>;

const openDialogs = (x: App) => x.doc.querySelectorAll("dialog").filter(d => d.open);
const topDialog = (x: App) => { const d = openDialogs(x); return d[d.length - 1]; };
const type = (el: El, value: string) => { el.value = value; dispatch(el, new FakeEvent("input")); dispatch(el, new FakeEvent("change")); };
const click = (el: El) => dispatch(el, new FakeEvent("click"));

// ---------- the real pursuitForm source, sliced out of client.js ----------
function loadPursuitForm(x: App, o: { custom?: boolean } = {}) {
  const client = read("client.js");
  const start = client.indexOf("  const MONEY = ");
  const endAt = client.indexOf("  A.openPursuitForm = ");
  const src = client.slice(start, client.indexOf("\n", endAt));
  const A = x.A;
  A.STAGES = ["Identified", "Capture", "Submitted"];
  A.CONTRACT_TYPES = ["Firm fixed price", "IDIQ"];
  A.unique = (a: unknown[]) => Array.from(new Set(a.filter(Boolean)));
  A.isHttpUrl = (u: string) => /^https?:\/\//.test(u);
  A.db = { team: [{ id: "u1", name: "Dana Fict" }], pursuits: [], partners: [{ id: "pa1", name: "Fictional Partner Co", type: "Sub" }], contacts: [], clientsEnabled: true, clients: [{ id: 1, name: "Fictional Port Authority" }] };
  const saves: any[] = [];
  Object.assign(x.ctx, {
    A, esc: A.esc, icon: A.icon, SA: () => true,
    teamOpts: () => A.db.team.map((m: any) => ({ value: m.id, label: m.name })),
    partnerOpts: () => A.db.partners.map((p: any) => ({ value: p.id, label: p.name, sub: p.type })),
    contactOpts: () => [],
    cfFormFields: () => (o.custom ? [{ section: "Custom" }, { name: "custom.region", label: "Fictional region", required: true }] : []),
    cfValues: () => ({}), cfCollect: (_e: string, v: any) => v, aiNoticePanel: () => {},
    save: (p: Promise<unknown>, msg: string) => { saves.push(msg); return p; }
  });
  A.api = async (m: string, u: string, b: unknown) => ({ m, u, b });
  vm.runInContext(`${src}\n;globalThis.__pf = pursuitForm;`, x.ctx, { filename: "client.js#pursuitForm" });
  return { open: (rec: unknown = null) => { (x.ctx as any).__pf(rec); return topDialog(x); }, saves };
}

const panes = (dlg: El) => dlg.querySelectorAll(".form-step");
const fieldsIn = (pane: El) => pane.querySelectorAll("[data-field]").map(w => w.getAttribute("data-field"));
const stepLabels = (dlg: El) => dlg.querySelectorAll(".form-step-li").filter(li => !li.hidden).map(li => li.querySelector(".form-step-lbl")!.textContent);
const current = (dlg: El) => panes(dlg).findIndex(p => !p.hidden);

// ---------- stepped New pursuit ----------
test("New pursuit: step 1 is the basics in P6 order (Title, Client, Stage, Owner, Due, then Expected award); later fields sit on later steps", () => {
  const x = loadApp();
  const pf = loadPursuitForm(x, { custom: true });
  const dlg = pf.open();
  assert.ok(dlg.querySelector("form.form-stepped"));
  assert.deepEqual(stepLabels(dlg), ["Basics", "Partners", "Money", "More details"], "four steps, no OTA step");
  const p = panes(dlg);
  assert.deepEqual(fieldsIn(p[0]), ["title", "client_id", "stage", "owner", "due", "awardDate"], "P6 order on the basics step, with the expected award date last");
  assert.deepEqual(fieldsIn(p[1]), ["role", "route", "vehicle", "prime", "partners", "contacts"]);
  assert.deepEqual(fieldsIn(p[2]), ["contractType", "totalValue", "ceilingValue", "shareValue", "targetPct", "pwin", "pgo"]);
  for (const f of ["agency", "solicitation", "naics", "type", "setAside", "qaCutoff", "sharepoint", "priority", "bid", "bidReason", "incumbent", "notes", "custom.region",
    "office", "psc", "placeOfPerformance", "popStart", "popEnd", "recompete", "competitors", "rfiDate", "draftRfpDate", "rfpDate"]) {
    assert.ok(fieldsIn(p[3]).includes(f), `${f} still reachable on More details`);
  }
  assert.equal(current(dlg), 0);
  assert.equal(p[1].hidden && p[2].hidden && p[3].hidden, true, "only the current step shows");
  assert.equal(dlg.querySelectorAll("details").length, 0, "inside a step every section is open");
  assert.equal(x.doc.activeElement.getAttribute("name"), "title", "focus starts on Title");
  // every step is a labelled group; the step list says where you are
  assert.equal(p[0].getAttribute("role"), "group");
  assert.equal(x.doc.getElementById(p[0].getAttribute("aria-labelledby")!)!.getAttribute("aria-current"), "step");
});


test("Edit pursuit stays one form with the collapsed groups (no steps)", () => {
  const x = loadApp();
  const pf = loadPursuitForm(x);
  const dlg = pf.open({ id: "p9", title: "Fictional harbor study", stage: "Capture", partners: [], contacts: [] });
  assert.equal(dlg.querySelector(".form-steps"), null);
  assert.equal(dlg.querySelector("[data-step-next]"), null);
  assert.ok(dlg.querySelectorAll("details.form-sec-details").length >= 3);
  assert.ok(dlg.querySelector('[data-field="agency"]'));
});

test("Back and Next move one step; the step list jumps; focus and the status line follow", () => {
  const x = loadApp();
  const dlg = loadPursuitForm(x).open();
  const back = dlg.querySelector("[data-step-back]")!, next = dlg.querySelector("[data-step-next]")!;
  const status = dlg.querySelector(".form-step-status")!;
  assert.equal(back.hidden, true, "no Back on the first step");
  assert.equal(next.hidden, false);
  click(next);
  assert.equal(current(dlg), 1);
  assert.equal(x.doc.activeElement.getAttribute("name"), "role", "focus moves to the step's first field");
  assert.equal(status.textContent, "Step 2 of 4: Partners");
  assert.equal(back.hidden, false);
  click(next); click(next);
  assert.equal(current(dlg), 3);
  assert.equal(next.hidden, true, "no Next on the last step");
  click(back);
  assert.equal(current(dlg), 2);
  click(dlg.querySelector('[data-step-go="0"]')!);
  assert.equal(current(dlg), 0);
  assert.equal(x.doc.activeElement.getAttribute("name"), "title");
  // the submit button (Add pursuit) is there on every step
  assert.equal(dlg.querySelector('button[type="submit"]')!.textContent, "Add pursuit");
});

test("Validation opens the step that needs attention and flags it; Save works from any step", async () => {
  const x = loadApp();
  const pf = loadPursuitForm(x, { custom: true });
  const dlg = pf.open();
  const form = dlg.querySelector("form")!;
  click(dlg.querySelector("[data-step-next]")!); // on Partners, nothing typed
  dispatch(form, new FakeEvent("submit"));
  assert.equal(current(dlg), 0, "missing Title: back to Basics");
  assert.equal(x.doc.activeElement.getAttribute("name"), "title");
  assert.match(dlg.querySelector(".form-summary")!.textContent, /Please fix the 2 highlighted fields/);
  const tab = (i: number) => dlg.querySelector(`[data-step-go="${i}"]`)!;
  assert.ok(tab(0).classList.contains("has-errors") && tab(3).classList.contains("has-errors"));
  assert.match(tab(3).textContent, /needs attention/);
  type(form.elements.title, "Fictional harbor dredging");
  dispatch(form, new FakeEvent("submit"));
  assert.equal(current(dlg), 3, "the required custom field is on More details");
  assert.equal(x.doc.activeElement.getAttribute("name"), "custom.region");
  assert.equal(tab(0).classList.contains("has-errors"), false);
  assert.equal(pf.saves.length, 0);
  type(form.elements["custom.region"], "North");
  click(dlg.querySelector('[data-step-go="1"]')!);
  dispatch(form, new FakeEvent("submit"));
  assert.deepEqual(pf.saves, ["Added Fictional harbor dredging"]);
  assert.equal(dlg.querySelectorAll(".form-step-tab.has-errors").length, 0);
});

test("Drafts: a half-finished New pursuit survives close + reopen on the same step (G4); Discard clears it", () => {
  const x = loadApp();
  const pf = loadPursuitForm(x);
  let dlg = pf.open();
  type(dlg.querySelector("form")!.elements.title, "Fictional pier repair");
  click(dlg.querySelector("[data-step-next]")!);
  click(dlg.querySelector("[data-step-next]")!);
  type(dlg.querySelector("form")!.elements.totalValue, "1,250,000");
  x.timers.tick();
  const key = "bd-form-draft:7:New pursuit:new";
  const saved = JSON.parse(x.store[key]);
  assert.equal(saved.step, "money");
  assert.equal(saved.values.title, "Fictional pier repair");
  assert.equal(saved.values.totalValue, "1,250,000");
  dlg.close(); // the page or dialog goes away without Save or Discard
  assert.ok(x.store[key], "draft kept");

  dlg = pf.open();
  const form = dlg.querySelector("form")!;
  assert.equal(form.elements.title.value, "Fictional pier repair");
  assert.equal(form.elements.totalValue.value, "1,250,000");
  assert.equal(current(dlg), 2, "back on Money");
  assert.equal(x.doc.activeElement.getAttribute("name"), "contractType", "focus on the Money step's first field");
  assert.match(form.textContent, /Restored your unsaved changes/);
  // Cancel asks Discard changes?; Discard clears the draft
  click(dlg.querySelector("[data-close]")!);
  const confirm = topDialog(x);
  assert.match(confirm.textContent, /Discard changes\?/);
  click(confirm.querySelector("[data-discard]")!);
  assert.equal(dlg.open, false);
  assert.equal(x.store[key], undefined);
  dlg = pf.open();
  assert.equal(dlg.querySelector("form")!.elements.title.value, "");
  assert.equal(current(dlg), 0);
});

test("Drafts: a successful save clears the draft and never prompts; moving steps alone starts no draft", () => {
  const x = loadApp();
  const pf = loadPursuitForm(x);
  const dlg = pf.open();
  click(dlg.querySelector("[data-step-next]")!);
  assert.equal(Object.keys(x.store).length, 0, "no edits, no draft");
  type(dlg.querySelector("form")!.elements.title, "Fictional seawall bid");
  x.timers.tick();
  const key = "bd-form-draft:7:New pursuit:new";
  assert.ok(x.store[key]);
  dispatch(dlg.querySelector("form")!, new FakeEvent("submit"));
  const before = x.doc.querySelectorAll("dialog").length;
  dlg.close(); // save path closes through the API callback
  assert.equal(x.doc.querySelectorAll("dialog").length, before - 1, "no Discard changes? prompt");
  assert.equal(x.store[key], undefined);
});

test("Steps whose fields are all hidden (showIf) are skipped by Next and left out of the step list", () => {
  const x = loadApp();
  x.A.formDialog({
    title: "Fictional stepped form", values: { kind: "a" }, onSubmit: () => false,
    // like the New pursuit AI panel: a control placed before the first fieldset keeps the first focus, as on one-page forms
    afterMount: (_d: El, form: El) => { const fs0 = form.querySelector("fieldset")!; const b = x.doc.createElement("button"); b.className = "ai-toggle"; fs0.parentElement!.insertBefore(b, fs0); },
    steps: [{ key: "one", label: "One" }, { key: "two", label: "Two" }, { key: "three", label: "Three" }],
    fields: [
      { section: "First", step: "one" }, { name: "kind", label: "Kind", type: "select", options: ["a", "b"] },
      { section: "Second", step: "two" }, { name: "extra", label: "Extra", showIf: (v: any) => v.kind === "b" },
      { section: "Third", step: "three" }, { name: "last", label: "Last" },
      { section: "No step" }, { name: "loose", label: "Loose" }
    ]
  });
  const dlg = topDialog(x);
  assert.equal(x.doc.activeElement.className, "ai-toggle");
  assert.deepEqual(stepLabels(dlg), ["One", "Three"]);
  assert.ok(fieldsIn(panes(dlg)[2]).includes("loose"), "a section without a step goes on the last step");
  click(dlg.querySelector("[data-step-next]")!);
  assert.equal(current(dlg), 2, "Two skipped");
  click(dlg.querySelector('[data-step-go="0"]')!);
  type(dlg.querySelector("form")!.elements.kind, "b");
  assert.deepEqual(stepLabels(dlg), ["One", "Two", "Three"]);
  click(dlg.querySelector("[data-step-next]")!);
  assert.equal(current(dlg), 1);
});

test("Stepped flow source: AI notice panel anchors inside the first step; Edit keeps drafts; P6 markers intact", () => {
  const client = read("client.js"), core = read("core.js");
  assert.match(client, /\(anchor && anchor\.parentNode \? anchor\.parentNode : form\)\.insertBefore\(panel, anchor\)/);
  assert.doesNotMatch(client, /\n    form\.insertBefore\(panel, anchor\);/);
  assert.match(client, /const PURSUIT_STEPS = \[\{ key: "basics", label: "Basics" \}, \{ key: "partners", label: "Partners" \}, \{ key: "money", label: "Money" \}, \{ key: "more", label: "More details" \}\];/);
  // Create uses PURSUIT_STEPS; editing is one page.
  assert.match(client, /steps: rec \? undefined : PURSUIT_STEPS,/);
  assert.doesNotMatch(client, /singleForm|A\.legacy\(/);
  assert.match(client, /Some are on later steps\./);
  assert.match(core, /App\.formDrafts\.write\(dkey, App\.formDraftValues\(form, flat\), meta\(\)\)/);
  assert.match(core, /details\.open = true/, "collapsed-section error opening kept for one-page forms");
  const css = read("styles.css");
  assert.equal((css.match(/prefers-reduced-motion: reduce/g) || []).length, 1);
  assert.match(css, /\.form-step-tab\[aria-current="step"\]/);
});

// ---------- first-run checklist ----------
function loadFirstRun(o: { caps?: Record<string, unknown>; db?: Record<string, unknown>; store?: Record<string, string> } = {}) {
  const x = loadApp(o.store || {});
  const A = x.A;
  A.caps = o.caps || { create: true, editProfile: true };
  A.db = Object.assign({ clientsEnabled: true, clients: [], pursuits: [], followups: [], profile: { naics: [], setAsides: [], vehicles: [] } }, o.db || {});
  const ran: string[] = [];
  A.actions = { "new-client": () => ran.push("new-client"), "new-pursuit": () => ran.push("new-pursuit"), "fu-new": () => ran.push("fu-new"), "edit-profile": () => ran.push("edit-profile") };
  vm.runInContext(read("first-run.js"), x.ctx, { filename: "first-run.js" });
  // the same document-level [data-action] delegation client.js uses
  x.doc.addEventListener("click", (e: any) => { const el = e.target.closest("[data-action]"); if (el && A.actions[el.dataset.action]) A.actions[el.dataset.action](el.dataset.id, el); });
  const home = x.doc.createElement("section"); home.className = "ch-home";
  x.doc.getElementById("view")!.appendChild(home);
  return { x, A, ran, home, mount: () => { home.textContent = ""; return A.firstRun.mount(home) as El | null; } };
}

test("First-run: an Admin on an empty site sees four items, each wired to the existing flow", () => {
  const f = loadFirstRun();
  const sec = f.mount()!;
  assert.ok(sec);
  assert.equal(sec.getAttribute("aria-labelledby"), "fr-h");
  assert.equal(sec.querySelector("#fr-h")!.textContent, "Get started");
  assert.deepEqual(sec.querySelectorAll(".fr-item").map(li => li.getAttribute("data-fr")), ["client", "pursuit", "followup", "naics"]);
  assert.deepEqual(sec.querySelectorAll(".fr-open").map(b => b.getAttribute("data-action")), ["new-client", "new-pursuit", "fu-new", "edit-profile"]);
  sec.querySelectorAll(".fr-open").forEach(b => click(b));
  assert.deepEqual(f.ran, ["new-client", "new-pursuit", "fu-new", "edit-profile"]);
  assert.match(sec.querySelector(".fr-count")!.textContent, /0 of 4 done/);
  assert.equal(sec.querySelector(".fr-dismiss")!.getAttribute("aria-label"), "Hide the Get started checklist");
  assert.equal(sec.tagName, "SECTION", "inline, not a dialog");
});

test("First-run: never shown when the site already has clients or pursuits", () => {
  assert.equal(loadFirstRun({ db: { pursuits: [{ id: "p1", title: "Fictional" }] } }).mount(), null);
  assert.equal(loadFirstRun({ db: { clients: [{ id: 1, name: "Fictional Client" }] } }).mount(), null);
  // only follow-ups or a profile is still an empty site
  assert.ok(loadFirstRun({ db: { followups: [{ id: "f1" }] } }).mount());
});

test("First-run: completing an item checks it off on the next render; it stays until all are done, then is gone", () => {
  const f = loadFirstRun();
  assert.ok(f.mount());
  f.A.db.clients = [{ id: 1, name: "Fictional Client" }];
  let sec = f.mount()!;
  assert.ok(sec, "adding the first client does not hide it");
  const client = sec.querySelector('[data-fr="client"]')!;
  assert.ok(client.classList.contains("is-done"));
  assert.match(client.textContent, /Done: Add a client/);
  assert.equal(client.querySelector(".fr-open"), null);
  assert.match(sec.querySelector(".fr-count")!.textContent, /1 of 4 done/);
  f.A.db.pursuits = [{ id: "p1" }]; f.A.db.followups = [{ id: "f1" }]; f.A.db.profile = { naics: ["541512"], setAsides: [], vehicles: [] };
  assert.equal(f.mount(), null, "hidden once all four are done");
  f.A.db.followups = [];
  assert.equal(f.mount(), null, "and it does not come back");
  assert.ok(JSON.parse(f.x.store["bd-first-run:7"]).finished);
});

test("First-run: Dismiss hides it for this user and keeps it hidden", () => {
  const f = loadFirstRun();
  const sec = f.mount()!;
  const after = f.x.doc.createElement("button"); f.home.appendChild(after);
  click(sec.querySelector(".fr-dismiss")!);
  assert.equal(sec.parentElement, null);
  assert.equal(f.x.doc.activeElement, after, "focus moves on, not lost");
  assert.ok(JSON.parse(f.x.store["bd-first-run:7"]).dismissed);
  assert.equal(f.mount(), null);
  // another user in the same browser still gets their own
  f.A.user = { id: 8, name: "Sam Fict", role: "Editor" };
  assert.ok(f.mount());
});

test("First-run: roles only see what they can do; no create, no checklist", () => {
  assert.equal(loadFirstRun({ caps: { create: false, editProfile: false } }).mount(), null, "Viewer");
  assert.equal(loadFirstRun({ caps: { create: false, editProfile: true } }).mount(), null, "cannot add records: not shown");
  const member = loadFirstRun({ caps: { create: true, editProfile: false } }).mount()!;
  assert.deepEqual(member.querySelectorAll(".fr-item").map(li => li.getAttribute("data-fr")), ["client", "pursuit", "followup"], "no NAICS item without editProfile");
  const noClients = loadFirstRun({ db: { clientsEnabled: false } }).mount()!;
  assert.deepEqual(noClients.querySelectorAll(".fr-item").map(li => li.getAttribute("data-fr")), ["pursuit", "followup", "naics"]);
  // a role whose only remaining item is one it cannot do is not left with a stuck list
  const f = loadFirstRun({ caps: { create: true, editProfile: false }, db: { followups: [{ id: "f1" }] } });
  assert.ok(f.mount());
  f.A.db.clients = [{ id: 1 }]; f.A.db.pursuits = [{ id: "p1" }];
  assert.equal(f.mount(), null, "everything this role can do is done");
  // no user: nothing
  const g = loadFirstRun(); g.A.user = null;
  assert.equal(g.mount(), null);
});

test("First-run: placed on the welcome page above Today, not on the Dashboard; escaped; no secret or IQ Sig strings", () => {
  const home = read("home.js");
  const fr = home.indexOf("A.firstRun.mount(main)"), dash = home.indexOf("A.dashboards.mount(");
  assert.ok(fr > 0 && fr < dash, "checklist before the dashboards, which open on Today");
  assert.ok(home.indexOf('id="home-main"') < home.indexOf('id="home-dash"'), "and above them on the page");
  const client = read("client.js");
  assert.doesNotMatch(client, /firstRun\.mount/, "not on the shared Dashboard");
  assert.match(read("index.html"), /<script src="\/first-run\.js"><\/script>\s*<script src="\/today\.js"><\/script>\s*<script src="\/home\.js"><\/script>/);
  const js = read("first-run.js");
  assert.doesNotMatch(js, /SWATIS|\bUEI\b|\bCAGE\b|IQ ?Sig|ANTHROPIC_API_KEY|MFA_ENCRYPTION_KEY|_KEY\b|\.md\b/i);
  const markup = js.slice(js.indexOf("  function html(list) {"), js.indexOf("  /** Renders the checklist"));
  assert.doesNotMatch(markup, /\$\{(?!esc\(|icon\("|rows\})[^}]*\}/, "every interpolation in the markup is escaped (icons are fixed SVG)");
  const css = read("styles.css");
  assert.match(css, /\.first-run \{/);
});

test("Empty-site Match: calm copy instead of a weak-fit verdict until the profile has NAICS / set-asides / vehicles", () => {
  const client = read("client.js");
  assert.match(client, /const PROFILE_UNSET = "Rough guide until your profile is set\. Add your NAICS codes in Our profile to sharpen it\.";/);
  assert.match(client, /const scoreTip = \(s, band\) => profileSparse\(\) \?/);
  assert.match(client, /const sr = profileSparse\(\) \? " out of 100, rough guide until your profile is set" : ` out of 100, \$\{band\} fit`;/);
  assert.match(client, /<span class="why-band">\$\{sparse \? "Rough guide" : `\$\{esc\(s\.band\.label\)\} fit`\}<\/span>/);
  assert.match(client, /profileSparse\(\) \? "top 5 open, rough until your NAICS codes are set" : "top 5 open, by match score"/);
  // Match itself stays, muted (P5)
  assert.match(client, /if \(profileSparse\(\)\) return "score-muted";/);
  assert.match(client, /Match \$\{esc\(s\.total\)\}/);
});
