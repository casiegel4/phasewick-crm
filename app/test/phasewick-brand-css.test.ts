// Polish pass: Phasewick's own brand sheet, the self-hosted Inter font, the whole-pixel type scale and icon reorder
// buttons. Static checks on the public files (no browser).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
// The Phasewick brand sheet is the IQ Sig layer's (app/src/brands/iqsig/public/), served at the same root URL.
const IQSIG_PUBLIC = path.join(APP_ROOT, "src", "brands", "iqsig", "public");
const read = (f: string) => fs.readFileSync(fs.existsSync(path.join(PUBLIC, f)) ? path.join(PUBLIC, f) : path.join(IQSIG_PUBLIC, f), "utf8");
const brand = read("chat-home-phasewick.css");
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const lum = (hex: string) => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("Phasewick brand sheet: no old teal left, and the indigo/orange pairs meet WCAG AA", () => {
  assert.doesNotMatch(noComments(brand), /#035d68|#024a53|#036a75|#08707c|#0b7a87|#096a75|#2a8a94|#4db6c2|#3aa7b3|#6cc3cd|#062428|rgba\(3, ?93, ?104/i);
  const text: [string, string, string][] = [
    ["#4a3d9a", "#f7f4ef", "light link on paper"],
    ["#3a2f72", "#efeae2", "light accent on sidebar"],
    ["#3a2f72", "#efeaff", "light accent on soft"],
    ["#ffffff", "#2b2250", "white on light primary"],
    ["#a99cf0", "#1f1f1f", "dark accent on page"],
    ["#b3a8f3", "#2a2a2a", "dark link on card"],
    ["#a99cf0", "#2a2540", "dark accent on soft"],
    ["#ffffff", "#5b4bc4", "white on dark solid"],
    ["#ffffff", "#4c3db0", "white on dark solid hover"],
    ["#1b1033", "#a99cf0", "ink on dark primary"],
    ["#1b1033", "#ff8a3d", "avatar ink on light orange"],
    ["#1b1033", "#ff9a50", "avatar ink on dark orange"],
  ];
  for (const [fg, bg, what] of text) {
    assert.ok(ratio(fg, bg) >= 4.5, `${what}: ${ratio(fg, bg).toFixed(2)}:1`);
  }
  // Focus rings: 3:1 against the sidebar in both themes.
  assert.ok(ratio("#4a3d9a", "#efeae2") >= 3);
  assert.ok(ratio("#a99cf0", "#181818") >= 3);
});

test("Phasewick brand sheet: every rule repeats a selector the shared sheets already use, so it only recolors", () => {
  const shared = noComments(["chat-home.css", "chat-home-dark.css"].map(read).join("\n")).replace(/\s+/g, " ");
  const selectors = noComments(brand)
    .replace(/@media[^{]+\{/g, "")
    .split("}")
    .map(block => block.split("{")[0])
    .flatMap(sel => sel.split(","))
    .map(s => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  assert.ok(selectors.length > 20);
  for (const sel of selectors) assert.ok(shared.includes(sel), `selector exists in the shared sheets: ${sel}`);
  // Recolor only: no layout, display or sizing properties.
  assert.doesNotMatch(noComments(brand), /\b(display|position|width|height|margin|padding|font-size|grid|flex)\s*:/);
});

test("Inter is self-hosted: @font-face points at files that exist, and the body stack starts with it", () => {
  const styles = read("styles.css");
  const urls = [...styles.matchAll(/url\("(\/fonts\/[^"]+\.woff2)"\)/g)].map(m => m[1]);
  assert.deepEqual(urls, ["/fonts/inter-latin.woff2", "/fonts/inter-latin-ext.woff2"]);
  for (const u of urls) {
    const buf = fs.readFileSync(path.join(PUBLIC, u));
    assert.equal(buf.subarray(0, 4).toString("latin1"), "wOF2", `${u} is a WOFF2 file`);
  }
  assert.match(read("fonts/inter-LICENSE.txt"), /SIL Open Font License, Version 1\.1/);
  assert.match(styles, /body \{[^}]*font-family: "Inter Variable", Inter, "Segoe UI"/);
  assert.match(styles, /font-display: swap/);
});

test("type scale: every px font size in the app sheets is a whole pixel on the shared scale", () => {
  const scale = new Set([8, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 30, 34]);
  for (const f of ["styles.css", "chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css", "chat-home-phasewick.css", "iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"]) {
    for (const m of read(f).matchAll(/font-size:\s*([0-9.]+)px/g)) assert.ok(scale.has(Number(m[1])), `${f}: font-size ${m[1]}px`);
    for (const m of read(f).matchAll(/--fs-[a-z]+:\s*([0-9.]+)px/g)) assert.ok(scale.has(Number(m[1])), `${f}: token ${m[0]}`);
    assert.doesNotMatch(read(f), /font-size:\s*[0-9.]+rem/, `${f}: no rem font sizes`);
  }
});

test("reorder buttons use the arrow icons, not text arrows", () => {
  assert.match(read("core.js"), /arrowUp: '<path/);
  assert.match(read("core.js"), /arrowDown: '<path/);
  for (const f of ["client.js", "clients.js"]) {
    const js = read(f);
    assert.doesNotMatch(js, />[↑↓]<\/button>/, f);
    assert.match(js, /\$\{icon\("arrowUp"\)\}<\/button>/, f);
  }
});
