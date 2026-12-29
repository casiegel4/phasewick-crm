// Admin settings routes: password resets and the editable role-permission matrix. Shared by app/src/app.ts and the Worker,
// which passes its own password hashing (PBKDF2) through deps.
import type { FastifyInstance } from "fastify";
import type { Config } from "./config.js";
import type { DB } from "./db.js";
import { logActivity } from "./activity.js";
import { OWNER_MUTATE_MSG, isProtectedOwnerTarget } from "./owner.js";
import { isQaAccount, QA_RESET_MSG } from "./qa-accounts.js";
import { ROLES, can, canEditProfile, type Role, type SessionUser } from "./records.js";
import { capsFor, cleanOverrides, isLocked, loadOverrides, resolveCaps, type Allowed, type Capability, type Overrides } from "./permissions.js";
import type { Helpers, StepUpHelper } from "./features.js";

export interface AdminDeps extends Helpers, StepUpHelper {
  hashPassword: (pw: string) => Promise<string>;
  randomToken: (bytes?: number) => string;
  config: Pick<Config, "qaAccountEmails">;
}

/** True when `u` is the only active Admin, so demoting or deactivating them would leave nobody to manage users. */
export const isLastActiveAdmin = (db: DB, u: { role: string; active: number | boolean }) =>
  u.role === "Admin" && !!u.active && (db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'Admin' AND active = 1").get() as any).n <= 1;

/** The admin resets are for other people. On their own account an Admin uses the same flow as everyone else. */
export const OWN_PASSWORD_MSG = "You cannot reset your own password here. Change it in Account security, or use Forgot password on the sign-in page if your site has it.";
export const OWN_MFA_MSG = "You cannot reset your own MFA here. Use Account security with your password and a code or recovery code, or ask another Admin.";

/** Rights that open the sensitive actions. Making an account whose role has one of these counts as granting it. */
const SENSITIVE_CAPS: readonly Capability[] = ["manageUsers", "resetPasswords", "backup"];
export const isSensitiveRole = (db: DB, role: Role) => { const caps = resolveCaps(db, role); return SENSITIVE_CAPS.some(c => caps[c] === true); };

const OWN_NOTE = "own records only";
type Cell = Record<Role, Allowed>;

/** Evaluates the real guards for each role against sample users and records, with the stored overrides when `db` is given. */
export function permissionMatrix(db?: DB) {
  const overrides = db ? loadOverrides(db) : {};
  const sample = (o: Overrides) => ROLES.map((role, i): SessionUser => ({ id: 1000 + i, email: "", name: role, role, caps: capsFor(role, o) }));
  const effective = sample(overrides), defaults = sample({});
  const forRecord = (check: (u: SessionUser, rec: { createdBy: number }) => boolean) => (u: SessionUser): Allowed => {
    const own = check(u, { createdBy: u.id }), others = check(u, { createdBy: -1 });
    return others ? true : own ? "own" : false;
  };
  const rules: [key: Capability, label: string, check: (u: SessionUser) => Allowed][] = [
    ["read", "View records", can.read],
    ["create", "Add records", can.create],
    ["edit", "Edit records", forRecord(can.edit)],
    ["delete", "Delete records", forRecord(can.delete)],
    ["import", "Import CSV", can.import],
    ["importPursuits", "Import opportunities", can.importPursuits],
    ["export", "Export CSV", can.export],
    ["viewActivity", "View activity log", can.viewActivity],
    ["editProfile", "Edit match-score profile", canEditProfile],
    ["manageUsers", "Manage users and settings", can.manageUsers],
    ["resetPasswords", "Reset passwords", can.resetPasswords],
    ["backup", "Back up and restore", can.backup],
    ["manageSchema", "Manage custom fields", can.manageSchema],
    ["editRoadmap", "Edit roadmap", can.editRoadmap],
    ["viewTeam", "See everyone's pursuits", can.viewTeam]
  ];
  const cells = (users: SessionUser[], check: (u: SessionUser) => Allowed) => Object.fromEntries(users.map(u => [u.role, check(u)])) as Cell;
  const rows = rules.map(([key, label, check]) => {
    const allowed = cells(effective, check);
    return {
      key, label, ...(Object.values(allowed).includes("own") ? { note: OWN_NOTE } : {}), allowed,
      locked: Object.fromEntries(ROLES.map(r => [r, isLocked(r, key)])) as Record<Role, boolean>, defaults: cells(defaults, check)
    };
  });
  return { roles: [...ROLES], rows, customized: rows.some(r => ROLES.some(role => r.allowed[role] !== r.defaults[role])) };
}

type Matrix = ReturnType<typeof permissionMatrix>;
const changedCells = (before: Matrix, after: Matrix) => after.rows.flatMap((r, i) =>
  ROLES.filter(role => r.allowed[role] !== before.rows[i].allowed[role]).map(role => ({ role, capability: r.key, from: before.rows[i].allowed[role], to: r.allowed[role] })));

export function registerAdminRoutes(app: FastifyInstance, db: DB, { requireUser, deny, actorOf, hashPassword, randomToken, config, stepUpDenied }: AdminDeps) {
  const pre = { preHandler: requireUser };
  const adminOnly = "Only Admins can manage users.";

  app.get("/api/permissions", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, adminOnly);
    return permissionMatrix(db);
  });

  // Replaces the whole override set; values equal to the default are not stored. One activity row per changed cell.
  app.put("/api/permissions", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, adminOnly);
    const clean = cleanOverrides(req.body);
    if ("error" in clean) return reply.code(400).send({ error: clean.error });
    const ask = stepUpDenied(req, reply);
    if (ask) return ask;
    const actor = actorOf(req);
    db.transaction(() => {
      const before = permissionMatrix(db);
      db.prepare("DELETE FROM role_permissions").run();
      const add = db.prepare("INSERT INTO role_permissions (role, capability, allowed, updated_by) VALUES (?, ?, ?, ?)");
      for (const [role, set] of Object.entries(clean.overrides)) for (const [cap, on] of Object.entries(set!)) add.run(role, cap, on ? 1 : 0, actor.id);
      for (const c of changedCells(before, permissionMatrix(db))) {
        logActivity(db, actor, "permission_edit", "role_permission", c.role, `${c.role}: ${c.capability} ${c.to === false ? "revoked" : "granted"}`, c);
      }
    })();
    return permissionMatrix(db);
  });

  app.post("/api/permissions/reset", pre, async (req, reply) => {
    if (!can.manageUsers(req.user!)) return deny(reply, adminOnly);
    const ask = stepUpDenied(req, reply);
    if (ask) return ask;
    db.transaction(() => {
      const before = permissionMatrix(db);
      db.prepare("DELETE FROM role_permissions").run();
      logActivity(db, actorOf(req), "permission_edit", "role_permission", "", "Reset role permissions to defaults", { cells: changedCells(before, permissionMatrix(db)) });
    })();
    return permissionMatrix(db);
  });

  // The temporary password is returned once and never logged or stored in plain text.
  app.post("/api/users/:id/reset-password", pre, async (req, reply) => {
    if (!can.resetPasswords(req.user!)) return deny(reply, adminOnly);
    const id = Number((req.params as any).id);
    const u = db.prepare("SELECT id, email, is_owner FROM users WHERE id = ?").get(id) as any;
    if (!u) return reply.code(404).send({ error: "User not found." });
    if (id === req.user!.id) return reply.code(400).send({ error: OWN_PASSWORD_MSG });
    if (isProtectedOwnerTarget(u, req.user!)) return reply.code(400).send({ error: OWNER_MUTATE_MSG });
    if (isQaAccount(config, u.email)) return reply.code(400).send({ error: QA_RESET_MSG });
    const ask = stepUpDenied(req, reply);
    if (ask) return ask;
    const tempPassword = randomToken(18);
    const hash = await hashPassword(tempPassword);
    db.transaction(() => {
      db.prepare("UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?").run(hash, id);
      const revoked = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id).changes;
      db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(id);
      logActivity(db, actorOf(req), "user_edit", "user", String(id), `Reset password for ${u.email}`, { password: "reset", sessionsRevoked: revoked });
    })();
    reply.header("Cache-Control", "no-store");
    return { tempPassword };
  });
}
