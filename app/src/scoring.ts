// Sample match scoring model (not advice), ported from demo/core.js. Five factors, weights add up to 100.
import type { DB } from "./db.js";
import { RESPONDED_STAGES, CLOSED_STAGES, daysBetween, localToday } from "./pipeline.js";

export { daysBetween, localToday };

export const SET_ASIDES = ["Small Business", "SDVOSB", "VOSB", "8(a)", "WOSB", "HUBZone", "Full and Open", "Not applicable"];
/** Set-asides a company can be eligible for (the profile editor's choices). */
export const ELIGIBILITY = SET_ASIDES.filter(s => s !== "Full and Open" && s !== "Not applicable");
const VEHICLE_ROUTES = ["Partner vehicle", "OTA consortium"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export interface Profile { naics: string[]; setAsides: string[]; vehicles: string[] }
interface PartnerLite { id: string; name: string; vehicles: string[]; ta: string; nda: string }
interface Ctx { profile: Profile; partners: PartnerLite[]; today: string }
type Rule = (p: any, c: Ctx) => [number, string];

const plural = (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`;

export const SCORE_RULES: { key: string; label: string; weight: number; rule: Rule }[] = [
  { key: "naics", label: "NAICS fit", weight: 30, rule: (p, { profile: pr }) => {
    const code = String(p.naics || "");
    if (!/^\d{6}$/.test(code)) return [0, "No NAICS code recorded yet."];
    if (pr.naics.includes(code)) return [1, `${code} is on our capabilities list.`];
    const near = pr.naics.find(n => n.slice(0, 4) === code.slice(0, 4));
    if (near) return [0.5, `${code} is not on our list, but shares industry group ${code.slice(0, 4)} with ${near}.`];
    return [0, `${code} is outside our capabilities list.`];
  } },
  { key: "setAside", label: "Set-aside fit", weight: 25, rule: (p, { profile: pr }) => {
    const s = String(p.setAside || "");
    if (!s) return [0, "No set-aside recorded yet."];
    if (pr.setAsides.includes(s)) return [1, `We are listed as eligible for ${s} set-asides.`];
    if (s === "Full and Open") return [0.5, "Open to all bidders, so there is no set-aside advantage."];
    if (s === "Not applicable") return [0.5, "No set-aside applies, so this factor is scored as neutral."];
    return [0, `Our profile does not list ${s} eligibility.`];
  } },
  { key: "route", label: "Route and vehicle fit", weight: 20, rule: (p, { profile: pr, partners }) => {
    const v = String(p.vehicle || "").trim();
    if (!v) return VEHICLE_ROUTES.includes(p.route) ? [0.25, `${p.route} route, but no vehicle is recorded.`] : [1, `${p.route || "Open competition"}, so no contract vehicle is needed.`];
    const same = (x: string) => x.toLowerCase() === v.toLowerCase();
    if (pr.vehicles.some(same)) return [1, `We hold ${v}.`];
    const holders = partners.filter(x => (x.vehicles || []).some(same));
    const team = [p.prime].concat(p.partners || []);
    const onTeam = holders.find(x => team.includes(x.id));
    if (onTeam) return [1, `${onTeam.name} holds ${v} and is on this pursuit.`];
    if (holders.length) return [0.5, `${holders[0].name} holds ${v} but is not on this pursuit yet.`];
    return [0, `Neither we nor a partner hold ${v}.`];
  } },
  { key: "partner", label: "Partner coverage", weight: 15, rule: (p, { partners }) => {
    const ids = Array.from(new Set([p.prime].concat(p.partners || []).filter(Boolean)));
    const team = ids.map(id => partners.find(x => x.id === id)).filter(Boolean) as PartnerLite[];
    if (!team.length) return [0, "No teaming partner on this pursuit yet."];
    const ready = team.find(x => x.ta === "Signed" && x.nda === "On file");
    if (ready) return [1, `${ready.name} has a signed teaming agreement and an NDA on file.`];
    const x = team[0];
    return [0.4, `${x.name} is on the team, but the agreement is ${x.ta.toLowerCase()} and the NDA is ${x.nda.toLowerCase()}.`];
  } },
  { key: "time", label: "Time to due date", weight: 10, rule: (p, { today }) => {
    if (RESPONDED_STAGES.includes(p.stage) || CLOSED_STAGES.includes(p.stage)) return [1, "Response is already in or the pursuit is closed, so timing is not penalized."];
    if (!ISO.test(p.due || "")) return [0, "No response due date recorded."];
    const n = daysBetween(today, p.due);
    if (n < 0) return [0, `The due date passed ${plural(-n, "day")} ago.`];
    if (n < 7) return [0.2, `${n === 0 ? "Due today" : `Only ${plural(n, "day")} left`}, which is too short for a strong response.`];
    if (n < 14) return [0.6, `${plural(n, "day")} left, which is tight.`];
    return [1, `${plural(n, "day")} left, enough time to respond.`];
  } }
];

export const SCORE_BANDS = [{ min: 80, label: "Strong", cls: "b-green" }, { min: 60, label: "Fair", cls: "b-amber" }, { min: 0, label: "Weak", cls: "b-red" }];
export const scoreBand = (n: number) => SCORE_BANDS.find(b => n >= b.min)!;

export interface Score { total: number; band: { min: number; label: string; cls: string }; factors: { key: string; label: string; weight: number; points: number; reason: string }[] }

export function scorePursuit(p: any, ctx: Ctx): Score {
  const factors = SCORE_RULES.map(r => {
    const [share, reason] = r.rule(p, ctx);
    return { key: r.key, label: r.label, weight: r.weight, points: Math.round(r.weight * share), reason };
  });
  const total = factors.reduce((s, f) => s + f.points, 0);
  return { total, band: scoreBand(total), factors };
}

export function getProfile(db: DB): Profile & { updatedAt: string | null; updatedBy: string | null } {
  const row = db.prepare("SELECT p.*, u.email AS updated_by_email FROM company_profile p LEFT JOIN users u ON u.id = p.updated_by WHERE p.id = 1").get() as any;
  if (!row) return { naics: [], setAsides: [], vehicles: [], updatedAt: null, updatedBy: null };
  return { naics: JSON.parse(row.naics), setAsides: JSON.parse(row.set_asides), vehicles: JSON.parse(row.vehicles), updatedAt: row.updated_at, updatedBy: row.updated_by_email || null };
}

export function saveProfile(db: DB, p: Profile, userId: number | null) {
  db.prepare(`INSERT INTO company_profile (id, naics, set_asides, vehicles, updated_by, updated_at) VALUES (1, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(id) DO UPDATE SET naics = excluded.naics, set_asides = excluded.set_asides, vehicles = excluded.vehicles, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(JSON.stringify(p.naics), JSON.stringify(p.setAsides), JSON.stringify(p.vehicles), userId);
}

/** Validates editor input. Accepts arrays or newline/comma separated text. */
export function cleanProfile(input: any): { profile: Profile; errors: Record<string, string> } {
  const src = input && typeof input === "object" ? input : {};
  const errors: Record<string, string> = {};
  const toList = (v: unknown, split: RegExp) => (Array.isArray(v) ? v : String(v ?? "").split(split)).map(x => String(x).trim()).filter(Boolean);
  const naics = Array.from(new Set(toList(src.naics, /[\s,;]+/)));
  const bad = naics.filter(c => !/^\d{6}$/.test(c));
  if (bad.length) errors.naics = `NAICS codes are 6 digits. Check ${bad.slice(0, 3).join(", ")}.`;
  else if (naics.length > 50) errors.naics = "List at most 50 NAICS codes.";
  const asides = toList(src.setAsides, /\n/);
  const badAside = asides.filter(s => !ELIGIBILITY.includes(s));
  if (badAside.length) errors.setAsides = `Choose from: ${ELIGIBILITY.join(", ")}.`;
  const vehicles = Array.from(new Set(toList(src.vehicles, /\n/)));
  if (vehicles.length > 30) errors.vehicles = "List at most 30 vehicles.";
  else if (vehicles.some(v => v.length > 160)) errors.vehicles = "Keep each vehicle name under 160 characters.";
  return { profile: { naics, setAsides: ELIGIBILITY.filter(s => asides.includes(s)), vehicles }, errors };
}

export function scoringContext(db: DB, profile?: Profile): Ctx {
  const partners = (db.prepare("SELECT id, name, vehicles, ta, nda FROM partners").all() as any[]).map(r => ({ ...r, vehicles: JSON.parse(r.vehicles || "[]") }));
  return { profile: profile || getProfile(db), partners, today: localToday() };
}

export function withScores<T extends Record<string, any>>(db: DB, pursuits: T[], profile?: Profile): (T & { score: Score })[] {
  const ctx = scoringContext(db, profile);
  return pursuits.map(p => ({ ...p, score: scorePursuit(p, ctx) }));
}
