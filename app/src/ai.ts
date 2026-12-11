// AI assistance through the Anthropic Messages API: config, the one guarded call path, usage accounting, and the
// status/usage routes. Shared by app/src/app.ts and the Worker, so it uses only fetch, AbortController and URL.
// The API key is read only through deps.apiKey() at call time; it is never stored, logged or returned.
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import { logActivity } from "./activity.js";
import { can, type SessionUser } from "./records.js";
import type { Helpers } from "./features.js";
import { registerNoticeRoutes } from "./ai-notice.js";

export interface AiConfig {
  enabled: boolean; model: string; baseUrl: string; dailyCap: number; perUserPerMinute: number; timeoutMs: number; maxInputChars: number; maxTokens: number;
  priceInPerMTok: number; priceOutPerMTok: number;
  /** Model for the long sectioned "pro" proposal drafts only (AI_PRO_MODEL). Every other AI call uses `model`. */
  proModel: string; proPriceInPerMTok: number; proPriceOutPerMTok: number;
  /** Set only in CUI mode, where every AI feature stays off. */
  cuiLocked?: boolean;
}
/** Where one call goes. Without deps.route every call goes to Anthropic with config.model / config.proModel and apiKey(). */
export interface AiRoute {
  provider: "anthropic" | "openrouter"; model: string; key: string | undefined; baseUrl: string; zdr: boolean;
  /** True when an Admin picked this exact model in Settings > AI models; pro drafts then skip the draft model switch. */
  pinned?: boolean;
}
export interface AiDeps {
  config: AiConfig; apiKey: () => string | undefined; fetch: typeof fetch; now?: () => number;
  /** Set by withAiProviderSettings (ai-providers.ts): the route for a tier, from Settings > AI models or the env fallback. */
  route?: (tier?: "pro") => AiRoute;
  /** Raw AES key (AI_KEY_ENCRYPTION_KEY, else MFA_ENCRYPTION_KEY) that seals API keys saved in Settings. */
  secretKeyRaw?: string;
}
export interface AiMessage { role: "user" | "assistant"; content: string }
export interface AiRequest {
  user: { id: number; email: string }; feature: string; system: string; prompt: string; maxTokens?: number;
  /** Optional per-call output budget that replaces (not min-capped by) config.maxTokens. Pro proposal section calls set
   *  it (PRO_SECTION_MAX_TOKENS, clamped 900..1200); when unset, max_tokens is computed exactly as before. */
  maxTokensOverride?: number;
  /** Optional prior conversation turns (user/assistant) sent before the current user prompt. Never stored. */
  history?: AiMessage[];
  /** Server-side batch jobs only: skips the per-user per-minute limiter.
   *  The daily cap still applies, as does the caller's own per-run cap. Interactive routes never set this. */
  background?: boolean;
  /** Pro proposal sections only: when the model stops at max_tokens with non-empty text, return that partial text as
   *  ok (stopReason "max_tokens", usage row status ok) so the caller can continue it. Unset: behavior unchanged. */
  keepPartial?: boolean;
  /** Later calls of one sectioned pro proposal run (FOR-27b): the run's FIRST call goes through the per-user
   *  per-minute limiter like any interactive call; follow-up section/continuation calls of that same run skip it
   *  (a single 8-section draft would otherwise trip the default 6/minute limit by itself). Every call still takes a
   *  counted ai_usage row and the daily cap still applies; one running job per user bounds the burst. */
  runFollowUp?: boolean;
  /** "pro": the sectioned pro proposal drafts, sent to config.proModel instead of config.model. Unset: config.model. */
  tier?: "pro";
  /** Server-internal only (the Settings > AI models Test button): send this call to exactly this route. */
  routeOverride?: AiRoute;
  /** Optional per-request model for pro-tier calls only. Honoured when it is one of AI_PRO_MODEL_OPTIONS and the
   *  admin lock is off; otherwise resolveProModel falls through to the saved setting / env default. */
  proModel?: string;
}
export type AiResult = { ok: true; text: string; inputTokens: number; outputTokens: number; usageId: number; stopReason?: string; model?: string } | { ok: false; status: number; message: string };

/** The one SQL filter for "calls that count": used by the daily cap and by the usage summary. */
const COUNTED = "status IN ('ok', 'error', 'pending')";
export const AI_FEATURES = ["fill_notice", "fit_score", "proposal_draft", "opportunity_match", "import_map", "report_organize"];
export const DEFAULT_AI_MODEL = "claude-haiku-5-5";
/** Long sectioned proposal drafts get the stronger model by default; set AI_PRO_MODEL=claude-haiku-5-5 to keep them on Haiku. */
export const DEFAULT_AI_PRO_MODEL = "claude-sonnet-5-5";
/** Models that accept server-side refusal fallbacks. Claude Haiku 5.5 has none, so its requests never send `fallbacks`. */
const FALLBACK_MODELS = /^claude-(sonnet-5-5|opus-5-5|opus-5|fable-5-[12])$/;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const DEFAULT_BASE_URL = "https://api.anthropic.com";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
// User-facing wording only: never a secret or env-var name (FOR-28 G3). Status codes and error codes are unchanged.
export const AI_OFF_MESSAGE = "AI features are turned off. Ask an Admin to turn on AI.";
export const AI_KEY_REJECTED_MESSAGE = "The AI service rejected the server's key. Ask an Admin to check the AI setup.";
const OFF_MSG = AI_OFF_MESSAGE;
const CUT_MSG = "The AI reply was cut off or empty. Try again with shorter text.";

/** Admin setting + per-draft picker: only these two model IDs are allowed for pro proposal drafts. */
export const AI_PRO_MODEL_OPTIONS = [
  { id: DEFAULT_AI_MODEL, label: "Fast (Haiku)" },
  { id: DEFAULT_AI_PRO_MODEL, label: "Best quality (Sonnet, higher cost)" }
] as const;
export const AI_PRO_MODEL_IDS = AI_PRO_MODEL_OPTIONS.map(o => o.id);
export const AI_PRO_MODEL_SETTING_KEY = "ai_pro_model";
export const AI_PRO_MODEL_LOCK_KEY = "ai_pro_model_lock";
export const AI_PRO_MODEL_PICK_ERROR = "Choose Fast (Haiku) or Best quality (Sonnet).";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown, dflt: number, min: number, max: number) => {
  const n = Number(str(v));
  return str(v) && Number.isFinite(n) ? Math.min(Math.max(n, min), max) : dflt;
};
const int = (v: unknown, dflt: number, min: number, max: number) => Math.round(num(v, dflt, min, max));
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** https for any host; plain http only for loopback (local stand-ins). Anything else falls back to the default. */
const baseUrl = (v: unknown) => {
  try {
    const u = new URL(str(v));
    const ok = u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname.toLowerCase()));
    return ok ? (u.origin + u.pathname).replace(/\/+$/, "") : DEFAULT_BASE_URL;
  } catch { return DEFAULT_BASE_URL; }
};
const dayStart = (t: number) => new Date(t).toISOString().slice(0, 10) + "T00:00:00.000Z";
const tokens = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

const MODEL_RE = /^[\w.:-]{1,100}$/;
const settingValue = (db: DB, key: string): string | undefined =>
  (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value?: string } | undefined)?.value;

export const isAllowedProModel = (id: unknown): id is string =>
  typeof id === "string" && (AI_PRO_MODEL_IDS as readonly string[]).includes(id);

/** Saved admin default, or null when never saved (caller falls through to env). */
export function savedProModel(db: DB): string | null {
  const v = settingValue(db, AI_PRO_MODEL_SETTING_KEY);
  return isAllowedProModel(v) ? v : null;
}

/** "1" = only the default model is allowed and the draft picker is hidden. Never saved => unlocked. */
export function proModelLocked(db: DB): boolean {
  return settingValue(db, AI_PRO_MODEL_LOCK_KEY) === "1";
}

/**
 * Model used for a pro-tier call: lock on => site default only; else a valid per-request choice wins; else the saved
 * `ai_pro_model` if valid; else config.proModel (AI_PRO_MODEL env). Never-saved + no choice => identical to main.
 */
export function resolveProModel(db: DB, deps: AiDeps, perRequest?: string): string {
  const locked = proModelLocked(db);
  const saved = savedProModel(db);
  const siteDefault = saved ?? deps.config.proModel;
  if (locked) return siteDefault;
  if (isAllowedProModel(perRequest)) return perRequest;
  return siteDefault;
}

/** Everyday rates for the default model and any Haiku; pro rates for everything else (Sonnet, fallbacks, …). */
export function pricesForModel(config: AiConfig, model: string): { inPerMTok: number; outPerMTok: number } {
  const everyday = !model || model === config.model || model.startsWith("claude-haiku");
  return everyday
    ? { inPerMTok: config.priceInPerMTok, outPerMTok: config.priceOutPerMTok }
    : { inPerMTok: config.proPriceInPerMTok, outPerMTok: config.proPriceOutPerMTok };
}

export function loadAiConfig(env: Record<string, unknown>): AiConfig {
  const model = str(env.AI_MODEL), proModel = str(env.AI_PRO_MODEL);
  return {
    // CUI mode keeps every AI feature off: they send record text to an outside service that is not cleared for CUI.
    enabled: !["0", "false"].includes(str(env.AI_ENABLED).toLowerCase()) && !/^(1|true|yes|on)$/i.test(str(env.CUI_MODE)),
    // Only present in CUI mode, so every other install's config reads exactly as before.
    ...(/^(1|true|yes|on)$/i.test(str(env.CUI_MODE)) ? { cuiLocked: true } : {}),
    model: MODEL_RE.test(model) ? model : DEFAULT_AI_MODEL,
    baseUrl: baseUrl(env.ANTHROPIC_BASE_URL),
    dailyCap: int(env.AI_DAILY_CAP, 200, 1, 100000),
    perUserPerMinute: int(env.AI_RATE_PER_MINUTE, 6, 1, 120),
    timeoutMs: int(env.AI_TIMEOUT_MS, 20000, 1000, 120000),
    maxInputChars: int(env.AI_MAX_INPUT_CHARS, 12000, 500, 200000),
    maxTokens: int(env.AI_MAX_TOKENS, 1024, 256, 16000),
    priceInPerMTok: num(env.AI_PRICE_IN_PER_MTOK, 0.1, 0, 1000),
    priceOutPerMTok: num(env.AI_PRICE_OUT_PER_MTOK, 0.5, 0, 1000),
    proModel: MODEL_RE.test(proModel) ? proModel : DEFAULT_AI_PRO_MODEL,
    proPriceInPerMTok: num(env.AI_PRO_PRICE_IN_PER_MTOK, 2, 0, 1000),
    proPriceOutPerMTok: num(env.AI_PRO_PRICE_OUT_PER_MTOK, 10, 0, 1000)
  };
}

export const aiEnabled = (deps: AiDeps) => deps.config.enabled && !!deps.apiKey()?.trim();

/** The route a call takes when nothing in Settings > AI models applies: Anthropic, the env model and the env key. */
export const envRoute = (deps: AiDeps, tier?: "pro"): AiRoute => ({
  provider: "anthropic", model: tier === "pro" ? deps.config.proModel : deps.config.model, key: deps.apiKey(), baseUrl: deps.config.baseUrl, zdr: false
});
export const aiRoleOk = (u: { role: string }) => u.role === "Admin" || u.role === "Editor";

/** For the AI feature routes: role first, then whether AI is on. Returns the sent reply, or undefined to continue. */
export function aiGate(reply: FastifyReply, user: SessionUser, deps: AiDeps) {
  if (!aiRoleOk(user)) return reply.code(403).send({ error: "Only Admins and Editors can use AI help.", code: "forbidden" });
  if (!aiEnabled(deps)) return reply.code(503).send({ error: OFF_MSG });
}

export function aiStatus(user: SessionUser, deps: AiDeps, opts?: { assistantEnabled?: boolean }) {
  const enabled = aiEnabled(deps);
  const features = opts?.assistantEnabled ? [...AI_FEATURES, "assistant"] : [...AI_FEATURES];
  return {
    enabled, model: enabled ? deps.config.model : null, canUse: aiRoleOk(user), features,
    ...(enabled ? {} : { reason: deps.config.enabled ? OFF_MSG : deps.config.cuiLocked ? "AI features are off because this server runs in CUI mode." : "AI features are turned off on this server." })
  };
}

/** `hits` holds recent call times per user for the per-minute limit; createAiRuntime keeps one per app instance. */
export async function callClaude(db: DB, deps: AiDeps, req: AiRequest, hits: Map<number, number[]>): Promise<AiResult> {
  const { config } = deps, now = deps.now ?? Date.now;
  const fail = (status: number, message: string): AiResult => ({ ok: false, status, message });
  const route = req.routeOverride ?? (deps.route ? deps.route(req.tier) : envRoute(deps, req.tier));
  const key = route.key?.trim();
  if (!config.enabled || !key) return fail(503, OFF_MSG);
  const prior = Array.isArray(req.history) ? req.history : [];
  const totalChars = req.prompt.length + prior.reduce((sum, m) => sum + m.content.length, 0);
  if (totalChars > config.maxInputChars) return fail(400, `Keep the text under ${config.maxInputChars} characters.`);

  // Pro drafts on Claude with no model pinned in Settings > AI models: the draft model switch / per-request picker
  // (resolveProModel). A pinned route, OpenRouter, everyday calls and the Test button use the route's own model.
  const openrouter = route.provider === "openrouter";
  const requested = !req.routeOverride && req.tier === "pro" && !openrouter && !route.pinned ? resolveProModel(db, deps, req.proModel) : route.model;
  let model = requested;
  const t0 = now();
  // Background (server-side batch) calls skip the per-user per-minute limiter entirely: they neither check it nor
  // record a hit, so they never affect (or are affected by) that user's interactive rate. The daily cap below still applies.
  let recent: number[] = [];
  if (!req.background && !req.runFollowUp) {
    recent = (hits.get(req.user.id) || []).filter(t => t > t0 - 60000);
    hits.set(req.user.id, recent);
    if (recent.length >= config.perUserPerMinute) return fail(429, "You are using AI help too quickly. Wait a minute and try again.");
  }
  // No await between the count and the insert, so concurrent calls see each other's pending rows.
  const usageId = db.transaction(() => {
    const { n } = db.prepare(`SELECT COUNT(*) n FROM ai_usage WHERE at >= ? AND ${COUNTED}`).get(dayStart(t0)) as any;
    if (Number(n) >= config.dailyCap) return 0;
    return Number(db.prepare("INSERT INTO ai_usage (at, user_id, user_email, feature, model, status) VALUES (?, ?, ?, ?, ?, 'pending')")
      .run(new Date(t0).toISOString(), req.user.id, req.user.email, req.feature, model).lastInsertRowid);
  })();
  if (!usageId) return fail(429, "The daily AI limit has been reached. It resets at midnight UTC.");
  if (!req.background && !req.runFollowUp) recent.push(t0);

  let inputTokens = 0, outputTokens = 0;
  let res: Response | undefined, data: any;
  const finish = (error = "") => {
    // When Anthropic answers on a fallback model, record and price that model (data.model) instead of the request.
    const reported = typeof data?.model === "string" && MODEL_RE.test(data.model) ? data.model : "";
    if (reported) model = reported;
    db.prepare("UPDATE ai_usage SET status = ?, input_tokens = ?, output_tokens = ?, ms = ?, error = ?, model = ? WHERE id = ?")
      .run(error ? "error" : "ok", inputTokens, outputTokens, Math.max(0, Math.round(now() - t0)), error, model, usageId);
  };

  // A refusal on a model with server-side fallback is re-run on Anthropic's recommended model inside the same call.
  const fallback = !openrouter && FALLBACK_MODELS.test(requested);
  const maxTokens = typeof req.maxTokensOverride === "number" && Number.isFinite(req.maxTokensOverride) && req.maxTokensOverride > 0
    ? Math.min(Math.round(req.maxTokensOverride), 16000) : Math.min(req.maxTokens ?? config.maxTokens, config.maxTokens);
  const turns = [...prior.map(m => ({ role: m.role, content: m.content })), { role: "user", content: req.prompt }];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.timeoutMs);
  try {
    res = openrouter
      // OpenRouter's OpenAI-style endpoint. With zdr on, it routes only to endpoints that keep no prompts and don't train on them.
      ? await deps.fetch(`${route.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: requested, max_tokens: maxTokens, messages: [{ role: "system", content: req.system }, ...turns],
          ...(route.zdr ? { provider: { zdr: true, data_collection: "deny" } } : {})
        }),
        signal: ctrl.signal
      })
      : await deps.fetch(`${route.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", ...(fallback ? { "anthropic-beta": FALLBACK_BETA } : {}) },
        body: JSON.stringify({
          model: requested, ...(fallback ? { fallbacks: "default" } : {}), max_tokens: maxTokens, system: req.system,
          messages: turns, output_config: { effort: "low" }
        }),
        signal: ctrl.signal
      });
    if (res.ok) data = await res.json();
  } catch {
    const code = ctrl.signal.aborted ? "timeout" : res ? "bad_json" : "network";
    finish(code);
    return code === "timeout" ? fail(504, "The AI service took too long. Try again.")
      : fail(502, code === "network" ? "The AI service could not be reached. Try again." : "The AI service sent a reply the app could not read.");
  } finally { clearTimeout(timer); }

  if (!res.ok) {
    const s = res.status;
    finish(`http_${s}`);
    if (s === 401 || s === 403) return fail(502, AI_KEY_REJECTED_MESSAGE);
    if (openrouter && s === 402) return fail(502, "The OpenRouter account is out of credits. Ask an Admin to add credits.");
    if (openrouter && s === 404) return fail(502, route.zdr
      ? "OpenRouter has no provider for this model that keeps no data. Ask an Admin to pick another model in Settings."
      : "OpenRouter could not find this model. Ask an Admin to pick another model in Settings.");
    if (s === 429 || s === 529) return fail(503, "The AI service is busy. Try again in a minute.");
    return fail(502, `The AI service returned an error (HTTP ${s}).`);
  }
  if (openrouter) data = fromOpenRouter(data);
  if (data?.error) { finish("provider_error"); return fail(502, "The AI service returned an error. Try again."); }
  inputTokens = tokens(data?.usage?.input_tokens);
  outputTokens = tokens(data?.usage?.output_tokens);
  const blocks: any[] = Array.isArray(data?.content) ? data.content : [];
  const text = blocks.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("").trim();
  if (req.keepPartial && data?.stop_reason === "max_tokens" && text) {
    finish();
    return { ok: true, text, inputTokens, outputTokens, usageId, stopReason: "max_tokens", model };
  }
  const code = data?.stop_reason === "refusal" ? "refusal" : data?.stop_reason === "max_tokens" ? "max_tokens" : !text ? "empty" : "";
  finish(code);
  if (code === "refusal") return fail(502, "The AI declined this request.");
  if (code) return fail(502, CUT_MSG);
  return req.keepPartial
    ? { ok: true, text, inputTokens, outputTokens, usageId, stopReason: typeof data?.stop_reason === "string" ? data.stop_reason : "end_turn", model }
    : { ok: true, text, inputTokens, outputTokens, usageId, model };
}

/** OpenRouter's chat-completions reply in the Messages shape the rest of callClaude reads. */
function fromOpenRouter(d: any) {
  if (d?.error && !Array.isArray(d?.choices)) return { error: d.error };
  const c = Array.isArray(d?.choices) ? d.choices[0] : undefined;
  const content = c?.message?.content;
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((p: any) => typeof p?.text === "string").map((p: any) => p.text).join("") : "";
  const fr = c?.finish_reason ?? c?.native_finish_reason;
  return {
    content: [{ type: "text", text }],
    stop_reason: fr === "length" ? "max_tokens" : fr === "content_filter" ? "refusal" : c?.error ? "error" : "end_turn",
    ...(c?.error ? { error: c.error } : {}),
    usage: { input_tokens: d?.usage?.prompt_tokens, output_tokens: d?.usage?.completion_tokens }
  };
}

export function createAiRuntime(db: DB, deps: AiDeps) {
  const hits = new Map<number, number[]>();
  return { call: (req: AiRequest) => callClaude(db, deps, req, hits) };
}
export type AiRuntime = ReturnType<typeof createAiRuntime>;

/** Today's counted-call count (UTC calendar day) plus the daily cap and the next UTC midnight, for daily-cap-aware
 *  usage displays. Chat Home's GET /api/chats/usage (chat.ts) shares this exact query/day boundary with the cap
 *  enforced above, so the two "used so far today" numbers can never drift apart. */
export function usageToday(db: DB, deps: AiDeps): { used: number; cap: number; resetsAt: string } {
  const t = (deps.now ?? Date.now)();
  const start = dayStart(t);
  const used = Number((db.prepare(`SELECT COUNT(*) n FROM ai_usage WHERE at >= ? AND ${COUNTED}`).get(start) as any).n) || 0;
  const resetsAt = new Date(new Date(start).getTime() + 86400000).toISOString();
  return { used, cap: deps.config.dailyCap, resetsAt };
}

export function usageSummary(db: DB, deps: AiDeps) {
  const { config } = deps, t = (deps.now ?? Date.now)();
  const totals = (since: string) => {
    const r = db.prepare(`SELECT COUNT(*) calls, COALESCE(SUM(input_tokens), 0) inp, COALESCE(SUM(output_tokens), 0) outp FROM ai_usage WHERE at >= ? AND ${COUNTED}`).get(since) as any;
    return { calls: Number(r.calls), inputTokens: Number(r.inp), outputTokens: Number(r.outp) };
  };
  const since30 = new Date(t - 30 * 864e5).toISOString(), last30 = totals(since30);
  // Price each row by the model that actually ran: everyday rates for config.model and any Haiku; pro rates otherwise.
  // With nothing saved and AI_MODEL=AI_PRO_MODEL=haiku this stays identical to main (every row is everyday).
  const rows = db.prepare(`SELECT model, COALESCE(SUM(input_tokens), 0) inp, COALESCE(SUM(output_tokens), 0) outp FROM ai_usage WHERE at >= ? AND ${COUNTED} GROUP BY model`).all(since30) as any[];
  let cost = 0;
  for (const r of rows) {
    const p = pricesForModel(config, String(r.model ?? ""));
    cost += (Number(r.inp) * p.inPerMTok + Number(r.outp) * p.outPerMTok) / 1e6;
  }
  return {
    today: totals(dayStart(t)),
    last30: { ...last30, approxCostUsd: Math.round(cost * 10000) / 10000 },
    dailyCap: config.dailyCap, model: config.model, proModel: config.proModel,
    byFeature: (db.prepare(`SELECT feature, COUNT(*) calls FROM ai_usage WHERE at >= ? AND ${COUNTED} GROUP BY feature ORDER BY calls DESC, feature`).all(since30) as any[])
      .map(r => ({ feature: String(r.feature), calls: Number(r.calls) }))
  };
}

/** Strict JSON from a model reply: one optional ``` fence, and the value must be a plain object. */
export function extractJson(text: string): Record<string, unknown> | undefined {
  let s = String(text ?? "").trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(s);
  if (fenced) s = fenced[1].trim();
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch { return undefined; }
}

export function registerAiRoutes(app: FastifyInstance, db: DB, helpers: Helpers, deps: AiDeps, opts?: { assistantEnabled?: boolean }): AiRuntime {
  const { requireUser, deny, actorOf } = helpers, pre = { preHandler: requireUser };
  const options = () => AI_PRO_MODEL_OPTIONS.map(o => ({ id: o.id, label: o.label }));
  const setSetting = (key: string, value: string) =>
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);

  app.get("/api/ai/status", pre, async req => aiStatus(req.user!, deps, opts));
  app.get("/api/ai/usage", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can see AI usage.");
    return { enabled: aiEnabled(deps), ...usageSummary(db, deps) };
  });

  // Admin default + lock for pro proposal drafts (settings table; never saved => env AI_PRO_MODEL, unlocked).
  app.get("/api/ai/pro-model", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can change the proposal draft model.");
    const model = savedProModel(db);
    const locked = proModelLocked(db);
    const effective = resolveProModel(db, deps);
    return { model, effective, envDefault: deps.config.proModel, locked, options: options() };
  });

  app.put("/api/ai/pro-model", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can change the proposal draft model.");
    const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const hasModel = Object.prototype.hasOwnProperty.call(body, "model");
    const hasLock = Object.prototype.hasOwnProperty.call(body, "lockToDefault");
    if (!hasModel && !hasLock) return reply.code(400).send({ error: "Send a model and/or lockToDefault." });
    for (const k of Object.keys(body)) {
      if (k !== "model" && k !== "lockToDefault") return reply.code(400).send({ error: "Send a model and/or lockToDefault." });
    }
    if (hasModel && !isAllowedProModel(body.model)) return reply.code(400).send({ error: AI_PRO_MODEL_PICK_ERROR });
    if (hasLock && typeof body.lockToDefault !== "boolean") return reply.code(400).send({ error: "lockToDefault must be true or false." });

    const beforeModel = savedProModel(db);
    const beforeLock = proModelLocked(db);
    const nextModel = hasModel ? (body.model as string) : beforeModel;
    const nextLock = hasLock ? !!body.lockToDefault : beforeLock;
    const modelChanged = hasModel && nextModel !== beforeModel;
    const lockChanged = hasLock && nextLock !== beforeLock;
    if (modelChanged || lockChanged) {
      db.transaction(() => {
        if (modelChanged) {
          setSetting(AI_PRO_MODEL_SETTING_KEY, nextModel!);
          logActivity(db, actorOf(req), "setting_edit", "setting", AI_PRO_MODEL_SETTING_KEY,
            `Proposal draft model: ${nextModel} (was ${beforeModel ?? deps.config.proModel})`,
            { model: { from: beforeModel, to: nextModel } });
        }
        if (lockChanged) {
          setSetting(AI_PRO_MODEL_LOCK_KEY, nextLock ? "1" : "0");
          logActivity(db, actorOf(req), "setting_edit", "setting", AI_PRO_MODEL_LOCK_KEY,
            `Proposal draft model lock: ${nextLock ? "on" : "off"} (was ${beforeLock ? "on" : "off"})`,
            { lockToDefault: { from: beforeLock, to: nextLock } });
        }
      })();
    }
    const model = savedProModel(db);
    const locked = proModelLocked(db);
    return { model, effective: resolveProModel(db, deps), envDefault: deps.config.proModel, locked, options: options() };
  });

  // Draft picker data for Admin/Editor (aiRoleOk). Options always lists both; the client hides the picker when locked.
  app.get("/api/ai/pro-draft-options", pre, async (req, reply) => {
    if (!aiRoleOk(req.user!)) return deny(reply, "Only Admins and Editors can use AI help.");
    // A draft model picked in Settings > AI models wins over this switch, so the per-draft picker is hidden then.
    const pinned = deps.route?.("pro");
    if (pinned?.pinned) return { default: pinned.model, locked: true, options: options() };
    return { default: resolveProModel(db, deps), locked: proModelLocked(db), options: options() };
  });

  const rt = createAiRuntime(db, deps);
  registerNoticeRoutes(app, db, helpers, deps, rt);
  return rt;
}
