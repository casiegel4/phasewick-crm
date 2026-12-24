// Roadmap timeline: one row per item, so items on one platform never stack on top of each other,
// and Completed has its own tone so it no longer looks like Fielded.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const readPublic = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");

async function renderTimeline(items: any[], prefs: any = {}) {
  const box: any = { isConnected: true, innerHTML: "" };
  const el: any = {
    innerHTML: "", isConnected: true, addEventListener() {},
    querySelector(sel: string) { return sel === "#rm-results" ? box : { isConnected: true, innerHTML: "", textContent: "", setAttribute() {}, addEventListener() {}, querySelector() { return { addEventListener() {} }; }, querySelectorAll() { return []; } }; },
    querySelectorAll() { return []; }
  };
  const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
  const A: any = {
    prefs: { rmMode: "timeline", ...prefs }, savePrefs() {}, db: { pursuits: [] },
    esc: (s: any) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as any)[c]),
    icon: (n: string) => n, unique: (a: any[]) => [...new Set(a)], TODAY: "2026-12-01", plural: (n: number, w: string) => `${n} ${w}`,
    utc, isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")), fmtDate: (s: string) => s, fmtNum: (n: number) => String(n),
    isPendingDelete: () => false,
    ui: { readOnlyNote: () => "", filterChip: () => "", bindFilters() {}, bindChips() {}, empty: () => "empty", errorCard: (m: string) => m, tag: (l: string, o: any) => `<span class="tag ${o.tone}">${l}</span>` },
    api: async () => ({ items, canEditCompany: false, canEditMine: false }),
    views: {}
  };
  A.$ = (sel: string, root: any) => root.querySelector(sel);
  A.$$ = (sel: string, root: any) => Array.from(root.querySelectorAll(sel) || []);
  const ctx: any = { window: { App: A }, document: { addEventListener() {}, getElementById: () => null }, URLSearchParams };
  ctx.globalThis = ctx;
  vm.runInNewContext(readPublic("charts.js"), ctx, { filename: "charts.js" });
  vm.runInNewContext(readPublic("roadmap.js"), ctx, { filename: "roadmap.js" });
  await ctx.window.App.views.roadmap.render(el);
  return box.innerHTML as string;
}

const item = (o: any) => Object.assign({ id: `r${Math.random().toString(16).slice(2, 8)}`, pursuitId: "", pursuitTitle: "", platform: "DISA Network", cocom: "Other", startDate: "2026-12-01", endDate: "2027-03-01", status: "Planned", scope: "company" }, o);

const rowsOf = (html: string) => [...html.matchAll(/<div class="gt-row"><div class="gt-name">([\s\S]*?)<\/div><div class="gt-meta">([\s\S]*?)<\/div><div class="gt-track">([\s\S]*?)<\/div><\/div>/g)].map(m => ({ name: m[1], meta: m[2], track: m[3] }));

test("timeline: every item gets a row of its own with its name, status and dates in words", async () => {
  const html = await renderTimeline([
    item({ id: "a", pursuitId: "p1", pursuitTitle: "Alpha <b>" }), item({ id: "b", status: "In Progress" }), item({ id: "c", startDate: "2027-01-15", endDate: "2027-06-01" }),
    item({ id: "d", platform: "Solo", startDate: "2027-01-01", endDate: "2027-02-01" })
  ]);
  const rows = rowsOf(html);
  assert.equal(rows.length, 4, "overlapping items never share a row");
  assert.deepEqual([...html.matchAll(/<h3 class="gt-group-h">([^<]+)<span class="gt-group-n">([^<]*)</g)].map(m => [m[1], m[2]]), [["DISA Network", "3 item"], ["Solo", "1 item"]]);
  assert.match(rows[0].name + rows[1].name, /href="#\/pursuit\/p1" title="Alpha &lt;b&gt;">Alpha &lt;b&gt;</, "a linked pursuit is a link, escaped");
  assert.ok(rows.some(r => r.meta.includes("In Progress")), "the status is a word, not only a color");
  for (const r of rows) assert.match(r.track, /class="gt-date is-(in|after|before)"[^>]*>[A-Z][a-z]{2}[^<]* to [A-Z][a-z]{2}/, "every bar has its dates beside or inside it");
  assert.match(html, /class="gt-today" style="left:[\d.]+%"/);
  assert.match(html, /<table class="sr-only"><caption>Capability roadmap items/, "the same items as a table for screen readers");
});

test("timeline: grouping by COCOM or status uses the saved choice, and an unknown one falls back to platform", async () => {
  const items = [item({ id: "a", cocom: "CENTCOM", status: "Fielded" }), item({ id: "b", platform: "Solo", cocom: "AFRICOM" })];
  const heads = async (rmGroup?: string) => [...(await renderTimeline(items, { rmGroup })).matchAll(/<h3 class="gt-group-h">([^<]+)</g)].map(m => m[1]);
  assert.deepEqual(await heads("cocom"), ["AFRICOM", "CENTCOM"]);
  assert.deepEqual(await heads("status"), ["Planned", "Fielded"]);
  assert.deepEqual(await heads("nope"), ["DISA Network", "Solo"]);
});

test("time scale: ticks stay few and readable, January carries the year, and nothing falls off either end", () => {
  const ctx: any = { window: { App: {} } }; ctx.globalThis = ctx;
  vm.runInNewContext(readPublic("charts.js"), ctx, { filename: "charts.js" });
  const { timeScale, monthRange } = ctx.__phasewickCharts, d = (s: string) => Date.parse(`${s}T00:00:00Z`);
  for (const [a, b] of [["2026-12-01", "2027-03-01"], ["2026-11-10", "2028-02-01"], ["2026-01-01", "2030-06-01"], ["2020-05-05", "2032-01-01"]]) {
    const s = timeScale(d(a), d(b));
    assert.ok(s.ticks.length >= 2 && s.ticks.length <= 17, `${a} to ${b}: ${s.ticks.length} ticks`);
    for (const t of s.ticks) { assert.ok(t.left >= 0 && t.left <= 100); assert.equal(t.year, /^\d{4}$/.test(t.label)); }
    assert.equal(s.pct(d("1990-01-01")), 0); assert.equal(s.pct(d("2090-01-01")), 100);
  }
  assert.equal(monthRange(d("2026-12-02"), d("2026-12-30")), "Dec 2 to Dec 30");
  assert.equal(monthRange(d("2027-01-15"), d("2027-06-01")), "Jan to Jun 2027");
  assert.equal(monthRange(d("2026-12-02"), d("2027-03-01")), "Dec 2026 to Mar 2027");
});

test("Completed has its own tone (not the Fielded green) on bars, the Flow legend and the Flow dots", async () => {
  const html = await renderTimeline([item({ status: "Completed" }), item({ status: "Fielded", platform: "Other P" })]);
  assert.match(html, /class="gt-bar rm-done"/);
  assert.match(html, /class="gt-bar rm-ok"/);
  const css = readPublic("styles.css");
  for (const sel of [".gt-bar.rm-done", ".rmf-legend-dot.rmf-tone-done", ".rmf-status-dot.rmf-tone-done"]) assert.ok(css.includes(sel), sel);
  assert.match(readPublic("roadmap-flow.js"), /Completed: "done"/);
});
