// Self-hosted SVG charts helper (app/public/charts.js): accessibility, escaping, compact money, and index.html script loading.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");

function loadCharts() {
  const ctx: any = { window: { App: {} }, globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(read("charts.js"), ctx, { filename: "charts.js" });
  return ctx.__phasewickCharts;
}

test("charts.js: barChart and horizontalBarChart produce accessible, escaped inline SVG with visually-hidden data tables", () => {
  const charts = loadCharts();
  assert.equal(charts.compactMoney(1250000), "$1.3M");
  assert.equal(charts.compactMoney(450000), "$450K");
  assert.equal(charts.compactMoney(800), "$800");

  const bar = charts.barChart({
    title: "TCV & Target <script>alert(1)</script>",
    series: [{ label: "TCV", cls: "chart-bar-a" }, { label: "Target $", cls: "chart-bar-b" }],
    buckets: [
      { label: "FY2026", values: [1000000, 100000] },
      { label: "FY2027 <b>", values: [2500000, 375000] }
    ]
  });
  assert.match(bar, /<svg class="chart-svg" viewBox="0 0 \d+ \d+"[^>]*role="img" aria-label="/);
  assert.ok(bar.includes("<title>TCV &amp; Target &lt;script&gt;alert(1)&lt;/script&gt;</title>"));
  assert.ok(bar.includes('<div class="sr-only"><table>'));
  assert.ok(bar.includes("FY2027 &lt;b&gt;") && !bar.includes("<b>") && !bar.includes("<script>"));
  assert.ok(!/NaN|Infinity|https?:\/\/|onclick=/i.test(bar));

  const hbar = charts.horizontalBarChart({
    title: "Pipeline by stage",
    valueLabel: "Pursuits",
    items: [
      { label: "Capture", value: 4, secondary: "$2M" },
      { label: "Won <img onerror=1>", value: 2, muted: true }
    ]
  });
  assert.match(hbar, /<svg class="chart-svg"[^>]*role="img" aria-label="/);
  assert.ok(hbar.includes('<div class="sr-only"><table>'));
  assert.ok(hbar.includes("chart-bar-muted"));
  assert.ok(hbar.includes("Won &lt;img onerror=1&gt;") && !hbar.includes("<img"));
  assert.ok(!/NaN|Infinity|https?:\/\/|onclick=/i.test(hbar));
});

test("index.html loads /charts.js and /roadmap.js as self-hosted scripts", () => {
  const html = read("index.html");
  assert.ok(html.includes('<script src="/charts.js"></script>'));
  assert.ok(html.includes('<script src="/roadmap.js"></script>'));
  assert.ok(html.indexOf('/charts.js') < html.indexOf('/client.js'), "charts.js loads before client.js");
});
