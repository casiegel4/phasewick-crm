import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const indexHtml = read("index.html");
const dndJs = read("layout-dnd.js");
const clientsJs = read("clients.js");
const css = read("styles.css");

test("worker asset bundle includes layout-dnd.js and clients.js and updated index.html", () => {
  assert.ok(ASSETS["/layout-dnd.js"] && ASSETS["/layout-dnd.js"].text, "/layout-dnd.js bundled in worker ASSETS");
  assert.ok(ASSETS["/clients.js"] && ASSETS["/clients.js"].text, "/clients.js bundled in worker ASSETS");
  assert.ok(ASSETS["/index.html"]?.text?.includes('<script src="/layout-dnd.js"></script>'));
  assert.ok(ASSETS["/index.html"]?.text?.includes('<script src="/clients.js"></script>'));
  assert.equal(ASSETS["/layout-dnd.js"].text, dndJs);
  assert.equal(ASSETS["/clients.js"].text, clientsJs);
});

test("CSP and safety: no inline handlers or eval in bundled clients assets", () => {
  assert.ok(indexHtml.includes('<script src="/layout-dnd.js"></script>'));
  assert.ok(indexHtml.includes('<script src="/clients.js"></script>'));
  for (const [name, src] of [["layout-dnd.js", dndJs], ["clients.js", clientsJs]] as const) {
    assert.doesNotMatch(src, /\bon(?:click|change|input|submit|keydown|dragstart|drop)\s*=/i, `${name}: no inline handlers`);
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\s*\(/, `${name}: no eval`);
  }
});

test("layout-dnd applyOrder preserves unlisted item slots and ignores unknown ids", () => {
  const App: any = { esc: (s: unknown) => String(s ?? "") };
  vm.runInContext(dndJs, vm.createContext({ window: { App }, document: {}, Object, Array, String, Number, Set, setTimeout, clearTimeout }), { filename: "layout-dnd.js" });
  const out = App.layoutDnd.applyOrder(
    [{ id: "new" }, { id: "a" }, { id: "b" }, { id: "c" }],
    ["c", "missing", "a", "b"],
    (x: any) => x.id
  );
  assert.deepEqual(out.map((x: any) => x.id), ["new", "c", "a", "b"]);
});

test("CSS includes Clients & DnD rules with forced-colors and print support", () => {
  const section = css.slice(css.indexOf("/* ---------- Clients & Draggable Dashboard"));
  assert.ok(section.length > 500);
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(section));
  assert.match(section, /@media \(forced-colors: active\)/);
  assert.ok(css.includes(".no-print, .dnd-handle, .dash-layout-bar, .cr-col-panel"));
});
