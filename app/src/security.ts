import crypto from "node:crypto";

const N = 16384, R = 8, P = 1, KEYLEN = 64;

function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, "base64");
  const key = await scryptAsync(password, Buffer.from(saltB64, "base64"), Number(n), Number(r), Number(p), expected.length);
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

// Compared against when the email is unknown, so response time does not reveal which accounts exist.
export const DUMMY_HASH = `scrypt$${N}$${R}$${P}$${crypto.randomBytes(16).toString("base64")}$${crypto.randomBytes(KEYLEN).toString("base64")}`;

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export const MIN_PASSWORD_LENGTH = 12;

let strictPasswords = false;

/** Turns on mixed-case + digit rules (from STRICT_PASSWORDS). Default stays length-only. */
export function setStrictPasswords(v: unknown) {
  strictPasswords = v === true || /^(1|true|yes|on)$/i.test(String(v ?? "").trim());
}

/** Optional `strict` overrides the process-wide flag for this call only (does not change the global). */
export function passwordProblem(pw: unknown, strict?: boolean): string | null {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > 256) return "Password is too long.";
  const enforce = strict ?? strictPasswords;
  if (enforce && (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw))) {
    return "Password must include at least one uppercase letter, one lowercase letter, and one digit.";
  }
  return null;
}
