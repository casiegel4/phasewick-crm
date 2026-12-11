// The account owner (users.is_owner, migration 013): the one user who sees everyone's activity. It is not a role and no
// user API sets it. The bootstrap account is the owner; OWNER_EMAIL can name another one at startup. Shared with the Worker.
import type { DB } from "./db.js";
import { logActivity } from "./activity.js";

/** Request bodies may not carry these: the owner flag is not settable through any user API. */
const OWNER_KEYS = ["isOwner", "is_owner"];
export const sendsOwnerFlag = (body: unknown) => !!body && typeof body === "object" && OWNER_KEYS.some(k => Object.prototype.hasOwnProperty.call(body, k));
export const OWNER_FLAG_MSG = "The account owner cannot be changed here. Whoever runs the server can move it to another account.";

/** True when giving `u` the role `role` would demote the owner: the owner stays an Admin (a non-Admin owner may only be made one). */
export const demotesOwner = (u: { role: string; is_owner?: number | boolean | null }, role: string) => !!u.is_owner && role !== u.role && role !== "Admin";
export const OWNER_DEMOTE_MSG = "The account owner cannot be demoted. Whoever runs the server must move ownership to another account first.";
export const OWNER_DEACTIVATE_MSG = "The account owner cannot be deactivated. Whoever runs the server must move ownership to another account first.";

/** True when `target` is the account owner and `caller` is not: a second Admin must not mutate the owner. */
export const isProtectedOwnerTarget = (
  target: { is_owner?: number | boolean | null; isOwner?: boolean | null },
  caller: { isOwner?: boolean | null }
) => !!(target.is_owner || target.isOwner) && !caller.isOwner;
/** Shared refusal for reset-password, reset-MFA, unlock, and any other Admin mutation of the owner by a non-owner. */
export const OWNER_MUTATE_MSG = "The account owner cannot be changed by another Admin. Whoever runs the server must move ownership to another account first.";

export type OwnerResult = "skipped" | "unchanged" | "set" | "not_found" | "inactive";

/**
 * Applies OWNER_EMAIL (case-insensitive) at startup: that user becomes the owner and every other owner flag is cleared,
 * in one transaction with an activity entry. Unset or blank leaves the owner alone; an unknown or deactivated account
 * is refused so the install always keeps a usable owner.
 */
export function applyOwnerEmail(db: DB, raw: unknown, log: (msg: string) => void = () => {}): OwnerResult {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!email) return "skipped";
  const u = db.prepare("SELECT id, email, active, is_owner FROM users WHERE lower(email) = ?").get(email) as { id: number; email: string; active: number; is_owner: number } | undefined;
  if (!u) { log("OWNER_EMAIL does not match any user; the account owner is unchanged."); return "not_found"; }
  if (!u.active) { log("OWNER_EMAIL names a deactivated user; the account owner is unchanged."); return "inactive"; }
  const others = db.prepare("SELECT id, email FROM users WHERE is_owner = 1 AND id <> ?").all(u.id) as { id: number; email: string }[];
  if (u.is_owner && !others.length) return "unchanged";
  db.transaction(() => {
    db.prepare("UPDATE users SET is_owner = 0 WHERE is_owner = 1 AND id <> ?").run(u.id);
    db.prepare("UPDATE users SET is_owner = 1 WHERE id = ?").run(u.id);
    logActivity(db, { id: null, email: "OWNER_EMAIL setting" }, "owner_set", "user", String(u.id), `Account owner set to ${u.email} (OWNER_EMAIL)`, { owner: { from: others[0]?.email ?? null, to: u.email } });
  })();
  log(`Account owner set to ${u.email} from OWNER_EMAIL.`);
  return "set";
}
