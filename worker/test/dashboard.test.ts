import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

// Redesign step 8: the dashboard as a 12-column card grid (spec 5.1). Runs the real dashboard block of client.js in a node vm
// against a tiny fake App (no jsdom), plus read-the-public-files checks for the CSS.
const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const kit = read("ui-kit.js");
const client = read("client.js");
const respond = read("respond.js");
const css = read("styles.css");

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const start = client.indexOf("  // ================= dashboard (spec 5.1)");
const end = client.indexOf("  // ================= record pages");
assert.ok(start > 0 && end > start, "dashboard block found");
const block = client.slice(start, end);

type Rec = Record<string, any>;
const COUNTS = { openPursuits: 7, prime: 4, sub: 3, due30: 2, dueThisWeek: 1, respondUrgent: 2, respondOpen: 5, followupsOverdue: 1, followupsOpen: 6, winRate: 40, won: 2, lost: 3 };
const DASH = (o: Rec = {}) => ({
  counts: COUNTS,
  respondNext: [],
  bestMatches: [{ id: "p1", title: "Fictional <b>Range</b> Support", agency: "Dept. of Examples", stage: "Capture", due: "2026-11-02" }, { id: "p2", title: "No AI one", agency: "Agency X", stage: "Qualifying", due: "2026-12-01" }],
  upcoming: [{ id: "p1", title: "Fictional <b>Range</b> Support", agency: "Dept. of Examples", role: "Prime", setAside: "", stage: "Capture", due: "2026-11-02" }],
  followupsDue: { items: [], total: 0 },
  recentActivity: { scope: "team", items: Array.from({ length: 10 }, (_, i) => ({ at: `2026-10-${String(20 - i).padStart(2, "0")}T12:00:00Z`, action: "edit", summary: `Edited <i>item ${i}</i>`, user_email: "dana@example.test" })) },
  ...o,
});

function wire(role: string, dash: Rec, perms: string[] = ["create", "viewActivity"]) {
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtNum: (n: unknown) => String(n), fmtMoney: (n: unknown) => `$${n}`, demoMode: () => false };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  const doc: any = { getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  vm.runInContext(kit, vm.createContext({ window: win, document: doc, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  const pursuits: Rec[] = [{ id: "p1", aiSuggestion: { score: 72, stale: false } }, { id: "p2", aiSuggestion: null }];
  Object.assign(App, {
    user: { name: "Dana Fictional", role }, TODAY: "2026-10-28", fmtLong: (s: string) => `Long ${s}`, fmtDate: (s: string) => `D:${s}`, plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`,
    can: (p: string) => perms.includes(p), route: () => "dashboard", views: {} as Rec, respondCard: (items: unknown) => `<section class="card" aria-labelledby="d-rb" data-n="${(items as unknown[]).length}"></section>`,
    get: (kind: string, id: string) => (kind === "pursuit" ? pursuits.find(p => p.id === id) : undefined),
    api: (m: string, u: string) => { calls.push(`${m} ${u}`); return Promise.resolve(dash); },
  });
  const calls: string[] = [];
  const grab = (re: RegExp) => { const m = re.exec(client); assert.ok(m, String(re)); return m![0]; };
  const prelude = [grab(/^  const fuRows = [\s\S]*?\}\)\.join\(""\)\}<\/ul>` : "";$/m), grab(/^  const ACT_TL_TYPE = .*$/m), grab(/^  const activityItems = .*$/m)].join("\n");
  const deps: Rec = {
    A: App, esc, icon: App.icon, empty: (ic: string, t: string) => `<div class="empty" data-ic="${ic}"><strong>${esc(t)}</strong></div>`, errorCard: (m: string) => `<div class="err">${esc(m)}</div>`,
    scoreBadge: () => "<i>score</i>", dueHTML: () => "<i>due</i>", stageBadge: (s: string) => `<i>${esc(s)}</i>`, when: (d: string) => `<i>when ${esc(d)}</i>`, SCORE_NOTE: "Sample scoring model, not advice.",
    // Per-site instance options (SET_ASIDES_ENABLED, VALUE_LABEL): stubbed to today's default behavior (set-asides
    // shown, "TCV" label) so this dashboard test exercises the unchanged default, as before the flags existed.
    SA: () => true, VL: () => "TCV",
    // Batch 3: Best matches' subtitle notes when the match-score profile is still empty; a filled profile here.
    profileSparse: () => false,
  };
  const names = Object.keys(deps);
  const fn = vm.runInContext(`(function ({ ${names.join(", ")} }) {\n${prelude}\n${block}\nreturn { dashSkeleton, kpiTile };\n})`, vm.createContext({ Object, Array, String, Date }));
  const api = fn(deps);
  const el: any = { innerHTML: "", querySelector(sel: string) { return sel === ".kpi-strip" && this.innerHTML.includes('class="tiles kpi-strip"') && !this.innerHTML.includes("dash-skel") ? {} : null; } };
  const render = async () => { await App.views.dashboard.render(el); return el.innerHTML as string; };
  return { App, api, el, render, calls };
}

test("dashboard keeps its view, data call and title, and shows a skeleton first (KPI strip + 3 cards)", async () => {
  const w = wire("Admin", DASH());
  assert.equal(w.App.views.dashboard.title, "Dashboard");
  const p = w.render();
  assert.match(w.el.innerHTML, /^<div class="dash-skel" aria-busy="true"><p class="sr-only" role="status">Loading the dashboard…<\/p>/, "skeleton while the request is pending");
  assert.equal((w.el.innerHTML.match(/class="tile skel-tile"/g) || []).length, 5);
  assert.equal((w.el.innerHTML.match(/skel-card/g) || []).length, 3);
  await p;
  assert.deepEqual(w.calls, ["GET /api/dashboard"]);
  assert.ok(!w.el.innerHTML.includes("dash-skel"));
});

test("header: greeting and date, Respond-by queue secondary + New pursuit primary only when the user can create", async () => {
  const html = await wire("Admin", DASH()).render();
  assert.match(html, /<h1>Good (morning|afternoon|evening), Dana<\/h1><p>Long 2026-10-28 · numbers below/);
  assert.ok(html.includes('<a class="btn ghost" href="#/respond"><svg data-i="timer"></svg>Respond-by queue</a><button type="button" class="btn" data-action="new-pursuit">'));
  const v = await wire("Viewer", DASH(), ["viewActivity"]).render();
  assert.ok(!v.includes('data-action="new-pursuit"') && !v.includes("Respond-by queue</a>"), "Viewer: no create actions");
});

test("KPI strip: the five existing tiles in one row, links keep their hrefs, warn state has a dot and text", async () => {
  const html = await wire("Admin", DASH()).render();
  const strip = /<div class="tiles kpi-strip">([\s\S]*?)<\/div>\s*<div class="dash-grid">/.exec(html)?.[1] ?? "";
  assert.equal((strip.match(/class="tile[ "]/g) || []).length, 5);
  assert.match(strip, /<a class="tile " href="#\/pipeline"><div class="label">Open pursuits<\/div><div class="value">7<\/div><div class="hint">4 as prime · 3 as sub<\/div><\/a>/);
  assert.match(strip, /<a class="tile " href="#\/pipeline"><div class="label">Responses due in 30 days<\/div><div class="value">2<\/div><div class="hint">1 this week<\/div><\/a>/);
  assert.match(strip, /<a class="tile warn" href="#\/respond"><div class="label"><span class="kpi-dot" aria-hidden="true"><\/span>Respond-by: overdue or due in 24 h<span class="sr-only"> \(needs attention\)<\/span><\/div><div class="value">2<\/div><div class="hint">5 open items<\/div>/);
  assert.match(strip, /<div class="tile warn"><div class="label"><span class="kpi-dot" aria-hidden="true"><\/span>Overdue follow-ups<span class="sr-only"> \(needs attention\)<\/span><\/div><div class="value">1<\/div><div class="hint">6 open in total<\/div><\/div>/);
  assert.match(strip, /<div class="tile "><div class="label">Win rate, last 12 months<\/div><div class="value">40%<\/div><div class="hint">2 won · 3 lost<\/div><\/div>/);
  const calm = await wire("Admin", DASH({ counts: { ...COUNTS, respondUrgent: 0, followupsOverdue: 0, winRate: null } })).render();
  assert.ok(!calm.includes("kpi-dot") && !calm.includes("needs attention") && calm.includes('<div class="value">–</div>'), "no warn dot at zero; no win rate shows a dash");
});

test("rows: A is 7/5 (Respond next, Follow-ups), B is 6/6 (Best matches, Upcoming), C is 12 (Recent activity)", async () => {
  const html = await wire("Admin", DASH()).render();
  const cells = [...html.matchAll(/<div class="dash-a dash-(\d+)">/g)].map(m => m[1]);
  assert.deepEqual(cells, ["7", "5", "6", "6", "12"]);
  const order = ['data-n="0"', 'id="d-fu"', 'id="d-best"', 'id="d-due"', 'id="d-act"'].map(s => html.indexOf(s));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), "cards in spec order");
  assert.match(css, /\.dash-grid \{ display: grid; grid-template-columns: repeat\(12, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(min-width: 900px\) \{\s*\.dash-7 \{ grid-column: span 7; \} \.dash-5 \{ grid-column: span 5; \} \.dash-6 \{ grid-column: span 6; \} \.dash-12 \{ grid-column: span 12; \}/);
  assert.match(css, /@media \(max-width: 1180px\) \{ \.kpi-strip \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \} \}/);
  assert.ok(!/span-all/.test(respond), "the respond card no longer forces a full-width row");
});

test("Best matches: AI tag with the number only when a suggestion exists; profile link in the footer; every cell escaped", async () => {
  const html = await wire("Admin", DASH()).render();
  const best = html.slice(html.indexOf('id="d-best"'), html.indexOf('id="d-due"'));
  assert.equal((best.match(/class="tag ai hollow"/g) || []).length, 1, "only p1 has an AI suggestion");
  assert.ok(best.includes('<span class="tag ai hollow" title="AI suggestion (not the official score)">AI 72</span>'));
  assert.ok(best.indexOf("<i>score</i>") < best.indexOf("AI 72"), "the official score stays first");
  assert.match(best, /<footer class="card-foot"><button type="button" class="link-btn small" data-action="edit-profile">Match-score profile<\/button><\/footer>/);
  assert.ok(!/<h2[^>]*>[\s\S]*?edit-profile/.test(best.split("</header>")[0]), "no Our profile button in the header");
  assert.ok(!html.includes("<b>Range</b>") && html.includes("Fictional &lt;b&gt;Range&lt;/b&gt; Support"), "titles are escaped");
  assert.ok(html.includes("Sample scoring model, not advice."), "score note kept");
  const upcoming = html.slice(html.indexOf('id="d-due"'), html.indexOf('id="d-act"'));
  assert.ok(upcoming.includes('<a class="small" href="#/pipeline">Pipeline</a>') && !upcoming.includes("tag ai"));
});

test("Recent activity: compact shared timeline, 8 items, no chips, Activity log link only when allowed", async () => {
  const html = await wire("Admin", DASH()).render();
  const act = html.slice(html.indexOf('id="d-act"'));
  assert.ok(act.includes('<div class="tl-compact"><section class="tl-group">'), "shared timeline inside the compact wrapper");
  assert.equal((act.match(/<li class="tl-item/g) || []).length, 8, "capped at 8 of 10");
  assert.ok(!/class="badge/.test(act), "no action chips");
  assert.ok(act.includes("Edited &lt;i&gt;item 0&lt;/i&gt;") && !act.includes("<i>item"), "summaries escaped");
  assert.ok(act.includes('<footer class="card-foot"><a class="small" href="#/activity">Activity log</a></footer>'));
  assert.ok(act.includes("whole team"));
  const nolog = await wire("Member", DASH({ recentActivity: { scope: "own", items: [] } }), ["create"]).render();
  assert.ok(!nolog.includes('href="#/activity"') && nolog.includes("No recent activity") && nolog.includes("your changes"));
});

test("follow-ups card keeps its empty state and the more-count, and the old ids and Dashboard-only What's new rule stay", async () => {
  const html = await wire("Admin", DASH({ followupsDue: { items: [], total: 3 } })).render();
  assert.ok(html.includes("You&#39;re all caught up") && html.includes("+ 3 more"));
  assert.match(client, /box\.hidden = !\(whatsNewReady && A\.route\(\) === "dashboard"\)/);
  assert.ok(!/class="grid g2"|class="tiles">/.test(block), "old two-column grid and tile row are gone");
});

test("styles: skeleton respects reduced motion, AI tag is outlined, warn dot is not the only signal", () => {
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.skel-line \{ animation: skel-pulse/);
  assert.match(css, /\.tag\.ai\.hollow \{ background: transparent; color: var\(--orange-ink\); box-shadow: inset 0 0 0 1px var\(--orange-ink\); \}/);
  assert.match(css, /\.kpi-strip \{ grid-template-columns: repeat\(5, minmax\(0, 1fr\)\); grid-auto-rows: 1fr; \}/);
});

// ---------- dashboard refresh: KPI trend lines and the Pipeline-by-stage chart ----------
const TRENDS = { weeks: ["2026-09-03", "2026-09-10", "2026-09-17", "2026-09-24", "2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22"],
  pursuitsCreated: [0, 1, 0, 2, 1, 0, 3, 1500], pursuitsClosed: [0, 0, 0, 0, 0, 0, 0, 0], followupsDone: [1, 1, 1, 1, 1, 1, 1, 1], responsesSent: [0, 0, 1, 0, 0, 2, 0, 0] };
const STAGE_ROWS = [
  { stage: "Identified", open: true, count: 4, value: 0, placeholders: 4 }, { stage: "Capture <b>", open: true, count: 2, value: 1250000, placeholders: 1 },
  { stage: "Proposal", open: true, count: 0, value: 0, placeholders: 0 }, { stage: "Won", open: false, count: 1, value: 2500000, placeholders: 0 }, { stage: "No-bid", open: false, count: 3, value: 0, placeholders: 0 }
];

test("KPI trend: each tile with history gets a hand-written inline SVG line, a caption and the numbers as text; all five tiles keep one shape", async () => {
  const html = await wire("Admin", DASH({ trends: TRENDS })).render();
  const strip = /<div class="tiles kpi-strip">([\s\S]*?)<\/div>\s*<div class="dash-grid">/.exec(html)?.[1] ?? "";
  assert.equal((strip.match(/class="tile[ "]/g) || []).length, 5, "still five tiles");
  assert.equal((strip.match(/<div class="kpi-trend"/g) || []).length, 5, "every tile has the trend row, so the tiles match");
  assert.equal((strip.match(/<svg class="spark"/g) || []).length, 4, "four KPIs have weekly history");
  assert.match(strip, /Responses due in 30 days<\/div><div class="value">2<\/div><div class="hint">1 this week<\/div><div class="kpi-trend" aria-hidden="true"><\/div><\/a>/, "no history for deadlines: an empty row, no made-up line");
  assert.match(strip, /<svg class="spark" viewBox="0 0 120 32" width="120" height="32" role="img" aria-label="Pursuits created per week, last 8 weeks, oldest first: 0, 1, 0, 2, 1, 0, 3, 1500"><title>Pursuits created per week/);
  assert.ok(strip.includes('<div class="kpi-cap">1507 new in 8 weeks</div>') && strip.includes('<div class="kpi-cap">8 completed in 8 weeks</div>') && strip.includes('<div class="kpi-cap">3 sent in 8 weeks</div>') && strip.includes('<div class="kpi-cap">0 decided in 8 weeks</div>'));
  const open = /<polyline class="spark-line" points="([^"]+)"\/><circle class="spark-dot" cx="([\d.]+)" cy="([\d.]+)" r="3.5"\/>/.exec(strip)!;
  const pts = open[1].split(" ").map(p => p.split(",").map(Number));
  assert.equal(pts.length, 8);
  assert.ok(pts.every(([x, y]) => x >= 4 && x <= 116 && y >= 4 && y <= 28), "every point stays inside the 120 by 32 box");
  assert.deepEqual([pts[0], pts[7]], [[4, 28], [116, 4]], "oldest week at the left on the baseline, the largest week at the top right");
  assert.deepEqual([Number(open[2]), Number(open[3])], pts[7], "the dot marks the newest week");
  assert.ok(strip.includes('points="4,28 20,28 36,28 52,28 68,28 84,28 100,28 116,28"'), "an all-zero series is a flat line on the baseline, not NaN");
  assert.ok(!/NaN|Infinity|undefined/.test(strip));
  assert.ok(!/<script|https?:\/\/|xlink:href|<image|<use/.test(strip), "no external chart library, image or link in the tiles");
});

test("KPI trend: a payload without trends, or with a short or broken series, renders no line and never throws", async () => {
  assert.ok(!(await wire("Admin", DASH()).render()).includes("kpi-trend"));
  const odd = await wire("Admin", DASH({ trends: { pursuitsCreated: [5], followupsDone: "x", responsesSent: [1, -4, "2", null, "<b>"] } })).render();
  assert.equal((odd.match(/<svg class="spark"/g) || []).length, 1, "only the series with two or more points is drawn");
  assert.ok(odd.includes('aria-label="Responses sent per week, last 5 weeks, oldest first: 1, 0, 2, 0, 0"') && !odd.includes("<b>") && !/NaN/.test(odd));
});

test("Pipeline by stage: its own full-width card after row A, bars for count and value per stage, placeholders named, closed stages muted under a heading", async () => {
  const html = await wire("Viewer", DASH({ pipelineByStage: STAGE_ROWS }), []).render();
  assert.deepEqual([...html.matchAll(/<div class="dash-a dash-(\d+)">/g)].map(m => m[1]), ["7", "5", "12", "6", "6", "12"]);
  const order = ['id="d-fu"', 'id="d-stages"', 'id="d-best"'].map(s => html.indexOf(s));
  assert.ok(order[0] > 0 && order[1] > order[0] && order[2] > order[1]);
  const card = html.slice(order[1], order[2]);
  assert.ok(card.includes("Pipeline by stage") && card.includes("6 open pursuits · $1250000 valued"), "the sub-line totals open stages only");
  assert.ok(card.includes('<a class="small" href="#/financial">Financial</a>'));
  assert.equal((card.match(/<li class="pl-row( is-closed)?">/g) || []).length, 5, "one row per stage, including an empty one");
  assert.ok(card.indexOf("Proposal") < card.indexOf('<li class="pl-sep">Closed</li>') && card.indexOf('<li class="pl-sep">Closed</li>') < card.indexOf(">Won<"), "closed stages come last under a text heading");
  assert.equal((card.match(/<li class="pl-row is-closed">/g) || []).length, 2);
  assert.ok(card.includes("Capture &lt;b&gt;") && !card.includes("<b>"), "stage names are escaped");
  const rowOf = (name: string) => card.slice(card.indexOf(`<span class="pl-stage">${name}`)).split("</li>")[0];
  const fills = (row: string) => [...row.matchAll(/<rect class="pl-fill" width="([\d.]+)%"/g)].map(m => Number(m[1]));
  assert.deepEqual(fills(rowOf("Identified")), [100], "largest count is a full bar; $0 draws no value bar");
  assert.deepEqual(fills(rowOf("Capture")), [50, 50], "count on the count scale, dollars on the dollar scale");
  assert.deepEqual(fills(rowOf("Proposal")), [], "an empty stage keeps its row with empty tracks");
  assert.deepEqual(fills(rowOf("Won")), [25, 100]);
  assert.ok(rowOf("Won").includes('<svg class="pl-bar is-closed"'));
  assert.ok(rowOf("Identified").includes('<span class="sr-only">Value: </span>$0<span class="pl-held"') && rowOf("Identified").includes("+ 4 at $1 placeholder"), "placeholders are named beside the dollars, never added to them");
  assert.ok(rowOf("Capture").includes('<span class="sr-only">Pursuits: </span>2</span>') && rowOf("Capture").includes("$1250000") && rowOf("Capture").includes("+ 1 at $1 placeholder"));
  assert.ok(!rowOf("Won").includes("pl-held"));
  assert.ok(card.includes("$1 placeholders are counted but not added to the dollars."));
  assert.ok(!/<script|https?:\/\/|<canvas|NaN/.test(card), "inline SVG only");
  const none = await wire("Admin", DASH({ pipelineByStage: STAGE_ROWS.map(r => ({ ...r, count: 0, value: 0, placeholders: 0 })) })).render();
  assert.ok(none.includes("No pursuits yet") && !none.includes("pl-chart"));
  assert.ok(!(await wire("Admin", DASH()).render()).includes('id="d-stages"'), "no card when the server sent no stage totals");
});

test("styles: trend and chart colors come from tokens, the chart cannot widen the page, and the locked tile rules are untouched", () => {
  assert.match(css, /^\.kpi-strip \.tile \{ grid-template-rows: 1fr auto 1fr auto; \}$/m);
  assert.match(css, /^\.spark \{ display: block; max-width: 100%; height: auto; color: var\(--c1\); overflow: visible; \}$/m);
  assert.match(css, /^\.spark-dot \{ fill: var\(--orange\);/m);
  assert.match(css, /^\.pl-row \{ display: grid; grid-template-columns: minmax\(0, 132px\) minmax\(0, 1fr\) minmax\(0, 1\.4fr\);/m);
  assert.match(css, /^\.pl-m \{[^}]*min-width: 0; \}$/m);
  assert.match(css, /^\.pl-num \{[^}]*overflow-wrap: anywhere; \}$/m);
  assert.match(css, /@media \(max-width: 560px\) \{\s*\.pl-row \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1\.6fr\);/);
  const mine = css.slice(css.indexOf("/* KPI trend:"), css.indexOf(".dash-grid { display: grid;"));
  assert.ok(mine.length > 500 && !/#[0-9a-f]{3,8}\b/i.test(mine), "no hard-coded colors, so dark mode follows the tokens");
  assert.match(mine, /@media \(forced-colors: active\) \{ \.spark \{ color: CanvasText; \}/);
  assert.match(css, /^\.tile \{[^}]*grid-template-rows: 1fr auto 1fr;[^}]*\}$/m);
  assert.match(css, /^\.fu-tiles \{ grid-template-columns: repeat\(auto-fit, minmax\(168px, 1fr\)\); \}$/m);
});
