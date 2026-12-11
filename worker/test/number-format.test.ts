import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

function core() {
  const window: Record<string, any> = {};
  const storage = { getItem: () => null, setItem() {} };
  vm.runInNewContext(read("core.js"), { window, document: {}, localStorage: storage, matchMedia: () => ({ matches: false }) }, { filename: "core.js" });
  return window.App;
}

test("fmtNum: thousands separators, counts as plain integers, only the decimals a value has", () => {
  const A = core();
  assert.equal(A.fmtNum(0), "0");
  assert.equal(A.fmtNum(7), "7");
  assert.equal(A.fmtNum(1234), "1,234");
  assert.equal(A.fmtNum(1234567), "1,234,567");
  assert.equal(A.fmtNum(-4200), "-4,200");
  assert.equal(A.fmtNum(12.5), "12.5");
  assert.equal(A.fmtNum(0.1), "0.1");
  assert.equal(A.fmtNum("2500"), "2,500");
  assert.equal(A.fmtNum("–"), "–", "non-numbers pass through as text");
  assert.equal(A.fmtNum(null), "");
  assert.equal(A.fmtNum(""), "");
});

test("fmtMoney: $1,234 with no stray decimals, cents only when the amount has them", () => {
  const A = core();
  assert.equal(A.fmtMoney(1234), "$1,234");
  assert.equal(A.fmtMoney(1234.5), "$1,234.50");
  assert.equal(A.fmtMoney(0.4213), "$0.42");
  assert.equal(A.fmtMoney(2.999), "$3", "rounds to cents first, then drops .00");
  assert.equal(A.fmtMoney(-0.001), "$0", "no negative zero");
  assert.equal(A.fmtMoney(1e6), "$1,000,000");
});

test("plural formats its count through the same helper", () => {
  const A = core();
  assert.equal(A.plural(1, "row"), "1 row");
  assert.equal(A.plural(12345, "row"), "12,345 rows");
  assert.equal(A.plural(2, "entry", "entries"), "2 entries");
});

test("one shared Intl.NumberFormat: no other script formats numbers on its own", () => {
  assert.equal((read("core.js").match(/new Intl\.NumberFormat\(/g) || []).length, 1);
  for (const f of fs.readdirSync(PUBLIC).filter(x => x.endsWith(".js"))) {
    const src = read(f);
    assert.doesNotMatch(src, /\.toFixed\(|\.toLocaleString\(\)|\.toLocaleString\("en-US"\)/, f);
    if (f !== "core.js") assert.doesNotMatch(src, /Intl\.NumberFormat/, f);
  }
  const client = read("client.js");
  assert.match(client, /about \$\{esc\(A\.fmtMoney\(cost\)\)\}/, "AI cost goes through fmtMoney");
});

test("number columns: header and cells right-aligned on tabular figures, in every table that has one", () => {
  const css = read("styles.css"), client = read("client.js");
  assert.match(css, /^th\.num, td\.num \{ text-align: right; font-variant-numeric: tabular-nums; \}/m);
  assert.ok(client.includes('<th scope="col" class="hide-sm num">Open pursuits</th>') && client.includes('<td class="hide-sm num" data-label="Open pursuits">'), "partners: Open pursuits");
  assert.ok(client.includes('<th scope="col" class="num">Line</th>') && client.includes('<td class="num">${esc(A.fmtNum(r.line))}</td>'), "import preview: Line");
  assert.ok(client.includes('<th scope="col" class="num">Rows</th>') && client.includes('<td class="num">${esc(A.fmtNum(b.row_count))}</td>'), "recent imports: Rows");
  assert.ok(client.includes('<th scope="col" class="num">Now</th><th scope="col" class="num">After restore</th>'), "backup preview");
  assert.match(client, /const cfNum = d => \(d\.type === "number" \? " num" : ""\);/, "custom number columns");
});
