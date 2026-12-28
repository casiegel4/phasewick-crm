// Mirrored data visualization & record scannability tests for Worker suite.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function loadCharts(extra: Record<string, any> = {}) {
  const ctx: any = { window: { App: {} }, globalThis: {}, ...extra };
  ctx.globalThis = ctx;
  vm.runInNewContext(read("charts.js"), ctx, { filename: "charts.js" });
  return ctx.__phasewickCharts;
}

function loadUiKit() {
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtDate: (s: string) => `D:${s}`, fmtNum: (n: unknown) => String(n) };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  const doc: any = { getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  vm.runInContext(read("ui-kit.js"), vm.createContext({ window: win, document: doc, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  return App.ui;
}

test("scoreRing: draws proportional SVG arc, clamps extremes, sanitizes tones, no NaN", () => {
  const charts = loadCharts();
  const full = charts.scoreRing({ score: 85, max: 100, size: 68, stroke: 6, tone: "ok" });
  assert.match(full, /<svg class="score-ring-svg score-ring-ok" viewBox="0 0 68 68" width="68" height="68"/);
  assert.ok(full.includes('class="score-ring-track"'));
  assert.match(full, /class="score-ring-arc"[^>]*stroke-dasharray="[\d.]+ [\d.]+"[^>]*transform="rotate\(-90 34 34\)"/);
  assert.ok(!/NaN|Infinity|onclick=/i.test(full));

  const zero = charts.scoreRing({ score: 0, tone: "warn" });
  assert.ok(zero.includes("score-ring-track") && !zero.includes("score-ring-arc"));

  const over = charts.scoreRing({ score: 150, max: 100, tone: 'bad" onclick="x' });
  assert.ok(over.includes("score-ring-muted") && !over.includes("onclick"));
});

test("pipelineFunnel: renders centered tapered SVG funnel, conversion %, closed outcomes, sr-only table, and escapes input", () => {
  const charts = loadCharts();
  const html = charts.pipelineFunnel({
    title: "Funnel <script>x</script>",
    stages: [
      { stage: "Identified", open: true, count: 10, value: 5000000, placeholders: 1 },
      { stage: "Capture <b>", open: true, count: 5, value: 3000000, placeholders: 0 },
      { stage: "Proposal", open: true, count: 0, value: 0, placeholders: 0 },
      { stage: "Won", open: false, count: 3, value: 4200000, placeholders: 0 },
      { stage: "Lost", open: false, count: 1, value: 800000, placeholders: 0 }
    ]
  });
  assert.match(html, /<svg class="chart-svg funnel-svg" viewBox="0 0 \d+ \d+"[^>]*role="img" aria-label="/);
  assert.ok(html.includes("<title>Funnel &lt;script&gt;x&lt;/script&gt;</title>"));
  assert.ok(html.includes("Capture &lt;b&gt;") && !html.includes("<b>") && !html.includes("<script>"));
  assert.equal((html.match(/<polygon class="funnel-stage-bar /g) || []).length, 2);
  assert.ok(html.includes("50% of Identified"));
  assert.ok(html.includes("<strong>Win rate</strong> 75%"));
  assert.ok(html.includes('<div class="sr-only"><table>'));
  assert.ok(!/NaN|Infinity|https?:\/\/|onclick=/i.test(html));
});

test("chart popovers: interactive bars carry escaped tip attrs and delegated controller works safely", () => {
  const charts = loadCharts();
  const bar = charts.barChart({
    title: "Revenue",
    series: [{ label: "TCV", cls: "chart-bar-a" }],
    buckets: [{ label: 'FY27 "quoted" <img>', values: [1250000] }]
  });
  assert.ok(bar.includes('data-chart-tip-title="FY27 &quot;quoted&quot; &lt;img&gt;"'));
  assert.ok(bar.includes('data-chart-tip-swatch="chart-bar-a"') && bar.includes('tabindex="0"'));

  const listeners: Record<string, Function[]> = {};
  const winListeners: Record<string, Function[]> = {};
  const makeEl = (tag: string) => {
    const classes = new Set<string>();
    return {
      tag, className: "", hidden: false, textContent: "", style: {} as Record<string, string>,
      attrs: {} as Record<string, string>, children: [] as any[], isConnected: true, offsetWidth: 160, offsetHeight: 48,
      setAttribute(k: string, v: string) { this.attrs[k] = String(v); },
      getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; },
      appendChild(c: any) { this.children.push(c); return c; },
      classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c) }
    };
  };
  const body = makeEl("body");
  const doc: any = { body, createElement: makeEl, addEventListener(t: string, f: Function) { (listeners[t] ||= []).push(f); } };
  const win: any = { innerWidth: 400, innerHeight: 300, addEventListener(t: string, f: Function) { (winListeners[t] ||= []).push(f); } };
  const fire = (map: Record<string, Function[]>, t: string, ev: any) => { for (const f of map[t] || []) f(ev); };

  charts.bindPopovers(doc, win);
  const target: any = {
    attrs: { "data-chart-tip-title": "<script>bad</script>", "data-chart-tip-value": "$2.5M", "data-chart-tip-meta": "50% of open", "data-chart-tip-swatch": "funnel-c2" },
    getAttribute(k: string) { return this.attrs[k] ?? null; },
    closest(sel: string) { return sel === "[data-chart-tip-title]" ? this : null; },
    getBoundingClientRect: () => ({ left: 360, top: 20, right: 390, bottom: 40, width: 30, height: 20 })
  };

  fire(listeners, "pointerover", { target, clientX: 390, clientY: 15 });
  const pop = body.children[0];
  assert.equal(pop.hidden, false);
  assert.equal(pop._refs.titleEl.textContent, "<script>bad</script>");
  fire(listeners, "keydown", { key: "Escape" });
  assert.equal(pop.hidden, true);
});

test("match-score ring + factor breakdown and color-tiered deadline pills render in client.js helpers", () => {
  const client = read("client.js");
  const charts = loadCharts();
  const sIdx = client.indexOf("  /** Open and not yet responded to");
  const eIdx = client.indexOf("  const errorCard =");
  const slice = client.slice(sIdx, eIdx);
  let dayDelta = 0;
  const App: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, charts, ui: { scoreRing: (n: number) => `<i class="ring">${n}</i>` },
    isOpen: (p: any) => p.stage !== "Won", RESPONDED: ["Submitted"],
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || ""),
    fmtLong: (s: string) => `Long ${s}`, fmtDate: (s: string) => `Fmt ${s}`,
    fmtNum: (n: number) => String(n), plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`,
    daysFrom: () => dayDelta, isHttpUrl: () => false, money: (n: number) => `$${n}`,
    get: () => null, member: () => ({ name: "Alex Example" }), initials: () => "AE",
    db: { profile: { naics: ["541512"], setAsides: ["SDVOSB"], vehicles: ["SEWP"] } },
    score: () => ({
      total: 82, band: { label: "Strong", cls: "b-green" },
      factors: [
        { key: "naics", label: "NAICS fit", points: 30, weight: 30, reason: "Exact match" },
        { key: "vehicle", label: "Route & vehicle", points: 12, weight: 20, reason: "Partial <script>" }
      ]
    })
  };
  const fn = vm.runInContext(
    `(function (A, esc, icon, SA, STAGE_BADGE) {\n${slice}\nreturn { dueTier, dueHTML, when, scoreBadge, whyScore };\n})`,
    vm.createContext({ Object, Array, String, Number, Math })
  );
  const h = fn(App, esc, App.icon, () => true, {});
  assert.ok(h.whyScore({ stage: "Capture" }).includes('<i class="ring">82</i>') && h.whyScore({ stage: "Capture" }).includes('<ul class="why-factors"'), "record page: ring + factor bars");
  assert.ok(h.scoreBadge({ stage: "Capture" }).includes("score-badge-ring"));
  dayDelta = -1;
  assert.ok(h.dueHTML({ due: "2026-12-20", stage: "Capture" }).includes("due-overdue"));
  dayDelta = 4;
  assert.ok(h.dueHTML({ due: "2026-12-20", stage: "Capture" }).includes("due-soon"));
  dayDelta = 10;
  assert.ok(h.dueHTML({ due: "2026-12-20", stage: "Capture" }).includes("due-upcoming"));
});

test("ui.skeleton and styles.css token rules work for both brands in light and dark", () => {
  const ui = loadUiKit();
  for (const kind of ["list", "table", "cards", "chart", "page", "text"]) {
    const html = ui.skeleton(kind, { label: `Loading ${kind}` });
    assert.ok(html.includes('aria-busy="true"') && html.includes("skel-shimmer"), kind);
  }
  const css = read("styles.css");
  const added = css.slice(css.indexOf("/* ========== Data visualization & record scannability"));
  assert.doesNotMatch(added, /#[0-9a-f]{3,8}\b/i);
  assert.match(added, /@keyframes skel-shimmer/);
});

test("funnelOtherStages: counts open pursuits outside the mode's stage list, only when there are some", () => {
  const charts = loadCharts();
  const known = ["Identified", "Capture", "Won", "Lost"], closed = ["Won", "Lost"];
  assert.equal(charts.funnelOtherStages([], known, closed), null);
  assert.equal(charts.funnelOtherStages([{ stage: "Identified" }, { stage: "Won" }], known, closed), null, "known stages never count as other");
  const other = charts.funnelOtherStages([
    { stage: "Identified" },
    { stage: "Qualifying", valuation: { value: 1200000 } },
    { stage: "Proposal", valuation: { placeholder: true } },
    { stage: "Submitted", valuation: { value: "300000" } },
    { stage: "Lost" }
  ], known, closed);
  assert.deepEqual({ ...other }, { stage: "Other stages", open: true, other: true, count: 3, value: 1500000, placeholders: 1 });
  assert.equal(charts.funnelOtherStages(null, null, null), null);
});

test("pipelineFunnel: an Other stages row sits last among open rows, counts toward open share, and has no conversion ratio", () => {
  const charts = loadCharts();
  const other = charts.funnelOtherStages([{ stage: "Qualifying" }, { stage: "Qualifying" }], ["Identified", "Won"], ["Won"]);
  const html = charts.pipelineFunnel({
    stages: [
      { stage: "Identified", open: true, count: 2, value: 0, placeholders: 0 },
      other,
      { stage: "Won", open: false, count: 1, value: 0, placeholders: 0 }
    ]
  });
  assert.equal((html.match(/<polygon class="funnel-stage-bar /g) || []).length, 2);
  assert.ok(html.indexOf("Identified") < html.indexOf("Other stages"));
  assert.ok(html.includes("50% of open"), "other pursuits are part of the open total");
  assert.ok(!html.includes("of Identified"), "no step-to-step ratio for the Other stages row");
  assert.ok(/<th scope="row">Other stages<\/th><td>2<\/td>/.test(html));
  const without = charts.pipelineFunnel({ stages: [{ stage: "Identified", open: true, count: 2 }] });
  assert.ok(!without.includes("Other stages"));
});

test("client.js pipeline results adds the Other stages bucket; dashboard has no dead funnel comment block", () => {
  const client = read("client.js");
  assert.match(client, /funnelOtherStages\(list, A\.STAGES, A\.CLOSED\)[\s\S]{0,80}fStages\.push\(otherStages\)/);
  assert.ok(!client.includes("Kept from PR #70 for reference only"));
  assert.ok(!client.includes("// const stageMiniSvg"));
});

test("due-soon and due-upcoming pills keep their own colors after the plain .when color", () => {
  const base = read("styles.css");
  const colorOf = (css: string, sel: string) => {
    const m = css.match(new RegExp(`${sel.replace(/[.\-]/g, "\\$&")}\\s*\\{[^}]*?[^-]color:\\s*([^;}]+)`));
    return m && m[1].trim();
  };
  const generic = base.indexOf(".when {");
  assert.ok(generic > 0);
  for (const [cls, tok] of [["due-soon", "var(--warn)"], ["due-upcoming", "var(--info)"]]) {
    assert.ok(base.indexOf(`.when.${cls} {`) > generic, `${cls} rule comes after the generic .when color`);
    assert.equal(colorOf(base, `.when.${cls}`), tok);
  }
});
