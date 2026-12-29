// Financials bucketing by month, calendar quarter, calendar year, and US federal fiscal year (Oct 1 - Sep 30).
// Pursuits are bucketed by their forecast date: the expected award date, or the response due date when no award date is
// set (counted as `dueFallbacks`); pursuits with neither land in "undated".
// Shared by app/src/app.ts and worker/src/app.ts.
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";
import { COLLECTIONS, can, canSeePursuit, list, seesPursuit } from "./records.js";
import { OPEN_STAGES, computeTargetDollars, forecastDateOf, valuation, weightedValue } from "./pipeline.js";
import { canSeeClient, getClientRow, listVisibleClients } from "./clients.js";

export const FINANCIAL_PERIODS = ["month", "quarter", "year", "fy"] as const;
export type FinancialPeriod = (typeof FINANCIAL_PERIODS)[number];

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Parses a real YYYY-MM-DD date into numeric year, month (1..12), day (1..31), or null. */
export function parseIsoParts(iso: unknown): { year: number; month: number; day: number } | null {
  const m = ISO.exec(String(iso ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** US Federal Fiscal Year (Oct 1 - Sep 30). E.g. 2026-09-30 -> 2026 (FY2026); 2026-10-01 -> 2027 (FY2027). */
export function fiscalYearOf(iso: unknown): number | null {
  const p = parseIsoParts(iso);
  if (!p) return null;
  return p.month >= 10 ? p.year + 1 : p.year;
}

/** US Federal Fiscal Quarter (Q1: Oct-Dec, Q2: Jan-Mar, Q3: Apr-Jun, Q4: Jul-Sep). */
export function fiscalQuarterOf(iso: unknown): { fy: number; q: 1 | 2 | 3 | 4; key: string; label: string } | null {
  const p = parseIsoParts(iso);
  if (!p) return null;
  const fy = p.month >= 10 ? p.year + 1 : p.year;
  const q = (Math.floor(((p.month + 2) % 12) / 3) + 1) as 1 | 2 | 3 | 4;
  return { fy, q, key: `FY${fy}-Q${q}`, label: `FY${fy} Q${q}` };
}

/** Calendar quarter (Q1: Jan-Mar, Q2: Apr-Jun, Q3: Jul-Sep, Q4: Oct-Dec). */
export function calendarQuarterOf(iso: unknown): { year: number; q: 1 | 2 | 3 | 4; key: string; label: string } | null {
  const p = parseIsoParts(iso);
  if (!p) return null;
  const q = (Math.floor((p.month - 1) / 3) + 1) as 1 | 2 | 3 | 4;
  return { year: p.year, q, key: `${p.year}-Q${q}`, label: `${p.year} Q${q}` };
}

/** Maps a YYYY-MM-DD date to its bucket key and display label for the chosen period. */
export function bucketOf(iso: unknown, period: FinancialPeriod): { key: string; label: string } {
  const p = parseIsoParts(iso);
  if (!p) return { key: "undated", label: "Undated" };
  if (period === "month") {
    const mm = String(p.month).padStart(2, "0");
    return { key: `${p.year}-${mm}`, label: `${MONTH_NAMES[p.month - 1]} ${p.year}` };
  }
  if (period === "quarter") {
    const cq = calendarQuarterOf(iso)!;
    return { key: cq.key, label: cq.label };
  }
  if (period === "year") {
    return { key: String(p.year), label: String(p.year) };
  }
  const fy = fiscalYearOf(iso)!;
  return { key: `FY${fy}`, label: `FY${fy}` };
}

export interface FinancialBucket {
  key: string;
  label: string;
  count: number;
  tcv: number;
  targetDollars: number;
  /** Value used x Pwin x pGo. */
  weighted: number;
  placeholders: number;
  /** Pursuits in this bucket that have no expected award date and are placed by their response due date. */
  dueFallbacks: number;
}

export interface FinancialSummary {
  period: FinancialPeriod;
  dateField: "awardDate";
  fallbackDateField: "due";
  includeClosed: boolean;
  totals: { count: number; tcv: number; targetDollars: number; weighted: number; placeholders: number; dueFallbacks: number };
  buckets: FinancialBucket[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Aggregates pursuit TCV (valued under valuation()), computed target dollars and weighted value (Pwin x pGo) into
 * chronological buckets by the pursuit's forecast date: its expected award date, or its response due date when no award
 * date is set (counted in `dueFallbacks`). Undated pursuits are placed last. $1 placeholders are counted in
 * `placeholders` and never added to `tcv`, `targetDollars` or `weighted`.
 */
export function aggregateFinancials(
  pursuits: Array<{ stage?: string; bid?: string; role?: string; contractType?: string; totalValue?: unknown; shareValue?: unknown; targetPct?: unknown; pwin?: unknown; pgo?: unknown; due?: unknown; awardDate?: unknown }>,
  period: FinancialPeriod,
  opts: { includeClosed?: boolean } = {}
): FinancialSummary {
  const includeClosed = !!opts.includeClosed;
  const map = new Map<string, FinancialBucket>();
  let totalCount = 0, totalTcv = 0, totalTarget = 0, totalWeighted = 0, totalPlaceholders = 0, totalFallbacks = 0;

  for (const p of pursuits) {
    if (!includeClosed && !OPEN_STAGES.includes(String(p.stage || ""))) continue;
    const when = forecastDateOf(p);
    const b = bucketOf(when.date, period);
    let row = map.get(b.key);
    if (!row) {
      row = { key: b.key, label: b.label, count: 0, tcv: 0, targetDollars: 0, weighted: 0, placeholders: 0, dueFallbacks: 0 };
      map.set(b.key, row);
    }
    if (when.basis === "due") { row.dueFallbacks++; totalFallbacks++; }
    const v = valuation(p);
    const td = computeTargetDollars(p);
    row.count++;
    totalCount++;
    if (v.placeholder) {
      row.placeholders++;
      totalPlaceholders++;
    } else {
      const w = weightedValue(p);
      row.tcv += v.value;
      row.targetDollars += td;
      row.weighted += w;
      totalTcv += v.value;
      totalTarget += td;
      totalWeighted += w;
    }
  }

  const buckets = [...map.values()]
    .sort((a, b) => (a.key === "undated" ? 1 : b.key === "undated" ? -1 : a.key.localeCompare(b.key)))
    .map(r => ({ ...r, tcv: round2(r.tcv), targetDollars: round2(r.targetDollars), weighted: round2(r.weighted) }));

  return {
    period,
    dateField: "awardDate",
    fallbackDateField: "due",
    includeClosed,
    totals: { count: totalCount, tcv: round2(totalTcv), targetDollars: round2(totalTarget), weighted: round2(totalWeighted), placeholders: totalPlaceholders, dueFallbacks: totalFallbacks },
    buckets
  };
}

export interface ClientFinancialTotal {
  clientId: number | null;
  clientName: string;
  count: number;
  tcv: number;
  targetDollars: number;
  weighted: number;
  placeholders: number;
}

const parsePositiveInt = (raw: string): number | null => {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function registerFinancialsRoutes(
  app: FastifyInstance,
  db: DB,
  { requireUser, deny }: Helpers,
  financialsByClient = false
) {
  app.get("/api/financials", { preHandler: requireUser }, async (req, reply) => {
    if (!can.read(req.user!)) return deny(reply, "Your role cannot view records.");
    const q = (req.query || {}) as Record<string, unknown>;
    const rawPeriod = String(q.period || "fy").trim().toLowerCase();
    if (!FINANCIAL_PERIODS.includes(rawPeriod as FinancialPeriod)) {
      return reply.code(400).send({ error: `Choose period: ${FINANCIAL_PERIODS.join(", ")}.` });
    }
    const includeClosed = q.closed === "1" || q.closed === "true" || q.includeClosed === "1" || q.includeClosed === "true";
    const pursuits = list(db, COLLECTIONS.pursuits).filter(p => seesPursuit(req.user!, p));

    const rawCid = financialsByClient && q.clientId !== undefined ? String(q.clientId).trim() : "";
    if (!rawCid) {
      return aggregateFinancials(pursuits, rawPeriod as FinancialPeriod, { includeClosed });
    }

    const cidMap = new Map(
      (db.prepare("SELECT id, client_id FROM pursuits").all() as Array<{ id: string; client_id: number | null }>)
        .map(r => [r.id, r.client_id ?? null])
    );

    if (rawCid.toLowerCase() === "unassigned") {
      const filtered = pursuits.filter(p => canSeePursuit(req.user!, p) && (cidMap.get(p.id) ?? null) === null);
      return {
        ...aggregateFinancials(filtered, rawPeriod as FinancialPeriod, { includeClosed }),
        client: { id: null, name: "Unassigned" }
      };
    }

    const cid = parsePositiveInt(rawCid);
    if (!cid) return reply.code(400).send({ error: "Invalid clientId." });
    const client = getClientRow(db, cid);
    if (!client || !canSeeClient(db, req.user!, client)) {
      return reply.code(404).send({ error: "Client not found." });
    }
    const filtered = pursuits.filter(p => canSeePursuit(req.user!, p) && cidMap.get(p.id) === cid);
    return {
      ...aggregateFinancials(filtered, rawPeriod as FinancialPeriod, { includeClosed }),
      client: { id: client.id, name: client.name }
    };
  });

  if (financialsByClient) {
    app.get("/api/financials/by-client", { preHandler: requireUser }, async (req, reply) => {
      if (!can.read(req.user!)) return deny(reply, "Your role cannot view records.");
      const q = (req.query || {}) as Record<string, unknown>;
      const rawPeriod = String(q.period || "fy").trim().toLowerCase();
      if (!FINANCIAL_PERIODS.includes(rawPeriod as FinancialPeriod)) {
        return reply.code(400).send({ error: `Choose period: ${FINANCIAL_PERIODS.join(", ")}.` });
      }
      const includeClosed = q.closed === "1" || q.closed === "true" || q.includeClosed === "1" || q.includeClosed === "true";
      const clients = listVisibleClients(db, req.user!);
      const pursuits = list(db, COLLECTIONS.pursuits).filter(p => canSeePursuit(req.user!, p));
      const cidMap = new Map(
        (db.prepare("SELECT id, client_id FROM pursuits").all() as Array<{ id: string; client_id: number | null }>)
          .map(r => [r.id, r.client_id ?? null])
      );

      const byClient = new Map<number, any[]>();
      for (const c of clients) byClient.set(c.id, []);
      const unassigned: any[] = [];
      for (const p of pursuits) {
        const cid = cidMap.get(p.id) ?? null;
        if (cid !== null && byClient.has(cid)) byClient.get(cid)!.push(p);
        else if (cid === null) unassigned.push(p);
        // a pursuit on a client this user cannot see is left out rather than counted as Unassigned
      }

      const rows: ClientFinancialTotal[] = [];
      for (const c of clients) {
        const agg = aggregateFinancials(byClient.get(c.id) || [], rawPeriod as FinancialPeriod, { includeClosed });
        rows.push({
          clientId: c.id,
          clientName: c.name,
          count: agg.totals.count,
          tcv: agg.totals.tcv,
          targetDollars: agg.totals.targetDollars,
          weighted: agg.totals.weighted,
          placeholders: agg.totals.placeholders
        });
      }
      if (unassigned.length > 0) {
        const agg = aggregateFinancials(unassigned, rawPeriod as FinancialPeriod, { includeClosed });
        if (agg.totals.count > 0) {
          rows.push({
            clientId: null,
            clientName: "Unassigned",
            count: agg.totals.count,
            tcv: agg.totals.tcv,
            targetDollars: agg.totals.targetDollars,
            weighted: agg.totals.weighted,
            placeholders: agg.totals.placeholders
          });
        }
      }
      rows.sort((a, b) => (b.tcv - a.tcv) || a.clientName.localeCompare(b.clientName));
      return {
        period: rawPeriod as FinancialPeriod,
        dateField: "awardDate" as const,
        fallbackDateField: "due" as const,
        includeClosed,
        clients: rows
      };
    });
  }
}
