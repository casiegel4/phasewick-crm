// Admin-defined custom fields on partners, contacts and pursuits (Phase 1). Definitions live in custom_fields; values live
// in each record's `custom` JSON column and are validated here, through cleanInput. Shared with the Worker.
// Field keys are regex-checked and never interpolated into SQL.
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { DB } from "./db.js";
import { logActivity } from "./activity.js";
import { allows } from "./permissions.js";
import type { Helpers } from "./features.js";

export const ENTITIES = ["partners", "contacts", "pursuits"] as const;
export type Entity = (typeof ENTITIES)[number];
export const FIELD_TYPES = ["text", "longtext", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const MAX_ACTIVE_FIELDS = 30;
/** Custom columns on a list page. */
export const MAX_LIST_FIELDS = 5;
const MAX_OPTIONS = 50, MAX_MULTI = 20, MAX_NUMBER = 1e12;
const KEY = /^[a-z][a-z0-9_]{1,39}$/;
/** Keys that name an inherited property (`constructor`, `prototype`, ...) would read as set on every record. */
const RESERVED_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), "__proto__", "prototype"].map(k => k.toLowerCase()));
export const isReservedKey = (k: string) => RESERVED_KEYS.has(k.toLowerCase());
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^[0-9+()\-. xext]+$/;
const TEXT_MAX: Partial<Record<FieldType, number>> = { text: 200, longtext: 4000, url: 2000, email: 200, phone: 40 };
const FLAGS = { required: "required", showInList: "show_in_list", showOnRecord: "show_on_record", searchable: "searchable" } as const;

export interface FieldOption { value: string; label: string; archived?: boolean }
export interface FieldDef {
  id: string; entity: Entity; key: string; label: string; type: FieldType; options: FieldOption[]; required: boolean; help: string;
  sortOrder: number; showInList: boolean; showOnRecord: boolean; searchable: boolean; archivedAt: string | null;
  createdBy: number | null; createdAt: string; updatedAt: string;
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
/** A stored custom value, ignoring anything inherited from Object.prototype. */
export const ownValue = (values: unknown, key: string): unknown => (isObj(values) && Object.hasOwn(values, key) ? values[key] : undefined);
const isEntity = (v: unknown): v is Entity => ENTITIES.includes(v as Entity);
const hasOptions = (t: FieldType) => t === "select" || t === "multiselect";

const fromRow = (r: any): FieldDef => ({
  id: r.id, entity: r.entity, key: r.key, label: r.label, type: r.type, options: JSON.parse(r.options || "[]"), required: !!r.required, help: r.help,
  sortOrder: r.sort_order, showInList: !!r.show_in_list, showOnRecord: !!r.show_on_record, searchable: !!r.searchable, archivedAt: r.archived_at ?? null,
  createdBy: r.created_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at
});

/** Definitions for one entity (or all), ordered for forms. Archived ones are included only when asked. */
export function loadDefs(db: DB, entity?: Entity, includeArchived = true): FieldDef[] {
  const where = [entity ? "entity = ?" : "", includeArchived ? "" : "archived_at IS NULL"].filter(Boolean);
  return (db.prepare(`SELECT * FROM custom_fields ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY entity, sort_order, created_at, rowid`)
    .all(...(entity ? [entity] : [])) as any[]).map(fromRow);
}

const getDef = (db: DB, id: string) => { const r = db.prepare("SELECT * FROM custom_fields WHERE id = ?").get(id); return r ? fromRow(r) : null; };
const activeCount = (db: DB, entity: Entity) => (db.prepare("SELECT COUNT(*) n FROM custom_fields WHERE entity = ? AND archived_at IS NULL").get(entity) as any).n as number;
const listCount = (db: DB, entity: Entity) => (db.prepare("SELECT COUNT(*) n FROM custom_fields WHERE entity = ? AND archived_at IS NULL AND show_in_list = 1").get(entity) as any).n as number;

const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length);

/** One value, by type. Returns the normalized value or an error. Messages never echo the submitted value. */
function cleanValue(def: FieldDef, raw: unknown, current: unknown): { value?: unknown; error?: string } {
  const optionOk = (v: string, cur: unknown) => def.options.some(o => o.value === v && (!o.archived || cur === v || (Array.isArray(cur) && cur.includes(v))));
  if (def.type === "checkbox") {
    if (typeof raw === "boolean") return { value: raw };
    const s = String(raw).trim().toLowerCase();
    if (["true", "1", "yes"].includes(s)) return { value: true };
    if (["false", "0", "no"].includes(s)) return { value: false };
    return { error: "Must be yes or no." };
  }
  if (def.type === "number") {
    if (typeof raw !== "number" && typeof raw !== "string") return { error: "Enter a number." };
    const n = typeof raw === "number" ? raw : Number(raw.trim());
    if (!Number.isFinite(n) || (typeof raw === "string" && !raw.trim())) return { error: "Enter a number." };
    if (Math.abs(n) > MAX_NUMBER) return { error: "That number is out of range." };
    return { value: n };
  }
  if (def.type === "multiselect") {
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(";") : null;
    if (!list || list.some(x => typeof x !== "string")) return { error: "Must be a list of options." };
    const vals = [...new Set(list.map(x => x.trim()).filter(Boolean))];
    if (vals.length > MAX_MULTI) return { error: `Pick at most ${MAX_MULTI}.` };
    if (vals.some(v => !optionOk(v, current))) return { error: "Pick only listed options." };
    return { value: vals };
  }
  if (typeof raw !== "string" && typeof raw !== "number") return { error: "Must be text." };
  const s = String(raw).trim();
  const max = TEXT_MAX[def.type];
  if (max && s.length > max) return { error: `Keep it under ${max} characters.` };
  if (def.type === "date" && (!ISO.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z")) || new Date(s + "T00:00:00Z").toISOString().slice(0, 10) !== s)) return { error: "Use a YYYY-MM-DD date." };
  if (def.type === "select" && !optionOk(s, current)) return { error: "Pick one of the listed options." };
  if (def.type === "email" && !EMAIL.test(s)) return { error: "Not a valid email address." };
  if (def.type === "phone" && !PHONE.test(s)) return { error: "Use digits, spaces and + ( ) - . only." };
  if (def.type === "url") {
    let u: URL | null = null;
    try { u = new URL(s); } catch { /* handled below */ }
    if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return { error: "Use a full http:// or https:// link." };
  }
  return { value: s };
}

/**
 * Validates custom values against the entity's definitions. Starts from `current` (the stored values, so archived and
 * untouched values survive), drops unknown keys, rejects archived keys, and enforces required on active fields.
 * Errors are keyed `custom.<key>`.
 */
export function cleanCustom(defs: FieldDef[], input: unknown, current: Record<string, unknown> = {}): { values: Record<string, unknown>; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const values: Record<string, unknown> = { ...(isObj(current) ? current : {}) };
  if (input != null && !isObj(input)) return { values, errors: { custom: "Send custom fields as an object." } };
  for (const [k, raw] of Object.entries(input || {})) {
    const def = defs.find(d => d.key === k);
    if (!def) continue;
    if (def.archivedAt) { errors[`custom.${k}`] = "This field is archived and cannot be changed."; continue; }
    if (isEmpty(raw)) { delete values[k]; continue; }
    const out = cleanValue(def, raw, ownValue(values, k));
    if (out.error) errors[`custom.${k}`] = out.error;
    else values[k] = out.value;
  }
  for (const d of defs) if (!d.archivedAt && d.required && isEmpty(ownValue(values, d.key)) && !errors[`custom.${d.key}`]) errors[`custom.${d.key}`] = "Required.";
  return { values, errors };
}

/** Field-level diff of custom values, keyed by "<label> (custom)" for the history note and activity log. */
export function customDiff(defs: FieldDef[], before: Record<string, unknown> = {}, after: Record<string, unknown> = {}) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const from = ownValue(before, k), to = ownValue(after, k);
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    const label = defs.find(d => d.key === k)?.label || k;
    out[`${label} (custom)`] = { from: from ?? "", to: to ?? "" };
  }
  return out;
}

/** Formats one stored custom-field value for the tracker layout of the All Clients report (exportColumns keeps its own cell()): checkbox -> Yes/No, multiselect -> "; "-joined, null -> "". */
export function exportCustomCell(d: FieldDef, v: unknown): string {
  if (v == null) return "";
  if (d.type === "checkbox") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.join("; ");
  return String(v);
}

/**
 * Export columns for active fields (and archived ones when asked, headed "<label> (archived)"): header is the label,
 * values are flattened for CSV.
 */
export function exportColumns(db: DB, entity: Entity, rows: any[], includeArchived = false) {
  const defs = loadDefs(db, entity, includeArchived);
  const cell = (d: FieldDef, v: unknown) => (v == null ? "" : d.type === "checkbox" ? (v ? "Yes" : "No") : v);
  return {
    headers: defs.map(d => (d.archivedAt ? `${d.label} (archived)` : d.label)),
    keys: defs.map(d => `custom.${d.key}`),
    rows: rows.map(r => ({ ...r, ...Object.fromEntries(defs.map(d => [`custom.${d.key}`, cell(d, ownValue(r.custom, d.key))])) }))
  };
}

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[^a-z]+/, "").slice(0, 40);

type DefErrors = Record<string, string>;
const bool = (v: unknown, name: string, errors: DefErrors) => {
  if (typeof v !== "boolean") { errors[name] = "Must be true or false."; return undefined; }
  return v;
};

function cleanOptions(raw: unknown, errors: DefErrors): FieldOption[] | undefined {
  if (!Array.isArray(raw)) { errors.options = "Send options as a list."; return undefined; }
  if (raw.length > MAX_OPTIONS) { errors.options = `Use at most ${MAX_OPTIONS} options.`; return undefined; }
  const out: FieldOption[] = [];
  for (const o of raw) {
    const src = typeof o === "string" ? { label: o } : isObj(o) ? o : null;
    const label = src && typeof src.label === "string" ? src.label.trim() : "";
    if (!label || label.length > 60) { errors.options = "Each option needs a label of up to 60 characters."; return undefined; }
    const value = src!.value === undefined || src!.value === "" ? slug(label) : String(src!.value);
    if (!KEY.test(value)) { errors.options = "Option values use lowercase letters, digits and underscores, 2 to 40 characters, starting with a letter."; return undefined; }
    if (out.some(x => x.value === value)) { errors.options = "Option values must be unique."; return undefined; }
    out.push({ value, label, ...(src!.archived === true ? { archived: true } : {}) });
  }
  return out;
}

/** Options still used by at least one record of the entity. */
function optionsInUse(db: DB, def: FieldDef): Set<string> {
  const used = new Set<string>();
  for (const r of db.prepare(`SELECT custom FROM ${def.entity}`).all() as { custom: string }[]) {
    const v = ownValue(JSON.parse(r.custom || "{}"), def.key);
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string") used.add(x);
  }
  return used;
}

/** Checks a create (no `existing`) or PATCH body for a definition. Type and key never change after create. */
export function cleanDef(db: DB, body: unknown, existing?: FieldDef): { def: Partial<FieldDef> } | { errors: DefErrors } {
  const b = isObj(body) ? body : {};
  const errors: DefErrors = {}, def: Partial<FieldDef> = {};
  if (!existing) {
    if (!isEntity(b.entity)) errors.entity = "Choose partners, contacts or pursuits.";
    else def.entity = b.entity;
    if (!FIELD_TYPES.includes(b.type)) errors.type = "Choose a field type.";
    else def.type = b.type;
  } else {
    if (b.type !== undefined && b.type !== existing.type) errors.type = "The type of a field cannot be changed.";
    if (b.key !== undefined && b.key !== existing.key) errors.key = "The key of a field cannot be changed.";
    if (b.entity !== undefined && b.entity !== existing.entity) errors.entity = "A field cannot move to another record type.";
  }
  if (!existing || b.label !== undefined) {
    const label = typeof b.label === "string" ? b.label.trim() : "";
    if (!label) errors.label = "Label is required.";
    else if (label.length > 60) errors.label = "Keep it under 60 characters.";
    else def.label = label;
  }
  if (b.help !== undefined) {
    if (typeof b.help !== "string" || b.help.trim().length > 200) errors.help = "Keep help text under 200 characters.";
    else def.help = b.help.trim();
  }
  for (const k of Object.keys(FLAGS) as (keyof typeof FLAGS)[]) if (b[k] !== undefined) { const v = bool(b[k], k, errors); if (v !== undefined) def[k] = v; }
  if (b.sortOrder !== undefined) {
    if (!Number.isInteger(b.sortOrder) || b.sortOrder < 0 || b.sortOrder > 10000) errors.sortOrder = "Order must be a whole number from 0 to 10000.";
    else def.sortOrder = b.sortOrder;
  }
  const type = existing?.type ?? def.type;
  if (b.options !== undefined && type) {
    if (!hasOptions(type)) { if (!(Array.isArray(b.options) && !b.options.length)) errors.options = "Only select fields have options."; }
    else { const o = cleanOptions(b.options, errors); if (o) def.options = o; }
  }
  if (!existing && type && hasOptions(type) && !errors.options && !(def.options || []).length) errors.options = "Add at least one option.";
  if (existing && def.options) {
    if (!def.options.some(o => !o.archived)) errors.options = "Keep at least one active option.";
    const kept = new Set(def.options.map(o => o.value));
    const removed = existing.options.filter(o => !kept.has(o.value)).map(o => o.value);
    if (removed.length && !errors.options) {
      const used = optionsInUse(db, existing);
      const inUse = existing.options.filter(o => removed.includes(o.value) && used.has(o.value));
      if (inUse.length) errors.options = `${inUse.map(o => `"${o.label}"`).join(", ")} ${inUse.length === 1 ? "is" : "are"} in use. Archive ${inUse.length === 1 ? "it" : "them"} instead of removing.`;
    }
  }
  const entity = existing?.entity ?? def.entity;
  if (entity && def.showInList && !existing?.showInList && !existing?.archivedAt && listCount(db, entity) >= MAX_LIST_FIELDS) {
    errors.showInList = `At most ${MAX_LIST_FIELDS} fields can show in the list. Turn one off first.`;
  }
  if (!existing && def.entity && def.label) {
    const taken = (k: string) => !!db.prepare("SELECT 1 FROM custom_fields WHERE entity = ? AND key = ?").get(def.entity, k);
    if (b.key !== undefined) {
      if (typeof b.key !== "string" || !KEY.test(b.key)) errors.key = "Keys use lowercase letters, digits and underscores, 2 to 40 characters, starting with a letter.";
      else if (isReservedKey(b.key)) errors.key = "This key is reserved. Choose another.";
      else if (taken(b.key)) errors.key = "Another field (maybe archived) already uses this key.";
      else def.key = b.key;
    } else {
      let base = (slug(def.label).length >= 2 ? slug(def.label) : "field").slice(0, 36);
      if (isReservedKey(base)) base = `${base.slice(0, 30)}_field`;
      let k = base, n = 2;
      while (taken(k)) k = `${base}_${n++}`;
      def.key = k;
    }
    if (activeCount(db, def.entity) >= MAX_ACTIVE_FIELDS) errors.label = `Each record type can have at most ${MAX_ACTIVE_FIELDS} active fields. Archive one first.`;
  }
  return Object.keys(errors).length ? { errors } : { def };
}

const ACTIVITY_ENTITY = "custom_field";
const snapshot = (d: FieldDef) => ({ entity: d.entity, key: d.key, label: d.label, type: d.type, options: d.options, required: d.required, help: d.help, sortOrder: d.sortOrder, showInList: d.showInList, showOnRecord: d.showOnRecord, searchable: d.searchable, archivedAt: d.archivedAt });

export function registerCustomFieldRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf }: Helpers) {
  const pre = { preHandler: requireUser };
  const adminOnly = "Only Admins can manage custom fields.";
  const manage = (u: any) => allows(u, "manageSchema");
  const bad = (reply: any, fields: DefErrors) => reply.code(400).send({ error: "Please fix the highlighted fields.", fields });

  // Every signed-in user reads definitions (forms and record pages need them); archived ones only for Admins.
  app.get("/api/custom-fields", pre, async (req, reply) => {
    const q = req.query as any;
    if (q.entity !== undefined && !isEntity(q.entity)) return reply.code(400).send({ error: "Unknown record type." });
    return { fields: loadDefs(db, q.entity, manage(req.user)), max: MAX_ACTIVE_FIELDS };
  });

  app.post("/api/custom-fields", pre, async (req, reply) => {
    if (!manage(req.user)) return deny(reply, adminOnly);
    const out = cleanDef(db, req.body);
    if ("errors" in out) return bad(reply, out.errors);
    const d = out.def as FieldDef;
    const id = "cf" + crypto.randomBytes(6).toString("hex");
    db.transaction(() => {
      const order = d.sortOrder ?? ((db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 n FROM custom_fields WHERE entity = ?").get(d.entity) as any).n as number);
      db.prepare(`INSERT INTO custom_fields (id, entity, key, label, type, options, required, help, sort_order, show_in_list, show_on_record, searchable, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, d.entity, d.key, d.label, d.type, JSON.stringify(d.options || []), d.required ? 1 : 0, d.help || "",
        order, d.showInList ? 1 : 0, d.showOnRecord === false ? 0 : 1, d.searchable ? 1 : 0, req.user!.id);
      const created = getDef(db, id)!;
      logActivity(db, actorOf(req), "field_create", ACTIVITY_ENTITY, id, `Created custom field "${created.label}" on ${created.entity}`, { after: snapshot(created) });
    })();
    return reply.code(201).send(getDef(db, id));
  });

  app.patch("/api/custom-fields/:id", pre, async (req, reply) => {
    if (!manage(req.user)) return deny(reply, adminOnly);
    const before = getDef(db, (req.params as any).id);
    if (!before) return reply.code(404).send({ error: "Field not found." });
    const out = cleanDef(db, req.body, before);
    if ("errors" in out) return bad(reply, out.errors);
    const d = out.def;
    const after = { ...before, ...d };
    if (JSON.stringify(snapshot(before)) === JSON.stringify(snapshot(after))) return before;
    db.transaction(() => {
      db.prepare(`UPDATE custom_fields SET label = ?, options = ?, required = ?, help = ?, sort_order = ?, show_in_list = ?, show_on_record = ?, searchable = ?,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).run(after.label, JSON.stringify(after.options), after.required ? 1 : 0, after.help,
        after.sortOrder, after.showInList ? 1 : 0, after.showOnRecord ? 1 : 0, after.searchable ? 1 : 0, before.id);
      logActivity(db, actorOf(req), "field_edit", ACTIVITY_ENTITY, before.id, `Edited custom field "${after.label}" on ${before.entity}`, { before: snapshot(before), after: snapshot(after) });
    })();
    return getDef(db, before.id);
  });

  for (const [verb, archive] of [["archive", true], ["restore", false]] as const) {
    app.post(`/api/custom-fields/:id/${verb}`, pre, async (req, reply) => {
      if (!manage(req.user)) return deny(reply, adminOnly);
      const before = getDef(db, (req.params as any).id);
      if (!before) return reply.code(404).send({ error: "Field not found." });
      if (!!before.archivedAt === archive) return before;
      if (!archive && activeCount(db, before.entity) >= MAX_ACTIVE_FIELDS) return reply.code(400).send({ error: `Each record type can have at most ${MAX_ACTIVE_FIELDS} active fields. Archive one first.` });
      if (!archive && before.showInList && listCount(db, before.entity) >= MAX_LIST_FIELDS) return reply.code(400).send({ error: `At most ${MAX_LIST_FIELDS} fields can show in the list. Turn one off first.` });
      db.transaction(() => {
        db.prepare(`UPDATE custom_fields SET archived_at = ${archive ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" : "NULL"}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).run(before.id);
        const after = getDef(db, before.id)!;
        logActivity(db, actorOf(req), archive ? "field_archive" : "field_restore", ACTIVITY_ENTITY, before.id, `${archive ? "Archived" : "Restored"} custom field "${before.label}" on ${before.entity}`, { before: snapshot(before), after: snapshot(after) });
      })();
      return getDef(db, before.id);
    });
  }
}
