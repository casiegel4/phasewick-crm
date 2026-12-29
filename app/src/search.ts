// Global search across partners, contacts, pursuits, clients, follow-ups, Respond-by, roadmap, client files and activity.
// Shared by app/src/app.ts and the Worker.
// Every group is gated by the same allows() guards as the list pages: records need "read"; activity entries are only the
// user's own, and the whole team's for the account owner alone (activityScope, as on the Dashboard). Sign-in events are never searched.
// Clients and client files are omitted unless CLIENTS_ENABLED / CLIENT_FILES_ENABLED are on, and only visible clients leak through.
// Custom values are searched only for active fields marked Include in search, and never for checkboxes. The result text stays the
// built-in title and subtitle, so a match does not print the custom value.
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import { can, ownPursuitSql, type SessionUser } from "./records.js";
import { activityScope, seesAllActivity } from "./activity.js";
import { followupScope, responseScope, type Helpers } from "./features.js";
import { loadDefs, ownValue, type Entity, type FieldDef } from "./custom.js";
import { canSeeClient, getClientRow, listVisibleClients, siloContacts } from "./clients.js";
import { listRoadmap } from "./roadmap.js";

export const SEARCH_MIN = 2;
export const SEARCH_MAX_CHARS = 80;
export const SEARCH_MAX_TERMS = 5;
export const SEARCH_DEFAULT_LIMIT = 5;
export const SEARCH_MAX_LIMIT = 25;
/** Record groups first, activity always last. Flag-gated types are skipped when their feature is off. */
export const SEARCH_TYPES = ["pursuits", "partners", "contacts", "clients", "followups", "responses", "roadmap", "files", "activity"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchItem { id: string; title: string; sub: string; href: string | null }
export interface SearchGroup { type: SearchType; label: string; total: number; items: SearchItem[]; scope?: "team" | "mine" }
export interface SearchFlags { clientsEnabled?: boolean; clientFilesEnabled?: boolean }

/** Trimmed, whitespace-collapsed query without control characters, cut to SEARCH_MAX_CHARS. */
export const cleanQuery = (raw: unknown) => String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX_CHARS);

interface Spec { label: string; table: string; cols: string[]; primary: string; select: string; where?: string; order: string; map: (r: any) => SearchItem }

const SPECS: Record<"pursuits" | "partners" | "contacts", Spec> = {
  pursuits: {
    label: "Pursuits", table: "pursuits", primary: "title", select: "id, title, agency, stage, solicitation",
    cols: ["title", "agency", "solicitation", "naics", "vehicle", "incumbent", "notes", "office", "psc", "incumbent_contract", "competitors"], order: "title",
    map: r => ({ id: r.id, title: r.title, sub: [r.agency, r.stage].filter(Boolean).join(" · "), href: `#/pursuit/${encodeURIComponent(r.id)}` })
  },
  partners: {
    label: "Partners", table: "partners", primary: "name", select: "id, name, type, uei",
    cols: ["name", "uei", "caps", "vehicles", "notes", "contact_name", "customers", "requested_support", "consortium_owner"], order: "name",
    map: r => ({ id: r.id, title: r.name, sub: [r.type, r.uei].filter(Boolean).join(" · "), href: `#/partner/${encodeURIComponent(r.id)}` })
  },
  contacts: {
    label: "Contacts", table: "contacts", primary: "name", select: "id, name, role, org",
    cols: ["name", "role", "org", "email", "notes"], order: "name",
    map: r => ({ id: r.id, title: r.name, sub: [r.role, r.org].filter(Boolean).join(" · "), href: `#/contact/${encodeURIComponent(r.id)}` })
  }
};

const RECORD_ROUTE: Record<string, string> = {
  pursuit: "pursuit", partner: "partner", contact: "contact",
  client: "clients", followup: "followups", response: "respond", roadmap: "roadmap"
};
const AUTH_ACTIONS = "('login', 'logout', 'failed_login', 'lockout')";

/**
 * One AND-ed clause per term; each term may match any of the columns. Values are bound, never interpolated.
 * instr() rather than LIKE: Durable Object SQLite caps LIKE patterns at 50 bytes, and instr() matches %, _ and \ literally.
 */
function termClause(cols: string[], terms: string[]) {
  const sql = terms.map(() => `(${cols.map(c => `instr(lower(${c}), lower(?)) > 0`).join(" OR ")})`).join(" AND ");
  const args = terms.flatMap(t => cols.map(() => t));
  return { sql, args };
}

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(c => c.name === column);

const tableExists = (db: DB, name: string) =>
  !!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/** True when every term appears in at least one of the haystack strings (case-insensitive, literal). */
function matchesTerms(haystacks: Array<string | null | undefined>, terms: string[]) {
  const texts = haystacks.map(h => String(h || "").toLowerCase());
  return terms.every(t => {
    const needle = t.toLowerCase();
    return texts.some(h => h.includes(needle));
  });
}

/** Text a searchable custom field contributes. Checkboxes are omitted, matching the list-page search box. Option labels are included with the stored value. */
function customTexts(def: FieldDef, value: unknown): string[] {
  if (value == null || value === "") return [];
  if (def.type === "select") {
    const stored = String(value);
    const label = def.options.find(o => o.value === stored)?.label;
    return label && label !== stored ? [label, stored] : [stored];
  }
  if (def.type === "multiselect" && Array.isArray(value)) {
    return value.flatMap(item => {
      if (typeof item !== "string") return [];
      const label = def.options.find(o => o.value === item)?.label;
      return label && label !== item ? [label, item] : [item];
    });
  }
  if (typeof value === "object") return [];
  return [String(value)];
}

/** Record ids whose Include-in-search fields contain `term`. Archived fields and checkboxes are skipped. The table name is one of the fixed record tables. */
function customHitIds(db: DB, entity: Entity, term: string): string[] {
  if (!hasColumn(db, entity, "custom")) return [];
  const defs = loadDefs(db, entity, false).filter(d => d.searchable && d.type !== "checkbox");
  if (!defs.length) return [];
  const needle = term.toLowerCase();
  const hits: string[] = [];
  for (const row of db.prepare(`SELECT id, custom FROM ${entity}`).all() as { id: string; custom: string }[]) {
    let parsed: unknown;
    try { parsed = JSON.parse(row.custom || "{}"); } catch { continue; }
    const texts = defs.flatMap(d => customTexts(d, ownValue(parsed, d.key)));
    if (texts.some(t => t.toLowerCase().includes(needle))) hits.push(row.id);
  }
  return hits;
}

/** Built-in columns, plus a bound id list for each term that hits a searchable custom field. */
function recordWhere(db: DB, table: Entity, cols: string[], terms: string[]) {
  const parts: string[] = [];
  const args: unknown[] = [];
  for (const term of terms) {
    const ids = customHitIds(db, table, term);
    const builtin = `(${cols.map(c => `instr(lower(${c}), lower(?)) > 0`).join(" OR ")})`;
    if (ids.length) {
      parts.push(`(${builtin} OR id IN (${ids.map(() => "?").join(", ")}))`);
      args.push(...cols.map(() => term), ...ids);
    } else {
      parts.push(builtin);
      args.push(...cols.map(() => term));
    }
  }
  return { sql: parts.join(" AND "), args };
}

function searchRecords(db: DB, type: keyof typeof SPECS, q: string, terms: string[], limit: number, u: SessionUser, clientsEnabled: boolean): SearchGroup {
  const s = SPECS[type];
  const { sql, args } = recordWhere(db, s.table as Entity, s.cols, terms);
  const order = `ORDER BY CASE WHEN instr(lower(${s.primary}), lower(?)) = 1 THEN 0 ELSE 1 END, ${s.order} COLLATE NOCASE, id`;
  // Contacts tied to a client the caller cannot see are omitted (same silo as the contacts list). Silo before LIMIT so
  // hidden rows cannot fill the page or inflate total; when clients are off, leave contacts unsiloed like the list.
  if (type === "contacts" && clientsEnabled) {
    const matched = db.prepare(`SELECT ${s.select} FROM ${s.table} WHERE ${sql} ${order}`).all(...args, q) as any[];
    const visible = siloContacts(db, matched, u);
    return { type, label: s.label, total: visible.length, items: visible.slice(0, limit).map(s.map) };
  }
  // A role without viewTeam finds only its own pursuits.
  const own = type === "pursuits" && !can.viewTeam(u) ? ownPursuitSql(u) : null;
  const where = own ? `(${sql}) AND ${own.sql}` : sql, params = own ? [...args, ...own.args] : args;
  const total = (db.prepare(`SELECT COUNT(*) n FROM ${s.table} WHERE ${where}`).get(...params) as { n: number }).n;
  const rows = db.prepare(`SELECT ${s.select} FROM ${s.table} WHERE ${where} ${order} LIMIT ?`).all(...params, q, limit) as any[];
  return { type, label: s.label, total, items: rows.map(s.map) };
}

function searchClients(db: DB, u: SessionUser, q: string, terms: string[], limit: number): SearchGroup {
  const all = listVisibleClients(db, u).filter(c => matchesTerms([c.name, c.description, c.status], terms));
  const ranked = all.slice().sort((a, b) => {
    const aPref = a.name.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1;
    const bPref = b.name.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1;
    return aPref - bPref || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id - b.id;
  });
  return {
    type: "clients", label: "Clients", total: ranked.length,
    items: ranked.slice(0, limit).map(c => ({
      id: String(c.id), title: c.name, sub: [c.status, c.description].filter(Boolean).join(" · ").slice(0, 120),
      href: `#/clients/${encodeURIComponent(String(c.id))}`
    }))
  };
}

function followupHref(r: { pursuit?: string; partner?: string; contact?: string; id: string }) {
  if (r.pursuit) return `#/pursuit/${encodeURIComponent(r.pursuit)}`;
  if (r.partner) return `#/partner/${encodeURIComponent(r.partner)}`;
  if (r.contact) return `#/contact/${encodeURIComponent(r.contact)}`;
  return "#/followups";
}

function searchFollowups(db: DB, u: SessionUser, q: string, terms: string[], limit: number): SearchGroup {
  const match = termClause(["f.text", "f.notes", "f.type"], terms), scope = followupScope(db, u);
  const sql = `${scope.sql} AND ${match.sql}`, args = [...scope.args, ...match.args];
  const total = (db.prepare(`SELECT COUNT(*) n FROM followups f WHERE ${sql}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT id, text, type, due, partner, contact, pursuit, done FROM followups f WHERE ${sql}
    ORDER BY CASE WHEN instr(lower(text), lower(?)) = 1 THEN 0 ELSE 1 END, due, id LIMIT ?`).all(...args, q, limit) as any[];
  return {
    type: "followups", label: "Follow-ups", total,
    items: rows.map(r => ({
      id: r.id, title: r.text, sub: [r.type, r.due, r.done ? "Done" : "Open"].filter(Boolean).join(" · "),
      href: followupHref(r)
    }))
  };
}

function searchResponses(db: DB, u: SessionUser, q: string, terms: string[], limit: number): SearchGroup {
  const match = termClause(["r.title", "r.org", "r.kind", "r.status"], terms), scope = responseScope(db, u);
  const sql = `${scope.sql} AND ${match.sql}`, args = [...scope.args, ...match.args];
  const total = (db.prepare(`SELECT COUNT(*) n FROM responses r WHERE ${sql}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT id, title, org, kind, status, due FROM responses r WHERE ${sql}
    ORDER BY CASE WHEN instr(lower(title), lower(?)) = 1 THEN 0 ELSE 1 END, due, id LIMIT ?`).all(...args, q, limit) as any[];
  return {
    type: "responses", label: "Respond-by", total,
    items: rows.map(r => ({
      id: r.id, title: r.title, sub: [r.kind, r.org, r.status].filter(Boolean).join(" · "),
      href: "#/respond"
    }))
  };
}

function searchRoadmap(db: DB, u: SessionUser, q: string, terms: string[], limit: number): SearchGroup {
  if (!tableExists(db, "roadmap_items")) return { type: "roadmap", label: "Roadmap", total: 0, items: [] };
  const all = [
    ...listRoadmap(db, { scope: "company", user: u }),
    ...listRoadmap(db, { scope: "mine", user: u, userId: u.id })
  ].filter(r => matchesTerms([r.platform, r.cocom, r.status, r.notes, r.pursuitTitle], terms));
  const ranked = all.slice().sort((a, b) => {
    const aPref = a.platform.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1;
    const bPref = b.platform.toLowerCase().startsWith(q.toLowerCase()) ? 0 : 1;
    return aPref - bPref || a.platform.localeCompare(b.platform, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);
  });
  return {
    type: "roadmap", label: "Roadmap", total: ranked.length,
    items: ranked.slice(0, limit).map(r => ({
      id: r.id, title: r.platform, sub: [r.cocom, r.status, r.scope === "mine" ? "Personal" : "Company"].filter(Boolean).join(" · "),
      href: "#/roadmap"
    }))
  };
}

function searchFiles(db: DB, u: SessionUser, q: string, terms: string[], limit: number): SearchGroup {
  if (!tableExists(db, "client_files")) return { type: "files", label: "Files", total: 0, items: [] };
  const visible = listVisibleClients(db, u);
  if (!visible.length) return { type: "files", label: "Files", total: 0, items: [] };
  const byId = new Map(visible.map(c => [c.id, c.name]));
  const ids = [...byId.keys()];
  const { sql, args } = termClause(["filename"], terms);
  const inList = ids.map(() => "?").join(", ");
  const where = `status = 'ready' AND client_id IN (${inList}) AND ${sql}`;
  const allArgs = [...ids, ...args];
  const total = (db.prepare(`SELECT COUNT(*) n FROM client_files WHERE ${where}`).get(...allArgs) as { n: number }).n;
  const rows = db.prepare(`SELECT id, client_id, filename FROM client_files WHERE ${where}
    ORDER BY CASE WHEN instr(lower(filename), lower(?)) = 1 THEN 0 ELSE 1 END, filename COLLATE NOCASE, id LIMIT ?`).all(...allArgs, q, limit) as Array<{ id: string; client_id: number; filename: string }>;
  return {
    type: "files", label: "Files", total,
    items: rows.map(r => ({
      id: r.id, title: r.filename, sub: byId.get(r.client_id) || "",
      href: `#/clients/${encodeURIComponent(String(r.client_id))}`
    }))
  };
}

/** Replace "client #N" with the client name when the viewer may see that client. Leaves the raw id when unknown or hidden. */
export function resolveClientRefs(db: DB, summary: string, u: SessionUser, clientsEnabled: boolean): string {
  if (!clientsEnabled || !summary || !tableExists(db, "clients")) return summary;
  return summary.replace(/\bclient #(\d+)\b/gi, (full, raw: string) => {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) return full;
    const row = getClientRow(db, id);
    if (!row || !canSeeClient(db, u, row)) return full;
    return `client "${row.name}"`;
  });
}

function activityHref(entity: string, entityId: string, log: boolean): string | null {
  if (entity === "client" && entityId) return `#/clients/${encodeURIComponent(entityId)}`;
  if (entity === "followup") return "#/followups";
  if (entity === "response") return "#/respond";
  if (entity === "roadmap") return "#/roadmap";
  if (RECORD_ROUTE[entity] && entityId && (entity === "pursuit" || entity === "partner" || entity === "contact")) {
    return `#/${RECORD_ROUTE[entity]}/${encodeURIComponent(entityId)}`;
  }
  return log ? "#/activity" : null;
}

function searchActivity(db: DB, u: SessionUser, terms: string[], limit: number, clientsEnabled: boolean): SearchGroup {
  const team = seesAllActivity(u), scope = activityScope(u), log = can.viewActivity(u);
  const { sql, args } = termClause(team ? ["summary", "user_email"] : ["summary"], terms);
  const where = `action NOT IN ${AUTH_ACTIONS} AND ${scope.sql} AND ${sql}`;
  const all = [...scope.args, ...args];
  const total = (db.prepare(`SELECT COUNT(*) n FROM activity_log WHERE ${where}`).get(...all) as { n: number }).n;
  const rows = db.prepare(`SELECT id, at, user_email, action, entity, entity_id, summary FROM activity_log WHERE ${where} ORDER BY id DESC LIMIT ?`).all(...all, limit) as any[];
  return {
    type: "activity", label: "Activity", total, scope: team ? "team" : "mine",
    items: rows.map(r => ({
      id: String(r.id),
      title: resolveClientRefs(db, String(r.summary || ""), u, clientsEnabled),
      sub: [team ? r.user_email : "", String(r.at || "").slice(0, 10)].filter(Boolean).join(" · "),
      href: activityHref(r.entity, r.entity_id, log)
    }))
  };
}

/** Grouped results for `u`. Types the role cannot read, and flag-gated types when off, are left out entirely. */
export function search(db: DB, u: SessionUser, rawQ: unknown, opts: { limit?: unknown; type?: unknown } & SearchFlags = {}) {
  const q = cleanQuery(rawQ);
  const limit = Math.min(Math.max(Math.trunc(Number(opts.limit)) || SEARCH_DEFAULT_LIMIT, 1), SEARCH_MAX_LIMIT);
  const only = SEARCH_TYPES.includes(opts.type as SearchType) ? (opts.type as SearchType) : null;
  const clientsOn = !!opts.clientsEnabled;
  const filesOn = clientsOn && !!opts.clientFilesEnabled;
  if (q.length < SEARCH_MIN) return { q, limit, groups: [] as SearchGroup[] };
  const terms = q.split(" ").slice(0, SEARCH_MAX_TERMS);
  const groups: SearchGroup[] = [];
  for (const type of SEARCH_TYPES) {
    if (only && only !== type) continue;
    if (type === "activity") {
      groups.push(searchActivity(db, u, terms, limit, clientsOn));
      continue;
    }
    if (!can.read(u)) continue;
    if (type === "clients") {
      if (clientsOn) groups.push(searchClients(db, u, q, terms, limit));
      continue;
    }
    if (type === "files") {
      if (filesOn) groups.push(searchFiles(db, u, q, terms, limit));
      continue;
    }
    if (type === "followups") { groups.push(searchFollowups(db, u, q, terms, limit)); continue; }
    if (type === "responses") { groups.push(searchResponses(db, u, q, terms, limit)); continue; }
    if (type === "roadmap") { groups.push(searchRoadmap(db, u, q, terms, limit)); continue; }
    groups.push(searchRecords(db, type, q, terms, limit, u, clientsOn));
  }
  return { q, limit, groups };
}

export function registerSearchRoutes(app: FastifyInstance, db: DB, h: Pick<Helpers, "requireUser" | "deny">, flags: SearchFlags = {}) {
  app.get("/api/search", { preHandler: h.requireUser }, async (req, reply) => {
    if (!can.read(req.user!)) return h.deny(reply, "Your role cannot search records.");
    const q = req.query as Record<string, unknown>;
    if (q.type !== undefined && !SEARCH_TYPES.includes(q.type as SearchType)) return reply.code(400).send({ error: "Unknown search type." });
    return search(db, req.user!, q.q, {
      limit: q.limit, type: q.type,
      clientsEnabled: flags.clientsEnabled, clientFilesEnabled: flags.clientFilesEnabled
    });
  });
}
