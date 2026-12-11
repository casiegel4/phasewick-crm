import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const index = read("index.html");
const client = read("client.js");
const core = read("core.js");
const css = read("styles.css");
const topbar = /<header class="topbar">[\s\S]*?<\/header>/.exec(index)?.[0] ?? "";
const rail = /<aside class="rail" id="rail">[\s\S]*?<\/aside>/.exec(index)?.[0] ?? "";

test("shell markup: top bar first, then rail + page, with every id the scripts and tests rely on", () => {
  assert.ok(index.indexOf('<header class="topbar">') < index.indexOf('<div class="shell" id="shell">'));
  for (const id of ["nav", "view", "toasts", "announcer", "who", "theme-btn", "whats-new", "rail", "rail-toggle", "qc-btn", "qc-menu", "user-btn", "user-menu", "scrim"]) {
    assert.equal((index.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `#${id} appears once`);
  }
  assert.equal((index.match(/id="rail-pin"/g) || []).length, 0, "rail pin control removed");
  assert.match(rail, /<nav id="nav" aria-label="Main"><\/nav>/);
  assert.match(index, /<main id="view" tabindex="-1"><\/main>/);
  assert.match(index, /<a class="skip" href="#view">/);
  assert.match(topbar, /<a class="brand" href="#\/"/);
  assert.match(index, /<div id="announcer" class="sr-only" aria-live="polite" aria-atomic="true">/);
});

test("top bar has Create, the Sample data badge, theme toggle, account menu and Sign out; icon-only buttons are labelled", () => {
  assert.match(topbar, /id="qc-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="qc-menu" aria-label="Create" title="Create"/);
  assert.match(topbar, /id="qc-menu" role="menu"/);
  // The badge itself is a renderPage placeholder (see pr8-lows.test.ts) so it only shows up on the demo instance.
  assert.match(topbar, /\{\{SAMPLE_BADGE\}\}/);
  assert.match(topbar, /id="theme-btn" aria-label="Switch theme"/);
  assert.match(topbar, /id="user-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="user-menu"/);
  assert.match(topbar, /id="user-menu" role="menu"/);
  assert.match(topbar, /role="menuitem" tabindex="-1" data-action="logout">Sign out</);
  assert.match(topbar, /id="rail-toggle" aria-label="Open navigation" title="Open navigation" aria-controls="rail" aria-expanded="false"/);
  assert.doesNotMatch(rail, /rail-pin|Keep navigation/);
  assert.doesNotMatch(index, /rail-foot/);
  assert.doesNotMatch(topbar, /<\/header>[\s\S]+whats-new/, "What's new is not in the bar");
});

test("the Sample data note stays in the page footer; the AI disclosure is behind one short About and privacy link", () => {
  const foot = /<div class="page-foot">[\s\S]*?<\/footer>/.exec(index)?.[0] ?? "";
  // The note itself is a renderPage placeholder (see pr8-lows.test.ts) so it only shows up on the demo instance.
  assert.match(foot, /\{\{SAMPLE_FOOTNOTE\}\}/);
  // FOR-28 G2: the footer shows nothing long; the full text is kept word for word in the About and privacy template.
  assert.match(foot, /<footer class="footer">\{\{APP_NAME\}\}\{\{FOOTER_DATA_NOTE\}\} <button type="button" class="link-btn footer-about" data-action="about-privacy" aria-haspopup="dialog">About and privacy<\/button><\/footer>/);
  assert.match(index, /<template id="about-privacy-tpl"><p class="about-privacy-text">\{\{APP_NAME\}\} makes no outside calls unless an Admin enables AI help, which sends pasted notice text or pursuit details to Anthropic or OpenRouter\. With a SAM\.gov key set, it also pulls public notices from SAM\.gov\.<\/p><\/template>/);
  assert.doesNotMatch(index, /side-foot|class="sidebar"|class="app"/);
});

test("rail groups are Capture, Relationships, Planning, Data and Admin with the same routes and permission filters as before", () => {
  const groups = /const NAV_GROUPS = \[([\s\S]*?)\n  \];/.exec(client)?.[1] ?? "";
  const order = ["", "Capture", "Relationships", "Planning", "Data", "Admin"].map(g => groups.indexOf(`["${g}", [`));
  assert.ok(order.every(i => i >= 0) && [...order].sort((a, b) => a - b).join() === order.join(), "groups in order");
  assert.match(groups, /\["", \[\["home", "Home", "home"\], \["dashboard", "Dashboard", "grid"\]\]\]/);
  assert.match(groups, /\["Capture", \[\["pipeline", "Pipeline", "board"\], \["pursuits", "Pursuits", "list", "", "#\/pursuits", "pipeline"\], \["proposals", "Proposals", "doc"\], \["respond", "Respond-by", "timer"\], \["followups", "Follow-ups", "checkCircle"\], \["calendar", "Calendar", "calendar"\]\]\]/);
  assert.match(groups, /\["Relationships", \[\["partners", "Partners", "partners"\], \["contacts", "Contacts", "user"\]\]\]/);
  assert.match(groups, /\["Planning", \[\["roadmap", "Roadmap", "roadmap"\], \["financial", "Financials", "chart"\]\]\]/);
  assert.match(groups, /\["import", "Import", "download", "import"\], \["integrations", "Integrations", "globe", "manageUsers", "#\/settings\/integrations", "settings"\], \["activity", "Activity log", "log", "viewActivity"\]/);
  assert.match(groups, /\["users", "Users", "user", "manageUsers", "#\/settings\/users", "settings"\], \["settings", "Settings", "sliders", "manageUsers", "#\/settings\/profile"\]/);
  const fn = /function renderNav\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  // Batch 3: the permission filter moved into navGroupItems, which the rail and the Cmd+K bar (A.navDestinations) share.
  const gate = /function navGroupItems\(group, items\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(gate, /items\.filter\(n => !n\[3\] \|\| A\.can\(n\[3\]\)\)/);
  assert.match(fn, /const shown = navGroupItems\(group, items\);/);
  assert.match(fn, /if \(!shown\.length\) return "";/, "a group with nothing allowed is left out");
  assert.match(fn, /role="group" aria-labelledby=/);
  assert.match(fn, /aria-current="page"/);
  assert.match(fn, /A\.respondUrgent \? A\.respondUrgent\(\) : 0/);
  assert.match(fn, /overdue or due within 24 hours/);
});

test("Quick Create lists only the existing create actions and is hidden without the create permission", () => {
  const list = /const QUICK_CREATE = \[([\s\S]*?)\];\n/.exec(client)?.[1] ?? "";
  const ids = [...list.matchAll(/\["([a-z-]+)", "/g)].map(m => m[1]);
  assert.deepEqual(ids, ["new-pursuit", "new-partner", "new-contact", "rb-new", "fu-new"]);
  const fn = /function renderQuickCreate\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(fn, /const can = A\.can\("create"\);/);
  assert.match(fn, /\$\("#qc-wrap"\)\.hidden = !can;/);
  assert.match(fn, /if \(!can\) return;/);
  assert.match(fn, /data-qc="\$\{esc\(id\)\}">\$\{icon\(ic\)\}\$\{esc\(label\)\}/);
  // the click runs the existing handler, after focus goes back to the visible Create button
  assert.match(client, /\$\("#qc-btn"\)\.focus\(\);\s+actions\[el\.dataset\.qc\]\(\);/);
  for (const a of ["new-pursuit", "new-partner", "new-contact"]) assert.match(client, new RegExp(`actions\\["${a}"\\] =`));
  assert.match(read("respond.js"), /actions\["rb-new"\] = /);
  assert.match(client, /renderUser\(\);\s+renderQuickCreate\(\);/);
});

test("menus: arrows, Home/End, Esc returns focus to the button, Tab and outside clicks close, aria-expanded is kept in sync", () => {
  const fn = /function bindMenu\(btn, menu\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  for (const k of ['"ArrowDown"', '"ArrowUp"', '"Home"', '"End"', '"Escape"', '"Tab"']) assert.ok(fn.includes(k), k);
  assert.match(fn, /if \(e\.key === "Escape"\) \{[^}]*close\(true\);/);
  assert.match(fn, /if \(focusBtn\) btn\.focus\(\);/);
  assert.match(fn, /btn\.setAttribute\("aria-expanded", "false"\)/);
  assert.match(fn, /btn\.setAttribute\("aria-expanded", "true"\)/);
  assert.match(client, /bindMenu\(\$\("#qc-btn"\), \$\("#qc-menu"\)\);\s+bindMenu\(\$\("#user-btn"\), \$\("#user-menu"\)\);/);
  assert.match(client, /!m\.menu\.contains\(e\.target\) && !m\.btn\.contains\(e\.target\)/);
});

test("Keep navigation control is gone; drawer toggle, scrim and Esc still work", () => {
  assert.match(core, /const base = \{ theme: "", pipeMode: "board", navPinned: false \};/);
  // The pin control and its styles are gone; the navPinned pref key stays so saved prefs still parse.
  assert.doesNotMatch(index, /rail-pin|Keep navigation/);
  assert.doesNotMatch(client, /A\.legacy\(|function applyPin\(|Keep navigation open/);
  assert.doesNotMatch(css, /legacy-nav-pin|\.rail-pin|\.rail-foot/);
  const drawer = /function setDrawer\(open, returnFocus\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(drawer, /toggle\.setAttribute\("aria-expanded", String\(open\)\)/);
  assert.match(drawer, /else if \(returnFocus\) toggle\.focus\(\);/);
  assert.match(client, /if \(!rail\.classList\.contains\("drawer-open"\)\) return;\n      if \(e\.key === "Escape"\)/);
  assert.match(client, /\$\("#scrim"\)\.addEventListener\("click", \(\) => setDrawer\(false, true\)\)/);
  assert.match(client, /initShell\(\);\s+\$\("#theme-btn"\)\.addEventListener/);
  assert.match(css, /\.rail:is\(:hover, :focus-within, \.drawer-open\) \{ width: var\(--rail-w-open\); \}/);
});

test("account menu shows initials, name and role, and Sign out still posts the same logout", () => {
  const fn = /function renderUser\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(fn, /\$\{esc\(initials\)\}/);
  assert.match(fn, /\$\{esc\(name\)\}/);
  assert.match(fn, /\$\("#user-role"\)\.textContent = role;/);
  assert.match(client, /if \(a === "logout"\) \{ logout\(\); return; \}/);
  assert.match(client, /A\.api\("POST", "\/api\/auth\/logout"\)/);
});

test("shell styles: 64px rail opens to 232px on hover/focus, drawer under 900px, no motion with reduced-motion, print hides chrome", () => {
  assert.match(css, /--rail-w: 64px; --rail-w-open: 232px; --topbar-h: 52px;/);
  assert.match(css, /\.topbar \{[^}]*background: var\(--topbar-bg\); color: var\(--topbar-fg\); border-bottom: 1px solid var\(--topbar-line\); box-shadow: var\(--topbar-shadow\);/);
  assert.match(css, /\.rail:is\(:hover, :focus-within, \.drawer-open\) \{ width: var\(--rail-w-open\); \}/);
  assert.match(css, /\.rail a\[aria-current="page"\] \{ background: var\(--primary-soft\); color: var\(--primary\)/);
  assert.match(css, /\.rail a\[aria-current="page"\]::before \{[^}]*width: 3px;[^}]*background: var\(--orange\)/);
  assert.match(css, /\.rail \.count \{[^}]*background: var\(--orange-soft\); color: var\(--orange-ink\)/);
  assert.match(css, /^\.brand-name \.wm-a \{ color: var\(--wm-a\); \}/m);
  assert.doesNotMatch(css, /\.topbar \.brand-name \.wm-[ab] \{/);
  const mobile = /@media \(max-width: 900px\) \{([\s\S]*?)\n\}\n@media \(max-width: 560px\)/.exec(css)?.[1] ?? "";
  assert.match(mobile, /\.rail-toggle \{ display: inline-flex; \}/);
  assert.match(mobile, /transform: translateX\(-100%\); visibility: hidden;/);
  assert.match(mobile, /\.rail\.drawer-open[^{]*\{ transform: none; visibility: visible;/);
  const small = /@media \(max-width: 560px\) \{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? "";
  assert.match(small, /\.sb-more, \.qc-label \{ position: absolute;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\*, \*::before, \*::after \{ transition: none !important; animation: none !important;/);
  assert.match(css, /@media print \{[\s\S]*?\.rail, \.scrim, \.topbar,/);
  assert.match(css, /@media \(pointer: coarse\) \{/);
  assert.doesNotMatch(css, /\.sidebar|\.side-foot|\.app \{/);
});
