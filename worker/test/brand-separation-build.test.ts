// Brand separation, checked on the real Worker bundle. We run scripts/build-assets.mjs the way wrangler.jsonc does
// into a temp folder, then bundle src/index.ts with esbuild against that output, as wrangler would. The test checks the
// bundle holds the IQ Sig layer (so a broken build can't pass by being empty) and holds nothing from another product.
// Assertions report what leaked, never file bodies.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import * as esbuild from "esbuild";

const WORKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(WORKER, "..");
const APP = path.join(ROOT, "app");
const SCRIPT = path.join(WORKER, "scripts", "build-assets.mjs");
const GEN_REAL = path.join(WORKER, "src", "generated");
type Brand = "iqsig";

const walk = (dir: string): string[] => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : [p];
});
const posix = (p: string) => p.split(path.sep).join("/");

/** Public paths a layer serves: files under app/src/brands/<brand>/public. */
const layerPublicPaths = (brand: Brand) => {
  const dir = path.join(APP, "src", "brands", brand, "public");
  return walk(dir).map(f => "/" + posix(path.relative(dir, f)));
};

/** Resolve src/generated/* to a temp build's output; imports inside that output resolve as if it sat in src/generated. */
const generatedFrom = (outDir: string): esbuild.Plugin => ({
  name: "generated-from-temp",
  setup(b) {
    b.onResolve({ filter: /(^|\/)generated\/[\w-]+\.js$/ }, args => {
      if (!args.importer.startsWith(path.join(WORKER, "src") + path.sep)) return undefined;
      return { path: path.join(outDir, path.basename(args.path, ".js") + ".ts") };
    });
    b.onResolve({ filter: /^\.\.?\// }, args => {
      if (!args.importer.startsWith(outDir + path.sep) || (args.pluginData && args.pluginData.again)) return undefined;
      return b.resolve(args.path, { resolveDir: GEN_REAL, kind: args.kind, importer: path.join(GEN_REAL, path.basename(args.importer)), pluginData: { again: true } });
    });
  }
});

const bundles = new Map<Brand, Promise<{ text: string; inputs: string[] }>>();
function bundleFor(brand: Brand) {
  if (!bundles.has(brand)) bundles.set(brand, (async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), `brand-bundle-${brand}-`));
    try {
      execFileSync("node", [SCRIPT, "--out", outDir], { cwd: WORKER, stdio: "pipe" });
      const result = await esbuild.build({
        entryPoints: [path.join(WORKER, "src", "index.ts")], bundle: true, write: false, metafile: true, format: "esm",
        platform: "neutral", conditions: ["workerd", "worker", "browser"], mainFields: ["browser", "module", "main"],
        external: ["node:*", "cloudflare:*"], logLevel: "silent", plugins: [generatedFrom(outDir)]
      });
      const inputs = Object.keys(result.metafile!.inputs).map(p => posix(path.relative(ROOT, path.resolve(p))));
      return { text: result.outputFiles![0].text, inputs };
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  })());
  return bundles.get(brand)!;
}

const layerSources = (inputs: string[], brand: Brand) => inputs.filter(p => p.startsWith(`app/src/brands/${brand}/`) || p.startsWith(`worker/src/brands/${brand}/`));
const servedPaths = (text: string) => new Set([...text.matchAll(/"(\/[^"\s]+)": \{ type: "/g)].map(m => m[1]));

// This repository carries one site's brand layer. The tests check the bundle holds it, that no other layer exists to
// leak in, and that no other product's brand folder, email assets or feature code reached the bundle.
test("iqsig bundle holds its own brand layer", async () => {
  const { text, inputs } = await bundleFor("iqsig");
  assert.ok(inputs.length > 50, "expected a real Worker graph");
  assert.ok(layerSources(inputs, "iqsig").some(p => p.endsWith("/layer.ts")), "iqsig layer.ts is bundled");
  const served = servedPaths(text);
  const own = layerPublicPaths("iqsig");
  assert.ok(own.length > 0);
  for (const p of own) assert.ok(served.has(p), `iqsig serves ${p}`);
});

test("the repository holds no other brand layer", () => {
  for (const dir of [path.join(APP, "src", "brands"), path.join(WORKER, "src", "brands")]) {
    const layers = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
    assert.deepEqual(layers, ["iqsig"], `${posix(path.relative(ROOT, dir))} holds only the iqsig layer`);
  }
});

test("iqsig bundle has no other brand folder, email assets or removed feature code", async () => {
  const { text, inputs } = await bundleFor("iqsig");
  assert.deepEqual(inputs.filter(p => /brands\/(?!iqsig\/)/.test(p)), [], "no source from another brand layer");
  // Phasewick's own brand files sit directly under /brand/; a subfolder there would be another product's.
  assert.deepEqual([...servedPaths(text)].filter(p => /^\/brand\/[^/]+\//.test(p)), [], "no brand subfolders");
  const hosts = new Set([...text.matchAll(/\b([a-z0-9-]+)\.crmpicks\.org\b/g)].map(m => m[1]));
  assert.deepEqual([...hosts].filter(h => h !== "iqsig"), [], "only the Phasewick site's host");
  for (const marker of ["OneDrive", "onedrive", "cobrand", "challenge-docs", "LEGACY_FEATURES"]) {
    assert.equal(text.split(marker).length - 1, 0, `iqsig bundle holds "${marker}"`);
  }
  assert.match(text, /EMAIL_ASSETS = \{\}/);
  assert.match(text, /brand: "phasewick"/);
});
