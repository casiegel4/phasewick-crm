// Guards against pulling app/src/security.ts into the Worker bundle. That module calls
// crypto.randomBytes at top level for DUMMY_HASH, which Cloudflare rejects in global scope.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const WORKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(WORKER, "..");
const APP_SRC = path.join(ROOT, "app", "src");

// Matches side-effect, default, namespace, named (incl. multi-line), and `export ... from` forms.
const IMPORT_RE = /(?:import|export)(?:\s+type)?(?:\s+(?:[\w*{][\s\S]*?\s+from))?\s*["']([^"']+)["']/g;

/** Relative .js/.ts imports only; skips node:/cloudflare:/bare packages. */
function localSpecifiers(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    const spec = m[1];
    if (spec.startsWith("./") || spec.startsWith("../")) out.push(spec);
  }
  return out;
}

function resolveImport(fromFile: string, spec: string): string | null {
  const base = path.resolve(path.dirname(fromFile), spec.replace(/\.js$/, ""));
  for (const cand of [`${base}.ts`, `${base}.js`, path.join(base, "index.ts"), path.join(base, "index.js")]) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

/** app/src/*.ts files reachable from worker entrypoints via relative imports. */
function appModulesReachableFromWorker(): string[] {
  const entries = [path.join(WORKER, "src", "index.ts"), path.join(WORKER, "src", "app.ts")];
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, "utf8");
    for (const spec of localSpecifiers(src)) {
      const resolved = resolveImport(file, spec);
      if (!resolved || seen.has(resolved)) continue;
      queue.push(resolved);
    }
  }
  return [...seen].filter(f => f.startsWith(APP_SRC + path.sep) && f.endsWith(".ts")).sort();
}

test("Worker esbuild metafile excludes app/src/security.ts", async () => {
  const result = await esbuild.build({
    entryPoints: [path.join(WORKER, "src", "index.ts")],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "neutral",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["browser", "module", "main"],
    // Mirror wrangler: leave node:/cloudflare: builtins external; generated assets resolve as real files.
    external: ["node:*", "cloudflare:*"],
    logLevel: "silent"
  });
  const inputs = Object.keys(result.metafile!.inputs);
  assert.ok(inputs.length > 20, "expected a real Worker graph");
  assert.ok(inputs.some(p => p.replace(/\\/g, "/").endsWith("src/security.ts") && !p.includes("app/")), "worker/src/security.ts should be bundled");
  const banned = inputs.filter(p => p.replace(/\\/g, "/").endsWith("app/src/security.ts"));
  assert.deepEqual(banned, [], "app/src/security.ts must not enter the Worker bundle (top-level randomBytes)");
});

test("app modules reachable from the Worker never import ./security.js", () => {
  const reachable = appModulesReachableFromWorker();
  for (const name of ["clients.ts", "ai.ts", "records.ts"]) {
    assert.ok(reachable.some(f => f.endsWith(path.sep + name)), `${name} should be in the Worker import graph`);
  }
  for (const file of reachable) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(src, /from\s+["']\.\/security\.js["']/, path.relative(ROOT, file));
  }
});

test("Worker bundle excludes app/src/config.ts (module-scope import.meta.url / fileURLToPath crashes workerd at startup)", async () => {
  const result = await esbuild.build({
    entryPoints: [path.join(WORKER, "src", "index.ts")],
    bundle: true, write: false, metafile: true, format: "esm", platform: "neutral",
    conditions: ["workerd", "worker", "browser"], mainFields: ["browser", "module", "main"],
    external: ["node:*", "cloudflare:*"], logLevel: "silent"
  });
  const inputs = Object.keys(result.metafile!.inputs).map(p => p.replace(/\\/g, "/"));
  assert.deepEqual(inputs.filter(p => p.endsWith("app/src/config.ts")), [], "import shared helpers from a pure module (e.g. app/src/legacy-features.ts), types only from config.ts");
  assert.ok(inputs.some(p => p.endsWith("app/src/legacy-features.ts")), "legacy-features.ts should be bundled");
});
