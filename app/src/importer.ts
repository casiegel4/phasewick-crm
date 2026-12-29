import type { DB } from "./db.js";
import { parseCsv } from "./csv.js";
import { parseXlsx } from "./xlsx.js";
import { listAssignees, COLLECTIONS, cleanInput, insert, newId, remove, stampNewPursuit } from "./records.js";
import { CONTRACT_TYPES, STAGES } from "./pipeline.js";
import { logActivity, type Actor } from "./activity.js";
import { loadDefs, type FieldDef, type FieldType } from "./custom.js";

export type ImportKind = "partners" | "contacts" | "pursuits";

/** `top` marks the top-capability columns: their values lead the partner's capabilities list (see topCaps). */
export interface ImportTarget { key: string; label: string; synonyms: string[]; list?: boolean; top?: boolean; custom?: boolean; field?: string; type?: FieldType; required?: boolean; help?: string }

/** Columns a CSV/Excel file may map to, with header synonyms used to suggest a mapping. */
export const TARGETS: Record<ImportKind, ImportTarget[]> = {
  partners: [
    { key: "name", label: "Company name", synonyms: ["name", "company", "company name", "partner", "partner name", "organization"] },
    { key: "type", label: "Type (Prime, Sub, Mentor, Consortium)", synonyms: ["type", "partner type", "relationship"] },
    { key: "uei", label: "UEI", synonyms: ["uei", "sam uei", "unique entity id"] },
    { key: "caps", label: "Capabilities (separate with ;)", synonyms: ["caps", "capabilities", "capability", "services"], list: true },
    { key: "cap1", label: "Top capability 1", synonyms: ["capability 1", "capability #1", "cap 1", "top capability 1", "top capability", "primary capability", "top 3 capabilities", "top three capabilities", "top capabilities"], list: true, top: true },
    { key: "cap2", label: "Top capability 2", synonyms: ["capability 2", "capability #2", "cap 2", "top capability 2", "secondary capability"], list: true, top: true },
    { key: "cap3", label: "Top capability 3", synonyms: ["capability 3", "capability #3", "cap 3", "top capability 3", "tertiary capability"], list: true, top: true },
    { key: "vehicles", label: "Vehicles (separate with ;)", synonyms: ["vehicles", "vehicle", "contract vehicles"], list: true },
    { key: "ta", label: "Teaming agreement", synonyms: ["ta", "teaming", "teaming agreement", "ta status"] },
    { key: "nda", label: "NDA", synonyms: ["nda", "nda status"] },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "comments"] }
  ],
  contacts: [
    { key: "name", label: "Full name", synonyms: ["name", "full name", "contact", "contact name"] },
    { key: "role", label: "Role or title", synonyms: ["role", "title", "job title", "position"] },
    { key: "org", label: "Organization", synonyms: ["org", "organization", "agency", "company"] },
    { key: "division", label: "Division supported", synonyms: ["division", "division supported"] },
    { key: "kind", label: "Kind (Government or Partner)", synonyms: ["kind", "type", "contact type"] },
    { key: "email", label: "Email", synonyms: ["email", "e-mail", "email address"] },
    { key: "phone", label: "Phone", synonyms: ["phone", "phone number", "telephone", "tel"] },
    { key: "owner", label: "Owner (team initials)", synonyms: ["owner", "assigned to"] },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "comments"] }
  ],
  pursuits: [
    { key: "title", label: "Title", synonyms: ["title", "opportunity", "opportunity title", "opportunity name", "pursuit", "pursuit title", "name", "program", "project"] },
    { key: "agency", label: "Agency", synonyms: ["agency", "customer", "client", "organization", "department", "command"] },
    { key: "solicitation", label: "Solicitation", synonyms: ["solicitation", "solicitation number", "rfp", "rfp number", "notice id", "number"] },
    { key: "naics", label: "NAICS", synonyms: ["naics", "naics code"] },
    { key: "type", label: "Notice type", synonyms: ["type", "notice type", "opportunity type"] },
    { key: "setAside", label: "Set-aside", synonyms: ["set aside", "set-aside", "setaside", "socioeconomic"] },
    { key: "role", label: "Role (Prime or Sub)", synonyms: ["role", "prime/sub", "prime or sub"] },
    { key: "vehicle", label: "Vehicle", synonyms: ["vehicle", "contract vehicle"] },
    { key: "stage", label: "Stage", synonyms: ["stage", "status", "phase", "pipeline stage"] },
    { key: "due", label: "Response due date (YYYY-MM-DD)", synonyms: ["due", "due date", "proposal due", "response due", "close date"] },
    { key: "qaCutoff", label: "Q&A cutoff (YYYY-MM-DD)", synonyms: ["qa cutoff", "q&a cutoff", "questions due", "q&a due"] },
    { key: "totalValue", label: "TCV / Total value ($)", synonyms: ["tcv", "total value", "total contract value", "value", "contract value", "est value", "estimated value", "value ($)"] },
    { key: "ceilingValue", label: "Ceiling ($)", synonyms: ["ceiling", "ceiling value", "contract ceiling", "ceiling ($)"] },
    { key: "shareValue", label: "Work-share value ($)", synonyms: ["share value", "work share", "work-share", "our share"] },
    { key: "targetPct", label: "Target % (0-100)", synonyms: ["target %", "target pct", "target percent"] },
    { key: "pwin", label: "Pwin % (0-100)", synonyms: ["pwin", "p win", "pwin %", "win probability", "probability of win", "probability"] },
    { key: "pgo", label: "pGo % (0-100)", synonyms: ["pgo", "p go", "pgo %", "go probability", "probability of go", "bid probability"] },
    { key: "contractType", label: "Contract type (Standard, IDIQ, GWAC, Unfunded)", synonyms: ["contract type", "funding type", "contract / funding type"] },
    { key: "priority", label: "Priority (High, Medium, Low)", synonyms: ["priority"] },
    { key: "owner", label: "Owner (name or team id)", synonyms: ["owner", "capture lead", "bd lead", "lead", "assigned to"] },
    { key: "incumbent", label: "Incumbent", synonyms: ["incumbent"] },
    { key: "psc", label: "PSC", synonyms: ["psc", "psc code", "product service code", "classification code"] },
    { key: "office", label: "Office / sub-agency", synonyms: ["office", "sub-agency", "sub agency", "subagency", "contracting office", "buying office"] },
    { key: "placeOfPerformance", label: "Place of performance", synonyms: ["place of performance", "pop location", "location", "performance location"] },
    { key: "popStart", label: "Period of performance start (YYYY-MM-DD)", synonyms: ["pop start", "period of performance start", "performance start", "start date"] },
    { key: "popEnd", label: "Period of performance end (YYYY-MM-DD)", synonyms: ["pop end", "period of performance end", "performance end", "end date"] },
    { key: "recompete", label: "New work or recompete", synonyms: ["recompete", "new or recompete", "new/recompete", "competition type"] },
    { key: "incumbentContract", label: "Contract being recompeted", synonyms: ["incumbent contract", "current contract", "contract being replaced", "predecessor contract"] },
    { key: "rfiDate", label: "RFI date (YYYY-MM-DD)", synonyms: ["rfi date", "rfi release", "sources sought date"] },
    { key: "draftRfpDate", label: "Draft RFP date (YYYY-MM-DD)", synonyms: ["draft rfp", "draft rfp date", "draft rfp release"] },
    { key: "rfpDate", label: "Final RFP date (YYYY-MM-DD)", synonyms: ["rfp date", "final rfp", "final rfp date", "rfp release", "rfp release date"] },
    { key: "awardDate", label: "Expected award date (YYYY-MM-DD)", synonyms: ["award date", "expected award", "expected award date", "est award date", "estimated award date", "anticipated award"] },
    { key: "competitors", label: "Competitors (separate with ;)", synonyms: ["competitors", "competition", "known competitors"], list: true },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "comments", "description", "summary"] }
  ]
};

export const MAX_IMPORT_ROWS = 5000;
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
/** Normalized key for duplicate matching. Case, spacing, punctuation and zero-width or format characters do not distinguish names. */
export function nameKey(s: string): string {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase().replace(/\s+/g, " ");
}
const DUP_LABEL: Record<string, string> = { name: "name", uei: "UEI", email: "email", nameorg: "name and organization", titleagency: "title and agency" };

const IMPORT_TYPE_HINT: Record<FieldType, string> = {
  text: "", longtext: "", number: "number", date: "YYYY-MM-DD", select: "one option", multiselect: "options, separate with ;", checkbox: "Yes or No",
  url: "http(s) link", email: "", phone: ""
};

/**
 * The fixed targets plus one per active custom field (key `custom.<key>`), matched by label or key. Archived fields are
 * not importable. `setAsidesEnabled=false` drops the set-aside target for pursuits (the field stays on the
 * record and the API unchanged, so turning the flag back on restores it).
 */
export function importTargets(db: DB, kind: ImportKind, setAsidesEnabled = true): ImportTarget[] {
  const custom = loadDefs(db, kind, false).map((d): ImportTarget => {
    const hint = IMPORT_TYPE_HINT[d.type];
    return {
      key: `custom.${d.key}`, field: d.key, custom: true, type: d.type, required: d.required, help: d.help,
      label: `${d.label}${hint ? ` (${hint})` : ""}`, synonyms: [...new Set([norm(d.label), d.key, d.key.replace(/_/g, " ")])]
    };
  });
  const base = TARGETS[kind].filter(t => setAsidesEnabled || t.key !== "setAside");
  return [...base, ...custom];
}

/** Built-in targets pick first; a custom field is not suggested a column another target already took. */
export function suggestMapping(targets: ImportTarget[], headers: string[]): Record<string, number | null> {
  const out: Record<string, number | null> = {}, taken = new Set<number>();
  for (const t of targets) {
    const i = headers.findIndex((h, n) => t.synonyms.includes(norm(h)) && !(t.custom && taken.has(n)));
    out[t.key] = i >= 0 ? i : null;
    if (i >= 0) taken.add(i);
  }
  return out;
}

/**
 * CSV-friendly spellings before cleanCustom checks the type: option labels for option values, 1,250 for 1250, and numbers
 * and phones without the leading ' that the export's formula guard adds to values like -5 or +44.
 */
function importCell(d: FieldDef, v: string): unknown {
  const option = (s: string) => {
    const t = s.trim(), o = d.options.find(x => !x.archived && (x.value === t || norm(x.label) === norm(t)));
    return o ? o.value : t;
  };
  if (d.type === "select") return option(v);
  if (d.type === "multiselect") return v.split(/[;|]/).map(s => s.trim()).filter(Boolean).map(option);
  if (d.type === "number" || d.type === "phone") v = v.replace(/^'/, "");
  if (d.type === "number" && /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) return v.replace(/,/g, "");
  return v;
}

/** Normalizes common spreadsheet date formats (MM/DD/YYYY, YYYY/MM/DD) to YYYY-MM-DD; passes other values through. */
function normalizeDateCell(v: string): string {
  const s = v.replace(/^'/, "").trim();
  if (!s || /^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (mdy) return `${mdy[3]}-${mdy[1].padStart(2, "0")}-${mdy[2].padStart(2, "0")}`;
  const ymd = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
  return s;
}

/** The short code in a choice's trailing, non-nested parenthetical, e.g. "2808a" for "Facility construction (2808a)". */
const trailingCode = (choice: string) => /\(([^()]+)\)\s*$/.exec(choice)?.[1] ?? null;
/** Exact match first; otherwise a bare authority code (e.g. "2808a") maps to the choice whose trailing code matches. */
const matchChoice = (choices: readonly string[], raw: string) => {
  const n = norm(raw);
  const exact = choices.find(c => norm(c) === n);
  if (exact) return exact;
  const byCode = choices.find(c => { const code = trailingCode(c); return code !== null && norm(code) === n; });
  return byCode ?? raw;
};

/**
 * A partner's capabilities from one CSV row. The mapped top-capability columns come first, in the order those columns appear in
 * the file; the Capabilities column follows, in the order its entries are written. Repeats are dropped (ignoring case). No ranking
 * is inferred: the first three entries are the top three, and without top-capability columns they are the first three written.
 */
export function topCaps(row: Record<string, any>, mapping: Record<string, number | null>, targets: ImportTarget[]): string[] {
  const tops = targets.filter(t => t.top && mapping[t.key] != null).sort((a, b) => mapping[a.key]! - mapping[b.key]!);
  const seen = new Set<string>();
  return [...tops.flatMap(t => row[t.key] || []), ...(row.caps || [])].filter((c: string) => {
    const k = norm(c);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface PreviewRow { line: number; values: Record<string, any>; status: "new" | "duplicate" | "problem"; reason: string }
export interface Preview { kind: ImportKind; headers: string[]; mapping: Record<string, number | null>; rows: PreviewRow[]; counts: { new: number; duplicate: number; problem: number }; error?: string }

export type ImportPayload = { csv?: string; xlsxBase64?: string };

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(clean, "base64"));
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type ValueMap = Record<string, Record<string, string>>;

/** Sanitizes a client-supplied value translation map (field -> { rawValue: targetValue }) into null-prototype maps. */
export function cleanValueMap(raw: unknown): ValueMap {
  const out: ValueMap = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [field, entries] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof field !== "string" || !field || field.length > 80) continue;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
    const map: Record<string, string> = Object.create(null);
    let count = 0;
    for (const [from, to] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof from !== "string" || typeof to !== "string") continue;
      const k = from.trim();
      const v = to.trim();
      if (!k || k.length > 200 || v.length > 200) continue;
      map[k] = v;
      if (++count >= 200) break;
    }
    if (count > 0) out[field] = map;
  }
  return out;
}

export function parseImportTable(input: string | ImportPayload): { table: string[][] } | { error: string } {
  if (typeof input === "string") return { table: parseCsv(input) };
  if (input && typeof input.xlsxBase64 === "string" && input.xlsxBase64.trim()) {
    try {
      const bytes = decodeBase64(input.xlsxBase64);
      return { table: parseXlsx(bytes) };
    } catch (err: any) {
      return { error: err?.message || "Could not read the Excel (.xlsx) file." };
    }
  }
  return { table: parseCsv(String(input?.csv || "")) };
}

export function buildPreview(
  db: DB,
  kind: ImportKind,
  source: string | ImportPayload,
  mappingIn?: Record<string, unknown>,
  opts: { valueMap?: unknown; setAsidesEnabled?: boolean } = {}
): Preview {
  const empty = { new: 0, duplicate: 0, problem: 0 };
  if (!TARGETS[kind]) return { kind, headers: [], mapping: {}, rows: [], counts: empty, error: "Unknown import type." };
  const parsed = parseImportTable(source);
  if ("error" in parsed) return { kind, headers: [], mapping: {}, rows: [], counts: empty, error: parsed.error };
  const table = parsed.table;
  if (!table.length) return { kind, headers: [], mapping: {}, rows: [], counts: empty, error: "The file is empty." };
  const [headers, ...body] = table;
  if (body.length > MAX_IMPORT_ROWS) return { kind, headers, mapping: {}, rows: [], counts: empty, error: `Too many rows (${body.length}). The limit is ${MAX_IMPORT_ROWS}.` };

  const valueMap = cleanValueMap(opts.valueMap);
  const targets = importTargets(db, kind, opts.setAsidesEnabled ?? true);
  const defs = loadDefs(db, kind, false);
  const mapping: Record<string, number | null> = {};
  const suggested = suggestMapping(targets, headers);
  for (const t of targets) {
    const raw = mappingIn ? mappingIn[t.key] : suggested[t.key];
    const n = raw === null || raw === undefined || raw === "" ? null : Number(raw);
    mapping[t.key] = n !== null && Number.isInteger(n) && n >= 0 && n < headers.length ? n : null;
  }

  const teamRows = kind === "pursuits" ? (db.prepare("SELECT id, name FROM team").all() as { id: string; name: string }[]) : [];
  const accounts = kind === "pursuits" ? listAssignees(db) : [];
  const resolveOwner = (v: string) => {
    if (!v) return "";
    const exact = teamRows.find(t => t.id === v || norm(t.id) === norm(v) || norm(t.name) === norm(v));
    if (exact) return exact.id;
    // Then an account, by name. A name two accounts share is left as typed, so the row asks for a fix.
    const named = accounts.filter(u => norm(u.name) === norm(v));
    return named.length === 1 ? String(named[0].id) : v;
  };
  const translate = (fieldKey: string, val: string): string => {
    if (!val) return val;
    const fMap = Object.hasOwn(valueMap, fieldKey) ? valueMap[fieldKey] : undefined;
    if (!fMap) return val;
    return Object.hasOwn(fMap, val) ? fMap[val] : val;
  };
  const stageChoices = STAGES;

  const c = COLLECTIONS[kind];
  const existing = db.prepare(`SELECT * FROM ${kind}`).all() as any[];
  const seen = new Map<string, string>();
  const keysFor = (v: Record<string, any>): string[] =>
    kind === "partners"
      ? [v.name && "name:" + nameKey(v.name), v.uei && "uei:" + norm(v.uei)].filter(Boolean)
      : kind === "contacts"
        ? [v.email && "email:" + norm(v.email), v.name && "nameorg:" + norm(v.name) + "|" + norm(v.org || "")].filter(Boolean)
        : [v.title && "titleagency:" + nameKey(v.title) + "|" + nameKey(v.agency || "")].filter(Boolean);
  for (const r of existing) for (const k of keysFor(r)) seen.set(k, "already in the CRM");

  const rows: PreviewRow[] = body.map((cells, idx) => {
    const raw: Record<string, any> = { custom: {} };
    for (const t of targets) {
      const i = mapping[t.key];
      const cell = i === null ? "" : (cells[i] ?? "").trim();
      const v = t.list ? cell : translate(t.key, cell);
      if (t.custom) { if (v) raw.custom[t.field!] = importCell(defs.find(d => d.key === t.field)!, v); }
      else raw[t.key] = t.list ? v.split(/[;|]/).map(s => translate(t.key, s.trim())).filter(Boolean) : v;
    }
    if (kind === "pursuits") {
      if (raw.stage) raw.stage = matchChoice(stageChoices, raw.stage);
      if (raw.contractType) raw.contractType = matchChoice(CONTRACT_TYPES, raw.contractType);
      if (raw.role) raw.role = matchChoice(["Prime", "Sub"], raw.role);
      if (raw.priority) raw.priority = matchChoice(["High", "Medium", "Low"], raw.priority);
      if (raw.due) raw.due = normalizeDateCell(raw.due);
      if (raw.qaCutoff) raw.qaCutoff = normalizeDateCell(raw.qaCutoff);
      for (const k of ["popStart", "popEnd", "rfiDate", "draftRfpDate", "rfpDate", "awardDate"]) if (raw[k]) raw[k] = normalizeDateCell(raw[k]);
      if (raw.ceilingValue) raw.ceilingValue = String(raw.ceilingValue).replace(/^'/, "");
      if (raw.recompete) raw.recompete = /^(y|yes|true|recompete)$/i.test(raw.recompete.trim()) ? "Recompete" : /^(n|no|false|new|new work)$/i.test(raw.recompete.trim()) ? "New work" : raw.recompete;
      if (raw.totalValue) raw.totalValue = String(raw.totalValue).replace(/^'/, "");
      if (raw.shareValue) raw.shareValue = String(raw.shareValue).replace(/^'/, "");
      if (raw.targetPct) raw.targetPct = String(raw.targetPct).replace(/^'/, "");
      for (const k of ["pwin", "pgo"]) if (raw[k]) raw[k] = String(raw[k]).replace(/^'/, "");
      if (raw.owner) raw.owner = resolveOwner(raw.owner);
    }
    const tops = targets.filter(t => t.top);
    if (tops.length) raw.caps = topCaps(raw, mapping, targets);
    const line = idx + 2;
    const { values, errors } = cleanInput(c, raw, false, db);
    for (const t of tops) if (mapping[t.key] != null) values[t.key] = raw[t.key];
    if (Object.keys(errors).length) {
      return { line, values: raw, status: "problem", reason: Object.entries(errors).map(([k, m]) => `${targets.find(t => t.key === k)?.label || k}: ${m}`).join(" ") };
    }
    const dupKey = keysFor(values).find(k => seen.has(k));
    if (dupKey) return { line, values, status: "duplicate", reason: `Same ${DUP_LABEL[dupKey.split(":")[0]]} ${seen.get(dupKey)}.` };
    for (const k of keysFor(values)) seen.set(k, `as line ${line} of this file`);
    return { line, values, status: "new", reason: "" };
  });
  const counts = { new: 0, duplicate: 0, problem: 0 };
  rows.forEach(r => counts[r.status]++);
  return { kind, headers, mapping, rows, counts };
}

export function commitImport(
  db: DB,
  actor: Actor,
  kind: ImportKind,
  source: string | ImportPayload,
  mapping: Record<string, unknown> | undefined,
  filename: string,
  opts: { valueMap?: unknown; setAsidesEnabled?: boolean } = {}
) {
  return db.transaction(() => {
    const preview = buildPreview(db, kind, source, mapping, opts);
    if (preview.error) return { error: preview.error };
    const toAdd = preview.rows.filter(r => r.status === "new");
    if (!toAdd.length) return { error: "There are no new rows to import." };
    const batchId = newId("b");
    const name = String(filename || "").slice(0, 200);
    const batchTable = kind === "pursuits" ? "pursuit_import_batches" : "import_batches";
    db.prepare(`INSERT INTO ${batchTable} (id, kind, filename, row_count, created_by) VALUES (?, ?, ?, ?, ?)`).run(batchId, kind, name, toAdd.length, actor.id);
    const c = COLLECTIONS[kind];
    const today = new Date().toISOString().slice(0, 10);
    for (const r of toAdd) {
      const vals = { ...r.values };
      if (kind === "pursuits") stampNewPursuit(vals, today);
      insert(db, c, vals, {
        createdBy: actor.id,
        importBatchId: batchId,
        history: kind === "contacts" ? [] : [{ d: today, by: actor.email, text: `Imported from ${name || "CSV"}.` }]
      });
    }
    logActivity(db, actor, "import", kind, batchId, `Imported ${toAdd.length} ${kind} from ${name || "CSV"} (skipped ${preview.counts.duplicate} duplicates, ${preview.counts.problem} problem rows)`,
      { batchId, added: toAdd.length, duplicates: preview.counts.duplicate, problems: preview.counts.problem });
    return { batchId, added: toAdd.length, skipped: preview.counts.duplicate, problems: preview.counts.problem };
  })();
}

export function findImportBatch(db: DB, batchId: string): { batch: any; table: "import_batches" | "pursuit_import_batches" } | null {
  const b1 = db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as any;
  if (b1) return { batch: b1, table: "import_batches" };
  const b2 = db.prepare("SELECT * FROM pursuit_import_batches WHERE id = ?").get(batchId) as any;
  if (b2) return { batch: b2, table: "pursuit_import_batches" };
  return null;
}

export function listImportBatches(db: DB, ownUserId?: number) {
  return db.prepare(`SELECT b.*, u.email AS created_by_email, (SELECT email FROM users WHERE id = b.undone_by) AS undone_by_email
    FROM (
      SELECT id, kind, source, filename, row_count, created_by, created_at, undone_at, undone_by FROM import_batches
      UNION ALL
      SELECT id, kind, '' AS source, filename, row_count, created_by, created_at, undone_at, undone_by FROM pursuit_import_batches
    ) b
    LEFT JOIN users u ON u.id = b.created_by
    ${ownUserId !== undefined ? "WHERE b.created_by = ?" : ""}
    ORDER BY b.created_at DESC LIMIT 100`).all(...(ownUserId !== undefined ? [ownUserId] : [])) as any[];
}

export function undoImport(db: DB, actor: Actor, batchId: string) {
  return db.transaction(() => {
    const found = findImportBatch(db, batchId);
    if (!found) return { error: "Import not found.", status: 404 };
    const { batch, table } = found;
    if (batch.undone_at) return { error: "This import was already undone.", status: 409 };
    const c = COLLECTIONS[batch.kind as ImportKind];
    const ids = (db.prepare(`SELECT id FROM ${batch.kind} WHERE import_batch_id = ?`).all(batchId) as any[]).map(r => r.id);
    for (const id of ids) for (const f of remove(db, c, id)) logActivity(db, actor, "delete", f.entity, f.id, `Deleted ${f.entity === "contract" ? "contract" : "follow-up"} "${f.text}" with its ${c.entity}`, { [c.entity]: id });
    // A LinkedIn connections import (importer/src/linkedin.ts) also creates companies (partners) tagged with this
    // same batch id; undoing it removes those too. Every other batch's `source` is "" (036_contact_linkedin.sql),
    // so this is a no-op for every import kind that existed before this feature.
    let companiesRemoved = 0;
    if (batch.source === "linkedin") {
      const partnerIds = (db.prepare("SELECT id FROM partners WHERE import_batch_id = ?").all(batchId) as any[]).map(r => r.id);
      for (const pid of partnerIds) {
        for (const f of remove(db, COLLECTIONS.partners, pid)) logActivity(db, actor, "delete", f.entity, f.id, `Deleted ${f.entity === "contract" ? "contract" : "follow-up"} "${f.text}" with its partner`, { partner: pid });
        logActivity(db, actor, "delete", "partner", pid, `Deleted a company created by LinkedIn import ${batchId}`, { partner: pid });
      }
      companiesRemoved = partnerIds.length;
    }
    db.prepare(`UPDATE ${table} SET undone_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), undone_by = ? WHERE id = ?`).run(actor.id, batchId);
    logActivity(db, actor, "import_undo", batch.kind, batchId, `Undid import ${batchId}: removed ${ids.length} ${batch.kind}${companiesRemoved ? ` and ${companiesRemoved} companies` : ""}`, { batchId, removed: ids.length, ...(companiesRemoved ? { companiesRemoved } : {}) });
    return { removed: ids.length + companiesRemoved };
  })();
}
