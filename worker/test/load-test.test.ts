// The load test must never be pointed at a real site, so it refuses any address before it starts anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "load-test.mjs");

test("load-test refuses an address and out-of-range options", () => {
  for (const args of [["https://example.com"], ["--url", "https://example.com"], ["--host=example.com"], ["--users", "0"], ["--seconds", "1.5"]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "", "nothing was started");
    assert.match(r.stderr, /no option for an address/);
  }
});
