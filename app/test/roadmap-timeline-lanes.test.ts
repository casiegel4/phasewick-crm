// Roadmap timeline: several items on one platform get their own lanes instead of stacking on top of each other,
// and Completed has its own tone so it no longer looks like Fielded.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const readPublic = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");

async function renderTimeline(items: any[]) {
  const box: any = { isConnected: true, innerHTML: "" };
  const el: any = {
    innerHTML: "", isConnected: true, addEventListener() {},
    querySelector(sel: string) { return sel === "#rm-results" ? box : { isConnected: true, innerHTML: "", textContent: "", setAttribute() {}, querySelectorAll() { return []; } }; },
    querySelectorAll() { return []; }
  };
  const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
  const A: any = {
    prefs: { rmMode: "timeline" }, savePrefs() {}, db: { pursuits: [] },
    esc: (s: any) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as any)[c]),
    icon: (n: string) => n, unique: (a: any[]) => a, TODAY: "2026-12-01", plural: (n: number, w: string) => `${n} ${w}`,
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
  vm.runInNewContext(readPublic("roadmap.js"), ctx, { filename: "roadmap.js" });
  await ctx.window.App.views.roadmap.render(el);
  return box.innerHTML as string;
}

const item = (o: any) => Object.assign({ id: `r${Math.random().toString(16).slice(2, 8)}`, pursuitId: "", pursuitTitle: "", platform: "DISA Network", cocom: "Other", startDate: "2026-12-01", endDate: "2027-03-01", status: "Planned", scope: "company" }, o);

test("timeline: overlapping items on one platform each get their own lane, and the row grows to fit", async () => {
  const html = await renderTimeline([
    item({ id: "a" }), item({ id: "b" }), item({ id: "c", startDate: "2027-01-15", endDate: "2027-06-01" }),
    item({ id: "d", platform: "Solo", startDate: "2027-01-01", endDate: "2027-02-01" })
  ]);
  const tops = Array.from(html.matchAll(/class="rm-bar rm-tone-[a-z]+" style="left:[\d.]+%;width:[\d.]+%;top:(\d+)px"/g)).map(m => Number(m[1]));
  assert.equal(tops.length, 4);
  // DISA Network: three overlapping bars on three different lanes.
  assert.deepEqual(tops.slice(0, 3).sort((x, y) => x - y), [4, 46, 88]);
  // The lone bar on its own platform stays on the first lane.
  assert.equal(tops[3], 4);
  const tracks = Array.from(html.matchAll(/class="rm-track" style="min-height:(\d+)px"/g)).map(m => Number(m[1]));
  assert.deepEqual(tracks, [124, 40], "the busy row is three lanes tall, the single row keeps the old 40px");
});

test("timeline: back-to-back items share a lane", async () => {
  const html = await renderTimeline([
    item({ id: "a", startDate: "2026-12-01", endDate: "2027-01-01" }),
    item({ id: "b", startDate: "2027-03-01", endDate: "2027-05-01" })
  ]);
  const tops = Array.from(html.matchAll(/;top:(\d+)px"/g)).map(m => Number(m[1]));
  assert.deepEqual(tops, [4, 4]);
});

test("Completed has its own tone (not the Fielded green) on bars, the Flow legend and the Flow dots", async () => {
  const html = await renderTimeline([item({ status: "Completed" }), item({ status: "Fielded", platform: "Other P" })]);
  assert.match(html, /rm-bar rm-tone-done/);
  assert.match(html, /rm-bar rm-tone-ok/);
  const css = readPublic("styles.css");
  for (const sel of [".rm-track .rm-bar.rm-tone-done", ".rmf-legend-dot.rmf-tone-done", ".rmf-status-dot.rmf-tone-done"]) assert.ok(css.includes(sel), sel);
  assert.match(readPublic("roadmap-flow.js"), /Completed: "done"/);
  assert.match(readPublic("chat-home-pages.css"), /body\.chat-shell \.rm-track \.rm-bar\.rm-tone-done/);
});
