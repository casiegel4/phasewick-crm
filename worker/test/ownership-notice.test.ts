import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PHRASES = ["belong exclusively to Cole Siegel", "No license, transfer", "express written agreement"];
const NOTICE =
  "Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic, schemas, and related materials belong exclusively to Cole Siegel. No license, transfer, or right to copy, modify, or redistribute is granted without express written agreement from Cole Siegel.";

const walk = (dir: string, out: string[] = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};

test("proprietary ownership notice lives in Worker source and root legal files only", () => {
  for (const rel of ["COPYRIGHT", "LICENSE", "worker/src/ownership.ts"]) {
    const body = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const phrase of PHRASES) assert.match(body, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), rel);
  }
  const ownership = fs.readFileSync(path.join(ROOT, "worker/src/ownership.ts"), "utf8");
  assert.match(ownership, /export const OWNERSHIP_NOTICE/);
  assert.ok(ownership.includes(NOTICE));

  const srcDir = path.join(ROOT, "worker/src");
  const hand = walk(srcDir).filter(f => f.endsWith(".ts") && !f.includes(`${path.sep}generated${path.sep}`));
  assert.ok(hand.length >= 10, "expected hand-written worker sources");
  for (const f of hand) {
    const head = fs.readFileSync(f, "utf8").slice(0, 500);
    assert.match(head, /Copyright \(c\) 2026 Cole Siegel/, path.relative(ROOT, f));
  }

  const index = fs.readFileSync(path.join(ROOT, "worker/src/index.ts"), "utf8");
  assert.match(index, /from "\.\/ownership\.js"/);
  assert.match(index, /OWNERSHIP_NOTICE/);

  const staticSrc = fs.readFileSync(path.join(ROOT, "worker/src/static.ts"), "utf8");
  assert.doesNotMatch(staticSrc, /COPYRIGHT|LICENSE/);
});

test("ownership phrases are absent from browser-served files and app/public", () => {
  const publicFiles = walk(path.join(ROOT, "app/public"));
  assert.ok(publicFiles.length > 10);
  for (const f of publicFiles) {
    if (/\.(png|jpg|jpeg|gif|webp|ico|woff2?|svg)$/i.test(f)) continue;
    const body = fs.readFileSync(f, "utf8");
    for (const phrase of PHRASES) assert.doesNotMatch(body, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), path.relative(ROOT, f));
  }

  const assets = path.join(ROOT, "worker/src/generated/assets.js");
  if (fs.existsSync(assets)) {
    const body = fs.readFileSync(assets, "utf8");
    for (const phrase of PHRASES) assert.doesNotMatch(body, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "generated/assets.js");
  }

  const dist = path.join(ROOT, "app/dist");
  if (fs.existsSync(dist)) {
    for (const f of walk(dist).filter(x => /\.(js|css|html|map)$/.test(x))) {
      const body = fs.readFileSync(f, "utf8");
      for (const phrase of PHRASES) assert.doesNotMatch(body, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), path.relative(ROOT, f));
    }
  }
});
