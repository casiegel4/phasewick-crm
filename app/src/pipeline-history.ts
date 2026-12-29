// One row a day of open-pipeline totals (by stage and role), so Home can chart value over time. Totals only: no names, no
// record ids. Recorded by the Node timer (schedule.ts) and the Worker's daily cron; today's point is always worked out live.
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import type { Helpers } from "./features.js";
import { OPEN_STAGES, STAGES, localToday, valuation, weightedValue } from "./pipeline.js";
import { COLLECTIONS, can, list } from "./records.js";

export interface PipelineGroup { stage: string; role: string; count: number; value: number; weighted: number }
export const HISTORY_DAYS = [30, 90, 365];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Open pursuits totalled by stage and role. $1 placeholders and unvalued pursuits count, but add no money. */
export function pipelineGroups(db: DB): PipelineGroup[] {
  const map = new Map<string, PipelineGroup>();
  for (const p of list(db, COLLECTIONS.pursuits)) {
    if (!OPEN_STAGES.includes(p.stage)) continue;
    const role = String(p.role || ""), key = `${p.stage}\n${role}`;
    const g = map.get(key) ?? { stage: p.stage, role, count: 0, value: 0, weighted: 0 };
    map.set(key, g);
    g.count++;
    const v = valuation(p);
    if (!v.placeholder) { g.value += v.value; g.weighted += weightedValue(p); }
  }
  return [...map.values()].map(g => ({ ...g, value: round2(g.value), weighted: round2(g.weighted) }))
    .sort((a, b) => OPEN_STAGES.indexOf(a.stage) - OPEN_STAGES.indexOf(b.stage) || a.role.localeCompare(b.role));
}

/** Saves today's totals; run again the same day, the newer totals replace the older. */
export function recordPipelineSnapshot(db: DB, day = localToday()): void {
  db.prepare(`INSERT INTO pipeline_snapshots (day, groups_json) VALUES (?, ?)
    ON CONFLICT(day) DO UPDATE SET groups_json = excluded.groups_json, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`)
    .run(day, JSON.stringify(pipelineGroups(db)));
}

/** Node only: records today at start and every 6 hours. Returns the timer. */
export function startPipelineSnapshots(db: DB, log: (msg: string) => void) {
  const run = () => { try { recordPipelineSnapshot(db); } catch { log("The daily pipeline totals could not be saved."); } };
  run();
  const timer = setInterval(run, 6 * 36e5);
  timer.unref();
  return timer;
}

/** Why a stored pipeline_snapshots row (from a backup file) is not acceptable, or null. */
export function snapshotRowProblem(row: Record<string, unknown>): string | null {
  if (typeof row.day !== "string" || !DAY.test(row.day) || Number.isNaN(Date.parse(`${row.day}T00:00:00Z`))) return "has an invalid day.";
  let groups: unknown;
  try { groups = JSON.parse(String(row.groups_json)); } catch { return "has invalid groups_json."; }
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const ok = Array.isArray(groups) && groups.length <= 100 && groups.every(g => !!g && typeof g === "object" && STAGES.includes(g.stage) && typeof g.role === "string" && g.role.length <= 40 && num(g.count) && num(g.value) && num(g.weighted));
  return ok ? null : "has invalid groups_json.";
}

export function registerPipelineHistoryRoutes(app: FastifyInstance, db: DB, { requireUser, deny }: Pick<Helpers, "requireUser" | "deny">) {
  app.get("/api/pipeline-history", { preHandler: requireUser }, async (req, reply) => {
    if (!can.read(req.user!) || !can.viewTeam(req.user!)) return deny(reply, "Your role cannot see team-wide pipeline history.");
    const raw = (req.query as Record<string, unknown> | undefined)?.days;
    const days = raw === undefined ? 90 : Number(raw);
    if (!HISTORY_DAYS.includes(days)) return reply.code(400).send({ error: `Choose days: ${HISTORY_DAYS.join(", ")}.` });
    const today = localToday();
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 864e5).toISOString().slice(0, 10);
    const rows = db.prepare("SELECT day, groups_json FROM pipeline_snapshots WHERE day >= ? AND day < ? ORDER BY day").all(from, today) as { day: string; groups_json: string }[];
    const { since } = db.prepare("SELECT MIN(day) AS since FROM pipeline_snapshots").get() as { since: string | null };
    return { since, days: [...rows.map(r => ({ day: r.day, groups: JSON.parse(r.groups_json) as PipelineGroup[] })), { day: today, groups: pipelineGroups(db) }] };
  });
}
