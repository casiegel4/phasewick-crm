// Scheduled, encrypted database backups for the Node app (BACKUP_DIR). Each run takes a consistent SQLite snapshot
// (users, sessions and the activity log included, so it can rebuild the server), gzips it, encrypts it with
// AES-256-GCM under BACKUP_KEY and writes it to BACKUP_DIR, keeping the newest BACKUP_KEEP files.
// The Worker does not use this: its Durable Object storage has Cloudflare's own point-in-time recovery.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { DB } from "./db.js";
import { parseKey } from "./secret-box.js";

const MAGIC = Buffer.from("PWBK1");
const IV_LEN = 12, TAG_LEN = 16;
const FILE_RE = /^phasewick-backup-\d{8}T\d{6}Z\.sqlite\.gz\.enc$/;

export interface BackupSchedule { dir: string; key: Buffer; everyHours: number; keep: number }

const clampInt = (v: string | undefined, dflt: number, min: number, max: number) => {
  const t = String(v ?? "").trim();
  const n = Number(t);
  return t !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt;
};

/** Null when BACKUP_DIR is unset. Throws when BACKUP_DIR is set without a valid BACKUP_KEY, so backups are never written in the clear. */
export function loadBackupSchedule(env: Record<string, string | undefined>): BackupSchedule | null {
  const dir = String(env.BACKUP_DIR || "").trim();
  if (!dir) return null;
  const key = parseKey(env.BACKUP_KEY);
  if (!key) throw new Error("BACKUP_DIR is set but BACKUP_KEY is not. Set a 32-byte BACKUP_KEY (64 hex characters or base64).");
  return { dir: path.resolve(dir), key, everyHours: clampInt(env.BACKUP_EVERY_HOURS, 24, 1, 168), keep: clampInt(env.BACKUP_KEEP, 14, 1, 365) };
}

export function encryptBackup(plain: Buffer, key: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_LEN);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(MAGIC);
  const ct = Buffer.concat([c.update(zlib.gzipSync(plain)), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}

/** Throws on a wrong key, a damaged file or something that is not a backup. */
export function decryptBackup(file: Buffer, key: Buffer): Buffer {
  if (file.length < MAGIC.length + IV_LEN + TAG_LEN || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a Phasewick encrypted backup.");
  const iv = file.subarray(MAGIC.length, MAGIC.length + IV_LEN);
  const tag = file.subarray(MAGIC.length + IV_LEN, MAGIC.length + IV_LEN + TAG_LEN);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(MAGIC);
  d.setAuthTag(tag);
  try { return zlib.gunzipSync(Buffer.concat([d.update(file.subarray(MAGIC.length + IV_LEN + TAG_LEN)), d.final()])); }
  catch { throw new Error("Could not decrypt the backup: wrong BACKUP_KEY or a damaged file."); }
}

const stamp = (t: Date) => t.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/** Takes one backup now. Returns the file name written and how many old files were removed. */
export async function runBackup(db: DB, s: BackupSchedule, now = new Date()): Promise<{ file: string; pruned: number; bytes: number }> {
  fs.mkdirSync(s.dir, { recursive: true, mode: 0o700 });
  const name = `phasewick-backup-${stamp(now)}.sqlite.gz.enc`;
  const snap = path.join(s.dir, `.snapshot-${process.pid}-${crypto.randomBytes(4).toString("hex")}.sqlite`);
  const tmp = path.join(s.dir, `.${name}.tmp`);
  try {
    await db.backup(snap);
    const out = encryptBackup(fs.readFileSync(snap), s.key);
    fs.writeFileSync(tmp, out, { mode: 0o600 });
    fs.renameSync(tmp, path.join(s.dir, name));
    const files = fs.readdirSync(s.dir).filter(f => FILE_RE.test(f)).sort();
    const old = files.slice(0, Math.max(0, files.length - s.keep));
    for (const f of old) fs.rmSync(path.join(s.dir, f), { force: true });
    return { file: name, pruned: old.length, bytes: out.length };
  } finally {
    // The plain snapshot never outlives the run.
    fs.rmSync(snap, { force: true });
    fs.rmSync(`${snap}-wal`, { force: true });
    fs.rmSync(`${snap}-shm`, { force: true });
    fs.rmSync(tmp, { force: true });
  }
}

/** Runs a backup at start, then every `everyHours`. Returns a stop function. Logs file names and sizes only. */
export function startBackupSchedule(db: DB, s: BackupSchedule, log: (msg: string) => void, logError: (msg: string) => void = log) {
  const once = () => runBackup(db, s).then(
    r => log(`Encrypted backup written: ${r.file} (${r.bytes} bytes${r.pruned ? `, ${r.pruned} older removed` : ""}).`),
    e => logError(`Encrypted backup failed: ${e instanceof Error ? e.message : String(e)}`)
  );
  void once();
  const timer = setInterval(() => { void once(); }, s.everyHours * 3_600_000);
  timer.unref();
  return () => clearInterval(timer);
}
