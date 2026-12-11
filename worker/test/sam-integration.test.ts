import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, openTestDb, setup } from "./helpers.js";
import { loadSamConfig, msUntilHourUtc, runSamSync, type SamDeps } from "../../app/src/sam.js";
import { GOVWIN_KEYS, createGovwinAdapter } from "../../app/src/govwin.js";

// Every SAM.gov reply here is a fictional, hand-written stand-in. fetch is mocked in every test; nothing reaches the network.
const KEY = "test-only-sam-key-" + Math.random().toString(36).slice(2);
const S = "/api/integrations/sam/searches";
const SYNC = "/api/integrations/sam/sync";
const NOW = Date.UTC(2026, 10, 10, 15, 0);

const notice = (id: string, over: Record<string, unknown> = {}) => ({
  noticeId: id, title: `Fictional Help Desk Modernization ${id}`, solicitationNumber: `SAMPLE-SOL-${id.slice(0, 6)}`,
  fullParentPathName: "DEPARTMENT OF EXAMPLES.BUREAU OF SAMPLE AFFAIRS.OFFICE OF DEMO PROGRAMS", postedDate: "2026-11-09", type: "Sources Sought",
  typeOfSetAside: "SBA", typeOfSetAsideDescription: "Total Small Business Set-Aside (FAR 19.5)", responseDeadLine: "2026-12-01T17:00:00-05:00",
  naicsCode: "541512", uiLink: `https://sam.gov/opp/${id}/view`, active: "Yes", ...over
});
// SAM.gov echoes the request, key included, in links.self; the app must never keep that.
const reply = (notices: unknown[], total = notices.length) => ({ totalRecords: total, limit: 100, offset: 0, opportunitiesData: notices, links: [{ rel: "self", href: `https://api.sam.gov/opportunities/v2/search?api_key=${KEY}&limit=100` }] });

function mockSam(handler: (url: URL) => { status?: number; body?: unknown } | Promise<never>) {
  const calls: URL[] = [];
  const fetch = (async (input: any) => {
    const url = new URL(String(input));
    calls.push(url);
    const out = await handler(url);
    return new Response(JSON.stringify(out.body ?? {}), { status: out.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const samDeps = (fetch: typeof globalThis.fetch, env: Record<string, string> = {}): Partial<SamDeps> => ({ config: loadSamConfig(env), apiKey: () => KEY, fetch, now: () => NOW });
const search = (over: Record<string, unknown> = {}) => ({ name: "Fictional IT services", naics: ["541512", "541511"], setAside: "SBA", keywords: "help desk", postedWithinDays: 7, ...over });

async function connected(handler: Parameters<typeof mockSam>[0] = () => ({ body: reply([]) }), env: Record<string, string> = {}) {
  const sam = mockSam(handler);
  const { app, db } = await setup({}, undefined, { sam: samDeps(sam.fetch, env) });
  return { app, db, sam, a: await login(app, ADMIN) };
}

test("no key: Integrations shows both cards as not connected, every SAM.gov and GovWin route answers 409, and nothing calls out", async () => {
  let calls = 0;
  const spy = (async () => { calls++; throw new Error("must not be called"); }) as typeof fetch;
  const { app, db } = await setup({}, undefined, { sam: { fetch: spy }, fetch: spy });
  const a = await login(app, ADMIN);
  const st = await a.get("/api/integrations");
  assert.equal(st.statusCode, 200);
  assert.equal(st.json().sam.configured, false);
  // FOR-28 G3: same 409s and codes, but the on-screen reason never names the secret.
  assert.equal(st.json().sam.reason, "SAM.gov is not connected. Ask an Admin to connect it.");
  assert.doesNotMatch(st.json().sam.reason, /SAM_GOV_API_KEY|_KEY\b/);
  assert.equal(st.json().govwin.configured, false);
  assert.equal(st.json().govwin.connected, false);
  assert.deepEqual(st.json().govwin.missing, [...GOVWIN_KEYS]);
  const routes: [string, string, unknown?][] = [["GET", S], ["POST", S, search()], ["PUT", `${S}/s1`, { name: "x" }], ["DELETE", `${S}/s1`], ["POST", SYNC], ["POST", "/api/integrations/govwin/test"]];
  for (const [method, url, body] of routes) {
    const res = method === "GET" ? await a.get(url) : await a.send(method as any, url, body);
    assert.equal(res.statusCode, 409, `${method} ${url}`);
    assert.equal(res.json().code, "not_configured", url);
    assert.match(res.json().error, /not connected/, url);
  }
  assert.equal(calls, 0, "no outside call");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sam_searches").get() as any).n, 0);
  assert.equal(activity(db).filter(r => r.action === "sam_sync").length, 0);
  const direct = await runSamSync(db as any, { config: loadSamConfig({}), apiKey: () => "  ", fetch: spy }, { id: null, email: "x" }, "scheduled");
  assert.deepEqual(direct, { status: 409, error: (st.json().sam.reason) });
  assert.equal(calls, 0, "the scheduled path stops before any call too");
});

test("Admin only: Manager, Editor, Member and Viewer get 403 on integrations, saved searches and sync; signed out gets 401", async () => {
  const { app, db, a, sam } = await connected();
  const id = (await a.send("POST", S, search())).json().id;
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) {
    await addUser(db, `${role.toLowerCase()}@example.com`, role);
    const u = await login(app, `${role.toLowerCase()}@example.com`);
    assert.equal((await u.get("/api/integrations")).statusCode, 403, `${role} status`);
    assert.equal((await u.get(S)).statusCode, 403, `${role} list`);
    for (const [method, url, body] of [["POST", S, search({ name: "Theirs" })], ["PUT", `${S}/${id}`, { name: "Theirs" }], ["DELETE", `${S}/${id}`], ["POST", SYNC], ["POST", "/api/integrations/govwin/test"]] as const) {
      assert.equal((await u.send(method, url, body)).statusCode, 403, `${role} ${method} ${url}`);
    }
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/integrations" })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: S })).statusCode, 401);
  assert.equal(sam.calls.length, 0, "no sync ran");
  assert.deepEqual((await a.get(S)).json().map((s: any) => s.name), ["Fictional IT services"]);
});

test("saved search CRUD: validation, one activity entry per change, no-op edits not logged, limits", async () => {
  const { db, a } = await connected();
  const made = await a.send("POST", S, search({ naics: "541512, 541511 541512", keywords: "  help\tdesk  " }));
  assert.equal(made.statusCode, 201, made.body);
  const s = made.json();
  assert.deepEqual([s.naics, s.keywords, s.setAside, s.postedWithinDays, s.active], [["541512", "541511"], "help desk", "SBA", 7, true]);
  const cases: [Record<string, unknown>, string][] = [
    [{ name: "" }, "name"], [{ name: "x".repeat(81) }, "name"], [{ naics: ["54151"] }, "naics"], [{ naics: ["abcdef"] }, "naics"],
    [{ naics: Array.from({ length: 11 }, (_, i) => String(541500 + i)) }, "naics"], [{ naics: { a: 1 } }, "naics"], [{ setAside: "MADEUP" }, "setAside"],
    [{ postedWithinDays: 0 }, "postedWithinDays"], [{ postedWithinDays: 366 }, "postedWithinDays"], [{ postedWithinDays: 2.5 }, "postedWithinDays"],
    [{ keywords: "x".repeat(201) }, "keywords"], [{ active: "yes" }, "active"]
  ];
  for (const [over, field] of cases) {
    const res = await a.send("POST", S, search(over));
    assert.equal(res.statusCode, 400, JSON.stringify(over));
    assert.ok(res.json().fields[field], `${field}: ${res.body}`);
  }
  const ed = await a.send("PUT", `${S}/${s.id}`, { active: false, postedWithinDays: "30", setAside: "" });
  assert.equal(ed.statusCode, 200, ed.body);
  assert.deepEqual([ed.json().active, ed.json().postedWithinDays, ed.json().setAside, ed.json().name], [false, 30, "", "Fictional IT services"]);
  const logged = activity(db).length;
  assert.equal((await a.send("PUT", `${S}/${s.id}`, { active: false })).statusCode, 200);
  assert.equal(activity(db).length, logged);
  assert.equal((await a.send("PUT", `${S}/s-missing`, { name: "x" })).statusCode, 404);
  assert.equal((await a.send("DELETE", `${S}/${s.id}`)).statusCode, 200);
  assert.equal((await a.send("DELETE", `${S}/${s.id}`)).statusCode, 404);
  assert.deepEqual(activity(db).filter(r => r.entity === "sam_search").map(r => [r.action, r.summary]), [
    ["create", 'Added SAM.gov search "Fictional IT services"'],
    ["edit", 'Edited SAM.gov search "Fictional IT services": setAside, postedWithinDays, active'],
    ["delete", 'Deleted SAM.gov search "Fictional IT services"']
  ]);
  for (let i = 0; i < 20; i++) assert.equal((await a.send("POST", S, search({ name: `Search ${i}` }))).statusCode, 201);
  assert.match((await a.send("POST", S, search({ name: "One too many" }))).json().error, /at most 20/);
});

test("sync imports new notices as SAM.gov pursuits through the documented query, dedupes by notice id, and logs each step", async () => {
  const byCode: Record<string, unknown[]> = {
    "541512": [notice("a1b2c3d4e5f60001"), notice("a1b2c3d4e5f60002", { typeOfSetAside: "SDVOSBC", type: "Combined Synopsis/Solicitation", naicsCode: "541512" })],
    "541511": [notice("a1b2c3d4e5f60002"), notice("a1b2c3d4e5f60003", { typeOfSetAside: null, typeOfSetAsideDescription: null, responseDeadLine: null, type: "Award Notice", naicsCode: "541511" })]
  };
  const { db, a, sam } = await connected(url => ({ body: reply(byCode[url.searchParams.get("ncode") || ""] || []) }));
  assert.equal((await a.send("POST", S, search())).statusCode, 201);
  assert.equal((await a.send("POST", S, search({ name: "Paused", active: false }))).statusCode, 201);
  const res = await a.send("POST", SYNC);
  assert.equal(res.statusCode, 200, res.body);
  const r = res.json();
  assert.deepEqual({ searches: r.searches, requests: r.requests, fetched: r.fetched, imported: r.imported, duplicates: r.duplicates, invalid: r.invalid, errors: r.errors, trigger: r.trigger },
    { searches: 1, requests: 2, fetched: 4, imported: 3, duplicates: 1, invalid: 0, errors: [], trigger: "manual" });

  assert.equal(sam.calls.length, 2, "one request per NAICS code of the active search");
  const q = sam.calls[0];
  assert.equal(q.origin + q.pathname, "https://api.sam.gov/opportunities/v2/search");
  assert.equal(q.searchParams.get("api_key"), KEY);
  assert.deepEqual(["postedFrom", "postedTo", "limit", "offset", "ncode", "typeOfSetAside", "title"].map(k => q.searchParams.get(k)), ["11/04/2026", "11/10/2026", "100", "0", "541512", "SBA", "help desk"]);

  const imported = (await a.get("/api/pursuits")).json().filter((p: any) => p.source === "SAM.gov");
  assert.equal(imported.length, 3);
  const p1 = imported.find((p: any) => p.sourceId === "a1b2c3d4e5f60001");
  assert.deepEqual({ title: p1.title, agency: p1.agency, solicitation: p1.solicitation, naics: p1.naics, type: p1.type, setAside: p1.setAside, due: p1.due, stage: p1.stage, sourceUrl: p1.sourceUrl },
    { title: "Fictional Help Desk Modernization a1b2c3d4e5f60001", agency: "DEPARTMENT OF EXAMPLES / BUREAU OF SAMPLE AFFAIRS", solicitation: "SAMPLE-SOL-a1b2c3", naics: "541512", type: "Sources Sought",
      setAside: "Small Business", due: "2026-12-01", stage: "Identified", sourceUrl: "https://sam.gov/opp/a1b2c3d4e5f60001/view" });
  assert.match(p1.notes, /^Imported from SAM\.gov notice a1b2c3d4e5f60001\. Notice type: Sources Sought\./);
  assert.equal(p1.history[0].text, "Imported from SAM.gov notice a1b2c3d4e5f60001.");
  assert.ok(typeof p1.score?.total === "number", "imported pursuits are scored like any other");
  const p2 = imported.find((p: any) => p.sourceId === "a1b2c3d4e5f60002"), p3 = imported.find((p: any) => p.sourceId === "a1b2c3d4e5f60003");
  assert.deepEqual([p2.setAside, p2.type, p3.setAside, p3.type, p3.due], ["SDVOSB", "RFP", "", "", ""]);
  const own = (await a.get("/api/pursuits")).json().find((p: any) => p.id === "o1");
  assert.deepEqual([own.source, own.sourceId, own.sourceUrl], ["", "", ""], "pursuits added in the app have no source");

  const log = activity(db);
  assert.equal(log.filter(x => x.action === "create" && x.entity === "pursuit" && /^Imported pursuit ".*" from SAM\.gov notice /.test(x.summary)).length, 3);
  const synced = log.filter(x => x.action === "sam_sync");
  assert.equal(synced.length, 1);
  assert.equal(synced[0].summary, "SAM.gov sync (manual): 3 new pursuits, 1 already imported");
  assert.equal(synced[0].entity, "integration");

  const again = (await a.send("POST", SYNC)).json();
  assert.deepEqual([again.imported, again.duplicates], [0, 4], "a second sync imports nothing new");
  assert.equal((await a.send("DELETE", `/api/pursuits/${p1.id}`)).statusCode, 200);
  const third = (await a.send("POST", SYNC)).json();
  assert.equal(third.imported, 0, "a deleted notice is not imported again");
  assert.equal((db.prepare("SELECT pursuit_id FROM sam_notices WHERE notice_id = 'a1b2c3d4e5f60001'").get() as any).pursuit_id, "");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM pursuits WHERE source = 'SAM.gov'").get() as any).n, 2);

  const st = (await a.get("/api/integrations")).json().sam;
  assert.equal(st.configured, true);
  assert.equal(st.importedNotices, 3);
  assert.equal(st.lastSync.imported, 0);
  assert.match(st.lastSync.summary, /^SAM\.gov sync \(manual\)/);
});

test("the key never appears in responses, the activity log, stored rows or logs, even when SAM.gov echoes it or a request fails", async () => {
  const printed: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) (console as any)[k] = (...x: unknown[]) => { printed.push(x.map(String).join(" ")); };
  try {
    let mode = "ok";
    const { app, db, a } = await connected(url => {
      if (mode === "throw") return Promise.reject(new Error(`connect ECONNREFUSED ${url.href}`));
      if (mode === "401") return { status: 401, body: { error: { code: "API_KEY_INVALID", message: `An invalid api_key ${KEY} was supplied` } } };
      return { body: reply([notice("b1b2c3d4e5f60001", { title: `Fictional notice quoting ${KEY}` })]) };
    });
    const bodies: string[] = [];
    const keep = async (p: Promise<{ body: string }>) => { const res = await p; bodies.push(res.body); return res; };
    await keep(a.send("POST", S, search({ naics: [] })));
    const ok = await keep(a.send("POST", SYNC));
    assert.equal(ok.json().imported, 1);
    mode = "401";
    const rejected = await keep(a.send("POST", SYNC));
    assert.deepEqual(rejected.json().errors.map((e: any) => e.code), ["key_rejected"]);
    assert.match(rejected.json().errors[0].message, /rejected the server's key/);
    mode = "throw";
    const down = await keep(a.send("POST", SYNC));
    assert.deepEqual(down.json().errors.map((e: any) => e.code), ["network"]);
    for (const url of ["/api/integrations", S, "/api/pursuits", "/api/bootstrap", "/api/activity?limit=500", "/api/backup/export", "/api/export/pursuits.csv"]) await keep(a.get(url));
    const dump = JSON.stringify((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map(t => db.prepare(`SELECT * FROM "${t.name}"`).all()));
    assert.ok(dump.includes("[redacted]"), "SAM.gov text that quoted the key was scrubbed, not dropped");
    for (const [label, text] of [["responses", bodies.join("\n")], ["database", dump], ["logs", printed.join("\n")]]) {
      assert.ok(!text.includes(KEY), `${label} contain the key`);
      assert.ok(!text.includes(KEY.slice(0, 20)), `${label} contain part of the key`);
    }
    await app.close();
  } finally { Object.assign(console, orig); }
});

test("request budget, SAM.gov errors and timeouts are reported by code; a busy sync is refused", async () => {
  let status = 200;
  const { a } = await connected(() => ({ status, body: status === 200 ? reply([notice("c1b2c3d4e5f60001")], 250) : {} }), { SAM_MAX_REQUESTS: "3" });
  await a.send("POST", S, search({ naics: ["541511", "541512", "541519", "541611"] }));
  const capped = (await a.send("POST", SYNC)).json();
  assert.deepEqual([capped.requests, capped.skippedRequests, capped.more, capped.imported, capped.duplicates], [3, 1, true, 1, 2]);
  for (const [s, code] of [[429, "rate_limited"], [403, "key_rejected"], [500, "http_500"]] as const) {
    status = s;
    const r = (await a.send("POST", SYNC)).json();
    assert.deepEqual(new Set(r.errors.map((e: any) => e.code)), new Set([code]), String(s));
  }

  let release = () => {};
  let n = 0;
  const slow = await connected(() => (n++ ? { body: reply([]) } : new Promise<never>((_, reject) => { release = () => reject(new Error("aborted")); })));
  await slow.a.send("POST", S, search({ naics: [] }));
  const first = slow.a.send("POST", SYNC);
  await new Promise(r => setTimeout(r, 20));
  const busy = await slow.a.send("POST", SYNC);
  assert.equal(busy.statusCode, 409);
  assert.match(busy.json().error, /already running/);
  release();
  assert.deepEqual((await first).json().errors.map((e: any) => e.code), ["network"]);
  assert.equal((await slow.a.send("POST", SYNC)).statusCode, 200, "the guard is released after a sync");

  const timed = await connected();
  const hang: Partial<SamDeps> = { fetch: ((_: unknown, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as any };
  const r = await runSamSync(timed.db as any, { config: { ...loadSamConfig({}), timeoutMs: 20 }, apiKey: () => KEY, fetch: hang.fetch! }, { id: null, email: "x" }, "scheduled");
  assert.ok("ok" in r);
  assert.equal(r.searches, 0, "no saved searches: nothing to call");
  await timed.a.send("POST", S, search({ naics: [] }));
  const r2 = await runSamSync(timed.db as any, { config: { ...loadSamConfig({}), timeoutMs: 20 }, apiKey: () => KEY, fetch: hang.fetch! }, { id: null, email: "x" }, "scheduled");
  assert.ok("ok" in r2 && r2.errors[0].code === "timeout", JSON.stringify(r2));
});

test("SAM.gov settings: safe base URL, clamped limits, the daily hour, and the Node schedule's next run", () => {
  const d = loadSamConfig({});
  assert.deepEqual(d, { baseUrl: "https://api.sam.gov", timeoutMs: 20000, pageSize: 100, maxRequests: 5, syncHourUtc: 11 });
  assert.equal(loadSamConfig({ SAM_GOV_BASE_URL: "http://example.com" }).baseUrl, "https://api.sam.gov", "plain http only for loopback");
  assert.equal(loadSamConfig({ SAM_GOV_BASE_URL: "http://127.0.0.1:9999/sam/" }).baseUrl, "http://127.0.0.1:9999/sam");
  assert.deepEqual([loadSamConfig({ SAM_PAGE_SIZE: "5000" }).pageSize, loadSamConfig({ SAM_MAX_REQUESTS: "0" }).maxRequests, loadSamConfig({ SAM_SYNC_HOUR_UTC: "off" }).syncHourUtc], [1000, 1, null]);
  assert.equal(msUntilHourUtc(Date.UTC(2026, 0, 1, 10, 30), 11), 30 * 60000);
  assert.equal(msUntilHourUtc(Date.UTC(2026, 0, 1, 11, 0), 11), 864e5, "exactly on the hour waits for tomorrow");
});

test("GovWin: with every setting present it says keys found but stays disabled; the stub never calls out and never shows a value", async () => {
  let calls = 0;
  const spy = (async () => { calls++; throw new Error("must not be called"); }) as typeof fetch;
  const secret = "test-only-govwin-" + Math.random().toString(36).slice(2);
  const creds = Object.fromEntries(GOVWIN_KEYS.map(k => [k, `${secret}-${k}`]));
  const { app } = await setup({}, undefined, { fetch: spy, govwin: { credentials: () => creds } });
  const a = await login(app, ADMIN);
  const st = await a.get("/api/integrations");
  assert.deepEqual({ configured: st.json().govwin.configured, connected: st.json().govwin.connected, enabled: st.json().govwin.enabled, missing: st.json().govwin.missing }, { configured: true, connected: false, enabled: false, missing: [] });
  const t = await a.send("POST", "/api/integrations/govwin/test");
  assert.equal(t.statusCode, 501);
  assert.equal(t.json().code, "not_built");
  assert.ok(!st.body.includes(secret) && !t.body.includes(secret));
  await assert.rejects(createGovwinAdapter({ credentials: () => creds }).searchOpportunities({ keywords: "x" }), /stub/);
  await assert.rejects(createGovwinAdapter({ credentials: () => ({ GOVWIN_CLIENT_ID: "only-one" }) }).searchOpportunities({}), /not connected/);
  const partial = await setup({}, undefined, { govwin: { credentials: () => ({ GOVWIN_CLIENT_ID: secret }) } });
  const p = (await (await login(partial.app, ADMIN)).get("/api/integrations")).json().govwin;
  assert.deepEqual(p.missing, ["GOVWIN_CLIENT_SECRET", "GOVWIN_USERNAME", "GOVWIN_PASSWORD"]);
  assert.equal(calls, 0);
});

test("Durable Object storage: a sync imports, dedupes and logs inside transactionSync", async () => {
  const sam = mockSam(() => ({ body: reply([notice("d1b2c3d4e5f60001"), notice("d1b2c3d4e5f60002"), notice("d1b2c3d4e5f60001")]) }));
  const { app, db } = await setup({}, openTestDb("do"), { sam: samDeps(sam.fetch) });
  const a = await login(app, ADMIN);
  assert.equal((await a.send("POST", S, search({ naics: [] }))).statusCode, 201);
  const r = (await a.send("POST", SYNC)).json();
  assert.deepEqual([r.imported, r.duplicates], [2, 1]);
  assert.deepEqual([(await a.send("POST", SYNC)).json().imported, (db.prepare("SELECT COUNT(*) n FROM sam_notices").get() as any).n], [0, 2]);
  assert.equal(activity(db).filter(x => x.action === "sam_sync").length, 2);
});
