// Partner extras: how many pursuits we went after with each partner, the capability a partner contributed to each of them,
// and the follow-ups made automatically before a teaming agreement or NDA expires. Shared by app/src/app.ts and the Worker.
import type { FastifyInstance, FastifyReply } from "fastify";
import type { DB } from "./db.js";
import { logActivity, type Actor } from "./activity.js";
import { COLLECTIONS, ORDINARY_NOTE, can, getOne, legacyPursuitId, namesTitle, newId, seesPursuit, titleKey, type SessionUser } from "./records.js";
import { daysBetween, isHttpUrl, localToday } from "./pipeline.js";
import { listAssignees, type Helpers } from "./features.js";

// ---------- joint pursuits ----------
type PursuitLite = { id: string; title: string; stage: string; prime: string; partners: string[] };
/** Every pursuit, or only those `u` may see when a person is given. */
const pursuitsLite = (db: DB, u?: SessionUser | null): PursuitLite[] => (db.prepare("SELECT id, title, stage, prime, partners, created_by, owner FROM pursuits").all() as any[])
  .filter(r => !u || seesPursuit(u, { createdBy: r.created_by, owner: r.owner }))
  .map(r => ({ id: r.id, title: r.title, stage: r.stage, prime: r.prime || "", partners: JSON.parse(r.partners || "[]") }));

/** On the pursuit's team, as its prime or a teaming partner. A No-bid pursuit was never pursued, so it does not count. */
export const isJoint = (p: { stage: string; prime: string; partners: string[] }, partnerId: string) =>
  p.stage !== "No-bid" && (p.prime === partnerId || p.partners.includes(partnerId));

export interface Contribution { capability: string; writeup: string; updatedAt: string }

const linked = (h: any) => !!h && typeof h === "object" && Object.hasOwn(h, "pursuitId");
const unlink = (h: any) => { if (!linked(h)) return h; const { pursuitId, ...rest } = h; return rest; };

/** Partner history as `user` may see it. The stored pursuit link is always stripped. A person who may not see every pursuit loses
 * each entry linked to a pursuit they cannot see (or one that is gone or unclear) and each entry that names a hidden pursuit. */
function historyView(db: DB, user: SessionUser | null | undefined) {
  if (!user || can.viewTeam(user)) return (_id: string, history: unknown) => Array.isArray(history) ? history.map(unlink) : history;
  const all = db.prepare("SELECT id, title, owner, created_by FROM pursuits").all() as { id: string; title: string; owner: string; created_by: number | null }[];
  const shown = new Set(all.filter(p => seesPursuit(user, { createdBy: p.created_by, owner: p.owner })).map(p => p.id));
  const hidden = all.filter(p => !shown.has(p.id)).map(p => titleKey(p.title));
  return (partnerId: string, history: unknown) => !Array.isArray(history) ? [] : history.filter(h => {
    if (typeof h?.text !== "string") return false;
    const id = linked(h) ? h.pursuitId || "" : legacyPursuitId(partnerId, h.text, all);
    if (id !== null && !shown.has(id)) return false;
    if (id === null && ORDINARY_NOTE.test(h.text)) return true;
    const text = h.text.toLowerCase();
    return !hidden.some(t => namesTitle(text, t));
  }).map(unlink);
}

/** For the pursuits `user` may see (all of them when no user is given): adds `jointPursuits` (how many pursuits we went after together) and `contributions` (per joint pursuit id) to each partner. */
export function withPartnerStats<T extends { id: string }>(db: DB, partners: T[], user?: SessionUser | null): (T & { jointPursuits: number; contributions: Record<string, Contribution> })[] {
  const pursuits = pursuitsLite(db, user), history = historyView(db, user);
  const rows = db.prepare("SELECT partner, pursuit, capability, writeup, updated_at FROM partner_contributions").all() as any[];
  return partners.map(p => {
    const joint = new Set(pursuits.filter(x => isJoint(x, p.id)).map(x => x.id));
    const contributions: Record<string, Contribution> = {};
    for (const r of rows) if (r.partner === p.id && joint.has(r.pursuit)) contributions[r.pursuit] = { capability: r.capability, writeup: r.writeup, updatedAt: r.updated_at };
    return { ...p, ...("history" in p ? { history: history(p.id, p.history) } : {}), jointPursuits: joint.size, contributions };
  });
}

/** Checks a capability-contributed entry: free text (usually one of the partner's capabilities) and an optional http(s) write-up link. */
export function cleanContribution(input: unknown) {
  const src = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const errors: Record<string, string> = {};
  const text = (k: string) => (src[k] == null ? "" : typeof src[k] === "string" ? (src[k] as string).trim() : null);
  const capability = text("capability"), writeup = text("writeup");
  if (capability === null) errors.capability = "Enter the capability as text.";
  else if (capability.length > 200) errors.capability = "Keep it under 200 characters.";
  if (writeup === null || (writeup && (writeup.length > 2000 || !isHttpUrl(writeup)))) errors.writeup = "Use a full link that starts with https:// or http://.";
  return { values: { capability: capability || "", writeup: writeup || "" }, errors };
}

// ---------- agreement expiry follow-ups ----------
export const REMINDER_KEY = "agreement_reminder_days";
export const REMINDER_DEFAULT = 60;
export const REMINDER_MAX = 365;
const AGREEMENTS = [["ta", "teaming agreement"], ["nda", "NDA"]] as const;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (d: string) => ISO.test(d) && !isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

/** Days before an expiration date that the follow-up is made. Set by an Admin in Settings; 60 when unset. */
export function reminderDays(db: DB): number {
  const n = Number((db.prepare("SELECT value FROM settings WHERE key = ?").get(REMINDER_KEY) as any)?.value);
  return Number.isInteger(n) && n >= 1 && n <= REMINDER_MAX ? n : REMINDER_DEFAULT;
}

/** The automatic entries record no user, so only the account owner sees them in the activity log. */
const SYSTEM: Actor = { id: null, email: "" };

/**
 * Makes one follow-up for each teaming agreement or NDA whose expiration date is within the reminder lead time (or past),
 * linked to the partner so it shows in Follow-ups due. Idempotent: the agreement_reminders ledger is keyed on partner,
 * agreement and date, so a rerun adds nothing and a new date adds one. When a date changes or is cleared, the open automatic
 * follow-up for the old date is marked done and every ledger row for an old date is deleted, including ones the user completed
 * or deleted, so a date that comes back gets a fresh follow-up; while the date is unchanged, one the user completed or deleted
 * keeps its row and is not made again. Follow-ups not in the ledger (made by hand) are never touched.
 * Consortium rows have no agreements in the UI and get no new follow-ups.
 * Runs from the Node timer, the Worker cron, on partner save (`partnerId`) and when the lead time changes. Returns the new follow-up ids.
 */
export function syncAgreementFollowups(db: DB, opts: { partnerId?: string; today?: string } = {}): string[] {
  const today = opts.today || localToday(), lead = reminderDays(db);
  const partners = db.prepare(`SELECT id, name, type, ta_expires, nda_expires, created_by FROM partners${opts.partnerId ? " WHERE id = ?" : ""}`).all(...(opts.partnerId ? [opts.partnerId] : [])) as any[];
  const assignees = new Set(listAssignees(db).map(u => u.id));
  const stale = db.prepare("SELECT f.id, f.text, r.expires FROM agreement_reminders r JOIN followups f ON f.id = r.followup WHERE r.partner = ? AND r.kind = ? AND r.expires <> ? AND f.done = 0");
  const dropOld = db.prepare("DELETE FROM agreement_reminders WHERE partner = ? AND kind = ? AND expires <> ?");
  const made: string[] = [];
  for (const p of partners) {
    for (const [kind, noun] of AGREEMENTS) {
      const expires = String(p[`${kind}_expires`] || "");
      for (const old of stale.all(p.id, kind, expires) as { id: string; text: string; expires: string }[]) {
        const why = expires ? `changed to ${expires}` : "cleared";
        db.transaction(() => {
          db.prepare("UPDATE followups SET done = 1, done_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND done = 0").run(today, old.id);
          logActivity(db, SYSTEM, "edit", "followup", old.id, `Completed follow-up "${old.text}" automatically: the ${noun} expiration date was ${why} (was ${old.expires})`,
            { done: { from: false, to: true }, partner: p.id, agreement: kind, expires: { from: old.expires, to: expires } });
        })();
      }
      dropOld.run(p.id, kind, expires);
      if (p.type === "Consortium") continue;
      if (!isDate(expires) || daysBetween(today, expires) > lead) continue;
      if (db.prepare("SELECT 1 FROM agreement_reminders WHERE partner = ? AND kind = ? AND expires = ?").get(p.id, kind, expires)) continue;
      const id = newId("f"), start = addDays(expires, -lead), due = start > today ? start : today;
      const text = `Renew ${noun} with ${p.name}`.slice(0, 200);
      const notes = `Added automatically ${lead} days before the ${noun} expires on ${expires}.`;
      const owner = assignees.has(p.created_by) ? p.created_by : null;
      db.transaction(() => {
        db.prepare("INSERT INTO followups (id, text, type, due, owner_user, partner, notes, created_by) VALUES (?, ?, 'Task', ?, ?, ?, ?, NULL)").run(id, text, due, owner, p.id, notes);
        db.prepare("INSERT INTO agreement_reminders (partner, kind, expires, followup) VALUES (?, ?, ?, ?)").run(p.id, kind, expires, id);
        logActivity(db, SYSTEM, "create", "followup", id, `Added follow-up "${text}" automatically: the ${noun} expires on ${expires}`, { partner: p.id, agreement: kind, expires, due, leadDays: lead });
      })();
      made.push(id);
    }
  }
  return made;
}

/** Node app timer: one sweep at start, then every `everyMs`. The timer does not keep the process alive. */
export function startAgreementTimer(db: DB, log: (msg: string) => void, everyMs = 6 * 36e5) {
  const run = () => {
    try { const n = syncAgreementFollowups(db).length; if (n) log(`Added ${n} agreement expiry follow-up${n === 1 ? "" : "s"}.`); }
    catch (err) { log(`Agreement expiry follow-ups failed: ${String((err as Error)?.message || err)}`); }
  };
  run();
  const t = setInterval(run, everyMs);
  t.unref?.();
  return t;
}

// ---------- routes ----------
export function registerPartnerRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, fields: Record<string, string>) => reply.code(400).send({ error: Object.keys(fields).length === 1 ? "Please fix the highlighted field." : "Please fix the highlighted fields.", fields });

  // The capability a partner contributed to one joint pursuit. Sending both fields empty clears the entry.
  app.put("/api/partners/:id/contributions/:pursuit", pre, async (req, reply) => {
    const { id, pursuit: pursuitId } = req.params as { id: string; pursuit: string };
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit partners.");
    const partner = getOne(db, COLLECTIONS.partners, id);
    if (!partner || !can.edit(req.user!, partner)) return reply.code(404).send({ error: "Not found." });
    const pursuit = pursuitsLite(db, req.user!).find(p => p.id === pursuitId);
    if (!pursuit) return reply.code(404).send({ error: "That pursuit does not exist." });
    if (!isJoint(pursuit, id)) return reply.code(400).send({ error: "This partner is not on that pursuit's team." });
    const { values, errors } = cleanContribution(req.body);
    if (Object.keys(errors).length) return bad(reply, errors);
    const before = db.prepare("SELECT capability, writeup FROM partner_contributions WHERE partner = ? AND pursuit = ?").get(id, pursuitId) as { capability: string; writeup: string } | undefined;
    const from = before || { capability: "", writeup: "" };
    const changes = Object.fromEntries((["capability", "writeup"] as const).filter(k => from[k] !== values[k]).map(k => [k, { from: from[k], to: values[k] }]));
    if (Object.keys(changes).length) {
      db.transaction(() => {
        if (!values.capability && !values.writeup) db.prepare("DELETE FROM partner_contributions WHERE partner = ? AND pursuit = ?").run(id, pursuitId);
        else if (before) db.prepare("UPDATE partner_contributions SET capability = ?, writeup = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE partner = ? AND pursuit = ?").run(values.capability, values.writeup, req.user!.id, id, pursuitId);
        else db.prepare("INSERT INTO partner_contributions (id, partner, pursuit, capability, writeup, updated_by) VALUES (?, ?, ?, ?, ?, ?)").run(newId("c"), id, pursuitId, values.capability, values.writeup, req.user!.id);
        const note = values.capability ? `Capability on "${pursuit.title}": ${values.capability}.` : `Cleared the capability on "${pursuit.title}".`;
        const history = [{ d: localToday(), by: req.user!.name, text: note, pursuitId }, ...(partner.history || [])].slice(0, 200);
        db.prepare("UPDATE partners SET history = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(JSON.stringify(history), id);
        logActivity(db, actorOf(req), "edit", "partner", id, `Edited partner "${partner.name}": capability contributed to "${pursuit.title}"`, { pursuit: pursuitId, ...changes });
      })();
    }
    return withPartnerStats(db, [getOne(db, COLLECTIONS.partners, id)!], req.user!)[0];
  });

  // Reminder lead time for agreement expiry follow-ups (Settings, Admin only). Saving runs a sweep with the new value.
  app.get("/api/settings/agreements", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can change agreement reminders.");
    return { reminderDays: reminderDays(db), defaultDays: REMINDER_DEFAULT, maxDays: REMINDER_MAX };
  });

  app.put("/api/settings/agreements", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can change agreement reminders.");
    const raw = (req.body as any)?.reminderDays;
    const n = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw.trim())) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > REMINDER_MAX) return bad(reply, { reminderDays: `Enter a whole number of days from 1 to ${REMINDER_MAX}.` });
    const before = reminderDays(db);
    if (n !== before) {
      db.transaction(() => {
        db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(REMINDER_KEY, String(n));
        logActivity(db, actorOf(req), "setting_edit", "setting", REMINDER_KEY, `Agreement reminders: ${n} days before expiration (was ${before})`, { reminderDays: { from: before, to: n } });
      })();
    }
    const created = syncAgreementFollowups(db).length;
    return { reminderDays: n, defaultDays: REMINDER_DEFAULT, maxDays: REMINDER_MAX, created };
  });
}
