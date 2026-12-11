import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";
const PUBLIC = path.join(APP_ROOT, "public") + path.sep;
const raw = fs.readFileSync(PUBLIC + "styles.css", "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

// every @media / @container block as { query, body }, found by brace matching so a stray brace shows up as a failed match
function atBlocks(src: string, kind: "media" | "container"): { query: string; body: string }[] {
  const out: { query: string; body: string }[] = [];
  for (const m of src.matchAll(new RegExp(`@${kind} ([^{]+)\\{`, "g"))) {
    let depth = 1, i = m.index! + m[0].length;
    while (i < src.length && depth > 0) { if (src[i] === "{") depth++; else if (src[i] === "}") depth--; i++; }
    out.push({ query: m[1].trim(), body: src.slice(m.index! + m[0].length, i - 1) });
  }
  return out;
}
const blocks = atBlocks(css, "media");
const containers = atBlocks(css, "container");
const screenBlocks = blocks.filter(b => !/print|prefers-|pointer/.test(b.query));
const rules = (src: string) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, decl]) => ({ sel: sel.trim(), decl }));
// a selector names a wrapper only by what it matches, not by what it excludes
const positive = (sel: string) => sel.replace(/:not\([^()]*\)/g, "");
const scrolls = (decl: string) => /overflow(-x|-y)?:\s*(auto|scroll|hidden)/.test(decl);
const viewQuery = containers.find(c => c.query === "view (max-width: 720px)");
const settingsQuery = containers.find(c => c.query === "settings (max-width: 600px)");

test("styles.css braces balance, so no stray brace can swallow the rules after it", () => {
  assert.equal((css.match(/\{/g) ?? []).length, (css.match(/\}/g) ?? []).length);
});

test("over 720px of content width a list .table-wrap is not a scroll container, so the header pins under the top bar", () => {
  assert.match(css, /^\.table-wrap \{ overflow: visible;/m);
  assert.match(css, /^thead th \{ position: sticky; top: var\(--topbar-h\);/m);
  for (const b of screenBlocks) {
    for (const { sel, decl } of rules(b.body)) {
      if (!scrolls(decl) || !/\.table-wrap/.test(sel)) continue;
      assert.match(positive(sel), /perm-table|rec-table/, `@media ${b.query}: ${sel} makes a scroll container`);
    }
  }
  // outside @media and @container blocks, only the documented scrollers
  const outside = css.replace(/@(media|container) [^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  for (const { sel, decl } of rules(outside)) {
    if (/\.table-wrap/.test(sel) && scrolls(decl)) assert.match(positive(sel), /rec-table|imp-group|perm-table/, `.table-wrap scroller: ${sel}`);
  }
  // the only other places a list wrapper scrolls are the narrow-content and narrow-Settings-card container queries
  for (const c of containers) {
    if (c === viewQuery || c === settingsQuery) continue;
    for (const { sel, decl } of rules(c.body)) assert.ok(!(/\.table-wrap/.test(sel) && scrolls(decl)), `@container ${c.query}: ${sel} makes a scroll container`);
  }
});

test("at 720px of content width and under, a list .table-wrap scrolls on both axes inside a one-screen box and its header sticks to the card top", () => {
  assert.match(css, /^#view \{ container: view \/ inline-size; \}/m, "#view is the size container, so a pinned rail narrows it too");
  assert.ok(viewQuery, "an @container view (max-width: 720px) block exists");
  assert.match(viewQuery!.body, /\.table-wrap:not\(\.rec-table\) \{ overflow: auto; max-height: calc\(100vh - var\(--topbar-h\) - var\(--sp-4\)\); max-height: calc\(100dvh - var\(--topbar-h\) - var\(--sp-4\)\); \}/);
  assert.match(viewQuery!.body, /\.table-wrap:not\(\.rec-table\) thead th \{ top: 0; \}/);
  // import groups keep their own 420px scroller: same specificity, later in the file
  const imp = css.indexOf(".imp-group .table-wrap { max-height: 420px; overflow: auto; }");
  assert.ok(imp > css.indexOf("@container view (max-width: 720px)"), "the .imp-group scroller comes after the container rule and wins");
  // the trade-off is written down next to the rule
  assert.match(raw, /Trade-off: the header stays in view while the rows scroll inside the card, but it leaves with the card when the page itself scrolls past it\./);
});

test("Settings > Users: a Settings table scrolls inside its card where the card is 600px or narrower, since the settings menu narrows it above 900px", () => {
  assert.match(css, /^\.set-main \{ container: settings \/ inline-size; \}/m);
  assert.ok(settingsQuery, "an @container settings (max-width: 600px) block exists");
  assert.match(settingsQuery!.body, /\.table-wrap:not\(\.rec-table\) \{ overflow: auto; max-height: calc\(100vh - var\(--topbar-h\) - var\(--sp-4\)\); max-height: calc\(100dvh - var\(--topbar-h\) - var\(--sp-4\)\); \}/);
  assert.match(settingsQuery!.body, /\.table-wrap:not\(\.rec-table\) thead th \{ top: 0; \}/);
  // print comes later with the same selector, so it still undoes the scroller
  assert.ok(css.indexOf("@media print") > css.indexOf("@container settings (max-width: 600px)"));
  const client = fs.readFileSync(PUBLIC + "client.js", "utf8");
  assert.match(client, /<section class="card set-sec set-main" id=/, "every Settings section is a .set-main card");
  assert.match(client, /const box = \$\("#user-results", el\);[\s\S]{0,2500}box\.innerHTML = `<div class="table-wrap table-card"><table><caption class="sr-only">Users<\/caption>/, "the Users table is a .table-wrap inside its section");
  // user row actions wrap under 721px; width:1% / flex-end / nowrap only in the wide container query
  assert.match(css, /^\.row-actions \{ display: flex; gap: 6px; flex-wrap: wrap;/m);
  assert.match(css, /^#user-results \.row-actions \{ gap: 4px 12px; \}/m, "base Users actions only set gap; no flex-end/nowrap outside the wide query");
  const outside = css.replace(/@(media|container) [^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
  assert.equal((outside.match(/#user-results td\.act \{[^}]*width:\s*1%/g) || []).length, 0, "no unscoped #user-results td.act { width: 1% }");
  assert.equal((outside.match(/#user-results \.row-actions \{[^}]*justify-content:\s*flex-end/g) || []).length, 0, "no unscoped Users justify-content: flex-end");
  assert.equal((outside.match(/#user-results \.row-actions \{[^}]*flex-wrap:\s*nowrap/g) || []).length, 0, "no unscoped Users flex-wrap: nowrap");
  const usersWide = containers.find(c => c.query === "view (min-width: 721px)" && /#user-results/.test(c.body));
  assert.ok(usersWide, "Users actions stay on one line only where #view is at least 721px");
  assert.match(usersWide!.body, /#user-results td\.act \{ width: 1%; white-space: nowrap; \}/);
  assert.match(usersWide!.body, /#user-results \.row-actions \{ flex-wrap: nowrap; justify-content: flex-end; \}/);
  const usersNarrow = containers.find(c => c.query === "view (max-width: 720px)" && /#user-results \.row-actions/.test(c.body));
  assert.ok(usersNarrow);
  assert.match(usersNarrow!.body, /#user-results td\.act \{ width: auto; max-width: 100%; min-width: 0; white-space: normal; \}/);
  assert.match(usersNarrow!.body, /#user-results \.row-actions \{[^}]*flex-wrap: wrap[^}]*justify-content: flex-start/);
});

test("print flows every list table in full: the narrow-content scroller and its max-height are undone", () => {
  const print = blocks.find(b => b.query === "print")!;
  assert.match(print.body, /\.table-wrap:not\(\.rec-table\) \{ overflow: visible; max-height: none; \}/);
  assert.match(print.body, /thead th, \.imp-bar \{ position: static; \}/);
});

test("at 1280px and under, list-table cells and headers wrap so a table is as narrow as it can be", () => {
  const b = blocks.find(x => x.query === "(max-width: 1280px)" && /table-wrap/.test(x.body));
  assert.ok(b, "a 1280px table block exists");
  assert.match(b!.body, /\.table-wrap:not\(\[class~="rec-table"\]\) :is\(th, td\) \{ overflow-wrap: anywhere; \}/);
  assert.match(b!.body, /\.table-wrap:not\(\[class~="rec-table"\]\) th \{ white-space: normal; \}/);
  // the Settings permissions matrix scrolls sideways itself, and its header sticks inside that card
  assert.match(b!.body, /\.table-wrap:has\(> table\.perm-table\) \{ overflow-x: auto; \}/);
  assert.match(b!.body, /\.table-wrap:has\(> table\.perm-table\) thead th \{ top: 0; \}/);
  assert.match(css, /^\.table-card td\.act, \.table-card th\.act \{[^}]*white-space: nowrap;/m);
});

test("the Respond action buttons wrap onto a second line instead of holding the table wide", () => {
  assert.match(css, /^\.table-card \.act-row \{ display: inline-flex; flex-wrap: wrap;[^}]*justify-content: flex-end; \}/m);
  const respond = fs.readFileSync(PUBLIC + "respond.js", "utf8");
  assert.match(respond, /<td><div class="act-row">/);
  assert.match(respond, /class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Response items/);
});

test("the wide list columns drop out under 561px with .hide-sm", () => {
  const small = blocks.find(x => x.query === "(max-width: 560px)")!;
  assert.match(small.body, /\.hide-sm \{ display: none !important; \}/);
  for (const f of ["client.js", "respond.js"]) {
    const src = fs.readFileSync(PUBLIC + f, "utf8");
    assert.match(src, /class="hide-sm"/, `${f} marks low-priority columns`);
  }
});

test("at 720px of content and under, the record list tables become one card per row with labelled cells, and grow with the page", () => {
  const stack = containers.find(c => c.query === "view (max-width: 720px)" && /\.list-table/.test(c.body));
  assert.ok(stack, "a 720px container block stacks .list-table rows");
  assert.match(stack!.body, /\.table-wrap:has\(> table\.list-table\) \{ overflow: visible; max-height: none; \}/, "undoes the in-card scroller for these tables");
  assert.match(stack!.body, /\.list-table thead \{ position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect\(0 0 0 0\); \}/, "the header stays for screen readers");
  assert.match(stack!.body, /\.list-table tr \{[^}]*display: grid;/);
  assert.match(stack!.body, /\.list-table td\[data-label\]::before \{ content: attr\(data-label\);/);
  assert.ok(css.indexOf(stack!.body) > css.indexOf(viewQuery!.body), "comes after the scroller it undoes");
  const client = fs.readFileSync(PUBLIC + "client.js", "utf8"), respond = fs.readFileSync(PUBLIC + "respond.js", "utf8");
  for (const caption of ["Pursuits, sorted by due date", "Partners\\. Select a name", "Contacts\\. Select a name"]) {
    assert.match(client, new RegExp(`<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">${caption}`), caption);
  }
  assert.match(respond, /<table class="list-table"><caption class="sr-only">Response items/);
  for (const label of ["Match", "Stage", "Due", "Type", "Teaming agreement", "Organization", "Email", "Owner"]) assert.match(client, new RegExp(`data-label="${label}"`), label);
  for (const label of ["Respond by", "Status", "Owner"]) assert.match(respond, new RegExp(`data-label="${label}"`), label);
  assert.match(client, /<td class="act">\$\{A\.can\("delete", c\)/, "the contact delete cell is pinned top right in a card");
});
