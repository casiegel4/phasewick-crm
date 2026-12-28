import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// Redesign step 7: record pages at #/pursuit/<id>, #/partner/<id> and #/contact/<id>. Read-the-public-files checks, plus node vm
// runs of ui-kit.js and of the real record-page block of client.js against a tiny fake DOM (no jsdom).
const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const kit = read("ui-kit.js");
const client = read("client.js");
const css = read("styles.css");

// ---------- fake DOM ----------
type L = (e: any) => void;
class El {
  tag: string; attrs: Record<string, string> = {}; listeners: Record<string, L[]> = {}; dataset: Record<string, string> = {};
  classes = new Set<string>(); hidden = false; innerHTML = ""; textContent = ""; tabIndex = 0; id = ""; parent: El | null = null; q: Record<string, any> = {};
  constructor(tag = "div", public doc?: Doc) { this.tag = tag; }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  dispatchEvent(e: any) { e.target ||= this; for (const f of this.listeners[e.type] || []) f(e); return true; }
  focus() { if (this.doc) this.doc.activeElement = this; }
  isConnected = true;
  matches(sel: string) { return sel === '[role="tab"]' ? this.attrs.role === "tab" : sel.startsWith("[data-") ? sel.slice(1, -1) in this.attrs : false; }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  contains(o: El | null) { for (let n = o; n; n = n.parent) if (n === this) return true; return false; }
  get classList() { const s = this.classes; return { add: (c: string) => s.add(c), toggle: (c: string, on: boolean) => (on ? s.add(c) : s.delete(c)), contains: (c: string) => s.has(c) }; }
  querySelectorAll(sel: string) { return this.q[`*${sel}`] || []; }
  querySelector(sel: string) { return this.q[sel] || null; }
}
class Doc {
  activeElement: El | null = null; byId: Record<string, El> = {}; title = "";
  getElementById(id: string) { return this.byId[id] || null; }
  addEventListener() {} removeEventListener() {}
  querySelector() { return null; }
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const key = (k: string, target: El, type = "keydown") => ({ type, key: k, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

function loadKit() {
  const doc = new Doc();
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtDate: (s: string) => `D:${s}`, fmtNum: (n: unknown) => String(n) };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  vm.runInContext(kit, vm.createContext({ window: win, document: doc, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  return { ui: App.ui, doc, App };
}

// ---------- the real record-page block from client.js ----------
const start = client.indexOf("  // ================= record pages");
const end = client.indexOf("  // Shared with respond.js.");
assert.ok(start > 0 && end > start, "record block found");
const block = client.slice(start, end);

// Helpers the block shares with the rest of client.js, taken from the real source.
const grab = (re: RegExp, what: string) => { const m = re.exec(client); assert.ok(m, what); return m![0]; };
const prelude = [
  grab(/^  const TA_TONE = .*$/m, "TA_TONE"), grab(/^  const partnerPursuits = .*$/m, "partnerPursuits"), grab(/^  const telHref = .*$/m, "telHref"),
  grab(/^  const partnerQuick = [\s\S]*?: ""\);$/m, "partnerQuick"), grab(/^  const lower = .*$/m, "lower"),
  grab(/^  const contactPartners = [\s\S]*?\.sort\(\(a, b\) => a\.name\.localeCompare\(b\.name\)\);$/m, "contactPartners"), grab(/^  const contactPursuits = .*$/m, "contactPursuits"),
  grab(/^  const when = iso => \{[\s\S]*?\n  \};$/m, "when"), grab(/^  const fuRows = [\s\S]*?\}\)\.join\(""\)\}<\/ul>` : "";$/m, "fuRows"),
  grab(/^  const countsDown = .*$/m, "countsDown"), grab(/^  const dueCell = [\s\S]*?\n  \};$/m, "dueCell"), grab(/^  const valueText = .*$/m, "valueText"), grab(/^  const pwinText = .*$/m, "pwinText"), grab(/^  const pgoText = .*$/m, "pgoText"),
  grab(/^  const spLink = .*$/m, "spLink"), grab(/^  \/\/ ---------- partner helpers[\s\S]*?\n  const mainContact = [\s\S]*?\n  \};$/m, "partner helpers"),
].join("\n");

type Rec = Record<string, any>;
type Role = "Admin" | "Editor" | "Member" | "Viewer";
function wire(role: Role, records: Record<string, Rec[]>, hash = "#/pursuit/p1", opts: { ai?: boolean; feed?: Rec[]; fail?: boolean } = {}) {
  const h = loadKit();
  const A = h.App, user = { id: "u1", role, name: "Dana Fictional" };
  Object.assign(A, {
    user, views: {} as Record<string, any>,
    can: (perm: string, rec?: Rec) => (role === "Viewer" ? false : role === "Member" ? !!rec && rec.createdBy === user.id : true) && perm !== "never",
    get: (kind: string, id: string) => (id ? (records[kind] || []).find(r => r.id === id) : undefined),
    member: (id: string) => ({ JM: { name: "Jordan Mills" } } as Record<string, any>)[id] || { name: id },
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || ""), fmtLong: (s: string) => `Long ${s}`, fmtDay: (s: string) => `Day ${s}`, utc: (s: string) => Date.parse(`${s}T00:00:00Z`), score: () => ({ total: 71 }), money: (n: number) => `$${n}`, fmtMoney: (n: number) => `$${n}`, isOpen: (p: Rec) => !["Won", "Lost", "No-bid"].includes(p.stage), RESPONDED: ["Submitted", "Pending Award"],
    daysFrom: () => 3, plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`, initials: (s: string) => String(s).slice(0, 2).toUpperCase(),
    toast: (m: string) => toasts.push(m), db: { pursuits: records.pursuit || [], partners: records.partner || [], contacts: records.contact || [] },
    byDate: (k: string) => (a: Rec, b: Rec) => String(a[k] || "~").localeCompare(String(b[k] || "~")),
    fmtDate: (s: string) => `D:${s}`,
    api: (method: string, url: string) => { calls.push(`${method} ${url}`); return opts.fail ? Promise.reject(new Error("No <access>")) : Promise.resolve(opts.feed || []); },
  });
  A.db.followups = records.followup || [];
  const calls: string[] = [], toasts: string[] = [], menus: any[] = [], clip: string[] = [], actions: Record<string, (id: string, el?: any) => void> = {};
  const location = { hash };
  const el = new El("main", h.doc);
  const $ = (sel: string, root?: El) => (root ? root.querySelector(sel) : null);
  const $$ = (sel: string, root?: El) => (root ? root.querySelectorAll(sel) : []);
  const deps = {
    A, esc, $, $$, icon: A.icon, actions, location, document: h.doc, APP_NAME: "Phasewick",
    empty: (ic: string, title: string, text: string, btn = "") => `<div class="empty" data-ic="${ic}"><strong>${esc(title)}</strong><p>${esc(text)}</p>${btn}</div>`,
    scoreBadge: () => "<i>score</i>", matchCell: () => "<i>score</i>", roleBadge: () => "<i>role</i>", dueHTML: () => "<i>due</i>",
    whyScore: (p: Rec) => `<div class="why" data-why="${esc(p.id)}"></div>`, aiSuggestion: (p: Rec) => `<div class="why ai-sugg" data-ai="${esc(p.id)}"></div>`,
    canAiScore: () => !!opts.ai && (role === "Admin" || role === "Editor"),
    fmtStamp: (s: string) => (s ? `Stamp ${s}` : ""),
    recordHref: (kind: string, id: string) => `#/${kind}/${encodeURIComponent(id)}`,
    bindMenu: (btn: any, menu: any) => menus.push([btn, menu]),
    navigator: { clipboard: { writeText: (t: string) => { clip.push(t); return Promise.resolve(); } } }, window: { isSecureContext: true },
    // Per-site instance options (SET_ASIDES_ENABLED, VALUE_LABEL): stubbed to today's default behavior (set-asides
    // shown, "TCV" label) so these record-page tests exercise the unchanged default, as before the flags existed.
    SA: () => true, VL: () => "TCV",
  };
  const names = Object.keys(deps);
  const fn = vm.runInContext(`(function ({ ${names.join(", ")} }) {\n${prelude}\n${block}\nreturn { recordId, historyItems, recTab };\n})`, vm.createContext({ Object, Array, String, decodeURIComponent, encodeURIComponent, Promise }));
  const api = fn(deps);
  const render = (kind = "pursuit") => { el.innerHTML = ""; A.views[kind].render(el); return el.innerHTML; };
  return { ...h, A, api, el, render, location, toasts, menus, clip, actions, calls };
}

const PURSUIT = { id: "p1", title: "Fictional <img src=x onerror=alert(1)> Support", agency: "Dept. of Examples", solicitation: "EX-1<b>", naics: "", type: "RFP", setAside: "", route: "Own bid", vehicle: "",
  owner: "JM", priority: "High", bid: "Bid", bidReason: "", incumbent: "", due: "2026-11-02", stage: "Capture", role: "Prime", prime: "pa1", partners: ["pa2", "pa1"], contacts: ["c1", "gone"], notes: "Fictional notes <script>",
  history: [{ d: "2026-10-05", by: "JM", text: "Stage moved from Qualifying to Capture." }, { d: "2026-09-01", by: "JM", text: "Created." }, { d: "2026-09-20", by: "ext@example.test", text: "Met <b>the</b> office." }], createdBy: "u1" };
const PARTNER = { id: "pa1", name: "Northwind Sample LLC", type: "Prime", createdBy: "u1" };
const PARTNER2 = { id: "pa2", name: "Contoso Sample Inc", type: "Sub", createdBy: "u9" };
const CONTACT = { id: "c1", name: "Riley Example", role: "Contracting officer", org: "Dept. of Examples", email: "riley@example.test", phone: "(555) 010-0100", createdBy: "u1" };
const DATA = () => ({ pursuit: [PURSUIT, { ...PURSUIT, id: "p2", createdBy: "u9" }], partner: [PARTNER, PARTNER2], contact: [CONTACT] });
// Partner record fixtures: pa1 is prime on p1, a teaming partner on p3 (closed) and not on p4.
const PARTNER_FULL = { ...PARTNER, name: "Northwind <i>Sample</i> LLC", ta: "In draft", nda: "On file", uei: "UEI<123>", contact: "c1", caps: ["Data", "Cloud <ops>"], vehicles: [], notes: "Teamed before.",
  history: [{ d: "2026-10-18", by: "JM", text: "Teaming agreement sent." }] };
const PDATA = () => ({
  pursuit: [{ ...PURSUIT, id: "p1", title: "Range <b>Support</b>", stage: "Capture", due: "2026-11-02" }, { ...PURSUIT, id: "p3", title: "Closed bid", prime: "pa2", partners: ["pa1"], stage: "Won", due: "2026-01-01" },
    { ...PURSUIT, id: "p4", title: "Unrelated", prime: "pa2", partners: [] }],
  partner: [PARTNER_FULL, { ...PARTNER2, ta: "Signed", nda: "Requested", contact: "", caps: [], vehicles: [], history: [] }], contact: [CONTACT],
});
const MUTATE = /data-action="(?:edit|delete|move)-(?:pursuit|partner|contact)"|data-action="ai-score"|data-action="partner-status"|data-action="toggle-followup"(?![^>]*disabled)/;

// ================= routing =================
test("route parse: the id is location.hash.split('/')[2], URL-decoded, query dropped; bad escapes give no id", () => {
  const w = wire("Admin", DATA());
  for (const [hash, id] of [["#/pursuit/p1", "p1"], ["#/pursuit/a%20b%2Fc", "a b/c"], ["#/pursuit/p1?tab=x", "p1"], ["#/pursuit", ""], ["#/pursuit/", ""], ["#/pursuit/%E0%A4%A", ""]]) {
    w.location.hash = hash;
    assert.equal(w.api.recordId(), id, hash);
  }
});

test("route table: record routes resolve to their own view and keep the list page highlighted in the rail", () => {
  const lines = ["const ROUTE_ALIASES", "const NAV_ACTIVE", "const rawRoute", "A.route ="].map(s => {
    const m = new RegExp(`^  ${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*$`, "m").exec(client);
    assert.ok(m, s);
    return m![0];
  });
  const navBlock = /^  const navRoute = \(\) => \{[\s\S]*?\n  \};$/m.exec(client)?.[0];
  assert.ok(navBlock, "navRoute");
  lines.push(navBlock!);
  const A: any = { views: { home: {}, pipeline: {}, partners: {}, contacts: {}, settings: {}, pursuit: {}, partner: {}, contact: {} } };
  const location = { hash: "" };
  const run = vm.runInContext(`(function (A, location) { ${lines.join("\n")}; return { navRoute }; })`, vm.createContext({ Object }));
  const { navRoute } = run(A, location);
  for (const [hash, route, nav] of [["#/pursuit/p1", "pursuit", "pursuits"], ["#/partner/pa1", "partner", "partners"], ["#/contact/c1?x", "contact", "contacts"], ["#/pipeline", "pipeline", "pursuits"],
    ["#/users", "settings", "settings"], ["#/nope/p1", "home", "home"], ["", "home", "home"], ["#/constructor", "home", "home"], ["#/dashboard", "home", "home"],
    ["#/pursuits", "pipeline", "pursuits"]]) {
    location.hash = hash;
    assert.equal(A.route(), route, hash); assert.equal(navRoute(), nav, `${hash} highlights ${nav}`);
  }
  // Admins: Users and Integrations in the rail are Settings sections, so each one is marked on its own section.
  A.can = (k: string) => k === "manageUsers";
  for (const [hash, nav] of [["#/settings/users", "users"], ["#/settings/permissions", "users"], ["#/settings/integrations", "integrations"], ["#/settings/profile", "settings"], ["#/settings", "users"]]) {
    location.hash = hash;
    assert.equal(A.route(), "settings", hash); assert.equal(navRoute(), nav, `${hash} highlights ${nav}`);
  }
  const fn = /function renderNav\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(fn, /const r = navRoute\(\);/, "the rail marks aria-current from navRoute");
  assert.match(fn, /id === r \? ' aria-current="page"' : ""/);
});

// ================= pursuit record page =================
test("pursuit view is registered and renders the two-column layout (title and tabs, then the right rail) with back link, escaped title and tag row", () => {
  const w = wire("Admin", DATA());
  const html = w.render();
  assert.equal(w.A.views.pursuit.title, "Pursuit");
  assert.match(html, /^<div class="record-grid" data-kind="pursuit">\s*<div class="rec-left"><section class="card rec-title" aria-labelledby="rec-name"><a class="rec-back" href="#\/pursuits">/);
  assert.ok(html.includes('<span class="sr-only">Back to </span>Pursuits</a>'));
  assert.ok(html.includes('<h1 class="rec-name" id="rec-name">Fictional &lt;img src=x onerror=alert(1)&gt; Support</h1>'));
  assert.ok(!/<img|<script|<b>/.test(html), "no raw markup from record data");
  assert.equal(w.doc.title, `${PURSUIT.title} · Phasewick`, "document title names the record (text, not markup)");
  assert.ok(html.indexOf('class="rec-left"') < html.indexOf('class="rec-main"') && html.indexOf('class="rec-main"') < html.indexOf('class="rec-right"'));
  assert.match(html, /data-action="copy-value" data-copy="EX-1&lt;b&gt;" data-what="Solicitation number" aria-label="Copy solicitation number"/);
});

test("pursuit actions: Edit, Move stage, AI menu and direct Delete for Admins (FOR-28 P7)", () => {
  const w = wire("Admin", DATA(), "#/pursuit/p1", { ai: true });
  const html = w.render();
  const row = /<div class="rec-actions" role="group" aria-label="Pursuit actions">[\s\S]*?<\/div><\/div><\/div>/.exec(html)?.[0] ?? "";
  for (const a of ["edit-pursuit", "move-pursuit", "pursuit-ai-menu", "delete-pursuit"]) assert.match(row, new RegExp(`data-action="${a}"[^>]*data-id="p1"|data-action="${a}" data-id="p1"`), a);
  assert.match(row, /data-action="pursuit-ai-menu"[^>]*>[\s\S]*?<span class="rec-act-lbl">AI<\/span>/);
  assert.match(row, /data-action="delete-pursuit"[^>]*>[\s\S]*?<span class="rec-act-lbl">Delete<\/span>/);
  assert.ok(!row.includes("rec-more"), "More menu replaced by direct Delete");
  assert.ok(!row.includes("Ask AI"), "Ask AI is inside the AI menu, not a separate action");
  assert.ok(!html.includes('class="rec-note'), "no read-only note");
  assert.ok(!wire("Admin", DATA()).render().includes('data-action="pursuit-ai-menu"'), "no AI menu when AI is off");
});

test("permission gating: a Viewer sees no Edit, Move, AI or Delete and gets the read-only note; Members only on their own pursuits", () => {
  const v = wire("Viewer", DATA(), "#/pursuit/p1", { ai: true }).render();
  assert.ok(!MUTATE.test(v), "Viewer: no mutating controls");
  assert.ok(!v.includes("rec-actions") && !v.includes("rec-more"), "the whole action row is left out");
  assert.match(v, /<p class="rec-note small muted"><svg data-i="lock"><\/svg><span>Read-only for your role\.<\/span><\/p>/);
  assert.ok(!v.slice(v.indexOf('id="rec-about"')).includes("Not set"), "read-only roles do not see empty properties");
  const other = wire("Member", DATA(), "#/pursuit/p2").render();
  assert.ok(!MUTATE.test(other) && other.includes("Members can edit only pursuits they added."));
  const own = wire("Member", DATA(), "#/pursuit/p1").render();
  assert.ok(own.includes('data-action="edit-pursuit"') && own.includes('data-action="delete-pursuit"') && !own.includes('class="rec-note'));
  assert.ok(own.includes("Show empty fields"), "editable roles can reveal empty properties");
  assert.ok(!own.slice(own.indexOf('id="rec-about"'), own.indexOf("Show empty fields")).includes("Not set"), "empty rows stay behind the disclosure by default");
});

test("about card: filled rows shown; empty rows behind Show empty fields; notes card only when there are notes", () => {
  const html = wire("Admin", DATA()).render();
  const about = html.slice(html.indexOf('id="rec-about"'), html.indexOf('id="rec-notes"'));
  assert.match(about, /aria-expanded="true" aria-controls="rec-about-body"[^>]*><svg data-i="chevronDown"><\/svg><span>Key facts<\/span>/);
  const mainLabels = [...about.split("Show empty fields")[0].matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]);
  assert.deepEqual(mainLabels, ["Agency", "Solicitation", "Notice type", "Route", "Owner", "Priority", "Bid decision"]);
  assert.match(about, /Show empty fields \(\d+\)/);
  assert.ok(about.includes("<dd><span class=\"prop-v\">Jordan Mills</span></dd>"), "owner shown by name");
  assert.ok(about.includes('<span class="not-set">Not set</span>'), "empty values still reachable when disclosure opens");
  assert.ok(html.includes('<p class="notes">Fictional notes &lt;script&gt;</p>'));
  assert.ok(!wire("Admin", { ...DATA(), pursuit: [{ ...PURSUIT, notes: "" }] }).render().includes('id="rec-notes"'));
});

test("right rail: Match score from whyScore, then a separate AI card titled exactly 'AI suggestion (not the official score)' with its host", () => {
  const html = wire("Admin", DATA()).render();
  const ov = html.slice(html.indexOf('id="rec-overview"'), html.indexOf('id="rec-activity"'));
  const rail = html.slice(html.indexOf('<aside class="rec-right" aria-label="Summary">'));
  assert.ok(ov.includes('id="rec-about"') && !ov.includes('id="rec-score"'), "key facts are in the main column");
  assert.ok(rail.indexOf('id="rec-score"') > 0 && rail.indexOf('id="rec-score"') < rail.indexOf('id="rec-ai"'), "the official score comes before the AI one");
  assert.match(rail, /<span>Match score<\/span>[\s\S]*<div class="why" data-why="p1"><\/div>/);
  assert.match(rail, /<span>AI suggestion \(not the official score\)<\/span><\/button><\/h2><div class="card-actions"><span class="tag ai" title="Suggested by AI">AI<\/span><\/div>/);
  assert.match(rail, /<div class="ai-sugg-host" data-id="p1"><div class="why ai-sugg" data-ai="p1"><\/div><\/div>/, "ai-score updates this host");
});

test("schedule: six steps in order at the top of the overview, the next one marked, late and missing dates said in words", () => {
  const SCHED = { rfiDate: "2026-06-01", rfpDate: "2026-10-01", qaCutoff: "2026-10-20" };
  const days: Record<string, number> = { "2026-06-01": -90, "2026-10-01": -5, "2026-10-20": 4, "2026-11-02": 17 };
  const at = (rec: Rec, d = days) => { const w = wire("Admin", { ...DATA(), pursuit: [{ ...PURSUIT, ...rec }] }); w.A.daysFrom = (k: string) => d[k]; return w.render(); };
  const html = at(SCHED);
  const sch = /<section class="card rec-schedule" id="rec-dates"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  assert.ok(html.indexOf('id="rec-overview"') < html.indexOf('id="rec-dates"') && html.indexOf('id="rec-dates"') < html.indexOf('id="rec-about"'), "first card of the overview");
  assert.deepEqual([...sch.matchAll(/class="sch-k">([^<]+)</g)].map(m => m[1]), ["RFI or sources sought", "Draft RFP", "Final RFP", "Q&amp;A cutoff", "Response due", "Expected award"]);
  assert.equal((sch.match(/aria-current="step"/g) || []).length, 1);
  assert.match(sch, /is-next" aria-current="step">[\s\S]*?Q&amp;A cutoff[\s\S]*?In 4 days/, "the next date is the marked step");
  assert.equal((sch.match(/Not set/g) || []).length, 2, "missing steps keep their place");
  assert.match(sch, /data-action="edit-pursuit" data-id="p1">Add the missing dates</);
  assert.match(at({}, { "2026-11-02": -2 }), /is-late"[\s\S]*?2 days late/);
  const done = at({ ...SCHED, stage: "Won" });
  assert.ok(!done.includes('aria-current="step"'), "a closed pursuit has no next step");
  assert.ok(!wire("Viewer", DATA()).render().includes("Add the missing dates"));
});

test("title numbers: value, Pwin, Pgo, due date and Q&A cutoff, and an unvalued pursuit says so instead of showing $1", () => {
  const nums = (rec: Rec) => /<dl class="rec-nums">[\s\S]*?<\/dl>/.exec(wire("Admin", { ...DATA(), pursuit: [{ ...PURSUIT, ...rec }] }).render())?.[0] ?? "";
  const cells = (h: string) => [...h.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(cells(nums({})), [["Value", "Not valued"], ["Pwin", "Not set"], ["Pgo", "Not set"], ["Due date", "Day 2026-11-02"], ["Q&amp;A cutoff", "Not set"]]);
});

test("tabs: Overview and Activity with tab roles and per-tab panels; Activity holds the month-grouped history with Expand all", () => {
  const w = wire("Admin", DATA());
  const html = w.render();
  assert.match(html, /<div class="view-tabs" role="tablist" id="rec-tabs" aria-label="Record sections">/);
  assert.match(html, /id="rec-tabs-overview" data-tab="overview" aria-selected="true" tabindex="0" aria-controls="rec-overview">Overview</);
  assert.match(html, /id="rec-tabs-activity" data-tab="activity" aria-selected="false" tabindex="-1" aria-controls="rec-activity">Activity</);
  assert.match(html, /<div class="rec-panel" id="rec-overview" role="tabpanel" aria-labelledby="rec-tabs-overview">/);
  assert.match(html, /<div class="rec-panel" id="rec-activity" role="tabpanel" aria-labelledby="rec-tabs-activity" hidden>/);
  const act = html.slice(html.indexOf('id="rec-activity"'), html.indexOf('class="rec-right"'));
  assert.match(act, /<button type="button" class="btn ghost sm tl-toggle" data-tl-toggle aria-expanded="false" aria-controls="rec-tl-list">/);
  assert.ok(act.indexOf("October 2026") < act.indexOf("September 2026"), "newest month first");
  assert.ok(act.includes('<li class="tl-item tl-stage">') && act.includes('<li class="tl-item tl-create">') && act.includes('<li class="tl-item tl-note">'), "type from the wording, generic otherwise");
  assert.ok(act.includes("Met &lt;b&gt;the&lt;/b&gt; office.") && act.includes('<div class="tl-by">Jordan Mills</div>') && act.includes('<div class="tl-by">ext@example.test</div>'));
  assert.ok(act.includes('<time class="tl-time" datetime="2026-10-05">'));
});

test("tabs keyboard: arrows move focus and selection, show the matching panel, and the choice survives a re-render after a save", () => {
  const w = wire("Admin", DATA());
  w.render();
  const list = new El("div", w.doc);
  const tabs = ["overview", "activity"].map(k => {
    const t = new El("button", w.doc); t.setAttribute("role", "tab"); t.setAttribute("id", `rec-tabs-${k}`); t.setAttribute("aria-controls", `rec-${k}`); t.dataset.tab = k; t.parent = list; return t;
  });
  list.q['*[role="tab"]'] = tabs;
  const panels = ["overview", "activity"].map(k => { const p = new El("div", w.doc); p.id = `rec-${k}`; p.hidden = k !== "overview"; w.doc.byId[p.id] = p; return p; });
  w.el.q["#rec-tabs"] = list; w.el.q["*.rec-panel"] = panels;
  w.A.views.pursuit.render(w.el);
  let e = key("ArrowRight", tabs[0]); list.dispatchEvent(e);
  assert.ok(e.defaultPrevented);
  assert.equal(w.doc.activeElement, tabs[1]);
  assert.deepEqual(tabs.map(t => t.attrs["aria-selected"]), ["false", "true"]);
  assert.deepEqual(panels.map(p => p.hidden), [true, false]);
  assert.equal(panels[1].attrs["aria-labelledby"], "rec-tabs-activity");
  e = key("Home", tabs[1]); list.dispatchEvent(e);
  assert.deepEqual(panels.map(p => p.hidden), [false, true]);
  list.dispatchEvent(key("End", tabs[0]));
  const again = w.render();
  assert.match(again, /data-tab="activity" aria-selected="true"/);
  assert.match(again, /<div class="rec-panel" id="rec-overview" role="tabpanel" aria-labelledby="rec-tabs-overview" hidden>/);
  assert.equal(JSON.stringify(w.api.recTab), '{"pursuit:p1":"activity"}');
});

test("Partners and contacts tab: both cards with counts; removed records read as removed; partner names open their record or preview", () => {
  const html = wire("Admin", DATA()).render();
  assert.match(html, /data-tab="people"[^>]*>Partners and contacts <span class="n">4<\/span>/);
  const right = html.slice(html.indexOf('id="rec-people"'), html.indexOf('id="rec-activity"'));
  assert.match(right, /<span>Partner contributions<\/span><\/button><\/h2><span class="sub">2 partners<\/span>/, "prime listed once");
  assert.match(right, /<span>Contacts<\/span><\/button><\/h2><span class="sub">2 contacts<\/span>/);
  assert.ok(right.indexOf("Northwind Sample LLC") < right.indexOf("Contoso Sample Inc"), "prime first");
  assert.ok(right.includes("Prime on this pursuit") && right.includes("Teaming partner"));
  assert.ok(right.includes("Removed contact") && right.includes("Contracting officer") && right.includes("Dept. of Examples") && right.includes('<a href="mailto:riley@example.test">'));
  assert.ok(!right.includes("+ Add") && !/data-action="new-/.test(right), "no add flow in the cards");
  const empty = wire("Admin", { ...DATA(), pursuit: [{ ...PURSUIT, prime: "", partners: [], contacts: [] }] }).render();
  assert.ok(empty.includes("No teaming partners yet.") && empty.includes("No contacts linked."));
});

test("not found: an unknown or missing id shows a friendly empty state with a back link, and no record actions", () => {
  for (const hash of ["#/pursuit/nope", "#/pursuit", "#/pursuit/%E0%A4%A"]) {
    const html = wire("Admin", DATA(), hash).render();
    assert.match(html, /<a class="rec-back" href="#\/pursuits">/, hash);
    assert.ok(html.includes("<h1>Pursuit not found</h1>") && html.includes("We could not find that pursuit"));
    assert.ok(html.includes('<a class="btn ghost" href="#/pursuits"><svg data-i="back"></svg>Back to Pursuits</a>'));
    assert.ok(!html.includes("record-grid") && !MUTATE.test(html));
  }
});

test("copy button copies the plain value and confirms in a toast; nothing is sent anywhere", async () => {
  const w = wire("Admin", DATA());
  const btn = new El("button", w.doc); btn.dataset.copy = "EX-1<b>"; btn.dataset.what = "Solicitation number";
  w.actions["copy-value"]("", btn);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(w.clip, ["EX-1<b>"]);
  assert.deepEqual(w.toasts, ["Solicitation number copied"]);
  assert.ok(!/A\.api\(|fetch\(/.test(block.slice(block.indexOf("const copyValue"), block.indexOf("A.views.pursuit"))));
});

// ================= partner record page =================
test("partner page: back to Partners, escaped name, type/TA/NDA tags, TA/NDA quick fixes and Edit + Delete-in-menu for editors", () => {
  const w = wire("Editor", PDATA(), "#/partner/pa1");
  const html = w.render("partner");
  assert.equal(w.A.views.partner.title, "Partner");
  assert.match(html, /^<div class="record-grid" data-kind="partner">[\s\S]*?<a class="rec-back" href="#\/partners">/);
  assert.ok(html.includes('<span class="sr-only">Back to </span>Partners</a>'));
  assert.ok(html.includes('<h1 class="rec-name" id="rec-name">Northwind &lt;i&gt;Sample&lt;/i&gt; LLC</h1>') && !/<i>Sample|<b>Support|<ops>|UEI<123>/.test(html));
  assert.equal(w.doc.title, "Northwind <i>Sample</i> LLC · Phasewick");
  assert.ok(html.includes('<span class="tag neutral plain">Prime</span><span class="tag warn">TA: In draft</span><span class="tag ok">NDA: On file</span>'), "status is text plus tone");
  assert.match(html, /<div class="actions rec-quick"><button type="button" class="btn ghost sm" data-action="partner-status" data-id="pa1" data-field="ta" data-value="Signed">/);
  assert.ok(!html.includes('data-field="nda"'), "NDA already on file");
  assert.match(html, /<div class="rec-actions" role="group" aria-label="Partner actions"><a class="rec-act" href="mailto:riley@example\.test">[\s\S]*?Email<\/span><\/a><button type="button" class="rec-act" data-action="edit-partner" data-id="pa1">/);
  assert.match(html, /role="menuitem" tabindex="-1" data-action="delete-partner" data-id="pa1">[\s\S]*?Delete partner<\/button>/);
  assert.ok(!html.includes('class="rec-note'));
});

test("partner page permissions: Viewer gets no Edit, Delete or quick fixes and the read-only note; Members only on partners they added", () => {
  const v = wire("Viewer", PDATA(), "#/partner/pa1").render("partner");
  assert.ok(!MUTATE.test(v) && !v.includes("rec-more") && !v.includes("rec-quick"), "a Viewer only gets the Email link");
  assert.ok(v.includes("<span>Read-only for your role.</span>") && !v.includes("Not set"));
  const other = wire("Member", PDATA(), "#/partner/pa2").render("partner");
  assert.ok(!MUTATE.test(other) && other.includes("Members can edit only partners they added."));
  const own = wire("Member", PDATA(), "#/partner/pa1").render("partner");
  assert.ok(own.includes('data-action="edit-partner"') && own.includes('data-action="partner-status"'));
});

test("partner about card: UEI with copy, main contact with email, capabilities as chips, vehicles; empty rows only for editors", () => {
  const html = wire("Admin", PDATA(), "#/partner/pa1").render("partner");
  const about = html.slice(html.indexOf('id="rec-about"'), html.indexOf('id="rec-notes"'));
  assert.deepEqual([...about.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]), ["UEI", "Main contact", "Capabilities", "Vehicles"]);
  assert.match(about, /<span class="prop-v">UEI&lt;123&gt;<\/span><button type="button" class="icon-btn sm bare prop-copy" data-action="copy-value" data-copy="UEI&lt;123&gt;" data-what="UEI" aria-label="Copy uei"/);
  assert.ok(about.includes('<span class="prop-more">riley@example.test</span>'));
  assert.ok(about.includes('<span class="chip">Data</span><span class="chip">Cloud &lt;ops&gt;</span>'));
  assert.ok(about.includes('<dt>Vehicles</dt><dd><span class="not-set">Not set</span></dd>'));
  assert.ok(html.includes('<p class="notes">Teamed before.</p>'));
  const ro = wire("Viewer", PDATA(), "#/partner/pa1").render("partner");
  assert.ok(!ro.includes("<dt>Vehicles</dt>"), "read-only: empty rows left out");
});

test("partner overview: Opportunities table with the old modal's columns, open pursuits first, pursuit names link to their record page", () => {
  const html = wire("Admin", PDATA(), "#/partner/pa1").render("partner");
  const ov = html.slice(html.indexOf('id="rec-overview"'), html.indexOf('id="rec-activity"'));
  assert.match(ov, /<span>Opportunities with this partner<\/span><\/button><\/h2><span class="sub">2 pursuits together<\/span>/);
  assert.match(ov, /<caption class="sr-only">Pursuits with Northwind &lt;i&gt;Sample&lt;\/i&gt; LLC, open ones first, by due date, with the capability they contributed<\/caption>/);
  assert.deepEqual([...ov.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map(m => m[1]), ["Pursuit", "Their role", "Capability contributed", "Agency", "Due", "Match", "Stage"]);
  const rows = ov.split("<tr").slice(2);
  assert.equal(rows.length, 2, "p4 is not with this partner");
  assert.match(rows[0], /^><td><a class="rec-link" href="#\/pursuit\/p1">Range &lt;b&gt;Support&lt;\/b&gt;<\/a><div class="line2 rec-agency">Dept\. of Examples<\/div><\/td><td>They are prime<\/td>/);
  assert.match(rows[0], /<td><i>score<\/i><\/td>/);
  assert.match(rows[1], /^ class="closed"><td><a class="rec-link" href="#\/pursuit\/p3">Closed bid<\/a><div class="line2 rec-agency">Dept\. of Examples<\/div><\/td><td>Teaming partner<\/td>/);
  assert.ok(!ov.includes('class="row-link"'), "rows are not preview targets; the name is the link");
  const none = wire("Admin", PDATA(), "#/partner/pa2").render("partner");
  assert.ok(!none.includes("This partner is not on any pursuit yet.") && none.includes('href="#/pursuit/p3"') && none.includes('href="#/pursuit/p4"'), "pa2 is prime on p3 and p4");
  const lonely = wire("Admin", { ...PDATA(), pursuit: [] }, "#/partner/pa1").render("partner");
  assert.ok(lonely.includes("This partner is not on any pursuit yet."));
});

test("partner activity and right column: history timeline with Expand all; Main contact card with mailto and tel links, or a muted line", () => {
  const html = wire("Admin", PDATA(), "#/partner/pa1").render("partner");
  const act = html.slice(html.indexOf('id="rec-activity"'), html.indexOf('class="rec-right"'));
  assert.ok(act.includes("Teaming agreement sent.") && act.includes("October 2026") && act.includes('aria-controls="rec-tl-list"'));
  const right = html.slice(html.indexOf('class="rec-right"'));
  assert.match(right, /<span>Main contact<\/span>/);
  assert.ok(right.includes("Riley Example") && right.includes("Contracting officer · Dept. of Examples"));
  assert.ok(right.includes('<a href="mailto:riley@example.test">riley@example.test</a>') && right.includes('<a href="tel:5550100100">(555) 010-0100</a>'));
  assert.ok(wire("Admin", PDATA(), "#/partner/pa2").render("partner").includes("No main contact set."));
  assert.ok(wire("Admin", PDATA(), "#/partner/pa2").render("partner").includes("No history yet."));
});

test("partner page, sections 3 to 6: folder link under the name, agreement boxes with dates, capability per pursuit, customers, consortium card; all escaped", () => {
  const isHttpUrl = new Function(`return ${/App\.isHttpUrl = (.*);$/m.exec(fs.readFileSync(path.join(PUBLIC, "core.js"), "utf8"))![1]}`)();
  const pa1 = { ...PARTNER_FULL, sharepoint: "https://sharepoint.example.com/sites/p<1>", taExpires: "2027-03-01", ndaExpires: "", customers: ["Office <b>Demo</b>", "Sample Command"],
    contactName: "Avery <i>F</i>", contactPhone: "(555) 010-0199", contactEmail: "avery@example.test", jointPursuits: 2,
    contributions: { p1: { capability: "Cloud <ops>", writeup: "https://sharepoint.example.com/w?a=1&b=2" }, p3: { capability: "Data", writeup: "javascript:alert(1)" } } };
  const cons = { id: "pa3", name: "Example <b>Consortium</b>", type: "Consortium", ta: "Signed", nda: "Not started", caps: [], vehicles: [], history: [], createdBy: "u1",
    consortiumType: "OTA consortium", dateJoined: "2025-04-01", consortiumOwner: "Owner <Org>", website: "https://consortium.example.org", sharepoint: "javascript:alert(2)" };
  const data = () => ({ ...PDATA(), partner: [pa1, PDATA().partner[1], cons] });
  const w = wire("Admin", data(), "#/partner/pa1");
  w.A.isHttpUrl = isHttpUrl;
  const html = w.render("partner");
  assert.ok(html.includes('<div class="rec-links"><p class="rec-ident rec-sp"><a href="https://sharepoint.example.com/sites/p&lt;1&gt;" target="_blank" rel="noopener noreferrer">'), "SharePoint link beneath the name");
  assert.ok(html.includes("Partnership folder in SharePoint"));
  const agr = html.slice(html.indexOf('id="rec-agr"'), html.indexOf('id="rec-notes"'));
  assert.ok(agr.includes('<span class="agr-lbl">Teaming agreement</span><span class="tag warn">In draft</span>'), "status and date in one box");
  assert.ok(agr.includes("<strong>Long 2027-03-01</strong>") && agr.includes('<span class="agr-exp soon"') && agr.includes("Expires in 3 days"));
  assert.ok(agr.includes('<span class="agr-lbl">NDA</span><span class="tag ok">On file</span>') && agr.includes("No expiration date"));
  const ov = html.slice(html.indexOf('id="rec-overview"'), html.indexOf('id="rec-activity"'));
  assert.ok(ov.includes('<span class="chip">Cloud &lt;ops&gt;</span>') && ov.includes('href="https://sharepoint.example.com/w?a=1&amp;b=2"'));
  assert.ok(!html.includes("javascript:"), "a stored non-http link is never rendered");
  assert.match(ov, /data-action="edit-contribution" data-id="pa1" data-pursuit="p1" aria-label="Edit the capability Northwind &lt;i&gt;Sample&lt;\/i&gt; LLC contributed to Range &lt;b&gt;Support&lt;\/b&gt;"/);
  assert.ok(ov.includes('<h3 class="pp-sub">Current customers</h3>') && ov.includes('<span class="chip">Office &lt;b&gt;Demo&lt;/b&gt;</span>'));
  assert.ok(ov.includes("<strong>2</strong> pursued together") && ov.includes("<strong>1</strong> won together"));
  const right = html.slice(html.indexOf('class="rec-right"'));
  assert.ok(right.includes("<strong>Avery &lt;i&gt;F&lt;/i&gt;</strong>") && right.includes('<a href="mailto:avery@example.test">') && right.includes('<a href="tel:5550100199">'));
  assert.ok(right.includes('Contact record: <a class="rec-link" href="#/contact/c1">Riley Example</a>'));

  const v = wire("Viewer", data(), "#/partner/pa1");
  v.A.isHttpUrl = isHttpUrl;
  const ro = v.render("partner");
  assert.ok(!ro.includes('data-action="edit-contribution"') && !ro.includes("Not set"), "read-only: no edit buttons and no Not set");

  const c = wire("Admin", data(), "#/partner/pa3");
  c.A.isHttpUrl = isHttpUrl;
  const ch = c.render("partner");
  assert.ok(!ch.includes("TA: ") && !ch.includes("NDA: ") && !ch.includes('id="rec-agr"') && !ch.includes('data-action="partner-status"'), "no agreement fields for a consortium");
  const consAt = ch.indexOf('id="rec-cons"');
  assert.ok(consAt > ch.indexOf('<aside class="rec-right"'), "the consortium card sits in the right rail");
  const card = ch.slice(consAt, ch.indexOf("</section>", consAt));
  assert.deepEqual([...card.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]), ["Consortium name", "Consortium type", "Date joined", "Consortium owner", "Official website"]);
  assert.ok(card.includes("Example &lt;b&gt;Consortium&lt;/b&gt;") && card.includes("Owner &lt;Org&gt;") && card.includes("Long 2025-04-01"));
  assert.ok(ch.includes('<p class="rec-ident rec-web"><a class="web-link" href="https://consortium.example.org" target="_blank" rel="noopener noreferrer">'), "official website link, apart from SharePoint");
  assert.ok(!ch.includes("javascript:"));
});

test("partner not found, and pursuit Team rows now link to the partner record page", () => {
  const html = wire("Admin", PDATA(), "#/partner/zzz").render("partner");
  assert.ok(html.includes("<h1>Partner not found</h1>") && html.includes('href="#/partners"') && !html.includes("record-grid"));
  const team = wire("Admin", DATA()).render();
  assert.ok(team.includes('<a class="rec-link" href="#/partner/pa1">Northwind Sample LLC</a>'));
  assert.ok(!team.includes('data-action="open-partner"'));
});

// ================= contact record page =================
// c1 is linked to p1 and listed as pa1's main contact; pa2 matches by organization name. Follow-ups: one open, one done, one for another contact.
const CDATA = () => ({
  pursuit: [{ ...PURSUIT, id: "p1", title: "Range <b>Support</b>", contacts: ["c1"] }, { ...PURSUIT, id: "p3", title: "Old bid", stage: "Lost", contacts: ["c1"] }, { ...PURSUIT, id: "p4", title: "Other", contacts: [] }],
  partner: [PARTNER_FULL, { ...PARTNER2, name: "Riley <Org>", contact: "" }],
  contact: [{ ...CONTACT, name: "Riley <Example>", kind: "Partner", org: "Riley <Org>", owner: "JM", notes: "Prefers <email>.", createdAt: "2026-09-01T10:00:00Z", updatedAt: "2026-10-01T10:00:00Z", importBatchId: "b1" },
    { ...CONTACT, id: "c2", name: "Sam Sample", email: "", phone: "", role: "", org: "", createdBy: "u9" }],
  followup: [
    { id: "f1", text: "Done <call>", type: "Call", due: "2026-10-01", owner: "JM", contact: "c1", pursuit: "", done: true, doneOn: "2026-10-02", createdBy: "u1" },
    { id: "f2", text: "Send <page> limit", type: "Email", due: "2026-10-30", owner: "JM", contact: "c1", pursuit: "p1", done: false, createdBy: "u1" },
    { id: "f3", text: "Not this one", type: "Task", due: "2026-10-30", owner: "JM", contact: "c3", pursuit: "", done: false, createdBy: "u1" },
  ],
});

test("contact page: back to Contacts, escaped name, role · org, type tag, email and phone with copy buttons, Email/Call links and Edit + Delete-in-menu", () => {
  const w = wire("Admin", CDATA(), "#/contact/c1");
  const html = w.render("contact");
  assert.equal(w.A.views.contact.title, "Contact");
  assert.match(html, /^<div class="record-grid" data-kind="contact">[\s\S]*?<a class="rec-back" href="#\/contacts">/);
  assert.ok(html.includes('<h1 class="rec-name" id="rec-name">Riley &lt;Example&gt;</h1>') && html.includes('<p class="rec-sub">Contracting officer · Riley &lt;Org&gt;</p>'));
  assert.ok(!/<Example>|<Org>|<call>|<page>|<email>|<b>Support/.test(html), "no raw markup from record data");
  assert.equal(w.doc.title, "Riley <Example> · Phasewick");
  assert.ok(html.includes('<span class="tag neutral plain">Partner</span><span class="tag neutral plain" title="Added by CSV import">Imported</span>'));
  assert.match(html, /<p class="rec-ident"><svg data-i="mail"><\/svg><a href="mailto:riley@example\.test">riley@example\.test<\/a><button type="button" class="icon-btn sm bare" data-action="copy-value" data-copy="riley@example\.test" data-what="Email address" aria-label="Copy email address"/);
  assert.match(html, /<p class="rec-ident"><svg data-i="phone"><\/svg><a href="tel:5550100100">\(555\) 010-0100<\/a><button type="button" class="icon-btn sm bare" data-action="copy-value" data-copy="\(555\) 010-0100" data-what="Phone number"/);
  const row = /<div class="rec-actions" role="group" aria-label="Contact actions">[\s\S]*?<\/div><\/div><\/div>/.exec(html)?.[0] ?? "";
  assert.match(row, /^<div class="rec-actions" role="group" aria-label="Contact actions"><a class="rec-act" href="mailto:riley@example\.test">[\s\S]*?Email<\/span><\/a><a class="rec-act" href="tel:5550100100">[\s\S]*?Call<\/span><\/a><button type="button" class="rec-act" data-action="edit-contact" data-id="c1">/);
  assert.match(row, /data-action="delete-contact" data-id="c1">[\s\S]*?Delete contact<\/button>/);
  assert.ok(!/log-|data-action="(?:log|new)-/.test(row), "no logging actions");
  const bare = wire("Admin", CDATA(), "#/contact/c2").render("contact");
  assert.ok(!bare.includes("mailto:") && !bare.includes("tel:") && !bare.includes("rec-ident"), "no Email or Call without an address");
});

test("contact permissions: a Viewer keeps the mailto and tel links but gets no Edit or Delete, a disabled check button and the read-only note; Members only on their own", () => {
  const v = wire("Viewer", CDATA(), "#/contact/c1").render("contact");
  assert.ok(!MUTATE.test(v), "Viewer: no mutating controls");
  assert.ok(v.includes('<a class="rec-act" href="mailto:riley@example.test">') && v.includes("<span>Read-only for your role.</span>"));
  assert.match(v, /data-action="toggle-followup" data-id="f2" aria-pressed="false" aria-label="Mark done: Send &lt;page&gt; limit" disabled title="Read-only for your role"/);
  const other = wire("Member", CDATA(), "#/contact/c2").render("contact");
  assert.ok(!MUTATE.test(other) && other.includes("Members can edit only contacts they added."));
  const own = wire("Member", CDATA(), "#/contact/c1").render("contact");
  assert.ok(own.includes('data-action="edit-contact"') && own.includes('data-action="delete-contact"') && !own.includes('class="rec-note'));
});

test("contact about card and notes: Type, Owner, Added, Updated; overview: Linked pursuits table (open first) and Follow-ups with the existing check button", () => {
  const html = wire("Admin", CDATA(), "#/contact/c1").render("contact");
  const about = html.slice(html.indexOf('id="rec-about"'), html.indexOf('id="rec-notes"'));
  assert.deepEqual([...about.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]), ["Type", "Owner", "Added", "Updated"]);
  assert.ok(about.includes("Jordan Mills") && about.includes("Stamp 2026-09-01T10:00:00Z"));
  assert.ok(html.includes('<p class="notes">Prefers &lt;email&gt;.</p>'));
  const ov = html.slice(html.indexOf('id="rec-overview"'), html.indexOf('class="rec-right"'));
  assert.match(ov, /<span>Linked pursuits<\/span><\/button><\/h2><span class="sub">2 pursuits<\/span>/);
  assert.deepEqual([...ov.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map(m => m[1]), ["Pursuit", "Agency", "Due", "Match", "Stage"]);
  assert.ok(ov.indexOf('href="#/pursuit/p1"') < ov.indexOf('href="#/pursuit/p3"') && ov.includes('<tr class="closed"><td><a class="rec-link" href="#/pursuit/p3">Old bid</a>'));
  assert.ok(!ov.includes("#/pursuit/p4"));
  assert.match(ov, /<span>Follow-ups<\/span><\/button><\/h2><span class="sub">1 open follow-up<\/span>/);
  const fu = ov.slice(ov.indexOf('id="rec-fus"'));
  assert.ok(fu.indexOf("Send &lt;page&gt; limit") < fu.indexOf("Done &lt;call&gt;"), "open follow-ups first");
  assert.match(fu, /<button type="button" class="check-btn" data-action="toggle-followup" data-id="f2" aria-pressed="false" aria-label="Mark done: Send &lt;page&gt; limit">/);
  assert.match(fu, /<li class="done">\s*<button type="button" class="check-btn" data-action="toggle-followup" data-id="f1" aria-pressed="true"/);
  assert.ok(!fu.includes("Not this one"), "only this contact's follow-ups");
  assert.ok(!/<div class="line2">[^<]*Riley/.test(fu), "the contact's own name is not repeated on each row");
  assert.ok(fu.includes('data-action="open-pursuit" data-id="p1"'), "the pursuit link on a follow-up still opens the preview");
  const none = wire("Admin", CDATA(), "#/contact/c2").render("contact");
  assert.ok(none.includes("No follow-ups for this contact.") && none.includes("Not linked to any pursuit yet. Add the contact from a pursuit's edit form."));
});

test("contact right column: Linked partners (by main contact or organization), with counts; pursuits are listed once, in the overview table", () => {
  const html = wire("Admin", CDATA(), "#/contact/c1").render("contact");
  const right = html.slice(html.indexOf('class="rec-right"'));
  assert.match(right, /<span>Linked partners<\/span><\/button><\/h2><span class="sub">2 partners<\/span>/);
  assert.ok(right.includes('<a class="rec-link" href="#/partner/pa1">Northwind &lt;i&gt;Sample&lt;/i&gt; LLC</a>') && right.includes('<a class="rec-link" href="#/partner/pa2">Riley &lt;Org&gt;</a>'));
  assert.equal((html.match(/<span>Linked pursuits<\/span>/g) || []).length, 1);
  const none = wire("Admin", CDATA(), "#/contact/c2").render("contact");
  assert.ok(none.includes("No partner lists this contact.") && none.includes("Not linked to any pursuit yet."));
});

test("contact Activity tab exists only with viewActivity; the feed loads once, when the tab is first shown, and renders as the timeline", async () => {
  for (const role of ["Viewer", "Member"] as const) {
    const w = wire(role, CDATA(), "#/contact/c1");
    const html = w.render("contact");
    assert.ok(!html.includes('data-tab="activity"') && !html.includes("rec-activity") && !html.includes("Recent activity"), `${role}: no Activity tab`);
    assert.match(html, /data-tab="touchpoints"/, `${role}: the Touchpoints tab is shown to every role`);
    assert.deepEqual(w.calls, []);
  }
  const feed = [{ at: "2026-10-20T12:00:00.000Z", action: "edit", summary: "Edited <contact>", user_email: "ed@example.test" }, { at: "2026-09-02T09:00:00.000Z", action: "create", summary: "Created", user_email: "" }];
  const w = wire("Editor", CDATA(), "#/contact/c1", { feed });
  w.A.can = (perm: string) => perm !== "never";
  const list = new El("div", w.doc), box = new El("div", w.doc);
  const tabs = ["overview", "activity"].map(k => { const t = new El("button", w.doc); t.setAttribute("role", "tab"); t.setAttribute("id", `rec-tabs-${k}`); t.dataset.tab = k; t.parent = list; return t; });
  list.q['*[role="tab"]'] = tabs; w.el.q["#rec-tabs"] = list; w.el.q["#rec-act-feed"] = box;
  const html = w.render("contact");
  assert.match(html, /id="rec-tabs-activity" data-tab="activity" aria-selected="false"/);
  assert.ok(html.includes('<div id="rec-act-feed"><p class="muted small">Loading…</p></div>'));
  assert.deepEqual(w.calls, [], "nothing is fetched for the Overview");
  list.dispatchEvent(key("ArrowRight", tabs[0]));
  list.dispatchEvent(key("ArrowLeft", tabs[1])); list.dispatchEvent(key("ArrowRight", tabs[0]));
  await new Promise(r => setImmediate(r));
  assert.deepEqual(w.calls, ["GET /api/activity?entity=contact&entityId=c1&limit=10"], "the existing per-record feed, fetched once");
  assert.match(box.innerHTML, /^<div class="tl-wrap" id="rec-tl">/);
  assert.ok(box.innerHTML.includes("Edited &lt;contact&gt;") && box.innerHTML.includes('<div class="tl-by">ed@example.test</div>') && box.innerHTML.includes('<div class="tl-by">unknown</div>'));
  assert.ok(box.innerHTML.includes('<li class="tl-item tl-edit">') && box.innerHTML.includes('<li class="tl-item tl-create">'));
  assert.ok(box.innerHTML.indexOf("October 2026") < box.innerHTML.indexOf("September 2026"));

  const again = wire("Editor", CDATA(), "#/contact/c1", { fail: true });
  again.A.can = () => true;
  const box2 = new El("div", again.doc); again.el.q["#rec-act-feed"] = box2;
  again.api.recTab["contact:c1"] = "activity";
  again.render("contact");
  await new Promise(r => setImmediate(r));
  assert.equal(again.calls.length, 1, "a remembered Activity tab loads right away");
  assert.equal(box2.innerHTML, '<p class="small err-text">No &lt;access&gt;</p>');
  const empty = wire("Admin", CDATA(), "#/contact/c1", { feed: [] });
  empty.A.can = () => true;
  const box3 = new El("div", empty.doc); empty.el.q["#rec-act-feed"] = box3; empty.api.recTab["contact:c1"] = "activity";
  empty.render("contact");
  await new Promise(r => setImmediate(r));
  assert.match(box3.innerHTML, /No changes recorded for this contact yet\./);
});

test("contact not found, and every record link now points at a record page", () => {
  const html = wire("Admin", CDATA(), "#/contact/zz").render("contact");
  assert.ok(html.includes("<h1>Contact not found</h1>") && html.includes('href="#/contacts"') && !html.includes("record-grid"));
  const p = wire("Admin", DATA()).render();
  assert.ok(p.includes('<a class="rec-link" href="#/contact/c1">Riley Example</a>'), "pursuit Contacts card");
  const pa = wire("Admin", PDATA(), "#/partner/pa1").render("partner");
  assert.ok(pa.includes('<a class="rec-link" href="#/contact/c1">Riley Example</a>'), "partner Main contact");
  assert.match(block, /const recLink = \(kind, id, label\) => `<a class="rec-link" href="\$\{esc\(recordHref\(kind, id\)\)\}">\$\{esc\(label\)\}<\/a>`;/);
});

// ================= ui-kit pieces the record pages use =================
test("ui.props: label above value; 'Not set' only for editable roles; copy button carries the escaped plain value", () => {
  const { ui } = loadKit();
  const items = [{ label: "UEI", html: "AB&lt;1", copy: "AB<1" }, { label: "Vehicles", html: "" }];
  const edit = ui.props(items, { editable: true });
  assert.match(edit, /^<dl class="prop-list"><div class="prop"><dt>UEI<\/dt><dd><span class="prop-v">AB&lt;1<\/span><button type="button" class="icon-btn sm bare prop-copy" data-action="copy-value" data-copy="AB&lt;1" data-what="UEI" aria-label="Copy uei" title="Copy">/);
  assert.ok(edit.includes('<dt>Vehicles</dt><dd><span class="not-set">Not set</span></dd>'));
  const ro = ui.props(items, {});
  assert.ok(ro.includes("<dt>UEI</dt>") && !ro.includes("Vehicles") && !ro.includes("Not set"));
  assert.match(ui.props([{ label: "X", html: "" }], { empty: "Nothing <here>" }), /<p class="muted small">Nothing &lt;here&gt;<\/p>/);
});

test("timeline Expand all / Collapse all: one button with aria-expanded and aria-controls flips the list between one line and full text", () => {
  const h = loadKit();
  const html = h.ui.timeline([{ date: "2026-10-01", text: "A" }], { id: "tl" });
  assert.match(html, /<div class="tl-wrap" id="tl"><div class="tl-toolbar"><button type="button" class="btn ghost sm tl-toggle" data-tl-toggle aria-expanded="false" aria-controls="tl-list"><svg data-i="chevronDown"><\/svg><span>Expand all<\/span><\/button><\/div><div class="tl-list is-collapsed" id="tl-list">/);
  assert.match(h.ui.timeline([], { id: "tl", empty: "No history yet." }), /^<p class="muted small tl-empty">No history yet\.<\/p>$/, "no toggle without entries");
  const root = new El("div", h.doc), btn = new El("button", h.doc), lbl = new El("span", h.doc), list = new El("div", h.doc);
  btn.setAttribute("data-tl-toggle", ""); btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", "tl-list"); btn.parent = root; btn.q.span = lbl;
  list.classes.add("is-collapsed"); h.doc.byId["tl-list"] = list;
  h.ui.bindTimeline(root);
  root.dispatchEvent({ type: "click", target: btn });
  assert.equal(btn.attrs["aria-expanded"], "true"); assert.equal(lbl.textContent, "Collapse all"); assert.ok(!list.classes.has("is-collapsed"));
  root.dispatchEvent({ type: "click", target: btn });
  assert.equal(btn.attrs["aria-expanded"], "false"); assert.equal(lbl.textContent, "Expand all"); assert.ok(list.classes.has("is-collapsed"));
});

// ================= wiring, CSS and source checks =================
test("source: record pages use only existing actions, read cached data, and wire cards, timeline, tabs and the overflow menu", () => {
  const pursuitView = block.slice(block.indexOf("A.views.pursuit = {"));
  assert.ok(!/A\.api\(|fetch\(|XMLHttpRequest/.test(block.slice(0, block.indexOf("A.views.pursuit = {")) + pursuitView.slice(0, pursuitView.indexOf("\n  };\n"))), "shared helpers and the pursuit page make no API calls");
  for (const n of ['A.ui.bindCards(el);', 'A.ui.bindTimeline(el);', 'A.ui.bindTabs(list,', 'bindMenu(more, $("#rec-more-menu", el))']) assert.ok(block.includes(n), n);
  for (const n of ['canEdit ? recAct("edit-pursuit"', 'canEdit ? recAct("move-pursuit"', 'recAiMenuBtn(p.id)', 'canDel ? recDelete("delete-pursuit"']) assert.ok(block.includes(n), n);
  assert.match(block, /const canEdit = A\.can\("edit", p\), canDel = A\.can\("delete", p\);/);
  // the AI action refreshes the record page's host when the button is the action-row one
  assert.match(client, /const host = inHost \|\| \$\$\("\.ai-sugg-host"\)\.find\(h => h\.dataset\.id === id\);/);
  for (const k of ["pursuit", "partner", "contact"]) assert.ok(client.includes(`A.views.${k} = {`), k);
  assert.ok(!/const (?:pursuit|partner|contact)Modal|MODALS|modal-detail|contact-record/.test(client), "the detail modals are gone; Edit, Move and Delete dialogs stay");
  for (const n of ["const pursuitForm = rec =>", "const partnerForm = rec =>", "const contactForm = rec =>", 'actions["move-pursuit"]', 'actions["delete-pursuit"]', 'actions["delete-partner"]', 'actions["delete-contact"]']) assert.ok(client.includes(n), n);
  assert.match(client, /function bindMenu\(btn, menu\) \{\n    for \(let i = menus\.length - 1; i >= 0; i--\) if \(!menus\[i\]\.btn\.isConnected\) menus\.splice\(i, 1\);/, "menus from earlier renders are dropped");
});

test("record layout CSS: two columns (main + 360px right rail), a narrower rail under 1180px, single column under 900px; collapsible and timeline styles", () => {
  assert.match(css, /\.record-grid \{ display: grid; grid-template-columns: minmax\(0, 1fr\) 360px; grid-template-rows: auto 1fr; grid-template-areas: "left rail" "main rail"; gap: var\(--sp-6\); align-items: start; \}/);
  assert.match(css, /\.record-grid > \.rec-right \{ grid-area: rail; \}/);
  assert.match(css, /@media \(max-width: 1180px\) \{ \.record-grid \{ grid-template-columns: minmax\(0, 1fr\) 300px; gap: var\(--sp-4\); \} \}/);
  assert.match(css, /@media \(max-width: 900px\) \{\n  \.record-grid \{ grid-template-columns: minmax\(0, 1fr\); grid-template-rows: none; grid-template-areas: "left" "main" "rail"; \}/);
  assert.match(css, /\.ui-card \.card-toggle\[aria-expanded="false"\] \.i \{ transform: rotate\(-90deg\); \}/);
  assert.match(css, /\.tl-list\.is-collapsed \.tl-text \{[^}]*-webkit-line-clamp: 1/);
  assert.match(css, /\.not-set \{ color: var\(--faint\); font-style: italic; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\*, \*::before, \*::after \{ transition: none !important; animation: none !important;/, "chevron turns respect reduced motion");
});

test("deleting from a record page returns to that list (pursuit to Pipeline, partner to Partners, contact to Contacts)", () => {
  assert.match(client, /const leaveRecord = \(kind, id, route\) => \{[\s\S]*?location\.hash = `#\/\$\{route\}`;/);
  for (const [kind, route, api] of [["pursuit", "pipeline", "pursuits"], ["partner", "partners", "partners"], ["contact", "contacts", "contacts"]]) {
    // Batch 2 G11: the delete is held behind an Undo toast (deleteLater); leaving the record page still happens at once.
    assert.ok(client.includes(`deleteLater({ kind: "${kind}", id, url: \`/api/${api}/\${id}\``) && client.includes(`then: () => leaveRecord("${kind}", id, "${route}")`), kind);
  }
});
