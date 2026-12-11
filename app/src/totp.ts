// Time-based one-time passwords (RFC 6238, HMAC-SHA1, 6 digits, 30-second steps), the scheme every authenticator app
// (Microsoft Authenticator, Google Authenticator, 1Password, Authy) reads from an otpauth:// QR code. Shared by the Node app
// and the Worker (node:crypto works there through nodejs_compat).
import crypto from "node:crypto";

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD = 30;
/** Steps accepted either side of now, for clock drift: one step is 30 seconds. */
export const TOTP_WINDOW = 1;
const SECRET_BYTES = 20;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Null when the text is not base32 (spaces and padding are ignored, case does not matter). */
export function base32Decode(text: string): Buffer | null {
  const clean = text.replace(/[\s=]/g, "").toUpperCase();
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) return null;
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const generateTotpSecret = () => base32Encode(crypto.randomBytes(SECRET_BYTES));

/** RFC 4226 HOTP value for one counter. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac("sha1", secret).update(msg).digest();
  const off = mac[mac.length - 1] & 15;
  const code = ((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(code % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (now = Date.now()) => Math.floor(now / 1000 / TOTP_PERIOD);
export const totpAt = (secretB32: string, now = Date.now()) => hotp(base32Decode(secretB32)!, totpStep(now));

/** Digits only, with spaces and dashes removed; null unless it is exactly six digits. */
export const cleanTotpCode = (v: unknown) => {
  const s = String(v ?? "").replace(/[\s-]/g, "");
  return /^\d{6}$/.test(s) ? s : null;
};

/**
 * Checks a code against the steps around now. Returns the matched step, or null. A step at or before `lastStep` is refused,
 * so a code that was already used (or an older one) cannot be replayed.
 */
export function verifyTotp(secretB32: string, code: unknown, lastStep: number | null = null, now = Date.now()): number | null {
  const c = cleanTotpCode(code);
  const secret = base32Decode(secretB32);
  if (!c || !secret) return null;
  const at = totpStep(now);
  let match: number | null = null;
  // Every candidate is computed and compared in constant time, so timing does not show which step matched.
  for (let s = at - TOTP_WINDOW; s <= at + TOTP_WINDOW; s++) {
    const ok = crypto.timingSafeEqual(Buffer.from(hotp(secret, s)), Buffer.from(c));
    if (ok && match === null && (lastStep === null || s > lastStep)) match = s;
  }
  return match;
}

/** otpauth:// URI for the QR code. Issuer and account are both in the label and the issuer parameter, as apps expect. */
export function otpauthUri(issuer: string, account: string, secretB32: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD}`;
}

// ---------- recovery codes ----------
const RC_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i
export const RECOVERY_CODE_COUNT = 10;

/** Ten one-time codes like "k7pq-m2xa-9tdf" (about 70 bits each). Only their SHA-256 hashes are stored. */
export function generateRecoveryCodes(n = RECOVERY_CODE_COUNT): string[] {
  // Rejection sampling keeps every character equally likely (256 is not a multiple of 31).
  const limit = 256 - (256 % RC_ALPHABET.length);
  return Array.from({ length: n }, () => {
    let chars = "";
    while (chars.length < 12) for (const b of crypto.randomBytes(16)) if (b < limit && chars.length < 12) chars += RC_ALPHABET[b % RC_ALPHABET.length];
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

/** Lower case, dashes and spaces removed: what is hashed and compared. Null when it cannot be a recovery code. */
export const normalizeRecoveryCode = (v: unknown) => {
  const s = String(v ?? "").toLowerCase().replace(/[\s-]/g, "");
  return /^[a-z0-9]{12}$/.test(s) ? s : null;
};
