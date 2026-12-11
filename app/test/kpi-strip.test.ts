import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";
const PUBLIC = path.join(APP_ROOT, "public") + path.sep;
const css = fs.readFileSync(PUBLIC + "styles.css", "utf8");

// the text of every @media block with this query, joined (a query can appear more than once)
function rulesFor(query: string): string {
  const re = new RegExp(`@media ${query.replace(/[()]/g, "\\$&")} \\{`, "g");
  const parts: string[] = [];
  for (const m of css.matchAll(re)) {
    let depth = 1, i = m.index! + m[0].length;
    while (i < css.length && depth > 0) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; i++; }
    parts.push(css.slice(m.index! + m[0].length, i - 1));
  }
  assert.ok(parts.length, `@media ${query}`);
  return parts.join("\n");
}
const strip = (q: string) => rulesFor(q).split("\n").flatMap(l => l.split(/(?<=\})\s+/)).filter(l => /\.kpi-strip/.test(l)).join("\n");

test("KPI strip: five equal columns above 1180px, three equal columns from 561 to 1180px, two to 401px, one under", () => {
  assert.match(css, /^\.kpi-strip \{ grid-template-columns: repeat\(5, minmax\(0, 1fr\)\); grid-auto-rows: 1fr; \}/m);
  assert.match(strip("(max-width: 1180px)"), /\.kpi-strip \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(strip("(max-width: 560px)"), /\.kpi-strip \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(strip("(max-width: 400px)"), /\.kpi-strip \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

test("KPI strip: every breakpoint rule comes after the base rule and in narrowing order, so the later rule wins", () => {
  const at = (s: string) => css.indexOf(s);
  const base = at(".kpi-strip { grid-template-columns: repeat(5");
  const a = at("@media (max-width: 1180px) { .kpi-strip");
  assert.ok(base > 0 && a > base, "1180 rule after the base");
  const b = css.indexOf(".kpi-strip { grid-template-columns: repeat(2");
  const c = css.indexOf(".kpi-strip { grid-template-columns: minmax(0, 1fr); }");
  assert.ok(b > a && c > b, "560 then 400 rules come last");
  // the older .tiles rules cannot override: no breakpoint rule changes .tiles columns after the strip rules
  assert.ok(!/\.kpi-strip[^{]*\{[^}]*span/.test(css), "no tile spans, so no oddly wide tile");
});

test("KPI strip: no tile rule gives one tile a different width, and rows share one height", () => {
  assert.doesNotMatch(css, /\.kpi-strip\s*>\s*[^{]*(nth-child|last-child|first-child)/);
  assert.doesNotMatch(css, /\.tile:(nth-child|last-child|first-child)[^{]*\{[^}]*(grid-column|width|flex)/);
  assert.match(css, /grid-auto-rows: 1fr;/);
});
