/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Worker version of app/src/security.ts: same exports, but passwords use WebCrypto PBKDF2-SHA256
// (workerd has no scrypt). Format: pbkdf2$<iterations>$<saltB64>$<hashB64>, 16-byte salt, 32-byte key.
import crypto from "node:crypto";

export const DEFAULT_PBKDF2_ITERATIONS = 100000;
// workerd rejects PBKDF2 above 100,000 iterations.
const MAX_ITERATIONS = 100000, MIN_ITERATIONS = 1000;
const SALT_BYTES = 16, KEY_BYTES = 32;

const clampIterations = (v: unknown): number | null => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isInteger(n) ? Math.min(Math.max(n, MIN_ITERATIONS), MAX_ITERATIONS) : null;
};

let iterations = clampIterations((globalThis as any).process?.env?.PBKDF2_ITERATIONS) ?? DEFAULT_PBKDF2_ITERATIONS;

// Fixed salt and key: compared against when the email is unknown, so response time does not reveal which accounts exist.
const DUMMY_SALT = "c2FtcGxlLWR1bW15LXNhbHQ=", DUMMY_KEY = "ZHVtbXktaGFzaC1uZXZlci1tYXRjaGVzLWFueXRoaW5nIQ==";
const dummyFor = (n: number) => `pbkdf2$${n}$${DUMMY_SALT}$${DUMMY_KEY}`;
export let DUMMY_HASH = dummyFor(iterations);

export const pbkdf2Iterations = () => iterations;

/** Sets the iteration count for new hashes (from env PBKDF2_ITERATIONS). Stored hashes keep their own count. */
export function setPbkdf2Iterations(v: unknown) {
  iterations = clampIterations(v) ?? DEFAULT_PBKDF2_ITERATIONS;
  DUMMY_HASH = dummyFor(iterations);
}

const enc = new TextEncoder();
const subtle = () => (globalThis as unknown as { crypto: Crypto }).crypto.subtle;

async function pbkdf2(password: string, salt: Uint8Array, n: number): Promise<Uint8Array> {
  const key = await subtle().importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: n }, key, KEY_BYTES * 8));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await pbkdf2(password, salt, iterations);
  return `pbkdf2$${iterations}$${salt.toString("base64")}$${Buffer.from(key).toString("base64")}`;
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const parse = (stored: unknown) => {
  if (typeof stored !== "string") return null;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2" || !/^\d{1,7}$/.test(parts[1]) || !B64.test(parts[2]) || !B64.test(parts[3])) return null;
  const n = Number(parts[1]);
  if (n < 1 || n > MAX_ITERATIONS) return null;
  const salt = Buffer.from(parts[2], "base64"), key = Buffer.from(parts[3], "base64");
  if (!salt.length || key.length !== KEY_BYTES) return null;
  return { n, salt, key };
};

/** False for wrong passwords and for anything that is not a well-formed pbkdf2 hash (including legacy scrypt hashes). */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const h = parse(stored);
  if (!h) return false;
  const key = await pbkdf2(password, h.salt, h.n);
  return key.length === h.key.length && crypto.timingSafeEqual(key, h.key);
}

/** True when a valid stored hash uses fewer iterations than the current setting (rehash after a successful sign-in). */
export function needsRehash(stored: string): boolean {
  const h = parse(stored);
  return !!h && h.n < iterations;
}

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
