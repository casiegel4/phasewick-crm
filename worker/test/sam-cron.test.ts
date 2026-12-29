// Worker-only: the cron trigger. Loads the real src/index.ts with a stand-in for the "cloudflare:workers" module, then runs
// scheduled() against a CrmDO on fake Durable Object storage. fetch is mocked; nothing reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import { fakeDurableObjectStorage } from "./node-sqlite.js";

const hooks = `export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:workers") return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent("export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }") };
  return next(specifier, context);
}`;
register("data:text/javascript," + encodeURIComponent(hooks));

const KEY = "test-only-sam-key-" + Math.random().toString(36).slice(2);

async function worker(env: Record<string, unknown>) {
  const mod: any = await import("../src/index.ts");
  let ready: Promise<unknown> = Promise.resolve();
  const state = { storage: fakeDurableObjectStorage(), blockConcurrencyWhile: (fn: () => Promise<unknown>) => (ready = fn()) };
  const gets: string[] = [];
  const fullEnv: any = { ...env };
  const obj = new mod.CrmDO(state, fullEnv);
  await ready;
  fullEnv.CRM_DO = { idFromName: (n: string) => n, get: (id: string) => { gets.push(id); return obj; } };
  const waits: Promise<unknown>[] = [];
  // scheduledTime is fixed at UTC hour 11 (not Date.now()) so this test is deterministic regardless of when it runs:
  // CrmDO.runScheduled() only runs the daily agreement-expiry sweep and SAM.gov sync when the cron fired at UTC hour 11.
  const run = () => mod.default.scheduled({ cron: "0 11 * * *", scheduledTime: Date.UTC(2026, 0, 15, 11, 0, 0) }, fullEnv, { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} });
  return { obj, db: obj.db, gets, waits, run };
}

test("wrangler.jsonc has the daily cron trigger the scheduled() handler serves", () => {
  const cfg = fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(cfg, /"triggers": \{ "crons": \["0 11 \* \* \*"\] \}/);
  assert.match(fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8"), /async scheduled\(/);
});

test("scheduled() without SAM_GOV_API_KEY runs only the agreement expiry sweep: no SAM.gov sync and no outside call", async () => {
  const orig = globalThis.fetch, origLog = console.log;
  const printed: string[] = [];
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error("must not be called"); }) as typeof fetch;
  console.log = (...x: unknown[]) => { printed.push(x.map(String).join(" ")); };
  const t = new Date(); t.setDate(t.getDate() + 20);
  const soon = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  try {
    for (const env of [{}, { SAM_GOV_API_KEY: "" }, { SAM_GOV_API_KEY: "   " }]) {
      const w = await worker(env);
      w.db.prepare("INSERT INTO sam_searches (id, name) VALUES ('s1', 'Fictional search')").run();
      w.db.prepare("INSERT INTO partners (id, name, type, nda_expires) VALUES ('p1', 'Fictional Partner LLC', 'Sub', ?)").run(soon);
      await w.run();
      assert.deepEqual(w.gets, ["main"], JSON.stringify(env));
      assert.equal(w.waits.length, 1);
      assert.deepEqual(await Promise.all(w.waits), [undefined]);
      assert.equal(w.db.prepare("SELECT COUNT(*) n FROM activity_log WHERE action = 'sam_sync'").get().n, 0);
      assert.equal(w.db.prepare("SELECT COUNT(*) n FROM pipeline_snapshots").get().n, 1, "the day's pipeline totals are recorded");
      assert.deepEqual(w.db.prepare("SELECT text, partner, created_by FROM followups").all(), [{ text: "Renew NDA with Fictional Partner LLC", partner: "p1", created_by: null }]);
    }
    assert.equal(calls, 0);
    assert.ok(printed.every(l => !l.startsWith("SAM.gov")), "no SAM.gov sync was attempted");
  } finally { globalThis.fetch = orig; console.log = origLog; }
});

test("scheduled() with the key runs one sync in the Durable Object, imports new notices, logs it, and never prints the key", async () => {
  const orig = globalThis.fetch, origLog = console.log;
  const urls: URL[] = [], printed: string[] = [];
  globalThis.fetch = (async (input: any) => {
    urls.push(new URL(String(input)));
    return new Response(JSON.stringify({ totalRecords: 1, opportunitiesData: [{ noticeId: "e1b2c3d4e5f60001", title: "Fictional Grounds Maintenance", fullParentPathName: "DEPARTMENT OF EXAMPLES", naicsCode: "561730", type: "Solicitation", typeOfSetAside: "8A" }],
      links: [{ rel: "self", href: `https://api.sam.gov/opportunities/v2/search?api_key=${KEY}` }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  console.log = (...x: unknown[]) => { printed.push(x.map(String).join(" ")); };
  try {
    const w = await worker({ SAM_GOV_API_KEY: KEY, SAM_PAGE_SIZE: "25" });
    w.db.prepare("INSERT INTO sam_searches (id, name, naics) VALUES ('s1', 'Fictional search', '[\"561730\"]')").run();
    await w.run();
    assert.deepEqual(w.gets, ["main"]);
    await Promise.all(w.waits);
    assert.equal(urls.length, 1);
    assert.equal(urls[0].searchParams.get("limit"), "25");
    assert.equal(urls[0].searchParams.get("ncode"), "561730");
    const p = w.db.prepare("SELECT title, source, source_id, set_aside, type, created_by FROM pursuits WHERE source = 'SAM.gov'").all();
    assert.deepEqual(p, [{ title: "Fictional Grounds Maintenance", source: "SAM.gov", source_id: "e1b2c3d4e5f60001", set_aside: "8(a)", type: "RFP", created_by: null }]);
    const log = w.db.prepare("SELECT user_email, summary FROM activity_log WHERE action = 'sam_sync'").all();
    assert.deepEqual(log, [{ user_email: "SAM.gov scheduled sync", summary: "SAM.gov sync (scheduled): 1 new pursuit, 0 already imported" }]);
    await w.run();
    await Promise.all(w.waits);
    assert.equal(w.db.prepare("SELECT COUNT(*) n FROM pursuits WHERE source = 'SAM.gov'").get().n, 1, "the next run dedupes");
    assert.ok(printed.some(l => l.startsWith("SAM.gov scheduled sync:")));
    assert.ok(!printed.join("\n").includes(KEY));
    assert.ok(!JSON.stringify(w.db.prepare("SELECT * FROM activity_log").all()).includes(KEY));
  } finally { globalThis.fetch = orig; console.log = origLog; }
});
