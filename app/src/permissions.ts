// What each role may do: built-in defaults plus the overrides an Admin saves in Settings (table role_permissions).
// Every guard goes through allows(), and the Settings table is evaluated through the same guards. Shared with the Worker.
import type { DB } from "./db.js";
import type { Role, SessionUser } from "./records.js";

const CAPABILITIES = ["read", "create", "edit", "delete", "import", "importPursuits", "export", "viewActivity", "editProfile", "manageUsers", "resetPasswords", "backup", "manageSchema", "editRoadmap", "viewTeam"] as const;
export type Capability = (typeof CAPABILITIES)[number];
/** "own": only records the user created. */
export type Allowed = boolean | "own";
export type Caps = Record<Capability, Allowed>;
export type Overrides = Partial<Record<Role, Partial<Record<Capability, boolean>>>>;

const CAP_SET = new Set<string>(CAPABILITIES);
const isCap = (c: string): c is Capability => CAP_SET.has(c);

const caps = (on: readonly Capability[], own: Capability[] = []): Caps =>
  Object.fromEntries(CAPABILITIES.map(c => [c, own.includes(c) ? "own" : on.includes(c)])) as Caps;

const DEFAULTS: Record<Role, Caps> = {
  Admin: caps(CAPABILITIES),
  /** Every record right an Admin has, and none of Settings (users, passwords, permissions, match-score profile). */
  Manager: caps(["read", "create", "edit", "delete", "import", "export", "viewActivity", "editRoadmap", "viewTeam"]),
  Editor: caps(["read", "create", "edit", "delete", "import", "export", "viewActivity", "editProfile", "editRoadmap", "viewTeam"]),
  Member: caps(["read", "create", "import", "viewTeam"], ["edit", "delete"]),
  Viewer: caps(["read", "viewTeam"])
};

/** Own keys of DEFAULTS only — never `in`, which is true for inherited names like constructor/toString. */
const isRole = (r: string): r is Role => Object.hasOwn(DEFAULTS, r);

/** Caps the account owner always keeps, even if the Admin role matrix turns them off. Every capability. */
const OWNER_CAPS: readonly Capability[] = CAPABILITIES;

/** Every cell is editable in Settings. Kept for backup restore and older callers; always false. */
export const isLocked = (_role: Role, _cap: Capability) => false;

/** A granted edit or delete stays own-records-only for Members. */
const granted = (role: Role, cap: Capability): Allowed => (DEFAULTS[role][cap] === "own" ? "own" : true);
const isDefault = (role: Role, cap: Capability, on: boolean) => on === (DEFAULTS[role][cap] !== false);

/** Stored overrides for one role or all. Unknown roles and capabilities are skipped. */
export function loadOverrides(db: DB, role?: Role): Overrides {
  const rows = db.prepare(`SELECT role, capability, allowed FROM role_permissions${role ? " WHERE role = ?" : ""}`).all(...(role ? [role] : [])) as { role: Role; capability: Capability; allowed: number }[];
  const out: Overrides = Object.create(null);
  for (const r of rows) {
    if (!isRole(r.role) || !isCap(r.capability)) continue;
    const cell = (out[r.role] ||= Object.create(null));
    cell[r.capability] = !!r.allowed;
  }
  return out;
}

export function capsFor(role: Role, overrides: Overrides = {}): Caps {
  const out = { ...DEFAULTS[role] };
  for (const [cap, on] of Object.entries(overrides[role] || {}) as [Capability, boolean][]) out[cap] = on ? granted(role, cap) : false;
  return out;
}

/** Read on every request (no cache), so a change applies on each user's next request. */
export const resolveCaps = (db: DB, role: Role) => capsFor(role, loadOverrides(db, role));

/** The one permission check. Without `u.caps` the role's defaults apply. `rec` is the record for own-records-only rights.
 *  The account owner always keeps every capability, so they cannot be locked out of fixing the matrix or using the CRM. */
export function allows(u: SessionUser, cap: Capability, rec?: { createdBy?: number | null }) {
  if (u.isOwner && OWNER_CAPS.includes(cap)) return true;
  const v = (u.caps ?? DEFAULTS[u.role])?.[cap];
  return v === "own" ? rec?.createdBy === u.id : v === true;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Checks a PUT /api/permissions body; keeps only the values that differ from the defaults.
 *  Uses Object.hasOwn / capability set (never `in` on DEFAULTS) and null-prototype maps so constructor/toString/__proto__ cannot pollute. */
export function cleanOverrides(body: unknown): { overrides: Overrides } | { error: string } {
  if (!isObj(body) || Object.keys(body).some(k => k !== "overrides") || !isObj(body.overrides)) return { error: "Send overrides as an object of role settings." };
  const out: Overrides = Object.create(null);
  for (const role of Object.keys(body.overrides)) {
    if (!isRole(role)) return { error: "Unknown role." };
    const cells = (body.overrides as Record<string, unknown>)[role];
    if (!isObj(cells)) return { error: `Send ${role} settings as an object of true or false values.` };
    const roleOut: Partial<Record<Capability, boolean>> = Object.create(null);
    for (const [cap, on] of Object.entries(cells)) {
      // Drop unknown capability names (including prototype keys) instead of storing them.
      if (!isCap(cap)) continue;
      if (typeof on !== "boolean") return { error: "Permission values must be true or false." };
      if (!isDefault(role, cap, on)) roleOut[cap] = on;
    }
    if (Object.keys(roleOut).length) out[role] = roleOut;
  }
  return { overrides: out };
}

/** True when `name` is a known capability (for backup restore and similar validators). */
export const isKnownCapability = (name: unknown): name is Capability => typeof name === "string" && isCap(name);

/** Effective capability per action for one user, from the same data allows() reads. "own" means own records only. */
export const effectiveCaps = (u: SessionUser): Caps => {
  const out = { ...(u.caps ?? DEFAULTS[u.role]) };
  if (u.isOwner) for (const c of OWNER_CAPS) out[c] = true;
  return out;
};
