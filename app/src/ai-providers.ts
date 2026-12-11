// Settings > AI models (Admin only): pick Claude or OpenRouter for everyday AI and for proposal drafts, paste an API key
// for each, load each provider's model list, test a model, and see today's calls. Changes apply on the next AI call, with
// no redeploy. With nothing saved here, every call uses the env settings (AI_MODEL, AI_PRO_MODEL, ANTHROPIC_API_KEY).
// Saved keys are sealed with AES-256-GCM (AI_KEY_ENCRYPTION_KEY, else MFA_ENCRYPTION_KEY) and are never sent back,
// logged or put in a backup; only their last four characters are shown. Shared by the Node app and the Worker.
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";
import { logActivity } from "./activity.js";
import { open, parseKey, seal } from "./secret-box.js";
import { aiEnabled, envRoute, OPENROUTER_BASE_URL, resolveProModel, usageToday, type AiDeps, type AiRoute, type AiRuntime } from "./ai.js";

export type Provider = "anthropic" | "openrouter";
export const PROVIDERS: Provider[] = ["anthropic", "openrouter"];
export const PROVIDER_LABEL: Record<Provider, string> = { anthropic: "Claude (Anthropic)", openrouter: "OpenRouter" };
const KEY_PREFIX: Record<Provider, string> = { anthropic: "sk-ant-", openrouter: "sk-or-" };
const MODEL_ID: Record<Provider, RegExp> = { anthropic: /^[\w.:-]{1,100}$/, openrouter: /^[\w.:/~-]{1,150}$/ };
const KEY_RE = /^[\x21-\x7e]{20,300}$/;
const LIST_TTL_MS = 10 * 60 * 1000;
const LIST_TIMEOUT_MS = 15000;

/** USD per million tokens for current Claude models (the models API has no prices). Other ids use the env prices. */
const CLAUDE_PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10], "claude-sonnet-5": [2, 10], "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25], "claude-fable-5-2": [8, 40], "claude-haiku-4-5": [1, 5], "claude-sonnet-4-6": [3, 15]
};

interface Choice { provider: Provider; model: string; priceIn: number | null; priceOut: number | null }
interface Stored {
  base: Choice | null; pro: Choice | null; zdr: boolean;
  keys: Partial<Record<Provider, string>>;
  keyInfo: Record<Provider, { saved: boolean; hint: string; unreadable: boolean; updatedAt: string }>;
  updatedAt: string; updatedBy: string;
}
export interface ModelOption { id: string; name: string; priceIn: number | null; priceOut: number | null }

/** Bumped on every write, so every deps object built over the same database re-reads at once (the Worker has two). */
const VERSION = new WeakMap<object, number>();
const bump = (db: DB) => VERSION.set(db as object, (VERSION.get(db as object) ?? 0) + 1);
const WRAPPED = Symbol("aiProviderSettings");

export const isProvider = (v: unknown): v is Provider => v === "anthropic" || v === "openrouter";
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

function boxKeyOf(raw: unknown): { key: Buffer | null; bad: boolean } {
  try { return { key: parseKey(raw), bad: false }; } catch { return { key: null, bad: true }; }
}

function readStored(db: DB, boxKey: Buffer | null): Stored {
  const out: Stored = {
    base: null, pro: null, zdr: true, keys: {}, updatedAt: "", updatedBy: "",
    keyInfo: { anthropic: { saved: false, hint: "", unreadable: false, updatedAt: "" }, openrouter: { saved: false, hint: "", unreadable: false, updatedAt: "" } }
  };
  try {
    const r = db.prepare("SELECT * FROM ai_provider_settings WHERE id = 1").get() as any;
    if (r) {
      const choice = (p: unknown, m: unknown, i: unknown, o: unknown): Choice | null =>
        isProvider(p) && typeof m === "string" && MODEL_ID[p].test(m) ? { provider: p, model: m, priceIn: num(i), priceOut: num(o) } : null;
      out.base = choice(r.base_provider, r.base_model, r.base_price_in, r.base_price_out);
      out.pro = choice(r.pro_provider, r.pro_model, r.pro_price_in, r.pro_price_out);
      out.zdr = Number(r.openrouter_zdr) !== 0;
      out.updatedAt = String(r.updated_at || "");
      out.updatedBy = String(r.updated_by || "");
    }
    for (const k of db.prepare("SELECT provider, sealed, hint, updated_at FROM ai_provider_keys").all() as any[]) {
      if (!isProvider(k.provider)) continue;
      const plain = open(k.sealed, boxKey);
      out.keyInfo[k.provider as Provider] = { saved: true, hint: String(k.hint || ""), unreadable: !plain, updatedAt: String(k.updated_at || "") };
      if (plain) out.keys[k.provider as Provider] = plain;
    }
  } catch { /* tables missing (migrations not run): nothing saved */ }
  return out;
}

interface Resolved { base: AiRoute; pro: AiRoute; basePrice: [number, number]; proPrice: [number, number] }

function resolve(s: Stored, base: AiDeps): Resolved {
  const envKey = base.apiKey()?.trim() || undefined;
  const keyFor = (p: Provider) => (p === "anthropic" ? s.keys.anthropic ?? envKey : s.keys.openrouter);
  const route = (p: Provider, model: string): AiRoute =>
    ({ provider: p, model, key: keyFor(p), baseUrl: p === "anthropic" ? base.config.baseUrl : OPENROUTER_BASE_URL, zdr: p === "openrouter" && s.zdr });
  const price = (c: Choice, dflt: [number, number]): [number, number] =>
    [c.priceIn ?? CLAUDE_PRICES[c.model]?.[0] ?? dflt[0], c.priceOut ?? CLAUDE_PRICES[c.model]?.[1] ?? dflt[1]];
  const envBase: [number, number] = [base.config.priceInPerMTok, base.config.priceOutPerMTok];
  const envPro: [number, number] = [base.config.proPriceInPerMTok, base.config.proPriceOutPerMTok];

  const useBase = s.base && keyFor(s.base.provider);
  const baseRoute = useBase ? route(s.base!.provider, s.base!.model) : route("anthropic", base.config.model);
  const basePrice = useBase ? price(s.base!, envBase) : envBase;
  // Proposal drafts: the saved choice, else the env pro model on Claude, else (an OpenRouter-only site) everyday AI.
  // Only a model picked here is pinned: the env pro model still follows the draft model switch and per-draft picker.
  if (s.pro && keyFor(s.pro.provider)) return { base: baseRoute, pro: { ...route(s.pro.provider, s.pro.model), pinned: true }, basePrice, proPrice: price(s.pro, envPro) };
  if (keyFor("anthropic")) return { base: baseRoute, pro: route("anthropic", base.config.proModel), basePrice, proPrice: envPro };
  return { base: baseRoute, pro: { ...baseRoute, pinned: !!useBase }, basePrice, proPrice: basePrice };
}

/** Wraps AI deps so config, apiKey() and route() follow Settings > AI models. Idempotent. Without saved settings or
 *  keys the result behaves exactly like `base`. */
export function withAiProviderSettings(db: DB, base: AiDeps): AiDeps {
  if ((base as any)[WRAPPED]) return base;
  const box = boxKeyOf(base.secretKeyRaw);
  let cache: { v: number; s: Stored } | undefined;
  const stored = () => {
    const v = VERSION.get(db as object) ?? 0;
    if (!cache || cache.v !== v) cache = { v, s: readStored(db, box.key) };
    return cache.s;
  };
  const now = () => resolve(stored(), base);
  const deps: AiDeps = {
    get config() {
      const r = now();
      return {
        ...base.config, model: r.base.model, proModel: r.pro.model,
        priceInPerMTok: r.basePrice[0], priceOutPerMTok: r.basePrice[1], proPriceInPerMTok: r.proPrice[0], proPriceOutPerMTok: r.proPrice[1]
      };
    },
    apiKey: () => now().base.key,
    get fetch() { return base.fetch; },
    get now() { return base.now; },
    route: tier => (tier === "pro" ? now().pro : now().base),
    secretKeyRaw: base.secretKeyRaw
  } as AiDeps;
  Object.defineProperty(deps, WRAPPED, { value: { base, box, stored } });
  return deps;
}

const inner = (deps: AiDeps) => (deps as any)[WRAPPED] as { base: AiDeps; box: { key: Buffer | null; bad: boolean }; stored: () => Stored } | undefined;

// ---------- model lists ----------

const listCache = new Map<string, { at: number; models: ModelOption[] }>();
const round = (n: number) => Math.round(n * 10000) / 10000;

async function getJson(deps: AiDeps, url: string, headers: Record<string, string>): Promise<{ status: number; data?: any }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LIST_TIMEOUT_MS);
  try {
    const res = await deps.fetch(url, { method: "GET", headers, signal: ctrl.signal });
    if (!res.ok) return { status: res.status };
    return { status: res.status, data: await res.json() };
  } catch { return { status: 0 }; } finally { clearTimeout(timer); }
}

/** Fetches a provider's model list with `key`. status 401/403: the key was rejected; 0: could not reach the provider. */
export async function fetchModels(deps: AiDeps, provider: Provider, key: string, baseUrl: string): Promise<{ ok: true; models: ModelOption[] } | { ok: false; status: number }> {
  const t = (deps.now ?? Date.now)();
  const ck = `${provider}:${baseUrl}:${key.slice(-8)}`;
  const hit = listCache.get(ck);
  if (hit && t - hit.at < LIST_TTL_MS) return { ok: true, models: hit.models };
  const models: ModelOption[] = [];
  if (provider === "anthropic") {
    const r = await getJson(deps, `${baseUrl}/v1/models?limit=1000`, { "x-api-key": key, "anthropic-version": "2023-06-01" });
    if (!r.data) return { ok: false, status: r.status };
    for (const m of Array.isArray(r.data.data) ? r.data.data : []) {
      if (typeof m?.id !== "string" || !MODEL_ID.anthropic.test(m.id)) continue;
      const p = CLAUDE_PRICES[m.id];
      models.push({ id: m.id, name: typeof m.display_name === "string" && m.display_name ? m.display_name : m.id, priceIn: p ? p[0] : null, priceOut: p ? p[1] : null });
    }
  } else {
    let url: string | null = `${OPENROUTER_BASE_URL}/models`;
    for (let page = 0; url && page < 10; page++) {
      const r = await getJson(deps, url, { authorization: `Bearer ${key}` });
      if (!r.data) { if (page === 0) return { ok: false, status: r.status }; break; }
      for (const m of Array.isArray(r.data.data) ? r.data.data : []) {
        if (typeof m?.id !== "string" || !MODEL_ID.openrouter.test(m.id)) continue;
        const outs = m?.architecture?.output_modalities;
        if (Array.isArray(outs) && !outs.includes("text")) continue;
        const pi = Number(m?.pricing?.prompt), po = Number(m?.pricing?.completion);
        models.push({
          id: m.id, name: typeof m.name === "string" && m.name ? m.name : m.id,
          priceIn: Number.isFinite(pi) && pi >= 0 ? round(pi * 1e6) : null, priceOut: Number.isFinite(po) && po >= 0 ? round(po * 1e6) : null
        });
      }
      // Next pages only on OpenRouter's own API, never a host named by the reply.
      const next: unknown = r.data?.links?.next;
      url = typeof next === "string" && next.startsWith(`${OPENROUTER_BASE_URL}/`) ? next
        : typeof next === "string" && next.startsWith("/api/v1/") ? `https://openrouter.ai${next}` : null;
    }
    models.sort((a, b) => a.name.localeCompare(b.name));
  }
  listCache.set(ck, { at: t, models });
  return { ok: true, models };
}

/** Test hook: forget cached model lists. */
export const clearModelListCache = () => listCache.clear();

// ---------- routes ----------

const parseChoice = (v: unknown): { provider: Provider; model: string } | "default" | null => {
  if (v === "default" || v === "" || v == null) return "default";
  if (typeof v !== "string") return null;
  const i = v.indexOf(":");
  const p = v.slice(0, i), m = v.slice(i + 1);
  return i > 0 && isProvider(p) && MODEL_ID[p].test(m) ? { provider: p, model: m } : null;
};
const choiceText = (c: Choice | null) => (c ? `${PROVIDER_LABEL[c.provider]} ${c.model}` : "the server default");

export function registerAiProviderRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers, deps: AiDeps, runtime: AiRuntime) {
  const pre = { preHandler: requireUser };
  const w = inner(deps);
  if (!w) return;
  const adminOnly = (req: any, reply: any) => (req.user?.role === "Admin" ? undefined : deny(reply, "Only Admins can change AI models."));
  const keyFor = (p: Provider) => (p === "anthropic" ? w.stored().keys.anthropic ?? (w.base.apiKey()?.trim() || undefined) : w.stored().keys.openrouter);
  const baseUrlFor = (p: Provider) => (p === "anthropic" ? w.base.config.baseUrl : OPENROUTER_BASE_URL);
  const keyRejected = (p: Provider) => `${PROVIDER_LABEL[p]} rejected the API key. Check the key and save it again.`;
  const unreachable = (p: Provider) => `${PROVIDER_LABEL[p]} could not be reached. Try again in a minute.`;

  // What a pro draft runs on with no per-draft pick: a pinned route's model, or the draft model switch on Claude.
  const draftModel = (r: AiRoute) => (r.provider === "anthropic" && !r.pinned ? resolveProModel(db, w.base) : r.model);
  const view = () => {
    const s = w.stored(), r = resolve(s, w.base);
    const pick = (c: Choice | null) => (c ? `${c.provider}:${c.model}` : "default");
    const warnings: string[] = [];
    for (const [label, c] of [["Everyday AI", s.base], ["Proposal drafts", s.pro]] as const) {
      if (c && !keyFor(c.provider)) warnings.push(`${label} is set to ${PROVIDER_LABEL[c.provider]}, but no working ${PROVIDER_LABEL[c.provider]} key is saved, so it uses the server default.`);
    }
    for (const p of PROVIDERS) if (s.keyInfo[p].unreadable) warnings.push(`The saved ${PROVIDER_LABEL[p]} key can't be read, because the server's encryption key changed. Paste the key again.`);
    return {
      enabled: aiEnabled(deps), canSaveKeys: !!w.box.key, encryptionProblem: w.box.bad,
      // Set when the server keeps AI off whatever is saved here (AI_ENABLED=0, or CUI mode).
      offReason: w.base.config.enabled ? "" : w.base.config.cuiLocked ? "AI is off on this site because it runs in CUI mode. Keys and models saved here are kept but not used." : "AI is turned off on this server. Keys and models saved here are kept but not used.",
      keys: {
        anthropic: { ...s.keyInfo.anthropic, fromServer: !!w.base.apiKey()?.trim() },
        openrouter: { ...s.keyInfo.openrouter, fromServer: false }
      },
      base: pick(s.base), pro: pick(s.pro), openrouterZdr: s.zdr,
      effective: { base: { provider: r.base.provider, model: r.base.model }, pro: { provider: r.pro.provider, model: draftModel(r.pro) } },
      // "Server default" for drafts: the draft model switch in AI help (resolveProModel), else AI_PRO_MODEL.
      serverDefault: { model: w.base.config.model, proModel: resolveProModel(db, w.base) },
      usage: usageToday(db, deps), warnings, updatedAt: s.updatedAt, updatedBy: s.updatedBy
    };
  };

  app.get("/api/ai/providers", pre, async (req, reply) => adminOnly(req, reply) ?? view());

  app.get("/api/ai/providers/models", pre, async (req, reply) => {
    const d = adminOnly(req, reply); if (d) return d;
    const p = (req.query as any)?.provider;
    if (!isProvider(p)) return reply.code(400).send({ error: "Pick Claude or OpenRouter." });
    const key = keyFor(p);
    if (!key) return reply.code(409).send({ error: `Save a ${PROVIDER_LABEL[p]} API key first.` });
    const r = await fetchModels(deps, p, key, baseUrlFor(p));
    if (!r.ok) return reply.code(502).send({ error: r.status === 401 || r.status === 403 ? keyRejected(p) : unreachable(p) });
    return { provider: p, models: r.models };
  });

  app.put("/api/ai/providers/keys/:provider", pre, async (req, reply) => {
    const d = adminOnly(req, reply); if (d) return d;
    const p = (req.params as any).provider;
    if (!isProvider(p)) return reply.code(404).send({ error: "Unknown provider." });
    if (!w.box.key) return reply.code(409).send({ error: "Keys can't be saved until encryption is turned on for this server. Ask whoever runs the server to set it up." });
    const key = typeof (req.body as any)?.key === "string" ? (req.body as any).key.trim() : "";
    if (!KEY_RE.test(key) || !key.startsWith(KEY_PREFIX[p])) {
      return reply.code(400).send({ error: `That doesn't look like a ${PROVIDER_LABEL[p]} API key. These keys start with ${KEY_PREFIX[p]}.`, fields: { key: "Paste the whole key." } });
    }
    // Checked with the provider before it's stored, so a typo never replaces a working key.
    const check = await fetchModels(deps, p, key, baseUrlFor(p));
    if (!check.ok && (check.status === 401 || check.status === 403)) return reply.code(400).send({ error: keyRejected(p), fields: { key: "The provider rejected this key." } });
    const had = w.stored().keyInfo[p].saved, at = new Date().toISOString(), actor = actorOf(req);
    db.transaction(() => {
      db.prepare(`INSERT INTO ai_provider_keys (provider, sealed, hint, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(provider) DO UPDATE SET sealed = excluded.sealed, hint = excluded.hint, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
        .run(p, seal(key, w.box.key), key.slice(-4), at, actor.email);
      logActivity(db, actor, "setting_edit", "setting", `ai_key_${p}`, `${had ? "Replaced" : "Saved"} the ${PROVIDER_LABEL[p]} API key`, { provider: p });
    })();
    bump(db);
    return { ...view(), checked: check.ok };
  });

  app.delete("/api/ai/providers/keys/:provider", pre, async (req, reply) => {
    const d = adminOnly(req, reply); if (d) return d;
    const p = (req.params as any).provider;
    if (!isProvider(p)) return reply.code(404).send({ error: "Unknown provider." });
    const n = db.transaction(() => {
      const changes = db.prepare("DELETE FROM ai_provider_keys WHERE provider = ?").run(p).changes;
      if (changes) logActivity(db, actorOf(req), "setting_edit", "setting", `ai_key_${p}`, `Removed the ${PROVIDER_LABEL[p]} API key`, { provider: p });
      return changes;
    })();
    if (n) bump(db);
    return view();
  });

  app.put("/api/ai/providers", pre, async (req, reply) => {
    const d = adminOnly(req, reply); if (d) return d;
    const b = (req.body || {}) as any;
    const before = w.stored();
    const next: { base: Choice | null; pro: Choice | null; zdr: boolean } = { base: before.base, pro: before.pro, zdr: before.zdr };
    if (b.openrouterZdr !== undefined) {
      if (typeof b.openrouterZdr !== "boolean") return reply.code(400).send({ error: "openrouterZdr must be true or false." });
      next.zdr = b.openrouterZdr;
    }
    for (const tier of ["base", "pro"] as const) {
      if (b[tier] === undefined) continue;
      const c = parseChoice(b[tier]);
      if (!c) return reply.code(400).send({ error: "Pick a model from the list.", fields: { [tier]: "Pick a model from the list." } });
      if (c === "default") { next[tier] = null; continue; }
      const key = keyFor(c.provider);
      if (!key) return reply.code(409).send({ error: `Save a ${PROVIDER_LABEL[c.provider]} API key first.`, fields: { [tier]: "No key for this provider." } });
      const list = await fetchModels(deps, c.provider, key, baseUrlFor(c.provider));
      if (!list.ok) return reply.code(502).send({ error: list.status === 401 || list.status === 403 ? keyRejected(c.provider) : unreachable(c.provider) });
      const m = list.models.find(x => x.id === c.model);
      if (!m) return reply.code(400).send({ error: `${PROVIDER_LABEL[c.provider]} doesn't list ${c.model}. Pick a model from the list.`, fields: { [tier]: "Not in the provider's list." } });
      next[tier] = { provider: c.provider, model: c.model, priceIn: m.priceIn, priceOut: m.priceOut };
    }
    const same = (a: Choice | null, z: Choice | null) => (a?.provider ?? "") === (z?.provider ?? "") && (a?.model ?? "") === (z?.model ?? "");
    const changed: string[] = [];
    if (!same(before.base, next.base)) changed.push(`everyday AI to ${choiceText(next.base)} (was ${choiceText(before.base)})`);
    if (!same(before.pro, next.pro)) changed.push(`proposal drafts to ${choiceText(next.pro)} (was ${choiceText(before.pro)})`);
    if (before.zdr !== next.zdr) changed.push(next.zdr ? "OpenRouter no-data-retention on" : "OpenRouter no-data-retention off");
    if (!changed.length) return view();
    const actor = actorOf(req);
    db.transaction(() => {
      db.prepare(`INSERT INTO ai_provider_settings (id, base_provider, base_model, base_price_in, base_price_out, pro_provider, pro_model, pro_price_in, pro_price_out, openrouter_zdr, updated_at, updated_by)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET base_provider = excluded.base_provider, base_model = excluded.base_model, base_price_in = excluded.base_price_in,
          base_price_out = excluded.base_price_out, pro_provider = excluded.pro_provider, pro_model = excluded.pro_model, pro_price_in = excluded.pro_price_in,
          pro_price_out = excluded.pro_price_out, openrouter_zdr = excluded.openrouter_zdr, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
        .run(next.base?.provider ?? null, next.base?.model ?? null, next.base?.priceIn ?? null, next.base?.priceOut ?? null,
          next.pro?.provider ?? null, next.pro?.model ?? null, next.pro?.priceIn ?? null, next.pro?.priceOut ?? null,
          next.zdr ? 1 : 0, new Date().toISOString(), actor.email);
      logActivity(db, actor, "setting_edit", "setting", "ai_providers", `AI models: ${changed.join("; ")}`, {
        base: { from: choiceText(before.base), to: choiceText(next.base) }, pro: { from: choiceText(before.pro), to: choiceText(next.pro) },
        openrouterZdr: { from: before.zdr, to: next.zdr }
      });
    })();
    bump(db);
    return view();
  });

  // Sends one short prompt to the picked model (saved or not yet saved), through the normal guarded call path:
  // it counts toward today's calls like any other call.
  app.post("/api/ai/providers/test", pre, async (req, reply) => {
    const d = adminOnly(req, reply); if (d) return d;
    const b = (req.body || {}) as any;
    const c = parseChoice(b.choice);
    if (!c) return reply.code(400).send({ error: "Pick a model from the list." });
    const s = w.stored();
    let route: AiRoute;
    if (c === "default") route = b.tier === "pro" ? { ...envRoute(w.base, "pro"), model: resolveProModel(db, w.base), key: keyFor("anthropic") } : { ...envRoute(w.base), key: keyFor("anthropic") };
    else {
      const key = keyFor(c.provider);
      if (!key) return reply.code(409).send({ error: `Save a ${PROVIDER_LABEL[c.provider]} API key first.` });
      route = { provider: c.provider, model: c.model, key, baseUrl: baseUrlFor(c.provider), zdr: c.provider === "openrouter" && (typeof b.openrouterZdr === "boolean" ? b.openrouterZdr : s.zdr) };
    }
    const t0 = Date.now();
    const r = await runtime.call({
      user: { id: req.user!.id, email: req.user!.email }, feature: "settings_test",
      system: "This is a connection check from an app's settings page. Answer in one short sentence.",
      prompt: "Reply with: Connected.", maxTokensOverride: 400, routeOverride: route
    });
    if (!r.ok) return { ok: false, provider: route.provider, model: route.model, error: r.message };
    return { ok: true, provider: route.provider, model: route.model, reply: r.text.slice(0, 200), ms: Date.now() - t0, usage: usageToday(db, deps) };
  });
}
