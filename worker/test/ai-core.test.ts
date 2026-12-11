import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { aiGate, aiKeyFromEnv, createAiRuntime, extractJson, loadAiConfig, type AiConfig, type AiDeps } from "../../app/src/ai.js";

const KEY = "test-key-not-real";
const OFF = "AI features are turned off. Ask an Admin to turn on AI."; // FOR-28 G3: no env-var name on screen
const NOT_SET_UP = "AI isn't set up on this site yet. Ask an Admin to add an AI key.";

interface Sent { url: string; headers: Record<string, string>; body: any; signal?: AbortSignal }
type Respond = (s: Sent) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const message = (over: Record<string, unknown> = {}) => ({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "thinking", thinking: "private reasoning", signature: "sig" }, { type: "text", text: "Hello from the stub." }],
  usage: { input_tokens: 120, output_tokens: 34 }, ...over
});

async function rig(o: { config?: Partial<AiConfig>; env?: Record<string, string>; key?: string | null; respond?: Respond; now?: () => number } = {}) {
  const sent: Sent[] = [];
  // Echo the requested model so ai_usage matches what was asked for (unless a test stubs a fallback model).
  const respond = o.respond ?? ((s: Sent) => json(message({ model: s.body?.model || "claude-haiku-5-5" })));
  const fetch = (async (url: any, init: any = {}) => {
    const s: Sent = { url: String(url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body), signal: init.signal };
    sent.push(s);
    return respond(s);
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: { ...loadAiConfig(o.env ?? {}), ...o.config }, apiKey: () => (o.key === null ? undefined : o.key ?? KEY), fetch, ...(o.now ? { now: o.now } : {}) };
  const { app, db } = await setup({}, undefined, { ai: deps });
  const admin = db.prepare("SELECT id, email FROM users WHERE email = ?").get(ADMIN) as { id: number; email: string };
  const rt = createAiRuntime(db, deps);
  const call = (user = admin, prompt = "Summarize this notice.") => rt.call({ user, feature: "fill_notice", system: "Reply briefly.", prompt });
  const usage = () => db.prepare("SELECT * FROM ai_usage ORDER BY id").all() as any[];
  return { app, db, deps, rt, sent, admin, call, usage };
}

test("loadAiConfig: defaults, AI_ENABLED, clamping, base URL", () => {
  const d = loadAiConfig({});
  assert.deepEqual(d, { enabled: true, provider: "anthropic", model: "claude-haiku-5-5", baseUrl: "https://api.anthropic.com", dailyCap: 200, perUserPerMinute: 6, timeoutMs: 20000,
    maxInputChars: 12000, maxTokens: 1024, priceInPerMTok: 0.1, priceOutPerMTok: 0.5 });
  // Old per-feature model settings are ignored: one model per site.
  assert.ok(!("proModel" in loadAiConfig({ AI_PRO_MODEL: "claude-sonnet-5-5" })));
  for (const v of ["0", "false", "FALSE", " 0 "]) assert.equal(loadAiConfig({ AI_ENABLED: v }).enabled, false, v);
  for (const v of ["1", "true", ""]) assert.equal(loadAiConfig({ AI_ENABLED: v }).enabled, true, v);
  const c = loadAiConfig({ AI_DAILY_CAP: "-5", AI_RATE_PER_MINUTE: "100000", AI_TIMEOUT_MS: "abc", AI_MAX_TOKENS: "10", AI_MODEL: "bad model; rm", AI_PRICE_IN_PER_MTOK: "2.5" });
  assert.equal(c.dailyCap, 1); assert.equal(c.perUserPerMinute, 120); assert.equal(c.timeoutMs, 20000); assert.equal(c.maxTokens, 256);
  assert.equal(c.model, "claude-haiku-5-5"); assert.equal(c.priceInPerMTok, 2.5);
  assert.equal(loadAiConfig({ ANTHROPIC_BASE_URL: "http://127.0.0.1:9999/" }).baseUrl, "http://127.0.0.1:9999");
  assert.equal(loadAiConfig({ ANTHROPIC_BASE_URL: "https://proxy.example.com/anthropic//" }).baseUrl, "https://proxy.example.com/anthropic");
  for (const ok of ["http://localhost:8787/", "http://127.0.0.1:9", "http://[::1]:9999/x/"]) assert.equal(loadAiConfig({ ANTHROPIC_BASE_URL: ok }).baseUrl, ok.replace(/\/+$/, ""), ok);
  for (const bad of ["http://api.anthropic.com", "http://proxy.example.com/anthropic", "http://127.0.0.1.example.com", "http://localhost.evil.test", "http://user@evil.test", "http://10.0.0.5:8080", "http://0.0.0.0:1"]) assert.equal(loadAiConfig({ ANTHROPIC_BASE_URL: bad }).baseUrl, "https://api.anthropic.com", bad);
  for (const bad of ["ftp://x.example.com", "not a url", "javascript:alert(1)"]) assert.equal(loadAiConfig({ ANTHROPIC_BASE_URL: bad }).baseUrl, "https://api.anthropic.com", bad);
});

test("status: off without a key, no key details leak; bootstrap and /me carry AI flags", async () => {
  const { app, call, sent } = await rig({ key: null });
  const a = await login(app, ADMIN);
  const res = await a.get("/api/ai/status");
  assert.equal(res.statusCode, 200);
  const s = res.json();
  assert.deepEqual(s, { enabled: false, model: null, canUse: true, features: ["fill_notice", "fit_score", "opportunity_match", "import_map", "report_organize"], reason: NOT_SET_UP });
  assert.deepEqual((await a.get("/api/bootstrap")).json().ai, { enabled: false, model: null, canUse: true });
  assert.equal((await a.get("/api/auth/me")).json().permissions.useAi, true);
  assert.deepEqual(await call(), { ok: false, status: 503, message: OFF });
  assert.equal(sent.length, 0);
  assert.equal((await app.inject({ method: "GET", url: "/api/ai/status" })).statusCode, 401);
});

test("AI_ENABLED=0 turns AI off even with a key", async () => {
  const { app, call, sent, usage } = await rig({ env: { AI_ENABLED: "0" } });
  const s = (await (await login(app, ADMIN)).get("/api/ai/status")).json();
  assert.equal(s.enabled, false);
  assert.equal(s.model, null);
  assert.doesNotMatch(JSON.stringify(s), /test-key/);
  assert.equal((await call()).ok, false);
  assert.equal(sent.length, 0);
  assert.equal(usage().length, 0);
});

test("status: on with a key; Editors can use AI, Members and Viewers can read status but not use it", async () => {
  const { app, db } = await rig();
  const a = await login(app, ADMIN);
  const res = await a.get("/api/ai/status");
  assert.deepEqual(res.json(), { enabled: true, model: "claude-haiku-5-5", canUse: true, features: ["fill_notice", "fit_score", "opportunity_match", "import_map", "report_organize"] });
  assert.ok(!res.body.includes(KEY));
  assert.deepEqual((await a.get("/api/bootstrap")).json().ai, { enabled: true, model: "claude-haiku-5-5", canUse: true });
  for (const [role, canUse] of [["Editor", true], ["Member", false], ["Viewer", false]] as const) {
    const email = `${role.toLowerCase()}@example.com`;
    await addUser(db, email, role);
    const c = await login(app, email);
    const st = await c.get("/api/ai/status");
    assert.equal(st.statusCode, 200, role);
    assert.equal(st.json().canUse, canUse, role);
    assert.equal(st.json().enabled, true, role);
    assert.equal((await c.get("/api/bootstrap")).json().ai.canUse, canUse, role);
    assert.equal((await c.get("/api/auth/me")).json().permissions.useAi, canUse, role);
  }
});

test("usage: Admin sees the summary; Editor, Member and Viewer get 403", async () => {
  const { app, db, call } = await rig({ config: { priceInPerMTok: 1, priceOutPerMTok: 10 } });
  assert.equal((await call()).ok, true);
  assert.equal((await call()).ok, true);
  const a = await login(app, ADMIN);
  const res = await a.get("/api/ai/usage");
  assert.equal(res.statusCode, 200);
  const u = res.json();
  assert.equal(u.enabled, true);
  assert.equal(u.model, "claude-haiku-5-5");
  assert.equal(u.dailyCap, 200);
  assert.deepEqual(u.today, { calls: 2, inputTokens: 240, outputTokens: 68 });
  assert.deepEqual(u.last30, { calls: 2, inputTokens: 240, outputTokens: 68, approxCostUsd: Math.round(((240 * 1 + 68 * 10) / 1e6) * 10000) / 10000 });
  assert.deepEqual(u.byFeature, [{ feature: "fill_notice", calls: 2 }]);
  assert.ok(!res.body.includes(KEY));
  for (const role of ["Editor", "Member", "Viewer"] as const) {
    const email = `${role.toLowerCase()}@example.com`;
    await addUser(db, email, role);
    const r = await (await login(app, email)).get("/api/ai/usage");
    assert.equal(r.statusCode, 403, role);
    assert.equal(r.json().error, "Only Admins can see AI usage.");
  }
});

test("request shape sent to the Messages API", async () => {
  const { call, sent, deps } = await rig({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9/" } });
  assert.equal((await call(undefined, "Notice text here.")).ok, true);
  assert.equal(sent.length, 1);
  const s = sent[0];
  assert.equal(s.url, "http://127.0.0.1:9/v1/messages");
  assert.equal(s.headers["x-api-key"], KEY);
  assert.equal(s.headers["anthropic-version"], "2023-06-01");
  assert.equal(s.headers["content-type"], "application/json");
  assert.ok(s.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(s.body).sort(), ["max_tokens", "messages", "model", "output_config", "system"]);
  assert.equal(s.body.model, "claude-haiku-5-5");
  assert.ok(s.body.max_tokens <= deps.config.maxTokens);
  assert.equal(s.body.system, "Reply briefly.");
  assert.deepEqual(s.body.messages, [{ role: "user", content: "Notice text here." }]);
  assert.deepEqual(s.body.output_config, { effort: "low" });
  for (const k of ["tools", "temperature", "top_p", "top_k", "thinking"]) assert.ok(!(k in s.body), k);
});

test("AI_MODEL sets the one model: a Sonnet-class model gets server-side fallbacks, Haiku never does", async () => {
  const { call, sent, usage } = await rig({ env: { AI_MODEL: "claude-sonnet-5-5" } });
  assert.equal((await call()).ok, true);
  assert.equal(sent[0].body.model, "claude-sonnet-5-5");
  assert.equal(sent[0].body.fallbacks, "default");
  assert.equal(sent[0].headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assert.deepEqual(usage().map(r => r.model), ["claude-sonnet-5-5"]);
  const plain = await rig();
  assert.equal((await plain.call()).ok, true);
  assert.equal(plain.sent[0].body.model, "claude-haiku-5-5");
  assert.ok(!("fallbacks" in plain.sent[0].body));
  assert.ok(!("anthropic-beta" in plain.sent[0].headers));
});

test("AI_PROVIDER=openrouter: chat-completions shape, no-data-retention routing, default model, key from OPENROUTER_API_KEY", async () => {
  const c = loadAiConfig({ AI_PROVIDER: "OpenRouter" });
  assert.equal(c.provider, "openrouter");
  assert.equal(c.model, "anthropic/claude-haiku-5-5");
  assert.equal(c.baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(loadAiConfig({ AI_PROVIDER: "something-else" }).provider, "anthropic");
  assert.equal(aiKeyFromEnv({ ANTHROPIC_API_KEY: "a-key", OPENROUTER_API_KEY: "o-key" }), "a-key");
  assert.equal(aiKeyFromEnv({ AI_PROVIDER: "openrouter", ANTHROPIC_API_KEY: "a-key", OPENROUTER_API_KEY: "o-key" }), "o-key");
  assert.equal(aiKeyFromEnv({ AI_PROVIDER: "openrouter", ANTHROPIC_API_KEY: "a-key" }), undefined);
  assert.equal(aiKeyFromEnv({ ANTHROPIC_API_KEY: "  " }), undefined);

  const { call, sent, usage } = await rig({
    env: { AI_PROVIDER: "openrouter", OPENROUTER_BASE_URL: "http://127.0.0.1:9/api/v1" },
    respond: () => json({ choices: [{ message: { content: "Hi from OpenRouter." }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 7 } })
  });
  const r = await call(undefined, "Notice text here.");
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.text, "Hi from OpenRouter.");
  assert.equal(sent[0].url, "http://127.0.0.1:9/api/v1/chat/completions");
  assert.equal(sent[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(sent[0].body.model, "anthropic/claude-haiku-5-5");
  assert.deepEqual(sent[0].body.provider, { zdr: true, data_collection: "deny" });
  assert.deepEqual(sent[0].body.messages, [{ role: "system", content: "Reply briefly." }, { role: "user", content: "Notice text here." }]);
  assert.deepEqual(usage().map(x => [x.model, x.input_tokens, x.output_tokens]), [["anthropic/claude-haiku-5-5", 50, 7]]);
});

test("the old model-settings routes are gone", async () => {
  const { app } = await rig();
  const a = await login(app, ADMIN);
  for (const [m, url] of [["GET", "/api/ai/pro-model"], ["PUT", "/api/ai/pro-model"], ["GET", "/api/ai/pro-draft-options"], ["GET", "/api/ai/providers"],
    ["GET", "/api/ai/providers/models?provider=anthropic"], ["PUT", "/api/ai/providers"], ["PUT", "/api/ai/providers/keys/anthropic"], ["POST", "/api/ai/providers/test"]] as const) {
    const res = m === "GET" ? await a.get(url) : await a.send(m, url, {});
    assert.equal(res.statusCode, 404, `${m} ${url}`);
  }
  const u = (await a.get("/api/ai/usage")).json();
  assert.ok(!("proModel" in u));
});

test("maxTokens per call cannot exceed the config; oversized input is refused before any call", async () => {
  const { rt, admin, sent, usage } = await rig({ config: { maxTokens: 900, maxInputChars: 500 } });
  await rt.call({ user: admin, feature: "fit_score", system: "s", prompt: "p", maxTokens: 5000 });
  await rt.call({ user: admin, feature: "fit_score", system: "s", prompt: "p", maxTokens: 300 });
  assert.deepEqual(sent.map(s => s.body.max_tokens), [900, 300]);
  const big = await rt.call({ user: admin, feature: "fit_score", system: "s", prompt: "x".repeat(501) });
  assert.equal(big.ok, false);
  assert.equal(!big.ok && big.status, 400);
  assert.equal(sent.length, 2);
  assert.equal(usage().length, 2);
});

test("thinking blocks are ignored, text blocks joined, tokens logged, key never stored or returned", async () => {
  const { app, call, usage } = await rig({
    respond: () => json(message({ content: [{ type: "text", text: "Part one. " }, { type: "thinking", thinking: "NOT THIS" }, { type: "redacted_thinking", data: "x" }, { type: "text", text: "Part two." }], usage: { input_tokens: 77, output_tokens: 9 } }))
  });
  const r = await call();
  assert.ok(r.ok);
  assert.equal(r.text, "Part one. Part two.");
  assert.equal(r.inputTokens, 77);
  assert.equal(r.outputTokens, 9);
  const rows = usage();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, r.usageId);
  assert.equal(rows[0].status, "ok");
  assert.equal(rows[0].input_tokens, 77);
  assert.equal(rows[0].output_tokens, 9);
  assert.equal(rows[0].feature, "fill_notice");
  assert.equal(rows[0].model, "claude-haiku-5-5");
  assert.equal(rows[0].user_email, ADMIN);
  assert.equal(rows[0].error, "");
  assert.equal(rows[0].result, "");
  assert.doesNotMatch(JSON.stringify(rows), /test-key|Summarize this notice/);
  const a = await login(app, ADMIN);
  for (const url of ["/api/ai/status", "/api/ai/usage", "/api/bootstrap", "/api/auth/me", "/api/activity"]) assert.ok(!(await a.get(url)).body.includes(KEY), url);
});

test("per-user per-minute limit: blocked for that user only, opens again as time passes", async () => {
  let clock = Date.now();
  const { db, call, sent } = await rig({ config: { perUserPerMinute: 5 }, now: () => clock });
  const other = { id: await addUser(db, "editor@example.com", "Editor"), email: "editor@example.com" };
  for (let i = 0; i < 5; i++) { assert.equal((await call()).ok, true, `call ${i + 1}`); clock += 1000; }
  assert.deepEqual(await call(), { ok: false, status: 429, message: "You are using AI help too quickly. Wait a minute and try again." });
  assert.equal(sent.length, 5);
  assert.equal((await call(other)).ok, true, "other user unaffected");
  clock += 55500;
  assert.equal((await call()).ok, true, "oldest call left the window");
  assert.equal((await call()).ok, false, "window is full again");
  assert.equal(loadAiConfig({}).perUserPerMinute, 6);
});

test("each runtime keeps its own rate-limit state (no module-level state)", async () => {
  const one = await rig({ config: { perUserPerMinute: 1 } });
  assert.equal((await one.call()).ok, true);
  assert.equal((await one.call()).ok, false);
  const two = createAiRuntime(one.db, one.deps);
  assert.equal((await two.call({ user: one.admin, feature: "fill_notice", system: "s", prompt: "p" })).ok, true);
});

test("daily cap: refused without a fetch and without a usage row", async () => {
  const { call, sent, usage } = await rig({ config: { dailyCap: 2 } });
  assert.equal((await call()).ok, true);
  assert.equal((await call()).ok, true);
  assert.deepEqual(await call(), { ok: false, status: 429, message: "The daily AI limit has been reached. It resets at midnight UTC." });
  assert.equal(sent.length, 2);
  assert.equal(usage().length, 2);
});

test("daily cap counts only today (UTC)", async () => {
  const { db, call } = await rig({ config: { dailyCap: 1 } });
  db.prepare("INSERT INTO ai_usage (at, feature, status) VALUES (?, 'fill_notice', 'ok')").run(new Date(Date.now() - 2 * 864e5).toISOString());
  assert.equal((await call()).ok, true);
  assert.equal((await call()).ok, false);
});

test("daily cap and usage summary count the same calls: ok, error and pending, nothing else", async () => {
  const { app, db, call, sent } = await rig({ config: { dailyCap: 3 } });
  const ins = db.prepare("INSERT INTO ai_usage (at, feature, status) VALUES (?, 'fill_notice', ?)");
  const now = new Date().toISOString();
  for (const st of ["blocked", "blocked", "other", ""]) ins.run(now, st);
  for (const st of ["ok", "error"]) ins.run(now, st);
  assert.equal((await call()).ok, true, "uncounted statuses do not use up the cap");
  assert.equal((await call()).ok, false, "ok + error + one new call = 3 = cap");
  assert.equal(sent.length, 1);
  const u = (await (await login(app, ADMIN)).get("/api/ai/usage")).json();
  assert.equal(u.today.calls, 3);
});

test("pending row counts before the fetch resolves: two concurrent calls with cap 1 make exactly one fetch", async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const { call, sent, usage } = await rig({ config: { dailyCap: 1 }, respond: async () => { await gate; return json(message()); } });
  const p1 = call(), p2 = call();
  const second = await p2;
  assert.equal(second.ok, false);
  assert.equal(!second.ok && second.status, 429);
  assert.equal(sent.length, 1);
  assert.equal(usage()[0].status, "pending");
  release();
  assert.equal((await p1).ok, true);
  assert.equal(usage()[0].status, "ok");
});

test("timeout aborts the request and returns 504", async () => {
  const { call, usage } = await rig({
    config: { timeoutMs: 30 },
    respond: s => new Promise((_, reject) => s.signal!.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError"))))
  });
  assert.deepEqual(await call(), { ok: false, status: 504, message: "The AI service took too long. Try again." });
  assert.equal(usage()[0].status, "error");
  assert.equal(usage()[0].error, "timeout");
});

test("upstream errors map to safe messages without the upstream body", async () => {
  const secretBody = { type: "error", error: { type: "authentication_error", message: "invalid x-api-key test-key-not-real" } };
  const cases: [number, number, string][] = [
    [401, 502, "The AI service rejected the server's key. Ask an Admin to check the AI setup."],
    [403, 502, "The AI service rejected the server's key. Ask an Admin to check the AI setup."],
    [429, 503, "The AI service is busy. Try again in a minute."],
    [529, 503, "The AI service is busy. Try again in a minute."],
    [500, 502, "The AI service returned an error (HTTP 500)."],
    [400, 502, "The AI service returned an error (HTTP 400)."]
  ];
  for (const [upstream, status, msg] of cases) {
    const { call, usage } = await rig({ respond: () => json(secretBody, upstream) });
    const r = await call();
    assert.deepEqual(r, { ok: false, status, message: msg }, String(upstream));
    assert.equal(usage()[0].error, `http_${upstream}`);
    assert.doesNotMatch(JSON.stringify(usage()), /invalid x-api-key|test-key/);
  }
  const net = await rig({ respond: () => { throw new TypeError("fetch failed: getaddrinfo ENOTFOUND"); } });
  const r = await net.call();
  assert.equal(!r.ok && r.status, 502);
  assert.doesNotMatch(JSON.stringify(r), /ENOTFOUND/);
  assert.equal(net.usage()[0].error, "network");
  const garbled = await rig({ respond: () => new Response("<html>oops</html>", { status: 200 }) });
  assert.equal((await garbled.call()).ok, false);
  assert.equal(garbled.usage()[0].error, "bad_json");
});

test("refusal, max_tokens and empty replies are errors; tokens still logged", async () => {
  const cases: [Record<string, unknown>, string, string][] = [
    [{ stop_reason: "refusal" }, "The AI declined this request.", "refusal"],
    [{ stop_reason: "max_tokens" }, "The AI reply was cut off or empty. Try again with shorter text.", "max_tokens"],
    [{ content: [{ type: "thinking", thinking: "only thinking" }] }, "The AI reply was cut off or empty. Try again with shorter text.", "empty"],
    [{ content: [] }, "The AI reply was cut off or empty. Try again with shorter text.", "empty"]
  ];
  for (const [over, msg, code] of cases) {
    const { call, usage } = await rig({ respond: () => json(message(over)) });
    assert.deepEqual(await call(), { ok: false, status: 502, message: msg }, code);
    const row = usage()[0];
    assert.equal(row.status, "error");
    assert.equal(row.error, code);
    assert.equal(row.input_tokens, 120);
  }
  const { call, usage } = await rig({ respond: () => json(message({ usage: { input_tokens: "lots", output_tokens: -4 } })) });
  assert.equal((await call()).ok, true);
  assert.equal(usage()[0].input_tokens, 0);
  assert.equal(usage()[0].output_tokens, 0);
});

test("aiGate: role check first, then enabled", async () => {
  const reply = () => { const r: any = { code(n: number) { r.status = n; return r; }, send(b: unknown) { r.body = b; return r; } }; return r; };
  const off = (await rig({ key: null })).deps, on = (await rig()).deps;
  const member = { id: 9, email: "m@example.com", name: "M", role: "Member" as const }, editor = { ...member, role: "Editor" as const };
  const r1 = reply(); aiGate(r1, member, off);
  assert.deepEqual([r1.status, r1.body.error, r1.body.code], [403, "Only Admins and Editors can use AI help.", "forbidden"]);
  const r2 = reply(); aiGate(r2, editor, off);
  assert.deepEqual([r2.status, r2.body.error], [503, OFF]);
  assert.equal(aiGate(reply(), editor, on), undefined);
});

test("extractJson is strict", () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('  ```json\n{"a": [1, 2]}\n```  '), { a: [1, 2] });
  assert.deepEqual(extractJson('```\n{"b":true}\n```'), { b: true });
  for (const bad of ["[1,2]", "null", "42", '"str"', "", "not json", 'Sure! {"a":1}', '```json\n{"a":1}', '{"a":1} trailing']) assert.equal(extractJson(bad), undefined, bad);
});
