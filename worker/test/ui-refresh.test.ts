import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const index = read("index.html");
const login = read("login.html");
const client = read("client.js");

test("top bar and rail show the logo and the name only, with no tagline; the sign-in page keeps the tagline", () => {
  const topbar = /<header class="topbar">[\s\S]*?<\/header>/.exec(index)?.[0] ?? "";
  assert.match(topbar, /<img class="logo" src="\/brand\/phasewick-mark\.svg"/);
  assert.match(topbar, /<div class="brand-name">\{\{APP_WORDMARK\}\}<\/div>/);
  const rail = /<aside class="rail" id="rail">[\s\S]*?<\/aside>/.exec(index)?.[0] ?? "";
  assert.ok(rail.length > 0, "rail present");
  for (const part of [rail, topbar]) {
    assert.doesNotMatch(part, /follow-up, first/i);
    assert.doesNotMatch(part, /brand-cap/);
  }
  assert.match(login, /<p class="auth-tagline">Your next follow-up, first\.<\/p>/);
});

test("What's new is shown on the Dashboard only, and its dismiss button is kept", () => {
  const sync = /function syncWhatsNew\(\) \{([\s\S]*?)\n  \}/.exec(client)?.[1] ?? "";
  assert.match(sync, /A\.route\(\) === "dashboard"/);
  assert.match(sync, /box\.hidden = !\(whatsNewReady && /);
  // every page render re-evaluates it, so leaving the Dashboard hides it and coming back shows it again
  const render = /A\.render = \(\) => \{([\s\S]*?)\n  \};/.exec(client)?.[1] ?? "";
  assert.match(render, /syncWhatsNew\(\)/);
  // loading and dismissing go through the same gate; nothing else un-hides the panel
  assert.equal((client.match(/\$\("#whats-new"\)\.hidden|box\.hidden\s*=/g) || []).length, 1);
  assert.match(client, /data-action="dismiss-whats-new" aria-label="Dismiss what's new"/);
  // FOR-28 G6: dismissing marks the notes read and collapses the box to its one-line "What's new, N notes" form.
  assert.match(client, /actions\["dismiss-whats-new"\] = \(\) => \{[\s\S]*?paintWhatsNew\(false\);[\s\S]*?syncWhatsNew\(\)/);
});

test("What's new shows the latest 3 entries, collapsed, with a Show all toggle and the dismiss button", () => {
  assert.match(client, /const SHOWN = 3;/);
  assert.match(client, /wnItem\(i, n >= SHOWN\)/);
  assert.match(client, /<li\$\{more \? " hidden data-more" : ""\}>/);
  assert.match(client, /data-action="toggle-whats-new" aria-expanded="false">Show all \(\$\{esc\(items\.length\)\}\)/);
  assert.match(client, /actions\["toggle-whats-new"\] = \(\) => \{[\s\S]*?aria-expanded[\s\S]*?\n  \};/);
  assert.match(client, /data-action="dismiss-whats-new"/);
  const items = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../../app/fixtures/whats-new.json", import.meta.url)), "utf8")).items as { text: string }[];
  assert.ok(items.length > 3);
  assert.ok(items.some(i => i.text.includes("Match-score profile")));
  assert.ok(!items.some(i => i.text.includes("Our profile")));
});

test("brand colors: indigo primary, orange only as a highlight, lighter wordmark start, no generic blue", () => {
  const css = read("styles.css");
  assert.match(css, /--primary: #33286b; --primary-hover: #453a8c;/);
  assert.match(css, /--wm-a: #4a3d9a; --wm-b: #ef7b2b;/);
  assert.doesNotMatch(css, /brand-grad|background-clip/);
  assert.match(css, /--orange: #ef7b2b;/);
  assert.doesNotMatch(css, /#2c5cc5|#234db0|#7aa2f2/i);
  assert.match(css, /\.btn \{[^}]*color: var\(--on-primary\)/);
});

test("pipeline board shows edge fades and a caption only when columns overflow", () => {
  const css = read("styles.css");
  assert.match(client, /<div class="board-wrap"><div class="board">/);
  assert.match(client, /<p class="board-scroll-hint" hidden>Scroll sideways to see more stages\.<\/p>/);
  assert.match(client, /board\.scrollWidth > board\.clientWidth \+ 1/);
  assert.match(css, /\.board-wrap\.can-left::before, \.board-wrap\.can-right::after \{ opacity: 1; \}/);
});

test("wordmark is two solid spans (Phase indigo, wick orange) on the top bar and sign-in page, with no gradient", async () => {
  const { wordmarkHtml } = await import("../../app/src/wordmark.js");
  assert.equal(wordmarkHtml("Phasewick"), '<span class="wm-a">Phase</span><span class="wm-b">wick</span>');
  assert.equal(wordmarkHtml("Acme <Pipeline>"), "Acme &lt;Pipeline&gt;");
  assert.equal(wordmarkHtml("<b>wick"), '<span class="wm-a">&lt;b&gt;</span><span class="wm-b">wick</span>');
  for (const html of [index, login, read("logout.html")]) assert.match(html, /<div class="brand-name">\{\{APP_WORDMARK\}\}<\/div>/);
  const css = read("styles.css");
  assert.match(css, /\.brand-name \.wm-a \{ color: var\(--wm-a\); \}/);
  assert.match(css, /\.brand-name \.wm-b \{ color: var\(--wm-b\); \}/);
  assert.match(css, /\.auth-brand \.brand-name \{ color: var\(--wm-a\);/);
});
