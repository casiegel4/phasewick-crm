// The widget builder dialog (public/dash-builder.js), run in a node vm against the fake DOM. The dialog helper and
// A.dashWidgets are stand-ins, so this checks the builder's own rules: valid combinations only, the automatic name,
// the live preview and what is handed to onSave. Made-up data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { El, FakeDocument, FakeEvent, dispatch } from "./fake-dom.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "../public/dash-builder.js"), "utf8");
const css = fs.readFileSync(path.join(here, "../src/brands/iqsig/public/iq-dash-builder.css"), "utf8");
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function rig(o: { html?: (w: any) => string } = {}) {
  const doc = new FakeDocument(), drawn: any[] = [], mounted: any[] = [], saved: any[] = [];
  let dialog: any = null, closed = 0, dlg: El;
  const A: any = {
    esc, uid: (p: string) => `${p}-1`,
    dashWidgets: {
      context: () => ({}),
      html: (w: any) => { drawn.push(plain(w)); return o.html ? o.html(w) : `<section><h2>${esc(w.opts.title)}</h2></section>`; },
      mount: (_el: El, w: any) => { mounted.push(plain(w)); }
    },
    openDialog: (d: any) => {
      dialog = d;
      dlg = doc.createElement("dialog");
      dlg.innerHTML = d.body + d.footer;
      doc.body.appendChild(dlg);
      // Radio groups, as a browser keeps them.
      for (const i of dlg.querySelectorAll('input[type="radio"]') as any[]) { i.value = i.getAttribute("value"); i.checked = i.hasAttribute("checked"); }
      for (const i of dlg.querySelectorAll('input[type="text"]')) i.value = i.getAttribute("value") || "";
      d.onMount(dlg, { close: () => { closed++; } });
      return { el: dlg };
    }
  };
  vm.runInContext(src, vm.createContext({ window: { App: A }, document: doc, Array, Object, String, Number, Math, Date }));
  const radios = (name: string) => dlg.querySelectorAll(`input[name="${name}"]`) as any[];
  return {
    A, drawn, mounted, saved, $: (s: string) => dlg.querySelector(s) as any, dialog: () => dialog, closed: () => closed,
    open: (a: any = {}) => A.dashBuilder.open({ ctx: {}, onSave: (w: any) => saved.push(plain(w)), ...a }),
    pick: (name: string, value: string) => {
      radios(name).forEach(r => { r.checked = r.value === value; });
      dispatch(radios(name).find(r => r.value === value)!, new FakeEvent("change"));
    },
    checked: (name: string) => radios(name).find(r => r.checked)?.value,
    type: (v: string) => { const t = dlg.querySelector('input[name="title"]')!; t.value = v; dispatch(t, new FakeEvent("input")); return t; },
    submit: () => dispatch(dlg.querySelector("form")!, new FakeEvent("submit"))
  };
}

test("every combination the dialog can make is one the server accepts", () => {
  const { A } = rig(), b = A.dashBuilder;
  for (const show of ["weighted", "value", "count"]) for (const split of ["stage", "owner", "agency", "quarter", "role", "none"])
    for (const as of ["bars", "columns", "table", "groups", "number"]) for (const only of ["all", "prime", "sub"]) {
      const o = b.cleanOpts({ show, split, as, only });
      assert.equal(o.as === "number", o.split === "none", JSON.stringify(o));
      assert.ok(o.title.length >= 1 && o.title.length <= 60, o.title);
      assert.deepEqual(Object.keys(o).sort(), ["as", "only", "show", "split", "title"]);
    }
  assert.deepEqual(plain(b.cleanOpts({ show: "x", split: "constructor", as: "__proto__", only: 4 })), { title: "Weighted value by stage", show: "weighted", split: "stage", as: "bars", only: "all" });
  assert.deepEqual(plain(b.cleanHistory({ show: "nope", days: 7 })), { show: "both", days: 90 });
  assert.equal(b.cleanOpts({ title: "x".repeat(90) }).title.length, 60);
});

test("a new widget: the name follows the choices, a single number drops the split, and picking a chart brings it back", () => {
  const r = rig();
  r.open();
  assert.equal(r.dialog().title, "Build a widget");
  assert.match(r.dialog().footer, />Add to dashboard</);
  assert.equal(r.$('input[name="title"]').value, "Weighted value by stage");
  r.pick("show", "count"); r.pick("split", "agency"); r.pick("only", "prime");
  assert.equal(r.$('input[name="title"]').value, "Number of pursuits by agency, prime only");
  assert.equal(r.$('[data-set="split"]').disabled, false);
  r.pick("as", "number");
  assert.equal(r.$('[data-set="split"]').disabled, true);
  assert.equal(r.$("[data-split-note]").hidden, false);
  assert.equal(r.$('input[name="title"]').value, "Number of pursuits, prime only");
  assert.deepEqual(r.drawn.at(-1).opts, { title: "Number of pursuits, prime only", show: "count", split: "none", as: "number", only: "prime" });
  assert.equal(r.drawn.at(-1).w, 3);
  r.pick("as", "columns");
  assert.equal(r.drawn.at(-1).opts.split, "agency", "the split chosen before comes back");
  assert.equal(r.mounted.length, r.drawn.length, "every preview is mounted");
  r.submit(); r.submit();
  assert.equal(r.saved.length, 1, "a double submit saves once");
  assert.equal(r.closed(), 1);
  const w = r.saved[0];
  assert.deepEqual({ ...w, id: "" }, { id: "", type: "custom", w: 6, opts: { title: "Number of pursuits by agency, prime only", show: "count", split: "agency", as: "columns", only: "prime" } });
  assert.match(w.id, /^[A-Za-z0-9_-]{1,40}$/);
});

test("a typed name is kept, a cleared one follows the choices again, and nothing typed is drawn as markup", () => {
  const r = rig();
  r.open();
  const evil = `<img src=x onerror=1>`;
  r.type(evil);
  assert.equal(r.$("[data-preview] h2").textContent, evil);
  assert.equal(r.$("[data-preview] img"), null);
  r.pick("split", "owner");
  assert.equal(r.$('input[name="title"]').value, evil, "choices do not overwrite a typed name");
  assert.equal(r.drawn.at(-1).opts.title, evil);
  const t = r.type("   ");
  dispatch(t, new FakeEvent("blur"));
  assert.equal(t.value, "Weighted value by owner");
  r.pick("show", "value");
  r.submit();
  assert.equal(r.saved[0].opts.title, "Total value by owner");
});

test("editing keeps the id and width, and widens only when a number becomes a chart", () => {
  const opts = { title: "My number", show: "value", split: "none", as: "number", only: "sub" };
  const a = rig();
  a.open({ widget: { id: "w7", type: "custom", w: 3, opts } });
  assert.match(a.dialog().footer, />Save widget</);
  assert.equal(a.$('input[name="title"]').value, "My number");
  assert.equal(a.checked("as"), "number");
  a.pick("as", "bars");
  a.submit();
  assert.deepEqual(a.saved[0], { id: "w7", type: "custom", w: 6, opts: { ...opts, as: "bars", split: "stage" } });
  const b = rig();
  b.open({ widget: { id: "w8", type: "custom", w: 12, opts: { ...opts, as: "bars", split: "role" } } });
  b.submit();
  assert.equal(b.saved[0].w, 12);
  assert.equal(b.saved[0].opts.split, "role");
});

test("the over-time chart has its own two settings", () => {
  const r = rig({ html: () => "<section><h2>Pipeline value over time</h2></section>" });
  r.open({ widget: { id: "h1", type: "history", w: 8 } });
  assert.equal(r.$('[name="title"]'), null);
  assert.equal(r.checked("show"), "both"); assert.equal(r.checked("days"), "90");
  r.pick("show", "count"); r.pick("days", "365");
  r.submit();
  assert.deepEqual(r.saved[0], { id: "h1", type: "history", w: 8, opts: { show: "count", days: 365 } });
});

test("a preview that fails never blocks saving", () => {
  const r = rig({ html: () => { throw new Error("boom"); } });
  r.open();
  assert.match(r.$("[data-preview]").textContent, /could not be drawn/);
  r.submit();
  assert.equal(r.saved.length, 1);
});

test("static: colors come from tokens and nothing breaks the CSP", () => {
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.doesNotMatch(src, /\son[a-z]+=|<script|<style|innerHTML\s*=\s*opts/);
});
