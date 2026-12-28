// Phasewick redesign palette: WCAG 2.1 AA contrast for every text and control pair in the IQ Sig tokens
// (app/src/brands/iqsig/public/iq-tokens.css), light and dark. Text needs 4.5:1 on the surface it sits on; focus rings,
// control borders and the active-page marker need 3:1 against what is next to them. The rules that use the palette
// are checked too, so the band, drawer, buttons and Create keep reading these tokens.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..", "src", "brands", "iqsig", "public");
const read = (f: string) => readFileSync(join(dir, f), "utf8");
const tokensCss = read("iq-tokens.css");

/** The `--iq-*` tokens (a #hex color or a var(--iq-*) reference) in the first block whose selector starts with `start`. */
function block(start: string): Record<string, string> {
  const at = tokensCss.indexOf(start);
  assert.ok(at >= 0, `block ${start}`);
  const open = tokensCss.indexOf("{", at), close = tokensCss.indexOf("}", open);
  const out: Record<string, string> = {};
  for (const m of tokensCss.slice(open, close).matchAll(/(--iq-[a-z0-9-]+):\s*(#[0-9a-f]{6}\b|var\(--iq-[a-z0-9-]+\))/gi)) out[m[1]] = m[2].toLowerCase();
  return out;
}
/** Follows var(--iq-*) references to their hex value, as the browser would within one theme. */
const resolve = (t: Record<string, string>) => {
  const out: Record<string, string> = {};
  for (const k of Object.keys(t)) {
    let v = t[k], hops = 0;
    while (v && v.startsWith("var(") && hops++ < 10) v = t[v.slice(4, -1)];
    if (v) out[k] = v;
  }
  return out;
};
const lightRaw = block("body.iq-app {");
const light = resolve(lightRaw);
const dark = resolve({ ...lightRaw, ...block('[data-theme="dark"] body.iq-app,') });

const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
};
export const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// [foreground, background] pairs.
const TEXT: [string, string][] = [
  ["--iq-ink", "--iq-bg"], ["--iq-ink", "--iq-surface"], ["--iq-ink", "--iq-surface-2"], ["--iq-ink", "--iq-surface-sunk"],
  ["--iq-ink-2", "--iq-bg"], ["--iq-ink-2", "--iq-surface"], ["--iq-ink-2", "--iq-surface-sunk"],
  ["--iq-ink-3", "--iq-bg"], ["--iq-ink-3", "--iq-surface"],
  ["--iq-link", "--iq-surface"], ["--iq-link", "--iq-bg"],
  ["--iq-on-action", "--iq-action"], ["--iq-on-action", "--iq-action-hover"],
  ["--iq-action", "--iq-action-soft"], ["--iq-action", "--iq-surface"],
  ["--iq-on-cta", "--iq-cta"], ["--iq-on-cta", "--iq-cta-hover"],
  ["--iq-rail-ink", "--iq-rail-bg"], ["--iq-rail-ink", "--iq-rail-hover"], ["--iq-rail-muted", "--iq-rail-bg"],
  ["--iq-rail-active-ink", "--iq-rail-active-bg"], ["--iq-rail-active-ink", "--iq-rail-hover"],
  ["--iq-orange-ink", "--iq-orange-soft"], ["--iq-orange-ink", "--iq-surface"],
  ["--iq-ok", "--iq-ok-soft"], ["--iq-warn", "--iq-warn-soft"], ["--iq-bad", "--iq-bad-soft"], ["--iq-info", "--iq-info-soft"], ["--iq-neutral", "--iq-neutral-soft"],
  // The band across the top: titles, quiet text, the orange "now" and red "late" labels, and its buttons.
  ["--iq-band-ink", "--iq-band"], ["--iq-band-ink", "--iq-band-2"], ["--iq-band-muted", "--iq-band"], ["--iq-band-muted", "--iq-band-2"],
  ["--iq-band-now", "--iq-band"], ["--iq-band-bad", "--iq-band"], ["--iq-band-bad", "--iq-band-2"],
  ["--iq-on-band-btn", "--iq-band-btn"], ["--iq-on-band-btn", "--iq-band-btn-hover"],
  // Destructive buttons: solid red, its hover, and red text on panels and on its soft hover fill.
  ["--iq-on-danger", "--iq-danger"], ["--iq-on-danger", "--iq-danger-hover"],
  ["--iq-danger-ink", "--iq-surface"], ["--iq-danger-ink", "--iq-surface-2"], ["--iq-danger-ink", "--iq-bg"], ["--iq-danger-ink", "--iq-danger-soft"],
  // Pipeline funnel: the stage count printed on each step of the indigo ramp.
  ...[1, 2, 3, 4, 5, 6].map(n => [`--iq-on-funnel-${n}`, `--iq-funnel-${n}`] as [string, string])
];
const NON_TEXT: [string, string][] = [
  ["--iq-ring", "--iq-surface"], ["--iq-ring", "--iq-bg"],
  ["--iq-control-line", "--iq-surface"], ["--iq-control-line", "--iq-bg"], ["--iq-control-line", "--iq-surface-2"],
  ["--iq-rail-ring", "--iq-rail-bg"], ["--iq-rail-ring", "--iq-rail-active-bg"],
  ["--iq-rail-marker", "--iq-rail-active-bg"], ["--iq-rail-marker", "--iq-rail-bg"],
  ["--iq-cta", "--iq-surface"],
  ["--iq-band-ring", "--iq-band"], ["--iq-band-ring", "--iq-band-2"], ["--iq-band-control", "--iq-band"], ["--iq-band-control", "--iq-band-2"],
  ["--iq-orange", "--iq-band"], ["--iq-cta", "--iq-band"],
  // The red border on fields with an error, and the red button edge, against the panels they sit on.
  ["--iq-danger", "--iq-surface"], ["--iq-danger", "--iq-surface-2"], ["--iq-danger", "--iq-bg"]
];

for (const [name, t] of [["light", light], ["dark", dark]] as const) {
  test(`palette (${name}): every token in the checked pairs is defined as a hex color`, () => {
    for (const [fg, bg] of TEXT.concat(NON_TEXT)) {
      assert.match(t[fg] || "", /^#[0-9a-f]{6}$/, `${fg} (${name})`);
      assert.match(t[bg] || "", /^#[0-9a-f]{6}$/, `${bg} (${name})`);
    }
  });
  test(`palette (${name}): text pairs meet WCAG AA 4.5:1`, () => {
    for (const [fg, bg] of TEXT) {
      const r = contrast(t[fg], t[bg]);
      assert.ok(r >= 4.5, `${fg} ${t[fg]} on ${bg} ${t[bg]} is ${r.toFixed(2)}:1 (${name})`);
    }
  });
  test(`palette (${name}): focus rings, control borders and markers meet 3:1`, () => {
    for (const [fg, bg] of NON_TEXT) {
      const r = contrast(t[fg], t[bg]);
      assert.ok(r >= 3, `${fg} ${t[fg]} against ${bg} ${t[bg]} is ${r.toFixed(2)}:1 (${name})`);
    }
  });
}

test("palette: the bar is deep indigo, panels are white and the page behind them is a light grey", () => {
  assert.equal(light["--iq-band"], light["--iq-rail-bg"], "the bar and the sign-in panel are one color");
  assert.ok(lum(light["--iq-rail-bg"]) < 0.03, "the band is dark");
  const n = parseInt(light["--iq-rail-bg"].slice(1), 16);
  assert.ok((n & 255) > ((n >> 16) & 255) && (n & 255) > ((n >> 8) & 255), "the band is blue-violet (indigo)");
  assert.equal(light["--iq-surface"], "#ffffff");
  assert.ok(lum(light["--iq-bg"]) > 0.85 && lum(light["--iq-bg"]) < 1, "the page is a light grey, so white panels stand out");
  assert.equal(light["--iq-band"], "#1b1443", "the guide's indigo");
  assert.equal(light["--iq-action"], "#6338f0", "primary buttons are the guide's violet");
  assert.equal(light["--iq-cta"], "#f95e08", "Create is the guide's orange");
});

test("palette: the rules use the tokens (All pages, primary and CTA buttons, Create, inputs)", () => {
  const shell = read("iq-shell.css"), comps = read("iq-components.css");
  assert.match(shell, /#rail:is\(:hover, :focus-within\) \{[^}]*background: var\(--iq-surface\);/);
  assert.match(shell, /#rail a\[aria-current="page"\] \{[^}]*background: var\(--iq-action-soft\);[^}]*color: var\(--iq-action\);/);
  assert.match(shell, /#rail a:focus-visible \{ outline: 2px solid var\(--iq-ring\);/);
  assert.match(shell, /\.top-create \{[^}]*background: var\(--iq-cta\);[^}]*color: var\(--iq-on-cta\);/);
  assert.match(comps, /body\.iq-app \.btn \{[^}]*background: var\(--iq-action\);[^}]*color: var\(--iq-on-action\);/);
  assert.match(comps, /body\.iq-app \.btn\.cta \{ background: var\(--iq-cta\);[^}]*color: var\(--iq-on-cta\); \}/);
  assert.match(comps, /border-color: var\(--iq-control-line\);/);
  // No hard-coded colors in the shell and component sheets: every color is a token.
  for (const [f, css] of [["iq-shell.css", shell], ["iq-components.css", comps]]) assert.doesNotMatch(css, /#[0-9a-f]{3,6}\b/i, f);
});
