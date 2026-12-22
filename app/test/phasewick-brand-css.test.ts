// Polish pass: the self-hosted IBM Plex Sans font (it replaced Inter in the redesign), the whole-pixel type scale and icon reorder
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


test("IBM Plex Sans is self-hosted: @font-face points at files that exist, the body stack starts with it, and Inter is gone", () => {
  const styles = read("styles.css");
  const urls = [...styles.matchAll(/url\("(\/fonts\/[^"]+\.woff2)"\)/g)].map(m => m[1]);
  assert.deepEqual(urls, ["regular", "medium", "semibold", "bold", "italic"].map(w => `/fonts/ibm-plex-sans-${w}.woff2`));
  for (const u of urls) {
    const buf = fs.readFileSync(path.join(PUBLIC, u));
    assert.equal(buf.subarray(0, 4).toString("latin1"), "wOF2", `${u} is a WOFF2 file`);
  }
  assert.equal((styles.match(/font-family: "IBM Plex Sans";/g) || []).length, 5, "one face each for 400, 500, 600, 700 and italic");
  assert.match(read("fonts/ibm-plex-sans-LICENSE.txt"), /SIL Open Font License, Version 1\.1/);
  assert.match(styles, /body \{[^}]*font-family: "IBM Plex Sans", "Segoe UI"/);
  assert.match(styles, /font-display: swap/);
  assert.ok(!fs.readdirSync(path.join(PUBLIC, "fonts")).some(f => /inter/i.test(f)), "no Inter files left");
  for (const f of ["styles.css", "iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"]) assert.doesNotMatch(read(f), /\bInter\b/, `${f}: no Inter`);
});

test("type scale: every px font size in the app sheets is a whole pixel on the shared scale", () => {
  const scale = new Set([8, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 30, 32, 34]);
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

test("the page area keeps its full width: a size-contained #view with auto margins also sets width: 100%", () => {
  // #view is a size container, so its width can't come from its content. In the .main column, auto side margins turn
  // off stretching, and without an explicit width the page collapses to its padding (one letter per line).
  assert.match(read("styles.css"), /#view \{ container: view \/ inline-size; \}/);
  for (const f of ["styles.css", "iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"]) {
    for (const m of read(f).matchAll(/([^{}]*#view)\s*\{([^}]*)\}/g)) {
      if (/margin:\s*0 auto|margin-(left|right|inline):\s*auto/.test(m[2])) assert.match(m[2], /(^|;)\s*width:\s*100%/, `${f}: ${m[1].trim()} centers #view, so it needs width: 100%`);
    }
  }
  assert.match(read("iq-shell.css"), /body\.iq-app:not\(\.iq-auth\) #view \{ width: 100%; max-width: 1440px; margin: 0 auto;/);
});
