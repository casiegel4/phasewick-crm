// Static check: Flow (.rmf-*) paints use theme tokens / currentColor, not hard-coded light colors.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");

function rmfBlock(css: string): string {
  const start = css.indexOf("/* ---------- roadmap flow view ---------- */");
  assert.ok(start >= 0, "missing roadmap flow view block");
  const next = css.indexOf("\n/* ----------", start + 1);
  return next >= 0 ? css.slice(start, next) : css.slice(start);
}

/** Literal light-theme / UA-default paints that must not appear in Flow CSS (not CSS keywords like white-space). */
const FORBIDDEN_PAINT = /#fff(?:fff)?\b|#ffffff\b|#000(?:000)?\b|#1b2033\b|#1b1443\b|(?<![-\w])white(?![-\w])|(?<![-\w])black(?![-\w])|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)/i;

test("Flow CSS (.rmf-*) uses tokens/currentColor for node, edge, marker, and SVG text paints", () => {
  const block = rmfBlock(read("styles.css"));
  assert.ok(!FORBIDDEN_PAINT.test(block), "Flow CSS must not hard-code light-theme paints");

  assert.match(block, /\.rmf-card\s*\{[^}]*fill:\s*var\(--surface\)/);
  assert.match(block, /\.rmf-port\s*\{[^}]*fill:\s*var\(--surface\)/);
  assert.match(block, /\.rmf-edge-path\s*\{[^}]*fill:\s*none[^}]*stroke:\s*color-mix\([^;]*var\(--primary\)/);
  assert.match(block, /\.rmf-label\s*\{[^}]*fill:\s*var\(--text\)/);
  assert.match(block, /\.rmf-sublabel\s*\{[^}]*fill:\s*var\(--muted\)/);
  assert.match(block, /\.rmf-col-head\s*\{[^}]*fill:\s*var\(--muted\)/);
  assert.match(block, /\.rmf-edge-pill\s+text\s*\{[^}]*fill:\s*var\(--text\)/);
  assert.match(block, /\.rmf-svg\s*\{[^}]*color:\s*var\(--text\)/);
  assert.match(block, /\.rmf-svg\s+text\s*\{[^}]*fill:\s*currentColor/);
  assert.match(block, /\.rmf-svg\s+marker\s+path,\s*\.rmf-svg\s+marker\s+polygon\s*\{[^}]*fill:\s*color-mix\([^;]*var\(--primary\)/);
  assert.match(block, /\.rmf-status-dot\s*\{[^}]*fill:\s*var\(--neutral\)/);
  assert.match(block, /\.rmf-card\s*\{[^}]*filter:\s*drop-shadow\(var\(--sh-1\)\)/);
});

test("roadmap-flow.js SVG markup does not hard-code light fills/strokes", () => {
  const js = read("roadmap-flow.js");
  // Presentation fills in the Flow script are only fill="none" (glyphs / edge paths).
  const fills = [...js.matchAll(/\bfill\s*=\s*"([^"]*)"/g)].map(m => m[1]);
  assert.ok(fills.length > 0, "expected fill presentation attributes");
  for (const v of fills) {
    assert.equal(v, "none", `unexpected fill="${v}" in roadmap-flow.js`);
  }
  assert.ok(!/\bstroke\s*=\s*"(?!none)[^"]+"/i.test(js), "no hard-coded stroke colors in roadmap-flow.js");
  assert.ok(!FORBIDDEN_PAINT.test(js), "roadmap-flow.js must not embed light-theme hex/rgb paints");
});
