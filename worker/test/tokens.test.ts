import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const css = fs.readFileSync(fileURLToPath(new URL("../../app/public/styles.css", import.meta.url)), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} block`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const light = block(":root");
const dark = { ...light, ...block('[data-theme="dark"]') };

const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const hex = (t: Record<string, string>, name: string) => {
  const v = t[name];
  assert.match(v ?? "", /^#[0-9a-f]{6}$/i, `${name} is a hex color`);
  return v;
};

// [foreground token, background token, minimum ratio]. Text is 4.5:1, borders and focus marks are 3:1.
const PAIRS: [string, string, number][] = [
  ["--text", "--surface", 4.5], ["--text", "--bg", 4.5], ["--muted", "--surface", 4.5], ["--muted", "--bg", 4.5],
  ["--muted", "--surface-2", 4.5], ["--muted", "--surface-3", 4.5], ["--faint", "--surface", 4.5], ["--faint", "--bg", 4.5],
  ["--primary", "--surface", 4.5], ["--primary", "--primary-soft", 4.5], ["--on-primary", "--primary", 4.5], ["--on-primary", "--primary-hover", 4.5],
  ["--link", "--surface", 4.5], ["--link", "--bg", 4.5],
  ["--orange-ink", "--surface", 4.5], ["--orange-ink", "--orange-soft", 4.5],
  ["--ok", "--ok-soft", 4.5], ["--info", "--info-soft", 4.5], ["--warn", "--warn-soft", 4.5], ["--bad", "--bad-soft", 4.5],
  ["--ok", "--surface", 4.5], ["--bad", "--surface", 4.5], ["--warn", "--surface", 4.5],
  ["--topbar-fg", "--topbar-bg", 4.5], ["--topbar-muted", "--topbar-bg", 4.5], ["--topbar-fg", "--topbar-hover", 4.5], ["--topbar-muted", "--topbar-hover", 4.5],
  ["--wm-a", "--topbar-bg", 4.5], ["--wm-b", "--topbar-bg", 2.5], ["--topbar-bg", "--topbar-muted", 4.5],
  // "wick" is the logotype orange (#ef7b2b, 2.79:1 on white): logotypes are exempt from the text rule, so it only has a 2.5:1 floor
  // Create button: indigo primary on the bar, in both themes (text 4.5:1, the button against the bar and the focus ring against the bar 3:1)
  ["--on-primary", "--primary", 4.5], ["--on-primary", "--primary-hover", 4.5], ["--primary", "--topbar-bg", 3], ["--topbar-ring", "--topbar-bg", 3],
  ["--text", "--primary-soft", 4.5],
  ["--line-strong", "--surface", 1.5], ["--primary", "--bg", 4.5],
  // step 13: tone pairs used by the redesigned components, checked in both themes
  ["--on-solid", "--ok", 4.5], ["--on-solid", "--bad", 4.5], ["--toast-ink", "--toast-bg", 4.5], ["--on-orange", "--orange", 4.5],
  ["--text", "--orange-soft", 4.5], ["--orange-ink", "--surface-2", 4.5], ["--text", "--ok-soft", 4.5], ["--text", "--info-soft", 4.5],
  ["--text", "--warn-soft", 4.5], ["--text", "--bad-soft", 4.5], ["--text", "--neutral-soft", 4.5], ["--purple", "--purple-soft", 4.5],
  ["--link", "--primary-soft", 4.5], ["--primary", "--surface-2", 4.5], ["--muted", "--orange-soft", 4.5], ["--orange-ink", "--bg", 4.5],
  // What's new banner: "Show all (n)", the dismiss icon, the heading, the entries and the dates, on the banner tint
  ["--wn-link", "--wn-bg", 4.5], ["--wn-ink", "--wn-bg", 4.5], ["--muted", "--wn-bg", 4.5]
];
for (const [name, theme] of [["light", light], ["dark", dark]] as const) {
  test(`${name} theme: text and brand tokens meet WCAG AA contrast`, () => {
    for (const [fg, bg, min] of PAIRS) {
      const r = ratio(hex(theme, fg), hex(theme, bg));
      assert.ok(r >= min, `${name}: ${fg} on ${bg} is ${r.toFixed(2)}:1, needs ${min}:1`);
    }
  });
}

test("status dot colors that carry meaning alone meet 3:1 against the surface (the warn and orange dots always sit beside text)", () => {
  for (const [name, theme] of [["light", light], ["dark", dark]] as const) {
    for (const dot of ["--ok", "--info", "--bad", "--neutral"]) {
      const r = ratio(hex(theme, dot), hex(theme, "--surface"));
      assert.ok(r >= 3, `${name}: ${dot} on --surface is ${r.toFixed(2)}:1, needs 3:1`);
    }
  }
});

test("spec tokens exist: chrome sizes, radii, controls, shadows, motion and the type scale; legacy names stay as aliases", () => {
  for (const t of ["--topbar-bg", "--topbar-fg", "--topbar-muted", "--topbar-line", "--topbar-hover", "--topbar-ring", "--topbar-shadow", "--rail", "--rail-w", "--rail-w-open", "--topbar-h", "--orange-soft", "--link", "--r-1", "--r-2", "--r-3",
    "--ctl-lg", "--sh-1", "--sh-2", "--sh-3", "--sh-4", "--t-fast", "--t-med", "--ease", "--fs-page", "--fs-body", "--fs-table", "--fs-meta", "--fs-label", "--fs-kpi",
    "--ok", "--info", "--warn", "--warn-dot", "--bad", "--neutral"]) assert.ok(t in light, `${t} defined in :root`);
  assert.equal(light["--rail-w"], "64px");
  assert.equal(light["--rail-w-open"], "232px");
  assert.equal(light["--topbar-h"], "52px");
  assert.equal(light["--primary"], "#3a2f72", "the IQ Sig action indigo (--iq-indigo-700)");
  assert.equal(light["--orange"], "#ef7b2b");
  assert.equal(light["--orange-ink"], "#a8520a");
  assert.equal(light["--topbar-bg"], "#ffffff", "light bar is white");
  assert.equal(block('[data-theme="dark"]')["--topbar-bg"], block('[data-theme="dark"]')["--surface"], "dark bar is the dark surface, no purple band");
  assert.equal(light["--topbar-line"], light["--line"]);
  assert.equal(block('[data-theme="dark"]')["--topbar-line"], block('[data-theme="dark"]')["--line"]);
  for (const t of ["--green", "--red", "--amber", "--radius", "--shadow", "--gray-soft"]) assert.match(light[t], /^var\(--/, `${t} aliases a new token`);
  // the dark block overrides every status color
  const darkOnly = block('[data-theme="dark"]');
  for (const t of ["--ok", "--info", "--warn", "--bad", "--neutral", "--primary", "--orange", "--topbar-bg", "--topbar-fg", "--topbar-hover", "--topbar-ring", "--rail", "--link"]) assert.ok(t in darkOnly, `${t} set for dark`);
});

test("What's new text is drawn with the --wn-* tokens on an opaque --wn-bg, so no color-mix tint can pull the link contrast down", () => {
  assert.match(css, /^\.whats-new \{[^}]*background: var\(--wn-bg\); color: var\(--wn-ink\);/m);
  assert.match(css, /^\.whats-new \.wn-more \{[^}]*color: var\(--wn-link\);/m);
  assert.match(css, /^\.whats-new \.icon-btn \{[^}]*color: var\(--wn-link\);/m);
  assert.match(css, /^\.whats-new \.icon-btn:hover \{[^}]*color: var\(--wn-link\);/m);
  for (const t of [light, dark]) for (const k of ["--wn-bg", "--wn-ink", "--wn-link"]) assert.match(t[k] ?? "", /^#[0-9a-f]{6}$/i, k);
});

test("top bar: dark bar is not purple, the wordmark uses --wm-a and --wm-b on it, and the Create button is indigo, not orange", () => {
  const rgb = (h: string) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const [r, g, b] = rgb(hex(dark, "--topbar-bg"));
  assert.ok(!(b > r + 20 && b > g + 20 && r > 0x10 && b > 0x40 && r < g + 40 && g < b), "dark bar is not a purple/indigo band");
  assert.ok(b - r < 20, "dark bar is a neutral dark surface");
  assert.equal(hex(light, "--wm-a"), "#4a3d9a");
  assert.equal(hex(light, "--wm-b"), "#ef7b2b");
  assert.equal(hex(dark, "--wm-a"), "#b0a6ee");
  assert.equal(hex(dark, "--wm-b"), "#ff9a50");
  assert.doesNotMatch(css, /wm-[ab]-on-bar|--topbar-ink|var\(--topbar\)/, "old on-bar tokens are gone");
  assert.match(css, /^\.topbar :focus-visible \{ box-shadow: 0 0 0 2px var\(--topbar-bg\), 0 0 0 4px var\(--topbar-ring\); \}/m);
  assert.match(css, /^\.top-create \{[^}]*background: var\(--primary\); color: var\(--on-primary\); \}/m);
  assert.match(css, /^\.top-create:hover, \.top-create\[aria-expanded="true"\] \{ background: var\(--primary-hover\); \}/m);
  const topRules = css.split("\n").filter(l => /^\.(topbar|top-btn|user-btn|top-create|avatar-ini)\b/.test(l)).join("\n");
  assert.doesNotMatch(topRules, /orange|rgba\(255/, "no orange or white wash in the top bar rules");
});
