// Clients, per-client pipelines, team-wide board ordering, All Clients report, and per-user layouts.
// Gated behind CLIENTS_ENABLED (Config.clientsEnabled). Shared by app/src/app.ts and worker/src/app.ts.
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import { logActivity, activityScope, seesAllActivity } from "./activity.js";
import {
  COLLECTIONS, applyRecordEdit, can, canSeePursuit, seesPursuit, getOne, isOwnRecordsOnly, ownPursuitSql, list,
  type SessionUser
} from "./records.js";
import {
  OPEN_STAGES, STAGES, computeTargetDollars, stageSet, valuation
} from "./pipeline.js";
import { withScores } from "./scoring.js";
import { withAiSuggestions } from "./ai-score.js";
import { toCsv } from "./csv.js";
import { buildSheetsXlsx } from "./export-writers.js";
import { listFollowups, type Helpers } from "./features.js";

export const CLIENT_STATUSES = ["Active", "Inactive", "Archived"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export const LAYOUT_KINDS = ["dashboard", "respond", "pipeline", "client-report"] as const;
export type LayoutKind = (typeof LAYOUT_KINDS)[number];
export const MAX_LAYOUT_BYTES = 16 * 1024;
const MAX_LAYOUT_ITEMS = 200;
const MAX_LAYOUT_ID_LEN = 64;
const ALLOWED_LAYOUT_KEYS = new Set(["order", "hidden", "widths", "groupBy", "clientFilter"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface ClientReportColumn {
  key: string;
  label: string;
}

/** Single exported source of truth for the All Clients report columns (JSON, CSV, XLSX). */
export const CLIENT_REPORT_COLUMNS: readonly ClientReportColumn[] = [
  { key: "client", label: "Client" },
  { key: "title", label: "Opportunity" },
  { key: "agency", label: "Agency/Customer" },
  { key: "stage", label: "Stage" },
  { key: "due", label: "Next deadline" },
  { key: "tcv", label: "TCV" },
  { key: "targetPct", label: "Target %" },
  { key: "targetDollars", label: "Target $" },
  { key: "owner", label: "Owner" },
  { key: "nextStep", label: "Next step" },
  { key: "updatedAt", label: "Last updated" }
];

/** The All Clients report columns. */
export const clientReportColumns = (): readonly ClientReportColumn[] => CLIENT_REPORT_COLUMNS;

export interface ClientRow {
  id: number;
  name: string;
  description: string;
  status: string;
  owner_user_id: number | null;
  created_by: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ClientStage {
  id: number;
  client_id: number;
  name: string;
  maps_to: string;
  position: number;
  color: string | null;
}

export interface ClientRollups {
  pursuitCount: number;
  openCount: number;
  tcvSum: number;
  targetSum: number;
  byStage: Record<string, number>;
  nextDue: string | null;
}

export interface LayoutData {
  order?: string[];
  hidden?: string[];
  widths?: Record<string, number>;
  groupBy?: string;
  clientFilter?: number | null;
}

const today = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;
const isPlainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const parsePositiveInt = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
};

// ---------- pure helpers ----------

export function validateLayoutKind(kind: unknown): kind is LayoutKind {
  return typeof kind === "string" && (LAYOUT_KINDS as readonly string[]).includes(kind);
}

/** Validates layout_json (either parsed object or JSON string). Max 16 KB, only known keys. */
export function validateLayoutJson(raw: unknown): { value: LayoutData; json: string } | { error: string } {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    if (new TextEncoder().encode(raw).length > MAX_LAYOUT_BYTES) return { error: "Layout exceeds 16 KB limit." };
    try { obj = JSON.parse(raw); } catch { return { error: "Layout must be valid JSON." }; }
  }
  if (!isPlainObj(obj)) return { error: "Layout must be a JSON object." };

  const out: LayoutData = Object.create(null);
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_LAYOUT_KEYS.has(key)) {
      return { error: `Unknown layout key: ${key.slice(0, 40)}.` };
    }
    const v = obj[key];
    if (key === "order" || key === "hidden") {
      if (!Array.isArray(v)) return { error: `${key} must be an array of short id strings.` };
      if (v.length > MAX_LAYOUT_ITEMS) return { error: `${key} cannot have more than ${MAX_LAYOUT_ITEMS} items.` };
      const arr: string[] = [];
      for (const item of v) {
        if (typeof item !== "string" || !item.trim() || item.length > MAX_LAYOUT_ID_LEN) {
          return { error: `Each entry in ${key} must be a non-empty string up to ${MAX_LAYOUT_ID_LEN} characters.` };
        }
        arr.push(item);
      }
      out[key] = arr;
    } else if (key === "widths") {
      if (!isPlainObj(v)) return { error: "widths must be an object mapping ids to integers 1..12." };
      const wKeys = Object.keys(v);
      if (wKeys.length > MAX_LAYOUT_ITEMS) return { error: `widths cannot have more than ${MAX_LAYOUT_ITEMS} entries.` };
      const widths: Record<string, number> = Object.create(null);
      for (const wk of wKeys) {
        if (FORBIDDEN_KEYS.has(wk) || !wk.trim() || wk.length > MAX_LAYOUT_ID_LEN) {
          return { error: "Invalid width key." };
        }
        const wv = v[wk];
        if (typeof wv !== "number" || !Number.isInteger(wv) || wv < 1 || wv > 12) {
          return { error: "Each width must be an integer from 1 to 12." };
        }
        widths[wk] = wv;
      }
      out.widths = widths;
    } else if (key === "groupBy") {
      if (typeof v !== "string" || v.length > MAX_LAYOUT_ID_LEN) {
        return { error: "groupBy must be a short string." };
      }
      out.groupBy = v;
    } else if (key === "clientFilter") {
      if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v <= 0)) {
        return { error: "clientFilter must be a positive integer or null." };
      }
      out.clientFilter = v;
    }
  }

  const json = JSON.stringify(out);
  if (new TextEncoder().encode(json).length > MAX_LAYOUT_BYTES) {
    return { error: "Layout exceeds 16 KB limit." };
  }
  return { value: out, json };
}

export function parseBoardScope(scope: unknown): { kind: "main" } | { kind: "client"; clientId: number } | null {
  if (typeof scope !== "string") return null;
  const s = scope.trim();
  if (s === "main") return { kind: "main" };
  const m = /^client:(\d+)$/.exec(s);
  if (!m) return null;
  const clientId = parsePositiveInt(m[1]);
  return clientId ? { kind: "client", clientId } : null;
}

/**
 * Resolves which client stage column a pursuit belongs to on a client board:
 * 1) stage with id === pursuit.client_stage_id if that stage maps_to pursuit.stage
 * 2) first client stage whose maps_to === pursuit.stage
 * 3) null ("Unmapped" column)
 */
export function resolveClientColumn(
  pursuit: { stage: string; client_stage_id?: number | null },
  stages: ClientStage[]
): ClientStage | null {
  if (pursuit.client_stage_id != null) {
    const direct = stages.find(s => s.id === pursuit.client_stage_id);
    if (direct && direct.maps_to === pursuit.stage) return direct;
  }
  return stages.find(s => s.maps_to === pursuit.stage) ?? null;
}

export function computeClientRollups(pursuits: any[]): ClientRollups {
  const byStage: Record<string, number> = Object.create(null);
  let openCount = 0;
  let tcvSum = 0;
  let targetSum = 0;
  let nextDue: string | null = null;

  for (const p of pursuits) {
    const st = String(p.stage || "");
    if (st) byStage[st] = (byStage[st] || 0) + 1;
    const isOpen = OPEN_STAGES.includes(st);
    if (isOpen) {
      openCount++;
      const due = String(p.due || "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(due) && (!nextDue || due < nextDue)) nextDue = due;
    }
    const v = valuation(p);
    if (!v.placeholder) tcvSum += v.value;
    targetSum += computeTargetDollars(p);
  }
  return {
    pursuitCount: pursuits.length,
    openCount,
    tcvSum: round2(tcvSum),
    targetSum: round2(targetSum),
    byStage,
    nextDue
  };
}

/**
 * Computes a fractional position for `movedId` within a column's current order,
 * seeding positions for cards that do not yet have one when needed.
 */
export function computeFractionalPosition(
  columnIds: string[],
  existingPos: Map<string, number>,
  movedId: string,
  beforeId?: string | null,
  afterId?: string | null
): { position: number; seeded: Array<[string, number]> } {
  const others = columnIds.filter(id => id !== movedId);
  const seeded: Array<[string, number]> = [];
  const pos = new Map<string, number>();

  // Assign concrete positions to all other cards in order if any lacks a position
  let last = 0;
  for (const id of others) {
    const p = existingPos.get(id);
    if (p !== undefined && Number.isFinite(p) && p > last) {
      pos.set(id, p);
      last = p;
    } else if (p !== undefined && Number.isFinite(p) && pos.size === 0) {
      pos.set(id, p);
      last = p;
    } else {
      last = last + 1000;
      pos.set(id, last);
      seeded.push([id, last]);
    }
  }

  const getP = (id: string | null | undefined) => (id && pos.has(id) ? pos.get(id)! : null);
  const beforeP = getP(beforeId);
  const afterP = getP(afterId);

  if (afterP !== null && beforeP !== null) {
    return { position: (afterP + beforeP) / 2, seeded };
  }
  if (beforeP !== null) {
    const idx = others.indexOf(beforeId!);
    const prevP = idx > 0 ? pos.get(others[idx - 1])! : null;
    return { position: prevP !== null ? (prevP + beforeP) / 2 : beforeP - 1000, seeded };
  }
  if (afterP !== null) {
    const idx = others.indexOf(afterId!);
    const nextP = idx >= 0 && idx < others.length - 1 ? pos.get(others[idx + 1])! : null;
    return { position: nextP !== null ? (afterP + nextP) / 2 : afterP + 1000, seeded };
  }
  if (others.length === 0) return { position: 1000, seeded };
  return { position: pos.get(others[others.length - 1])! + 1000, seeded };
}

// ---------- authorization & DB helpers ----------

const ownsClient = (u: SessionUser, c: { owner_user_id?: number | null; created_by?: number | null }) =>
  c.owner_user_id === u.id || c.created_by === u.id;

export function canEditClient(u: SessionUser, c: { owner_user_id?: number | null; created_by?: number | null }): boolean {
  if (!isOwnRecordsOnly(u)) return can.edit(u, { createdBy: u.id });
  return can.edit(u, { createdBy: ownsClient(u, c) ? u.id : -1 });
}

export function canDeleteClient(u: SessionUser, c: { owner_user_id?: number | null; created_by?: number | null }): boolean {
  if (!isOwnRecordsOnly(u)) return can.delete(u, { createdBy: u.id });
  return can.delete(u, { createdBy: ownsClient(u, c) ? u.id : -1 });
}

export function canSeeClient(db: DB, u: SessionUser, c: { id: number; owner_user_id?: number | null; created_by?: number | null }): boolean {
  if (!can.read(u)) return false;
  if (!isOwnRecordsOnly(u)) return true;
  if (ownsClient(u, c)) return true;
  const own = ownPursuitSql(u);
  const hit = db.prepare(`SELECT 1 FROM pursuits WHERE client_id = ? AND ${own.sql} LIMIT 1`).get(c.id, ...own.args);
  return !!hit;
}

export function getClientRow(db: DB, id: number): ClientRow | null {
  const row = db.prepare("SELECT * FROM clients WHERE id = ?").get(id) as ClientRow | undefined;
  return row ?? null;
}

export function listClientStages(db: DB, clientId: number): ClientStage[] {
  return db.prepare("SELECT * FROM client_stages WHERE client_id = ? ORDER BY position ASC, id ASC").all(clientId) as ClientStage[];
}

export function listVisibleClients(db: DB, u: SessionUser): ClientRow[] {
  if (!can.read(u)) return [];
  const all = db.prepare("SELECT * FROM clients ORDER BY sort_order ASC, name COLLATE NOCASE ASC, id ASC").all() as ClientRow[];
  if (!isOwnRecordsOnly(u)) return all;
  const own = ownPursuitSql(u);
  const ownedPursuitClients = new Set(
    (db.prepare(`SELECT DISTINCT client_id FROM pursuits WHERE ${own.sql} AND client_id IS NOT NULL`).all(...own.args) as { client_id: number }[])
      .map(r => r.client_id)
  );
  return all.filter(c => ownsClient(u, c) || ownedPursuitClients.has(c.id));
}

export function listVisibleClientsMinimal(db: DB, u: SessionUser): Array<{ id: number; name: string }> {
  return listVisibleClients(db, u).map(c => ({ id: c.id, name: c.name }));
}

/** Attaches client_id, client_name, and client_stage_id to pursuit objects when CLIENTS_ENABLED is true. */
export function enrichPursuitsWithClient(db: DB, pursuits: any[], user?: SessionUser | null): any[] {
  if (!pursuits.length) return pursuits;
  const metaRows = db.prepare("SELECT id, client_id, client_stage_id FROM pursuits").all() as Array<{ id: string; client_id: number | null; client_stage_id: number | null }>;
  const metaMap = new Map(metaRows.map(r => [r.id, r]));
  const visibleClients = user ? listVisibleClients(db, user) : (db.prepare("SELECT id, name FROM clients").all() as Array<{ id: number; name: string }>);
  const nameMap = new Map(visibleClients.map(c => [c.id, c.name]));

  return pursuits.map(p => {
    const m = metaMap.get(p.id);
    const cid = m?.client_id ?? null;
    const visibleName = cid !== null && nameMap.has(cid) ? nameMap.get(cid)! : null;
    return {
      ...p,
      client_id: cid !== null && (!user || nameMap.has(cid)) ? cid : null,
      client_name: visibleName,
      client_stage_id: cid !== null && (!user || nameMap.has(cid)) ? (m?.client_stage_id ?? null) : null
    };
  });
}

/**
 * Attaches client_id and client_name to contact objects when CLIENTS_ENABLED is true, and silos: a contact tied to a
 * client the caller cannot see is left out of the returned array entirely (never nulled, unlike a pursuit's client_id).
 * A contact with no client is always kept, so it stays on the global Contacts page for everyone who sees it today.
 */
export function enrichContactsWithClient<T extends { id: string }>(db: DB, contacts: T[], user?: SessionUser | null): Array<T & { client_id: number | null; client_name: string | null }> {
  if (!contacts.length) return contacts as Array<T & { client_id: number | null; client_name: string | null }>;
  const metaRows = db.prepare("SELECT id, client_id FROM contacts").all() as Array<{ id: string; client_id: number | null }>;
  const metaMap = new Map(metaRows.map(r => [r.id, r.client_id]));
  const visibleClients = user ? listVisibleClients(db, user) : (db.prepare("SELECT id, name FROM clients").all() as Array<{ id: number; name: string }>);
  const nameMap = new Map(visibleClients.map(c => [c.id, c.name]));
  const out: Array<T & { client_id: number | null; client_name: string | null }> = [];
  for (const c of contacts) {
    const cid = metaMap.get(c.id) ?? null;
    if (cid !== null && !nameMap.has(cid)) continue; // tied to a client the caller cannot see: omit (silo)
    out.push({ ...c, client_id: cid, client_name: cid !== null ? nameMap.get(cid)! : null });
  }
  return out;
}

/** Same silo as enrichContactsWithClient, but returns the original objects unchanged (no client keys), e.g. for CSV export. */
export function siloContacts<T extends { id: string }>(db: DB, contacts: T[], user: SessionUser): T[] {
  const keep = new Set(enrichContactsWithClient(db, contacts, user).map(c => c.id));
  return contacts.filter(c => keep.has(c.id));
}

/** Contact client_id: null or "" clears the link; otherwise it must be a JSON number (a positive integer), never a digit string. */
export function validateContactClientId(db: DB, user: SessionUser, raw: unknown): ReturnType<typeof validatePursuitClientId> {
  if (raw === null || raw === "") return { ok: true, clientId: null };
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) return { ok: false, status: 400, error: "Invalid client_id." };
  return validatePursuitClientId(db, user, raw);
}

/** Validates an optional client_id on pursuit create/update when CLIENTS_ENABLED is true. */
export function validatePursuitClientId(db: DB, user: SessionUser, raw: unknown): { ok: true; clientId: number | null } | { ok: false; status: 400 | 404; error: string } {
  if (raw === null || raw === "") return { ok: true, clientId: null };
  const id = parsePositiveInt(raw);
  if (!id) return { ok: false, status: 400, error: "Invalid client_id." };
  const client = getClientRow(db, id);
  if (!client || !canSeeClient(db, user, client)) return { ok: false, status: 404, error: "Client not found." };
  return { ok: true, clientId: id };
}

function visiblePursuitsEnriched(db: DB, user: SessionUser): any[] {
  const all = list(db, COLLECTIONS.pursuits).filter(p => canSeePursuit(user, p));
  return enrichPursuitsWithClient(db, withAiSuggestions(db, withScores(db, all)), user);
}

// ---------- All Clients Report ----------

export interface ClientReportRow {
  pursuitId: string;
  clientId: number | null;
  client: string;
  title: string;
  stage: string;
  due: string;
  tcv: number;
  targetPct: string;
  targetDollars: number;
  owner: string;
  nextStep: string;
  agency?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface ClientReportGroup {
  clientId: number | null;
  clientName: string;
  rows: ClientReportRow[];
  subtotal: { count: number; tcv: number; targetDollars: number };
}

export interface ClientReport {
  columns: readonly ClientReportColumn[];
  groups: ClientReportGroup[];
  stageMatrix: {
    stages: string[];
    rows: Array<{ clientId: number | null; clientName: string; counts: Record<string, number>; total: number }>;
  };
  grandTotal: { count: number; tcv: number; targetDollars: number };
}

export function buildAllClientsReport(
  db: DB,
  user: SessionUser
): ClientReport {
  const clients = listVisibleClients(db, user);
  const pursuits = visiblePursuitsEnriched(db, user);
  const teamMap = new Map(
    (db.prepare("SELECT id, name FROM team").all() as Array<{ id: string; name: string }>).map(t => [t.id, t.name])
  );
  // Next open follow-up per pursuit (earliest due date)
  const nextStepMap = new Map<string, { text: string; due: string }>();
  const fuRows = db.prepare("SELECT pursuit, text, due FROM followups WHERE done = 0 AND COALESCE(pursuit, '') != '' ORDER BY due ASC, id ASC").all() as Array<{ pursuit: string; text: string; due: string }>;
  for (const fu of fuRows) {
    if (!nextStepMap.has(fu.pursuit)) nextStepMap.set(fu.pursuit, { text: fu.text, due: fu.due || "" });
  }

  const toRow = (p: any, clientName: string, clientId: number | null): ClientReportRow => {
    const v = valuation(p);
    const tcv = v.placeholder ? 0 : round2(v.value);
    const targetDollars = round2(computeTargetDollars(p));
    const owner = teamMap.get(String(p.owner || "")) || String(p.owner || "");
    const nextFu = nextStepMap.get(p.id);
    return {
      pursuitId: p.id,
      clientId,
      client: clientName,
      title: String(p.title ?? ""),
      agency: String(p.agency || ""),
      stage: String(p.stage ?? ""),
      due: String(p.due ?? ""),
      tcv,
      targetPct: String(p.targetPct ?? ""),
      targetDollars,
      owner,
      nextStep: nextFu?.text || "",
      updatedAt: String(p.updatedAt ?? "")
    };
  };

  const byClient = new Map<number | null, any[]>();
  for (const c of clients) byClient.set(c.id, []);
  const unassigned: any[] = [];
  for (const p of pursuits) {
    if (p.client_id !== null && byClient.has(p.client_id)) {
      byClient.get(p.client_id)!.push(p);
    } else {
      unassigned.push(p);
    }
  }

  const baseStages = [...stageSet().all];
  const knownStages = new Set(baseStages);
  for (const p of pursuits) {
    if (p.stage && !knownStages.has(p.stage)) {
      knownStages.add(p.stage);
      baseStages.push(p.stage);
    }
  }

  const groups: ClientReportGroup[] = [];
  const matrixRows: Array<{ clientId: number | null; clientName: string; counts: Record<string, number>; total: number }> = [];
  let grandCount = 0, grandTcv = 0, grandTarget = 0;

  const pushGroup = (clientId: number | null, clientName: string, listP: any[]) => {
    const rows = listP.map(p => toRow(p, clientName, clientId));
    let tcv = 0, targetDollars = 0;
    const counts: Record<string, number> = Object.create(null);
    for (const s of baseStages) counts[s] = 0;
    for (const r of rows) {
      tcv += r.tcv;
      targetDollars += r.targetDollars;
      if (r.stage) counts[r.stage] = (counts[r.stage] || 0) + 1;
    }
    tcv = round2(tcv);
    targetDollars = round2(targetDollars);
    grandCount += rows.length;
    grandTcv += tcv;
    grandTarget += targetDollars;
    groups.push({ clientId, clientName, rows, subtotal: { count: rows.length, tcv, targetDollars } });
    matrixRows.push({ clientId, clientName, counts, total: rows.length });
  };

  for (const c of clients) pushGroup(c.id, c.name, byClient.get(c.id) || []);
  if (unassigned.length > 0) pushGroup(null, "Unassigned", unassigned);

  return {
    columns: clientReportColumns(),
    groups,
    stageMatrix: { stages: baseStages, rows: matrixRows },
    grandTotal: { count: grandCount, tcv: round2(grandTcv), targetDollars: round2(grandTarget) }
  };
}

export function buildClientReportXlsx(report: ClientReport): Uint8Array {
  const sumHeaders = ["Client", "Count", "TCV ($)", "Target ($)", ...report.stageMatrix.stages];
  const sumRows: string[][] = [sumHeaders];
  for (let i = 0; i < report.groups.length; i++) {
    const g = report.groups[i];
    const m = report.stageMatrix.rows[i];
    sumRows.push([
      g.clientName,
      String(g.subtotal.count),
      String(g.subtotal.tcv),
      String(g.subtotal.targetDollars),
      ...report.stageMatrix.stages.map(s => String(m?.counts[s] || 0))
    ]);
  }
  sumRows.push([
    "Grand Total",
    String(report.grandTotal.count),
    String(report.grandTotal.tcv),
    String(report.grandTotal.targetDollars),
    ...report.stageMatrix.stages.map(s => String(report.stageMatrix.rows.reduce((acc, r) => acc + (r.counts[s] || 0), 0)))
  ]);

  const dataHeaders = report.columns.map(c => c.label);
  const dataRows: string[][] = [dataHeaders];
  for (const g of report.groups) {
    for (const r of g.rows) {
      dataRows.push(report.columns.map(c => String((r as unknown as Record<string, unknown>)[c.key] ?? "")));
    }
  }
  return buildSheetsXlsx([
    { name: "Summary by client", rows: sumRows },
    { name: "All clients", rows: dataRows }
  ]);
}

// ---------- Routes ----------

export function registerClientRoutes(
  app: FastifyInstance,
  db: DB,
  { requireUser, deny, actorOf }: Helpers,
  enabled = false
) {
  // Feature flag off -> register nothing so every new route returns 404.
  if (!enabled) return;

  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, error: string, fields?: Record<string, string>) =>
    reply.code(400).send(fields ? { error, fields } : { error });

  // ---------- All Clients Report (registered before /api/clients/:id) ----------

  app.get("/api/clients/report", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view reports.");
    return buildAllClientsReport(db, req.user!);
  });

  app.get("/api/clients/report.csv", pre, async (req, reply) => {
    if (!can.export(req.user!)) return deny(reply, "Your role cannot export.");
    const report = buildAllClientsReport(db, req.user!);
    const flatRows = report.groups.flatMap(g => g.rows) as unknown as Record<string, unknown>[];
    const headers = report.columns.map(c => c.label);
    const keys = report.columns.map(c => c.key);
    logActivity(db, actorOf(req), "export", "client_report", "", `Exported All Clients report (${flatRows.length} rows) to CSV`, { count: flatRows.length });
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="phasewick-clients-report-${today()}.csv"`);
    return toCsv(headers, flatRows, keys);
  });

  app.get("/api/clients/report.xlsx", pre, async (req, reply) => {
    if (!can.export(req.user!)) return deny(reply, "Your role cannot export.");
    const report = buildAllClientsReport(db, req.user!);
    const bytes = buildClientReportXlsx(report);
    const count = report.grandTotal.count;
    logActivity(db, actorOf(req), "export", "client_report", "", `Exported All Clients report (${count} rows) to XLSX`, { count });
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="phasewick-clients-report-${today()}.xlsx"`);
    return Buffer.from(bytes);
  });

  // ---------- Clients CRUD ----------

  app.get("/api/clients", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view clients.");
    const clients = listVisibleClients(db, req.user!);
    const pursuits = visiblePursuitsEnriched(db, req.user!);
    const byClient = new Map<number, any[]>();
    for (const p of pursuits) {
      if (p.client_id != null) {
        const arr = byClient.get(p.client_id) || [];
        arr.push(p);
        byClient.set(p.client_id, arr);
      }
    }
    return clients.map(c => ({
      ...c,
      rollups: computeClientRollups(byClient.get(c.id) || [])
    }));
  });

  app.post("/api/clients", pre, async (req, reply) => {
    if (!can.create(req.user!)) return deny(reply, "Your role cannot add clients.");
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    if (!name || name.length > 120) return bad(reply, "Client name is required (1 to 120 characters).", { name: "Required (max 120 chars)." });
    const dup = db.prepare("SELECT id FROM clients WHERE lower(name) = lower(?)").get(name);
    if (dup) return reply.code(409).send({ error: "A client with this name already exists." });

    const description = b.description == null ? "" : String(b.description).trim();
    if (description.length > 2000) return bad(reply, "Description must be under 2000 characters.");
    const status = b.status == null || b.status === "" ? "Active" : String(b.status).trim();
    if (!(CLIENT_STATUSES as readonly string[]).includes(status)) return bad(reply, `Status must be one of: ${CLIENT_STATUSES.join(", ")}.`);

    let ownerUserId: number | null = null;
    const rawOwner = b.owner_user_id !== undefined ? b.owner_user_id : b.ownerUserId;
    if (rawOwner !== undefined && rawOwner !== null && rawOwner !== "") {
      const uid = parsePositiveInt(rawOwner);
      if (!uid || !db.prepare("SELECT 1 FROM users WHERE id = ?").get(uid)) return bad(reply, "Owner user not found.");
      ownerUserId = uid;
    }

    const rawSort = b.sort_order !== undefined ? b.sort_order : b.sortOrder;
    let sortOrder = 0;
    if (rawSort !== undefined && rawSort !== null && rawSort !== "") {
      const n = Number(rawSort);
      if (!Number.isFinite(n)) return bad(reply, "sort_order must be a number.");
      sortOrder = n;
    }

    const mainStages = stageSet().all;
    const clientId = db.transaction(() => {
      const info = db.prepare(
        `INSERT INTO clients (name, description, status, owner_user_id, created_by, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(name, description, status, ownerUserId, req.user!.id, sortOrder);
      const id = Number(info.lastInsertRowid);
      const insStage = db.prepare("INSERT INTO client_stages (client_id, name, maps_to, position, color) VALUES (?, ?, ?, ?, NULL)");
      for (let i = 0; i < mainStages.length; i++) {
        insStage.run(id, mainStages[i], mainStages[i], (i + 1) * 1000);
      }
      logActivity(db, actorOf(req), "create", "client", String(id), `Created client "${name}"`, { name, status });
      return id;
    })();

    const client = getClientRow(db, clientId)!;
    return reply.code(201).send({
      ...client,
      stages: listClientStages(db, clientId),
      rollups: computeClientRollups([])
    });
  });

  app.get("/api/clients/:id", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view clients.");
    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });

    const stages = listClientStages(db, id);
    const pursuits = visiblePursuitsEnriched(db, req.user!).filter(p => p.client_id === id);
    const rollups = computeClientRollups(pursuits);
    const pursuitIds = pursuits.map(p => p.id);
    const pursuitIdSet = new Set(pursuitIds);

    // This client's own contacts (client_id = id), sorted by name.
    const contacts = enrichContactsWithClient(db, list(db, COLLECTIONS.contacts), req.user!)
      .filter(c => c.client_id === id)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const contactIds = contacts.map(c => c.id);

    // Contacts referenced in this client's visible pursuits that are untied to any client (minimal shape, pursuitIds grouped).
    const contactRows = db.prepare("SELECT id, name, role, org, email, phone, client_id FROM contacts").all() as
      Array<{ id: string; name: string; role: string; org: string; email: string; phone: string; client_id: number | null }>;
    const contactRowMap = new Map(contactRows.map(r => [r.id, r]));
    const pursuitContactsMap = new Map<string, { id: string; name: string; role: string; org: string; email: string; phone: string; pursuitIds: string[] }>();
    for (const p of pursuits) {
      for (const cid of (Array.isArray(p.contacts) ? p.contacts : [])) {
        const row = contactRowMap.get(cid);
        if (!row || row.client_id !== null) continue;
        const entry = pursuitContactsMap.get(cid) || { id: row.id, name: row.name, role: row.role, org: row.org, email: row.email, phone: row.phone, pursuitIds: [] };
        entry.pursuitIds.push(p.id);
        pursuitContactsMap.set(cid, entry);
      }
    }
    const pursuitContacts = [...pursuitContactsMap.values()].sort((a, b) => a.name.localeCompare(b.name));

    // Partners referenced as prime or in partners of this client's visible pursuits.
    const partnerRows = db.prepare("SELECT id, name, type FROM partners").all() as Array<{ id: string; name: string; type: string }>;
    const partnerRowMap = new Map(partnerRows.map(r => [r.id, r]));
    const partnersMap = new Map<string, { id: string; name: string; type: string; pursuitIds: string[] }>();
    for (const p of pursuits) {
      const ids = new Set<string>([...(p.prime ? [p.prime] : []), ...(Array.isArray(p.partners) ? p.partners : [])]);
      for (const pid of ids) {
        const row = partnerRowMap.get(pid);
        if (!row) continue;
        const entry = partnersMap.get(pid) || { id: row.id, name: row.name, type: row.type, pursuitIds: [] };
        entry.pursuitIds.push(p.id);
        partnersMap.set(pid, entry);
      }
    }
    const partners = [...partnersMap.values()].sort((a, b) => a.name.localeCompare(b.name));

    // Follow-ups whose pursuit is one of this client's visible pursuits, or whose contact is one of this client's contacts.
    const contactIdSet = new Set(contactIds);
    const relevantFollowups = listFollowups(db, req.user!).filter(f => (f.pursuit && pursuitIdSet.has(f.pursuit)) || (f.contact && contactIdSet.has(f.contact)));
    const followups = relevantFollowups.slice().sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (!a.done) return String(a.due || "").localeCompare(String(b.due || ""));
      return String(b.doneOn || "").localeCompare(String(a.doneOn || ""));
    }).slice(0, 200);

    // Recent activity for this client, its visible pursuits, and its contacts, limited like the Activity log (activityScope).
    const scope = activityScope(req.user!);
    const clauses = ["(entity = 'client' AND entity_id = ?)"];
    const args: unknown[] = [String(id)];
    if (pursuitIds.length) { clauses.push(`(entity = 'pursuit' AND entity_id IN (${pursuitIds.map(() => "?").join(",")}))`); args.push(...pursuitIds); }
    if (contactIds.length) { clauses.push(`(entity = 'contact' AND entity_id IN (${contactIds.map(() => "?").join(",")}))`); args.push(...contactIds); }
    const recentActivity = db.prepare(
      `SELECT id, at, user_id, user_email, action, entity, entity_id, summary, changes
       FROM activity_log
       WHERE ${scope.sql} AND (${clauses.join(" OR ")})
       ORDER BY id DESC LIMIT 50`
    ).all(...scope.args, ...args) as any[];
    const showEmails = seesAllActivity(req.user!);
    const formattedActivity = recentActivity.map(r => ({
      id: r.id,
      at: r.at,
      action: r.action,
      entity: r.entity,
      entity_id: r.entity_id,
      summary: r.summary,
      changes: JSON.parse(r.changes || "{}"),
      ...(showEmails ? { user_id: r.user_id, user_email: r.user_email } : {})
    }));

    return { ...client, stages, pursuits, rollups, contacts, pursuitContacts, partners, followups, recentActivity: formattedActivity };
  });

  app.put("/api/clients/:id", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");
    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const before = getClientRow(db, id);
    if (!before || !canEditClient(req.user!, before)) return reply.code(404).send({ error: "Not found." });

    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    let name = before.name;
    let description = before.description;
    let status = before.status;
    let ownerUserId = before.owner_user_id;
    let sortOrder = before.sort_order;
    const changes: Record<string, { from: unknown; to: unknown }> = {};

    if ("name" in b) {
      name = String(b.name ?? "").trim();
      if (!name || name.length > 120) return bad(reply, "Client name is required (1 to 120 characters).");
      const dup = db.prepare("SELECT id FROM clients WHERE lower(name) = lower(?) AND id != ?").get(name, id);
      if (dup) return reply.code(409).send({ error: "A client with this name already exists." });
      if (name !== before.name) changes.name = { from: before.name, to: name };
    }
    if ("description" in b) {
      description = b.description == null ? "" : String(b.description).trim();
      if (description.length > 2000) return bad(reply, "Description must be under 2000 characters.");
      if (description !== before.description) changes.description = { from: before.description, to: description };
    }
    if ("status" in b) {
      status = String(b.status ?? "").trim();
      if (!(CLIENT_STATUSES as readonly string[]).includes(status)) return bad(reply, `Status must be one of: ${CLIENT_STATUSES.join(", ")}.`);
      if (status !== before.status) changes.status = { from: before.status, to: status };
    }
    if ("owner_user_id" in b || "ownerUserId" in b) {
      const rawOwner = "owner_user_id" in b ? b.owner_user_id : b.ownerUserId;
      if (rawOwner === null || rawOwner === "") {
        ownerUserId = null;
      } else {
        const uid = parsePositiveInt(rawOwner);
        if (!uid || !db.prepare("SELECT 1 FROM users WHERE id = ?").get(uid)) return bad(reply, "Owner user not found.");
        ownerUserId = uid;
      }
      if (ownerUserId !== before.owner_user_id) changes.owner_user_id = { from: before.owner_user_id, to: ownerUserId };
    }
    if ("sort_order" in b || "sortOrder" in b) {
      const rawSort = "sort_order" in b ? b.sort_order : b.sortOrder;
      const n = Number(rawSort);
      if (!Number.isFinite(n)) return bad(reply, "sort_order must be a number.");
      sortOrder = n;
      if (sortOrder !== before.sort_order) changes.sort_order = { from: before.sort_order, to: sortOrder };
    }

    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare(
        `UPDATE clients SET name = ?, description = ?, status = ?, owner_user_id = ?, sort_order = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      ).run(name, description, status, ownerUserId, sortOrder, id);
      logActivity(db, actorOf(req), "edit", "client", String(id), `Edited client "${name}": ${Object.keys(changes).join(", ")}`, changes);
    })();
    return getClientRow(db, id);
  });

  app.delete("/api/clients/:id", pre, async (req, reply) => {
    if (!can.delete(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot delete clients.");
    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const before = getClientRow(db, id);
    if (!before || !canDeleteClient(req.user!, before)) return reply.code(404).send({ error: "Not found." });

    const assigned = db.prepare("SELECT id, created_by, owner FROM pursuits WHERE client_id = ?").all(id) as Array<{ id: string; created_by: number | null; owner: string }>;
    const visibleAssigned = assigned.filter(p => canSeePursuit(req.user!, { createdBy: p.created_by, owner: p.owner }));
    if (visibleAssigned.length > 0) {
      return reply.code(409).send({ error: "Cannot delete a client while pursuits are still assigned to it." });
    }

    db.transaction(() => {
      // Hidden assigned pursuits (invisible to the caller) are unassigned, never deleted — avoids leaking that they exist via 409.
      if (assigned.length > 0) {
        db.prepare("UPDATE pursuits SET client_id = NULL, client_stage_id = NULL WHERE client_id = ?").run(id);
      }
      // Contacts are kept and return to the global Contacts page; only the link to this client is cleared.
      db.prepare("UPDATE contacts SET client_id = NULL WHERE client_id = ?").run(id);
      db.prepare("DELETE FROM board_positions WHERE scope = ?").run(`client:${id}`);
      db.prepare("DELETE FROM client_stages WHERE client_id = ?").run(id);
      // Client files/folders/chunks (028); only when tables exist so older DBs stay fine.
      const hasClientFiles = !!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'client_files'").get();
      if (hasClientFiles) {
        const fileIds = (db.prepare("SELECT id FROM client_files WHERE client_id = ?").all(id) as { id: string }[]).map(r => r.id);
        const hasChunks = !!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'client_file_chunks'").get();
        if (hasChunks && fileIds.length) {
          const delChunk = db.prepare("DELETE FROM client_file_chunks WHERE file_id = ?");
          for (const fid of fileIds) delChunk.run(fid);
        }
        // Extracted file text cache (037); only when the table exists.
        if (fileIds.length && db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'client_file_text'").get()) {
          const delText = db.prepare("DELETE FROM client_file_text WHERE file_id = ?");
          for (const fid of fileIds) delText.run(fid);
        }
        db.prepare("DELETE FROM client_files WHERE client_id = ?").run(id);
      }
      if (db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'client_folders'").get()) {
        db.prepare("DELETE FROM client_folders WHERE client_id = ?").run(id);
      }
      db.prepare("DELETE FROM clients WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "client", String(id), `Deleted client "${before.name}"`, {
        name: before.name,
        ...(assigned.length ? { unassignedHiddenPursuits: assigned.length } : {})
      });
    })();
    return { ok: true };
  });

  // ---------- Client Stages ----------

  app.put("/api/clients/:id/stages", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");
    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, id);
    if (!client || !canEditClient(req.user!, client)) return reply.code(404).send({ error: "Not found." });

    const rawList = Array.isArray(req.body) ? req.body : (req.body as any)?.stages;
    if (!Array.isArray(rawList) || rawList.length < 1) return bad(reply, "Provide at least one stage.");
    if (rawList.length > 50) return bad(reply, "At most 50 stages are allowed.");

    const existingStages = listClientStages(db, id);
    const existingIds = new Set(existingStages.map(s => s.id));
    const seenIds = new Set<number>();

    const cleaned: Array<{ id: number | null; name: string; maps_to: string; color: string | null }> = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!isPlainObj(item)) return bad(reply, `Stage ${i + 1} must be an object.`);
      const name = String(item.name ?? "").trim();
      if (!name || name.length > 80) return bad(reply, `Stage ${i + 1} needs a name (1 to 80 characters).`);
      const mapsTo = String(item.maps_to !== undefined ? item.maps_to : item.mapsTo ?? "").trim();
      if (!STAGES.includes(mapsTo)) return bad(reply, `Stage "${name}" has an unknown maps_to stage.`);
      let stageId: number | null = null;
      if (item.id !== undefined && item.id !== null && item.id !== "") {
        const parsedId = parsePositiveInt(item.id);
        if (!parsedId || !existingIds.has(parsedId)) return bad(reply, `Stage ${i + 1} references an unknown stage id.`);
        if (seenIds.has(parsedId)) return bad(reply, "Duplicate stage id.");
        seenIds.add(parsedId);
        stageId = parsedId;
      }
      let color: string | null = null;
      if (item.color !== undefined && item.color !== null && item.color !== "") {
        color = String(item.color).trim();
        if (color.length > 32) return bad(reply, `Stage "${name}" color is too long.`);
      }
      cleaned.push({ id: stageId, name, maps_to: mapsTo, color });
    }

    const removedIds = [...existingIds].filter(eid => !seenIds.has(eid));

    db.transaction(() => {
      for (const rid of removedIds) {
        db.prepare("UPDATE pursuits SET client_stage_id = NULL WHERE client_id = ? AND client_stage_id = ?").run(id, rid);
        db.prepare("DELETE FROM client_stages WHERE id = ? AND client_id = ?").run(rid, id);
      }
      const upd = db.prepare("UPDATE client_stages SET name = ?, maps_to = ?, position = ?, color = ? WHERE id = ? AND client_id = ?");
      const ins = db.prepare("INSERT INTO client_stages (client_id, name, maps_to, position, color) VALUES (?, ?, ?, ?, ?)");
      for (let i = 0; i < cleaned.length; i++) {
        const s = cleaned[i];
        const pos = (i + 1) * 1000;
        if (s.id !== null) upd.run(s.name, s.maps_to, pos, s.color, s.id, id);
        else ins.run(id, s.name, s.maps_to, pos, s.color);
      }
      db.prepare("UPDATE clients SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "edit", "client", String(id), `Updated pipeline stages for client "${client.name}" (${cleaned.length} stages)`, { count: cleaned.length, removed: removedIds.length });
    })();

    return { client_id: id, stages: listClientStages(db, id) };
  });

  // ---------- Assign / Unassign Pursuit to Client ----------

  app.put("/api/pursuits/:id/client", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit records.");
    const pursuitId = String((req.params as any).id || "");
    const before = getOne(db, COLLECTIONS.pursuits, pursuitId);
    if (!before || !can.edit(req.user!, before) || !seesPursuit(req.user!, before)) return reply.code(404).send({ error: "Not found." });

    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const rawCid = "client_id" in b ? b.client_id : b.clientId;
    const checked = validatePursuitClientId(db, req.user!, rawCid === undefined ? null : rawCid);
    if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });

    const prevRow = db.prepare("SELECT client_id FROM pursuits WHERE id = ?").get(pursuitId) as { client_id: number | null } | undefined;
    const prevCid = prevRow?.client_id ?? null;

    db.transaction(() => {
      db.prepare("UPDATE pursuits SET client_id = ?, client_stage_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
        .run(checked.clientId, pursuitId);
      if (prevCid !== null && prevCid !== checked.clientId) {
        db.prepare("DELETE FROM board_positions WHERE scope = ? AND pursuit_id = ?").run(`client:${prevCid}`, pursuitId);
      }
      logActivity(
        db, actorOf(req), "edit", "pursuit", pursuitId,
        checked.clientId ? `Assigned pursuit "${before.title}" to client #${checked.clientId}` : `Unassigned pursuit "${before.title}" from client`,
        { client_id: { from: prevCid, to: checked.clientId } }
      );
    })();

    const updated = getOne(db, COLLECTIONS.pursuits, pursuitId)!;
    return enrichPursuitsWithClient(db, withAiSuggestions(db, withScores(db, [updated])), req.user!)[0];
  });

  // ---------- Board Read & Move ----------

  app.get("/api/board", pre, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view the board.");
    const rawScope = String((req.query as any)?.scope || "main").trim();
    const parsed = parseBoardScope(rawScope);
    if (!parsed) return bad(reply, "Invalid board scope. Use 'main' or 'client:<id>'.");

    const posRows = db.prepare("SELECT pursuit_id, position FROM board_positions WHERE scope = ?").all(rawScope) as Array<{ pursuit_id: string; position: number }>;
    const posMap = new Map(posRows.map(r => [r.pursuit_id, r.position]));
    const sortCards = (cards: any[]) => {
      const idxMap = new Map(cards.map((c, i) => [c.id, i]));
      return [...cards].sort((a, b) => {
        const pa = posMap.get(a.id);
        const pb = posMap.get(b.id);
        if (pa !== undefined && pb !== undefined) return pa - pb || (idxMap.get(a.id)! - idxMap.get(b.id)!);
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return idxMap.get(a.id)! - idxMap.get(b.id)!;
      });
    };

    const allPursuits = visiblePursuitsEnriched(db, req.user!);

    if (parsed.kind === "main") {
      const stages = [...stageSet().all];
      const byStage = new Map<string, any[]>(stages.map(s => [s, []]));
      for (const p of allPursuits) {
        const st = String(p.stage || "");
        if (!byStage.has(st)) { stages.push(st); byStage.set(st, []); }
        byStage.get(st)!.push(p);
      }
      return {
        scope: "main",
        columns: stages.map(st => ({
          key: st,
          name: st,
          maps_to: st,
          cards: sortCards(byStage.get(st) || [])
        }))
      };
    }

    const client = getClientRow(db, parsed.clientId);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    const stages = listClientStages(db, parsed.clientId);
    const clientPursuits = allPursuits.filter(p => p.client_id === parsed.clientId);

    const byCol = new Map<number, any[]>(stages.map(s => [s.id, []]));
    const unmapped: any[] = [];
    for (const p of clientPursuits) {
      const col = resolveClientColumn(p, stages);
      if (col) byCol.get(col.id)!.push(p);
      else unmapped.push(p);
    }

    const columns: Array<{ id: number | null; key: string; name: string; maps_to: string | null; color: string | null; cards: any[] }> = stages.map(s => ({
      id: s.id,
      key: `stage:${s.id}`,
      name: s.name,
      maps_to: s.maps_to,
      color: s.color,
      cards: sortCards(byCol.get(s.id) || [])
    }));
    if (unmapped.length > 0) {
      columns.push({
        id: null,
        key: "unmapped",
        name: "Unmapped",
        maps_to: null,
        color: null,
        cards: sortCards(unmapped)
      });
    }
    return { scope: rawScope, client, columns };
  });

  app.post("/api/board/move", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit records.");
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const pursuitId = String(b.pursuit_id ?? b.pursuitId ?? "").trim();
    if (!pursuitId) return bad(reply, "pursuit_id is required.");

    const rawScope = String(b.scope ?? "main").trim();
    const parsed = parseBoardScope(rawScope);
    if (!parsed) return bad(reply, "Invalid scope. Use 'main' or 'client:<id>'.");

    const before = getOne(db, COLLECTIONS.pursuits, pursuitId);
    if (!before || !can.edit(req.user!, before) || !seesPursuit(req.user!, before)) return reply.code(404).send({ error: "Not found." });

    let targetStage: string | undefined;
    let targetClientStageId: number | null | undefined;

    if (parsed.kind === "client") {
      const client = getClientRow(db, parsed.clientId);
      if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
      const rawCsid = b.client_stage_id !== undefined ? b.client_stage_id : b.clientStageId;
      if (rawCsid !== undefined && rawCsid !== null && rawCsid !== "") {
        const csid = parsePositiveInt(rawCsid);
        if (!csid) return bad(reply, "Invalid client_stage_id.");
        const st = db.prepare("SELECT * FROM client_stages WHERE id = ? AND client_id = ?").get(csid, parsed.clientId) as ClientStage | undefined;
        if (!st) return bad(reply, "Unknown client stage.");
        targetClientStageId = st.id;
        targetStage = st.maps_to;
      } else if (b.stage !== undefined) {
        targetStage = String(b.stage);
      }
    } else {
      if (b.stage !== undefined) targetStage = String(b.stage);
    }

    // Apply stage change through the exact same pursuit update path (validation, close-date stamping, history, activity log)
    if (targetStage !== undefined) {
      const editRes = applyRecordEdit(db, COLLECTIONS.pursuits, req.user!, actorOf(req), pursuitId, { stage: targetStage }, today());
      if (editRes.status === 403) return deny(reply, editRes.error);
      if (editRes.status === 404) return reply.code(404).send({ error: editRes.error });
      if (editRes.status === 400) return reply.code(400).send({ error: editRes.error, fields: editRes.fields });
    }

    // Update client_stage_id if applicable
    if (targetClientStageId !== undefined) {
      db.prepare("UPDATE pursuits SET client_stage_id = ? WHERE id = ?").run(targetClientStageId, pursuitId);
    } else if (targetStage !== undefined) {
      // If stage changed on main board and existing client_stage_id no longer maps_to the new stage, clear it
      const curMeta = db.prepare("SELECT client_stage_id FROM pursuits WHERE id = ?").get(pursuitId) as { client_stage_id: number | null } | undefined;
      if (curMeta?.client_stage_id != null) {
        const cs = db.prepare("SELECT maps_to FROM client_stages WHERE id = ?").get(curMeta.client_stage_id) as { maps_to: string } | undefined;
        if (!cs || cs.maps_to !== targetStage) {
          db.prepare("UPDATE pursuits SET client_stage_id = NULL WHERE id = ?").run(pursuitId);
        }
      }
    }

    // Compute fractional position within the target column
    const updatedPursuit = getOne(db, COLLECTIONS.pursuits, pursuitId)!;
    const beforeId = (b.before_id ?? b.beforeId) ? String(b.before_id ?? b.beforeId) : null;
    const afterId = (b.after_id ?? b.afterId) ? String(b.after_id ?? b.afterId) : null;

    const posRows = db.prepare("SELECT pursuit_id, position FROM board_positions WHERE scope = ?").all(rawScope) as Array<{ pursuit_id: string; position: number }>;
    const posMap = new Map(posRows.map(r => [r.pursuit_id, r.position]));

    const allPursuits = enrichPursuitsWithClient(db, list(db, COLLECTIONS.pursuits));
    let columnPursuits: any[];
    if (parsed.kind === "main") {
      columnPursuits = allPursuits.filter(p => p.stage === updatedPursuit.stage);
    } else {
      const stages = listClientStages(db, parsed.clientId);
      const updatedEnriched = allPursuits.find(p => p.id === pursuitId)!;
      const targetCol = resolveClientColumn(updatedEnriched, stages);
      columnPursuits = allPursuits.filter(p => p.client_id === parsed.clientId && (resolveClientColumn(p, stages)?.id ?? null) === (targetCol?.id ?? null));
    }

    // Sort column pursuits in current board order before computing fractional midpoint
    const idxMap = new Map(columnPursuits.map((c, i) => [c.id, i]));
    columnPursuits.sort((a, b) => {
      const pa = posMap.get(a.id);
      const pb = posMap.get(b.id);
      if (pa !== undefined && pb !== undefined) return pa - pb || (idxMap.get(a.id)! - idxMap.get(b.id)!);
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return idxMap.get(a.id)! - idxMap.get(b.id)!;
    });

    const { position, seeded } = computeFractionalPosition(
      columnPursuits.map(c => c.id),
      posMap,
      pursuitId,
      beforeId,
      afterId
    );

    db.transaction(() => {
      const upsert = db.prepare(
        `INSERT INTO board_positions (scope, pursuit_id, position) VALUES (?, ?, ?)
         ON CONFLICT(scope, pursuit_id) DO UPDATE SET position = excluded.position`
      );
      for (const [sid, spos] of seeded) upsert.run(rawScope, sid, spos);
      upsert.run(rawScope, pursuitId, position);
    })();

    const enriched = enrichPursuitsWithClient(db, withAiSuggestions(db, withScores(db, [updatedPursuit])), req.user!)[0];
    return { ok: true, pursuit: enriched, position };
  });

  // ---------- Per-User Layouts (all signed-in users including Viewers; strict privacy) ----------

  const formatLayoutRow = (r: any) => ({
    id: r.id,
    kind: r.kind,
    layout: JSON.parse(r.layout_json || "{}"),
    shared: !!r.shared,
    name: r.name || "",
    updated_at: r.updated_at
  });

  app.get("/api/layouts/:kind/shared", pre, async (req, reply) => {
    const kind = (req.params as any).kind;
    if (!validateLayoutKind(kind)) return bad(reply, "Unknown layout kind.");
    const rows = db.prepare(
      `SELECT l.id, l.kind, l.name, l.updated_at, u.name AS owner_name
       FROM user_layouts l
       JOIN users u ON u.id = l.user_id
       WHERE l.kind = ? AND l.shared = 1
       ORDER BY l.updated_at DESC, l.id DESC`
    ).all(kind) as Array<{ id: number; kind: string; name: string; updated_at: string; owner_name: string }>;
    return rows.map(r => ({
      id: r.id,
      kind: r.kind,
      name: r.name || "",
      ownerName: r.owner_name,
      updated_at: r.updated_at
    }));
  });

  app.post("/api/layouts/:kind/share", pre, async (req, reply) => {
    const kind = (req.params as any).kind;
    if (!validateLayoutKind(kind)) return bad(reply, "Unknown layout kind.");
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    if (typeof b.shared !== "boolean") return bad(reply, "shared must be true or false.");
    const existing = db.prepare("SELECT * FROM user_layouts WHERE user_id = ? AND kind = ?").get(req.user!.id, kind) as any;
    if (!existing) return reply.code(404).send({ error: "Save a layout before sharing it." });
    let name = existing.name || "";
    if ("name" in b && b.name !== undefined) {
      name = String(b.name ?? "").trim();
      if (name.length > 120) return bad(reply, "Layout name must be under 120 characters.");
    }
    db.prepare(
      `UPDATE user_layouts SET shared = ?, name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE user_id = ? AND kind = ?`
    ).run(b.shared ? 1 : 0, name, req.user!.id, kind);
    const updated = db.prepare("SELECT * FROM user_layouts WHERE user_id = ? AND kind = ?").get(req.user!.id, kind);
    return formatLayoutRow(updated);
  });

  app.post("/api/layouts/:kind/use/:id", pre, async (req, reply) => {
    const kind = (req.params as any).kind;
    if (!validateLayoutKind(kind)) return bad(reply, "Unknown layout kind.");
    const sourceId = parsePositiveInt((req.params as any).id);
    if (!sourceId) return reply.code(404).send({ error: "Not found." });
    // Strict privacy: ONLY shared layouts are readable/usable here. Private layouts of another user are 404 even for Admins.
    const source = db.prepare("SELECT * FROM user_layouts WHERE id = ? AND kind = ? AND shared = 1").get(sourceId, kind) as any;
    if (!source) return reply.code(404).send({ error: "Not found." });

    db.prepare(
      `INSERT INTO user_layouts (user_id, kind, layout_json, shared, name, updated_at)
       VALUES (?, ?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(user_id, kind) DO UPDATE SET
         layout_json = excluded.layout_json,
         name = excluded.name,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(req.user!.id, kind, source.layout_json, source.name || "");

    const saved = db.prepare("SELECT * FROM user_layouts WHERE user_id = ? AND kind = ?").get(req.user!.id, kind);
    return formatLayoutRow(saved);
  });

  app.get("/api/layouts/:kind", pre, async (req, reply) => {
    const kind = (req.params as any).kind;
    if (!validateLayoutKind(kind)) return bad(reply, "Unknown layout kind.");
    const row = db.prepare("SELECT * FROM user_layouts WHERE user_id = ? AND kind = ?").get(req.user!.id, kind);
    if (!row) return reply.type("application/json; charset=utf-8").send("null");
    return formatLayoutRow(row);
  });

  app.put("/api/layouts/:kind", pre, async (req, reply) => {
    const kind = (req.params as any).kind;
    if (!validateLayoutKind(kind)) return bad(reply, "Unknown layout kind.");
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const rawLayout = b.layout !== undefined ? b.layout : b.layout_json;
    const checked = validateLayoutJson(rawLayout);
    if ("error" in checked) return bad(reply, checked.error);

    let name = "";
    if (b.name !== undefined && b.name !== null) {
      name = String(b.name).trim();
      if (name.length > 120) return bad(reply, "Layout name must be under 120 characters.");
    }
    let shared: number | undefined;
    if (b.shared !== undefined) {
      if (typeof b.shared !== "boolean") return bad(reply, "shared must be true or false.");
      shared = b.shared ? 1 : 0;
    }

    const existing = db.prepare("SELECT shared, name FROM user_layouts WHERE user_id = ? AND kind = ?").get(req.user!.id, kind) as { shared: number; name: string } | undefined;
    const finalShared = shared !== undefined ? shared : (existing?.shared ?? 0);
    const finalName = b.name !== undefined ? name : (existing?.name ?? "");

    db.prepare(
      `INSERT INTO user_layouts (user_id, kind, layout_json, shared, name, updated_at)
       VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(user_id, kind) DO UPDATE SET
         layout_json = excluded.layout_json,
         shared = excluded.shared,
         name = excluded.name,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(req.user!.id, kind, checked.json, finalShared, finalName);

    const saved = db.prepare("SELECT * FROM user_layouts WHERE user_id = ? AND kind = ?").get(req.user!.id, kind);
    return formatLayoutRow(saved);
  });
}
