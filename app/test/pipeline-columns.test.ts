// Pipeline list Columns control: per-user localStorage prefs, data-col markup, reachable width threshold.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

function loadPipeColsHelpers(store: Record<string, string>, userId: string | number = 7) {
  const client = read("client.js");
  const start = client.indexOf("const PIPE_COL_KEYS");
  const end = client.indexOf("const pipeColsControlHtml");
  assert.ok(start > 0 && end > start, "pipe col helpers block present");
  const src = client.slice(start, end);
  const localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; }
  };
  const A = { user: { id: userId } };
  const ctx = vm.createContext({ A, localStorage, String, JSON, Array });
  vm.runInContext(`${src}\nthis.out = { PIPE_COL_KEYS, pipeColsStorageKey, parsePipeCols, loadPipeCols, savePipeCols, clearPipeCols, applyPipeColsAttr, pipeColsDefaultOn };`, ctx);
  return (ctx as any).out as {
    PIPE_COL_KEYS: string[];
    pipeColsStorageKey: () => string;
    parsePipeCols: (raw: unknown) => string[] | null;
    loadPipeCols: () => string[] | null;
    savePipeCols: (cols: string[]) => void;
    clearPipeCols: () => void;
    applyPipeColsAttr: (box: { removeAttribute: (n: string) => void; setAttribute: (n: string, v: string) => void } | null, cols: string[] | null) => void;
    pipeColsDefaultOn: (opts: { key: string }[]) => string[];
  };
}

test("CSS: unreachable max-width:1279px hide is gone; new threshold is below #view max inner width", () => {
  const ch = read("chat-home.css");
  const stripped = stripComments(ch);
  assert.doesNotMatch(stripped, /@container view \(max-width: 1279px\)/);
  assert.match(stripped, /@container view \(max-width: 1099px\)[\s\S]*?\[data-col="setAside"\]/);
  assert.match(stripped, /@container view \(max-width: 1099px\)[\s\S]*?\[data-col="cf"\]/);
  assert.match(stripped, /#pipe-results:not\(\[data-cols\]\)/);
  assert.doesNotMatch(stripped, /@container view \(max-width: 1099px\)[\s\S]*?\[data-col="agency"\]/);
  assert.match(ch, /1280\s*[−-]\s*2\s*[×x*]\s*32\s*=\s*1216/);
  const pages = read("chat-home-pages.css");
  assert.match(pages, /--pg-max:\s*1280px/);
  assert.match(pages, /--pg-gutter:\s*32px/);
  // 1099 < 1216 (cap minus gutters)
  assert.ok(1099 < 1280 - 2 * 32);
});

test("CSS: page stays scroll container above 720px; th nowrap / cell ellipsis stay; no min-width 980 / ch-x-scroll", () => {
  const ch = stripComments(read("chat-home.css"));
  const styles = stripComments(read("styles.css"));
  assert.doesNotMatch(ch, /#pipe-results\s*>\s*\.table-wrap(?:\.ch-x-scroll)?\s*\{[^}]*overflow\s*:\s*(auto|scroll)/);
  assert.doesNotMatch(styles, /#pipe-results\s*>\s*\.table-wrap(?:\.ch-x-scroll)?\s*\{[^}]*overflow\s*:\s*(auto|scroll)/);
  assert.doesNotMatch(ch, /min-width:\s*980px/);
  assert.match(ch, /#pipe-results \.list-table th \{ white-space: nowrap; overflow-wrap: normal; word-break: normal; \}/);
  assert.match(ch, /#pipe-results \.list-table td \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; overflow-wrap: normal; word-break: normal; \}/);
  assert.match(styles, /#pipe-results\[data-cols\]:not\(\[data-cols~="agency"\]\)/);
  assert.match(styles, /#pipe-results\[data-cols~="cf"\] \.list-table \[data-col="cf"\] \{ display: table-cell !important; \}/);
  assert.doesNotMatch(read("chat-home.js"), /syncTableScroll|ch-x-scroll/);
});

test("client.js: data-col on optional th/td; Columns control only lists existing columns; prefs key is per-user", () => {
  const client = read("client.js");
  for (const key of ["agency", "setAside"]) {
    assert.match(client, new RegExp(`data-col="${key}"`));
  }
  assert.match(client, /data-col="cf"/);
  assert.match(client, /data-pipe-cols/);
  assert.match(client, /aria-haspopup="true"/);
  assert.match(client, /aria-expanded="false"/);
  assert.match(client, /aria-controls="pipe-cols-panel"/);
  assert.match(client, /Reset to default/);
  assert.match(client, /bd-pipe-cols:/);
  assert.match(client, /pipeColOptions/);
  assert.doesNotMatch(client, /data-col="(consortium|otaPhase|origin)"/);
  assert.match(client, /if \(SA\(\)\) opts\.push\(\{ key: "setAside"/);
  assert.match(client, /cfListDefs\("pursuits"\)\.length/);
  assert.match(client, /mode === "list" \? pipeColsControlHtml/);
  assert.match(client, /parsePipeCols/);
  assert.match(client, /\$\{esc\(o\.label\)\}/);
});

test("prefs: per-user key, malformed JSON ignored, Agency default on, save/load/reset", () => {
  const store: Record<string, string> = {};
  const h = loadPipeColsHelpers(store, 42);
  assert.equal(h.pipeColsStorageKey(), "bd-pipe-cols:42");
  assert.equal(h.loadPipeCols(), null, "empty storage → no explicit choice");
  assert.equal(JSON.stringify(h.pipeColsDefaultOn([{ key: "agency" }, { key: "setAside" }])), JSON.stringify(["agency", "setAside"]));
  assert.ok(h.pipeColsDefaultOn([{ key: "agency" }, { key: "cf" }]).includes("agency"));

  assert.equal(h.parsePipeCols("{"), null);
  assert.equal(h.parsePipeCols("null"), null);
  assert.equal(h.parsePipeCols('{"on":["agency"]}'), null, "object form ignored");
  store["bd-pipe-cols:42"] = "not-json";
  assert.equal(h.loadPipeCols(), null, "malformed value ignored");

  h.savePipeCols(["agency", "setAside", "nope"]);
  assert.equal(store["bd-pipe-cols:42"], JSON.stringify(["agency", "setAside", "nope"]));
  // load filters unknown keys (vm realm arrays → compare via JSON)
  assert.equal(JSON.stringify(h.loadPipeCols()), JSON.stringify(["agency", "setAside"]));

  h.savePipeCols(["setAside"]);
  assert.equal(JSON.stringify(h.loadPipeCols()), JSON.stringify(["setAside"]));

  const attrs: Record<string, string | null> = {};
  const box = {
    removeAttribute: (n: string) => { attrs[n] = null; },
    setAttribute: (n: string, v: string) => { attrs[n] = v; }
  };
  h.applyPipeColsAttr(box, ["agency", "setAside"]);
  assert.equal(attrs["data-cols"], "agency setAside");
  h.applyPipeColsAttr(box, null);
  assert.equal(attrs["data-cols"], null);

  h.clearPipeCols();
  assert.equal(store["bd-pipe-cols:42"], undefined);
  assert.equal(h.loadPipeCols(), null);

  const other = loadPipeColsHelpers(store, 99);
  other.savePipeCols(["agency"]);
  assert.equal(store["bd-pipe-cols:99"], JSON.stringify(["agency"]));
  assert.equal(store["bd-pipe-cols:42"], undefined, "users do not share keys");
});
