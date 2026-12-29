import crypto from "node:crypto";
import type { DB } from "./db.js";
import { diff, logActivity, type Actor } from "./activity.js";
import { allows, resolveCaps, type Caps } from "./permissions.js";
import { cleanCustom, customDiff, loadDefs } from "./custom.js";
import { CLOSED_STAGES, CONTRACT_TYPES, DEFAULT_TARGET_PCT, STAGES, cleanMoney, cleanPct, computeTargetDollars, forecastDateOf, isHttpUrl, phaseOf, probabilityOf, stageEntry, valuation, weightedValue } from "./pipeline.js";

export { CLOSED_STAGES, STAGES };

export const ROLES = ["Admin", "Manager", "Editor", "Member", "Viewer"] as const;
export type Role = (typeof ROLES)[number];

export const PARTNER_TYPES = ["Prime", "Sub", "Mentor", "Consortium"];
export const TA = ["Not started", "In draft", "Signed", "Expired"];
export const NDA = ["Not started", "Requested", "On file"];
export const CONTACT_KINDS = ["Government", "Partner"];
const PRIORITIES = ["High", "Medium", "Low"];
const BIDS = ["Pending", "Bid", "No-bid"];
const PURSUIT_ROLES = ["Prime", "Sub"];
/** Whether a pursuit is new work or a recompete of an existing contract. Empty means not known yet. */
export const RECOMPETE = ["New work", "Recompete"];
/** Product Service Code: four letters or digits, e.g. D302, R425, 7030. Stored in capitals. */
export const PSC = /^[A-Z0-9]{4}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

type Kind = "str" | "list";
/** `owner`: a team list entry or the id of an account whose role can edit (listAssignees). */
type Ref = "partners" | "contacts" | "team" | "owner";
/** `ref` marks a field whose values must be ids of existing rows in that table (checked when cleanInput gets a db).
 * `url` accepts only absolute http(s) links; `money` a non-negative dollar amount, stored as plain number text; `email` an email address. */
interface Field { key: string; col: string; kind: Kind; max?: number; oneOf?: string[]; required?: boolean; date?: boolean; ref?: Ref; url?: boolean; money?: boolean; pct?: boolean; email?: boolean; psc?: boolean }
export interface Collection { name: "partners" | "contacts" | "pursuits"; entity: string; prefix: string; fields: Field[]; label: (r: any) => string }

const f = (key: string, opts: Partial<Field> = {}): Field => ({ key, col: key.replace(/[A-Z]/g, c => "_" + c.toLowerCase()), kind: "str", max: 2000, ...opts });

export const COLLECTIONS: Record<Collection["name"], Collection> = {
  partners: {
    name: "partners", entity: "partner", prefix: "p", label: r => r.name,
    fields: [f("name", { required: true, max: 120 }), f("type", { oneOf: PARTNER_TYPES }), f("uei", { max: 20 }), f("caps", { kind: "list" }),
      f("vehicles", { kind: "list" }), f("ta", { oneOf: TA }), f("nda", { oneOf: NDA }), f("contact", { max: 60, ref: "contacts" }),
      f("contactName", { max: 120 }), f("contactPhone", { max: 40 }), f("contactEmail", { max: 200, email: true }), f("sharepoint", { max: 2000, url: true }),
      f("customers", { kind: "list" }), f("taExpires", { date: true }), f("ndaExpires", { date: true }), f("requestedSupport", { kind: "list" }),
      f("consortiumType", { max: 80 }), f("dateJoined", { date: true }), f("consortiumOwner", { max: 120 }), f("website", { max: 2000, url: true }), f("notes", { max: 4000 })]
  },
  contacts: {
    name: "contacts", entity: "contact", prefix: "k", label: r => r.name,
    fields: [f("name", { required: true, max: 120 }), f("role", { max: 80 }), f("org", { max: 120 }), f("division", { max: 120 }), f("kind", { oneOf: CONTACT_KINDS }),
      f("owner", { max: 20, ref: "team" }), f("email", { max: 200 }), f("phone", { max: 40 }), f("notes", { max: 4000 })]
  },
  pursuits: {
    name: "pursuits", entity: "pursuit", prefix: "o", label: r => r.title,
    fields: [f("title", { required: true, max: 200 }), f("agency", { max: 160 }), f("solicitation", { max: 60 }), f("naics", { max: 6 }), f("type", { max: 40 }),
      f("setAside", { max: 40 }), f("role", { oneOf: PURSUIT_ROLES }), f("route", { max: 40 }), f("vehicle", { max: 160 }), f("prime", { max: 60, ref: "partners" }),
      f("partners", { kind: "list", ref: "partners" }), f("contacts", { kind: "list", ref: "contacts" }), f("stage", { oneOf: STAGES }), f("owner", { max: 20, ref: "owner" }), f("priority", { oneOf: PRIORITIES }),
      f("due", { date: true }), f("qaCutoff", { date: true }), f("bid", { oneOf: BIDS }), f("bidReason", { max: 1000 }), f("incumbent", { max: 160 }), f("notes", { max: 4000 }),
      f("sharepoint", { max: 2000, url: true }), f("totalValue", { max: 20, money: true }), f("shareValue", { max: 20, money: true }), f("contractType", { oneOf: CONTRACT_TYPES }), f("targetPct", { max: 10, pct: true }),
      f("created", { date: true }), f("closed", { date: true }), f("stageEntered", { date: true }),
      // Capture fields (045_capture_fields.sql)
      f("psc", { max: 10, psc: true }), f("office", { max: 160 }), f("placeOfPerformance", { max: 200 }), f("popStart", { date: true }), f("popEnd", { date: true }),
      f("ceilingValue", { max: 20, money: true }), f("recompete", { oneOf: RECOMPETE }), f("incumbentContract", { max: 60 }),
      f("rfiDate", { date: true }), f("draftRfpDate", { date: true }), f("rfpDate", { date: true }), f("awardDate", { date: true }), f("competitors", { kind: "list" }),
      // Pwin and pGo, 0 to 100; empty uses the defaults in probabilityOf() (046_pwin_pgo.sql)
      f("pwin", { max: 10, pct: true }), f("pgo", { max: 10, pct: true })]
  }
};

/** JSON list columns besides the list fields. The first one per table is written by insert(); pursuits.stages is the phase log. */
export const JSON_EXTRA: Record<string, string[]> = { partners: ["history"], contacts: ["log"], pursuits: ["history", "stages"] };

export const newId = (prefix: string) => prefix + crypto.randomBytes(6).toString("hex");

export function fromRow(c: Collection, row: any) {
  if (!row) return null;
  const out: any = { id: row.id };
  for (const fd of c.fields) out[fd.key] = fd.kind === "list" ? JSON.parse(row[fd.col] || "[]") : row[fd.col] ?? "";
  for (const k of JSON_EXTRA[c.name]) out[k] = JSON.parse(row[k] || "[]");
  out.createdBy = row.created_by;
  out.createdAt = row.created_at;
  out.updatedAt = row.updated_at;
  if ("import_batch_id" in row) out.importBatchId = row.import_batch_id;
  if (c.name === "pursuits") { out.source = row.source ?? ""; out.sourceId = row.source_id ?? ""; out.sourceUrl = row.source_url ?? ""; }
  out.custom = JSON.parse(row.custom || "{}");
  if (c.name === "pursuits") {
    out.targetPct = out.targetPct === "" ? DEFAULT_TARGET_PCT : String(out.targetPct);
    out.phase = phaseOf(out);
    out.valuation = valuation(out);
    out.targetDollars = computeTargetDollars(out);
    out.probability = probabilityOf(out);
    out.weightedValue = weightedValue(out);
    out.forecast = forecastDateOf(out);
  }
  return out;
}

/** Dates the server owns. A client request may not set them (they would skew win-rate, aging and phase-duration numbers). */
const SERVER_FIELDS: Record<string, string[]> = { pursuits: ["created", "closed", "stageEntered"] };
export function withoutServerFields(c: Collection, input: any) {
  if (!input || typeof input !== "object") return input;
  const out = { ...input };
  for (const k of SERVER_FIELDS[c.name] || []) delete out[k];
  return out;
}

const REF_LABEL: Record<Ref, string> = { partners: "partner", contacts: "contact", team: "team member", owner: "team member or account" };
const refExists = (db: DB, ref: Ref, id: string): boolean => (ref === "owner" ? refExists(db, "team", id) || listAssignees(db).some(u => String(u.id) === id)
  : !!db.prepare(`SELECT 1 FROM ${ref} WHERE id = ?`).get(id));

/** Active users whose role can complete a follow-up (edit, all or own), so Viewers are never assigned one. Ids and names only, never emails. */
export const listAssignees = (db: DB) => {
  const edits = new Map<Role, boolean>();
  const canEdit = (role: Role) => { if (!edits.has(role)) edits.set(role, resolveCaps(db, role).edit !== false); return edits.get(role)!; };
  return (db.prepare("SELECT id, name, role FROM users WHERE active = 1 ORDER BY name, id").all() as { id: number; name: string; role: Role }[])
    .filter(u => canEdit(u.role)).map(({ id, name }) => ({ id, name }));
};
/** Names for a pursuit's owner: every account by its id, then the team list, which wins when an id is on both. */
export const ownerNames = (db: DB): Map<string, string> => new Map([
  ...(db.prepare("SELECT id, name FROM users").all() as { id: number; name: string }[]).map(u => [String(u.id), u.name] as const),
  ...(db.prepare("SELECT id, name FROM team").all() as { id: string; name: string }[]).map(t => [t.id, t.name] as const)
]);

/**
 * Validates and normalizes input. Returns errors keyed by field. `partial` keeps unspecified fields out.
 * With `db`, fields that point at other records (prime, partners, contacts, owner, contact) must hold ids that exist;
 * the error never echoes the submitted value. Seeding from fixtures omits `db` because the targets may not exist yet.
 * With `db`, custom field values are checked against the Admin's definitions (custom.ts) on create, and on edit when `custom`
 * is sent; `values.custom` is then the full merged object, starting from `currentCustom`.
 */
export function cleanInput(c: Collection, input: any, partial = false, db?: DB, currentCustom: Record<string, unknown> = {}): { values: Record<string, any>; errors: Record<string, string> } {
  const values: Record<string, any> = {}, errors: Record<string, string> = {};
  const src = input && typeof input === "object" ? input : {};
  for (const fd of c.fields) {
    if (partial && !(fd.key in src)) continue;
    let v = src[fd.key];
    if (fd.kind === "list") {
      if (v == null || v === "") v = [];
      if (!Array.isArray(v)) { errors[fd.key] = "Must be a list."; continue; }
      values[fd.key] = v.map(x => String(x).trim().slice(0, 200)).filter(Boolean).slice(0, 50);
      if (db && fd.ref && values[fd.key].some((id: string) => !refExists(db, fd.ref!, id))) errors[fd.key] = `Pick only existing ${REF_LABEL[fd.ref]}s.`;
      continue;
    }
    v = v == null ? "" : String(v).trim();
    if (fd.psc) v = v.toUpperCase();
    if (fd.required && !v) errors[fd.key] = "Required.";
    else if (fd.max && v.length > fd.max) errors[fd.key] = `Keep it under ${fd.max} characters.`;
    else if (v && fd.oneOf && !fd.oneOf.includes(v)) errors[fd.key] = `Must be one of: ${fd.oneOf.join(", ")}.`;
    else if (v && fd.date && !ISO.test(v)) errors[fd.key] = "Use a YYYY-MM-DD date.";
    else if (v && fd.psc && !PSC.test(v)) errors[fd.key] = "A PSC is four letters or digits, like D302 or 7030.";
    else if (v && fd.url && !isHttpUrl(v)) errors[fd.key] = "Use a full link that starts with https:// or http://.";
    else if (v && fd.money && cleanMoney(v) === null) errors[fd.key] = "Enter a dollar amount, like 1250000 or 1,250,000.50.";
    else if (v && fd.pct && cleanPct(v) === null) errors[fd.key] = "Enter a percentage from 0 to 100.";
    else if (v && db && fd.ref && !refExists(db, fd.ref, v)) errors[fd.key] = `Pick an existing ${REF_LABEL[fd.ref]}.`;
    else if ((fd.key === "email" || fd.email) && v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) errors[fd.key] = "Not a valid email address.";
    values[fd.key] = v && fd.money ? cleanMoney(v) ?? v : v && fd.pct ? cleanPct(v) ?? v : fd.key === "targetPct" && !v ? DEFAULT_TARGET_PCT : v;
  }
  if (db && (!partial || "custom" in src)) {
    const custom = cleanCustom(loadDefs(db, c.name), src.custom, currentCustom);
    Object.assign(errors, custom.errors);
    values.custom = custom.values;
  }
  if (c.name === "pursuits") Object.assign(errors, pursuitRuleErrors(values, errors));
  if (!partial) {
    if (c.name === "partners") { values.type ||= "Sub"; values.ta ||= "Not started"; values.nda ||= "Not started"; }
    if (c.name === "contacts") values.kind ||= "Government";
    if (c.name === "pursuits") { values.stage ||= "Identified"; values.role ||= "Prime"; values.priority ||= "Medium"; values.bid ||= "Pending"; values.route ||= "Own bid"; values.targetPct ||= DEFAULT_TARGET_PCT; }
  }
  return { values, errors };
}

/**
 * Checks between pursuit fields: the period of performance must not end before it starts, and the ceiling must not be
 * below the estimated total value. Looks only at fields present in `values` (on an edit, pass the merged record and,
 * as `touched`, the fields the edit sends) and skips a field that already has its own error.
 */
export function pursuitRuleErrors(values: Record<string, any>, have: Record<string, string> = {}, touched?: Record<string, any>): Record<string, string> {
  const errors: Record<string, string> = {};
  const ok = (k: string) => !have[k] && typeof values[k] === "string" && values[k] !== "";
  const hit = (...keys: string[]) => !touched || keys.some(k => k in touched);
  if (hit("popStart", "popEnd") && ok("popStart") && ok("popEnd") && ISO.test(values.popStart) && ISO.test(values.popEnd) && values.popEnd < values.popStart) {
    errors.popEnd = "The period of performance ends before it starts.";
  }
  if (hit("ceilingValue", "totalValue") && ok("ceilingValue") && ok("totalValue")) {
    const ceiling = Number(cleanMoney(values.ceilingValue)), total = Number(cleanMoney(values.totalValue));
    if (Number.isFinite(ceiling) && Number.isFinite(total) && ceiling > 0 && ceiling < total) errors.ceilingValue = "The ceiling is lower than the estimated total contract value.";
  }
  return errors;
}

export const list = (db: DB, c: Collection) => db.prepare(`SELECT * FROM ${c.name} ORDER BY created_at DESC, rowid DESC`).all().map(r => fromRow(c, r));
export const getOne = (db: DB, c: Collection, id: string) => fromRow(c, db.prepare(`SELECT * FROM ${c.name} WHERE id = ?`).get(id));

export function insert(db: DB, c: Collection, values: Record<string, any>, extra: { id?: string; createdBy: number | null; importBatchId?: string | null; history?: unknown[]; log?: unknown[] }) {
  const id = extra.id || newId(c.prefix);
  // A pursuit enters its first stage when it is created (fixtures carry their own created date).
  if (c.name === "pursuits") values = { ...values, stageEntered: values.stageEntered || values.created || new Date().toISOString().slice(0, 10) };
  const cols = ["id", ...c.fields.map(fd => fd.col), "created_by", "import_batch_id"];
  const vals: unknown[] = [id, ...c.fields.map(fd => (fd.kind === "list" ? JSON.stringify(values[fd.key] || []) : values[fd.key] ?? "")), extra.createdBy, extra.importBatchId ?? null];
  const jsonCol = JSON_EXTRA[c.name][0];
  cols.push(jsonCol); vals.push(JSON.stringify((jsonCol === "log" ? extra.log : extra.history) || []));
  if (c.name === "pursuits") { cols.push("stages"); vals.push(JSON.stringify([stageEntry(values.stage, values.stageEntered)])); }
  if (values.custom) { cols.push("custom"); vals.push(JSON.stringify(values.custom)); }
  db.prepare(`INSERT INTO ${c.name} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...vals);
  return id;
}

// ---------- partner history tied to pursuits ----------
// Partner history entries written about a pursuit carry its id in `pursuitId`. Storage only: responses strip it.

/** Unlinked partner history from the sample data, as stored before entries carried a pursuit id. */
const SAMPLE_NOTES = new Map([
  ["p1 Teaming agreement signed for the service desk bid.", "o1"],
  ["p1 Teamed on the help desk surge task order.", "o15"],
  ["p4 Signed teaming agreement for the facilities refresh.", "o4"],
  ["p7 New call posted: Prototype Field Data Hub.", "o9"]
]);
const PURSUIT_NOTE = /^(?:Capability on "|Cleared the capability on "|New call posted: )/;
const pursuitNoteFor = (text: string, t: string) => text.startsWith(`Capability on "${t}": `) || text === `Cleared the capability on "${t}".` || text === `New call posted: ${t}.`;
/** Partner history the server writes about the partner itself. It never quotes a pursuit. */
export const ORDINARY_NOTE = /^(?:Created\.|(?:Created from LinkedIn import of|Imported from|Updated) [\s\S]+\.|(?:Teaming agreement|NDA): [^.]*\.|(?:Teaming agreement|NDA) (?:expires \d{4}-\d{2}-\d{2}|expiration date cleared)\.)$/;
const isWord = (ch?: string) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
/** Whether lowercase `text` names lowercase `title` as whole words. */
export const namesTitle = (text: string, title: string) => {
  if (title) for (let i = text.indexOf(title); i >= 0; i = text.indexOf(title, i + 1)) {
    if (!(isWord(text[i - 1]) && isWord(title[0])) && !(isWord(text[i + title.length]) && isWord(title[title.length - 1]))) return true;
  }
  return false;
};
export const titleKey = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** The pursuit an unlinked partner history entry is about: an id, "" when it is about a pursuit that cannot be told apart, or null when it is about none. */
export function legacyPursuitId(partnerId: string, text: string, pursuits: { id: string; title: string }[]): string | null {
  const sample = SAMPLE_NOTES.get(`${partnerId} ${text}`);
  if (sample) return sample;
  if (!PURSUIT_NOTE.test(text)) return null;
  const hits = pursuits.filter(p => pursuitNoteFor(text, p.title));
  return hits.length === 1 ? hits[0].id : "";
}

/** Before a pursuit is renamed or deleted, fixes the link of unlinked partner history that names it by its old title. */
function pinPartnerHistory(db: DB, id: string) {
  const pursuits = db.prepare("SELECT id, title FROM pursuits").all() as { id: string; title: string }[];
  const own = pursuits.find(p => p.id === id), key = titleKey(own?.title);
  if (!own || !key) return;
  for (const r of db.prepare("SELECT id, history FROM partners").all() as { id: string; history: string }[]) {
    let history: any;
    try { history = JSON.parse(r.history || "[]"); } catch { continue; }
    if (!Array.isArray(history)) continue;
    let changed = false;
    for (const h of history) {
      if (typeof h?.text !== "string" || "pursuitId" in h) continue;
      const text = h.text.toLowerCase();
      if (!namesTitle(text, key)) continue;
      const link = legacyPursuitId(r.id, h.text, pursuits);
      if (link === null && ORDINARY_NOTE.test(h.text)) continue;
      h.pursuitId = link ?? (pursuits.some(p => p.id !== id && namesTitle(text, titleKey(p.title))) ? "" : id);
      changed = true;
    }
    if (changed) db.prepare("UPDATE partners SET history = ? WHERE id = ?").run(JSON.stringify(history), r.id);
  }
}

export function update(db: DB, c: Collection, id: string, values: Record<string, any>, history?: unknown[]) {
  if (c.name === "pursuits" && "title" in values && (db.prepare("SELECT title FROM pursuits WHERE id = ?").get(id) as any)?.title !== values.title) pinPartnerHistory(db, id);
  const fds = c.fields.filter(fd => fd.key in values);
  const sets = fds.map(fd => `${fd.col} = ?`);
  const vals: unknown[] = fds.map(fd => (fd.kind === "list" ? JSON.stringify(values[fd.key]) : values[fd.key]));
  if (values.custom) { sets.push("custom = ?"); vals.push(JSON.stringify(values.custom)); }
  if (history) { sets.push("history = ?"); vals.push(JSON.stringify(history)); }
  if (c.name === "pursuits" && Array.isArray(values.stages)) { sets.push("stages = ?"); vals.push(JSON.stringify(values.stages)); }
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  db.prepare(`UPDATE ${c.name} SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
}

/** Server-owned dates on a new pursuit: created and in its first stage today, closed today when it starts in a closed stage. */
export function stampNewPursuit(values: Record<string, any>, today: string) {
  values.created = today;
  values.closed = CLOSED_STAGES.includes(values.stage) ? today : "";
  values.stageEntered = today;
}

/** On a stage change: the close date follows the stage, the new stage's entry date is today, and the phase log gains an entry.
 * Writes into `values` (what update() saves) and `merged` (what the activity diff compares). No stage change, no effect. */
export function stampStageChange(before: Record<string, any>, values: Record<string, any>, merged: Record<string, any>, today: string) {
  if (!values.stage || values.stage === before.stage) return;
  merged.closed = values.closed = CLOSED_STAGES.includes(values.stage) ? (before.closed || today) : "";
  merged.stageEntered = values.stageEntered = today;
  values.stages = [...(Array.isArray(before.stages) ? before.stages : []), stageEntry(values.stage, today)];
}

export interface Orphan { entity: "followup" | "contract"; id: string; text: string }
/** Deleting a partner or contact also clears references to it on other records; deleting a pursuit drops its AI suggestion.
 * Contributions (and a partner's agreement reminders) go with their partner or pursuit.
 * Follow-ups and contracts linked only to the deleted record are deleted with it (each needs a link; a contract takes its
 * task orders with it); others just lose the link. Returns what was deleted with it, for the activity log. */
export function remove(db: DB, c: Collection, id: string): Orphan[] {
  if (c.name === "pursuits") pinPartnerHistory(db, id);
  const fuCol = ({ partners: "partner", contacts: "contact", pursuits: "pursuit" } as Record<string, string>)[c.name];
  const orphans: Orphan[] = fuCol ? (db.prepare(`SELECT id, text FROM followups WHERE ${fuCol} = ? AND ${["partner", "contact", "pursuit"].filter(k => k !== fuCol).map(k => `COALESCE(${k}, '') = ''`).join(" AND ")}`).all(id) as { id: string; text: string }[])
    .map(f => ({ entity: "followup", id: f.id, text: f.text })) : [];
  if (fuCol) {
    for (const f of orphans) db.prepare("DELETE FROM followups WHERE id = ?").run(f.id);
    db.prepare(`UPDATE followups SET ${fuCol} = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${fuCol} = ?`).run(id);
  }
  const ctCol = ({ partners: "partner", pursuits: "pursuit" } as Record<string, string>)[c.name];
  if (ctCol) {
    const other = ctCol === "partner" ? "pursuit" : "partner";
    for (const k of db.prepare(`SELECT id, number FROM contracts WHERE ${ctCol} = ? AND ${other} = ''`).all(id) as { id: string; number: string }[]) {
      db.prepare("DELETE FROM task_orders WHERE contract_id = ?").run(k.id);
      db.prepare("DELETE FROM contracts WHERE id = ?").run(k.id);
      orphans.push({ entity: "contract", id: k.id, text: k.number });
    }
    db.prepare(`UPDATE contracts SET ${ctCol} = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${ctCol} = ?`).run(id);
  }
  if (c.name === "pursuits") db.prepare("UPDATE sam_notices SET pursuit_id = '' WHERE pursuit_id = ?").run(id);
  if (c.name === "pursuits") db.prepare("UPDATE roadmap_items SET pursuit_id = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE pursuit_id = ?").run(id);
  if (c.name === "partners" || c.name === "contacts") {
    const key = c.name;
    for (const p of db.prepare(`SELECT id, prime, partners, contacts FROM pursuits`).all() as any[]) {
      const ids: string[] = JSON.parse(p[key]);
      const clearPrime = key === "partners" && p.prime === id;
      if (ids.includes(id) || clearPrime) {
        db.prepare(`UPDATE pursuits SET ${key} = ?${clearPrime ? ", prime = ''" : ""} WHERE id = ?`).run(JSON.stringify(ids.filter(x => x !== id)), p.id);
      }
    }
    if (key === "contacts") db.prepare("UPDATE partners SET contact = '' WHERE contact = ?").run(id);
  }
  if (c.name === "pursuits") db.prepare("DELETE FROM ai_suggestions WHERE pursuit_id = ?").run(id);
  if (c.name === "pursuits") db.prepare("DELETE FROM pursuit_proposals WHERE pursuit_id = ?").run(id);
  if (c.name === "pursuits") db.prepare("DELETE FROM board_positions WHERE pursuit_id = ?").run(id);
  if (c.name === "pursuits" || c.name === "partners") db.prepare(`DELETE FROM partner_contributions WHERE ${c.name === "partners" ? "partner" : "pursuit"} = ?`).run(id);
  if (c.name === "partners") db.prepare("DELETE FROM agreement_reminders WHERE partner = ?").run(id);
  db.prepare(`DELETE FROM ${c.name} WHERE id = ?`).run(id);
  return orphans;
}

/** Runs remove() then writes the same delete + orphan activity rows the DELETE /api/:collection/:id route logs.
 * Caller must already have checked permissions and should wrap this in a transaction when combining other writes. */
export function deleteRecordLogged(db: DB, c: Collection, actor: Actor, before: { id: string; custom?: unknown; [k: string]: unknown }): Orphan[] {
  const orphans = remove(db, c, before.id);
  const fieldKeys = c.fields.map(f => f.key);
  const snapshot = { ...Object.fromEntries(fieldKeys.map(k => [k, before[k]])), custom: before.custom };
  logActivity(db, actor, "delete", c.entity, before.id, `Deleted ${c.entity} "${c.label(before)}"`, snapshot);
  for (const f of orphans) {
    logActivity(db, actor, "delete", f.entity, f.id, `Deleted ${f.entity === "contract" ? "contract" : "follow-up"} "${f.text}" with its ${c.entity}`, { [c.entity]: before.id });
  }
  return orphans;
}

// ---------- permissions ----------
/** `caps` is resolved per request from the role and the Admin's overrides; without it the role's defaults apply. */
/** isOwner: the account owner (users.is_owner), the one user who sees everyone's activity. */
/** ownerIds: the values of a pursuit's `owner` that mean this account (ownerIdsFor), read fresh on every request. */
export interface SessionUser { id: number; email: string; name: string; role: Role; caps?: Caps; isOwner?: boolean; mustChangePassword?: boolean; ownerIds?: string[] }

type Rec = { createdBy?: number | null };
type PursuitRec = Rec & { owner?: string | null };
export const can = {
  read: (u: SessionUser) => allows(u, "read"),
  create: (u: SessionUser) => allows(u, "create"),
  /** Members may edit and delete only records they created. */
  edit: (u: SessionUser, rec: Rec) => allows(u, "edit", rec),
  delete: (u: SessionUser, rec: Rec) => allows(u, "delete", rec),
  /** Same as edit. */
  modify: (u: SessionUser, rec: Rec) => allows(u, "edit", rec),
  export: (u: SessionUser) => allows(u, "export"),
  import: (u: SessionUser) => allows(u, "import"),
  importPursuits: (u: SessionUser) => allows(u, "importPursuits"),
  undoImport: (u: SessionUser, batch: { created_by: number | null }) => u.role === "Admin" || (allows(u, "import") && (u.role === "Editor" || u.role === "Manager" || batch.created_by === u.id)),
  viewActivity: (u: SessionUser) => allows(u, "viewActivity"),
  manageUsers: (u: SessionUser) => allows(u, "manageUsers"),
  resetPasswords: (u: SessionUser) => allows(u, "resetPasswords"),
  backup: (u: SessionUser) => allows(u, "backup"),
  manageSchema: (u: SessionUser) => allows(u, "manageSchema"),
  editRoadmap: (u: SessionUser) => allows(u, "editRoadmap"),
  /** Everyone's pursuits, contracts and team-wide totals. Off: only pursuits the person created or is assigned to. */
  viewTeam: (u: SessionUser) => allows(u, "viewTeam")
};

/** Who may change the company profile behind match scores. */
export const canEditProfile = (u: SessionUser) => allows(u, "editProfile");

/** True when a user is restricted to their own records (Members / roles with own-only edit rights or without viewTeam; never the account owner). */
export const isOwnRecordsOnly = (u?: SessionUser | null) =>
  !!u && !u.isOwner && (u.role === "Member" || u.caps?.edit === "own" || !can.viewTeam(u));

// ---------- which pursuits are a person's own ----------
// The one rule behind every pursuit check. A pursuit is `u`'s own when they created it or, for a role without viewTeam, when
// they are assigned to it. `owner` is the only pursuit field that names one of our people, and it holds an account id or a team list id.
// ownPursuitSql is the same rule as a WHERE condition; keep the two together. Assignment gives sight only: editing and
// deleting still go through can.edit and can.delete.

/** Every `owner` value that means this account: its own id, and team list entries with the same name (ignoring case and outer
 *  spaces). No team entry counts when two active accounts share the name, so neither gets the other's pursuits. */
export const ownerIdsFor = (db: DB, u: { id: number; name: string }): string[] => {
  const own = db.prepare("SELECT 1 FROM team WHERE id = ?").get(String(u.id)) ? [] : [String(u.id)];
  return [...own, ...teamEntriesFor(db, u.name)];
};
const teamEntriesFor = (db: DB, name: string): string[] => {
  const n = String(name || "").trim();
  if (!n || (db.prepare("SELECT COUNT(*) n FROM users WHERE active = 1 AND lower(trim(name)) = lower(?)").get(n) as { n: number }).n > 1) return [];
  return (db.prepare("SELECT id FROM team WHERE lower(trim(name)) = lower(?)").all(n) as { id: string }[]).map(r => r.id);
};
const assignedIds = (u: SessionUser) => (can.viewTeam(u) ? [] : u.ownerIds ?? []);
export const isOwnPursuit = (u: SessionUser, rec: PursuitRec) =>
  (rec.createdBy != null && rec.createdBy === u.id) || (!!rec.owner && assignedIds(u).includes(rec.owner));
/** isOwnPursuit over the pursuits table. */
export const ownPursuitSql = (u: SessionUser): { sql: string; args: unknown[] } => {
  const ids = assignedIds(u);
  return { sql: `(pursuits.created_by = ?${ids.length ? ` OR pursuits.owner IN (${ids.map(() => "?").join(", ")})` : ""})`, args: [u.id, ...ids] };
};

/** True when `u` may see a pursuit on the team-wide pages (lists, Home, Financials, search, export). Everyone may by
 *  default; a role without viewTeam sees only its own. Client pages and AI use the stricter canSeePursuit. */
export const seesPursuit = (u: SessionUser, rec: PursuitRec) => can.viewTeam(u) || isOwnPursuit(u, rec);

/** True when `u` may read a pursuit (or pursuit-scoped sub-resource / linked pursuit metadata). Members may only see their own. */
export const canSeePursuit = (u: SessionUser | null | undefined, rec?: PursuitRec | null) => !isOwnRecordsOnly(u) || (!!rec && isOwnPursuit(u!, rec));
/** The same limit for partners and contacts, whose own `owner` field gives no access: only what the person created. */
export const canSeeOwnRecord = (u: SessionUser | null | undefined, rec?: Rec | null) => !isOwnRecordsOnly(u) || (rec?.createdBy != null && rec.createdBy === u!.id);

export const recordChangeNote = (c: Collection, changes: Record<string, { from: unknown; to: unknown }>) => {
  if (c.name === "pursuits" && changes.stage) return `Stage moved from ${changes.stage.from} to ${changes.stage.to}.`;
  if (c.name === "partners" && changes.ta) return `Teaming agreement: ${changes.ta.to}.`;
  if (c.name === "partners" && changes.nda) return `NDA: ${changes.nda.to}.`;
  if (c.name === "partners" && changes.taExpires) return changes.taExpires.to ? `Teaming agreement expires ${changes.taExpires.to}.` : "Teaming agreement expiration date cleared.";
  if (c.name === "partners" && changes.ndaExpires) return changes.ndaExpires.to ? `NDA expires ${changes.ndaExpires.to}.` : "NDA expiration date cleared.";
  return `Updated ${Object.keys(changes).join(", ")}.`;
};

export type EditRecordResult =
  | { status: 403; error: string }
  | { status: 404; error: string }
  | { status: 400; error: string; fields: Record<string, string> }
  | { status: 200; changed: boolean; before: any; merged: any; changes: Record<string, { from: unknown; to: unknown }> };

/**
 * Shared record-edit pipeline (permission check, cleanInput, pursuit stage-change stamping, diff, history, update, activity log).
 * Used by both PUT /api/:collection/:id and POST /api/board/move so stage changes go through one single code path.
 */
export function applyRecordEdit(db: DB, c: Collection, user: SessionUser, actor: Actor, id: string, rawBody: unknown, todayStr: string): EditRecordResult {
  if (!can.edit(user, { createdBy: user.id })) return { status: 403, error: "Your role cannot edit records." };
  const before = getOne(db, c, id);
  if (!before || !can.edit(user, before) || (c.name === "pursuits" && !seesPursuit(user, before))) return { status: 404, error: "Not found." };
  const { values, errors } = cleanInput(c, withoutServerFields(c, rawBody), true, db, before.custom);
  // An owner whose account was later deactivated stays until someone picks another.
  if (c.name === "pursuits" && values.owner && values.owner === before.owner) delete errors.owner;
  if (Object.keys(errors).length) return { status: 400, error: "Please fix the highlighted fields.", fields: errors };
  const merged = { ...before, ...values };
  if (c.name === "pursuits") {
    // Only the rules this edit touches, so an older record that breaks a rule can still get unrelated edits.
    const rules = pursuitRuleErrors(merged, {}, values);
    if (Object.keys(rules).length) return { status: 400, error: "Please fix the highlighted fields.", fields: rules };
  }
  if (c.name === "pursuits") stampStageChange(before, values, merged, todayStr);
  const fieldKeys = c.fields.map(f => f.key);
  const changes = { ...diff(before, merged, fieldKeys), ...(values.custom ? customDiff(loadDefs(db, c.name), before.custom, values.custom) : {}) };
  if (!Object.keys(changes).length) return { status: 200, changed: false, before, merged, changes };
  db.transaction(() => {
    const history = c.name === "contacts" ? undefined : [{ d: todayStr, by: user.name, text: recordChangeNote(c, changes) }, ...(before.history || [])].slice(0, 200);
    update(db, c, id, values, history);
    logActivity(db, actor, "edit", c.entity, id, `Edited ${c.entity} "${c.label(merged)}": ${Object.keys(changes).join(", ")}`, changes);
  })();
  return { status: 200, changed: true, before, merged, changes };
}
