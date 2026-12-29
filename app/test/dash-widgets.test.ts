// Dashboard widgets (public/dash-widgets.js): the real core.js, charts.js, ui-kit.js, respond.js, followups.js, calendar.js,
// today.js, home.js and dash-widgets.js run in a node vm against the fake DOM. Checks the catalog and ready-made
// dashboards against the layout rules, that every widget draws and escapes text, that filters reach every count, that
// unvalued pursuits never count as money, custom grouping, and the history's first day, 90 days and 403. Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { FakeDocument, Target, flush } from "./fake-dom.js";

const read = (f: string) => fs.readFileSync(path.join(APP_ROOT, "public", f), "utf8");
const HOSTILE = '<img src=x onerror="alert(1)">';
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const TYPES = ["numbers", "kpi-open", "kpi-value", "kpi-weighted", "kpi-due30", "kpi-urgent", "kpi-followups", "kpi-winrate", "kpi-avgmatch",
  "funnel", "value-quarter", "value-fy", "due-weeks", "agency-bars", "role-share", "added-closed", "history", "today", "best", "largest", "activity",
  "next-weeks", "by-owner", "by-client", "roadmap", "agreements", "weighted-hero", "contracts-ending"];

function rig(o: { caps?: Record<string, boolean>; api?: (url: string) => unknown; title?: string } = {}) {
  const doc = new FakeDocument();
  doc.body.innerHTML = `<main id="view"></main><div id="live"></div>`;
  const win: any = new Target();
  doc.defaultView = win;
  Object.assign(win, {
    document: doc, location: { hash: "#/" }, console, URLSearchParams, setTimeout, clearTimeout, setImmediate, performance,
    setInterval: () => 0, clearInterval() {}, requestAnimationFrame: (fn: (t: number) => void) => setImmediate(() => fn(0)),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    innerWidth: 1280, innerHeight: 800, CSS: { escape: (s: string) => s }
  });
  win.window = win;
  vm.createContext(win);
  const run = (f: string) => vm.runInContext(read(f), win, { filename: f });
  run("core.js");
  const A = win.App;
  const caps: Record<string, boolean> = { read: true, create: true, viewTeam: true, ...o.caps };
  Object.assign(A, {
    views: {}, actions: {}, ui: { myTeamId: () => "" }, listMatch: {}, user: { id: 1, name: "Pat Example", role: "Admin" }, caps,
    can: (c: string) => !!caps[c],
    OPEN: ["Identified", "Capture", "Submitted"], CLOSED: ["Won", "Lost", "No-bid"], RESPONDED: ["Submitted"], route: () => "home", render() {}
  });
  for (const f of ["charts.js", "ui-kit.js", "respond.js", "followups.js", "calendar.js", "today.js", "home.js", "dash-widgets.js"]) run(f);
  const calls: string[] = [];
  A.api = async (_m: string, url: string) => { calls.push(url); return o.api ? o.api(url) : {}; };
  const T = A.TODAY, day = (n: number) => A.addDays(T, n);
  const p = (id: string, x: Record<string, unknown>) => ({ id, title: `Pursuit ${id}`, agency: "Example Agency", role: "Prime", owner: "t1", stage: "Capture", score: { total: 80 }, probability: { pwin: 50, pgo: 50 }, ...x });
  const val = (v: number, weighted: number) => ({ valuation: { value: v, placeholder: false }, weightedValue: weighted });
  A.db = {
    team: [{ id: "t1", name: "Avery Sample" }, { id: "t2", name: "Riley Sample" }], clientsEnabled: true, clients: [{ id: 7, name: "Demo Client" }],
    pursuits: [
      p("a", { title: o.title || "Pursuit a", ...val(4e6, 1e6), due: day(3), awardDate: day(20), created: T }),
      p("b", { ...val(2e6, 1.5e6), role: "Sub", owner: "t2", stage: "Identified", agency: o.title || "Other Agency", due: day(20), awardDate: day(500), client_id: 7, client_name: o.title || "Demo Client" }),
      p("c", { valuation: { value: 1, placeholder: true }, weightedValue: 0.25, stage: "Submitted", due: day(-4) }),
      p("d", { stage: "Won", closed: day(-10) }), p("e", { stage: "Lost", closed: day(-20), owner: "t2", role: "Sub" }),
      p("f", { stage: "Lost", closed: day(-400) }), p("g", { ...val(9e9, 9e9), archivedAt: T })
    ],
    followups: [{ id: "f1", text: "x", due: day(-1), done: false, owner: "t1", pursuit: "a" }, { id: "f2", text: "y", due: day(5), done: false, owner: "t2", pursuit: "b" }],
    responses: [{ id: "r1", title: "z", status: "New", due: A.hourOffset(-3), owner: "t2", pursuit: "b" }],
    partners: [{ id: "p1", name: o.title || "Example Partner", taExpires: day(20), ndaExpires: day(-5) }],
    contracts: [{ id: "k1", pursuit: "d", number: "EX-1", status: "Active", popEnd: day(90) }]
  };
  const mounted = async (w: any, f = {}) => {
    const el = doc.createElement("div"), ctx = A.dashWidgets.context(f);
    el.innerHTML = A.dashWidgets.html(w, ctx);
    await A.dashWidgets.mount(el, w, ctx);
    await flush();
    return el.innerHTML as string;
  };
  return { A, D: A.dashWidgets, calls, mounted, day };
}
const draw = (r: ReturnType<typeof rig>, type: string, f = {}, opts?: object) => r.D.html({ id: "w", type, w: 12, ...(opts ? { opts } : {}) }, r.D.context(f)) as string;

test("catalog holds every widget type and the ready-made dashboards follow the layout rules", () => {
  const { D } = rig();
  assert.deepEqual(Object.keys(D.CATALOG).sort(), [...TYPES].sort());
  for (const c of Object.values(D.CATALOG) as any[]) {
    assert.ok(D.GROUPS.includes(c.group) && c.label && c.desc && c.w >= c.min, c.type);
    assert.doesNotMatch(c.label + c.desc, /—/);
  }
  assert.equal(D.minWidth({ type: "numbers" }), 12);
  assert.equal(D.minWidth({ type: "roadmap" }), 8);
  assert.equal(D.minWidth({ type: "custom", opts: { as: "number" } }), 3);
  assert.equal(D.minWidth({ type: "custom", opts: { as: "bars" } }), 6);
  for (const t of Object.values(D.TEMPLATES) as any[]) {
    const ws = t.layout.widgets;
    assert.equal(new Set(ws.map((w: any) => w.id)).size, ws.length);
    for (const w of ws) assert.ok([3, 4, 6, 8, 12].includes(w.w) && w.w >= D.minWidth(w) && D.CATALOG[w.type], `${t.key} ${w.type}`);
  }
  const today = D.TEMPLATES.today.layout.widgets.map((w: any) => w.type);
  for (const t of ["numbers", "today", "funnel", "next-weeks", "best", "value-fy", "activity"]) assert.ok(today.includes(t), t);
});

test("every widget draws, and hostile names stay text", async () => {
  const item = { id: 1, platform: HOSTILE, startDate: "", endDate: "", status: HOSTILE, cocom: HOSTILE };
  const r = rig({ title: HOSTILE, api: url => url.includes("roadmap") ? { items: [item] } : url.includes("dashboard") ? { recentActivity: { items: [{ id: 1, summary: HOSTILE, at: "2026-01-01T00:00:00Z", user_name: HOSTILE }] } } : { days: [] } });
  item.startDate = r.day(-5); item.endDate = r.day(60);
  const ws = TYPES.map(type => ({ id: "w", type, w: 12 } as any));
  for (const as of ["number", "bars", "columns", "table", "groups"]) for (const split of ["agency", "owner", "stage", "quarter", "role", "none"]) ws.push({ id: "w", type: "custom", w: 6, opts: { title: HOSTILE, show: "value", split, as, only: "all" } });
  for (const w of ws) {
    const out = await r.mounted(w);
    assert.ok(out.length > 80, w.type);
    assert.doesNotMatch(out, /<img/i, `${w.type} ${JSON.stringify(w.opts)}`);
    if (w.type !== "contracts-ending") assert.doesNotMatch(out, /could not load/i, w.type);
  }
  assert.match(draw(r, "nope"), /not available/);
  assert.match(draw(r, "constructor"), /not available/);
});

test("filters reach counts, money, win rate and linked records", () => {
  const r = rig();
  const v = (type: string, f = {}) => text(draw(r, type, f));
  assert.match(v("kpi-open"), /Open pursuits 3 2 prime, 1 sub/);
  assert.match(v("kpi-open", { owner: "t2" }), /Open pursuits 1 0 prime, 1 sub/);
  assert.match(v("kpi-value"), /\$6M 1 not valued/);
  assert.match(v("kpi-value", { role: "Sub" }), /\$2M/);
  assert.match(v("kpi-weighted"), /\$2\.5M/);
  assert.match(v("kpi-winrate"), /50% 1 won, 1 lost/);
  assert.match(v("kpi-winrate", { role: "Prime" }), /100% 1 won, 0 lost/);
  // a period is about award dates to come, so it leaves the win rate alone
  assert.match(v("kpi-winrate", { period: "90d" }), /50%/);
  assert.match(v("kpi-open", { period: "90d" }), /Open pursuits 1 /);
  assert.match(v("kpi-open", { client: "7" }), /Open pursuits 1 /);
  assert.match(v("kpi-due30"), /Due in 30 days 2 1 in the next 7 days/);
  assert.match(v("kpi-followups"), /Overdue follow-ups 1 2 open/);
  assert.match(v("kpi-followups", { owner: "t2" }), /Overdue follow-ups 0 1 open/);
  assert.match(v("kpi-urgent", { role: "Prime" }), /Urgent replies 0 0 open/);
  assert.match(v("kpi-urgent"), /Urgent replies 1 1 open/);
  const board = v("next-weeks", { owner: "t2" });
  assert.match(board, /Pursuit b/);
  assert.doesNotMatch(board, /Pursuit a/);
  assert.equal(r.A.db.pursuits.length, 7, "the board's filtered list is put back");
});

test("custom grouping: totals, unvalued pursuits, order, Prime or Sub only", () => {
  const { D } = rig(), ctx = D.context({});
  const d = D.custom({ show: "value", split: "stage", only: "all" }, ctx);
  assert.deepEqual(plain(d.rows.map((x: any) => [x.label, x.value, x.count])), [["Identified", 2e6, 1], ["Capture", 4e6, 1], ["Submitted", 0, 1]]);
  assert.equal(d.total, 6e6);
  assert.equal(d.notValued, 1);
  assert.equal(d.format(d.total), "$6M");
  assert.deepEqual(plain(D.custom({ show: "weighted", split: "owner" }, ctx).rows.map((x: any) => [x.label, x.value])), [["Riley Sample", 1.5e6], ["Avery Sample", 1e6]]);
  assert.equal(D.custom({ show: "count", split: "none", only: "prime" }, ctx).total, 2);
  // Items inside a weighted group show weighted value, so they add up to the group's figure.
  const g = text(D.html({ type: "custom", opts: { title: "G", show: "weighted", split: "role", as: "groups" } }, ctx));
  assert.match(g, /Pursuit a Capture \$1M/);
  assert.match(text(D.html({ type: "custom", opts: { title: "N", show: "value", split: "none", as: "number" } }, ctx)), /\$6M Total value, 1 not valued/);
});

test("history: first day, 90 days, role filter, team access off and 403", async () => {
  let n = 1, api: (u: string) => unknown = () => ({});
  const r = rig({ api: u => api(u) });
  api = () => { const days = Array.from({ length: n }, (_, i) => ({ day: r.day(i - n + 1), groups: [{ stage: "Capture", role: "Prime", count: 2, value: 4e6, weighted: 1e6 }, { stage: "Capture", role: "Sub", count: 1, value: 2e6, weighted: 1e6 }] })); return { since: days[0].day, days }; };
  const w = { id: "h", type: "history", w: 12 };
  const one = await r.mounted(w);
  assert.match(text(one), new RegExp(`Recording started ${r.A.fmtDate(r.A.TODAY, { year: undefined })}\\. The line grows each day\\.`));
  assert.match(text(one), /Total value, \$6M now/);
  assert.doesNotMatch(one, /<polyline|NaN|Infinity/);
  assert.equal(r.calls.at(-1), "/api/pipeline-history?days=90");
  assert.match(text(await r.mounted(w, { role: "Sub" })), /Total value, \$2M now/);
  n = 90;
  const many = await r.mounted({ ...w, opts: { days: 365 } });
  assert.equal(r.calls.at(-1), "/api/pipeline-history?days=365");
  assert.equal(many.match(/<polyline/g)?.length, 2);
  assert.doesNotMatch(many, /Recording started|NaN/);
  api = () => { throw Object.assign(new Error("no"), { status: 403 }); };
  assert.match(text(await r.mounted(w)), /Your role shows only your own pursuits/);
  api = () => { throw new Error("offline"); };
  assert.match(text(await r.mounted(w)), /This could not load/);
  const off = rig({ caps: { viewTeam: false } });
  assert.match(text(await off.mounted(w)), /Your role shows only your own pursuits/);
  assert.equal(off.calls.length, 0, "no request the server would refuse");
});

test("no pursuits: every widget still draws without broken numbers", async () => {
  const r = rig();
  r.A.db = { ...r.A.db, pursuits: [], followups: [], responses: [], partners: [], contracts: [] };
  for (const type of TYPES) assert.doesNotMatch(await r.mounted({ id: "w", type, w: 12 }), /NaN|Infinity|undefined/, type);
});

test("static: colors come from tokens, and no em-dash reaches the page", () => {
  const css = fs.readFileSync(path.join(APP_ROOT, "src/brands/iqsig/public/iq-dash-widgets.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(css, /forced-colors/);
  assert.doesNotMatch(read("dash-widgets.js"), /—/);
});
