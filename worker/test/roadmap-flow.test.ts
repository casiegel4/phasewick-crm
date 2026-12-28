// Roadmap flow view (app/public/roadmap-flow.js): n8n-style node-and-arrow layout, third mode on #/roadmap.
// Loads the public script in a bare `vm` context (no DOM) for the pure graph/layout/render functions,
// same style as app/test/charts.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");

function loadFlow() {
  const ctx: any = { window: { App: {} }, globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(read("roadmap-flow.js"), ctx, { filename: "roadmap-flow.js" });
  return ctx.__phasewickRoadmapFlow;
}

const COCOMS = ["AFRICOM", "CENTCOM", "CYBERCOM", "EUCOM", "INDOPACOM", "NORTHCOM", "SOCOM", "SOUTHCOM", "SPACECOM", "STRATCOM", "TRANSCOM", "Other"];
const STATUS_TONE: Record<string, string> = { Planned: "info", "In Progress": "warn", Fielded: "ok", "On Hold": "neutral", Completed: "ok" };

function item(overrides: Record<string, any> = {}) {
  return Object.assign({
    id: `rm${Math.random().toString(16).slice(2, 10)}`, pursuitId: "", pursuitTitle: "", pursuitAgency: "", pursuitStage: "",
    platform: "SWATIS 360", cocom: "INDOPACOM", startDate: "2026-01-01", endDate: "2026-06-01", status: "Planned", notes: "", scope: "company"
  }, overrides);
}

test("buildGraph: dedupes opportunities and platforms (case-insensitive), skips empty pursuitId, counts and aggregated status/tone, COCOM ordering", () => {
  const F = loadFlow();
  const items = [
    item({ id: "r1", pursuitId: "p1", pursuitTitle: "Alpha Deal", pursuitAgency: "Navy", platform: "SWATIS 360", cocom: "CENTCOM", status: "Planned" }),
    item({ id: "r2", pursuitId: "p1", pursuitTitle: "Alpha Deal", pursuitAgency: "Navy", platform: "swatis 360", cocom: "EUCOM", status: "In Progress" }),
    item({ id: "r3", pursuitId: "", pursuitTitle: "", platform: "Edge Relay", cocom: "Other", status: "On Hold" }),
    item({ id: "r4", pursuitId: "", platform: "edge relay", cocom: "CENTCOM", status: "Fielded" })
  ];
  const graph = F.buildGraph(items, { statusTone: STATUS_TONE, cocomOrder: COCOMS });

  assert.equal(graph.nodes.opportunity.length, 1, "one opportunity node for the shared pursuitId");
  assert.equal(graph.nodes.opportunity[0].label, "Alpha Deal");
  assert.equal(graph.nodes.opportunity[0].sublabel, "Navy");

  assert.equal(graph.nodes.platform.length, 2, "SWATIS 360 / swatis 360 dedupe case-insensitively; Edge Relay / edge relay dedupe too");
  const swatis = graph.nodes.platform.find((n: any) => n.key === "swatis 360");
  assert.equal(swatis.label, "SWATIS 360", "first-seen casing wins");
  assert.equal(swatis.sublabel, "2 items");
  assert.equal(swatis.status, "In Progress", "In Progress outranks Planned");
  assert.equal(swatis.tone, "warn");

  const edge = graph.nodes.platform.find((n: any) => n.key === "edge relay");
  assert.equal(edge.label, "Edge Relay");
  assert.equal(edge.sublabel, "2 items");

  // COCOM ordering follows the COCOMS list order; "Other" present and last.
  const cocomKeys = graph.nodes.cocom.map((n: any) => n.key);
  assert.deepEqual(cocomKeys, ["CENTCOM", "EUCOM", "Other"]);
  assert.equal(cocomKeys[cocomKeys.length - 1], "Other");
  const centcom = graph.nodes.cocom.find((n: any) => n.key === "CENTCOM");
  assert.equal(centcom.sublabel, "2 platforms");

  // Edges deduped with counts and aggregated status.
  assert.equal(graph.edges.oppPlatform.length, 1);
  assert.equal(graph.edges.oppPlatform[0].count, 2);
  assert.equal(graph.edges.oppPlatform[0].status, "In Progress");
  assert.ok(graph.edges.platCocom.length >= 3);
});

test("buildGraph: items with empty pursuitId never create an opportunity node or edge", () => {
  const F = loadFlow();
  const items = [item({ id: "r1", pursuitId: "", platform: "Edge Relay", cocom: "SOCOM" })];
  const graph = F.buildGraph(items, {});
  assert.equal(graph.nodes.opportunity.length, 0);
  assert.equal(graph.edges.oppPlatform.length, 0);
  assert.equal(graph.nodes.platform.length, 1);
});

test("layoutGraph: left-to-right columns, no overlap within a column, deterministic, handles 0/1/200 items without NaN or Infinity", () => {
  const F = loadFlow();

  // 0 items
  const empty = F.layoutGraph(F.buildGraph([], {}));
  for (const v of [empty.width, empty.height]) { assert.ok(Number.isFinite(v)); assert.ok(!Number.isNaN(v)); }
  assert.equal(empty.nodes.length, 0);

  // 1 item
  const one = F.layoutGraph(F.buildGraph([item({ id: "r1", pursuitId: "p1", pursuitTitle: "Solo", platform: "P1", cocom: "SOCOM" })], {}));
  for (const n of one.nodes) { assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y)); }
  const cols = Array.from(new Set(one.nodes.map((n: any) => n.col))).sort();
  assert.deepEqual(cols, [0, 1, 2]);
  // strictly left-to-right: every node in column c+1 is to the right of every node in column c
  for (let c = 0; c < 2; c++) {
    const xsA = one.nodes.filter((n: any) => n.col === c).map((n: any) => n.x + n.w);
    const xsB = one.nodes.filter((n: any) => n.col === c + 1).map((n: any) => n.x);
    assert.ok(Math.max(...xsA) <= Math.min(...xsB));
  }

  // 200 items: no overlap within any column, no NaN/Infinity anywhere
  const many: any[] = [];
  for (let i = 0; i < 200; i++) {
    many.push(item({ id: `rm${i}`, pursuitId: i % 5 === 0 ? "" : `p${i % 40}`, pursuitTitle: `Pursuit ${i % 40}`, platform: `Platform ${i % 25}`, cocom: COCOMS[i % COCOMS.length], status: ["Planned", "In Progress", "Fielded", "On Hold", "Completed"][i % 5] }));
  }
  const layout = F.layoutGraph(F.buildGraph(many, { statusTone: STATUS_TONE, cocomOrder: COCOMS }));
  assert.ok(layout.nodes.length > 0);
  for (const n of layout.nodes) {
    for (const v of [n.x, n.y, n.w, n.h]) { assert.ok(Number.isFinite(v), `finite ${v}`); assert.ok(!Number.isNaN(v)); }
  }
  for (let c = 0; c < 3; c++) {
    const rows = layout.nodes.filter((n: any) => n.col === c).sort((a: any, b: any) => a.y - b.y);
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i].y >= rows[i - 1].y + rows[i - 1].h, "no vertical overlap within a column");
  }
  assert.ok(Number.isFinite(layout.width) && Number.isFinite(layout.height));

  // deterministic: same input twice -> identical output
  const again = F.layoutGraph(F.buildGraph(many, { statusTone: STATUS_TONE, cocomOrder: COCOMS }));
  assert.deepEqual(JSON.parse(JSON.stringify(layout)), JSON.parse(JSON.stringify(again)));
});

test("layoutGraph: crossing-reduction places connected nodes near each other", () => {
  const F = loadFlow();
  // Two fully disjoint opportunity -> platform chains. Platforms on the same COCOM sort by label
  // (Alpha-Plat before Zeta) and each opportunity follows its platform, so connected pairs share a row band.
  const items = [
    item({ id: "r1", pursuitId: "a", pursuitTitle: "Alpha Project", platform: "Alpha-Plat", cocom: "SOCOM" }),
    item({ id: "r2", pursuitId: "z", pursuitTitle: "Zulu Project", platform: "Zeta", cocom: "SOCOM" })
  ];
  const layout = F.layoutGraph(F.buildGraph(items, {}));
  const byLabel = (col: number, label: string) => layout.nodes.find((n: any) => n.col === col && n.node.label.toLowerCase().includes(label.toLowerCase()));
  const alphaOpp = byLabel(0, "alpha"), zuluOpp = byLabel(0, "zulu");
  const alphaPlat = byLabel(1, "alpha"), zetaPlat = byLabel(1, "zeta");
  assert.ok(alphaOpp.y < zuluOpp.y, "Alpha Project sorts before Zulu Project");
  assert.ok(alphaPlat.y < zetaPlat.y, "Alpha-Plat (connected to the earlier opportunity) lands before Zeta");
});

test("renderFlow: escapes hostile strings, no raw URLs/handlers, one edge path per edge, focusable nodes with <title>, privacy guard, edit/delete gated by editable", () => {
  const F = loadFlow();
  const items = [
    item({ id: "r1", pursuitId: "p1", pursuitTitle: `<script>alert(1)</script>`, pursuitAgency: `"onmouseover=alert(1)`, platform: `A & B <b>`, cocom: "CENTCOM", status: "Planned" }),
    item({ id: "r2", pursuitId: "", pursuitTitle: "SECRET", pursuitAgency: "SECRET-AGENCY", platform: "Edge Relay", cocom: "Other", status: "On Hold" })
  ];

  const html = F.renderFlow(items, { editable: true, statusTone: STATUS_TONE, cocomOrder: COCOMS });
  assert.ok(!/<script>/i.test(html), "no raw <script> tag ever appears");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&quot;onmouseover=alert(1)") || html.includes("onmouseover=alert(1)".replace('"', "&quot;")));
  assert.ok(html.includes("A &amp; B &lt;b&gt;") || html.includes("A &amp; B") , "ampersand and tag escaped in truncated label or title");
  assert.ok(!/https?:\/\//.test(html), "no raw http(s) URLs");
  assert.ok(!/onclick=/i.test(html), "no inline onclick handlers");
  assert.ok(!/javascript:/i.test(html), "no javascript: links");

  // privacy: pursuitId "" with a forged pursuitTitle never surfaces, anywhere in the output
  assert.ok(!html.includes("SECRET"), "a blanked/forged pursuit title is never rendered when pursuitId is empty");

  const edgePaths = (html.match(/<path class="rmf-edge-path"/g) || []).length;
  const graph = F.buildGraph(items, { statusTone: STATUS_TONE, cocomOrder: COCOMS });
  assert.equal(edgePaths, graph.edges.oppPlatform.length + graph.edges.platCocom.length, "one path per edge");
  assert.ok(edgePaths > 0);

  assert.ok(html.includes('tabindex="0"'), "nodes are focusable");
  assert.ok(html.includes("<title>"), "nodes carry a <title> for the full label");
  assert.ok(html.includes('role="link"'), "opportunity nodes are role=link");
  assert.ok(html.includes('role="button"'), "platform/COCOM nodes are role=button");
  assert.ok(html.includes('aria-pressed="false"'), "pinnable nodes start unpressed");
  assert.ok(html.includes('role="group" aria-label="Roadmap flow diagram"'));
  assert.ok(html.includes('<div class="sr-only"><table>'), "screen-reader data table present");
  assert.ok(!/NaN|Infinity/.test(html));

  const readOnly = F.renderFlow(items, { editable: false, statusTone: STATUS_TONE, cocomOrder: COCOMS });
  assert.ok(!readOnly.includes('data-rm-action="edit"') && !readOnly.includes('data-rm-action="delete"'), "no edit/delete affordance baked into the static render when not editable");
});

test("renderFlow: handles an empty items array without throwing", () => {
  const F = loadFlow();
  const html = F.renderFlow([], { statusTone: STATUS_TONE, cocomOrder: COCOMS });
  assert.equal(typeof html, "string");
  assert.ok(html.includes('role="group"'));
});

test("clampZoom and fitTransform: pure pan/zoom math stays within bounds and never NaN", () => {
  const F = loadFlow();
  assert.equal(F.clampZoom(0.1), 0.2);
  assert.equal(F.clampZoom(10), 3);
  assert.equal(F.clampZoom(1), 1);
  assert.equal(F.clampZoom(Number.NaN), 0.2);

  const fit = F.fitTransform(1000, 500, 800, 600, 24);
  assert.ok(fit.scale >= 0.2 && fit.scale <= 3);
  for (const v of [fit.scale, fit.x, fit.y]) assert.ok(Number.isFinite(v));

  const degenerate = F.fitTransform(0, 0, 0, 0, 0);
  for (const v of [degenerate.scale, degenerate.x, degenerate.y]) assert.ok(Number.isFinite(v));
});

test("fitTransform: a very tall graph opens readable and pinned to the top, not shrunk to a sliver", () => {
  const F = loadFlow();
  // ~37 opportunities stacked: far taller than the canvas.
  const fit = F.fitTransform(1000, 3100, 1180, 640, 24);
  assert.ok(fit.scale >= 0.8, `fit stays readable (got ${fit.scale})`);
  assert.equal(fit.y, 24, "top of the graph sits at the top of the canvas");
  assert.ok(fit.x >= 0 && fit.x + 1000 * fit.scale <= 1180, "still centered horizontally when the width fits");
  // A small graph is centered and not blown up past 125%.
  const small = F.fitTransform(400, 200, 1180, 640, 24);
  assert.ok(small.scale <= 1.25);
  assert.ok(Math.abs(small.x - (1180 - 400 * small.scale) / 2) < 0.2);
});

test("clampPan: dragging can never lose the whole graph off screen", () => {
  const F = loadFlow();
  const far = F.clampPan({ scale: 1, x: -99999, y: 99999 }, 800, 2000, 1000, 600, 120);
  assert.ok(far.x + 800 >= 120, "some of the graph stays visible on the left");
  assert.ok(far.y <= 600 - 120, "some of the graph stays visible at the bottom");
  const ok = F.clampPan({ scale: 1, x: 10, y: -300 }, 800, 2000, 1000, 600, 120);
  assert.deepEqual([ok.x, ok.y], [10, -300], "a normal pan is left alone");
});

test("renderFlow: SVG has no viewBox (screen-pixel transforms) and carries its content size", () => {
  const F = loadFlow();
  const html = F.renderFlow([item({ id: "r1", pursuitId: "p1", pursuitTitle: "Solo", platform: "P1", cocom: "SOCOM" })], { statusTone: STATUS_TONE, cocomOrder: COCOMS });
  const svg = (html.match(/<svg class="rmf-svg"[^>]*>/) || [""])[0];
  assert.ok(svg, "flow svg present");
  assert.ok(!/viewBox=/.test(svg), "no viewBox: a viewBox scales the graph down a second time on top of the zoom");
  assert.match(svg, /data-rmf-w="\d+(\.\d)?" data-rmf-h="\d+(\.\d)?"/);
});

test("layoutGraph: many opportunities feeding a few platforms line each platform up with its own block", () => {
  const F = loadFlow();
  const items: any[] = [];
  const plats = ["Cyber", "DISA Net", "Spectrum", "Tactical Comms"];
  for (let i = 0; i < 36; i++) {
    items.push(item({ id: `r${i}`, pursuitId: `p${i}`, pursuitTitle: `Pursuit ${String(i).padStart(2, "0")}`, platform: plats[i % 4], cocom: i % 2 ? "SOCOM" : "Other" }));
  }
  const layout = F.layoutGraph(F.buildGraph(items, { statusTone: STATUS_TONE, cocomOrder: COCOMS }));
  const opps = layout.nodes.filter((n: any) => n.col === 0);
  for (const p of layout.nodes.filter((n: any) => n.col === 1)) {
    const mine = opps.filter((o: any) => p.node.itemIds.some((id: string) => o.node.itemIds.includes(id)));
    const ys = mine.map((o: any) => o.y);
    // The platform sits within the vertical band of its own opportunities (the old layout centered it
    // on the whole column, so every edge fanned in from far away).
    assert.ok(p.y >= Math.min(...ys) - 1 && p.y <= Math.max(...ys) + 1, `${p.node.label} is level with its opportunities`);
    // ...and those opportunities are one contiguous block.
    const idx = mine.map((o: any) => opps.indexOf(o)).sort((a: number, b: number) => a - b);
    assert.equal(idx[idx.length - 1] - idx[0], idx.length - 1, `${p.node.label}'s opportunities are grouped`);
  }
});

test("layoutGraph: an empty Opportunities column takes no width", () => {
  const F = loadFlow();
  const layout = F.layoutGraph(F.buildGraph([item({ id: "r1", platform: "P1", cocom: "SOCOM" })], {}));
  const plat = layout.nodes.find((n: any) => n.col === 1);
  assert.equal(plat.x, 32, "platforms start at the left edge when no pursuits are linked");
  const html = F.renderFlow([item({ id: "r1", platform: "P1", cocom: "SOCOM" })], {});
  assert.ok(!html.includes(">Opportunities<"), "no header over an empty column");
});

test("static index.html does not load /roadmap-flow.js (the server injects it only when ROADMAP_FLOW_ENABLED is on)", () => {
  const html = read("index.html");
  assert.ok(html.includes('<script src="/roadmap.js"></script>'));
  assert.ok(!html.includes("roadmap-flow.js"), "static HTML stays unchanged; script is injected by renderPage");
});

test("roadmap.js: Timeline/Board stay intact (add-only), Flow mode added, timeline remains the default", () => {
  const roadmap = read("roadmap.js");
  assert.match(roadmap, /closest\("\[data-rm-mode\]"\)/);
  for (const m of ["timeline", "board", "flow"]) assert.ok(roadmap.includes(`"${m}"`), m);
  assert.match(roadmap, /function renderTimeline\(/);
  assert.match(roadmap, /function renderBoard\(/);
  assert.match(roadmap, /\.roadmapFlow\.renderFlow/);
  assert.match(roadmap, /\.roadmapFlow\.mountFlow/);
  // Timeline is still the fallback for anything unrecognized (including a missing roadmapFlow module).
  assert.match(roadmap, /return "timeline"/);
});

test("styles.css: .rmf- flow styles appended, no existing rules touched, no network image/font URLs", () => {
  const css = read("styles.css");
  assert.match(css, /\/\* ---------- roadmap flow view ---------- \*\//);
  assert.ok((css.match(/\.rmf-[\w-]+/g) || []).length > 10);
  assert.ok(!/url\(\s*['"]?https?:/i.test(css), "no network-fetched CSS assets");
});
