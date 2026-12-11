// Mirrors worker/test/ownership-notice.test.ts: notice must stay out of browser-served files.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PHRASES = ["belong exclusively to Cole Siegel", "No license, transfer", "express written agreement"];

const walk = (dir: string, out: string[] = []) => {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};

test("browser-served app/public files do not contain the proprietary ownership notice", () => {
  for (const f of walk(path.join(ROOT, "app/public"))) {
    const text = fs.readFileSync(f, "utf8");
    for (const p of PHRASES) assert.doesNotMatch(text, new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), path.relative(ROOT, f));
  }
});

test("root COPYRIGHT and LICENSE and worker ownership module contain the notice", () => {
  for (const f of ["COPYRIGHT", "LICENSE", "worker/src/ownership.ts"]) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const p of PHRASES) assert.match(text, new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), f);
  }
});
