// Per-user saved searches and watchlists. Strict user_id isolation; Viewers may manage their own (personal prefs, not records).
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import { logActivity } from "./activity.js";
import { newId } from "./records.js";
import type { Helpers } from "./features.js";

export const SAVED_ENTITIES = ["pursuits", "partners", "contacts", "followups", "responses"] as const;
export type SavedEntity = (typeof SAVED_ENTITIES)[number];
const MAX_NAME = 80;
const MAX_IDS = 2000;

export interface SavedSearch {
  id: string;
  entity: SavedEntity;
  name: string;
  filters: Record<string, unknown>;
  isWatchlist: boolean;
  lastSeenIds: string[];
  createdAt: string;
  updatedAt: string;
}

const isEntity = (v: unknown): v is SavedEntity => typeof v === "string" && (SAVED_ENTITIES as readonly string[]).includes(v);

function parseJsonObject(raw: unknown, field: string): { value?: Record<string, unknown>; error?: string } {
  if (raw == null || raw === "") return { value: {} };
  if (typeof raw === "object" && !Array.isArray(raw)) return { value: raw as Record<string, unknown> };
  if (typeof raw !== "string") return { error: `${field} must be a JSON object.` };
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: `${field} must be a JSON object.` };
    return { value: v };
  } catch {
    return { error: `${field} must be valid JSON.` };
  }
}

function parseIdList(raw: unknown): { value?: string[]; error?: string } {
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try { arr = JSON.parse(raw); } catch { return { error: "ids must be a JSON array of strings." }; }
  }
  if (!Array.isArray(arr)) return { error: "ids must be a JSON array of strings." };
  if (arr.length > MAX_IDS) return { error: `Keep at most ${MAX_IDS} ids.` };
  const out: string[] = [];
  for (const x of arr) {
    if (typeof x !== "string" || !x || x.length > 64) return { error: "Each id must be a short string." };
    out.push(x);
  }
  return { value: out };
}

export function fromSavedRow(row: any): SavedSearch {
  let filters: Record<string, unknown> = {};
  let lastSeenIds: string[] = [];
  try { filters = JSON.parse(row.filters || "{}"); } catch { filters = {}; }
  try { lastSeenIds = JSON.parse(row.last_seen_ids || "[]"); } catch { lastSeenIds = []; }
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) filters = {};
  if (!Array.isArray(lastSeenIds)) lastSeenIds = [];
  return {
    id: row.id, entity: row.entity, name: row.name, filters, isWatchlist: !!row.is_watchlist,
    lastSeenIds: lastSeenIds.filter((x: unknown) => typeof x === "string"),
    createdAt: row.created_at, updatedAt: row.updated_at
  };
}

export function listSavedSearches(db: DB, userId: number): SavedSearch[] {
  return (db.prepare("SELECT * FROM saved_searches WHERE user_id = ? ORDER BY name COLLATE NOCASE, id").all(userId) as any[]).map(fromSavedRow);
}

export function getSavedSearch(db: DB, userId: number, id: string): SavedSearch | null {
  const row = db.prepare("SELECT * FROM saved_searches WHERE id = ? AND user_id = ?").get(id, userId);
  return row ? fromSavedRow(row) : null;
}

function cleanWrite(body: any, partial: boolean): { values: Partial<SavedSearch> & { filtersJson?: string; lastSeenJson?: string }; errors: Record<string, string> } {
  const src = body && typeof body === "object" ? body : {};
  const values: any = {}, errors: Record<string, string> = {};
  if (!partial || "name" in src) {
    const name = String(src.name ?? "").trim();
    if (!name) errors.name = "Required.";
    else if (name.length > MAX_NAME) errors.name = `Keep it under ${MAX_NAME} characters.`;
    else values.name = name;
  }
  if (!partial || "entity" in src) {
    if (!isEntity(src.entity)) errors.entity = `Must be one of: ${SAVED_ENTITIES.join(", ")}.`;
    else values.entity = src.entity;
  }
  if (!partial || "filters" in src) {
    const f = parseJsonObject(src.filters, "filters");
    if (f.error) errors.filters = f.error;
    else { values.filters = f.value!; values.filtersJson = JSON.stringify(f.value); }
  }
  if ("isWatchlist" in src) {
    const w = src.isWatchlist;
    if (w !== true && w !== false && w !== 0 && w !== 1) errors.isWatchlist = "Must be true or false.";
    else values.isWatchlist = !!w;
  } else if (!partial) {
    values.isWatchlist = false;
  }
  return { values, errors };
}

const summary = (s: { name?: string; entity?: string; isWatchlist?: boolean }) =>
  ({ name: s.name, entity: s.entity, isWatchlist: !!s.isWatchlist });

export function registerSavedSearchRoutes(app: FastifyInstance, db: DB, { requireUser, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, fields: Record<string, string>) =>
    reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });

  app.get("/api/saved-searches", pre, async req => listSavedSearches(db, req.user!.id));

  app.post("/api/saved-searches", pre, async (req, reply) => {
    const { values, errors } = cleanWrite(req.body, false);
    if (!("filters" in values)) { values.filters = {}; values.filtersJson = "{}"; }
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("ss");
    db.transaction(() => {
      db.prepare(`INSERT INTO saved_searches (id, user_id, entity, name, filters, is_watchlist, last_seen_ids)
        VALUES (?, ?, ?, ?, ?, ?, '[]')`).run(id, req.user!.id, values.entity, values.name, values.filtersJson, values.isWatchlist ? 1 : 0);
      logActivity(db, actorOf(req), "create", "saved_search", id, `Saved search "${values.name}" (${values.entity})`, summary(values as SavedSearch));
    })();
    return reply.code(201).send(getSavedSearch(db, req.user!.id, id));
  });

  app.put("/api/saved-searches/:id", pre, async (req, reply) => {
    const id = String((req.params as any).id || "");
    const before = getSavedSearch(db, req.user!.id, id);
    if (!before) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanWrite(req.body, true);
    if (Object.keys(errors).length) return bad(reply, errors);
    if (!Object.keys(values).length) return before;
    // Entity is fixed after create so list pages stay consistent.
    if ("entity" in values && values.entity !== before.entity) return bad(reply, { entity: "Entity cannot change." });
    const name = values.name ?? before.name;
    const filtersJson = values.filtersJson ?? JSON.stringify(before.filters);
    const isWatchlist = "isWatchlist" in values ? !!values.isWatchlist : before.isWatchlist;
    db.transaction(() => {
      db.prepare(`UPDATE saved_searches SET name = ?, filters = ?, is_watchlist = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND user_id = ?`)
        .run(name, filtersJson, isWatchlist ? 1 : 0, id, req.user!.id);
      logActivity(db, actorOf(req), "edit", "saved_search", id, `Updated saved search "${name}"`, summary({ name, entity: before.entity, isWatchlist }));
    })();
    return getSavedSearch(db, req.user!.id, id);
  });

  app.delete("/api/saved-searches/:id", pre, async (req, reply) => {
    const id = String((req.params as any).id || "");
    const before = getSavedSearch(db, req.user!.id, id);
    if (!before) return reply.code(404).send({ error: "Not found." });
    db.transaction(() => {
      db.prepare("DELETE FROM saved_searches WHERE id = ? AND user_id = ?").run(id, req.user!.id);
      logActivity(db, actorOf(req), "delete", "saved_search", id, `Deleted saved search "${before.name}"`, summary(before));
    })();
    return { ok: true };
  });

  app.post("/api/saved-searches/:id/viewed", pre, async (req, reply) => {
    const id = String((req.params as any).id || "");
    const before = getSavedSearch(db, req.user!.id, id);
    if (!before) return reply.code(404).send({ error: "Not found." });
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as any;
    const parsed = parseIdList(body.ids ?? body.lastSeenIds);
    if (parsed.error) return bad(reply, { ids: parsed.error });
    const ids = parsed.value!;
    db.prepare(`UPDATE saved_searches SET last_seen_ids = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND user_id = ?`)
      .run(JSON.stringify(ids), id, req.user!.id);
    return getSavedSearch(db, req.user!.id, id);
  });
}
