// Pipeline stages, phase timing, financial valuation, and link checks.
// Pure helpers (no database), shared by records.ts, scoring.ts and features.ts, and by the Worker through them.

/** Pipeline stages in board order. This is the one list to edit to change the order; the browser receives it from /api/bootstrap. */
export const STAGES = ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Pending Award", "Won", "Lost", "No-bid"];
/** Stages that end a pursuit; moving into one stamps the close date on the server. */
export const CLOSED_STAGES = ["Won", "Lost", "No-bid"];
export const OPEN_STAGES = STAGES.filter(s => !CLOSED_STAGES.includes(s));
/** Open stages where the response is already in, so a due date no longer counts against the pursuit. */
export const RESPONDED_STAGES = ["Submitted", "Pending Award"];

export interface StageSet {
  all: string[];
  open: string[];
  closed: string[];
  responded: string[];
  defaultStage: string;
}

/** The pipeline stage set. */
export function stageSet(): StageSet {
  return {
    all: STAGES,
    open: OPEN_STAGES,
    closed: CLOSED_STAGES,
    responded: RESPONDED_STAGES,
    defaultStage: "Identified"
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const utc = (s: string) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
export const localToday = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 864e5);

export interface Phase { stage: string; since: string; days: number | null; label: string }
/** Time in the current stage, in whole days from the stage's entry date to today, e.g. "Identified: 12 days". */
export function phaseOf(p: { stage?: string; stageEntered?: string }, today = localToday()): Phase {
  const stage = String(p.stage || ""), since = ISO.test(p.stageEntered || "") ? p.stageEntered! : "";
  const days = since ? Math.max(0, daysBetween(since, today)) : null;
  return { stage, since, days, label: days === null ? stage : `${stage}: ${days} ${days === 1 ? "day" : "days"}` };
}

/** Entry for the stage log. */
export const stageEntry = (stage: string, d: string) => ({ stage, d });

// ---------- financial valuation ----------
/** "Contract / funding type" choices. Empty counts as Standard. */
export const CONTRACT_TYPES = ["Standard", "IDIQ", "GWAC", "Unfunded"];
/** Types that always use the $1 placeholder, ahead of any ceiling or prime/sub value. */
export const PLACEHOLDER_TYPES = ["IDIQ", "GWAC", "Unfunded"];
export const PLACEHOLDER_VALUE = 1;
export const DEFAULT_TARGET_PCT = "10";

export interface Valuation { value: number; placeholder: boolean; basis: "placeholder" | "total" | "share"; reason: string }

/** Accepts 0 to 100 (optional up to 2 decimals, optional trailing %); returns plain number text or null. */
export function cleanPct(raw: string): string | null {
  const v = String(raw ?? "").replace(/[%\s]/g, "");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return v.replace(/^0+(?=\d)/, "");
}

/**
 * Computed target dollars = valued TCV * (targetPct / 100), rounded to cents.
 * Respects valuation()'s IDIQ/GWAC/Unfunded/$1-placeholder rule: placeholders always yield 0 target dollars.
 */
export function computeTargetDollars(p: { role?: string; contractType?: string; totalValue?: unknown; shareValue?: unknown; targetPct?: unknown }): number {
  const v = valuation(p);
  if (v.placeholder) return 0;
  const cleaned = cleanPct(String(p.targetPct ?? "").trim());
  const pct = cleaned === null ? Number(DEFAULT_TARGET_PCT) : Number(cleaned);
  return Math.round(v.value * (pct / 100) * 100) / 100;
}

/** Accepts 1250000, 1,250,000, $1,250,000.50; returns the plain number text, or null when it is not a money amount.
 * Scientific notation, Infinity, NaN and integers longer than 13 digits are refused. */
export function cleanMoney(raw: string): string | null {
  const v = raw.replace(/[$\s]/g, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(v)) return null;
  const n = v.replace(/,/g, "");
  return n.split(".")[0].length > 13 ? null : n.replace(/^0+(?=\d)/, "");
}

/** A stored money value as a number; empty, zero, non-finite or a value cleanMoney would refuse is no value. */
const amount = (v: unknown) => {
  const cleaned = cleanMoney(String(v ?? "").trim());
  if (cleaned == null) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * The dollar value the Financial tab uses for one pursuit. Order: IDIQ, GWAC or unfunded is always the $1 placeholder; then a
 * prime effort uses the total contract value and a sub effort our work-share value; a missing, zero or invalid value is the $1 placeholder.
 */
export function valuation(p: { role?: string; contractType?: string; totalValue?: unknown; shareValue?: unknown }): Valuation {
  const type = String(p.contractType || "");
  if (PLACEHOLDER_TYPES.includes(type)) return { value: PLACEHOLDER_VALUE, placeholder: true, basis: "placeholder", reason: `${type}: $1 placeholder, not expected revenue.` };
  const sub = p.role === "Sub";
  const n = amount(sub ? p.shareValue : p.totalValue);
  if (!n) return { value: PLACEHOLDER_VALUE, placeholder: true, basis: "placeholder", reason: `No ${sub ? "work-share" : "total contract"} value yet: $1 placeholder, not expected revenue.` };
  return sub ? { value: n, placeholder: false, basis: "share", reason: "Sub effort: our work-share value." } : { value: n, placeholder: false, basis: "total", reason: "Prime effort: total contract value." };
}

// ---------- links ----------
/** Absolute http(s) links only: no javascript:, data:, relative paths or other schemes, and nothing with spaces or control characters. */
export function isHttpUrl(v: string): boolean {
  if (!/^https?:\/\/[^\s/?#]+/i.test(v) || /[\s\u0000-\u001f\u007f]/.test(v)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname;
  } catch { return false; }
}
