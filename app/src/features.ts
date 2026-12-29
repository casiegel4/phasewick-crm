// Respond-by queue, follow-ups, company profile and dashboard routes.
// Nothing here sends anything: "Sent" only records that a person sent a response outside this app.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DB } from "./db.js";
import { activityScope, diff, logActivity, seesAllActivity, type Actor } from "./activity.js";
import { COLLECTIONS, can, canEditProfile, getOne, list, newId, ownPursuitSql, seesPursuit, type Role, type SessionUser } from "./records.js";
import { resolveCaps } from "./permissions.js";
import { ELIGIBILITY, cleanProfile, daysBetween, getProfile, localToday, saveProfile, withScores } from "./scoring.js";
import { OPEN_STAGES, RESPONDED_STAGES, stageSet, valuation } from "./pipeline.js";
import { aggregateFinancials } from "./financials.js";

declare module "fastify" {
  interface FastifyRequest { user: SessionUser | null; session: { tokenHash: string; csrf: string; method?: string } | null }
}

export const RB_KINDS = ["RFI", "Market Survey", "Sources sought", "Solicitation", "Partner request"];
/** Respond-by kinds grouped for the due and overdue views. Partner requests keep their own group so none disappear. */
export const RB_GROUPS = [
  { key: "rfi", label: "RFI / Market Survey / Sources Sought", kinds: ["RFI", "Market Survey", "Sources sought"] },
  { key: "solicitation", label: "Solicitation", kinds: ["Solicitation"] },
  { key: "partner", label: "Partner request", kinds: ["Partner request"] }
];
export const RB_STATUSES = ["New", "Drafting", "Ready for review", "Sent", "Skipped"];
export const DRAFT_NOTE = "Draft only: a person must review and edit before anything is sent.";
const DT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const RB_FIELDS = ["title", "kind", "org", "pursuit", "owner", "due", "status", "draft"];

// ---------- dashboard aggregation (read-only; pure helpers so the app and Worker suites can test them directly) ----------
export const TREND_WEEKS = 8;
/**
 * Counts dates into rolling 7-day buckets that end on `today`, oldest first: the last bucket is today and the six days before it.
 * Anything that is not a real YYYY-MM-DD date (a longer stamp counts by its date part), or is older than the window, is left out.
 * Pursuit dates are stamped in UTC while `today` is the server's local day, so a date one day ahead of `today` is a record made
 * this evening and counts in the newest bucket; anything further ahead is left out.
 */
export function weeklyCounts(dates: unknown[], today = localToday(), weeks = TREND_WEEKS): number[] {
  const out = new Array<number>(weeks).fill(0);
  for (const raw of dates) {
    const d = String(raw ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const diff = daysBetween(d, today);
    if (!Number.isFinite(diff) || diff < -1) continue;
    const ago = Math.max(0, diff);
    const i = weeks - 1 - Math.floor(ago / 7);
    if (i >= 0) out[i]++;
  }
  return out;
}
/** First day of each bucket weeklyCounts fills, oldest first. */
export function weekStarts(today = localToday(), weeks = TREND_WEEKS): string[] {
  const [y, m, d] = today.split("-").map(Number);
  return Array.from({ length: weeks }, (_, i) => new Date(Date.UTC(y, m - 1, d - (weeks - i) * 7 + 1)).toISOString().slice(0, 10));
}

export interface StageTotal { stage: string; open: boolean; count: number; value: number; placeholders: number }
/**
 * One row per pipeline stage, in board order, including stages with no pursuits. `value` adds up only real values under the
 * Financial tab's rule (valuation() in pipeline.ts); a $1 placeholder is counted in `placeholders` and never added to the dollars.
 * Closed stages (Won, Lost, No-bid) are flagged open: false so the browser can mute them. A pursuit in an unknown stage is left out.
 */
export function pipelineByStage(pursuits: { stage?: string; role?: string; contractType?: string; totalValue?: unknown; shareValue?: unknown }[]): StageTotal[] {
  const set = stageSet();
  const rows = new Map(set.all.map(stage => [stage, { stage, open: set.open.includes(stage), count: 0, value: 0, placeholders: 0 }]));
  for (const p of pursuits) {
    const st = String(p.stage || "");
    const row = rows.get(st);
    if (!row) continue;
    const v = valuation(p);
    row.count++;
    if (v.placeholder) row.placeholders++; else row.value += v.value;
  }
  return [...rows.values()].map(r => ({ ...r, value: Math.round(r.value * 100) / 100 }));
}

/** Respond-by times are local "YYYY-MM-DDTHH:MM" strings, as typed into a datetime-local input. */
export const dtTime = (s: string) => {
  const m = DT.exec(s || "");
  if (!m) return NaN;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d.getTime() : NaN;
};
const isClosed = (r: { status: string }) => r.status === "Sent" || r.status === "Skipped";
const bySoonest = (a: any, b: any) => (Number(isClosed(a)) - Number(isClosed(b))) || ((dtTime(a.due) || Infinity) - (dtTime(b.due) || Infinity));
export const urgency = (r: { status: string; due: string }, now = Date.now()) => {
  if (isClosed(r)) return "closed";
  const t = dtTime(r.due);
  if (isNaN(t)) return "later";
  const ms = t - now;
  return ms < 0 ? "late" : ms < 864e5 ? "soon" : ms < 3 * 864e5 ? "near" : "later";
};

const fromResponse = (r: any) => r && ({ id: r.id, kind: r.kind, title: r.title, org: r.org, pursuit: r.pursuit, owner: r.owner, due: r.due, status: r.status, draft: r.draft,
  sentBy: r.sent_by, sentOn: r.sent_on, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at });
const fromFollowup = (r: any) => r && ({ id: r.id, text: r.text, type: r.type, due: r.due, owner: r.owner, ownerUser: r.owner_user ?? null, ownerName: r.owner_name || "",
  partner: r.partner || "", contact: r.contact, pursuit: r.pursuit, notes: r.notes || "", done: !!r.done, doneOn: r.done_on,
  createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at });
const FU_SELECT = "SELECT f.*, u.name AS owner_name FROM followups f LEFT JOIN users u ON u.id = f.owner_user";
/**
 * WHERE conditions limiting Respond-by items (alias r) and follow-ups (alias f) to what `u` may see. Everything with viewTeam;
 * without it, only what the person added, what is assigned to them, and what belongs to a pursuit of their own (isOwnPursuit).
 * Leaving `u` out means the system itself (backups, timers). Every query that shows these to a person goes through here.
 */
export function responseScope(db: DB, u?: SessionUser | null): { sql: string; args: unknown[] } {
  if (!u || can.viewTeam(u)) return { sql: "1 = 1", args: [] };
  const own = ownPursuitSql(u);
  return { sql: `(r.created_by = ? OR r.owner = ? OR (r.owner <> '' AND r.owner = ?) OR r.pursuit IN (SELECT id FROM pursuits WHERE ${own.sql}))`, args: [u.id, String(u.id), myTeamId(db, u), ...own.args] };
}
export function followupScope(db: DB, u?: SessionUser | null): { sql: string; args: unknown[] } {
  if (!u || can.viewTeam(u)) return { sql: "1 = 1", args: [] };
  const own = ownPursuitSql(u);
  return { sql: `(f.created_by = ? OR f.owner_user = ? OR (f.owner_user IS NULL AND f.owner <> '' AND f.owner = ?) OR f.pursuit IN (SELECT id FROM pursuits WHERE ${own.sql}))`, args: [u.id, u.id, myTeamId(db, u), ...own.args] };
}
export const listResponses = (db: DB, u?: SessionUser | null) => { const s = responseScope(db, u); return (db.prepare(`SELECT r.* FROM responses r WHERE ${s.sql}`).all(...s.args) as any[]).map(fromResponse).sort(bySoonest); };
export const listFollowups = (db: DB, u?: SessionUser | null) => { const s = followupScope(db, u); return (db.prepare(`${FU_SELECT} WHERE ${s.sql} ORDER BY f.due, f.id`).all(...s.args) as any[]).map(fromFollowup); };
/** False when `id` names a pursuit `u` may not see, so nobody can link a record to it. An empty or unchanged link is always fine. */
export const mayLinkPursuit = (db: DB, u: SessionUser, id: unknown, before = "") => {
  if (!id || id === before || can.viewTeam(u)) return true;
  const row = db.prepare("SELECT created_by, owner FROM pursuits WHERE id = ?").get(id) as { created_by: number | null; owner: string } | undefined;
  return !!row && seesPursuit(u, { createdBy: row.created_by, owner: row.owner });
};
const getFollowup = (db: DB, id: string, u?: SessionUser | null) => { const s = followupScope(db, u); return fromFollowup(db.prepare(`${FU_SELECT} WHERE f.id = ? AND ${s.sql}`).get(id, ...s.args)); };
const getResponse = (db: DB, id: string, u?: SessionUser | null) => { const s = responseScope(db, u); return fromResponse(db.prepare(`SELECT r.* FROM responses r WHERE r.id = ? AND ${s.sql}`).get(id, ...s.args)); };
/** Per Respond-by group: open items (not sent or skipped) and how many of them are past their respond-by time. */
export const respondGroups = (responses: { kind: string; status: string; due: string }[], now = Date.now()) => RB_GROUPS.map(g => {
  const open = responses.filter(r => g.kinds.includes(r.kind) && !isClosed(r));
  return { key: g.key, label: g.label, kinds: g.kinds, open: open.length, overdue: open.filter(r => urgency(r, now) === "late").length };
});

/** Active users whose role can complete a follow-up (edit, all or own), so Viewers are never assigned one. Ids and names only, never emails. */
export const listAssignees = (db: DB) => {
  const edits = new Map<Role, boolean>();
  const canEdit = (role: Role) => { if (!edits.has(role)) edits.set(role, resolveCaps(db, role).edit !== false); return edits.get(role)!; };
  return (db.prepare("SELECT id, name, role FROM users WHERE active = 1 ORDER BY name, id").all() as { id: number; name: string; role: Role }[])
    .filter(u => canEdit(u.role)).map(({ id, name }) => ({ id, name }));
};
const isAssignee = (db: DB, id: number) => listAssignees(db).some(u => u.id === id);
export const FU_TYPES = ["Call", "Email", "Meeting", "Task"];
const FU_FIELDS = ["text", "type", "due", "ownerUser", "partner", "contact", "pursuit", "notes"];
const FU_LINKS = [["partner", "partners", "partner"], ["contact", "contacts", "contact"], ["pursuit", "pursuits", "pursuit"]] as const;
type Followup = NonNullable<ReturnType<typeof fromFollowup>>;
export const isOverdue = (f: { done: boolean; due: string }, today = localToday()) => !f.done && /^\d{4}-\d{2}-\d{2}$/.test(f.due) && f.due < today;
/** Rows from before migration 006 have no owner_user; they count as "mine" when their team owner has the user's name. */
const myTeamId = (db: DB, u: SessionUser) => ((db.prepare("SELECT id FROM team WHERE lower(name) = lower(?)").get(u.name) as any)?.id as string) || "";
export const isMine = (f: Followup, u: SessionUser, teamId: string) => f.ownerUser === u.id || (f.ownerUser == null && !!teamId && f.owner === teamId);
/** The owner of a follow-up may complete it even when their role edits only their own records. */
export const completeRec = (f: Followup, u: SessionUser) => (f.ownerUser === u.id ? { createdBy: u.id } : f);

export function cleanFollowup(db: DB, input: any, partial: boolean) {
  const src = input && typeof input === "object" ? input : {};
  const values: Record<string, any> = {}, errors: Record<string, string> = {};
  const take = (k: string) => (partial && !(k in src) ? undefined : String(src[k] ?? "").trim());
  const t = take("text"); if (t !== undefined) { if (!t) errors.text = "Describe the follow-up."; else if (t.length > 200) errors.text = "Keep it under 200 characters."; values.text = t; }
  const ty = take("type"); if (ty !== undefined) { const v = ty || "Task"; if (!FU_TYPES.includes(v)) errors.type = `Choose one of: ${FU_TYPES.join(", ")}.`; values.type = v; }
  const d = take("due"); if (d !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d + "T00:00:00Z")) || new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d) errors.due = "Enter a valid due date (YYYY-MM-DD)."; values.due = d; }
  if (!partial || "ownerUser" in src) {
    const raw = src.ownerUser;
    const n = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw.trim())) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n <= 0 || !isAssignee(db, n)) errors.ownerUser = "Choose an owner from the user list.";
    values.ownerUser = n;
  }
  for (const [key, table, noun] of FU_LINKS) {
    const v = take(key);
    if (v === undefined) continue;
    if ((src[key] != null && typeof src[key] !== "string") || v.length > 60 || (v && !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(v))) errors[key] = `That ${noun} does not exist.`;
    values[key] = v;
  }
  const n = take("notes"); if (n !== undefined) { if (n.length > 2000) errors.notes = "Keep notes under 2,000 characters."; values.notes = n; }
  return { values, errors };
}

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;

// ---------- touchpoints ----------
// A touchpoint is one entry in the contact's log list: { id, d, type, by, text } plus the follow-up it completed, if any.
export const TP_METHODS = ["Call", "Email", "Meeting", "Event", "Note"];

/** Validates a new touchpoint for one contact. A linked follow-up must belong to that contact and still be open. */
export function cleanTouchpoint(db: DB, contactId: string, input: any, u?: SessionUser | null) {
  const src = input && typeof input === "object" ? input : {};
  const errors: Record<string, string> = {};
  const date = String(src.date ?? "").trim(), method = String(src.method ?? "").trim(), notes = String(src.notes ?? "").trim();
  if (!isDate(date)) errors.date = "Enter a valid date (YYYY-MM-DD).";
  if (!TP_METHODS.includes(method)) errors.method = `Choose one of: ${TP_METHODS.join(", ")}.`;
  if (notes.length > 1000) errors.notes = "Keep notes under 1,000 characters.";
  const raw = src.followup ?? "";
  const followup = typeof raw === "string" ? raw.trim() : "";
  if (typeof raw !== "string" || followup.length > 60) errors.followup = "That follow-up does not exist.";
  else if (followup) {
    const f = getFollowup(db, followup, u);
    if (!f || f.contact !== contactId) errors.followup = "Pick an open follow-up for this contact.";
    else if (f.done) errors.followup = "That follow-up is already done.";
  }
  return { values: { date, method, notes, followup }, errors };
}

/** Query filters for GET /api/followups: scope=mine|all, status=open|done|all, overdue=1, and partner/contact/pursuit ids. */
export function filterFollowups(list: Followup[], q: Record<string, unknown>, u: SessionUser, teamId: string, today = localToday()) {
  const status = String(q.status || "all"), mine = q.scope === "mine", overdue = q.overdue === "1" || q.overdue === "true";
  return list.filter(f => (!mine || isMine(f, u, teamId)) && (status === "open" ? !f.done : status === "done" ? f.done : true) && (!overdue || isOverdue(f, today))
    && FU_LINKS.every(([k]) => !q[k] || (f as any)[k] === String(q[k])));
}

export function cleanResponse(db: DB, input: any, partial: boolean) {
  const src = input && typeof input === "object" ? input : {};
  const values: Record<string, string> = {}, errors: Record<string, string> = {};
  const take = (k: string) => (partial && !(k in src) ? undefined : String(src[k] ?? "").trim());
  const t = take("title"); if (t !== undefined) { if (!t) errors.title = "Title is required."; else if (t.length > 120) errors.title = "Keep it under 120 characters."; values.title = t; }
  const k = take("kind"); if (k !== undefined) { if (!RB_KINDS.includes(k)) errors.kind = `Choose one of: ${RB_KINDS.join(", ")}.`; values.kind = k; }
  const d = take("due"); if (d !== undefined) { const v = d.slice(0, 16); if (isNaN(dtTime(v))) errors.due = "Enter a valid date and time (YYYY-MM-DDTHH:MM)."; values.due = v; }
  // Owner may be a real user (assignee id, as Follow-ups) or a legacy team-member id from older rows.
  const o = take("owner");
  if (o !== undefined) {
    if (!o) errors.owner = "Choose an owner.";
    else if (db.prepare("SELECT 1 FROM team WHERE id = ?").get(o)) values.owner = o;
    else if (/^\d+$/.test(o) && isAssignee(db, Number(o))) values.owner = o;
    else errors.owner = "Choose an owner from the user list.";
  }
  const s = take("status"); if (s !== undefined) { const v = s || "New"; if (!RB_STATUSES.includes(v)) errors.status = `Choose one of: ${RB_STATUSES.join(", ")}.`; values.status = v; }
  const g = take("org"); if (g !== undefined) { if (g.length > 80) errors.org = "Keep it under 80 characters."; values.org = g; }
  const p = take("pursuit"); if (p !== undefined) { if (p && !db.prepare("SELECT 1 FROM pursuits WHERE id = ?").get(p)) errors.pursuit = "That pursuit does not exist."; values.pursuit = p; }
  if ("draft" in src) { const v = String(src.draft ?? "").trim(); if (v.length > 4000) errors.draft = "Keep the draft under 4,000 characters."; values.draft = v; }
  return { values, errors };
}

export interface Helpers { requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>; deny: (reply: FastifyReply, msg?: string) => unknown; actorOf: (req: FastifyRequest) => Actor }

/** Sensitive routes also take this: null when the session passed the step-up check lately, else the 403 that asks for it. */
export interface StepUpHelper { stepUpDenied: (req: FastifyRequest, reply: FastifyReply) => FastifyReply | null }

export function registerFeatureRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, fields: Record<string, string>) => reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });
  const modifyMsg = (u: SessionUser, verb = "edit", cap: "edit" | "delete" = "edit") => (can[cap](u, { createdBy: u.id }) ? `Members can ${verb} only items they added.` : `Your role cannot ${verb} items.`);

  // ---------- respond-by ----------
  app.get("/api/responses", pre, async req => listResponses(db, req.user!));

  app.post("/api/responses", pre, async (req, reply) => {
    if (!can.create(req.user!)) return deny(reply, "Your role cannot add items.");
    const { values, errors } = cleanResponse(db, { status: "New", ...(req.body as any || {}) }, false);
    if (!mayLinkPursuit(db, req.user!, values.pursuit)) errors.pursuit = "That pursuit does not exist.";
    if (values.status === "Sent") errors.status = "New items cannot start as Sent. Add the item, then use Mark as sent.";
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("r");
    db.transaction(() => {
      db.prepare("INSERT INTO responses (id, kind, title, org, pursuit, owner, due, status, draft, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, values.kind, values.title, values.org, values.pursuit, values.owner, values.due, values.status, values.draft || "", req.user!.id);
      logActivity(db, actorOf(req), "create", "response", id, `Added respond-by item "${values.title}"`, values);
    })();
    return reply.code(201).send(getResponse(db, id));
  });

  app.put("/api/responses/:id", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!));
    const before = getResponse(db, id, req.user!);
    if (!before || !can.edit(req.user!, before)) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanResponse(db, req.body, true);
    if (!mayLinkPursuit(db, req.user!, values.pursuit, before.pursuit)) errors.pursuit = "That pursuit does not exist.";
    if (values.status === "Sent" && before.status !== "Sent") errors.status = "Use Mark as sent to record a sent response.";
    if (Object.keys(errors).length) return bad(reply, errors);
    if (values.draft && before.status === "New" && !("status" in values)) values.status = "Drafting";
    const merged = { ...before, ...values };
    if (merged.status !== "Sent") { merged.sentBy = ""; merged.sentOn = ""; }
    const changes = diff(before, merged, [...RB_FIELDS, "sentBy", "sentOn"]);
    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare("UPDATE responses SET kind = ?, title = ?, org = ?, pursuit = ?, owner = ?, due = ?, status = ?, draft = ?, sent_by = ?, sent_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
        .run(merged.kind, merged.title, merged.org, merged.pursuit, merged.owner, merged.due, merged.status, merged.draft, merged.sentBy, merged.sentOn, id);
      const keys = Object.keys(changes);
      const summary = keys.length === 1 && keys[0] === "draft" ? `Saved draft for "${merged.title}"` : `Edited respond-by item "${merged.title}": ${keys.join(", ")}`;
      logActivity(db, actorOf(req), "edit", "response", id, summary, changes);
    })();
    return getResponse(db, id);
  });

  app.post("/api/responses/:id/status", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!, "change"));
    const before = getResponse(db, id, req.user!);
    if (!before || !can.edit(req.user!, before)) return reply.code(404).send({ error: "Not found." });
    const body = (req.body || {}) as any;
    const status = String(body.status || "");
    if (!RB_STATUSES.includes(status)) return bad(reply, { status: `Choose one of: ${RB_STATUSES.join(", ")}.` });
    if (status === "Sent" && body.confirm !== true) return reply.code(400).send({ error: "Confirm that a person already sent this response outside the app. Nothing is sent from here.", fields: { confirm: "Required to mark as sent." } });
    if (status === before.status) return { item: before, previous: before.status, nothingSent: true };
    const sentBy = status === "Sent" ? req.user!.name : "", sentOn = status === "Sent" ? localToday() : "";
    db.transaction(() => {
      db.prepare("UPDATE responses SET status = ?, sent_by = ?, sent_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(status, sentBy, sentOn, id);
      const summary = status === "Sent" ? `Marked "${before.title}" as sent (recorded only; nothing was sent by the app)` : `Status of "${before.title}" moved from ${before.status} to ${status}${body.undo ? " (undo)" : ""}`;
      logActivity(db, actorOf(req), "status", "response", id, summary, { status: { from: before.status, to: status } });
    })();
    return {
      item: getResponse(db, id), previous: before.status, nothingSent: true,
      message: status === "Sent" ? "Recorded as sent. Nothing was sent by this app." : `Status set to ${status}.`
    };
  });

  app.delete("/api/responses/:id", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.delete(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!, "delete", "delete"));
    const before = getResponse(db, id, req.user!);
    if (!before || !can.delete(req.user!, before)) return reply.code(404).send({ error: "Not found." });
    db.transaction(() => {
      db.prepare("DELETE FROM responses WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "response", id, `Deleted respond-by item "${before.title}"`, Object.fromEntries(RB_FIELDS.map(k => [k, (before as any)[k]])));
    })();
    return { ok: true };
  });

  // ---------- follow-ups ----------
  const noLink = (v: Record<string, any>) => !FU_LINKS.some(([k]) => v[k]);
  const linkMsg = "Link the follow-up to a partner, contact or pursuit.";
  app.get("/api/followups", pre, async req => {
    const q = (req.query || {}) as Record<string, unknown>;
    const all = listFollowups(db, req.user!);
    return Object.keys(q).length ? filterFollowups(all, q, req.user!, myTeamId(db, req.user!)) : all;
  });

  app.post("/api/followups", pre, async (req, reply) => {
    if (!can.create(req.user!)) return deny(reply, "Your role cannot add follow-ups.");
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as any;
    const { values, errors } = cleanFollowup(db, { ownerUser: req.user!.id, ...body }, false);
    if (!mayLinkPursuit(db, req.user!, values.pursuit)) errors.pursuit = "That pursuit does not exist.";
    if (noLink(values) && !errors.partner && !errors.contact && !errors.pursuit) errors.pursuit = linkMsg;
    if (Object.keys(errors).length) return bad(reply, errors);
    const id = newId("f");
    db.transaction(() => {
      db.prepare("INSERT INTO followups (id, text, type, due, owner_user, partner, contact, pursuit, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, values.text, values.type, values.due, values.ownerUser, values.partner, values.contact, values.pursuit, values.notes, req.user!.id);
      logActivity(db, actorOf(req), "create", "followup", id, `Added follow-up "${values.text}"`, values);
    })();
    return reply.code(201).send(getFollowup(db, id));
  });

  app.put("/api/followups/:id", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!));
    const before = getFollowup(db, id, req.user!);
    if (!before || !can.edit(req.user!, before)) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanFollowup(db, req.body, true);
    if (!mayLinkPursuit(db, req.user!, values.pursuit, before.pursuit)) errors.pursuit = "That pursuit does not exist.";
    const merged = { ...before, ...values };
    if (FU_LINKS.some(([k]) => k in values) && noLink(merged) && !errors.partner && !errors.contact && !errors.pursuit) errors.pursuit = linkMsg;
    if (Object.keys(errors).length) return bad(reply, errors);
    const changes = diff(before, merged, FU_FIELDS);
    if (!Object.keys(changes).length) return before;
    db.transaction(() => {
      db.prepare("UPDATE followups SET text = ?, type = ?, due = ?, owner_user = ?, partner = ?, contact = ?, pursuit = ?, notes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
        .run(merged.text, merged.type, merged.due, merged.ownerUser, merged.partner, merged.contact, merged.pursuit, merged.notes, id);
      logActivity(db, actorOf(req), "edit", "followup", id, `Edited follow-up "${merged.text}": ${Object.keys(changes).join(", ")}`, changes);
    })();
    return getFollowup(db, id);
  });

  app.delete("/api/followups/:id", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.delete(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!, "delete", "delete"));
    const before = getFollowup(db, id, req.user!);
    if (!before || !can.delete(req.user!, before)) return reply.code(404).send({ error: "Not found." });
    db.transaction(() => {
      db.prepare("DELETE FROM followups WHERE id = ?").run(id);
      logActivity(db, actorOf(req), "delete", "followup", id, `Deleted follow-up "${before.text}"`, Object.fromEntries(FU_FIELDS.map(k => [k, (before as any)[k]])));
    })();
    return { ok: true };
  });

  app.post("/api/followups/:id/done", pre, async (req, reply) => {
    const id = (req.params as any).id;
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, modifyMsg(req.user!, "change"));
    const before = getFollowup(db, id, req.user!);
    if (!before || !can.edit(req.user!, completeRec(before, req.user!))) return reply.code(404).send({ error: "Not found." });
    const done = (req.body as any)?.done !== false;
    if (done === before.done) return before;
    db.transaction(() => {
      db.prepare("UPDATE followups SET done = ?, done_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(done ? 1 : 0, done ? localToday() : "", id);
      logActivity(db, actorOf(req), "edit", "followup", id, `${done ? "Completed" : "Reopened"} follow-up "${before.text}"`, { done: { from: before.done, to: done } });
    })();
    return getFollowup(db, id);
  });

  // ---------- touchpoints ----------
  // Logging a touchpoint linked to a follow-up completes that one follow-up, in the same transaction. Nothing else is completed:
  // other follow-ups for the contact stay open, and opening or viewing a record never logs anything.
  app.post("/api/contacts/:id/touchpoints", pre, async (req, reply) => {
    if (!can.create(req.user!)) return deny(reply, "Your role cannot log touchpoints.");
    const id = String((req.params as any).id);
    const contact = getOne(db, COLLECTIONS.contacts, id);
    // Same own-rights 404 as partners/contacts/pursuits: missing and uneditable look identical; write nothing.
    if (!contact || !can.edit(req.user!, contact)) return reply.code(404).send({ error: "Not found." });
    const { values, errors } = cleanTouchpoint(db, id, req.body, req.user!);
    if (Object.keys(errors).length) return bad(reply, errors);
    const fu = values.followup ? getFollowup(db, values.followup) : null;
    if (fu && !can.edit(req.user!, completeRec(fu, req.user!))) return deny(reply, "Your role cannot complete that follow-up. Log the touchpoint without it, or ask its owner.");
    const entry = { id: newId("t"), d: values.date, type: values.method, by: req.user!.name, text: values.notes, ...(fu ? { followup: fu.id } : {}) };
    db.transaction(() => {
      db.prepare("UPDATE contacts SET log = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(JSON.stringify([entry, ...(contact.log || [])]), id);
      logActivity(db, actorOf(req), "touchpoint", "contact", id, `Logged a ${values.method.toLowerCase()} touchpoint with "${contact.name}"${fu ? `, completing follow-up "${fu.text}"` : ""}`,
        { date: values.date, method: values.method, ...(fu ? { followup: fu.id } : {}) });
      if (fu) {
        db.prepare("UPDATE followups SET done = 1, done_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(localToday(), fu.id);
        logActivity(db, actorOf(req), "edit", "followup", fu.id, `Completed follow-up "${fu.text}" by logging a touchpoint`, { done: { from: false, to: true }, touchpoint: entry.id });
      }
    })();
    return reply.code(201).send({ touchpoint: entry, contact: getOne(db, COLLECTIONS.contacts, id), followup: fu ? getFollowup(db, fu.id) : null });
  });

  // ---------- company profile ----------
  app.get("/api/profile", pre, async req => ({ profile: getProfile(db), eligibility: ELIGIBILITY, canEdit: canEditProfile(req.user!) }));

  app.put("/api/profile", pre, async (req, reply) => {
    if (!canEditProfile(req.user!)) return deny(reply, "Your role cannot edit the company profile.");
    const { profile, errors } = cleanProfile(req.body);
    if (Object.keys(errors).length) return bad(reply, errors);
    const before = getProfile(db);
    const pursuits = list(db, COLLECTIONS.pursuits);
    const oldScores = new Map(withScores(db, pursuits, before).map(p => [p.id, p.score.total]));
    const shown = new Set(pursuits.filter(p => seesPursuit(req.user!, p)).map(p => p.id));
    const changes = diff({ ...before }, { ...profile }, ["naics", "setAsides", "vehicles"]);
    const rescored = withScores(db, pursuits, profile);
    const moved = rescored.filter(p => oldScores.get(p.id) !== p.score.total).map(p => ({ id: p.id, title: p.title, from: oldScores.get(p.id), to: p.score.total }));
    if (Object.keys(changes).length) {
      db.transaction(() => {
        saveProfile(db, profile, req.user!.id);
        logActivity(db, actorOf(req), "profile_edit", "profile", "1", `Edited company profile: ${Object.keys(changes).join(", ")}. ${moved.length} match ${moved.length === 1 ? "score" : "scores"} changed.`, changes);
      })();
    }
    return { profile: getProfile(db), changed: Object.keys(changes), rescored: moved.filter(m => shown.has(m.id)), scores: Object.fromEntries(rescored.filter(p => shown.has(p.id)).map(p => [p.id, p.score])) };
  });

  // ---------- dashboard ----------
  app.get("/api/dashboard", pre, async req => {
    const u = req.user!;
    const today = localToday();
    const days = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? daysBetween(today, iso) : NaN);
    const pursuits = withScores(db, list(db, COLLECTIONS.pursuits).filter(p => seesPursuit(u, p)));
    const open = pursuits.filter(p => OPEN_STAGES.includes(p.stage));
    const byDue = (a: any, b: any) => (days(a.due) || Infinity) - (days(b.due) || Infinity);
    const due30 = open.filter(p => !RESPONDED_STAGES.includes(p.stage) && days(p.due) >= 0 && days(p.due) <= 30).sort(byDue);
    const allFus = listFollowups(db, u);
    const fus = allFus.filter(f => !f.done);
    const lateFu = fus.filter(f => days(f.due) < 0);
    const soonFu = fus.filter(f => days(f.due) <= 7).sort(byDue);
    // The same list narrowed to the signed-in person's own follow-ups, for the card's Mine view.
    const myTeam = myTeamId(db, u);
    const soonMine = soonFu.filter(f => isMine(f, u, myTeam));
    const responses = listResponses(db, u);
    const openRb = responses.filter(r => !isClosed(r));
    const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
    const closed12 = pursuits.filter(p => (p.stage === "Won" || p.stage === "Lost") && p.closed >= yearAgo);
    const won = closed12.filter(p => p.stage === "Won").length;
    const lite = (p: any) => ({ id: p.id, title: p.title, agency: p.agency, stage: p.stage, role: p.role, setAside: p.setAside, due: p.due, owner: p.owner, score: { total: p.score.total, band: p.score.band } });
    const best = open.slice().sort((a, b) => (b.score.total - a.score.total) || byDue(a, b)).slice(0, 5).map(lite);
    const all = seesAllActivity(u), scope = activityScope(u);
    const recent = (db.prepare(`SELECT id, at, user_id, user_email, action, entity, entity_id, summary FROM activity_log
      WHERE action NOT IN ('login', 'logout', 'failed_login', 'lockout') AND ${scope.sql} ORDER BY id DESC LIMIT 8`).all(...scope.args) as any[]);
    return {
      today,
      counts: {
        openPursuits: open.length, prime: open.filter(p => p.role === "Prime").length, sub: open.filter(p => p.role === "Sub").length,
        due30: due30.length, dueThisWeek: due30.filter(p => days(p.due) <= 7).length,
        followupsOverdue: lateFu.length, followupsOpen: fus.length,
        respondOpen: openRb.length, respondUrgent: openRb.filter(r => ["late", "soon"].includes(urgency(r))).length,
        winRate: closed12.length ? Math.round((won / closed12.length) * 100) : null, won, lost: closed12.length - won
      },
      bestMatches: best,
      respondNext: openRb.slice(0, 3),
      respondGroups: respondGroups(responses),
      upcoming: due30.slice(0, 8).map(lite),
      followupsDue: { total: soonFu.length, items: soonFu.slice(0, 8) },
      followupsDueMine: { total: soonMine.length, items: soonMine.slice(0, 8) },
      recentActivity: { scope: all ? "team" : "mine", items: recent },
      // Counts only (no names, no activity-log rows), over the records this person may see.
      trends: {
        weeks: weekStarts(today),
        pursuitsCreated: weeklyCounts(pursuits.map(p => p.created), today),
        pursuitsClosed: weeklyCounts(pursuits.filter(p => p.stage === "Won" || p.stage === "Lost").map(p => p.closed), today),
        followupsDone: weeklyCounts(allFus.filter(f => f.done).map(f => f.doneOn), today),
        responsesSent: weeklyCounts(responses.filter(r => r.status === "Sent").map(r => r.sentOn), today)
      },
      pipelineByStage: pipelineByStage(pursuits),
      tcvByFy: aggregateFinancials(pursuits, "fy").buckets,
    };
  });
}
