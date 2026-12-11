// Polish pass: the self-hosted Inter font, the whole-pixel type scale and icon reorder
// buttons. Static checks on the public files (no browser).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
// The IQ Sig layer's sheets (app/src/brands/iqsig/public/) are served at the same root URL.
const IQSIG_PUBLIC = path.join(APP_ROOT, "src", "brands", "iqsig", "public");
const read = (f: string) => fs.readFileSync(fs.existsSync(path.join(PUBLIC, f)) ? path.join(PUBLIC, f) : path.join(IQSIG_PUBLIC, f), "utf8");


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
  for (const f of ["styles.css", "iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"]) {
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
