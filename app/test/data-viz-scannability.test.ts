// Data visualization & record scannability: match-score ring with factor breakdown, color-tiered deadline countdown
// pills, custom chart hover/focus popovers, pipeline stage funnel, and shimmer loading skeletons.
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
  assert.ok(zero.includes("score-ring-track") && !zero.includes("score-ring-arc"), "zero score draws track only");

  const over = charts.scoreRing({ score: 150, max: 100, tone: 'bad" onclick="x' });
  assert.ok(over.includes("score-ring-muted"), "unknown tone falls back to muted");
  assert.ok(!over.includes("onclick"));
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
  assert.equal((html.match(/<polygon class="funnel-stage-bar /g) || []).length, 2, "only non-zero open stages draw polygons");
  assert.ok(html.includes('class="funnel-empty-bar chart-tip-target"'), "empty open stage gets calm marker");
  assert.ok(html.includes("50% of Identified"), "conversion ratio included in popover metadata");
  assert.ok(html.includes('class="funnel-closed-strip"'));
  assert.ok(html.includes("funnel-outcome-ok") && html.includes("funnel-outcome-bad"));
  assert.ok(html.includes("<strong>Win rate</strong> 75%"), "win rate derived from Won / (Won + Lost)");
  assert.ok(html.includes('<table class="sr-only">'));
  assert.ok(!/NaN|Infinity|https?:\/\/|onclick=/i.test(html));

  const empty = charts.pipelineFunnel({ stages: [] });
  assert.ok(empty.includes("No pipeline stages to chart."));
});

test("chart popovers: interactive bars carry escaped tip attrs and delegated controller shows/positions/hides safely", () => {
  const charts = loadCharts();
  const bar = charts.barChart({
    title: "Revenue",
    series: [{ label: "TCV", cls: "chart-bar-a" }],
    buckets: [{ label: 'FY27 "quoted" <img>', values: [1250000] }]
  });
  assert.ok(bar.includes('data-chart-tip-title="FY27 &quot;quoted&quot; &lt;img&gt;"'));
  assert.ok(bar.includes('data-chart-tip-value="$1250000"'));
  assert.ok(bar.includes('data-chart-tip-meta="TCV"'));
  assert.ok(bar.includes('data-chart-tip-swatch="chart-bar-a"'));
  assert.ok(bar.includes('tabindex="0"'));

  // Minimal fake DOM to exercise bindPopovers pointerover / pointermove / pointerout / focusin / Escape / scroll.
  const listeners: Record<string, Function[]> = {};
  const winListeners: Record<string, Function[]> = {};
  const makeEl = (tag: string) => {
    const classes = new Set<string>();
    const el: any = {
      tag, className: "", hidden: false, textContent: "", style: {} as Record<string, string>,
      attrs: {} as Record<string, string>, children: [] as any[], isConnected: true, offsetWidth: 160, offsetHeight: 48,
      setAttribute(k: string, v: string) { this.attrs[k] = String(v); },
      getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; },
      appendChild(c: any) { this.children.push(c); return c; },
      classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c) }
    };
    return el;
  };
  const body = makeEl("body");
  const doc: any = {
    body,
    createElement: makeEl,
    addEventListener(t: string, f: Function) { (listeners[t] ||= []).push(f); }
  };
  const win: any = {
    innerWidth: 400, innerHeight: 300,
    addEventListener(t: string, f: Function) { (winListeners[t] ||= []).push(f); }
  };
  const fire = (map: Record<string, Function[]>, t: string, ev: any) => { for (const f of map[t] || []) f(ev); };

  charts.bindPopovers(doc, win);
  const target: any = {
    attrs: {
      "data-chart-tip-title": "<script>bad</script>",
      "data-chart-tip-value": "$2.5M",
      "data-chart-tip-meta": "50% of open",
      "data-chart-tip-swatch": "funnel-c2"
    },
    getAttribute(k: string) { return this.attrs[k] ?? null; },
    closest(sel: string) { return sel === "[data-chart-tip-title]" ? this : null; },
    getBoundingClientRect: () => ({ left: 360, top: 20, right: 390, bottom: 40, width: 30, height: 20 })
  };

  fire(listeners, "pointerover", { target, clientX: 390, clientY: 15 });
  const pop = body.children[0];
  assert.ok(pop && pop.className === "chart-popover" && pop.attrs.role === "tooltip");
  assert.equal(pop.hidden, false);
  assert.equal(pop._refs.titleEl.textContent, "<script>bad</script>", "stored via textContent only");
  assert.equal(pop._refs.valEl.textContent, "$2.5M");
  assert.equal(pop._refs.metaEl.textContent, "50% of open");
  assert.equal(pop._refs.swatch.className, "chart-popover-swatch funnel-c2");
  // Clamped inside 400x300 viewport (M=10, width=160 => max left 230; near top flips below)
  assert.ok(parseInt(pop.style.left, 10) <= 230, `clamped left: ${pop.style.left}`);
  assert.ok(parseInt(pop.style.top, 10) >= 10, `clamped top: ${pop.style.top}`);

  fire(listeners, "keydown", { key: "Escape" });
  assert.equal(pop.hidden, true, "Escape closes popover");

  fire(listeners, "focusin", { target });
  assert.equal(pop.hidden, false, "keyboard focus opens popover");
  fire(winListeners, "scroll", {});
  assert.equal(pop.hidden, true, "scroll dismisses popover");
});

test("match-score ring + factor breakdown and color-tiered deadline pills render in client.js helpers", () => {
  const client = read("client.js");
  const charts = loadCharts();
  const sIdx = client.indexOf("  /** Open and not yet responded to");
  const eIdx = client.indexOf("  const errorCard =");
  assert.ok(sIdx > 0 && eIdx > sIdx, "client helper block found");
  const slice = client.slice(sIdx, eIdx);

  let setAsides = true;
  let dayDelta = 0;
  const App: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, charts,
    isOpen: (p: any) => p.stage !== "Won",
    RESPONDED: ["Submitted"],
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || ""),
    fmtLong: (s: string) => `Long ${s}`,
    fmtDate: (s: string) => `Fmt ${s}`,
    fmtNum: (n: number) => String(n),
    plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`,
    daysFrom: () => dayDelta,
    isHttpUrl: () => false,
    money: (n: number) => `$${n}`,
    get: () => null,
    member: () => ({ name: "Alex Example" }),
    initials: () => "AE",
    db: { profile: { naics: ["541512"], setAsides: ["SDVOSB"], vehicles: ["SEWP"] } },
    score: () => ({
      total: 82,
      band: { label: "Strong", cls: "b-green" },
      factors: [
        { key: "naics", label: "NAICS fit", points: 30, weight: 30, reason: "Exact 6-digit match" },
        { key: "setAside", label: "Set-aside fit", points: 25, weight: 25, reason: "Matches SDVOSB" },
        { key: "vehicle", label: "Route & vehicle", points: 12, weight: 20, reason: "Partial <script>" },
        { key: "time", label: "Time to due", points: 15, weight: 25, reason: "Tight timeline" }
      ]
    })
  };
  const fn = vm.runInContext(
    `(function (A, esc, icon, SA, STAGE_BADGE) {\n${slice}\nreturn { dueTier, dueHTML, when, scoreBadge, whyScore };\n})`,
    vm.createContext({ Object, Array, String, Number, Math })
  );
  const h = fn(App, esc, App.icon, () => setAsides, {});

  // Match-score badge ring in lists; on the record page a horizontal meter + a factor table
  const badge = h.scoreBadge({ stage: "Capture" });
  assert.ok(badge.includes("score-badge-ring") && badge.includes("score-ring-ok") && badge.includes("Match 82"));

  const why = h.whyScore({ stage: "Capture" });
  assert.ok(why.includes('class="score-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="82"') && why.includes("score-meter-fill score-meter-ok"));
  assert.ok(why.includes('style="width:82%"') && why.includes("Fair 60") && why.includes("Strong 80"));
  assert.ok(why.includes('<table class="why-table">') && why.includes('<caption class="sr-only">How the match score adds up</caption>'));
  assert.ok(why.includes('<th scope="row"><span class="why-lbl"><span class="why-factor-dot is-ok" aria-hidden="true"></span>NAICS fit</span>'));
  assert.ok(why.includes('<td class="num why-pts">30<span class="muted"> / 30</span></td>'), "points are right-aligned numbers");
  assert.ok(why.includes('<tfoot><tr><th scope="row">Total</th>'));
  assert.ok(!why.includes("score-ring-svg") && !why.includes('class="why-stack"'), "the record page no longer draws the ring or the stacked bar");
  assert.ok(why.includes("Partial &lt;script&gt;") && !why.includes("<script>"));
  assert.ok(why.includes("why-factor-dot is-ok") && why.includes("why-factor-dot is-warn"));

  setAsides = false;
  const whyNoSa = h.whyScore({ stage: "Capture" });
  assert.ok(!whyNoSa.includes("Set-aside fit"), "set-aside factor hidden in both stack and list when SET_ASIDES_ENABLED is off");

  // Color-tiered deadline pills
  assert.equal(h.dueTier(-2), "overdue");
  assert.equal(h.dueTier(0), "urgent");
  assert.equal(h.dueTier(1), "urgent");
  assert.equal(h.dueTier(5), "soon");
  assert.equal(h.dueTier(10), "upcoming");
  assert.equal(h.dueTier(30), "calm");

  for (const [d, cls, hasDot] of [
    [-3, "due-overdue", true],
    [0, "due-urgent", true],
    [1, "due-urgent", true],
    [4, "due-soon", true],
    [10, "due-upcoming", false],
    [25, "due-calm", false]
  ] as [number, string, boolean][]) {
    dayDelta = d;
    const out = h.dueHTML({ due: "2026-12-20", stage: "Capture" });
    assert.ok(out.includes("due-pill") && out.includes(cls), `days=${d} => ${cls}`);
    assert.equal(out.includes("due-dot"), hasDot, `days=${d} dot=${hasDot}`);
    const wOut = h.when("2026-12-20");
    assert.ok(wOut.includes("due-pill") && wOut.includes(cls), `when(${d}) => ${cls}`);
  }
  assert.ok(h.dueHTML({ due: "2026-12-20", stage: "Won" }).includes("due-closed"));
  assert.ok(!h.dueHTML({ due: "", stage: "Capture" }).includes("due-pill"));
});

test("ui.skeleton: produces accessible shimmer skeletons for every kind and escapes labels", () => {
  const ui = loadUiKit();
  for (const kind of ["list", "table", "cards", "chart", "page", "text"]) {
    const html = ui.skeleton(kind, { count: 3, label: `Loading ${kind} <img onerror=1>` });
    assert.ok(html.includes('class="skel-group" aria-busy="true"'), kind);
    assert.ok(html.includes('role="status"'), kind);
    assert.ok(html.includes("skel-shimmer"), kind);
    assert.ok(html.includes("&lt;img onerror=1&gt;") && !html.includes("<img"), kind);
    assert.ok(!/onclick=/i.test(html), kind);
  }
});

test("styles.css: new data-viz rules are token-only, reduced-motion safe, and carry the data-viz pieces", () => {
  const css = read("styles.css");
  const idx = css.indexOf("/* ========== Data visualization & record scannability");
  assert.ok(idx > 0, "additive CSS block present");
  const added = css.slice(idx);
  assert.doesNotMatch(added, /#[0-9a-f]{3,8}\b/i, "no hardcoded hex colors so the light/dark tokens drive everything");
  assert.doesNotMatch(added, /(?<![-\w])white(?![-\w])/i, "no hardcoded white background (white-space is fine)");
  assert.match(added, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*@keyframes skel-shimmer/);
  assert.match(added, /@media \(forced-colors: active\)/);
  assert.ok(added.includes(".score-ring-arc") && added.includes(".due-pill") && added.includes(".chart-popover") && added.includes(".funnel-stage-bar") && added.includes(".skel-shimmer"));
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
