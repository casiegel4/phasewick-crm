// Pro proposal draft model setting + per-draft picker (ai_pro_model / ai_pro_model_lock).
// Twin of app/test/ai-pro-model.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import {
  AI_PRO_MODEL_OPTIONS, AI_PRO_MODEL_PICK_ERROR, AI_PRO_MODEL_SETTING_KEY,
  DEFAULT_AI_MODEL, DEFAULT_AI_PRO_MODEL, createAiRuntime, loadAiConfig, pricesForModel,
  resolveProModel, savedProModel, type AiConfig, type AiDeps
} from "../../app/src/ai.js";
import { draftUrl, proposalRig } from "./proposal-rig.js";
import { APP_ROOT } from "../../app/src/config.js";

const KEY = "test-key-not-real";
const HAIKU = DEFAULT_AI_MODEL;
const SONNET = DEFAULT_AI_PRO_MODEL;

interface Sent { url: string; headers: Record<string, string>; body: any }
type Respond = (s: Sent) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const message = (over: Record<string, unknown> = {}) => ({
  id: "msg_test", type: "message", role: "assistant", model: HAIKU, stop_reason: "end_turn",
  content: [{ type: "text", text: "Hello from the stub." }],
  usage: { input_tokens: 120, output_tokens: 34 }, ...over
});

async function rig(o: { config?: Partial<AiConfig>; env?: Record<string, string>; respond?: Respond } = {}) {
  const sent: Sent[] = [];
  const respond = o.respond ?? ((s: Sent) => json(message({ model: s.body?.model || HAIKU })));
  const fetch = (async (_url: any, init: any = {}) => {
    const s: Sent = { url: String(_url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body) };
    sent.push(s);
    return respond(s);
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: { ...loadAiConfig(o.env ?? {}), ...o.config }, apiKey: () => KEY, fetch };
  const { app, db } = await setup({}, undefined, { ai: deps });
  const admin = db.prepare("SELECT id, email FROM users WHERE email = ?").get(ADMIN) as { id: number; email: string };
  const rt = createAiRuntime(db, deps);
  const call = (user = admin, prompt = "Summarize this notice.") => rt.call({ user, feature: "fill_notice", system: "Reply briefly.", prompt });
  const usage = () => db.prepare("SELECT * FROM ai_usage ORDER BY id").all() as any[];
  const setting = (k: string) => (db.prepare("SELECT value FROM settings WHERE key = ?").get(k) as any)?.value;
  return { app, db, deps, rt, sent, admin, call, usage, setting };
}

test("AI_PRO_MODEL_OPTIONS lists Haiku and Sonnet with the expected labels", () => {
  assert.deepEqual(AI_PRO_MODEL_OPTIONS, [
    { id: HAIKU, label: "Fast (Haiku)" },
    { id: SONNET, label: "Best quality (Sonnet, higher cost)" }
  ]);
});

test("setting default: never saved => effective is AI_PRO_MODEL; switch persists; unknown rejected; activity logged", async () => {
  const { app, db, deps, setting } = await rig({ env: { AI_PRO_MODEL: HAIKU } });
  const a = await login(app, ADMIN);
  const get = await a.get("/api/ai/pro-model");
  assert.equal(get.statusCode, 200);
  assert.deepEqual(get.json(), {
    model: null, effective: HAIKU, envDefault: HAIKU, locked: false,
    options: AI_PRO_MODEL_OPTIONS.map(o => ({ id: o.id, label: o.label }))
  });
  assert.equal(resolveProModel(db, deps), HAIKU);
  assert.equal(savedProModel(db), null);

  const toSonnet = await a.send("PUT", "/api/ai/pro-model", { model: SONNET });
  assert.equal(toSonnet.statusCode, 200);
  assert.equal(toSonnet.json().model, SONNET);
  assert.equal(toSonnet.json().effective, SONNET);
  assert.equal(setting(AI_PRO_MODEL_SETTING_KEY), SONNET);

  const toHaiku = await a.send("PUT", "/api/ai/pro-model", { model: HAIKU });
  assert.equal(toHaiku.statusCode, 200);
  assert.equal(toHaiku.json().model, HAIKU);
  assert.equal(setting(AI_PRO_MODEL_SETTING_KEY), HAIKU);

  const bad = await a.send("PUT", "/api/ai/pro-model", { model: "claude-opus-5-5" });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, AI_PRO_MODEL_PICK_ERROR);
  assert.equal(setting(AI_PRO_MODEL_SETTING_KEY), HAIKU, "unknown id must not be stored");

  const empty = await a.send("PUT", "/api/ai/pro-model", {});
  assert.equal(empty.statusCode, 400);
  assert.match(empty.json().error, /model|lockToDefault/i);

  const log = activity(db).filter(r => r.action === "setting_edit" && r.entity_id === AI_PRO_MODEL_SETTING_KEY);
  assert.ok(log.length >= 2);
  assert.equal(JSON.parse(log[0].changes).model.to, SONNET);
  assert.equal(JSON.parse(log[1].changes).model.to, HAIKU);
});

test("authorization: pro-model is Admin-only; pro-draft-options is Admin/Editor; CSRF on PUT", async () => {
  const { app, db } = await rig();
  const a = await login(app, ADMIN);
  await addUser(db, "editor@example.com", "Editor");
  await addUser(db, "viewer@example.com", "Viewer");
  const editor = await login(app, "editor@example.com");
  const viewer = await login(app, "viewer@example.com");

  for (const [who, client] of [["Viewer", viewer], ["Editor", editor]] as const) {
    assert.equal((await client.get("/api/ai/pro-model")).statusCode, 403, who);
    assert.equal((await client.send("PUT", "/api/ai/pro-model", { model: HAIKU })).statusCode, 403, who);
  }
  assert.equal((await a.get("/api/ai/pro-model")).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/ai/pro-model" })).statusCode, 401);
  // Signed-out PUT with a valid pre-session CSRF reaches the auth check (401); bare PUT is CSRF 403 first.
  const csrf = (await app.inject({ method: "GET", url: "/api/auth/csrf" })).json().csrfToken;
  assert.equal((await app.inject({
    method: "PUT", url: "/api/ai/pro-model", payload: { model: HAIKU },
    headers: { "x-csrf-token": csrf }, cookies: { iqsig_csrf: csrf }
  })).statusCode, 401);

  const noCsrf = await app.inject({ method: "PUT", url: "/api/ai/pro-model", payload: { model: HAIKU }, cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");

  assert.equal((await viewer.get("/api/ai/pro-draft-options")).statusCode, 403);
  assert.equal((await editor.get("/api/ai/pro-draft-options")).statusCode, 200);
  assert.equal((await a.get("/api/ai/pro-draft-options")).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/ai/pro-draft-options" })).statusCode, 401);
});

test("draft routing + pricing per setting: Haiku has no fallbacks; Sonnet has fallbacks; usageSummary prices by model", async () => {
  const { app, rt, admin, sent, usage } = await rig({
    env: { AI_PRO_MODEL: HAIKU },
    config: { priceInPerMTok: 1, priceOutPerMTok: 10, proPriceInPerMTok: 3, proPriceOutPerMTok: 15 }
  });
  const a = await login(app, ADMIN);

  assert.equal((await rt.call({ user: admin, feature: "proposal_draft", system: "s", prompt: "p", tier: "pro" })).ok, true);
  assert.equal(sent[0].body.model, HAIKU);
  assert.ok(!("fallbacks" in sent[0].body));
  assert.ok(!("anthropic-beta" in sent[0].headers));

  await a.send("PUT", "/api/ai/pro-model", { model: SONNET });
  assert.equal((await rt.call({ user: admin, feature: "proposal_draft", system: "s", prompt: "p", tier: "pro" })).ok, true);
  assert.equal(sent[1].body.model, SONNET);
  assert.equal(sent[1].body.fallbacks, "default");
  assert.equal(sent[1].headers["anthropic-beta"], "server-side-fallback-2026-07-01");

  assert.deepEqual(usage().map(r => r.model), [HAIKU, SONNET]);
  const u = (await a.get("/api/ai/usage")).json();
  assert.equal(u.last30.approxCostUsd, Math.round(((120 * 1 + 34 * 10 + 120 * 3 + 34 * 15) / 1e6) * 10000) / 10000);
  assert.equal(u.proModel, HAIKU, "proModel key stays the env/config value");
  assert.equal(pricesForModel(loadAiConfig({}), HAIKU).inPerMTok, 0.1);
  assert.equal(pricesForModel(loadAiConfig({}), SONNET).inPerMTok, 2);
  assert.equal(pricesForModel(loadAiConfig({}), "").inPerMTok, 0.1, "rows with no recorded model stay on everyday rates, as on main");
});

test("per-request override: body.model wins; invalid => 400 and no call; lock ignores override", async () => {
  const { admin, sent, pursuitWithSection } = await proposalRig({ aiConfig: { AI_PRO_MODEL: HAIKU } });
  await admin.send("PUT", "/api/ai/pro-model", { model: HAIKU });
  const { p, s } = await pursuitWithSection();

  const over = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", model: SONNET });
  assert.equal(over.statusCode, 200, over.body);
  assert.ok(sent.every(b => b.model === SONNET));
  assert.equal(over.json().model, SONNET);

  const before = sent.length;
  const bad = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", model: "claude-opus-5-5" });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, AI_PRO_MODEL_PICK_ERROR);
  assert.equal(sent.length, before, "invalid model must not start an AI call");

  await admin.send("PUT", "/api/ai/pro-model", { lockToDefault: true });
  const opts = (await admin.get("/api/ai/pro-draft-options")).json();
  assert.equal(opts.locked, true);
  assert.equal(opts.default, HAIKU);
  assert.equal(opts.options.length, 2);

  const from = sent.length;
  const locked = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", model: SONNET });
  assert.equal(locked.statusCode, 200, locked.body);
  assert.ok(sent.slice(from).every(b => b.model === HAIKU), "lock must ignore a valid per-request choice");
  assert.equal(locked.json().model, HAIKU);

  const asyncBad = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true, model: "nope" });
  assert.equal(asyncBad.statusCode, 400);
  assert.equal(asyncBad.json().error, AI_PRO_MODEL_PICK_ERROR);
});

test("response + activity report the model that ran", async () => {
  const { admin, sent, pursuitWithSection, db } = await proposalRig({ aiConfig: { AI_PRO_MODEL: SONNET } });
  const { p, s } = await pursuitWithSection();
  const res = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().model, SONNET);
  assert.equal(sent[0].model, SONNET);
  const log = activity(db).filter(r => r.action === "ai_draft").pop();
  assert.equal(JSON.parse(log.changes).model, SONNET);
  assert.equal(Object.prototype.hasOwnProperty.call(res.json(), "models"), false);
});

test("callClaude records and prices the response model when it differs from the request (fallback)", async () => {
  const { app, rt, admin, usage } = await rig({
    env: { AI_PRO_MODEL: SONNET },
    config: { priceInPerMTok: 1, priceOutPerMTok: 10, proPriceInPerMTok: 3, proPriceOutPerMTok: 15 },
    respond: () => json(message({ model: "claude-opus-5-5" }))
  });
  const r = await rt.call({ user: admin, feature: "proposal_draft", system: "s", prompt: "p", tier: "pro" });
  assert.ok(r.ok);
  assert.equal(r.ok && r.model, "claude-opus-5-5");
  assert.equal(usage()[0].model, "claude-opus-5-5");
  const u = (await (await login(app, ADMIN)).get("/api/ai/usage")).json();
  assert.equal(u.last30.approxCostUsd, Math.round(((120 * 3 + 34 * 15) / 1e6) * 10000) / 10000);
});

test("fallback model also appears in the draft response payload and activity entry", async () => {
  let n = 0;
  const { admin, pursuitWithSection, db } = await proposalRig({
    aiConfig: { AI_PRO_MODEL: SONNET },
    // proposal-rig echoes body.model; override via a custom script cannot change response model.
    // Use a dedicated app inject with a custom fetch instead.
  });
  void admin; void pursuitWithSection; void db; void n;
  const sent: Sent[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    const body = JSON.parse(init.body);
    sent.push({ url: String(_url), headers: {}, body });
    n++;
    // First section "falls back" to opus; the rest echo the request.
    const model = n === 1 ? "claude-opus-5-5" : body.model;
    return json({
      id: "msg_test", type: "message", role: "assistant", model, stop_reason: "end_turn",
      content: [{ type: "text", text: `## ${/Write ONLY the "## ([^"]+)"/.exec(body.messages.at(-1).content)?.[1] || "Executive Summary"}\nBody` }],
      usage: { input_tokens: 80, output_tokens: 40 }
    });
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({ AI_PRO_MODEL: SONNET }), apiKey: () => KEY, fetch };
  const { app, db: db2 } = await setup({ proposalProEnabled: true }, undefined, { ai: deps });
  const a = await login(app, ADMIN);
  const p = (await a.send("POST", "/api/pursuits", { title: "Sample Fallback Pursuit", agency: "Example Agency" })).json();
  const s = (await a.send("POST", `/api/pursuits/${p.id}/proposals`, { kind: "Proposal", title: "Volume I" })).json();
  const res = await a.send("POST", draftUrl(p.id, s.id), { style: "pro" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().model, SONNET);
  assert.deepEqual(res.json().models, ["claude-opus-5-5", SONNET]);
  const log = activity(db2).filter(r => r.action === "ai_draft").pop();
  assert.equal(JSON.parse(log.changes).model, SONNET);
  assert.deepEqual(JSON.parse(log.changes).models, ["claude-opus-5-5", SONNET]);
});

test("nothing saved + live-like env (AI_MODEL=AI_PRO_MODEL=haiku): identical to #62 / main expectations", async () => {
  const { rt, admin, call, sent, usage, app } = await rig({
    env: { AI_MODEL: HAIKU, AI_PRO_MODEL: HAIKU },
    config: { priceInPerMTok: 1, priceOutPerMTok: 10, proPriceInPerMTok: 3, proPriceOutPerMTok: 15 }
  });
  assert.equal((await rt.call({ user: admin, feature: "proposal_draft", system: "Write one section.", prompt: "Section 1.", tier: "pro" })).ok, true);
  assert.equal((await call()).ok, true);
  const [pro, plain] = sent;
  assert.equal(pro.body.model, HAIKU);
  assert.ok(!("fallbacks" in pro.body));
  assert.ok(!("anthropic-beta" in pro.headers));
  assert.equal(plain.body.model, HAIKU);
  assert.ok(!("fallbacks" in plain.body));
  assert.deepEqual(usage().map(r => r.model), [HAIKU, HAIKU]);
  const u = (await (await login(app, ADMIN)).get("/api/ai/usage")).json();
  assert.equal(u.model, HAIKU);
  assert.equal(u.proModel, HAIKU);
  assert.equal(u.last30.approxCostUsd, Math.round(((240 * 1 + 68 * 10) / 1e6) * 10000) / 10000);
  assert.deepEqual(Object.keys(u).sort(), ["byFeature", "dailyCap", "enabled", "last30", "model", "proModel", "today"]);
});

test("front-end: pro draft picker shown by default, hidden when locked, model only sent when shown", () => {
  const src = fs.readFileSync(path.join(APP_ROOT, "public/proposals.js"), "utf8");
  assert.match(src, /\/api\/ai\/pro-draft-options/);
  assert.match(src, /draftOpts\.locked/);
  assert.match(src, /if \(modelIn\) payload\.model/);
  assert.match(src, /Sonnet writes more polished drafts but costs more/);
  const full = src.slice(src.indexOf("async function newFullProposal"), src.indexOf("A.loadPursuitProposals"));
  assert.doesNotMatch(full, /\bmodel:/);
  const client = fs.readFileSync(path.join(APP_ROOT, "public/client.js"), "utf8");
  assert.match(client, /Proposal draft model/);
  assert.match(client, /\/api\/ai\/pro-model/);
  assert.match(client, /Only allow the default model/);
  assert.match(client, /A\.db && A\.db\.proposalPro/);
});
