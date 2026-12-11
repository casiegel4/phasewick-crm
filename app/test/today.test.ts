// Batch 3: Today on Chat Home (public/today.js + the mount in chat-home.js). The real core.js, calendar.js, respond.js,
// followups.js, today.js (and chat-home.js for the home view) run in a node vm against the fake DOM in fake-dom.ts, so
// "due" is the pages' own rule: your follow-ups due today or overdue, Respond-by overdue or due within 24 hours, proposal
// dues today or overdue and Q&A cutoffs today. Items not due are left out, rows open the existing record, the chat
// composer is still there, the empty state is calm and keeps Add, and text is escaped. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { El, FakeDocument, FakeEvent, Target, dispatch, flush } from "./fake-dom.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const HOSTILE = '<img src=x onerror="alert(1)">';

interface RigOpts { db?: (A: any) => Record<string, unknown>; create?: boolean; chatHome?: boolean; store?: Record<string, string> }
function rig(o: RigOpts = {}) {
  const doc = new FakeDocument();
  doc.body.innerHTML = `<div id="shell"><nav id="rail"><div id="nav"></div><div class="rail-foot"></div></nav>` +
    `<div class="main"><div id="qc-wrap"></div><main id="view"></main></div></div>` +
    `<button id="rail-toggle"></button><div id="scrim" hidden></div>` +
    `<header class="topbar"><form id="top-search"><input id="top-search-q"></form></header><div id="live"></div>`;
  const store = o.store || {};
  const location = { hash: "#/" };
  const win: any = new Target();
  doc.defaultView = win;
  Object.assign(win, {
    document: doc, location, console, URLSearchParams, setTimeout, clearTimeout, setImmediate, performance,
    setInterval: () => 0, clearInterval() {}, requestAnimationFrame: (fn: (t: number) => void) => setImmediate(() => fn(0)),
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } },
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    innerWidth: 1280, innerHeight: 800, CSS: { escape: (s: string) => s }
  });
  win.window = win;
  vm.createContext(win);
  const run = (f: string) => vm.runInContext(read(f), win, { filename: f });
  run("core.js");
  const A = win.App;
  // What client.js provides before the other scripts load.
  Object.assign(A, {
    views: {}, actions: {}, ui: { myTeamId: () => "" }, listMatch: {},
    user: { id: 1, name: "Pat Example", role: "Admin" }, caps: { create: o.create !== false, read: true },
    OPEN: ["Capture", "Submitted"], CLOSED: ["Won", "Lost"], RESPONDED: ["Submitted"],
    route: () => "home", render() {}
  });
  run("respond.js");
  run("followups.js");
  run("calendar.js");
  run("today.js");
  A.db = Object.assign({ chatHome: o.chatHome !== false, followups: [], responses: [], pursuits: [], ai: { enabled: true } }, o.db ? o.db(A) : {});
  const ran: string[] = [];
  for (const k of ["rb-draft", "fu-new", "rb-new"]) A.actions[k] = (id?: string) => ran.push(`${k}:${id ?? ""}`);
  // client.js's document-level data-action dispatcher, as in the app.
  doc.addEventListener("click", (e: any) => {
    const el = e.target.closest("[data-action]");
    if (el && Object.prototype.hasOwnProperty.call(A.actions, el.dataset.action)) { e.preventDefault(); A.actions[el.dataset.action](el.dataset.id, el); }
  });
  const $ = (s: string) => doc.querySelector(s) as El;
  return { doc, A, win, store, ran, location, $, run };
}
type Rig = ReturnType<typeof rig>;

// Follow-ups, Respond-by and pursuits around "now": due and not due, mine and not mine, open and closed.
const sample = (A: any) => ({
  followups: [
    { id: "f1", text: "Call the fictional CO", due: A.dayOffset(-2), done: false, ownerUser: 1, pursuit: "o1" },
    { id: "f2", text: "Send capability sheet", due: A.TODAY, done: false, ownerUser: 1, partner: "p1" },
    { id: "f3", text: "Tomorrow's task", due: A.dayOffset(1), done: false, ownerUser: 1, contact: "c1" },
    { id: "f4", text: "Already done", due: A.dayOffset(-1), done: true, ownerUser: 1, pursuit: "o1" },
    { id: "f5", text: "Someone else's", due: A.TODAY, done: false, ownerUser: 2, pursuit: "o1" },
    { id: "f6", text: `Escape ${HOSTILE} me`, due: A.TODAY, done: false, ownerUser: 1 }
  ],
  responses: [
    { id: "r1", title: "Late RFI reply", kind: "RFI", status: "Drafting", due: A.hourOffset(-3) },
    { id: "r2", title: "Sources sought due soon", kind: "Sources sought", status: "New", due: A.hourOffset(5) },
    { id: "r3", title: "Later solicitation", kind: "Solicitation", status: "New", due: A.hourOffset(72) },
    { id: "r4", title: "Sent already", kind: "RFI", status: "Sent", due: A.hourOffset(-5) }
  ],
  pursuits: [
    { id: "o1", title: "Proposal due today", stage: "Capture", due: A.TODAY },
    { id: "o2", title: "Proposal overdue", stage: "Capture", due: A.dayOffset(-3) },
    { id: "o3", title: "Submitted, past due", stage: "Submitted", due: A.dayOffset(-3) },
    { id: "o4", title: "Q&A closes today", stage: "Capture", qaCutoff: A.TODAY },
    { id: "o5", title: "Q&A already passed", stage: "Capture", qaCutoff: A.dayOffset(-2) },
    { id: "o6", title: "Proposal next week", stage: "Capture", due: A.dayOffset(4) }
  ]
});
// Array.from: the list comes from the vm realm, and deepStrictEqual compares prototypes.
const keys = (list: any[]) => Array.from(list, i => `${i.kind}:${i.id}`);
function mount(r: Rig) {
  const box = r.doc.createElement("div");
  r.doc.body.appendChild(box);
  return r.A.today.mount(box) as El;
}

test("Today merges due follow-ups, Respond-by and calendar items, overdue first, and leaves out what is not due", () => {
  const r = rig({ db: sample });
  const list = r.A.today.items();
  const got = keys(list);
  for (const k of ["followup:f1", "followup:f2", "followup:f6", "response:r1", "response:r2", "proposal_due:o1", "proposal_due:o2", "qa_cutoff:o4"]) assert.ok(got.includes(k), k);
  for (const k of ["followup:f3", "followup:f4", "followup:f5", "response:r3", "response:r4", "proposal_due:o3", "qa_cutoff:o5", "proposal_due:o6"]) assert.ok(!got.includes(k), `${k} is not due`);
  assert.equal(got.length, 8);
  const firstOnTime = list.findIndex((i: any) => !i.overdue);
  assert.ok(firstOnTime > 0 && list.slice(firstOnTime).every((i: any) => !i.overdue), "overdue rows come first");
  assert.deepEqual(keys(list.slice(0, firstOnTime)).sort(), ["followup:f1", "proposal_due:o2", "response:r1"]);
  // Same rules as the pages: Respond-by "soon" is the nav badge's < 24 h, follow-ups are the Mine rule.
  assert.equal(r.A.respondUrgent(), 2);
  assert.equal(r.A.fuIsMine(r.A.db.followups[4]), false);
});

test("rows open the existing record: follow-ups link to their record, calendar items to the pursuit, Respond-by opens its draft", () => {
  const r = rig({ db: sample });
  const sec = mount(r);
  const href = (text: string) => sec.querySelectorAll("a.today-open").find(a => a.textContent.includes(text))?.getAttribute("href");
  assert.equal(href("Call the fictional CO"), "#/pursuit/o1");
  assert.equal(href("Send capability sheet"), "#/partner/p1");
  assert.equal(href("Escape"), "#/followups", "an unlinked follow-up opens the Follow-ups page");
  assert.equal(href("Proposal overdue"), "#/pursuit/o2");
  assert.equal(href("Q&A closes today"), "#/pursuit/o4");
  const rb = sec.querySelectorAll("button.today-open").find(b => b.textContent.includes("Late RFI reply"))!;
  assert.equal(rb.dataset.action, "rb-draft");
  assert.equal(rb.dataset.id, "r1");
  rb.click();
  assert.deepEqual(r.ran, ["rb-draft:r1"], "the existing Respond-by draft dialog opens");
  // Overdue is said in words, not only in color.
  const late = sec.querySelectorAll(".today-item.overdue");
  assert.equal(late.length, 3);
  assert.ok(late.every(li => /Overdue/.test(li.querySelector(".today-when")!.textContent)));
  assert.match(sec.querySelector(".today-count")!.textContent, /^8 items, 3 overdue$/);
});

test("Today escapes titles", () => {
  const r = rig({ db: A => ({ ...sample(A), pursuits: [{ id: "o9", title: `Pursuit ${HOSTILE}`, stage: "Capture", due: A.TODAY }] }) });
  const sec = mount(r);
  assert.equal(sec.querySelector("img"), null);
  assert.ok(sec.textContent.includes(`Escape ${HOSTILE} me`));
  assert.ok(sec.textContent.includes(`Pursuit ${HOSTILE}`));
  assert.ok(sec.innerHTML.includes("&lt;img"));
});

test("collapse is remembered per user in this browser; more than six rows fold behind Show more", () => {
  const store: Record<string, string> = {};
  const r = rig({ db: sample, store });
  const sec = mount(r);
  const toggle = sec.querySelector(".today-toggle")!;
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(toggle.getAttribute("aria-controls"), "today-body");
  assert.equal(sec.getAttribute("aria-labelledby"), "today-h");
  assert.equal(sec.querySelectorAll(".today-item").filter(li => li.hidden).length, 2, "8 due, 6 shown");
  const more = sec.querySelector(".today-more")!;
  assert.equal(more.textContent, "Show 2 more");
  more.click();
  assert.equal(sec.querySelectorAll(".today-item").filter(li => li.hidden).length, 0);
  assert.equal(sec.querySelector(".today-more"), null);
  assert.ok(r.doc.activeElement.classList.contains("today-open"), "focus moves to the first newly shown row");

  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(sec.querySelector(".today-body")!.hidden, true);
  assert.equal(store["bd-today-collapsed:1"], "1");
  const again = mount(rig({ db: sample, store }));
  assert.equal(again.querySelector(".today-body")!.hidden, true, "still collapsed on the next visit");
  const other = rig({ db: sample, store });
  other.A.user = { id: 2, name: "Lee Example", role: "Admin" };
  assert.equal(mount(other).querySelector(".today-body")!.hidden, false, "another user's choice is separate");
  again.querySelector(".today-toggle")!.click();
  assert.equal(store["bd-today-collapsed:1"], undefined, "opening it again forgets the collapsed choice");
});

test("empty state is calm and keeps Add a follow-up / Respond-by for people who can create", () => {
  const r = rig();
  const sec = mount(r);
  assert.equal(sec.querySelector(".today-list"), null);
  assert.match(sec.querySelector(".today-empty")!.textContent, /Nothing due today\. You're all caught up\./);
  assert.doesNotMatch(sec.textContent, /overdue|warning|!/i);
  assert.equal(sec.querySelector(".today-count"), null);
  sec.querySelector('[data-action="fu-new"]')!.click();
  sec.querySelector('[data-action="rb-new"]')!.click();
  assert.deepEqual(r.ran, ["fu-new:", "rb-new:"], "the existing New dialogs open");
  for (const h of ["#/followups", "#/respond", "#/calendar"]) assert.ok(sec.querySelector(`.today-links a[href="${h}"]`), h);
  const viewer = mount(rig({ create: false }));
  assert.equal(viewer.querySelector("[data-action]"), null, "no Add buttons without the create permission");
  assert.match(viewer.textContent, /Nothing due today/);
});

// ---------- Chat Home: Today sits above the composer; the chat stays the landing experience ----------
function chatHome(o: RigOpts = {}) {
  const r = rig(o);
  r.A.api = async (method: string, url: string) => {
    if (method === "GET" && url.startsWith("/api/chats?")) return { chats: [], total: 0 };
    if (method === "GET" && url === "/api/chats/usage") return { used: 0, cap: 150 };
    if (method === "GET" && url === "/api/me/prefs") return { theme: "light" };
    return {};
  };
  r.run("chat-home.js");
  return r;
}

test("Chat Home: Today renders between the greeting and the composer; composer, chips and focus are unchanged", async () => {
  const r = chatHome({ db: sample });
  const view = r.$("#view");
  r.A.views.home.render(view);
  await flush();
  const home = view.querySelector(".ch-home")!;
  const kids = home.children.map(c => c.className.split(" ")[0]);
  assert.deepEqual(kids, ["ch-greeting", "today", "ch-composer", "ch-chip-row"]);
  const ta = home.querySelector(".ch-composer-input")!;
  assert.ok(ta, "the chat composer is still the home");
  assert.equal(r.doc.activeElement, ta, "the composer still takes focus on arrival");
  assert.equal(ta.hasAttribute("data-cmdk-ok"), true, "Cmd/Ctrl+K may open from the empty landing composer");
  assert.equal(home.querySelectorAll(".today-item").length, 8);
  assert.equal(r.A.views.home.title, "Chat Home");

  // A Today failure never takes the chat down.
  r.A.today.mount = () => { throw new Error("boom"); };
  r.A.views.home.render(view);
  assert.ok(view.querySelector(".ch-composer-input"));
  assert.equal(view.querySelector(".today"), null);
});

test("Chat Home: an empty Today still shows the composer below it", () => {
  const r = chatHome();
  const view = r.$("#view");
  r.A.views.home.render(view);
  assert.ok(view.querySelector(".today .today-empty"));
  assert.ok(view.querySelector(".ch-composer-input"));
  dispatch(view.querySelector(".today-toggle")!, new FakeEvent("click"));
  assert.equal(view.querySelector(".today-body")!.hidden, true);
  assert.ok(view.querySelector(".ch-composer-input"), "collapsing Today leaves the chat alone");
});

test("static: today.js loads on every install before command-bar.js; styles are Chat Home scoped and use tokens", () => {
  const index = read("index.html");
  const at = (f: string) => index.indexOf(`<script src="/${f}"></script>`);
  for (const f of ["respond.js", "followups.js", "calendar.js", "clients.js"]) assert.ok(at(f) >= 0 && at(f) < at("today.js"), f);
  assert.ok(at("today.js") < at("command-bar.js"));
  const js = read("today.js");
  assert.doesNotMatch(js, /A\.api\(|fetch\(/, "no new server list API: bootstrap data only");
  const css = read("chat-home.css");
  const block = css.slice(css.indexOf("Batch 3: Today on Chat Home"), css.indexOf("/* ---------- R5 ---------- */"));
  assert.ok(block.length > 500);
  for (const line of block.split("\n")) {
    if (/^\s*[^\s/@}][^{]*\{/.test(line)) assert.match(line, /body\.chat-shell/, line);
  }
  assert.doesNotMatch(block, /#[0-9a-f]{3,6}\b/i, "colors come from tokens");
  assert.match(block, /\.today-when\.is-late \{ color: var\(--bad\);/);
});
