import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const WORKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(WORKER, "scripts", "build-assets.mjs");
const GENERATED = path.join(WORKER, "src", "generated");

const PHASEWICK_ONLY = "IQ Sig business development team";
const OTHER_PRODUCT_ONLY = "live feed of GoColosseum Marketplace challenges";

function runBuild(args: string[]) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "user-manual-build-"));
  execFileSync("node", [SCRIPT, "--out", outDir, ...args], { cwd: WORKER, stdio: "pipe" });
  return outDir;
}

test("build-assets default: manual.ts embeds Phasewick guide only; email-assets.ts and assets/migrations/fixtures unchanged", () => {
  const defaultEmailAssets = fs.readFileSync(path.join(GENERATED, "email-assets.ts"), "utf8");
  const outDir = runBuild([]);
  try {
    const manual = fs.readFileSync(path.join(outDir, "manual.ts"), "utf8");
    assert.match(manual, /brand: "phasewick"/);
    assert.match(manual, new RegExp(PHASEWICK_ONLY));
    assert.doesNotMatch(manual, /\bBid Desk\b/);
    assert.doesNotMatch(manual, /GoColosseum Marketplace challenges/);
    assert.equal(fs.readFileSync(path.join(outDir, "email-assets.ts"), "utf8"), defaultEmailAssets);
    for (const name of ["migrations.ts", "fixtures.ts"]) {
      assert.equal(fs.readFileSync(path.join(outDir, name), "utf8"), fs.readFileSync(path.join(GENERATED, name), "utf8"), name);
    }
    // src/generated is the test build (--all-brands: shared files plus both brand layers), so every asset this
    // single-brand build embeds must be there byte for byte; the test build only adds the other layer's files.
    const entries = (file: string) => fs.readFileSync(file, "utf8").split("\n").filter(l => l.startsWith("  \"/")).map(l => l.replace(/,$/, ""));
    const allBrands = new Set(entries(path.join(GENERATED, "assets.ts")));
    const missing = entries(path.join(outDir, "assets.ts")).filter(l => !allBrands.has(l));
    assert.deepEqual(missing.map(l => l.slice(2, l.indexOf("\":"))), [], "assets.ts entries differ from the test build");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("build-assets --email-assets: manual.ts still embeds the Phasewick guide; other outputs unchanged", () => {
  const outDir = runBuild(["--email-assets"]);
  try {
    const manual = fs.readFileSync(path.join(outDir, "manual.ts"), "utf8");
    assert.match(manual, /brand: "phasewick"/);
    assert.match(manual, new RegExp(PHASEWICK_ONLY));
    assert.doesNotMatch(manual, new RegExp(OTHER_PRODUCT_ONLY));
    assert.doesNotMatch(manual, /\bBid Desk\b/);
    // migrations.ts is unchanged.
    assert.equal(fs.readFileSync(path.join(outDir, "migrations.ts"), "utf8"), fs.readFileSync(path.join(GENERATED, "migrations.ts"), "utf8"), "migrations.ts");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});