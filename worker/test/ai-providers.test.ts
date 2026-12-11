// Settings > AI models on the Worker: the same routes and routing as the Node app, over the Durable Object database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { createAiRuntime, loadAiConfig, type AiDeps } from "../../app/src/ai.js";
import { clearModelListCache, withAiProviderSettings } from "../../app/src/ai-providers.js";

const ENV_KEY = "sk-ant-env-key-not-real-0000";
const CLAUDE_KEY = "sk-ant-saved-key-not-real-AAAA";
const OR_KEY = "sk-or-v1-saved-key-not-real-BBBB";
const BOX = Buffer.alloc(32, 7).toString("base64");
const OTHER_BOX = Buffer.alloc(32, 9).toString("base64");

interface Sent { url: string; method: string; headers: Record<string, string>; body: any }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(o: { chat?: (s: Sent) => Response; rejectKeys?: string[] } = {}) {
  const sent: Sent[] = [];
  const fetch = (async (url: any, init: any = {}) => {
    const s: Sent = { url: String(url), method: init.method || "GET", headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ? JSON.parse(init.body) : undefined };
    sent.push(s);
    const key = s.headers["x-api-key"] || (s.headers.authorization || "").replace(/^Bearer /, "");
    if ((o.rejectKeys || []).includes(key)) return json({ error: { message: "invalid key" } }, 401);
    if (s.url === "https://api.anthropic.com/v1/models?limit=1000") {
      return json({ data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }, { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], has_more: false });
    }
    if (s.url === "https://openrouter.ai/api/v1/models") {
      return json({
        data: [
          { id: "deepseek/deepseek-chat", name: "DeepSeek: Chat", pricing: { prompt: "0.0000003", completion: "0.0000012" }, architecture: { output_modalities: ["text"] } },
          { id: "acme/image-maker", name: "Acme: Images", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["image"] } }
        ],
        links: { next: "/api/v1/models?page=2" }
      });
    }
    if (s.url === "https://openrouter.ai/api/v1/models?page=2") {
      return json({ data: [{ id: "anthropic/claude-sonnet-5-5", name: "Anthropic: Claude Sonnet 5.5", pricing: { prompt: "0.000002", completion: "0.00001" } }], links: { next: "https://evil.example.com/api/v1/models" } });
    }
    if (s.url === "https://openrouter.ai/api/v1/chat/completions") {
      return o.chat ? o.chat(s) : json({ id: "gen-1", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Connected." } }], usage: { prompt_tokens: 21, completion_tokens: 3 } });
    }
    if (s.url === "https://api.anthropic.com/v1/messages") {
      return json({ id: "msg_1", type: "message", role: "assistant", model: s.body.model, stop_reason: "end_turn", content: [{ type: "text", text: "Connected." }], usage: { input_tokens: 10, output_tokens: 2 } });
    }
    throw new Error(`unexpected fetch ${s.url}`);
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

async function rig(o: { box?: string | null; envKey?: string | null; chat?: (s: Sent) => Response; rejectKeys?: string[] } = {}) {
  clearModelListCache();
  const { fetch, sent } = fakeFetch(o);
  const base: AiDeps = {
    config: loadAiConfig({}), apiKey: () => (o.envKey === null ? undefined : o.envKey ?? ENV_KEY), fetch,
    secretKeyRaw: o.box === null ? undefined : o.box ?? BOX
  };
  const { app, db } = await setup({}, undefined, { ai: base });
  const admin = await login(app, ADMIN);
  const me = db.prepare("SELECT id, email FROM users WHERE email = ?").get(ADMIN) as { id: number; email: string };
  // A second wrapper over the same database, like the scheduled sync's: it must see every change at once.
  const deps = withAiProviderSettings(db as any, base);
  const rt = createAiRuntime(db as any, deps);
  const call = (tier?: "pro") => rt.call({ user: me, feature: "fill_notice", system: "Reply briefly.", prompt: "Hi", ...(tier ? { tier } : {}) });
  const calls = () => sent.filter(s => s.method === "POST" && /messages|chat\/completions/.test(s.url));
  return { app, db, admin, deps, rt, call, sent, calls };
}

test("nothing saved: every call uses the env model and key, exactly as before", async () => {
  const { admin, call, calls, deps } = await rig();
  assert.equal(deps.config.model, "claude-haiku-5-5");
  assert.equal(deps.config.proModel, "claude-sonnet-5-5");
  assert.equal(deps.apiKey(), ENV_KEY);
  assert.ok((await call()).ok);
  assert.ok((await call("pro")).ok);
  const [a, b] = calls();
  assert.equal(a.url, "https://api.anthropic.com/v1/messages");
  assert.equal(a.headers["x-api-key"], ENV_KEY);
  assert.equal(a.body.model, "claude-haiku-5-5");
  assert.equal(b.body.model, "claude-sonnet-5-5");
  const v = (await admin.get("/api/ai/providers")).json();
  assert.equal(v.base, "default");
  assert.equal(v.pro, "default");
  assert.equal(v.canSaveKeys, true);
  assert.equal(v.keys.anthropic.fromServer, true);
  assert.equal(v.keys.openrouter.saved, false);
  assert.deepEqual(v.effective, { base: { provider: "anthropic", model: "claude-haiku-5-5" }, pro: { provider: "anthropic", model: "claude-sonnet-5-5" } });
  assert.equal(v.openrouterZdr, true);
});

test("only Admins: Managers, Editors and Viewers get 403 on every AI models route", async () => {
  const { app, db } = await rig();
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) {
    const email = `${role.toLowerCase()}@example.com`;
    await addUser(db, email, role);
    const u = await login(app, email);
    for (const res of [
      await u.get("/api/ai/providers"), await u.get("/api/ai/providers/models?provider=anthropic"),
      await u.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY }), await u.send("DELETE", "/api/ai/providers/keys/openrouter"),
      await u.send("PUT", "/api/ai/providers", { base: "default" }), await u.send("POST", "/api/ai/providers/test", { choice: "default" })
    ]) assert.equal(res.statusCode, 403, role);
  }
  assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_provider_keys").get() as any).n, 0);
});

test("keys: sealed at rest, never sent back or logged, checked with the provider first", async () => {
  const { admin, db, sent } = await rig({ rejectKeys: ["sk-or-v1-rejected-key-not-real-CCCC"] });
  const bad = await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: "sk-ant-wrong-provider-key-000000" });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /start with sk-or-/);
  const rejected = await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: "sk-or-v1-rejected-key-not-real-CCCC" });
  assert.equal(rejected.statusCode, 400);
  assert.match(rejected.json().error, /rejected the API key/);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_provider_keys").get() as any).n, 0);

  const ok = await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().keys.openrouter.saved, true);
  assert.equal(ok.json().keys.openrouter.hint, "BBBB");
  const row = db.prepare("SELECT * FROM ai_provider_keys WHERE provider = 'openrouter'").get() as any;
  assert.match(row.sealed, /^enc1:/);
  assert.ok(!row.sealed.includes(OR_KEY));
  assert.ok(sent.some(s => s.headers.authorization === `Bearer ${OR_KEY}` && s.url.endsWith("/models")), "the key is checked with OpenRouter");

  for (const url of ["/api/ai/providers", "/api/ai/providers/models?provider=openrouter", "/api/ai/status", "/api/ai/usage", "/api/bootstrap", "/api/activity"]) {
    assert.ok(!(await admin.get(url)).body.includes(OR_KEY), url);
  }
  assert.ok(!JSON.stringify(activity(db)).includes(OR_KEY));
  assert.ok(activity(db).some(a => a.action === "setting_edit" && a.summary === "Saved the OpenRouter API key"));
  const backup = (await admin.get("/api/backup")).body;
  assert.ok(!backup.includes("ai_provider_keys") && !backup.includes(row.sealed), "keys stay out of backups");
});

test("keys: refused without a server encryption key, so nothing is ever stored in plain text", async () => {
  const { admin, db } = await rig({ box: null });
  const v = (await admin.get("/api/ai/providers")).json();
  assert.equal(v.canSaveKeys, false);
  const res = await admin.send("PUT", "/api/ai/providers/keys/anthropic", { key: CLAUDE_KEY });
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /encryption/);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_provider_keys").get() as any).n, 0);
});

test("model lists: OpenRouter pages are followed on its own API only, text models only, prices per million tokens", async () => {
  const { admin, sent } = await rig();
  await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  const r = (await admin.get("/api/ai/providers/models?provider=openrouter")).json();
  assert.deepEqual(r.models.map((m: any) => m.id), ["anthropic/claude-sonnet-5-5", "deepseek/deepseek-chat"]);
  const ds = r.models.find((m: any) => m.id === "deepseek/deepseek-chat");
  assert.equal(ds.priceIn, 0.3);
  assert.equal(ds.priceOut, 1.2);
  assert.ok(!sent.some(s => s.url.includes("evil.example.com")));
  const c = (await admin.get("/api/ai/providers/models?provider=anthropic")).json();
  assert.deepEqual(c.models.map((m: any) => [m.id, m.priceIn, m.priceOut]), [["claude-sonnet-5-5", 2, 10], ["claude-haiku-5-5", 0.1, 0.5]]);
});

test("models: OpenRouter for everyday AI, Claude for drafts, applied on the next call with no restart", async () => {
  const { admin, db, call, calls, deps } = await rig();
  // Unknown model ids and providers without a key are refused.
  assert.equal((await admin.send("PUT", "/api/ai/providers", { base: "openrouter:deepseek/deepseek-chat" })).statusCode, 409);
  await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  assert.equal((await admin.send("PUT", "/api/ai/providers", { base: "openrouter:nope/not-listed" })).statusCode, 400);
  assert.equal((await admin.send("PUT", "/api/ai/providers", { base: "openrouter:bad model; rm" })).statusCode, 400);

  const res = await admin.send("PUT", "/api/ai/providers", { base: "openrouter:deepseek/deepseek-chat", pro: "anthropic:claude-sonnet-5-5" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().effective, { base: { provider: "openrouter", model: "deepseek/deepseek-chat" }, pro: { provider: "anthropic", model: "claude-sonnet-5-5" } });
  assert.ok(activity(db).some(a => a.action === "setting_edit" && /everyday AI to OpenRouter deepseek\/deepseek-chat \(was the server default\)/.test(a.summary)));

  assert.equal(deps.config.model, "deepseek/deepseek-chat");
  assert.equal(deps.config.priceInPerMTok, 0.3);
  assert.equal(deps.apiKey(), OR_KEY);
  assert.ok((await call()).ok);
  assert.ok((await call("pro")).ok);
  const [base, pro] = calls();
  assert.equal(base.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(base.headers.authorization, `Bearer ${OR_KEY}`);
  assert.equal(base.headers["x-api-key"], undefined);
  assert.equal(base.body.model, "deepseek/deepseek-chat");
  assert.deepEqual(base.body.messages[0], { role: "system", content: "Reply briefly." });
  assert.deepEqual(base.body.messages[1], { role: "user", content: "Hi" });
  assert.deepEqual(base.body.provider, { zdr: true, data_collection: "deny" }, "no-data-retention routing is on by default");
  assert.equal(base.body.output_config, undefined);
  assert.equal(pro.url, "https://api.anthropic.com/v1/messages");
  assert.equal(pro.headers["x-api-key"], ENV_KEY, "drafts on Claude use the server key when no Claude key is saved");
  assert.equal(pro.body.model, "claude-sonnet-5-5");
  const usage = db.prepare("SELECT model, status, input_tokens, output_tokens FROM ai_usage ORDER BY id").all() as any[];
  assert.deepEqual(usage, [
    { model: "deepseek/deepseek-chat", status: "ok", input_tokens: 21, output_tokens: 3 },
    { model: "claude-sonnet-5-5", status: "ok", input_tokens: 10, output_tokens: 2 }
  ]);

  // Turning no-data-retention off and saving a Claude key both apply to the very next call.
  await admin.send("PUT", "/api/ai/providers", { openrouterZdr: false });
  await admin.send("PUT", "/api/ai/providers/keys/anthropic", { key: CLAUDE_KEY });
  await call(); await call("pro");
  const [, , base2, pro2] = calls();
  assert.equal(base2.body.provider, undefined);
  assert.equal(pro2.headers["x-api-key"], CLAUDE_KEY);

  // Back to the server default.
  await admin.send("PUT", "/api/ai/providers", { base: "default", pro: "default" });
  assert.equal(deps.config.model, "claude-haiku-5-5");
  assert.equal(deps.apiKey(), CLAUDE_KEY, "a saved Claude key replaces the server key");
});

test("an OpenRouter-only site: drafts fall back to everyday AI; removing the key falls back to the server default", async () => {
  const { admin, deps, call, calls } = await rig({ envKey: null });
  const before = (await admin.get("/api/ai/providers")).json();
  assert.equal(before.enabled, false);
  await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  await admin.send("PUT", "/api/ai/providers", { base: "openrouter:deepseek/deepseek-chat" });
  const v = (await admin.get("/api/ai/providers")).json();
  assert.equal(v.enabled, true);
  assert.deepEqual(v.effective.pro, { provider: "openrouter", model: "deepseek/deepseek-chat" });
  assert.ok((await call("pro")).ok);
  assert.equal(calls()[0].body.model, "deepseek/deepseek-chat");

  const removed = (await admin.send("DELETE", "/api/ai/providers/keys/openrouter")).json();
  assert.equal(removed.keys.openrouter.saved, false);
  assert.equal(removed.enabled, false);
  assert.match(removed.warnings[0], /Everyday AI is set to OpenRouter, but no working OpenRouter key is saved/);
  assert.equal(deps.apiKey(), undefined);
});

test("Test button: reports success or the provider's error in plain words, and counts as a call", async () => {
  let status = 200;
  const { admin, db } = await rig({ chat: () => (status === 200 ? json({ choices: [{ finish_reason: "stop", message: { content: "Connected." } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }) : json({ error: { message: "x" } }, status)) });
  await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  const ok = (await admin.send("POST", "/api/ai/providers/test", { choice: "openrouter:deepseek/deepseek-chat", tier: "base" })).json();
  assert.equal(ok.ok, true);
  assert.equal(ok.reply, "Connected.");
  assert.equal(ok.usage.used, 1);
  status = 404;
  const none = (await admin.send("POST", "/api/ai/providers/test", { choice: "openrouter:deepseek/deepseek-chat" })).json();
  assert.equal(none.ok, false);
  assert.match(none.error, /no provider for this model that keeps no data/);
  status = 402;
  assert.match((await admin.send("POST", "/api/ai/providers/test", { choice: "openrouter:deepseek/deepseek-chat" })).json().error, /out of credits/);
  const claude = (await admin.send("POST", "/api/ai/providers/test", { choice: "default", tier: "pro" })).json();
  assert.equal(claude.ok, true);
  assert.equal(claude.model, "claude-sonnet-5-5");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE feature = 'settings_test'").get() as any).n, 4);
});

test("a key sealed with another server key can't be read: it is flagged and the server default is used", async () => {
  const first = await rig();
  await first.admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  await first.admin.send("PUT", "/api/ai/providers", { base: "openrouter:deepseek/deepseek-chat" });
  const sealed = first.db.prepare("SELECT * FROM ai_provider_keys").get() as any;
  const choice = first.db.prepare("SELECT * FROM ai_provider_settings").get() as any;

  const { admin, db, deps } = await rig({ box: OTHER_BOX });
  db.prepare("INSERT INTO ai_provider_keys (provider, sealed, hint, updated_at) VALUES (?, ?, ?, ?)").run(sealed.provider, sealed.sealed, sealed.hint, sealed.updated_at);
  db.prepare("INSERT INTO ai_provider_settings (id, base_provider, base_model, openrouter_zdr) VALUES (1, ?, ?, 1)").run(choice.base_provider, choice.base_model);
  const v = (await admin.get("/api/ai/providers")).json();
  assert.equal(v.keys.openrouter.unreadable, true);
  assert.ok(v.warnings.some((w: string) => /can't be read/.test(w)));
  assert.equal(deps.config.model, "claude-haiku-5-5");
});

test("drafts on the server default follow the draft model switch; a draft model picked here replaces it and hides the per-draft picker", async () => {
  const { admin, rt, db, calls } = await rig();
  const me = db.prepare("SELECT id, email FROM users WHERE email = ?").get(ADMIN) as { id: number; email: string };
  const draft = (proModel?: string) => rt.call({ user: me, feature: "proposal_pro", system: "Draft.", prompt: "Hi", tier: "pro", ...(proModel ? { proModel } : {}) });
  assert.equal((await admin.send("PUT", "/api/ai/pro-model", { model: "claude-haiku-5-5" })).statusCode, 200);
  const v = (await admin.get("/api/ai/providers")).json();
  assert.equal(v.serverDefault.proModel, "claude-haiku-5-5");
  assert.deepEqual(v.effective.pro, { provider: "anthropic", model: "claude-haiku-5-5" });
  await draft(); await draft("claude-sonnet-5-5");
  assert.deepEqual(calls().map(c => c.body.model), ["claude-haiku-5-5", "claude-sonnet-5-5"], "switch default, then the per-draft pick");
  assert.equal((await admin.get("/api/ai/pro-draft-options")).json().locked, false);

  await admin.send("PUT", "/api/ai/providers/keys/openrouter", { key: OR_KEY });
  await admin.send("PUT", "/api/ai/providers", { pro: "openrouter:anthropic/claude-sonnet-5-5" });
  assert.deepEqual((await admin.get("/api/ai/pro-draft-options")).json(), { default: "anthropic/claude-sonnet-5-5", locked: true, options: (await admin.get("/api/ai/pro-draft-options")).json().options });
  await draft("claude-haiku-5-5");
  const last = calls().at(-1)!;
  assert.equal(last.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(last.body.model, "anthropic/claude-sonnet-5-5", "the pinned model wins over a per-draft pick");
});
