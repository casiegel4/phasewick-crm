// Security hardening settings shared by the Node app and the Worker: CUI mode, idle sign-out, the sign-in notice and
// (Node only) which proxy to trust for the visitor's address. Plain functions over an env getter, so both runtimes
// read the same rules. Nothing here reads or returns a secret's value; MFA_ENCRYPTION_KEY is only checked for shape.
import { parseKey } from "./secret-box.js";

export type EnvGet = (key: string) => string | undefined;

/** Idle sign-out in CUI mode when SESSION_IDLE_MINUTES is unset or 0. */
export const CUI_DEFAULT_IDLE_MINUTES = 15;
/** The longest idle window CUI mode allows. A larger SESSION_IDLE_MINUTES is cut to this. */
export const CUI_MAX_IDLE_MINUTES = 30;
export const MAX_IDLE_MINUTES = 24 * 60;
export const MAX_NOTICE_CHARS = 1200;

/** Shown on the sign-in page in CUI mode when LOGIN_NOTICE is not set. Wording to confirm with the client's assessor. */
export const DEFAULT_CUI_NOTICE =
  "This system may contain Controlled Unclassified Information (CUI). Use is limited to authorized users for " +
  "authorized purposes. Activity on this system is logged and may be monitored. Unauthorized use may lead to " +
  "disciplinary action or legal penalties. By signing in you agree to these terms.";

const flag = (v: string | undefined) => /^(1|true|yes|on)$/i.test(String(v || "").trim());

export interface Hardening {
  /** CUI_MODE=1: refuse to run without the settings CUI needs, keep AI off, require MFA, sign out idle sessions. */
  cuiMode: boolean;
  /** Minutes without activity before a session ends; 0 means off. */
  sessionIdleMinutes: number;
  /** Plain-text notice shown on the sign-in page; empty means none. */
  loginNotice: string;
}

/** Plain text only: control characters (except line breaks) removed, trimmed, capped. */
export function cleanNotice(v: string | undefined): string {
  return String(v || "").replace(/\r\n?/g, "\n").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "").trim().slice(0, MAX_NOTICE_CHARS);
}

export function parseHardening(get: EnvGet): Hardening {
  const cuiMode = flag(get("CUI_MODE"));
  const raw = Number(String(get("SESSION_IDLE_MINUTES") ?? "").trim());
  let idle = Number.isFinite(raw) && raw > 0 ? Math.min(Math.round(raw), MAX_IDLE_MINUTES) : 0;
  if (cuiMode) idle = idle > 0 ? Math.min(idle, CUI_MAX_IDLE_MINUTES) : CUI_DEFAULT_IDLE_MINUTES;
  const notice = cleanNotice(get("LOGIN_NOTICE"));
  return { cuiMode, sessionIdleMinutes: idle, loginNotice: notice || (cuiMode ? DEFAULT_CUI_NOTICE : "") };
}

/**
 * Everything that keeps a CUI_MODE server from starting, as setting names and plain reasons (never a value).
 * Empty when CUI mode is off or every setting is in place.
 */
export function cuiProblems(get: EnvGet, c: { cuiMode: boolean; cookieSecure: boolean; demoMode: boolean; publicUrl: string }, runtime: "node" | "worker"): string[] {
  if (!c.cuiMode) return [];
  const out: string[] = [];
  let key: Buffer | null = null;
  try { key = parseKey(get("MFA_ENCRYPTION_KEY")); } catch { out.push("MFA_ENCRYPTION_KEY is set but is not a 32-byte key (64 hex characters or base64)."); key = Buffer.alloc(0); }
  if (!key) out.push("MFA_ENCRYPTION_KEY is not set. Authenticator secrets must be encrypted at rest.");
  if (!c.cookieSecure) out.push("COOKIE_SECURE must not be false. Session cookies must only travel over HTTPS.");
  if (!c.publicUrl.startsWith("https:")) out.push("PUBLIC_URL must be the https address people use to reach the app.");
  if (c.demoMode) out.push("DEMO_MODE must be off.");
  if (runtime === "node") {
    if (flag(get("AUTO_SEED"))) out.push("AUTO_SEED must be off. It rebuilds the database from sample data.");
    if (String(get("BACKUP_DIR") || "").trim()) {
      try { if (!parseKey(get("BACKUP_KEY"))) out.push("BACKUP_KEY must be set when BACKUP_DIR is set. Backups must be encrypted."); }
      catch { out.push("BACKUP_KEY is set but is not a 32-byte key (64 hex characters or base64)."); }
    }
  }
  return out;
}

export function cuiProblemMessage(problems: string[]): string {
  return `CUI_MODE is on, but the server is not set up for it:\n- ${problems.join("\n- ")}\nSee docs/security.md.`;
}

/**
 * Fastify trustProxy for the Node app (TRUST_PROXY). Unset means trust nothing, so req.ip is the socket address.
 * A hop count (1 to 5) or a comma list of addresses, CIDR ranges or the names loopback, linklocal and uniquelocal is
 * passed through. "true" is refused on purpose: it trusts any X-Forwarded-For, so anyone could choose their own address.
 */
export function parseTrustProxy(v: string | undefined): false | number | string {
  const s = String(v || "").trim();
  if (!s) return false;
  if (/^[1-5]$/.test(s)) return Number(s);
  const parts = s.split(",").map(p => p.trim()).filter(Boolean);
  const ok = (p: string) => /^(loopback|linklocal|uniquelocal)$/.test(p) || (/[.:]/.test(p) && /^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(p));
  return parts.length && parts.every(ok) ? parts.join(",") : false;
}

// ---------- idle sign-out ----------

/** Request header the browser sends with every API call: milliseconds since the person last typed, clicked or scrolled. */
export const IDLE_HEADER = "x-idle-ms";
/** A request counts as activity when the person used the page within this long (or the header is missing). */
export const ACTIVE_WITHIN_MS = 60_000;
/** last_seen_at is written at most this often per session, to keep database writes low. */
export const TOUCH_EVERY_MS = 30_000;

export interface IdleRow { created_at: number; last_seen_at: number | null }

const lastSeen = (row: IdleRow) => (typeof row.last_seen_at === "number" && row.last_seen_at > 0 ? row.last_seen_at : row.created_at);

export const idleExpired = (row: IdleRow, now: number, idleMinutes: number) => idleMinutes > 0 && now - lastSeen(row) > idleMinutes * 60_000;

/**
 * Whether this request should move the session's last activity forward. Background polls carry a large idle time,
 * so a page left open does not keep itself signed in. A request without the header (a script, an older page) counts.
 */
export function shouldTouch(row: IdleRow, now: number, idleHeader: unknown, idleMinutes: number): boolean {
  if (idleMinutes <= 0) return false;
  const h = Array.isArray(idleHeader) ? idleHeader[0] : idleHeader;
  const ms = h === undefined || h === null || h === "" ? 0 : Number(h);
  if (!Number.isFinite(ms) || ms < 0 || ms > ACTIVE_WITHIN_MS) return false;
  return now - lastSeen(row) >= TOUCH_EVERY_MS;
}

export const idleSignedOutMessage = (minutes: number) =>
  `You were signed out after ${minutes} minute${minutes === 1 ? "" : "s"} without activity. Sign in again to continue.`;
