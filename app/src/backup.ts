// Admin backup: a JSON copy of every table, and a restore that replaces the CRM data from such a copy in one transaction.
// Restore never touches users, sessions, the activity log or the AI usage ledger, so it cannot change who can sign in or
// what an Admin can do. Shared by app/src/app.ts and the Worker.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DB } from "./db.js";
import { activityScope, logActivity } from "./activity.js";
import { COLLECTIONS, JSON_EXTRA, ROLES, can, list, type Role } from "./records.js";
import { isKnownCapability } from "./permissions.js";
import { RB_KINDS, RB_STATUSES, listFollowups, listResponses, type Helpers, type StepUpHelper } from "./features.js";
import { cleanProfile, getProfile, withScores } from "./scoring.js";
import { withAiSuggestions } from "./ai-score.js";
import { STAGES, isHttpUrl } from "./pipeline.js";
import { withPartnerStats } from "./partners.js";
import { CONTRACT_STATUSES, listContracts } from "./contracts.js";
import { SAM_SET_ASIDES, SAM_SOURCE, listSearches } from "./sam.js";
import { COCOMS, ROADMAP_STATUSES, listRoadmap } from "./roadmap.js";
import { MAX_SECTION_BODY, MAX_SECTION_TITLE, MAX_TEMPLATE_BODY, MAX_TEMPLATE_NAME, PROPOSAL_KINDS, PROPOSAL_STATUSES, listProposalTemplates, listPursuitProposals } from "./proposals.js";
import { dashboardRowProblem } from "./dashboards.js";
import { snapshotRowProblem } from "./pipeline-history.js";
import { CLIENT_STATUSES, LAYOUT_KINDS, parseBoardScope, validateLayoutJson } from "./clients.js";
import {
  CLIENT_FILE_ALLOWED_EXTENSIONS, CLIENT_FILE_CHUNK_SIZE, CLIENT_FILE_MAX_BYTES, CLIENT_FILE_MAX_TOTAL_BYTES,
  CLIENT_FILENAME_MAX, CLIENT_FOLDER_NAME_MAX, mimeForExt
} from "./client-files.js";
import { DEFAULTED_PROPOSAL_TEMPLATE_SETTING } from "./default-proposal-template.js";
import { brandProposalTemplateIds } from "./brand-layer.js";
import { isIsoCalendarDate } from "./linkedin.js";

export const BACKUP_FORMAT = "phasewick-backup";
export const BACKUP_VERSION = 1;
export const RESTORE_CONFIRM = "RESTORE";
const MAX_ROWS = 50000;

/** Replaced by a restore, in insert order (parents before the rows that reference them).
 *  037_chats.sql's chats / chat_messages / client_file_text, 038_user_prefs.sql's user_prefs, and
 *  039_ai_memory.sql's ai_memories / ai_memory_settings, and 041_proposal_jobs.sql's proposal_draft_jobs are
 *  deliberately NOT here: they still round-trip through
 *  buildBackup() (exportTables() below includes every table except SKIP_TABLES), so a backup file carries them, but
 *  restoreBackup() never deletes or inserts them — a chat conversation, a user's theme preference, rows from the retired AI memory feature and
 *  proposal draft job status are the user's own private data, not CRM record data, and client_file_text is just a derived cache
 *  (backfillFileText in client-files.ts rebuilds it).
 *  Same spirit as sessions/activity_log staying untouched by a restore, kept separate only because those two are
 *  excluded from the export entirely while chats/chat_messages/client_file_text/user_prefs/ai_memories/ai_memory_settings/proposal_draft_jobs are not. */
export const RESTORE_TABLES = ["role_permissions", "settings", "custom_fields", "company_profile", "team", "import_batches", "pursuit_import_batches", "partners", "contacts", "clients", "client_stages", "client_folders", "client_files", "client_file_chunks", "pursuits", "board_positions", "contracts", "task_orders", "sam_searches", "sam_notices", "responses", "followups", "ai_suggestions", "partner_contributions", "agreement_reminders", "roadmap_items", "proposal_templates", "pursuit_proposals", "user_layouts", "dashboards", "pipeline_snapshots"] as const;
/** Additive tables that older backups may omit; treated as empty on restore. */
const OPTIONAL_TABLES = new Set<string>(["clients", "client_stages", "board_positions", "user_layouts", "client_folders", "client_files", "client_file_chunks"]);
/** Newer than some backups, and not remade from the records: a file without the table leaves the site's rows in place. */
const KEPT_WHEN_ABSENT = new Set<string>(["dashboards", "pipeline_snapshots"]);
/** Login secrets: never exported (sessions, sign-in steps in progress, MFA recovery code hashes, MFA secrets). */
/** Also never exported: the old Settings > AI models tables (migration 043, now unused), which may hold sealed API keys. */
const SKIP_TABLES = ["sessions", "auth_challenges", "password_resets", "sso_states", "mfa_recovery_codes", "saved_searches", "ai_provider_settings", "ai_provider_keys"];
const SKIP_COLUMNS: Record<string, string[]> = { users: ["password_hash", "mfa_secret", "mfa_pending_secret", "mfa_last_step"] };
/** Columns holding a users.id. Users are not restored, so ids that do not exist here become NULL. */
const USER_COLUMNS = ["created_by", "updated_by", "undone_by", "owner_user", "owner_user_id", "linked_by"];

type Table = (typeof RESTORE_TABLES)[number];
type Row = Record<string, string | number | null>;

/** Record ids come from the file on restore, so they must look like ids the app makes. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ID_COLUMNS: Partial<Record<Table, string>> = { custom_fields: "id", team: "id", import_batches: "id", pursuit_import_batches: "id", partners: "id", contacts: "id", pursuits: "id", contracts: "id", task_orders: "id", sam_searches: "id", sam_notices: "notice_id", client_folders: "id", client_files: "id", responses: "id", followups: "id", ai_suggestions: "pursuit_id", partner_contributions: "id", roadmap_items: "id", proposal_templates: "id", pursuit_proposals: "id", dashboards: "id" };
/** BLOB columns exported/restored as base64 text so the JSON backup stays scalar-only. */
const BLOB_COLUMNS: Partial<Record<Table, string[]>> = { client_file_chunks: ["bytes"] };
const MAX_DOC_BACKUP_BYTES = 1024 * 1024;
const ALLOWED_FILE_EXTS = new Set<string>([...CLIENT_FILE_ALLOWED_EXTENSIONS, "jpeg"]);
/** Link columns (http/https only, as the edit forms require), so a restored file cannot carry a javascript: or data: link. */
const URL_COLUMNS: Partial<Record<Table, string[]>> = {
  ...Object.fromEntries(Object.values(COLLECTIONS).map(c => [c.name, c.fields.filter(f => f.url).map(f => f.col)])),
  partner_contributions: ["writeup"]
};
/** JSON-text columns the read path parses: "list" must be a JSON array of text, "log" a JSON array of objects. */
const JSON_COLUMNS: Partial<Record<Table, Record<string, "list" | "log" | "object">>> = {
  company_profile: { naics: "list", set_asides: "list", vehicles: "list" },
  sam_searches: { naics: "list" },
  ...Object.fromEntries(Object.values(COLLECTIONS).map(c => [c.name, {
    ...Object.fromEntries(c.fields.filter(f => f.kind === "list").map(f => [f.col, "list"])),
    ...Object.fromEntries(JSON_EXTRA[c.name].map(k => [k, "log"])),
    custom: "object"
  }]))
};
/** Columns limited to the app's fixed choices (empty is allowed where the edit forms allow it). */
const ALLOWED: Partial<Record<Table, Record<string, string[]>>> = {
  ...Object.fromEntries(Object.values(COLLECTIONS).map(c => [c.name, Object.fromEntries(c.fields.filter(f => f.oneOf).map(f => [f.col, f.oneOf!]))])),
  // import_batches.source (036_contact_linkedin.sql): "" for every import kind that existed before LinkedIn
  // connections; "linkedin" distinguishes that one from a plain contacts import in the history and on undo.
  import_batches: { source: ["", "linkedin"] },
  responses: { kind: RB_KINDS, status: RB_STATUSES },
  contracts: { status: CONTRACT_STATUSES },
  sam_searches: { set_aside: SAM_SET_ASIDES.map(s => s[0]) },
  agreement_reminders: { kind: ["ta", "nda"] },
  roadmap_items: { cocom: [...COCOMS], status: [...ROADMAP_STATUSES] },
  pursuit_proposals: { kind: [...PROPOSAL_KINDS], status: [...PROPOSAL_STATUSES] },
  client_files: { status: ["ready"] }
};
/** Columns holding ids of other restored rows. Links to rows the file does not have are cleared, as deleting a record does. */
const LINKS: [Table, string, Table][] = [
  ["partners", "contact", "contacts"], ["contacts", "owner", "team"],
  ["pursuits", "prime", "partners"], ["pursuits", "partners", "partners"], ["pursuits", "contacts", "contacts"], ["pursuits", "owner", "team"],
  ["responses", "owner", "team"], ["responses", "pursuit", "pursuits"],
  ["followups", "owner", "team"], ["followups", "partner", "partners"], ["followups", "contact", "contacts"], ["followups", "pursuit", "pursuits"],
  ["contracts", "pursuit", "pursuits"], ["contracts", "partner", "partners"], ["sam_notices", "pursuit_id", "pursuits"],
  ["agreement_reminders", "followup", "followups"], ["roadmap_items", "pursuit_id", "pursuits"]
];
/** Rows that mean nothing without the row they point at. Rows pointing at records the file does not have are left out, as deleting the record does. */
const OWNED_BY: [Table, string, Table][] = [["partner_contributions", "partner", "partners"], ["partner_contributions", "pursuit", "pursuits"], ["agreement_reminders", "partner", "partners"], ["pursuit_proposals", "pursuit_id", "pursuits"]];
/** The JSON backup carries client file contents only while all ready files together fit in this many bytes (the old
 *  whole-site cap). Past it, the download keeps client files out and says so in `clientFilesKeptOut`, and restoring
 *  such a backup leaves the files already stored on the site in place. A one-file JSON download of a gigabyte of
 *  base64 would not fit in a Worker's memory. */
export const BACKUP_FILES_INLINE_MAX_BYTES = 20 * 1024 * 1024;
export interface ClientFilesKeptOut { files: number; bytes: number }
export interface Backup { format: string; version: number; exportedAt: string; appName: string; migrations: string[]; tables: Record<string, Row[]>; clientFilesKeptOut?: ClientFilesKeptOut }

/** Ready client files on this site: how many and their total size. */
export function readyClientFileTotals(db: DB): ClientFilesKeptOut {
  try {
    const r = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM client_files WHERE status = 'ready'").get() as { n: number; bytes: number };
    return { files: Number(r.n) || 0, bytes: Number(r.bytes) || 0 };
  } catch { return { files: 0, bytes: 0 }; }
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const appliedMigrations = (db: DB) => (db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as { version: string }[]).map(r => r.version);
const columnsOf = (db: DB, table: string) => (db.prepare(`PRAGMA table_info(${ident(table)})`).all() as { name: string }[]).map(c => c.name);

/** Every table except SQLite's and the Durable Object's own, and except sessions. */
export const exportTables = (db: DB) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
  .map(r => r.name).filter(n => !n.startsWith("sqlite_") && !n.startsWith("_cf_") && !SKIP_TABLES.includes(n));

/** `viewer` is the person exporting: the activity log holds only their own entries unless they are the account owner. Restore never reads it. */
function blobToBase64(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v;
  if (Buffer.isBuffer(v)) return v.toString("base64");
  if (v instanceof Uint8Array) return Buffer.from(v).toString("base64");
  if (v instanceof ArrayBuffer) return Buffer.from(v).toString("base64");
  return null;
}

export function buildBackup(db: DB, appName: string, viewer: { id: number; isOwner?: boolean }): Backup {
  const tables: Record<string, Row[]> = {};
  const fileTotals = readyClientFileTotals(db);
  const keepFilesOut = fileTotals.bytes > BACKUP_FILES_INLINE_MAX_BYTES;
  for (const t of exportTables(db)) {
    // Too many file bytes for one JSON download: leave the file rows and their chunks out entirely (never read).
    if (keepFilesOut && (t === "client_files" || t === "client_file_chunks")) continue;
    const skip = SKIP_COLUMNS[t] || [];
    const cols = columnsOf(db, t).filter(c => !skip.includes(c));
    const scope = t === "activity_log" ? activityScope(viewer) : { sql: "1 = 1", args: [] };
    const rows = db.prepare(`SELECT ${cols.map(ident).join(", ")} FROM ${ident(t)} WHERE ${scope.sql} ORDER BY rowid`).all(...scope.args) as Row[];
    let mapped = rows;
    // Client files: export ready rows only; chunks for those files only (filter after all tables collected).
    if (t === "client_files") mapped = rows.filter(r => r.status === "ready");
    const blobs = BLOB_COLUMNS[t as Table];
    if (blobs?.length) {
      tables[t] = mapped.map(row => {
        const next = { ...row };
        for (const col of blobs) {
          if (col in next) next[col] = blobToBase64(next[col]);
        }
        return next;
      });
    } else {
      tables[t] = mapped;
    }
  }
  if (tables.client_files && tables.client_file_chunks) {
    const readyIds = new Set(tables.client_files.map(r => String(r.id)));
    tables.client_file_chunks = tables.client_file_chunks.filter(r => readyIds.has(String(r.file_id)));
  }
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), appName, migrations: appliedMigrations(db), tables,
    ...(keepFilesOut ? { clientFilesKeptOut: fileTotals } : {}) };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

const parseJson = (v: unknown): unknown => {
  if (typeof v !== "string") return undefined;
  try { return JSON.parse(v); } catch { return undefined; }
};

const realDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
const SAM_LINK = /^https:\/\/sam\.gov\/[A-Za-z0-9_\/%-]*$/;

/** Checks one row's ids, fixed choices and JSON-text columns. Returns the problem, without echoing the value. */
function checkRow(t: Table, row: Row): string | null {
  const idCol = ID_COLUMNS[t];
  if (idCol && (typeof row[idCol] !== "string" || !ID.test(row[idCol] as string))) return `has an id that is not 1 to 64 letters, digits, dashes or underscores.`;
  for (const [col, allowed] of Object.entries(ALLOWED[t] || {})) {
    if (col in row && row[col] !== "" && !allowed.includes(row[col] as string)) return `has a ${col} value that is not one of the app's choices.`;
  }
  for (const col of URL_COLUMNS[t] || []) {
    if (col in row && row[col] !== "" && row[col] !== null && (typeof row[col] !== "string" || !isHttpUrl(row[col] as string))) return `has a ${col} link that does not start with https:// or http://.`;
  }
  const parsed: Record<string, unknown> = {};
  for (const [col, kind] of Object.entries(JSON_COLUMNS[t] || {})) {
    if (!(col in row)) continue;
    const v = parsed[col] = parseJson(row[col]);
    if (kind === "object") {
      if (!isObj(v)) return `has a ${col} value that is not a valid JSON object.`;
      continue;
    }
    if (!Array.isArray(v) || !v.every(kind === "list" ? x => typeof x === "string" : isObj)) return `has a ${col} value that is not a valid JSON ${kind === "list" ? "list of text" : "list of entries"}.`;
  }
  if (t === "custom_fields") {
    if (!["partners", "contacts", "pursuits"].includes(String(row.entity))) return "has a record type that is not partners, contacts or pursuits.";
    if (!["text", "longtext", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone"].includes(String(row.type))) return "has a field type the app does not have.";
    if (typeof row.key !== "string" || !/^[a-z][a-z0-9_]{1,39}$/.test(row.key)) return "has a key the app would not accept.";
    if (typeof row.label !== "string" || row.label.length < 1 || row.label.length > 60) return "has a label the app would not accept.";
    if (row.help != null && row.help !== "" && (typeof row.help !== "string" || row.help.length > 200)) return "has help text the app would not accept.";
    for (const col of ["required", "show_in_list", "show_on_record", "searchable"]) {
      if (col in row && row[col] !== 0 && row[col] !== 1) return "has a flag that is not yes or no.";
    }
    const options = parseJson(row.options);
    if (!Array.isArray(options)) return "has options that are not a valid JSON list.";
  }
  if (t === "contracts" || t === "task_orders") {
    if (row.value !== null && row.value !== undefined && (typeof row.value !== "number" || row.value < 0 || row.value > 1e12)) return "has a value that is not an amount from 0 to 1,000,000,000,000.";
    for (const col of t === "contracts" ? ["pop_start", "pop_end"] : ["start_date", "end_date"]) {
      if (col in row && row[col] !== "" && !realDate(row[col])) return `has a ${col} value that is not a YYYY-MM-DD date.`;
    }
  }
  if (t === "sam_searches") {
    if (!Number.isInteger(row.posted_within_days) || (row.posted_within_days as number) < 1 || (row.posted_within_days as number) > 365) return "has a posted-within value that is not 1 to 365 days.";
    if ("active" in row && row.active !== 0 && row.active !== 1) return "has a flag that is not yes or no.";
    if ((parsed.naics as string[] | undefined)?.some(c => !/^\d{6}$/.test(c))) return "has a NAICS code that is not six digits.";
  }
  // These links are drawn as links on the pursuit page, so only allowed source pages are accepted.
  if (t === "sam_notices" && row.link != null && row.link !== "" && !SAM_LINK.test(String(row.link))) return "has a link that is not a sam.gov page.";
  if (t === "pursuits") {
    if (row.source != null && row.source !== "" && row.source !== SAM_SOURCE) return "has a source the app does not set.";
    if (row.source_url != null && row.source_url !== "" && !SAM_LINK.test(String(row.source_url))) return "has a source link that is not a sam.gov page.";
  }
  if (t === "roadmap_items") {
    for (const col of ["start_date", "end_date"]) {
      if (col in row && row[col] !== "" && !realDate(row[col])) return `has a ${col} value that is not a YYYY-MM-DD date.`;
    }
  }
  if (t === "proposal_templates") {
    if (typeof row.name !== "string" || row.name.length < 1 || row.name.length > MAX_TEMPLATE_NAME) return "has a template name the app would not accept.";
    if (row.body != null && (typeof row.body !== "string" || row.body.length > MAX_TEMPLATE_BODY)) return "has a template body that is too long.";
  }
  if (t === "pursuit_proposals") {
    if (typeof row.title !== "string" || row.title.length < 1 || row.title.length > MAX_SECTION_TITLE) return "has a section title the app would not accept.";
    if (row.body != null && (typeof row.body !== "string" || row.body.length > MAX_SECTION_BODY)) return "has a section body that is too long.";
  }
  if (t === "company_profile" && Object.keys(cleanProfile({ naics: parsed.naics ?? [], setAsides: parsed.set_asides ?? [], vehicles: parsed.vehicles ?? [] }).errors).length) {
    return "has a match-score profile the app would not accept (NAICS codes, set-asides or vehicles).";
  }
  // 039 narrative columns (COMPANY_PROFILE_ENABLED): optional on older backups; when present, same 4000-char cap as PUT /api/company-knowledge.
  if (t === "company_profile") {
    for (const col of ["capabilities", "past_performance", "certifications", "key_people", "differentiators", "voice_tone"]) {
      if (col in row && row[col] != null && (typeof row[col] !== "string" || String(row[col]).length > 4000)) {
        return "has a company knowledge field that is too long.";
      }
    }
  }
  if (t === "contacts") {
    if ("client_id" in row && row.client_id !== null && (!Number.isInteger(row.client_id) || (row.client_id as number) <= 0)) return "has an invalid client_id.";
    // 036_contact_linkedin.sql: blank for every contact unless LINKEDIN_IMPORT_ENABLED is on.
    if ("linkedin_url" in row && row.linkedin_url !== "" && row.linkedin_url !== null && (typeof row.linkedin_url !== "string" || !isHttpUrl(row.linkedin_url))) return "has an invalid linkedin_url.";
    if ("connected_on" in row && row.connected_on !== "" && row.connected_on !== null && (typeof row.connected_on !== "string" || !isIsoCalendarDate(row.connected_on))) return "has an invalid connected_on date.";
  }
  if (t === "clients") {
    if ("id" in row && row.id !== null && (!Number.isInteger(row.id) || (row.id as number) <= 0)) return "has an invalid client id.";
    if (typeof row.name !== "string" || row.name.trim().length < 1 || row.name.length > 120) return "has a client name the app would not accept.";
    if (row.status != null && row.status !== "" && !(CLIENT_STATUSES as readonly string[]).includes(String(row.status))) return "has a client status that is not allowed.";
    if ("sort_order" in row && row.sort_order !== null && (typeof row.sort_order !== "number" || !Number.isFinite(row.sort_order))) return "has an invalid sort_order.";
  }
  if (t === "client_stages") {
    if ("id" in row && row.id !== null && (!Number.isInteger(row.id) || (row.id as number) <= 0)) return "has an invalid client stage id.";
    if (!Number.isInteger(row.client_id) || (row.client_id as number) <= 0) return "has an invalid client_id.";
    if (typeof row.name !== "string" || row.name.trim().length < 1 || row.name.length > 80) return "has a client stage name the app would not accept.";
    if (typeof row.maps_to !== "string" || !STAGES.includes(row.maps_to)) return "has a maps_to stage that is not allowed.";
    if (typeof row.position !== "number" || !Number.isFinite(row.position)) return "has an invalid stage position.";
    if (row.color != null && (typeof row.color !== "string" || row.color.length > 32)) return "has an invalid stage color.";
  }
  if (t === "board_positions") {
    if (!parseBoardScope(row.scope)) return "has an invalid board scope.";
    if (typeof row.pursuit_id !== "string" || !ID.test(row.pursuit_id)) return "has an invalid pursuit_id.";
    if (typeof row.position !== "number" || !Number.isFinite(row.position)) return "has an invalid board position.";
  }
  if (t === "user_layouts") {
    if ("id" in row && row.id !== null && (!Number.isInteger(row.id) || (row.id as number) <= 0)) return "has an invalid layout id.";
    if (!Number.isInteger(row.user_id) || (row.user_id as number) <= 0) return "has an invalid user_id.";
    if (typeof row.kind !== "string" || !(LAYOUT_KINDS as readonly string[]).includes(row.kind)) return "has an unknown layout kind.";
    if (typeof row.layout_json !== "string" || "error" in validateLayoutJson(row.layout_json)) return "has invalid layout_json.";
    if ("shared" in row && row.shared !== 0 && row.shared !== 1) return "has a shared flag that is not 0 or 1.";
    if (row.name != null && (typeof row.name !== "string" || row.name.length > 120)) return "has a layout name that is too long.";
  }
  if (t === "dashboards") return dashboardRowProblem(row);
  if (t === "pipeline_snapshots") return snapshotRowProblem(row);
  if (t === "client_folders") {
    if (typeof row.id !== "string" || !ID.test(row.id)) return "has an invalid folder id.";
    if (!Number.isInteger(row.client_id) || (row.client_id as number) <= 0) return "has an invalid client_id.";
    if (typeof row.name !== "string" || row.name.trim().length < 1 || row.name.length > CLIENT_FOLDER_NAME_MAX) return "has a folder name the app would not accept.";
  }
  if (t === "client_files") {
    if (typeof row.id !== "string" || !ID.test(row.id)) return "has an invalid file id.";
    if (!Number.isInteger(row.client_id) || (row.client_id as number) <= 0) return "has an invalid client_id.";
    if (row.folder_id != null && (typeof row.folder_id !== "string" || !ID.test(row.folder_id))) return "has an invalid folder_id.";
    if (typeof row.filename !== "string" || row.filename.length < 1 || row.filename.length > CLIENT_FILENAME_MAX) return "has an invalid filename.";
    if (typeof row.ext !== "string" || !ALLOWED_FILE_EXTS.has(row.ext)) return "has a file extension that is not allowed.";
    if (typeof row.mime !== "string" || row.mime !== mimeForExt(row.ext)) return "has a mime type that does not match the extension.";
    if (typeof row.size !== "number" || !Number.isInteger(row.size) || row.size < 1 || row.size > CLIENT_FILE_MAX_BYTES) return "has an invalid file size.";
    if (typeof row.content_hash !== "string" || !/^[a-f0-9]{64}$/i.test(row.content_hash)) return "has an invalid content_hash.";
    if (row.status !== "ready") return "has a file status that is not ready.";
    if (typeof row.chunk_count !== "number" || !Number.isInteger(row.chunk_count) || row.chunk_count < 1) return "has an invalid chunk_count.";
  }
  if (t === "client_file_chunks") {
    if (typeof row.file_id !== "string" || !ID.test(row.file_id)) return "has an invalid file_id.";
    if (typeof row.seq !== "number" || !Number.isInteger(row.seq) || row.seq < 0) return "has an invalid chunk sequence.";
    if (typeof row.bytes !== "string" || row.bytes.length < 1) return "has chunk bytes that are not base64 text.";
    if (Math.floor(row.bytes.length * 0.75) > CLIENT_FILE_CHUNK_SIZE) return "has a chunk larger than 512 KiB.";
  }
  return null;
}

const OWNER_ACCOUNTS = new Set<string>(["pursuits", "responses"]);
/** Account ids that name the same person here as in the file (same id and email), so a restore on another site never hands a
 *  pursuit to whoever has that id there. A file without its users list can't be checked, so its account owners are cleared. */
function sameAccounts(db: DB, users: unknown): Set<string> {
  const here = new Map((db.prepare("SELECT id, email FROM users").all() as { id: number; email: string }[]).map(u => [String(u.id), u.email.toLowerCase()]));
  return new Set((Array.isArray(users) ? users : []).filter(u => isObj(u) && here.get(String(u.id)) === String(u.email || "").toLowerCase()).map(u => String((u as any).id)));
}

/** Clears links to rows the file does not have. Returns new row arrays (rows are copied only when changed) and the count. */
function clearMissingLinks(tables: Record<string, Row[]>, accounts: Set<string>) {
  const out = { ...tables };
  const ids = (t: Table) => new Set(out[t].map(r => r[ID_COLUMNS[t]!]));
  let cleared = 0;
  for (const [t, col, target] of OWNED_BY) {
    const known = ids(target), kept = out[t].filter(row => known.has(row[col]));
    cleared += out[t].length - kept.length;
    out[t] = kept;
  }
  for (const [t, col, target] of LINKS) {
    const known = ids(target), isList = JSON_COLUMNS[t]?.[col] === "list";
    out[t] = out[t].map(row => {
      const v = row[col];
      if (v === null || v === undefined || v === "") return row;
      if (isList) {
        const all = parseJson(v) as string[], kept = all.filter(id => known.has(id));
        if (kept.length === all.length) return row;
        cleared += all.length - kept.length;
        return { ...row, [col]: JSON.stringify(kept) };
      }
      // An owner may be an account here instead of a team list entry (pursuits and Respond-by items).
      if (known.has(String(v)) || (target === "team" && OWNER_ACCOUNTS.has(t) && accounts.has(String(v)))) return row;
      cleared++;
      return { ...row, [col]: "" };
    });
  }
  // Numeric foreign links for clients / client_stages / board_positions
  const clientIds = new Set(out.clients.map(r => r.id));
  const keptStages = out.client_stages.filter(r => clientIds.has(r.client_id));
  cleared += out.client_stages.length - keptStages.length;
  out.client_stages = keptStages;
  const stageIds = new Set(out.client_stages.map(r => r.id));
  const pursuitIds = ids("pursuits");
  const keptPositions = out.board_positions.filter(r => {
    if (!pursuitIds.has(r.pursuit_id)) return false;
    const sc = parseBoardScope(r.scope);
    return sc ? (sc.kind === "main" || clientIds.has(sc.clientId)) : false;
  });
  cleared += out.board_positions.length - keptPositions.length;
  out.board_positions = keptPositions;
  out.pursuits = out.pursuits.map(row => {
    let next = row;
    if (next.client_id !== null && next.client_id !== undefined && !clientIds.has(next.client_id)) {
      cleared++;
      next = { ...next, client_id: null, client_stage_id: null };
    }
    if (next.client_stage_id !== null && next.client_stage_id !== undefined && !stageIds.has(next.client_stage_id)) {
      cleared++;
      next = { ...next, client_stage_id: null };
    }
    return next;
  });
  // Contacts: client_id nulled when the client is not in the backup (035_contact_client.sql), same as pursuits.client_id.
  out.contacts = (out.contacts || []).map(row => {
    if (row.client_id !== null && row.client_id !== undefined && !clientIds.has(row.client_id)) {
      cleared++;
      return { ...row, client_id: null };
    }
    return row;
  });
  // Client folders / files / chunks: drop orphans.
  const keptFolders = (out.client_folders || []).filter(r => clientIds.has(r.client_id));
  cleared += (out.client_folders || []).length - keptFolders.length;
  out.client_folders = keptFolders;
  const folderIds = new Set(out.client_folders.map(r => r.id));
  const keptFiles = (out.client_files || []).filter(r => {
    if (!clientIds.has(r.client_id)) return false;
    if (r.folder_id != null && !folderIds.has(r.folder_id)) return false;
    return true;
  });
  cleared += (out.client_files || []).length - keptFiles.length;
  out.client_files = keptFiles;
  const fileIds = new Set(out.client_files.map(r => r.id));
  const keptChunks = (out.client_file_chunks || []).filter(r => fileIds.has(r.file_id));
  cleared += (out.client_file_chunks || []).length - keptChunks.length;
  out.client_file_chunks = keptChunks;
  return { tables: out, cleared };
}

/** Trailing migrations that older backups may omit as a suffix (026..048). Any trailing suffix may be absent. */
const TRAILING_OPTIONAL_MIGRATIONS = ["026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql", "047_dashboards.sql", "048_step_up.sql"];

function migrationsMatch(here: string[], incoming: unknown): boolean {
  if (!Array.isArray(incoming)) return false;
  if (incoming.length === here.length && incoming.every((m, i) => m === here[i])) return true;
  const n = TRAILING_OPTIONAL_MIGRATIONS.length;
  if (here.length < n) return false;
  if (!TRAILING_OPTIONAL_MIGRATIONS.every((m, i) => here[here.length - n + i] === m)) return false;
  for (let omit = 1; omit <= n; omit++) {
    if (incoming.length === here.length - omit && incoming.every((m, i) => m === here[i])) return true;
  }
  return false;
}

/** Checks the file before anything is written. Returns the rows to restore per table (with missing links cleared), or the first problem found. */
export function validateBackup(db: DB, input: unknown): { tables: Record<string, Row[]>; cleared: number; keepFiles?: boolean } | { error: string } {
  if (!isObj(input) || input.format !== BACKUP_FORMAT) return { error: "This is not a Phasewick backup file." };
  if (input.version !== BACKUP_VERSION) return { error: `This backup uses format version ${String(input.version).slice(0, 20)}; this app reads version ${BACKUP_VERSION}.` };
  const here = appliedMigrations(db);
  if (!migrationsMatch(here, input.migrations)) {
    return { error: "This backup was made with a different database version. Restore it on a matching version of the app." };
  }
  if (!isObj(input.tables)) return { error: "The backup has no tables." };
  // A backup made while client files were too large to include: restore keeps the site's current files.
  const keepFiles = input.clientFilesKeptOut !== undefined;
  if (keepFiles) {
    const k = input.clientFilesKeptOut;
    if (!isObj(k) || !Number.isInteger(k.files) || !Number.isInteger(k.bytes) || (k.files as number) < 0 || (k.bytes as number) < 0) {
      return { error: "The backup's note about client files is not valid." };
    }
    const tables = input.tables as Record<string, unknown>;
    const has = (t: string) => Array.isArray(tables[t]) && (tables[t] as unknown[]).length > 0;
    if (has("client_files") || has("client_file_chunks")) return { error: "The backup says its client files were kept out, but it has file rows." };
  }
  const out: Record<string, Row[]> = {};
  let total = 0;
  for (const t of RESTORE_TABLES) {
    if (input.tables[t] === undefined && KEPT_WHEN_ABSENT.has(t)) continue;
    const rows = input.tables[t] === undefined && OPTIONAL_TABLES.has(t) ? [] : input.tables[t];
    if (!Array.isArray(rows)) return { error: `The backup is missing the ${t} table.` };
    total += rows.length;
    if (total > MAX_ROWS) return { error: `The backup has more than ${MAX_ROWS} rows to restore.` };
    const cols = columnsOf(db, t);
    for (const [i, row] of rows.entries()) {
      if (!isObj(row)) return { error: `${t} row ${i + 1} is not an object.` };
      const keys = Object.keys(row);
      if (!keys.length) return { error: `${t} row ${i + 1} is empty.` };
      const bad = keys.find(k => !cols.includes(k));
      if (bad !== undefined) return { error: `${t} row ${i + 1} has a column this database does not have.` };
      if (keys.some(k => !isScalar(row[k]))) return { error: `${t} row ${i + 1} has a value that is not text, a number or empty.` };
      if (t === "role_permissions") {
        if (!ROLES.includes(row.role as Role) || (row.allowed !== 0 && row.allowed !== 1)) {
          return { error: "The backup has a role permission row with an unknown role or a value that is not 0 or 1." };
        }
        if (!isKnownCapability(row.capability)) {
          return { error: "The backup has a role permission row with an unknown capability." };
        }
      }
      const problem = checkRow(t, row as Row);
      if (problem) return { error: `${t} row ${i + 1} ${problem}` };
    }
    out[t] = rows as Row[];
  }
  const linked = clearMissingLinks(out, sameAccounts(db, (input.tables as any)?.users));
  let fileTotal = 0;
  for (const row of linked.tables.client_files || []) {
    fileTotal += Number(row.size) || 0;
    if (fileTotal > BACKUP_FILES_INLINE_MAX_BYTES) {
      return { error: `The backup's client files exceed the ${BACKUP_FILES_INLINE_MAX_BYTES} byte limit for files carried in a backup.` };
    }
  }
  return keepFiles ? { ...linked, keepFiles: true } : linked;
}

/** Reads the restored data back through the same functions the pages use. Throws if any of them would fail. */
function readBack(db: DB) {
  const profile = getProfile(db);
  if (![profile.naics, profile.setAsides, profile.vehicles].every(Array.isArray)) throw new Error("profile");
  for (const c of Object.values(COLLECTIONS)) {
    const keys = [...c.fields.filter(f => f.kind === "list").map(f => f.key), ...JSON_EXTRA[c.name]];
    for (const r of list(db, c)) if (!keys.every(k => Array.isArray(r[k]))) throw new Error(c.name);
  }
  withAiSuggestions(db, withScores(db, list(db, COLLECTIONS.pursuits)));
  withPartnerStats(db, list(db, COLLECTIONS.partners));
  listResponses(db);
  listFollowups(db);
  listContracts(db);
  listSearches(db);
  listRoadmap(db, { scope: "company" });
  listProposalTemplates(db);
  listPursuitProposals(db);
  db.prepare("SELECT * FROM clients").all();
  db.prepare("SELECT * FROM client_stages").all();
  db.prepare("SELECT * FROM board_positions").all();
  for (const r of db.prepare("SELECT layout_json FROM user_layouts").all() as Array<{ layout_json: string }>) {
    JSON.parse(r.layout_json);
  }
  db.prepare("SELECT id, name FROM client_folders").all();
  db.prepare("SELECT id, status, size FROM client_files").all();
  db.prepare("SELECT file_id, seq FROM client_file_chunks").all();
}

/** Replaces every RESTORE_TABLES table in one transaction: if any row fails, nothing changes. */
/** Kept as they are when restoring a backup that left client files out (see BACKUP_FILES_INLINE_MAX_BYTES). */
const KEPT_FILE_TABLES = new Set<string>(["client_files", "client_file_chunks"]);

export function restoreBackup(db: DB, tables: Record<string, Row[]>, onDone: (counts: Record<string, number>) => void, opts: { keepFiles?: boolean } = {}): { counts: Record<string, number> } | { error: string } {
  const users = new Set((db.prepare("SELECT id FROM users").all() as { id: number }[]).map(r => r.id));
  const keep = (t: string) => (!!opts.keepFiles && KEPT_FILE_TABLES.has(t)) || (tables[t] === undefined && KEPT_WHEN_ABSENT.has(t));
  let at = "";
  try {
    return db.transaction(() => {
      for (const t of [...RESTORE_TABLES].reverse()) if (!keep(t)) db.prepare(`DELETE FROM ${ident(t)}`).run();
      const counts: Record<string, number> = {};
      for (const t of RESTORE_TABLES) {
        if (keep(t)) continue;
        const stmts = new Map<string, { run: (...args: any[]) => unknown }>();
        let inserted = 0;
        for (const [i, row] of tables[t].entries()) {
          // user_layouts and dashboards require an existing user_id; skip rows for users that do not exist in this instance.
          if ((t === "user_layouts" || t === "dashboards") && !users.has(Number(row.user_id))) continue;
          at = `${t} row ${i + 1}`;
          const keys = Object.keys(row);
          const sig = keys.join(",");
          if (!stmts.has(sig)) stmts.set(sig, db.prepare(`INSERT INTO ${ident(t)} (${keys.map(ident).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`));
          const blobs = BLOB_COLUMNS[t] || [];
          stmts.get(sig)!.run(...keys.map(k => {
            if (USER_COLUMNS.includes(k) && row[k] !== null && !users.has(Number(row[k]))) return null;
            if (blobs.includes(k) && typeof row[k] === "string") return Buffer.from(row[k] as string, "base64");
            return row[k];
          }));
          inserted++;
        }
        counts[t] = inserted;
      }
      if (opts.keepFiles) {
        // Files stayed in place. Drop the ones whose client the backup does not have (as deleting the client
        // does), and move files out of folders the backup does not have, to the client's top level.
        const gone = db.prepare("SELECT id FROM client_files WHERE client_id NOT IN (SELECT id FROM clients)").all() as { id: string }[];
        for (const f of gone) {
          db.prepare("DELETE FROM client_file_chunks WHERE file_id = ?").run(f.id);
          db.prepare("DELETE FROM client_file_text WHERE file_id = ?").run(f.id);
          db.prepare("DELETE FROM client_files WHERE id = ?").run(f.id);
        }
        db.prepare("UPDATE client_files SET folder_id = NULL WHERE folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM client_folders WHERE client_folders.client_id = client_files.client_id)").run();
        counts.client_files = Number((db.prepare("SELECT COUNT(*) AS n FROM client_files").get() as { n: number }).n);
        counts.client_file_chunks = Number((db.prepare("SELECT COUNT(*) AS n FROM client_file_chunks").get() as { n: number }).n);
      }
      // Backups from non-seeding instances omit the brand's seeded outline; mark the setting so the boot-time seed
      // (seedBrandProposalTemplate) stays a no-op without changing restore counts.
      const hasDefaultTpl = brandProposalTemplateIds().some(id => !!(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(id) as { ok?: number } | undefined));
      if (!hasDefaultTpl) {
        db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING")
          .run(DEFAULTED_PROPOSAL_TEMPLATE_SETTING, new Date().toISOString());
      }
      at = "read back";
      readBack(db);
      at = "";
      onDone(counts);
      return { counts };
    })();
  } catch {
    const why = at === "read back" ? "The backup could not be restored: the app could not read the restored data back."
      : at ? `The backup could not be restored: ${at} breaks a database rule (a duplicate id, a missing link or a value that is not allowed).` : "The backup could not be restored.";
    return { error: `${why} Nothing was changed.` };
  }
}

const countsOf = (tables: Record<string, unknown[]>) => Object.fromEntries(RESTORE_TABLES.map(t => [t, tables[t]?.length ?? 0]));
const currentCounts = (db: DB) => Object.fromEntries(RESTORE_TABLES.map(t => [t, Number((db.prepare(`SELECT COUNT(*) n FROM ${ident(t)}`).get() as any).n)]));

/** When client files are enabled, restore may carry up to BACKUP_FILES_INLINE_MAX_BYTES (20 MiB) of file blobs in JSON; raise only this route to 32 MiB. */
export const RESTORE_BODY_LIMIT_WITH_FILES = 32 * 1024 * 1024;

export function registerBackupRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf, stepUpDenied }: Helpers & StepUpHelper, appName: string, clientFilesEnabled = false) {
  const pre = { preHandler: requireUser };
  const adminOnly = "Only Admins can back up and restore.";

  app.get("/api/backup/export", pre, async (req, reply) => {
    if (!can.backup(req.user!)) return deny(reply, adminOnly);
    const ask = stepUpDenied(req, reply);
    if (ask) return ask;
    const backup = buildBackup(db, appName, req.user!);
    const rows = Object.values(backup.tables).reduce((n, r) => n + r.length, 0);
    logActivity(db, actorOf(req), "backup_export", "backup", "", `Exported a full backup (${Object.keys(backup.tables).length} tables, ${rows} rows)`, { tables: Object.keys(backup.tables).length, rows });
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Type", "application/json; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="phasewick-backup-${backup.exportedAt.slice(0, 10)}.json"`);
    return JSON.stringify(backup, null, 1);
  });

  // { backup, dryRun: true } checks the file and returns the counts; { backup, confirm: "RESTORE" } replaces the data.
  // Body limit stays 6 MB by default; with CLIENT_FILES_ENABLED it is 32 MiB on this route only (file blobs in the JSON).
  // Auth, the Admin check and the step-up check run in onRequest, before the body is read, so a signed-out or non-Admin request
  // gets 401/403 without waiting for (or buffering) a large restore body. Admins still go through the same
  // handler path, including the role check below.
  const requireBackupAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: "Please sign in." });
    if (!can.backup(req.user)) return deny(reply, adminOnly);
    const ask = stepUpDenied(req, reply);
    if (ask) return ask;
  };
  const restoreOpts = {
    onRequest: requireBackupAdmin,
    ...(clientFilesEnabled ? { bodyLimit: RESTORE_BODY_LIMIT_WITH_FILES } : {})
  };
  app.post("/api/backup/restore", restoreOpts, async (req, reply) => {
    if (!can.backup(req.user!)) return deny(reply, adminOnly);
    const body = (req.body || {}) as any;
    const checked = validateBackup(db, body.backup);
    if ("error" in checked) return reply.code(400).send({ error: checked.error });
    const incoming = countsOf(checked.tables), current = currentCounts(db);
    const { cleared } = checked;
    const keepFiles = !!checked.keepFiles;
    for (const t of KEPT_WHEN_ABSENT) if (checked.tables[t] === undefined) incoming[t] = current[t];
    if (keepFiles) {
      // Files stay on the site; only those whose client the backup lacks go. Show that in the "after" counts.
      const clientIds = new Set((checked.tables.clients || []).map(r => Number(r.id)));
      const files = db.prepare("SELECT id, client_id FROM client_files").all() as { id: string; client_id: number }[];
      const kept = new Set(files.filter(f => clientIds.has(Number(f.client_id))).map(f => f.id));
      incoming.client_files = kept.size;
      incoming.client_file_chunks = (db.prepare("SELECT file_id FROM client_file_chunks").all() as { file_id: string }[]).filter(c => kept.has(c.file_id)).length;
    }
    if (body.dryRun === true) return { ok: true, dryRun: true, exportedAt: String(body.backup.exportedAt ?? ""), incoming, current, cleared, keepFiles };
    if (body.confirm !== RESTORE_CONFIRM) return reply.code(400).send({ error: `Type ${RESTORE_CONFIRM} to confirm. Restoring replaces all CRM data.` });
    const actor = actorOf(req);
    const result = restoreBackup(db, checked.tables, counts =>
      logActivity(db, actor, "backup_restore", "backup", "", `Restored a backup from ${String(body.backup.exportedAt ?? "an unknown date").slice(0, 40)}${cleared ? ` (cleared ${cleared} ${cleared === 1 ? "link" : "links"} to missing records)` : ""}`,
        { before: current, after: counts, cleared, ...(keepFiles ? { keptClientFiles: true } : {}) }), { keepFiles });
    if ("error" in result) return reply.code(400).send({ error: result.error });
    return { ok: true, counts: result.counts, keepFiles };
  });
}
