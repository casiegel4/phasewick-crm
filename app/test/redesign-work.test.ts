/** The redesigned work pages: proposal checks, highlighted search matches, the Contracts tab, change chips in the
 *  activity log and the roadmap's status filter. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

type Rec = Record<string, any>;
const read = (f: string) => fs.readFileSync(path.join(APP_ROOT, "public", f), "utf8").replace(/\r\n/g, "\n");
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plural = (n: number, w: string, p?: string) => `${n} ${n === 1 ? w : p || `${w}s`}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

function load(file: string, extra: Rec = {}): Rec {
  const App: Rec = { esc, $: () => null, $$: () => [], icon: (n: string) => `[${n}]`, plural, fmtNum: String, fmtMoney: (n: number) => `$${n}`, views: {}, actions: {}, ui: {}, ...extra };
  vm.runInNewContext(read(file), { window: { App }, document: { addEventListener() {} }, location: { hash: "" }, URLSearchParams, setTimeout, clearTimeout });
  return App;
}

test("proposal checks name the sections with no text, bracketed notes left, or not final", () => {
  const { proposalChecks } = load("proposals.js");
  const s = (id: string, status: string, body: string) => ({ id, title: id, status, body });
  const got = plain(proposalChecks([s("a", "Final", "Done. See [the site](https://x.test)."), s("b", "Draft", "  "), s("c", "Final", "Times: [from the notice]")]));
  assert.deepEqual(got.map((c: Rec) => [c.ok, c.sections.map((x: Rec) => x.id)]), [[false, ["b"]], [false, ["c"]], [false, ["b"]]]);
  assert.ok(plain(proposalChecks([s("a", "Final", "Done [x]")])).every((c: Rec) => c.ok), "a ticked box is not a note to fill in");
});

test("the section editor sends the same fields as before and keeps unsaved text on this device", () => {
  const js = read("proposals.js");
  assert.ok(js.includes("x = { kind: sent.kind, status: sent.status, title: sent.title.trim(), body: sent.body.trim() }"));
  assert.ok(js.includes('A.api("PUT", `/api/pursuits/${encodeURIComponent(pursuit.id)}/proposals/${encodeURIComponent(s.id)}`, x)'));
  assert.ok(js.includes("A.formDrafts.write(key, v)"));
});

test("search matches are marked, and markup in the text or the query stays text", () => {
  const { highlightMatches: hl } = load("search.js");
  assert.equal(hl("Enterprise Service Desk", "service desk"), "Enterprise <mark>Service</mark> <mark>Desk</mark>");
  assert.equal(hl("<img src=x> a&b", "img &"), "&lt;<mark>img</mark> src=x&gt; a<mark>&amp;</mark>b");
  assert.equal(hl("cost (est.) c++", "(est.) c++"), "cost <mark>(est.)</mark> <mark>c++</mark>");
  assert.equal(hl("<b>", "<b>"), "<mark>&lt;b&gt;</mark>");
  assert.equal(hl("plain", ""), "plain");
});

test("the Contracts tab counts active contracts, sorts them first, and only shows edits the person may make", () => {
  const contracts = [
    { id: "c1", number: "K-<1>", status: "Completed", partner: "p1", pursuit: "", taskOrders: [] },
    { id: "c2", number: "K-2", status: "Active", pursuit: "o1", partner: "", value: 5, popEnd: "2027-03-31", taskOrders: [{ id: "t" }] }
  ];
  const app = (can: boolean) => load("contracts.js", {
    db: { contracts }, TODAY: "2026-12-28", isISO: (s: string) => /^\d{4}-\d\d-\d\d$/.test(s || ""), fmtDate: (s: string) => s, can: () => can,
    get: (k: string, id: string) => (k === "pursuit" && id === "o1" ? { id, title: "Desk" } : k === "partner" && id === "p1" ? { id, name: "Prime" } : undefined),
    ui: { save() {}, tag: (l: string) => `<span>${esc(l)}</span>`, empty: (_i: string, t: string) => t }
  });
  const html = app(true).contractsPage() as string;
  assert.match(html, /Active contracts<\/div><div class="value">1<\/div><div class="hint">of 2 contracts/);
  assert.match(html, /Next period ends<\/div><div class="value">2027-03-31/);
  assert.ok(html.indexOf("K-2") < html.indexOf("K-&lt;1&gt;") && !html.includes("K-<1>"));
  assert.match(html, /href="#\/pursuit\/o1">K-2</);
  assert.match(html, /data-action="contract-edit"/);
  assert.doesNotMatch(app(false).contractsPage(), /data-action=/);
});

test("the activity table shows short changes as old and new chips and leaves long ones under Details", () => {
  const src = read("client.js"), from = src.indexOf("  const fieldName = "), to = src.indexOf("  const ACT_NOUN", from);
  assert.ok(from > 0 && to > from);
  const chips = vm.runInNewContext(`(() => { ${src.slice(from, to)} return changeChips; })()`, {
    A: { fmtDate: (s: string) => `D:${s}` }, esc, icon: () => "", fieldChanges: () => ({}), permChanges: () => ({}), fmtVal: (v: unknown) => (v === "" || v == null ? "(empty)" : String(v))
  }) as (r: Rec) => { html: string; complete: boolean };
  const one = chips({ entity: "pursuit", action: "edit", changes: { stageEntered: { from: "2026-12-01", to: "<b>" } } });
  assert.match(one.html, /Stage entered<\/span><del><span class="sr-only">from <\/span>D:2026-12-01<\/del>.*<ins><span class="sr-only">to <\/span>&lt;b&gt;<\/ins>/);
  assert.equal(one.complete, true);
  assert.equal(chips({ entity: "pursuit", action: "edit", changes: { done: { from: false, to: true }, notes: { from: "", to: "x".repeat(200) } } }).complete, false);
  assert.equal(chips({ entity: "pursuit", action: "create", changes: { title: "A" } }).html, "");
});

test("Clear filters on the roadmap resets the filters and nothing else", () => {
  const js = read("roadmap.js");
  assert.ok(js.includes('const flt = { cocom: "", platform: "", status: "" };'));
  assert.match(js, /bindFilters\(toolbar, flt,/);
});
