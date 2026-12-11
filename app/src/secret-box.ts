// Encryption at rest for MFA secrets: AES-256-GCM with a key from MFA_ENCRYPTION_KEY (32 bytes, base64 or hex).
// Without a key, secrets are stored with a "plain:" prefix so the app still works on fictional data; set the key before real data.
// A stored plain secret is re-sealed the next time it is used once a key is set. Shared by the Node app and the Worker.
import crypto from "node:crypto";

const ENC = "enc1:", PLAIN = "plain:";

/** Reads a 32-byte key from base64 or hex. Null when unset; throws when set but malformed, so a typo cannot silently mean "no encryption". */
export function parseKey(v: unknown): Buffer | null {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return null;
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (buf.length !== 32) throw new Error("MFA_ENCRYPTION_KEY must be 32 bytes, given as 64 hex characters or base64.");
  return buf;
}

export function seal(plaintext: string, key: Buffer | null): string {
  if (!key) return PLAIN + plaintext;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ENC + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

/** Null when the value cannot be opened (wrong or missing key, tampered, or unknown format). */
export function open(stored: unknown, key: Buffer | null): string | null {
  if (typeof stored !== "string") return null;
  if (stored.startsWith(PLAIN)) return stored.slice(PLAIN.length);
  if (!stored.startsWith(ENC) || !key) return null;
  try {
    const raw = Buffer.from(stored.slice(ENC.length), "base64");
    if (raw.length < 29) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch { return null; }
}

export const isSealed = (stored: unknown) => typeof stored === "string" && stored.startsWith(ENC);
