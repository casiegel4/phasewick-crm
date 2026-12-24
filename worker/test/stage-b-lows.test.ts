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
const core = read("core.js");
void vm;

// ---- (1) record-page tables scroll inside their own card at every width ----
test("record-page tables scroll sideways inside their own wrapper at all widths; list pages keep the visible overflow", () => {
  assert.match(css, /^\.table-wrap \{ overflow: visible;/m, "list-page wrapper unchanged, so sticky headers keep working");
  assert.match(css, /^\.table-wrap\.rec-table \{ overflow-x: auto; \}/m);
  assert.match(css, /^\.rec-table thead th \{ position: static; \}/m);
  assert.match(css, /^\.rec-left > \*, \.rec-main > \*, \.rec-right > \*, \.rec-panel > \* \{ min-width: 0;/m, "grid items may shrink below the table's width");
  assert.match(css, /^\.rec-left, \.rec-main, \.rec-right, \.rec-panel \{[^}]*grid-template-columns: minmax\(0, 1fr\)/m);
  const rec = client.match(/class="table-wrap table-card rec-table"/g) ?? [];
  assert.ok(rec.length >= 2, "partner and contact record tables use the record wrapper");
  assert.match(css, /\n  \.table-wrap\.rec-table \{ overflow: visible; \}/, "print still shows the whole table");
});

// ---- (2) the record More menu stays inside the viewport ----
test("the record More menu is clamped to the viewport and spans the actions row on phones", () => {
  assert.match(css, /^\.rec-more \.menu \{ left: 0; right: auto; max-width: calc\(100vw - 2 \* var\(--sp-4\)\); \}/m);
  const m = /@media \(max-width: 560px\) \{\n  \.rec-actions \{ position: relative; \}\n  \.rec-more \{ position: static; \}\n  \.rec-more \.menu \{([^}]*)\}/.exec(css);
  assert.ok(m, "phone rule found");
  assert.match(m![1], /left: 0; right: 0;/);
});

// ---- (3) lookups keyed by server data never read Object.prototype ----
const respond = read("respond.js");
const kit = read("ui-kit.js");
const BAD_KEYS = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"];
const MAPS: [string, string][] = [
  ["client.js", "A.STAGE_COLOR"], ["client.js", "STAGE_BADGE"], ["client.js", "TA_TONE"], ["client.js", "NDA_TONE"], ["client.js", "PARTNER_STATUS"], ["client.js", "PREVIEWS"],
  ["client.js", "STATUS_LABEL"], ["client.js", "ACTIONS"], ["client.js", "ACT_TYPE"], ["client.js", "ACT_KINDS"], ["client.js", "ACT_TL_TYPE"], ["client.js", "REC_BACK"],
  ["client.js", "NOUN"], ["core.js", "App.COLL"], ["core.js", "ICONS"],
  ["respond.js", "KIND_TONE"], ["respond.js", "KIND_BADGE"], ["respond.js", "ST_COLOR"], ["respond.js", "LEVEL_BADGE"], ["respond.js", "bodies"],
  ["ui-kit.js", "ui.STAGE_TONE"], ["ui-kit.js", "TL_ICON"],
];
test("maps indexed by server-provided keys have no prototype, so 'constructor', '__proto__' and 'toString' find nothing", () => {
  const src: Record<string, string> = { "client.js": client, "core.js": core, "respond.js": respond, "ui-kit.js": kit };
  for (const [file, name] of MAPS) {
    const decl = new RegExp(`(?:const |let )?${name.replace(".", "\\.")} = \\{ __proto__: null,`);
    assert.match(src[file], decl, `${name} in ${file} is declared with __proto__: null`);
  }
  // evaluate two real literals and read them with hostile keys
  const lit = (name: string) => new RegExp(`const ${name} = (\\{ __proto__: null,[\\s\\S]*?\\});\\n`).exec(client)![1];
  const maps = vm.runInNewContext(`({ ACTIONS: ${lit("ACTIONS")}, ACT_KINDS: ${lit("ACT_KINDS")}, ACT_TYPE: ${lit("ACT_TYPE")}, ACT_TL_TYPE: ${lit("ACT_TL_TYPE")} })`);
  for (const k of BAD_KEYS) for (const m of Object.values(maps) as any[]) assert.equal(m[k], undefined, k);
  assert.equal(maps.ACT_KINDS.partner, "partner", "real keys still resolve");
  assert.deepEqual(Object.keys(maps.ACTIONS).slice(0, 3), ["create", "edit", "delete"]);
});

test("route aliases and App.get ignore prototype keys", () => {
  assert.match(client, /Object\.prototype\.hasOwnProperty\.call\(ROUTE_ALIASES, rawRoute\(\)\) && ROUTE_ALIASES\[rawRoute\(\)\]/);
  const line = /App\.get = [^\n]*\n/.exec(core)![0];
  const App: any = { COLL: vm.runInNewContext(`(${/App\.COLL = (\{ __proto__: null,[^}]*\});/.exec(core)![1]})`), db: { pursuits: [{ id: "p1" }] } };
  vm.runInNewContext(line, { App });
  assert.deepEqual(App.get("pursuit", "p1"), { id: "p1" });
  for (const k of BAD_KEYS) assert.equal(App.get(k, "p1"), undefined, k);
  assert.equal(App.get("pursuit", "constructor"), undefined);
});

test("client activity mapping survives hostile entity and action values (Timeline no longer crashes)", () => {
  const consts = [/  const ACTIONS = [\s\S]*?\};\n/, /  const actorLabel = [^\n]*\n/, /  const ACT_TYPE = [^\n]*\n/, /  const ACT_KINDS = [^\n]*\n/].map(re => re.exec(client)![0]).join("");
  const fnSrc = /  const actTimelineItems = rows => rows\.map\(r => \{[\s\S]*?\n  \}\);\n/.exec(client)![0];
  const A: any = { get: (kind: string, id: string) => (kind === "pursuit" && id === "p1" ? { title: "Real" } : null), initials: (n: string) => n.slice(0, 2).toUpperCase() };
  const items = vm.runInNewContext(`(function (A, fmtStamp, recordHref, changesHTML, actSummary) {\n${consts}${fnSrc}\nreturn actTimelineItems;\n})`)(A, (x: string) => x, (k: string, id: string) => `#/${k}/${id}`, () => "", (r: any) => r.summary);
  const rows = [...BAD_KEYS].flatMap(k => [{ at: "2026-10-28T12:00:00Z", action: "edit", entity: k, entity_id: "p1", summary: "s" }, { at: "2026-10-28T12:00:00Z", action: k, entity: "pursuit", entity_id: "p1", summary: "s" }]);
  const out = items(rows);
  assert.equal(out.length, rows.length);
  for (let i = 0; i < out.length; i += 2) assert.equal(out[i].href, "", "an unknown entity gets no link");
  for (let i = 1; i < out.length; i += 2) { assert.equal(out[i].type, "other"); assert.equal(out[i].tone, ""); }
  assert.equal(items([{ at: "x", action: "edit", entity: "pursuit", entity_id: "p1", summary: "s" }])[0].href, "#/pursuit/p1", "real entities still link");
});

// ---- 5: the mobile drawer traps Tab inside the rail; Esc closes it and returns focus to the opener ----
function trap(hiddenPin = false) {
  const m = /  function trapDrawerTab\(e, rail\) \{[\s\S]*?\n  \}\n/.exec(client);
  assert.ok(m, "trapDrawerTab found");
  const state = { active: null as any };
  const mk = (name: string, visible = true) => ({ name, focus() { state.active = this; }, getClientRects: () => (visible ? [{}] : []) }) as any;
  const a = mk("link-a"), b = mk("link-b"), pin = mk("pin", hiddenPin ? false : true), opener = mk("opener");
  const items = [a, b, pin];
  const rail: any = { querySelectorAll: () => items, contains: (x: any) => items.includes(x) };
  const document = { get activeElement() { return state.active; } };
  const fn = vm.runInNewContext(`(${m![0].replace("function trapDrawerTab", "function")})`, { document, Array });
  const press = (shiftKey: boolean) => { let prevented = false; fn({ shiftKey, preventDefault: () => { prevented = true; } }, rail); return prevented; };
  return { a, b, pin, opener, state, press };
}

test("Tab and Shift+Tab cycle inside the open drawer", () => {
  const t = trap();
  t.state.active = t.pin;
  assert.equal(t.press(false), true);
  assert.equal(t.state.active, t.a, "Tab on the last control wraps to the first");
  assert.equal(t.press(true), true);
  assert.equal(t.state.active, t.pin, "Shift+Tab on the first control wraps to the last");
  t.state.active = t.a;
  assert.equal(t.press(false), false, "Tab in the middle is left to the browser");
  t.state.active = t.b;
  assert.equal(t.press(true), false);
});

test("a hidden control (the pin button at 900px and under) is not the last stop: Tab and Shift+Tab wrap at the last visible item", () => {
  const t = trap(true);
  t.state.active = t.b;
  assert.equal(t.press(false), true, "Tab on the last visible item is trapped");
  assert.equal(t.state.active, t.a, "and wraps to the first item");
  t.state.active = t.a;
  assert.equal(t.press(true), true);
  assert.equal(t.state.active, t.b, "Shift+Tab on the first item wraps to the last visible item, not the hidden pin");
  t.state.active = t.opener;
  t.press(true);
  assert.equal(t.state.active, t.b, "re-entering from the opener with Shift+Tab also skips the hidden pin");
  assert.match(client, /querySelectorAll\("a\[href\], button:not\(\[disabled\]\), input:not\(\[disabled\]\)"\)\)\.filter\(el => el\.getClientRects\(\)\.length > 0\)/, "the filter is on layout, not on a hard-coded id");
});

test("Tab from outside the rail (the opener) re-enters the drawer", () => {
  const t = trap();
  t.state.active = t.opener;
  t.press(false);
  assert.equal(t.state.active, t.a);
  t.state.active = t.opener;
  t.press(true);
  assert.equal(t.state.active, t.pin);
});

test("the keydown handler routes Tab to the trap and Esc closes the drawer back to the opener, only while open", () => {
  const h = /document\.addEventListener\("keydown", e => \{\n      const rail = \$\("#rail"\);[\s\S]*?\n    \}\);\n/.exec(client);
  assert.ok(h, "drawer keydown handler found");
  const log: string[] = [];
  const rail = { classList: { contains: () => open } };
  let open = true;
  const run = (key: string) => {
    let fn: any;
    vm.runInNewContext(h![0], { document: { addEventListener: (_: string, f: any) => { fn = f; } }, $: () => rail, setDrawer: (o: boolean, r: boolean) => log.push(`setDrawer(${o},${r})`), trapDrawerTab: () => log.push("trap") });
    fn({ key, preventDefault() {} });
  };
  run("Escape"); run("Tab"); run("a");
  assert.deepEqual(log, ["setDrawer(false,true)", "trap"]);
  open = false; run("Escape"); run("Tab");
  assert.equal(log.length, 2, "closed drawer ignores keys");
});

// ---- 6: orphan CSS stays deleted; the rb-mini / rb-next rules stay because respond.js still renders them ----
test("orphan classes are gone from the stylesheet and nothing else uses them", () => {
  const html = read("index.html");
  const sources = [client, core, respond, kit, html];
  for (const name of ["detail-top", "g2", "opp-badges", "opp-rows", "span-all"]) {
    const re = new RegExp(`(^|[^\\w-])\\.?${name}([^\\w-]|$)`);
    assert.ok(!re.test(css), `${name} is not in styles.css`);
    for (const src of sources) assert.ok(!re.test(src), `${name} is not used by any script or the shell markup`);
  }
});

test("rb-mini and rb-next are still styled because the respond card renders them", () => {
  assert.match(respond, /class="rb-next"/);
  assert.match(respond, /class="rb-mini /);
  assert.match(css, /\n\.rb-next \{/);
  assert.match(css, /\n\.rb-mini \{/);
});

// ---- 7: the AA focus ring is an outline that wins on .btn, .tile, selects and the Timeline/Table toggle ----
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} block`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}
const lightTok = tokens(":root");
const darkTok = { ...lightTok, ...tokens('[data-theme="dark"]') };
const lumOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => { const [x, y] = [lumOf(a), lumOf(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const TARGET = /(^|[\s,])(\.btn|\.tile|select|\.seg button|\.role-select)([.:\[\s,]|$)/;

test("--focus-ring has 3:1 contrast against every page and card surface in light and dark", () => {
  for (const [name, t] of [["light", lightTok], ["dark", darkTok]] as const) {
    assert.match(t["--focus-ring"] || "", /^#[0-9a-f]{6}$/i, `${name} defines --focus-ring`);
    for (const surface of ["--bg", "--surface", "--surface-2", "--surface-3"]) {
      const r = contrast(t["--focus-ring"], t[surface]);
      assert.ok(r >= 3, `${name}: ring vs ${surface} is ${r.toFixed(2)}:1`);
    }
  }
});

test("one outline-based ring rule covers .btn, .tile, select and the Timeline/Table toggle and cannot be overridden", () => {
  const m = /\n([^\n{]*\.btn:focus-visible[^\n{]*)\{([^}]*)\}/.exec(css);
  assert.ok(m, "ring rule found");
  for (const sel of [".btn:focus-visible", ".tile:focus-visible", "select:focus-visible", ".seg button:focus-visible"]) assert.ok(m![1].includes(sel), `${sel} is covered`);
  assert.match(m![2], /outline: 2px solid var\(--focus-ring\) !important;/, "an outline, marked !important so box-shadow or :focus rules cannot remove it");
  assert.match(m![2], /outline-offset: 2px !important;/);
  assert.ok(!/box-shadow/.test(m![2]), "the ring does not rely on box-shadow");
});

test("no rule removes the outline on :focus or :focus-visible for those controls", () => {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sels = m[1].split(",").map(s => s.trim().replace(/^[\s\S]*\*\/\s*/, ""));
    for (const sel of sels) {
      if (!/:focus(-visible)?\b/.test(sel) || /:focus-within/.test(sel)) continue;
      if (!TARGET.test(sel)) continue;
      if (/\.fchip select/.test(sel)) continue; // the chip draws the single ring instead (see the filter chip test)
      assert.ok(!/outline:\s*(none|0)\b/.test(m[2]) && !/outline-style:\s*none/.test(m[2]), `${sel} must not remove the outline`);
    }
  }
});

// ---- 2: no horizontal page scroll on #/respond or any other table page ----
test("the stylesheet has balanced braces, so no rule is swallowed by a stray closing brace", () => {
  let depth = 0;
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  for (const ch of bare) {
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; assert.ok(depth >= 0, "closing brace with nothing open"); }
  }
  assert.equal(depth, 0);
});

test("absolutely positioned .sr-only text stays inside the table card (the .table-wrap position rule is a live rule), so it cannot widen the page", () => {
  assert.match(css, /^\.board, \.col, \.pcard, \.table-wrap, \.modal-body, \.rows > li, \.rb-mini \{ position: relative; \}/m);
  assert.doesNotMatch(css, /\n\}\n\}\n/, "no stray closing brace after a media block");
});

test("list tables scroll inside their card only where #view is 720px or narrower; wider, the header sticks under the top bar", () => {
  const narrow = /@media \(max-width: 1280px\) \{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? "";
  assert.doesNotMatch(narrow, /^\s*\.table-wrap \{ overflow-x: auto; \}/m);
  assert.doesNotMatch(narrow, /^\s*thead th \{ top: 0; \}/m, "no top reset for list tables in the viewport block");
  assert.match(css, /@container view \(max-width: 720px\) \{\n  \.table-wrap:not\(\.rec-table\) \{ overflow: auto;/, "narrow content: the card scrolls the table itself");
  assert.match(css, /^\.table-wrap \{ overflow: visible;/m, "wider content keeps sticky headers under the top bar");
  assert.match(css, /^thead th \{ position: sticky; top: var\(--topbar-h\);/m);
  assert.match(client + read("respond.js"), /class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Response items/ , "the respond table sits in a .table-wrap");
});

// ---- 3: a select inside a filter chip shows exactly one focus ring ----
test("a select inside .fchip draws no ring of its own; the chip draws the single ring, and it is the 3:1 focus color", () => {
  assert.match(css, /^\.toolbar \.fchip select:focus, \.toolbar \.fchip select:focus-visible \{ box-shadow: none; outline: none !important; \}/m, "beats the global select:focus-visible outline by specificity");
  assert.match(css, /^\.fchip:has\(select:focus-visible\) \{ border-color: var\(--primary\); box-shadow: var\(--focus\); \}/m);
  assert.doesNotMatch(css, /\.fchip:focus-within/, "focus-within would stack the chip ring on a checkbox's or clear button's own ring");
  assert.match(css, /^select:focus-visible|, select:focus-visible,|, select:focus-visible \{/m, "the global select ring still covers selects outside chips");
});

// ---- 4: .g3 is gone ----
test("the unused .g3 grid class is deleted from the stylesheet and nothing references it", () => {
  assert.doesNotMatch(css, /\.g3\b/);
  for (const f of ["client.js", "respond.js", "ui-kit.js", "core.js", "index.html", "login.html"]) assert.doesNotMatch(read(f), /\bg3\b/, f);
});
