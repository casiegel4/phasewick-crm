import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const css = read("styles.css");
const client = read("client.js");
const respond = read("respond.js");
const sheets = css + client + respond + read("ui-kit.js") + read("index.html");

test("table headers stick under the top bar and .table-wrap is not an overflow container on wide screens", () => {
  assert.match(css, /^thead th \{ position: sticky; top: var\(--topbar-h\);/m);
  assert.match(css, /^\.table-wrap \{ overflow: visible;/m);
  // the 1280px block only wraps cells; a list wrapper scrolls only where #view is 720px or narrower (see list-table-sticky.test.ts)
  const narrow = /@media \(max-width: 1280px\) \{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? "";
  assert.doesNotMatch(narrow, /^\s*\.table-wrap \{ overflow-x: auto; \}/m);
  assert.doesNotMatch(narrow, /^\s*thead th \{ top: 0; \}/m);
  // a card that scrolls vertically on its own keeps the header at its own top
  assert.match(css, /\.imp-group \.table-wrap \{ max-height: 420px; overflow: auto; \}\n\.imp-group thead th \{ top: 0; \}/);
});

test("orphaned CSS is gone: pgrid, rb-list, rb-item, rb-actions, rb-draft-body, draft-note, rb-draft-text", () => {
  for (const c of ["pgrid", "rb-list", "rb-item", "rb-actions", "rb-draft-body", "draft-note", "rb-draft-text"]) {
    assert.ok(!new RegExp(`[.\\s"']${c}\\b`).test(sheets), `${c} is not referenced anywhere`);
  }
});

test("ui.bindCards is back because record-page cards collapse; ui.stepper stays for the Import stepper", () => {
  const kit = read("ui-kit.js");
  assert.match(kit, /ui\.bindCards = root => /);
  assert.ok(client.includes("A.ui.bindCards(el);"), "the record pages wire it");
  assert.match(kit, /ui\.stepper = /);
});

// ---- mobile drawer focus: run the real setDrawer with fake elements ----
function drawer() {
  const m = /  function setDrawer\(open, returnFocus\) \{[\s\S]*?\n  \}\n/.exec(client);
  assert.ok(m, "setDrawer found");
  let focused = "";
  const mk = (name: string) => {
    const el: any = { name, attrs: {} as Record<string, string>, hidden: false, title: "", classes: new Set<string>() };
    el.focus = () => { focused = name; };
    el.setAttribute = (k: string, v: string) => { el.attrs[k] = v; };
    el.classList = { toggle: (c: string, on: boolean) => { on ? el.classes.add(c) : el.classes.delete(c); } };
    return el;
  };
  const rail = mk("rail"), toggle = mk("toggle"), scrim = mk("scrim");
  const links: any[] = [mk("first-link"), mk("second-link")];
  let current: any = null;
  const $ = (sel: string, root?: any) => {
    if (sel === "#rail") return rail;
    if (sel === "#rail-toggle") return toggle;
    if (sel === "#scrim") return scrim;
    if (root === rail && sel === 'a[aria-current="page"]') return current;
    if (root === rail && sel === "a") return links[0];
    return null;
  };
  const setDrawer = vm.runInNewContext(`(${m![0].replace("function setDrawer", "function")})`, { $, narrow: { matches: true }, filterPages() {} });
  return { setDrawer, rail, toggle, scrim, links, get focused() { return focused; }, setCurrent: (l: any) => { current = l; } };
}

test("opening the drawer moves focus to the first rail link (or the current page link) and closing returns it to the opener", () => {
  const d = drawer();
  d.setDrawer(true, true);
  assert.ok(d.rail.classes.has("drawer-open"));
  assert.equal(d.scrim.hidden, false);
  assert.equal(d.toggle.attrs["aria-expanded"], "true");
  assert.equal(d.toggle.attrs["aria-label"], "Close all pages");
  assert.equal(d.focused, "first-link");
  d.setDrawer(false, true);
  assert.ok(!d.rail.classes.has("drawer-open"));
  assert.equal(d.toggle.attrs["aria-expanded"], "false");
  assert.equal(d.focused, "toggle", "focus returns to the opener");
  d.setCurrent(d.links[1]);
  d.setDrawer(true, true);
  assert.equal(d.focused, "second-link", "the current page link wins when there is one");
});

test("choosing a destination closes the drawer without stealing focus from the new page", () => {
  const d = drawer();
  d.setDrawer(true, true);
  d.setDrawer(false, false);
  assert.notEqual(d.focused, "toggle");
});
