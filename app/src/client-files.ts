// Per-client file and folder storage (CLIENT_FILES_ENABLED + CLIENTS_ENABLED).
// Chunked JSON upload (no multipart) into Durable Object SQLite. Shared by app/ and worker/.
import type { FastifyInstance, FastifyReply } from "fastify";
import { createHash } from "node:crypto";
import type { DB } from "./db.js";
import { logActivity } from "./activity.js";
import { can, newId, type SessionUser } from "./records.js";
import type { Helpers } from "./features.js";
import {
  canDeleteClient, canEditClient, canSeeClient, getClientRow
} from "./clients.js";
import { previewDocx, safeAsciiFilename, filenameStar } from "./docx.js";
import { previewXlsxSheets } from "./xlsx.js";
import { extractText } from "./doc-text.js";

export const CLIENT_FILE_CHUNK_SIZE = 512 * 1024;
/** One file at most 25 MB. Uploads are chunked (CLIENT_FILE_CHUNK_SIZE), so this is about storage, not request size. */
export const CLIENT_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** All client files on one site together, at most 1 GB. This used to be 20 MB, which a handful of proposal PDFs filled.
 *  The Durable Object's SQLite storage holds far more; the JSON backup carries file contents only up to
 *  BACKUP_FILES_INLINE_MAX_BYTES (backup.ts) and keeps larger file sets out of the download. */
export const CLIENT_FILE_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
export const CLIENT_FILE_MAX_PER_CLIENT = 200;
export const CLIENT_FOLDER_NAME_MAX = 80;
export const CLIENT_FILENAME_MAX = 160;
export const CLIENT_FILE_STALE_MS = 60 * 60 * 1000;
export const CLIENT_FILE_TEXT_PREVIEW_MAX = 200 * 1024;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const SHA256_HEX = /^[a-f0-9]{64}$/i;

/** Extension → server-chosen MIME. Client Content-Type is never trusted. */
export const CLIENT_FILE_MIME: Readonly<Record<string, string>> = Object.freeze(Object.assign(Object.create(null), {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp"
}));

export const CLIENT_FILE_ALLOWED_EXTENSIONS = Object.freeze(
  Object.keys(CLIENT_FILE_MIME).filter(e => e !== "jpeg").sort()
);

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const TEXT_EXTS = new Set(["txt", "csv", "md"]);
const ZIP_EXTS = new Set(["docx", "xlsx", "pptx"]);
const REJECTED_EXTS = new Set(["svg", "html", "htm", "js", "mjs", "cjs", "exe", "bat", "cmd", "sh"]);

const isPlainObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const parsePositiveInt = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
};

export function sanitizeFolderName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/]/g, "").trim();
  if (name.length < 1 || name.length > CLIENT_FOLDER_NAME_MAX) return null;
  return name;
}

/** Strip path separators, control chars, Unicode format chars (\p{Cf}) and soft hyphens; keep basename only. */
export function sanitizeFilename(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const base = raw.replace(/\\/g, "/").split("/").pop() || "";
  const name = base.replace(/[\u0000-\u001f\u007f\u00ad\p{Cf}]/gu, "").trim();
  if (name.length < 1 || name.length > CLIENT_FILENAME_MAX) return null;
  if (name === "." || name === ".." || /^\.+$/.test(name)) return null;
  return name;
}

export function extensionOf(filename: string): string {
  const m = /\.([A-Za-z0-9]{1,16})$/.exec(filename);
  return m ? m[1].toLowerCase() : "";
}

export function mimeForExt(ext: string): string | null {
  const key = ext === "jpeg" ? "jpeg" : ext;
  return Object.hasOwn(CLIENT_FILE_MIME, key) ? CLIENT_FILE_MIME[key] : null;
}

function startsWith(buf: Uint8Array, sig: number[]): boolean {
  if (buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) return false;
  return true;
}

/** Magic-byte / UTF-8 checks. Returns null when valid, else an error message. */
export function verifyClientFileContent(ext: string, bytes: Uint8Array): string | null {
  if (REJECTED_EXTS.has(ext) || !mimeForExt(ext)) return "This file type is not allowed.";
  if (ext === "pdf") {
    if (!startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return "File content does not match a PDF.";
    return null;
  }
  if (ZIP_EXTS.has(ext)) {
    if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) && !startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
      return "File content does not match an Office Open XML document.";
    }
    return null;
  }
  if (ext === "png") {
    if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "File content does not match a PNG.";
    return null;
  }
  if (ext === "jpg" || ext === "jpeg") {
    if (!startsWith(bytes, [0xff, 0xd8, 0xff])) return "File content does not match a JPEG.";
    return null;
  }
  if (ext === "gif") {
    const h = String.fromCharCode(...bytes.subarray(0, 6));
    if (h !== "GIF87a" && h !== "GIF89a") return "File content does not match a GIF.";
    return null;
  }
  if (ext === "webp") {
    if (bytes.length < 12) return "File content does not match a WebP.";
    if (!startsWith(bytes, [0x52, 0x49, 0x46, 0x46])) return "File content does not match a WebP.";
    if (bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) {
      return "File content does not match a WebP.";
    }
    return null;
  }
  if (TEXT_EXTS.has(ext)) {
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0) return "Text files must be UTF-8 without NUL bytes.";
    try {
      const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
      dec.decode(bytes);
    } catch {
      return "Text files must be valid UTF-8.";
    }
    return null;
  }
  return "This file type is not allowed.";
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bytesOf(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  if (typeof v === "string") return Buffer.from(v, "base64");
  return Buffer.alloc(0);
}

function tableExists(db: DB, name: string): boolean {
  return !!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/** Delete all folders/files/chunks for a client (same transaction as client delete). No-op if tables absent. */
export function deleteClientFilesForClient(db: DB, clientId: number): void {
  if (!tableExists(db, "client_files")) return;
  const fileIds = (db.prepare("SELECT id FROM client_files WHERE client_id = ?").all(clientId) as { id: string }[]).map(r => r.id);
  if (fileIds.length && tableExists(db, "client_file_chunks")) {
    const del = db.prepare("DELETE FROM client_file_chunks WHERE file_id = ?");
    for (const id of fileIds) del.run(id);
  }
  if (fileIds.length && tableExists(db, "client_file_text")) {
    const delText = db.prepare("DELETE FROM client_file_text WHERE file_id = ?");
    for (const id of fileIds) delText.run(id);
  }
  db.prepare("DELETE FROM client_files WHERE client_id = ?").run(clientId);
  if (tableExists(db, "client_folders")) {
    db.prepare("DELETE FROM client_folders WHERE client_id = ?").run(clientId);
  }
}

/** Deletes the cached extracted text for one file, if the table exists. Safe no-op otherwise; never throws. */
function deleteFileTextRow(db: DB, fileId: string): void {
  try {
    if (!tableExists(db, "client_file_text")) return;
    db.prepare("DELETE FROM client_file_text WHERE file_id = ?").run(fileId);
  } catch {
    // best-effort cache cleanup only
  }
}

/** Extracts text for a just-uploaded ready file and upserts it into client_file_text, for Chat Home's context
 * retrieval (app/src/chat.ts). Only called when Chat Home is enabled. Extraction failures must never fail the
 * upload: every error is swallowed and recorded as an 'error' status row (or skipped entirely on a thrown error). */
export function extractAndStoreFileText(db: DB, fileId: string, ext: string, bytes: Uint8Array): void {
  try {
    if (!tableExists(db, "client_file_text")) return;
    const { status, text } = extractText(ext, bytes);
    db.prepare(
      `INSERT INTO client_file_text (file_id, status, text, chars, extracted_at)
       VALUES (?, ?, ?, ?, ${NOW})
       ON CONFLICT(file_id) DO UPDATE SET status = excluded.status, text = excluded.text, chars = excluded.chars, extracted_at = excluded.extracted_at`
    ).run(fileId, status, text, text.length);
  } catch {
    // Text extraction is best-effort context for chat; never let it fail or block the upload.
  }
}

/** Extracts text for up to `limit` ready client files that don't yet have a client_file_text row — covers files
 * uploaded before Chat Home was enabled. Used both lazily (a few files per chat question) and via the Admin-only
 * POST /api/chats/backfill route (app/src/chat.ts). Safe no-op if either table is absent; never throws. */
export function backfillFileText(db: DB, limit: number): { processed: number; remaining: number } {
  if (!tableExists(db, "client_files") || !tableExists(db, "client_file_text")) return { processed: 0, remaining: 0 };
  const n = Math.max(0, Math.floor(limit) || 0);
  const rows = n > 0 ? (db.prepare(
    `SELECT id, ext FROM client_files
     WHERE status = 'ready' AND id NOT IN (SELECT file_id FROM client_file_text)
     ORDER BY updated_at ASC LIMIT ?`
  ).all(n) as { id: string; ext: string }[]) : [];

  let processed = 0;
  for (const row of rows) {
    try {
      const file = getFileRow(db, row.id);
      if (!file || file.status !== "ready") continue;
      const bytes = assembleFileBytes(db, row.id, file.chunk_count);
      extractAndStoreFileText(db, row.id, row.ext, bytes);
      processed++;
    } catch {
      // A file with missing/corrupt chunks is skipped, never thrown.
    }
  }

  const remaining = Number((db.prepare(
    "SELECT COUNT(*) AS n FROM client_files WHERE status = 'ready' AND id NOT IN (SELECT file_id FROM client_file_text)"
  ).get() as { n: number }).n) || 0;
  return { processed, remaining };
}

function usedBytes(db: DB): number {
  const row = db.prepare(
    "SELECT COALESCE(SUM(size), 0) AS n FROM client_files WHERE status IN ('ready', 'uploading')"
  ).get() as { n: number };
  return Number(row.n) || 0;
}

function purgeStaleUploads(db: DB): void {
  const cutoff = new Date(Date.now() - CLIENT_FILE_STALE_MS).toISOString();
  const stale = db.prepare(
    "SELECT id FROM client_files WHERE status = 'uploading' AND created_at < ?"
  ).all(cutoff) as { id: string }[];
  for (const row of stale) deleteFileRows(db, row.id);
}

function deleteFileRows(db: DB, fileId: string): void {
  db.prepare("DELETE FROM client_file_chunks WHERE file_id = ?").run(fileId);
  db.prepare("DELETE FROM client_files WHERE id = ?").run(fileId);
  deleteFileTextRow(db, fileId);
}

function getFileRow(db: DB, fileId: string): any | null {
  return db.prepare("SELECT * FROM client_files WHERE id = ?").get(fileId) || null;
}

function getFolderRow(db: DB, folderId: string): any | null {
  return db.prepare("SELECT * FROM client_folders WHERE id = ?").get(folderId) || null;
}

export function assembleFileBytes(db: DB, fileId: string, chunkCount: number): Buffer {
  const parts: Buffer[] = [];
  const stmt = db.prepare("SELECT seq, bytes FROM client_file_chunks WHERE file_id = ? ORDER BY seq ASC");
  const rows = stmt.all(fileId) as { seq: number; bytes: unknown }[];
  if (rows.length !== chunkCount) throw new Error("missing chunks");
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].seq !== i) throw new Error("missing chunks");
    parts.push(bytesOf(rows[i].bytes));
  }
  return Buffer.concat(parts);
}

function uploaderName(db: DB, userId: number | null): string {
  if (userId == null) return "";
  const u = db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name?: string } | undefined;
  return u?.name || "";
}

function canDeleteFileOrFolder(
  user: SessionUser,
  client: { owner_user_id?: number | null; created_by?: number | null },
  uploadedBy: number | null
): boolean {
  if (canDeleteClient(user, client)) return true;
  return canEditClient(user, client) && uploadedBy === user.id;
}

function requireVisibleClient(db: DB, user: SessionUser, clientId: number) {
  const client = getClientRow(db, clientId);
  if (!client || !canSeeClient(db, user, client)) return null;
  return client;
}

export function registerClientFileRoutes(
  app: FastifyInstance,
  db: DB,
  { requireUser, deny, actorOf }: Helpers,
  enabled = false,
  chatHomeEnabled = false
) {
  if (!enabled) return;

  const pre = { preHandler: requireUser };
  const bad = (reply: FastifyReply, error: string) => reply.code(400).send({ error });

  // ---------- List ----------
  app.get("/api/clients/:id/files", pre, async (req, reply) => {
    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const client = requireVisibleClient(db, req.user!, id);
    if (!client) return reply.code(404).send({ error: "Not found." });

    const folders = db.prepare(
      `SELECT f.id, f.name,
          (SELECT COUNT(*) FROM client_files cf WHERE cf.folder_id = f.id AND cf.status = 'ready') AS file_count
       FROM client_folders f WHERE f.client_id = ? ORDER BY f.name COLLATE NOCASE ASC`
    ).all(id) as Array<{ id: string; name: string; file_count: number }>;

    const files = db.prepare(
      `SELECT id, folder_id, filename, mime, size, uploaded_by, updated_at
       FROM client_files WHERE client_id = ? AND status = 'ready'
       ORDER BY filename COLLATE NOCASE ASC`
    ).all(id) as Array<{ id: string; folder_id: string | null; filename: string; mime: string; size: number; uploaded_by: number | null; updated_at: string }>;

    return {
      folders: folders.map(f => ({ id: f.id, name: f.name, fileCount: Number(f.file_count) || 0 })),
      files: files.map(f => ({
        id: f.id,
        folderId: f.folder_id,
        filename: f.filename,
        mime: f.mime,
        size: f.size,
        uploadedByName: uploaderName(db, f.uploaded_by),
        updatedAt: f.updated_at
      })),
      limits: {
        maxFileBytes: CLIENT_FILE_MAX_BYTES,
        maxTotalBytes: CLIENT_FILE_MAX_TOTAL_BYTES,
        usedBytes: usedBytes(db),
        allowedExtensions: [...CLIENT_FILE_ALLOWED_EXTENSIONS]
      }
    };
  });

  // ---------- Folders ----------
  app.post("/api/clients/:id/folders", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");

    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canEditClient(req.user!, client)) return deny(reply, "Your role cannot edit this client.");

    const body = isPlainObj(req.body) ? req.body : {};
    const name = sanitizeFolderName(body.name);
    if (!name) return bad(reply, `Folder name must be 1 to ${CLIENT_FOLDER_NAME_MAX} characters.`);

    const folderId = newId("cfldr");
    try {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO client_folders (id, client_id, name, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ${NOW}, ${NOW})`
        ).run(folderId, id, name, req.user!.id);
        logActivity(db, actorOf(req), "create", "client_folder", folderId,
          `Created folder "${name}" on client "${client.name}"`, { clientId: id, name });
      })();
    } catch (err: any) {
      if (String(err?.message || err).includes("UNIQUE")) {
        return reply.code(409).send({ error: "A folder with that name already exists." });
      }
      throw err;
    }
    return { id: folderId, name, fileCount: 0 };
  });

  app.patch("/api/client-folders/:folderId", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");

    const folderId = String((req.params as any).folderId || "");
    const folder = getFolderRow(db, folderId);
    if (!folder) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, folder.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canEditClient(req.user!, client)) return deny(reply, "Your role cannot edit this client.");

    const body = isPlainObj(req.body) ? req.body : {};
    const name = sanitizeFolderName(body.name);
    if (!name) return bad(reply, `Folder name must be 1 to ${CLIENT_FOLDER_NAME_MAX} characters.`);
    if (name.toLowerCase() === String(folder.name).toLowerCase() && name !== folder.name) {
      // case-only rename still updates
    } else if (name === folder.name) {
      return { id: folder.id, name: folder.name };
    }

    try {
      db.transaction(() => {
        db.prepare(`UPDATE client_folders SET name = ?, updated_at = ${NOW} WHERE id = ?`).run(name, folderId);
        logActivity(db, actorOf(req), "edit", "client_folder", folderId,
          `Renamed folder "${folder.name}" to "${name}" on client "${client.name}"`,
          { clientId: client.id, from: folder.name, to: name });
      })();
    } catch (err: any) {
      if (String(err?.message || err).includes("UNIQUE")) {
        return reply.code(409).send({ error: "A folder with that name already exists." });
      }
      throw err;
    }
    return { id: folderId, name };
  });

  app.delete("/api/client-folders/:folderId", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id }) && !can.delete(req.user!, { createdBy: req.user!.id })) {
      return deny(reply, "Your role cannot delete folders.");
    }

    const folderId = String((req.params as any).folderId || "");
    const folder = getFolderRow(db, folderId);
    if (!folder) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, folder.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canDeleteFileOrFolder(req.user!, client, folder.created_by)) {
      return deny(reply, "Your role cannot delete this folder.");
    }

    const fileCount = Number((db.prepare(
      "SELECT COUNT(*) AS n FROM client_files WHERE folder_id = ? AND status = 'ready'"
    ).get(folderId) as { n: number }).n) || 0;
    const uploading = Number((db.prepare(
      "SELECT COUNT(*) AS n FROM client_files WHERE folder_id = ?"
    ).get(folderId) as { n: number }).n) || 0;
    if (fileCount > 0 || uploading > 0) {
      return reply.code(409).send({ error: "Folder is not empty." });
    }

    db.transaction(() => {
      db.prepare("DELETE FROM client_folders WHERE id = ?").run(folderId);
      logActivity(db, actorOf(req), "delete", "client_folder", folderId,
        `Deleted folder "${folder.name}" on client "${client.name}"`, { clientId: client.id, name: folder.name });
    })();
    return { ok: true };
  });

  // ---------- Upload start ----------
  app.post("/api/clients/:id/files", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");

    const id = parsePositiveInt((req.params as any).id);
    if (!id) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canEditClient(req.user!, client)) return deny(reply, "Your role cannot edit this client.");

    purgeStaleUploads(db);

    const body = isPlainObj(req.body) ? req.body : {};
    const filename = sanitizeFilename(body.filename);
    if (!filename) return bad(reply, `Filename must be 1 to ${CLIENT_FILENAME_MAX} characters.`);
    const ext = extensionOf(filename);
    if (REJECTED_EXTS.has(ext) || !mimeForExt(ext)) {
      return reply.code(415).send({ error: "This file type is not allowed." });
    }
    const mime = mimeForExt(ext)!;
    const size = typeof body.size === "number" ? body.size : Number(body.size);
    if (!Number.isInteger(size) || size < 1) return bad(reply, "size must be a positive integer.");
    if (size > CLIENT_FILE_MAX_BYTES) {
      return reply.code(413).send({ error: `File exceeds the ${CLIENT_FILE_MAX_BYTES} byte limit.` });
    }

    let folderId: string | null = null;
    if (body.folderId != null && body.folderId !== "") {
      if (typeof body.folderId !== "string") return bad(reply, "folderId must be a string or null.");
      const folder = getFolderRow(db, body.folderId);
      if (!folder || folder.client_id !== id) return reply.code(404).send({ error: "Not found." });
      folderId = folder.id;
    }

    const readyCount = Number((db.prepare(
      "SELECT COUNT(*) AS n FROM client_files WHERE client_id = ? AND status = 'ready'"
    ).get(id) as { n: number }).n) || 0;
    const uploadingCount = Number((db.prepare(
      "SELECT COUNT(*) AS n FROM client_files WHERE client_id = ? AND status = 'uploading'"
    ).get(id) as { n: number }).n) || 0;
    if (readyCount + uploadingCount >= CLIENT_FILE_MAX_PER_CLIENT) {
      return reply.code(413).send({ error: `This client already has the maximum of ${CLIENT_FILE_MAX_PER_CLIENT} files.` });
    }

    const used = usedBytes(db);
    if (used + size > CLIENT_FILE_MAX_TOTAL_BYTES) {
      return reply.code(413).send({
        error: `Uploading this file would exceed the ${CLIENT_FILE_MAX_TOTAL_BYTES} byte storage limit for this instance.`
      });
    }

    const chunkCount = Math.ceil(size / CLIENT_FILE_CHUNK_SIZE);
    const fileId = newId("cfile");
    db.prepare(
      `INSERT INTO client_files (id, client_id, folder_id, filename, mime, ext, size, content_hash, status, chunk_count, uploaded_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', 'uploading', ?, ?, ${NOW}, ${NOW})`
    ).run(fileId, id, folderId, filename, mime, ext, size, chunkCount, req.user!.id);

    return { fileId, chunkSize: CLIENT_FILE_CHUNK_SIZE, chunkCount };
  });

  // ---------- Chunks ----------
  app.put("/api/client-files/:fileId/chunks/:seq", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");

    const fileId = String((req.params as any).fileId || "");
    const seq = Number((req.params as any).seq);
    if (!Number.isInteger(seq) || seq < 0) return bad(reply, "Invalid chunk sequence.");

    const file = getFileRow(db, fileId);
    if (!file || file.status !== "uploading") return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canEditClient(req.user!, client)) return deny(reply, "Your role cannot edit this client.");
    // Only the uploader or a non-own-records role (Admin/Manager/Editor) may send chunks.
    const isBroadEditor = canEditClient(req.user!, { owner_user_id: null, created_by: null });
    if (file.uploaded_by !== req.user!.id && !isBroadEditor) {
      return deny(reply, "Only the uploader or an Admin may upload chunks.");
    }
    if (seq >= file.chunk_count) return bad(reply, "Chunk sequence out of range.");

    const body = isPlainObj(req.body) ? req.body : {};
    if (typeof body.data !== "string") return bad(reply, "data must be a base64 string.");
    let chunk: Buffer;
    try {
      chunk = Buffer.from(body.data, "base64");
    } catch {
      return bad(reply, "data must be valid base64.");
    }
    // Reject if base64 decoded to empty when data was non-empty garbage, or wrong size.
    const expected = seq === file.chunk_count - 1
      ? (file.size - CLIENT_FILE_CHUNK_SIZE * (file.chunk_count - 1))
      : CLIENT_FILE_CHUNK_SIZE;
    if (chunk.length !== expected) {
      return bad(reply, `Chunk must be exactly ${expected} bytes.`);
    }
    // Detect padded/truncated base64 that still decodes to the right length but had extra: re-encode check not needed;
    // reject if the provided string is wildly longer than needed (extra bytes encoded).
    const maxB64 = Math.ceil(expected / 3) * 4 + 8;
    if (body.data.length > maxB64) return bad(reply, "Chunk data is too large.");

    db.prepare(
      `INSERT INTO client_file_chunks (file_id, seq, bytes) VALUES (?, ?, ?)
       ON CONFLICT(file_id, seq) DO UPDATE SET bytes = excluded.bytes`
    ).run(fileId, seq, chunk);
    return { ok: true };
  });

  // ---------- Complete ----------
  app.post("/api/client-files/:fileId/complete", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");

    const fileId = String((req.params as any).fileId || "");
    const file = getFileRow(db, fileId);
    if (!file || file.status !== "uploading") return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canEditClient(req.user!, client)) return deny(reply, "Your role cannot edit this client.");
    const isBroadEditor = canEditClient(req.user!, { owner_user_id: null, created_by: null });
    if (file.uploaded_by !== req.user!.id && !isBroadEditor) {
      return deny(reply, "Only the uploader or an Admin may complete an upload.");
    }

    const body = isPlainObj(req.body) ? req.body : {};
    const sha = typeof body.sha256 === "string" ? body.sha256.trim().toLowerCase() : "";
    if (!SHA256_HEX.test(sha)) {
      deleteFileRows(db, fileId);
      return bad(reply, "sha256 must be a 64-character hex digest.");
    }

    let assembled: Buffer;
    try {
      assembled = assembleFileBytes(db, fileId, file.chunk_count);
    } catch {
      deleteFileRows(db, fileId);
      return bad(reply, "Upload is incomplete or chunks are missing.");
    }
    if (assembled.length !== file.size) {
      deleteFileRows(db, fileId);
      return bad(reply, "Assembled size does not match the declared size.");
    }
    const actual = sha256Hex(assembled);
    if (actual !== sha) {
      deleteFileRows(db, fileId);
      return bad(reply, "SHA-256 does not match the uploaded bytes.");
    }
    const magicErr = verifyClientFileContent(file.ext, assembled);
    if (magicErr) {
      deleteFileRows(db, fileId);
      return reply.code(415).send({ error: magicErr });
    }

    // Re-check quota in case concurrent uploads raced.
    const usedOther = Number((db.prepare(
      "SELECT COALESCE(SUM(size), 0) AS n FROM client_files WHERE status IN ('ready', 'uploading') AND id != ?"
    ).get(fileId) as { n: number }).n) || 0;
    if (usedOther + file.size > CLIENT_FILE_MAX_TOTAL_BYTES) {
      deleteFileRows(db, fileId);
      return reply.code(413).send({
        error: `Uploading this file would exceed the ${CLIENT_FILE_MAX_TOTAL_BYTES} byte storage limit for this instance.`
      });
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE client_files SET status = 'ready', content_hash = ?, mime = ?, updated_at = ${NOW} WHERE id = ?`
      ).run(actual, mimeForExt(file.ext)!, fileId);
      logActivity(db, actorOf(req), "create", "client_file", fileId,
        `Uploaded file "${file.filename}" on client "${client.name}"`,
        { clientId: client.id, filename: file.filename, size: file.size, ext: file.ext });
    })();

    if (chatHomeEnabled) extractAndStoreFileText(db, fileId, file.ext, assembled);

    return {
      id: fileId,
      folderId: file.folder_id,
      filename: file.filename,
      mime: mimeForExt(file.ext)!,
      size: file.size,
      uploadedByName: uploaderName(db, file.uploaded_by),
      updatedAt: (getFileRow(db, fileId) as any).updated_at
    };
  });

  // ---------- Patch / delete file ----------
  app.patch("/api/client-files/:fileId", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id })) return deny(reply, "Your role cannot edit clients.");

    const fileId = String((req.params as any).fileId || "");
    const file = getFileRow(db, fileId);
    if (!file || file.status !== "ready") return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canEditClient(req.user!, client)) return deny(reply, "Your role cannot edit this client.");

    const body = isPlainObj(req.body) ? req.body : {};
    let filename = file.filename;
    let folderId = file.folder_id as string | null;
    const changes: Record<string, unknown> = Object.create(null);

    if (Object.hasOwn(body, "filename")) {
      const next = sanitizeFilename(body.filename);
      if (!next) return bad(reply, `Filename must be 1 to ${CLIENT_FILENAME_MAX} characters.`);
      const nextExt = extensionOf(next);
      const origExt = file.ext;
      // Rename keeps the original extension.
      const stem = next.replace(new RegExp(`\\.${nextExt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "");
      const kept = `${stem}.${origExt}`;
      if (kept.length > CLIENT_FILENAME_MAX) return bad(reply, `Filename must be 1 to ${CLIENT_FILENAME_MAX} characters.`);
      if (kept !== file.filename) {
        filename = kept;
        changes.filename = { from: file.filename, to: filename };
      }
    }

    if (Object.hasOwn(body, "folderId")) {
      const raw = body.folderId;
      if (raw === null || raw === "") {
        if (folderId !== null) {
          folderId = null;
          changes.folderId = { from: file.folder_id, to: null };
        }
      } else if (typeof raw === "string") {
        const folder = getFolderRow(db, raw);
        if (!folder || folder.client_id !== file.client_id) {
          return reply.code(404).send({ error: "Not found." });
        }
        if (folder.id !== folderId) {
          folderId = folder.id;
          changes.folderId = { from: file.folder_id, to: folderId };
        }
      } else {
        return bad(reply, "folderId must be a string or null.");
      }
    }

    if (!Object.keys(changes).length) {
      return {
        id: file.id,
        folderId: file.folder_id,
        filename: file.filename,
        mime: file.mime,
        size: file.size,
        uploadedByName: uploaderName(db, file.uploaded_by),
        updatedAt: file.updated_at
      };
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE client_files SET filename = ?, folder_id = ?, updated_at = ${NOW} WHERE id = ?`
      ).run(filename, folderId, fileId);
      logActivity(db, actorOf(req), "edit", "client_file", fileId,
        `Updated file "${filename}" on client "${client.name}"`,
        { clientId: client.id, ...changes });
    })();
    const updated = getFileRow(db, fileId);
    return {
      id: updated.id,
      folderId: updated.folder_id,
      filename: updated.filename,
      mime: updated.mime,
      size: updated.size,
      uploadedByName: uploaderName(db, updated.uploaded_by),
      updatedAt: updated.updated_at
    };
  });

  app.delete("/api/client-files/:fileId", pre, async (req, reply) => {
    if (!can.edit(req.user!, { createdBy: req.user!.id }) && !can.delete(req.user!, { createdBy: req.user!.id })) {
      return deny(reply, "Your role cannot delete files.");
    }

    const fileId = String((req.params as any).fileId || "");
    const file = getFileRow(db, fileId);
    if (!file || file.status !== "ready") return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });
    if (!canDeleteFileOrFolder(req.user!, client, file.uploaded_by)) {
      return deny(reply, "Your role cannot delete this file.");
    }

    db.transaction(() => {
      deleteFileRows(db, fileId);
      logActivity(db, actorOf(req), "delete", "client_file", fileId,
        `Deleted file "${file.filename}" on client "${client.name}"`,
        { clientId: client.id, filename: file.filename, size: file.size });
    })();
    return { ok: true };
  });

  // ---------- Download / preview / inline ----------
  app.get("/api/client-files/:fileId/download", pre, async (req, reply) => {
    const fileId = String((req.params as any).fileId || "");
    const file = getFileRow(db, fileId);
    if (!file || file.status !== "ready") return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });

    const buf = assembleFileBytes(db, fileId, file.chunk_count);
    const filename = safeAsciiFilename(String(file.filename || "file"), "file");
    reply.header("Content-Type", String(file.mime));
    reply.header("Content-Disposition", `attachment; filename="${filename.replace(/"/g, "")}"; filename*=${filenameStar(String(file.filename || filename))}`);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Cache-Control", "private, no-store");
    return buf;
  });

  app.get("/api/client-files/:fileId/inline", pre, async (req, reply) => {
    const fileId = String((req.params as any).fileId || "");
    const file = getFileRow(db, fileId);
    if (!file || file.status !== "ready") return reply.code(404).send({ error: "Not found." });
    if (!IMAGE_EXTS.has(file.ext)) return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });

    const buf = assembleFileBytes(db, fileId, file.chunk_count);
    const filename = safeAsciiFilename(String(file.filename || "image"), "image");
    reply.header("Content-Type", String(file.mime));
    reply.header("Content-Disposition", `inline; filename="${filename.replace(/"/g, "")}"; filename*=${filenameStar(String(file.filename || filename))}`);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Security-Policy", "default-src 'none'; img-src 'self'; sandbox");
    reply.header("Cache-Control", "private, no-store");
    return buf;
  });

  app.get("/api/client-files/:fileId/preview", pre, async (req, reply) => {
    const fileId = String((req.params as any).fileId || "");
    const file = getFileRow(db, fileId);
    if (!file || file.status !== "ready") return reply.code(404).send({ error: "Not found." });
    const client = getClientRow(db, file.client_id);
    if (!client || !canSeeClient(db, req.user!, client)) return reply.code(404).send({ error: "Not found." });

    const buf = assembleFileBytes(db, fileId, file.chunk_count);
    const ext = file.ext as string;

    if (ext === "docx") {
      try {
        return previewDocx(new Uint8Array(buf));
      } catch {
        return reply.code(422).send({ error: "This document could not be previewed." });
      }
    }
    if (TEXT_EXTS.has(ext)) {
      const slice = buf.subarray(0, CLIENT_FILE_TEXT_PREVIEW_MAX);
      const text = new TextDecoder("utf-8").decode(slice);
      return { kind: "text", text };
    }
    if (ext === "xlsx") {
      const sheets = previewXlsxSheets(new Uint8Array(buf), 200, 30);
      if (!sheets.length) return { kind: "none" };
      return { kind: "table", sheets };
    }
    if (IMAGE_EXTS.has(ext)) {
      return { kind: "image", src: `/api/client-files/${encodeURIComponent(fileId)}/inline` };
    }
    // pdf, pptx, and anything else: download only
    return { kind: "none" };
  });
}
