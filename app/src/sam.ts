// SAM.gov opportunities feed: Admin-saved searches, a pull from the public Opportunities API (v2 search), and import of
// new notices as pursuits (dedupe by notice id). Off until the SAM_GOV_API_KEY secret is set: every SAM route then answers
// 409 and nothing calls out. The key is read only through deps.apiKey() at call time. It goes only into the outgoing
// request URL, and it is never stored, logged, returned or put in an error. Text from SAM.gov has the key scrubbed out
// before use. Shared by app/src/app.ts and the Worker (fetch, AbortController and URL only).
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import { activityScope, diff, logActivity, type Actor } from "./activity.js";
import { COLLECTIONS, PSC, can, cleanInput, insert, newId } from "./records.js";
import type { Helpers } from "./features.js";
import { localToday } from "./scoring.js";

export const SAM_SOURCE = "SAM.gov";
export const SAM_NOT_CONFIGURED = "SAM.gov is not connected. Ask an Admin to connect it.";
export const MAX_SAM_SEARCHES = 20;
const MAX_NAICS = 10;
const DEFAULT_BASE_URL = "https://api.sam.gov";
const SEARCH_PATH = "/opportunities/v2/search";
const SYNC_BY = "SAM.gov sync";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** SAM.gov set-aside codes (typeOfSetAside), their SAM.gov names, and the app set-aside each one scores as. */
export const SAM_SET_ASIDES: [code: string, label: string, appSetAside: string][] = [
  ["SBA", "Total Small Business Set-Aside (FAR 19.5)", "Small Business"],
  ["SBP", "Partial Small Business Set-Aside (FAR 19.5)", "Small Business"],
  ["8A", "8(a) Set-Aside (FAR 19.8)", "8(a)"],
  ["8AN", "8(a) Sole Source (FAR 19.8)", "8(a)"],
  ["HZC", "HUBZone Set-Aside (FAR 19.13)", "HUBZone"],
  ["HZS", "HUBZone Sole Source (FAR 19.13)", "HUBZone"],
  ["SDVOSBC", "Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)", "SDVOSB"],
  ["SDVOSBS", "SDVOSB Sole Source (FAR 19.14)", "SDVOSB"],
  ["WOSB", "Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)", "WOSB"],
  ["WOSBSS", "WOSB Program Sole Source (FAR 19.15)", "WOSB"],
  ["EDWOSB", "Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)", "WOSB"],
  ["EDWOSBSS", "EDWOSB Program Sole Source (FAR 19.15)", "WOSB"],
  ["VSA", "Veteran-Owned Small Business Set-Aside (VA only)", "VOSB"],
  ["VSS", "Veteran-Owned Small Business Sole Source (VA only)", "VOSB"]
];
const SET_ASIDE_CODES = SAM_SET_ASIDES.map(s => s[0]);
/** SAM.gov notice types, as the pursuit form's notice types. Others keep the SAM.gov name in the notes only. */
const NOTICE_TYPES: Record<string, string> = { "Sources Sought": "Sources Sought", "Presolicitation": "Draft RFP", "Solicitation": "RFP", "Combined Synopsis/Solicitation": "RFP", "Special Notice": "RFI" };

export interface SamConfig { baseUrl: string; timeoutMs: number; pageSize: number; maxRequests: number; syncHourUtc: number | null }
export interface SamDeps { config: SamConfig; apiKey: () => string | undefined; fetch: typeof fetch; now?: () => number }

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const int = (v: unknown, dflt: number, min: number, max: number) => {
  const n = Number(str(v));
  return str(v) && Number.isFinite(n) ? Math.round(Math.min(Math.max(n, min), max)) : dflt;
};
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** https for any host; plain http only for loopback (local stand-ins). Anything else falls back to api.sam.gov. */
const baseUrl = (v: unknown) => {
  try {
    const u = new URL(str(v));
    const ok = u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname.toLowerCase()));
    return ok ? (u.origin + u.pathname).replace(/\/+$/, "") : DEFAULT_BASE_URL;
  } catch { return DEFAULT_BASE_URL; }
};

export function loadSamConfig(env: Record<string, unknown>): SamConfig {
  const hour = str(env.SAM_SYNC_HOUR_UTC).toLowerCase();
  return {
    baseUrl: baseUrl(env.SAM_GOV_BASE_URL),
    timeoutMs: int(env.SAM_TIMEOUT_MS, 20000, 1000, 120000),
    pageSize: int(env.SAM_PAGE_SIZE, 100, 1, 1000),
    // A SAM.gov key for an account with no entity role allows 10 requests a day; one sync stays well under that.
    maxRequests: int(env.SAM_MAX_REQUESTS, 5, 1, 50),
    syncHourUtc: hour === "off" ? null : int(hour, 11, 0, 23)
  };
}

export const samConfigured = (deps: SamDeps) => !!deps.apiKey()?.trim();

// ---------- saved searches ----------
type Search = { id: string; name: string; naics: string[]; setAside: string; keywords: string; postedWithinDays: number; active: boolean; createdBy: number | null; createdAt: string; updatedAt: string };
const fromSearch = (r: any): Search => ({ id: r.id, name: r.name, naics: JSON.parse(r.naics || "[]"), setAside: r.set_aside, keywords: r.keywords,
  postedWithinDays: Number(r.posted_within_days), active: !!r.active, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at });
const SEARCH_FIELDS = ["name", "naics", "setAside", "keywords", "postedWithinDays", "active"];
export const listSearches = (db: DB): Search[] => (db.prepare("SELECT * FROM sam_searches ORDER BY name, id").all() as any[]).map(fromSearch);
const getSearch = (db: DB, id: string) => { const r = db.prepare("SELECT * FROM sam_searches WHERE id = ?").get(id); return r ? fromSearch(r) : null; };

export function cleanSearch(input: unknown, partial: boolean) {
  const src: any = input && typeof input === "object" ? input : {};
  const values: Record<string, any> = {}, errors: Record<string, string> = {};
  const has = (k: string) => !partial || k in src;
  if (has("name")) {
    const v = typeof src.name === "string" ? src.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
    if (!v) errors.name = "Name the search.";
    else if (v.length > 80) errors.name = "Keep it under 80 characters.";
    values.name = v;
  }
  if (has("naics")) {
    const raw = src.naics == null || src.naics === "" ? [] : Array.isArray(src.naics) ? src.naics : typeof src.naics === "string" ? src.naics.split(/[\s,;]+/) : null;
    const codes = raw ? Array.from(new Set(raw.map((x: unknown) => (typeof x === "string" || typeof x === "number" ? String(x).trim() : "\0")).filter(Boolean))) as string[] : null;
    if (!codes || codes.some(c => !/^\d{6}$/.test(c))) errors.naics = "NAICS codes are six digits each.";
    else if (codes.length > MAX_NAICS) errors.naics = `Use at most ${MAX_NAICS} NAICS codes.`;
    values.naics = codes || [];
  }
  if (has("setAside")) {
    const v = typeof src.setAside === "string" ? src.setAside.trim() : src.setAside == null ? "" : "\0";
    if (v && !SET_ASIDE_CODES.includes(v)) errors.setAside = "Choose a SAM.gov set-aside, or none.";
    values.setAside = v;
  }
  if (has("keywords")) {
    const v = typeof src.keywords === "string" ? src.keywords.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : src.keywords == null ? "" : null;
    if (v === null) errors.keywords = "Keywords must be text.";
    else if (v.length > 200) errors.keywords = "Keep keywords under 200 characters.";
    values.keywords = v ?? "";
  }
  if (has("postedWithinDays")) {
    const raw = src.postedWithinDays ?? 7;
    const n = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw.trim())) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 365) errors.postedWithinDays = "Use a whole number of days from 1 to 365.";
    values.postedWithinDays = n;
  }
  if (has("active")) {
    if (src.active !== undefined && typeof src.active !== "boolean") errors.active = "Active must be true or false.";
    values.active = src.active !== false;
  }
  return { values, errors };
}

// ---------- the SAM.gov call ----------
const mdY = (t: number) => { const d = new Date(t); return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`; };
const realDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
const NOTICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type SamErrorCode = "timeout" | "network" | "key_rejected" | "rate_limited" | "bad_reply" | `http_${number}`;
const ERROR_TEXT: Record<string, string> = {
  timeout: "SAM.gov took too long to answer.", network: "SAM.gov could not be reached.", key_rejected: "SAM.gov rejected the server's key. Ask an Admin to check the SAM.gov connection.",
  rate_limited: "SAM.gov's request limit for this key was reached. Try again tomorrow.", bad_reply: "SAM.gov sent a reply the app could not read."
};
export const samErrorText = (code: string) => ERROR_TEXT[code] ?? `SAM.gov returned an error (HTTP ${code.replace(/^http_/, "")}).`;

interface Notice { noticeId: string; title: string; solicitationNumber: string; agency: string; office: string; postedDate: string; type: string; setAsideCode: string; setAsideLabel: string; deadline: string; naics: string; psc: string; place: string }

/** "City, ST" (or "City, Country") from a notice's placeOfPerformance object; empty when SAM.gov gives none. */
function placeOf(pop: any, scrub: (v: unknown) => string): string {
  if (!pop || typeof pop !== "object") return "";
  const part = (o: any) => (o && typeof o === "object" ? scrub(o.name) || scrub(o.code) : scrub(o));
  const city = part(pop.city), state = pop.state && typeof pop.state === "object" ? scrub(pop.state.code) || scrub(pop.state.name) : scrub(pop.state);
  const country = pop.country && typeof pop.country === "object" ? scrub(pop.country.code) : scrub(pop.country);
  return [city, state || (country && country !== "USA" ? country : "")].map(x => x.trim()).filter(Boolean).join(", ");
}

/** One request to the Opportunities API. Returns the notices (only the fields the app reads, key scrubbed) or an error code. */
async function fetchNotices(deps: SamDeps, key: string, params: Record<string, string>): Promise<{ notices: Notice[]; total: number } | { code: SamErrorCode }> {
  const scrub = (v: unknown) => { const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : ""; return s.includes(key) ? s.split(key).join("[redacted]") : s; };
  const url = `${deps.config.baseUrl}${SEARCH_PATH}?${new URLSearchParams({ api_key: key, ...params })}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.config.timeoutMs);
  let res: Response | undefined, data: any;
  try {
    res = await deps.fetch(url, { method: "GET", headers: { accept: "application/json" }, signal: ctrl.signal });
    if (res.ok) data = await res.json();
  } catch {
    return { code: ctrl.signal.aborted ? "timeout" : res ? "bad_reply" : "network" };
  } finally { clearTimeout(timer); }
  if (!res.ok) return { code: res.status === 401 || res.status === 403 ? "key_rejected" : res.status === 429 ? "rate_limited" : `http_${res.status}` };
  if (!data || typeof data !== "object" || !Array.isArray(data.opportunitiesData)) return { code: "bad_reply" };
  const notices = (data.opportunitiesData as any[]).filter(o => o && typeof o === "object").map(o => {
    const path = scrub(o.fullParentPathName || o.department).split(".").map(s => s.trim()).filter(Boolean);
    return {
      noticeId: scrub(o.noticeId), title: scrub(o.title), solicitationNumber: scrub(o.solicitationNumber), agency: path.slice(0, 2).join(" / "),
      office: path.slice(2).join(" / ") || scrub(o.office), psc: scrub(o.classificationCode).trim().toUpperCase(), place: placeOf(o.placeOfPerformance, scrub),
      postedDate: scrub(o.postedDate).slice(0, 10), type: scrub(o.type), setAsideCode: scrub(o.typeOfSetAside), setAsideLabel: scrub(o.typeOfSetAsideDescription),
      deadline: scrub(o.responseDeadLine).slice(0, 10), naics: scrub(o.naicsCode)
    };
  });
  const total = Number(data.totalRecords);
  return { notices, total: Number.isFinite(total) ? total : notices.length };
}

/** A notice as pursuit input, through the same validation as the New pursuit form. */
function noticeToPursuit(n: Notice) {
  const setAside = SAM_SET_ASIDES.find(s => s[0] === n.setAsideCode)?.[2] ?? "";
  const link = `https://sam.gov/opp/${encodeURIComponent(n.noticeId)}/view`;
  const notes = [`Imported from SAM.gov notice ${n.noticeId}.`, n.type ? `Notice type: ${n.type}.` : "", n.setAsideLabel ? `Set-aside: ${n.setAsideLabel}.` : "",
    realDate(n.postedDate) ? `Posted ${n.postedDate}.` : "", link].filter(Boolean).join(" ");
  return {
    link,
    input: {
      title: n.title.slice(0, 200) || `SAM.gov notice ${n.noticeId}`, agency: n.agency.slice(0, 160), solicitation: n.solicitationNumber.slice(0, 60),
      naics: /^\d{6}$/.test(n.naics) ? n.naics : "", type: NOTICE_TYPES[n.type] ?? "", setAside, due: realDate(n.deadline) ? n.deadline : "", notes: notes.slice(0, 4000),
      office: n.office.slice(0, 160), placeOfPerformance: n.place.slice(0, 200), psc: PSC.test(n.psc) ? n.psc : ""
    }
  };
}

export interface SyncResult {
  ok: true; trigger: "manual" | "scheduled"; searches: number; requests: number; skippedRequests: number; fetched: number; imported: number;
  duplicates: number; invalid: number; more: boolean; errors: { search: string; code: string; message: string }[]; pursuits: string[];
}

const running = new WeakSet<object>();

/**
 * Pulls every active saved search (one request per NAICS code, or one without NAICS), up to config.maxRequests, and
 * imports notices whose id is not in sam_notices yet. Each import and the sync itself are written to the activity log.
 */
export async function runSamSync(db: DB, deps: SamDeps, actor: Actor, trigger: "manual" | "scheduled"): Promise<SyncResult | { status: number; error: string }> {
  const key = deps.apiKey()?.trim();
  if (!key) return { status: 409, error: SAM_NOT_CONFIGURED };
  if (running.has(db)) return { status: 409, error: "A SAM.gov sync is already running. Try again in a minute." };
  running.add(db);
  try {
    const now = (deps.now ?? Date.now)();
    const searches = listSearches(db).filter(s => s.active);
    const plan = searches.flatMap(s => (s.naics.length ? s.naics : [""]).map(code => ({ search: s, code })));
    const todo = plan.slice(0, deps.config.maxRequests);
    const result: SyncResult = { ok: true, trigger, searches: searches.length, requests: 0, skippedRequests: plan.length - todo.length, fetched: 0, imported: 0, duplicates: 0, invalid: 0, more: false, errors: [], pursuits: [] };
    const found: { search: Search; notice: Notice }[] = [];
    for (const { search, code } of todo) {
      const params: Record<string, string> = { postedFrom: mdY(now - (search.postedWithinDays - 1) * 864e5), postedTo: mdY(now), limit: String(deps.config.pageSize), offset: "0" };
      if (code) params.ncode = code;
      if (search.setAside) params.typeOfSetAside = search.setAside;
      if (search.keywords) params.title = search.keywords;
      result.requests++;
      const got = await fetchNotices(deps, key, params);
      if ("code" in got) { result.errors.push({ search: search.name, code: got.code, message: samErrorText(got.code) }); continue; }
      result.fetched += got.notices.length;
      if (got.total > got.notices.length) result.more = true;
      for (const notice of got.notices) found.push({ search, notice });
    }
    const today = localToday(new Date(now));
    const c = COLLECTIONS.pursuits;
    db.transaction(() => {
      const seen = new Set<string>();
      for (const { search, notice } of found) {
        if (!NOTICE_ID.test(notice.noticeId)) { result.invalid++; continue; }
        if (seen.has(notice.noticeId) || db.prepare("SELECT 1 FROM sam_notices WHERE notice_id = ?").get(notice.noticeId)) { result.duplicates++; seen.add(notice.noticeId); continue; }
        seen.add(notice.noticeId);
        const { input, link } = noticeToPursuit(notice);
        const { values, errors } = cleanInput(c, input, false, db);
        if (Object.keys(errors).length) { result.invalid++; continue; }
        values.created = today; values.closed = "";
        const id = insert(db, c, values, { createdBy: actor.id, history: [{ d: today, by: SYNC_BY, text: `Imported from SAM.gov notice ${notice.noticeId}.` }] });
        db.prepare("UPDATE pursuits SET source = ?, source_id = ?, source_url = ? WHERE id = ?").run(SAM_SOURCE, notice.noticeId, link, id);
        db.prepare("INSERT INTO sam_notices (notice_id, pursuit_id, search_id, title, link, posted_date) VALUES (?, ?, ?, ?, ?, ?)").run(notice.noticeId, id, search.id, values.title, link, notice.postedDate);
        logActivity(db, actor, "create", "pursuit", id, `Imported pursuit "${values.title}" from SAM.gov notice ${notice.noticeId}`, { ...values, source: SAM_SOURCE, sourceId: notice.noticeId, sourceUrl: link });
        result.imported++;
        result.pursuits.push(id);
      }
      const parts = [`${result.imported} new ${result.imported === 1 ? "pursuit" : "pursuits"}`, `${result.duplicates} already imported`,
        result.invalid ? `${result.invalid} skipped as unreadable` : "", result.errors.length ? `${result.errors.length} ${result.errors.length === 1 ? "request" : "requests"} failed` : "",
        result.skippedRequests ? `${result.skippedRequests} ${result.skippedRequests === 1 ? "request" : "requests"} over the limit of ${deps.config.maxRequests}` : ""].filter(Boolean);
      const { pursuits, ok, ...summary } = result;
      logActivity(db, actor, "sam_sync", "integration", "sam", `SAM.gov sync (${trigger}): ${parts.join(", ")}`, { ...summary, errors: result.errors.map(e => ({ search: e.search, code: e.code })) });
    })();
    return result;
  } finally { running.delete(db); }
}

export const SCHEDULED_ACTOR: Actor = { id: null, email: "SAM.gov scheduled sync" };

/** Milliseconds from `now` to the next whole `hourUtc`:00 UTC. */
export function msUntilHourUtc(now: number, hourUtc: number) {
  const d = new Date(now), next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hourUtc);
  return next > now ? next - now : next + 864e5 - now;
}

/** The Node app's daily pull (the Worker uses its cron trigger instead). Does nothing without a key or with SAM_SYNC_HOUR_UTC=off. */
export function startSamSchedule(db: DB, deps: SamDeps, log: (msg: string) => void = () => {}) {
  const hour = deps.config.syncHourUtc;
  if (hour === null || !samConfigured(deps)) return () => {};
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    timer = setTimeout(async () => {
      try {
        const r = await runSamSync(db, deps, SCHEDULED_ACTOR, "scheduled");
        log("ok" in r ? `SAM.gov scheduled sync: ${r.imported} imported, ${r.duplicates} already imported, ${r.errors.length} failed requests.` : `SAM.gov scheduled sync skipped: ${r.error}`);
      } catch { log("SAM.gov scheduled sync failed."); }
      arm();
    }, msUntilHourUtc((deps.now ?? Date.now)(), hour));
    (timer as any).unref?.();
  };
  arm();
  return () => clearTimeout(timer);
}

/** `viewer` sees the last sync they ran themselves; only the account owner sees anyone's, scheduled ones included. */
export function samStatus(db: DB, deps: SamDeps, viewer: { id: number; isOwner?: boolean }) {
  const scope = activityScope(viewer);
  const last = db.prepare(`SELECT at, summary, changes FROM activity_log WHERE action = 'sam_sync' AND ${scope.sql} ORDER BY id DESC LIMIT 1`).get(...scope.args) as any;
  const counts = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(active), 0) active FROM sam_searches").get() as any;
  const imported = (db.prepare("SELECT COUNT(*) n FROM sam_notices").get() as any).n;
  return {
    configured: samConfigured(deps), reason: samConfigured(deps) ? "" : SAM_NOT_CONFIGURED,
    searches: Number(counts.n), activeSearches: Number(counts.active), importedNotices: Number(imported),
    maxRequests: deps.config.maxRequests, pageSize: deps.config.pageSize, maxSearches: MAX_SAM_SEARCHES,
    schedule: deps.config.syncHourUtc === null ? "" : `Once a day at ${String(deps.config.syncHourUtc).padStart(2, "0")}:00 UTC`,
    lastSync: last ? { at: last.at, summary: last.summary, ...(() => { try { const c = JSON.parse(last.changes || "{}"); return { imported: c.imported ?? 0, duplicates: c.duplicates ?? 0, errors: Array.isArray(c.errors) ? c.errors.length : 0, trigger: c.trigger ?? "" }; } catch { return {}; } })() } : null,
    setAsides: SAM_SET_ASIDES.map(([code, label]) => ({ code, label }))
  };
}

export function registerSamRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers, deps: SamDeps) {
  const pre = { preHandler: requireUser };
  const adminOnly = "Only Admins can manage the SAM.gov feed.";
  /** Role first, then whether a key is set. Returns the sent reply, or undefined to continue. */
  const gate = (req: any, reply: FastifyReply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, adminOnly);
    if (!samConfigured(deps)) return reply.code(409).send({ error: SAM_NOT_CONFIGURED, code: "not_configured" });
  };
  const bad = (reply: FastifyReply, fields: Record<string, string>) => reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });

  app.get("/api/integrations/sam/searches", pre, async (req, reply) => gate(req, reply) ?? listSearches(db));

  app.post("/api/integrations/sam/searches", pre, async (req, reply) => {
    const stop = gate(req, reply); if (stop) return stop;
    if (listSearches(db).length >= MAX_SAM_SEARCHES) return reply.code(400).send({ error: `Keep at most ${MAX_SAM_SEARCHES} saved searches.` });
    const { values, errors } = cleanSearch(req.body, false);
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("s");
    db.transaction(() => {
      db.prepare("INSERT INTO sam_searches (id, name, naics, set_aside, keywords, posted_within_days, active, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, values.name, JSON.stringify(values.naics), values.setAside, values.keywords, values.postedWithinDays, values.active ? 1 : 0, req.user!.id);
      logActivity(db, actorOf(req), "create", "sam_search", id, `Added SAM.gov search "${values.name}"`, values);
    })();
    return reply.code(201).send(getSearch(db, id));
  });

  app.put("/api/integrations/sam/searches/:id", pre, async (req, reply) => {
    const stop = gate(req, reply); if (stop) return stop;
    const id = (req.params as any).id;
    const before = getSearch(db, id);
    if (!before) return reply.code(404).send({ error: "Saved search not found." });
    const { values, errors } = cleanSearch(req.body, true);
    if (Object.keys(errors).length) return bad(reply, errors);
    const merged = { ...before, ...values };
    const changes = diff(before, merged, SEARCH_FIELDS);
    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare(`UPDATE sam_searches SET name = ?, naics = ?, set_aside = ?, keywords = ?, posted_within_days = ?, active = ?, updated_at = ${NOW} WHERE id = ?`)
        .run(merged.name, JSON.stringify(merged.naics), merged.setAside, merged.keywords, merged.postedWithinDays, merged.active ? 1 : 0, id);
      logActivity(db, actorOf(req), "edit", "sam_search", id, `Edited SAM.gov search "${merged.name}": ${Object.keys(changes).join(", ")}`, changes);
    })();
    return getSearch(db, id);
  });

  app.delete("/api/integrations/sam/searches/:id", pre, async (req, reply) => {
    const stop = gate(req, reply); if (stop) return stop;
    const id = (req.params as any).id;
    const before = getSearch(db, id);
    if (!before) return reply.code(404).send({ error: "Saved search not found." });
    db.transaction(() => {
      db.prepare("DELETE FROM sam_searches WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "sam_search", id, `Deleted SAM.gov search "${before.name}"`, Object.fromEntries(SEARCH_FIELDS.map(k => [k, (before as any)[k]])));
    })();
    return { ok: true };
  });

  app.post("/api/integrations/sam/sync", pre, async (req, reply) => {
    const stop = gate(req, reply); if (stop) return stop;
    const result = await runSamSync(db, deps, actorOf(req), "manual");
    if ("error" in result) return reply.code(result.status).send({ error: result.error, code: result.status === 409 ? "busy" : undefined });
    return result;
  });
}
