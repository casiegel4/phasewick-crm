// LinkedIn "Connections.csv" import (LINKEDIN_IMPORT_ENABLED). Mirrors app/src/importer.ts for the file-parsing,
// preview and commit shapes, but a LinkedIn export needs its own handling: a preamble above the real header row,
// First Name + Last Name combined into one contact name, a LinkedIn URL and a Connected On date that are not
// contacts fields the normal importer or cleanInput know about, and a company column that links (or creates) a
// partner. Everything here is additive: it never changes TARGETS, buildPreview, commitImport or COLLECTIONS.
import type { DB } from "./db.js";
import { COLLECTIONS, insert, newId, type SessionUser } from "./records.js";
import { logActivity, type Actor } from "./activity.js";
import { parseImportTable, nameKey, suggestMapping, type ImportTarget, type ImportPayload, type Preview, type PreviewRow } from "./importer.js";

/** Up to 20,000 rows for this kind only; a LinkedIn export can be much larger than a typical partners/contacts CSV. */
export const MAX_LINKEDIN_ROWS = 20000;
export const LINKEDIN_URL_MAX = 300;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** True only for a real Gregorian calendar day in YYYY-MM-DD (month 1-12, day valid for that month, leap years).
 *  Shared by import, the contacts API and backup restore so an impossible date cannot be stored and later
 *  rejected on restore. Shape-only matches such as 2024-13-40 or 2023-02-29 are false. */
export function isIsoCalendarDate(s: string): boolean {
  const m = ISO.exec(s);
  if (!m) return false;
  const y = Number(s.slice(0, 4)), mo = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  if (mo < 1 || mo > 12) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d >= 1 && d <= dim;
}

const normHeader = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Columns a LinkedIn Connections.csv header row may hold. firstName/lastName join into the contact's name; url,
 *  email, company, position and connectedOn map into linkedinUrl, email, org, role and connectedOn. */
export const LINKEDIN_TARGETS: ImportTarget[] = [
  { key: "firstName", label: "First name", synonyms: ["first name"], required: true },
  { key: "lastName", label: "Last name", synonyms: ["last name"] },
  { key: "url", label: "LinkedIn URL", synonyms: ["url"] },
  { key: "email", label: "Email", synonyms: ["email address", "email"] },
  { key: "company", label: "Company", synonyms: ["company"] },
  { key: "position", label: "Position", synonyms: ["position", "title"] },
  { key: "connectedOn", label: "Connected on", synonyms: ["connected on"] }
];

/** The row whose cells (case-insensitive, trimmed) include "first name" and "last name" and ("url" or "email
 *  address"); everything above it (LinkedIn's "Notes:" line and its quoted paragraph) is ignored. -1 if not found. */
export function findLinkedinHeaderRow(table: string[][]): number {
  for (let i = 0; i < table.length; i++) {
    const cells = table[i].map(normHeader);
    if (cells.includes("first name") && cells.includes("last name") && (cells.includes("url") || cells.includes("email address"))) return i;
  }
  return -1;
}

/** http(s) + a linkedin.com host, trimmed, capped at LINKEDIN_URL_MAX; otherwise "" (never a hard error). */
export function normalizeLinkedinUrl(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s || s.length > LINKEDIN_URL_MAX || !/^https?:\/\//i.test(s)) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const host = u.hostname.toLowerCase();
    return host === "linkedin.com" || host.endsWith(".linkedin.com") ? s : "";
  } catch { return ""; }
}

/** Dedupe key for a LinkedIn URL: lowercase host (www. stripped), path (trailing slash stripped), no protocol, no
 *  query string. Works on raw, not-yet-validated input so two differently-formatted links to the same profile
 *  still collide. null when there is nothing to key (blank or unparseable). */
export function linkedinUrlKey(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    return host ? host + path.toLowerCase() : null;
  } catch { return null; }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Accepts "DD Mon YYYY" (LinkedIn's export format), YYYY-MM-DD and MM/DD/YYYY; normalizes to YYYY-MM-DD.
 *  Anything else (or a date that does not exist) comes back as "" - never a hard error. */
export function normalizeConnectedOn(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const asIso = (() => {
    if (ISO.test(s)) return s;
    const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (mdy) return `${mdy[3]}-${mdy[1].padStart(2, "0")}-${mdy[2].padStart(2, "0")}`;
    const dmy = /^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/.exec(s);
    if (dmy) {
      const mi = MONTHS.indexOf(dmy[2].slice(0, 3).toLowerCase());
      if (mi >= 0) return `${dmy[3]}-${String(mi + 1).padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    }
    return "";
  })();
  return asIso && isIsoCalendarDate(asIso) ? asIso : "";
}

interface Row {
  line: number;
  display: { firstName: string; lastName: string; url: string; email: string; company: string; position: string; connectedOn: string };
  contact: { name: string; role: string; org: string; email: string; division: string; owner: string; phone: string; notes: string; kind: string; linkedinUrl: string; connectedOn: string } | null;
  status: "new" | "duplicate" | "problem";
  reason: string;
  companyKey: string | null;
  companyIsNew: boolean;
}

interface Processed {
  headers: string[];
  mapping: Record<string, number | null>;
  rows: Row[];
  counts: { new: number; duplicate: number; problem: number };
  summary: { newCompanies: number; matchedCompanies: number; withoutEmail: number };
  error?: string;
}

const DUP_LABEL: Record<string, string> = { email: "email", linkedin: "LinkedIn URL", nameorg: "name and company" };

/** Keys in dedupe priority order: email, then LinkedIn URL, then name+company. Any of the three may be absent. */
function rowKeys(v: { email: string; linkedinKey: string | null; name: string; company: string }): { kind: string; key: string }[] {
  const out: { kind: string; key: string }[] = [];
  if (v.email) out.push({ kind: "email", key: "email:" + v.email.toLowerCase() });
  if (v.linkedinKey) out.push({ kind: "linkedin", key: "linkedin:" + v.linkedinKey });
  if (v.name) out.push({ kind: "nameorg", key: "nameorg:" + nameKey(v.name) + "|" + nameKey(v.company || "") });
  return out;
}

/** Shared by buildLinkedinPreview and commitLinkedinImport: parses the file, strips the preamble, maps columns,
 *  resolves each row's status (new/duplicate/problem) and - for rows that will be written - which company it
 *  links to or creates. Runs fresh dedupe/company lookups against the DB each time, so it must run inside the
 *  same transaction as any write that follows it. */
function processLinkedinRows(db: DB, source: string | ImportPayload, mappingIn?: Record<string, unknown>): Processed {
  const empty = { new: 0, duplicate: 0, problem: 0 };
  const emptySummary = { newCompanies: 0, matchedCompanies: 0, withoutEmail: 0 };
  const parsed = parseImportTable(source);
  if ("error" in parsed) return { headers: [], mapping: {}, rows: [], counts: empty, summary: emptySummary, error: parsed.error };
  const table = parsed.table;
  if (!table.length) return { headers: [], mapping: {}, rows: [], counts: empty, summary: emptySummary, error: "The file is empty." };
  const headerIdx = findLinkedinHeaderRow(table);
  if (headerIdx < 0) {
    return { headers: [], mapping: {}, rows: [], counts: empty, summary: emptySummary, error: "Could not find the LinkedIn header row (First Name, Last Name, URL, Email Address, Company, Position, Connected On)." };
  }
  const headers = table[headerIdx];
  const body = table.slice(headerIdx + 1);
  if (body.length > MAX_LINKEDIN_ROWS) {
    return { headers, mapping: {}, rows: [], counts: empty, summary: emptySummary, error: `Too many rows (${body.length}). The limit is ${MAX_LINKEDIN_ROWS}.` };
  }

  const suggested = suggestMapping(LINKEDIN_TARGETS, headers);
  const mapping: Record<string, number | null> = {};
  for (const t of LINKEDIN_TARGETS) {
    const raw = mappingIn ? mappingIn[t.key] : suggested[t.key];
    const n = raw === null || raw === undefined || raw === "" ? null : Number(raw);
    mapping[t.key] = n !== null && Number.isInteger(n) && n >= 0 && n < headers.length ? n : null;
  }
  const cellOf = (cells: string[], key: string): string => { const i = mapping[key]; return i == null ? "" : (cells[i] ?? "").trim(); };

  const existingContacts = db.prepare("SELECT name, email, org, linkedin_url FROM contacts").all() as { name: string; email: string; org: string; linkedin_url: string }[];
  const existingPartners = db.prepare("SELECT name FROM partners").all() as { name: string }[];
  const partnerByKey = new Map(existingPartners.map(p => [nameKey(p.name), p.name]));
  const creating = new Map<string, string>();

  const seen = new Map<string, string>();
  for (const c of existingContacts) {
    for (const k of rowKeys({ email: c.email, linkedinKey: linkedinUrlKey(c.linkedin_url), name: c.name, company: c.org })) {
      if (!seen.has(k.key)) seen.set(k.key, "already in the CRM");
    }
  }

  let withoutEmail = 0;
  const matchedKeys = new Set<string>();
  const rows: Row[] = body.map((cells, idx) => {
    const line = headerIdx + idx + 2;
    const firstName = cellOf(cells, "firstName"), lastName = cellOf(cells, "lastName");
    const name = [firstName, lastName].filter(Boolean).join(" ").trim();
    const urlRaw = cellOf(cells, "url");
    const emailRaw = cellOf(cells, "email");
    const company = cellOf(cells, "company").slice(0, 120);
    const position = cellOf(cells, "position").slice(0, 80);
    const connectedRaw = cellOf(cells, "connectedOn");
    const display = { firstName, lastName, url: urlRaw, email: emailRaw, company, position, connectedOn: normalizeConnectedOn(connectedRaw) };

    if (!name && !urlRaw && !emailRaw) {
      return { line, display, contact: null, status: "problem" as const, reason: "No name, LinkedIn URL or email on this row.", companyKey: null, companyIsNew: false };
    }
    const email = EMAIL_RE.test(emailRaw) ? emailRaw.toLowerCase() : "";
    const linkedinKey = linkedinUrlKey(urlRaw);
    const keys = rowKeys({ email, linkedinKey, name, company });
    const dupKey = keys.find(k => seen.has(k.key));
    if (dupKey) {
      const reason = seen.get(dupKey.key) === "already in the CRM" ? `Already in the CRM (${DUP_LABEL[dupKey.kind]}).` : `Duplicate of ${seen.get(dupKey.key)} in this file (${DUP_LABEL[dupKey.kind]}).`;
      return { line, display, contact: null, status: "duplicate" as const, reason, companyKey: null, companyIsNew: false };
    }
    for (const k of keys) seen.set(k.key, `line ${line}`);

    let org = "", companyKey: string | null = null, companyIsNew = false;
    if (company) {
      companyKey = nameKey(company);
      if (partnerByKey.has(companyKey)) { org = partnerByKey.get(companyKey)!; matchedKeys.add(companyKey); }
      else if (creating.has(companyKey)) org = creating.get(companyKey)!;
      else { org = company; creating.set(companyKey, company); companyIsNew = true; }
    }
    if (!email) withoutEmail++;
    const contact = {
      name: name.slice(0, 120), role: position, org, email, division: "", owner: "", phone: "", notes: "", kind: "Partner",
      linkedinUrl: normalizeLinkedinUrl(urlRaw), connectedOn: display.connectedOn
    };
    return { line, display, contact, status: "new" as const, reason: "", companyKey, companyIsNew };
  });

  const counts = { new: 0, duplicate: 0, problem: 0 };
  rows.forEach(r => counts[r.status]++);
  const newCompanies = new Set(rows.filter(r => r.companyIsNew).map(r => r.companyKey)).size;
  return { headers, mapping, rows, counts, summary: { newCompanies, matchedCompanies: matchedKeys.size, withoutEmail } };
}

/** Preview shape matches importer.ts's Preview/PreviewRow so the existing Import page UI renders it unchanged;
 *  `summary` is additive. Writes nothing. */
export function buildLinkedinPreview(db: DB, source: string | ImportPayload, mapping?: Record<string, unknown>): Preview & { summary: { newCompanies: number; matchedCompanies: number; withoutEmail: number } } {
  const p = processLinkedinRows(db, source, mapping);
  const rows: PreviewRow[] = p.rows.map(r => ({ line: r.line, values: r.display, status: r.status, reason: r.reason }));
  return { kind: "contacts", headers: p.headers, mapping: p.mapping, rows, counts: p.counts, summary: p.summary, ...(p.error ? { error: p.error } : {}) };
}

/** Writes the "new" rows as contacts (kind "Partner"), creating any new company as a partner tagged with the same
 *  batch (matched companies are reused, never duplicated). The batch is recorded with kind "contacts" (so it keeps
 *  satisfying the existing CHECK and foreign keys) and source "linkedin" (so the import history can label and undo
 *  it distinctly; see undoImport in importer.ts). Nothing is written if there are no new rows. */
export function commitLinkedinImport(db: DB, actor: Actor, source: string | ImportPayload, mapping: Record<string, unknown> | undefined, filename: string) {
  return db.transaction(() => {
    const p = processLinkedinRows(db, source, mapping);
    if (p.error) return { error: p.error };
    const toAdd = p.rows.filter(r => r.status === "new" && r.contact);
    if (!toAdd.length) return { error: "There are no new rows to import." };
    const batchId = newId("b");
    const name = String(filename || "").slice(0, 200);
    db.prepare("INSERT INTO import_batches (id, kind, source, filename, row_count, created_by) VALUES (?, 'contacts', 'linkedin', ?, ?, ?)").run(batchId, name, toAdd.length, actor.id);

    const companyIds = new Map<string, string>();
    let companiesCreated = 0;
    for (const r of toAdd) {
      if (!r.companyIsNew || !r.companyKey) continue;
      if (companyIds.has(r.companyKey)) continue;
      const pid = insert(db, COLLECTIONS.partners, {
        name: r.contact!.org, type: "Sub", uei: "", caps: [], vehicles: [], ta: "Not started", nda: "Not started",
        contact: "", contactName: "", contactPhone: "", contactEmail: "", sharepoint: "", customers: [],
        taExpires: "", ndaExpires: "", requestedSupport: [], consortiumType: "", dateJoined: "", consortiumOwner: "", website: "", notes: ""
      }, { createdBy: actor.id, importBatchId: batchId, history: [{ d: new Date().toISOString().slice(0, 10), by: actor.email, text: `Created from LinkedIn import of ${name || "Connections.csv"}.` }] });
      companyIds.set(r.companyKey, pid);
      companiesCreated++;
    }

    for (const r of toAdd) {
      const v = r.contact!;
      const id = insert(db, COLLECTIONS.contacts, { name: v.name, role: v.role, org: v.org, division: v.division, kind: v.kind, owner: v.owner, email: v.email, phone: v.phone, notes: v.notes },
        { createdBy: actor.id, importBatchId: batchId, history: [] });
      db.prepare("UPDATE contacts SET linkedin_url = ?, connected_on = ? WHERE id = ?").run(v.linkedinUrl, v.connectedOn, id);
    }

    logActivity(db, actor, "import", "contacts", batchId,
      `Imported ${toAdd.length} contacts from LinkedIn connections (${name || "Connections.csv"}; skipped ${p.counts.duplicate} duplicates, ${p.counts.problem} problem rows, created ${companiesCreated} companies)`,
      { batchId, added: toAdd.length, duplicates: p.counts.duplicate, problems: p.counts.problem, companiesCreated });
    return { batchId, added: toAdd.length, skipped: p.counts.duplicate, problems: p.counts.problem, companiesCreated };
  })();
}

// ---------- contact record read/write: linkedinUrl / connectedOn (gated by LINKEDIN_IMPORT_ENABLED) ----------

/** Validates a single optional field from a contact create/update body. `raw` is the submitted value (may be
 *  undefined - field left alone). Returns the DB column value to write, or an error message. A non-blank value
 *  that fails validation is rejected (400), not silently blanked, so an editor finds out immediately. */
export function checkContactLinkedinUrl(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw == null ? "" : String(raw).trim();
  if (!v) return { ok: true, value: "" };
  const normalized = normalizeLinkedinUrl(v);
  return normalized ? { ok: true, value: normalized } : { ok: false, error: "Use a LinkedIn profile link that starts with https:// or http:// and is on linkedin.com." };
}
export function checkContactConnectedOn(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw == null ? "" : String(raw).trim();
  if (!v) return { ok: true, value: "" };
  return isIsoCalendarDate(v) ? { ok: true, value: v } : { ok: false, error: "Use a YYYY-MM-DD date for Connected on." };
}

/** Attaches linkedinUrl / connectedOn (camelCase, matching the rest of the API) to contact rows from the raw
 *  columns. Only called when LINKEDIN_IMPORT_ENABLED is on; with the flag off contacts
 *  stay exactly as returned today. */
export function enrichContactsWithLinkedin<T extends { id: string }>(db: DB, rows: T[]): Array<T & { linkedinUrl: string; connectedOn: string }> {
  if (!rows.length) return rows as Array<T & { linkedinUrl: string; connectedOn: string }>;
  const metaRows = db.prepare(`SELECT id, linkedin_url, connected_on FROM contacts WHERE id IN (${rows.map(() => "?").join(",")})`).all(...rows.map(r => r.id)) as { id: string; linkedin_url: string; connected_on: string }[];
  const map = new Map(metaRows.map(r => [r.id, r]));
  return rows.map(r => { const m = map.get(r.id); return { ...r, linkedinUrl: m?.linkedin_url ?? "", connectedOn: m?.connected_on ?? "" }; });
}

export type { SessionUser };
