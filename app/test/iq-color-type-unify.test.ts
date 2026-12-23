// One indigo, one orange, one type scale and a funnel in the Home dashboard's colors (Phasewick audit, Dec 22, 2026).
// Before this change the shared sheet (public/styles.css) and the IQ Sig sheets each had their own indigo (#33286b vs
// #3a2f72), orange (#ef7b2b vs #ff8a3d) and heading sizes (22 vs 24px page title, 28 vs 32px KPI), so pages drawn by
// shared rules looked slightly off next to the IQ Sig ones, and the pipeline funnel cycled rainbow chart colors while
// Home uses one indigo ramp. Static checks on the CSS and charts.js, no browser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const appDir = join(import.meta.dirname, "..");
const iqDir = join(appDir, "src", "brands", "iqsig", "public");
const shared = readFileSync(join(appDir, "public", "styles.css"), "utf8");
const tokensCss = readFileSync(join(iqDir, "iq-tokens.css"), "utf8");
const dashCss = readFileSync(join(iqDir, "iq-dashboard.css"), "utf8");

/** Custom properties (any value) in the first rule whose selector starts with `start`, in `css`. */
function block(css: string, start: string): Record<string, string> {
  const at = css.indexOf(start);
  assert.ok(at >= 0, `block ${start}`);
  const open = css.indexOf("{", at), close = css.indexOf("}", open);
  const out: Record<string, string> = {};
  for (const m of css.slice(open + 1, close).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gi)) out[m[1]] = m[2].trim().toLowerCase();
  return out;
}
const resolve = (t: Record<string, string>, v: string) => {
  let hops = 0;
  while (v && v.startsWith("var(") && hops++ < 10) v = t[v.slice(4, -1)];
  return v;
};
const iqLight = block(tokensCss, "body.iq-app {");
const iqDark = { ...iqLight, ...block(tokensCss, '[data-theme="dark"] body.iq-app,') };
const alias = block(tokensCss, "body.iq-app,\n[data-theme");
const sharedLight = block(shared, ":root {");
const sharedDark = { ...sharedLight, ...block(shared, '[data-theme="dark"] {') };

const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// Shared name -> IQ Sig token it must point at on the signed-in app.
const COLOR_ALIASES: Record<string, string> = {
  "--primary": "--iq-action", "--primary-hover": "--iq-action-hover", "--primary-soft": "--iq-action-soft", "--on-primary": "--iq-on-action",
  "--link": "--iq-link", "--focus-ring": "--iq-ring", "--topbar-ring": "--iq-ring",
  "--orange": "--iq-orange", "--orange-ink": "--iq-orange-ink", "--orange-soft": "--iq-orange-soft", "--on-orange": "--iq-on-cta",
  "--c1": "--iq-chart-1",
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap(n => [[`--funnel-${n}`, `--iq-funnel-${n}`], [`--on-funnel-${n}`, `--iq-on-funnel-${n}`]]))
};
const TYPE_ALIASES: Record<string, string> = {
  "--fs-page": "--iq-fs-page", "--lh-page": "--iq-lh-page", "--fs-record": "--iq-fs-title", "--lh-record": "--iq-lh-title",
  "--fs-card": "--iq-fs-card", "--lh-card": "--iq-lh-card", "--fs-body": "--iq-fs-body", "--lh-body": "--iq-lh-body",
  "--fs-table": "--iq-fs-small", "--lh-table": "--iq-lh-small", "--fs-meta": "--iq-fs-label", "--lh-meta": "--iq-lh-label",
  "--fs-label": "--iq-fs-label", "--lh-label": "--iq-lh-label", "--fs-kpi": "--iq-fs-kpi", "--lh-kpi": "--iq-lh-kpi"
};

test("the signed-in app points the shared color and type tokens at the IQ Sig tokens", () => {
  for (const [name, iq] of Object.entries({ ...COLOR_ALIASES, ...TYPE_ALIASES })) assert.equal(alias[name], `var(${iq})`, name);
});

test("styles.css keeps the same values as the IQ Sig tokens, light and dark, for pages drawn without the IQ Sig sheets", () => {
  for (const [name, iq] of Object.entries({ ...COLOR_ALIASES, ...TYPE_ALIASES })) {
    assert.equal(sharedLight[name], resolve(iqLight, `var(${iq})`), `${name} (light)`);
    if (name.startsWith("--fs-") || name.startsWith("--lh-") || name === "--orange-ink" || name === "--orange-soft" || name === "--on-orange") continue;
    assert.equal(sharedDark[name], resolve(iqDark, `var(${iq})`), `${name} (dark)`);
  }
});

test("one orange: the sidebar marker, chart highlight, shared --orange and the wordmark's orange are the same color", () => {
  for (const [name, t, s] of [["light", iqLight, sharedLight], ["dark", iqDark, sharedDark]] as const) {
    const orange = resolve(t, "var(--iq-orange)");
    assert.match(orange, /^#[0-9a-f]{6}$/, name);
    assert.equal(resolve(t, "var(--iq-rail-marker)"), orange, `rail marker (${name})`);
    assert.equal(resolve(t, "var(--iq-chart-hi)"), orange, `chart highlight (${name})`);
    assert.equal(s["--orange"], orange, `--orange (${name})`);
    assert.equal(s["--wm-b"], orange, `wordmark orange (${name})`);
  }
  // the old second orange is gone from the app sheets
  for (const css of [shared, tokensCss]) assert.doesNotMatch(css, /#ff8a3d/i);
});

test("one indigo: the old shared indigos are gone from styles.css", () => {
  assert.doesNotMatch(shared, /#33286b|#453a8c|#a99ef0|#efedf8/i);
});

test("one type scale: Home's hero and KPI numbers use the scale's line heights, not their own", () => {
  assert.doesNotMatch(dashCss, /line-height:\s*\d+px/, "iq-dashboard.css sets no px line heights of its own");
  assert.doesNotMatch(dashCss, /font-size:\s*24px/, "the small-screen hero title is on the scale too");
  assert.match(shared, /^\.modal-head h2 \{ font-size: var\(--fs-record\); line-height: var\(--lh-record\);/m);
  assert.match(shared, /^\.today-title \{[^}]*font-size: var\(--fs-card\);/m);
  assert.match(shared, /^\.fr-title \{[^}]*font-size: var\(--fs-card\);/m);
});

test("funnel ramp: each step's count reads at 4.5:1, neighbors differ by 1.25:1, and it starts at Home's indigo", () => {
  for (const [name, t] of [["light", iqLight], ["dark", iqDark]] as const) {
    const steps = [1, 2, 3, 4, 5, 6].map(n => resolve(t, `var(--iq-funnel-${n})`));
    assert.equal(steps[0], resolve(t, "var(--iq-chart-1)"), `first step is Home's indigo (${name})`);
    steps.forEach((c, i) => {
      assert.match(c, /^#[0-9a-f]{6}$/, `step ${i + 1} (${name})`);
      const ink = resolve(t, `var(--iq-on-funnel-${i + 1})`);
      assert.ok(contrast(ink, c) >= 4.5, `count on step ${i + 1} is ${contrast(ink, c).toFixed(2)}:1 (${name})`);
      if (i) assert.ok(contrast(c, steps[i - 1]) >= 1.25, `steps ${i} and ${i + 1} are ${contrast(c, steps[i - 1]).toFixed(2)}:1 apart (${name})`);
      // one hue: every step is blue-violet (blue channel highest)
      const n = parseInt(c.slice(1), 16);
      assert.ok((n & 255) > ((n >> 16) & 255) && (n & 255) > ((n >> 8) & 255), `step ${i + 1} is indigo (${name})`);
    });
  }
});

test("funnel CSS: bars and counts use the ramp tokens, never the rainbow chart series", () => {
  for (let n = 1; n <= 6; n++) {
    assert.match(shared, new RegExp(`^\\.funnel-c${n} \\{ fill: var\\(--funnel-${n}\\); \\}$`, "m"));
    assert.match(shared, new RegExp(`^\\.funnel-on-c${n} \\{ fill: var\\(--on-funnel-${n}\\); \\}$`, "m"));
    assert.match(shared, new RegExp(`\\.chart-popover-swatch\\.funnel-c${n} \\{ background: var\\(--funnel-${n}\\); \\}`));
  }
  const funnelRules = shared.split("\n").filter(l => /^\.(funnel-|chart-popover-swatch\.funnel)/.test(l)).join("\n");
  assert.doesNotMatch(funnelRules, /var\(--c[0-9]\)/);
  assert.doesNotMatch(shared, /^\.funnel-bar-num \{[^}]*fill:/m, "the count color comes from the step, not one fixed color");
});

test("pipelineFunnel: stages run down the ramp in order, the count gets the step's ink, and long funnels still end light", () => {
  const ctx: any = { window: { App: {} } };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(join(appDir, "public", "charts.js"), "utf8"), ctx, { filename: "charts.js" });
  const charts = ctx.__phasewickCharts;
  const stages = (n: number) => Array.from({ length: n }, (_, i) => ({ stage: `S${i + 1}`, count: 40 - i * 3, value: 1000, open: true }));
  const bars = (html: string) => [...html.matchAll(/<polygon class="funnel-stage-bar (funnel-c\d) chart-tip-target"/g)].map(m => m[1]);
  const inks = (html: string) => [...html.matchAll(/<text class="funnel-bar-num (funnel-on-c\d)"/g)].map(m => m[1]);

  const six = charts.pipelineFunnel({ stages: stages(6) });
  assert.deepEqual(bars(six), ["funnel-c1", "funnel-c2", "funnel-c3", "funnel-c4", "funnel-c5", "funnel-c6"]);
  assert.deepEqual(inks(six), ["funnel-on-c1", "funnel-on-c2", "funnel-on-c3", "funnel-on-c4", "funnel-on-c5", "funnel-on-c6"]);
  assert.match(six, /data-chart-tip-swatch="funnel-c3"/);

  const nine = bars(charts.pipelineFunnel({ stages: stages(9) }));
  assert.equal(nine[0], "funnel-c1");
  assert.equal(nine[8], "funnel-c6", "the last stage of a long funnel is the lightest step");
  const idx = nine.map(c => Number(c.slice(-1)));
  assert.ok(idx.every((v, i) => !i || v >= idx[i - 1]), "never goes back to a darker step");
});
