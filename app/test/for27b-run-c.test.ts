// FOR-27b Run C: chip/nav-pin removal, select chevron, tab spacing, overlay scrollbars, Import menu entries.
// Twin: worker/test/for27b-run-c.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

// ---------- C1: the co-branded partner chips are not part of this site ----------
test("C1: no co-brand chips or co-brand styles in this site", () => {
  const client = read("client.js");
  const css = read("styles.css");
  assert.doesNotMatch(client, /cobrand/);
  assert.doesNotMatch(css, /cobrand/);
});

// ---------- C2: Keep navigation off by default; LEGACY_FEATURES=nav-pin restores ----------
test("C2: Keep navigation gated on A.legacy(\"nav-pin\"); navPinned still in prefs base", () => {
  const index = read("index.html");
  const client = read("client.js");
  const core = read("core.js");
  assert.doesNotMatch(index, /rail-pin|Keep navigation|rail-foot/);
  assert.match(client, /A\.legacy\("nav-pin"\)/);
  assert.match(client, /Keep navigation open/);
  assert.match(client, /function applyPin\(/);
  assert.match(core, /navPinned: false/);
  assert.match(client, /void \(A\.prefs && A\.prefs\.navPinned\);/);
});

// ---------- C3: ui-select chevron no-repeat ----------
test("C3: Chat Home .ui-select sets background-repeat no-repeat and size in light and dark", () => {
  const ui = stripComments(read("chat-home-ui.css"));
  const dark = stripComments(read("chat-home-dark.css"));
  const block = (src: string, sel: string) => {
    const re = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}");
    const m = re.exec(src);
    assert.ok(m, `missing rule ${sel}`);
    return m![1]!;
  };
  for (const sel of ["body.chat-shell .ui-select", "body.chat-shell .ui-select.sm", "body.chat-shell .dash-shared-wrap .ui-select"]) {
    const body = block(ui, sel);
    assert.match(body, /background-repeat:\s*no-repeat/);
    assert.match(body, /background-size:\s*12px\s+8px/);
  }
  const darkSel = block(dark, 'html[data-theme="dark"] body.chat-shell .ui-select');
  assert.match(darkSel, /background-repeat:\s*no-repeat/);
  assert.match(darkSel, /background-size:\s*12px\s+8px/);
  const darkSm = block(dark, 'html[data-theme="dark"] body.chat-shell .ui-select.sm');
  assert.match(darkSm, /background-repeat:\s*no-repeat/);
  assert.match(darkSm, /background-size:\s*12px\s+8px/);
});

// ---------- C4: tabs above toolbar spacing ----------
test("C4: bare #view > .view-tabs has 12–16px gap before toolbar (light + chat-home)", () => {
  const css = stripComments(read("styles.css"));
  const ui = stripComments(read("chat-home-ui.css"));
  assert.match(css, /#view > \.view-tabs \{[^}]*margin-bottom:\s*var\(--sp-3\)/);
  assert.match(css, /#view > \.view-tabs \{[^}]*border-bottom:\s*1px solid var\(--line\)/);
  assert.match(ui, /body\.chat-shell #view > \.view-tabs \{[^}]*margin-bottom:\s*var\(--sp-3\)/);
  assert.match(ui, /body\.chat-shell #view > \.view-tabs \{[^}]*border-bottom:\s*var\(--ui-border\)/);
  // --sp-3 is 12px (within 12–16px)
  assert.match(css, /--sp-3:\s*12px/);
});

// ---------- C5: overlay scrollbars ----------
test("C5: styles.css overlay scrollbar rules; thumb transparent by default, colored under .is-scrolling", () => {
  const css = stripComments(read("styles.css"));
  assert.match(css, /--sb-thumb:/);
  assert.match(css, /scrollbar-width:\s*thin/);
  assert.match(css, /scrollbar-color:\s*transparent\s+transparent/);
  assert.match(css, /\*\.is-scrolling\s*\{[^}]*scrollbar-color:\s*var\(--sb-thumb\)\s+transparent/);
  assert.match(css, /::-webkit-scrollbar\s*\{[^}]*width:\s*8px/);
  assert.match(css, /::-webkit-scrollbar-thumb\s*\{[^}]*background-color:\s*transparent/);
  assert.match(css, /\.is-scrolling::-webkit-scrollbar-thumb\s*\{[^}]*background-color:\s*var\(--sb-thumb\)/);
  assert.match(css, /::-webkit-scrollbar-thumb\s*\{[^}]*transition:\s*background-color\s+250ms/);
  // Global reduced-motion block zeroes every transition (including the thumb fade).
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ transition: none !important;/);
  const dark = /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(dark, /--sb-thumb:/);
});

test("C5: scrollbars.js toggles is-scrolling on scroll and clears after fade delay; debounce resets", () => {
  const code = read("scrollbars.js");
  assert.match(code, /FADE_MS\s*=\s*2500/);
  assert.match(code, /capture:\s*true/);
  assert.match(code, /passive:\s*true/);
  assert.match(read("index.html"), /<script src="\/scrollbars\.js"><\/script>/);
  assert.match(read("login.html"), /scrollbars\.js/);
  assert.match(read("logout.html"), /scrollbars\.js/);

  let now = 0;
  const timers = new Map<number, { cb: () => void; at: number }>();
  let nextId = 1;
  const fakeSetTimeout = (cb: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { cb, at: now + ms });
    return id;
  };
  const fakeClearTimeout = (id: number) => { timers.delete(id); };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers.entries()]) {
      if (t.at <= now) { timers.delete(id); t.cb(); }
    }
  };

  class El {
    classList = {
      _s: new Set<string>(),
      add: (c: string) => { this.classList._s.add(c); },
      remove: (c: string) => { this.classList._s.delete(c); },
      contains: (c: string) => this.classList._s.has(c),
    };
    nodeType = 1;
  }
  const target = new El();
  let scrollHandler: ((e: { target: El }) => void) | null = null;
  const document = {
    addEventListener(_type: string, fn: (e: { target: El }) => void, _opts: object) {
      scrollHandler = fn;
    },
  };
  vm.runInNewContext(code, {
    document,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    WeakMap,
    window: {},
  });
  assert.ok(scrollHandler);
  scrollHandler!({ target });
  assert.ok(target.classList.contains("is-scrolling"));
  advance(1000);
  assert.ok(target.classList.contains("is-scrolling"), "still scrolling before fade");
  scrollHandler!({ target }); // debounce reset
  advance(2000);
  assert.ok(target.classList.contains("is-scrolling"), "debounce reset keeps class");
  advance(600);
  assert.ok(!target.classList.contains("is-scrolling"), "removed after 2500ms from last scroll");
});

// ---------- C6: Import data in account + Create menus ----------
test("C6: canSeeImportNav matches sidebar Import; Create + account entries use #/import with divider last", () => {
  const client = read("client.js");
  const ch = read("chat-home.js");
  assert.match(client, /A\.canSeeImportNav\s*=\s*canSeeImportNav/);
  assert.match(client, /A\.can\("import"\)/);
  assert.match(client, /data-qc-import/);
  assert.match(client, /href="#\/import"/);
  assert.match(client, /menu-sep" role="separator"/);
  assert.match(client, /Import data/);
  assert.match(client, /icon\("download"\)/);
  // Create: import is appended after quickCreateItems (last), under a separator
  const rqc = /function renderQuickCreate\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(rqc, /canSeeImportNav\(\)/);
  assert.match(rqc, /menu-sep[\s\S]*data-qc-import[\s\S]*Import data/);
  assert.match(client, /data-import-link/);
  assert.match(ch, /id="ch-import-link"/);
  assert.match(ch, /A\.canSeeImportNav && A\.canSeeImportNav\(\)/);
  assert.match(ch, /Import data/);
});
