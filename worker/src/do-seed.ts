/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// First-run seeding inside the Durable Object, spread over requests so each one does at most one password hash
// (PBKDF2 is the expensive part under the free plan's CPU limit). Progress is kept in the seed_state table.
import type { DB } from "../../app/src/db.js";
import { seedDatabase } from "./seed.js";
import { createUser } from "./create-user.js";
import { logActivity } from "../../app/src/activity.js";
import { passwordProblem } from "./security.js";
import type { EnvVars } from "./config.js";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const flag = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

interface Step { name: string; run: () => Promise<void> }

function plan(db: DB, env: EnvVars, log: (msg: string) => void): Step[] | null {
  const adminPassword = typeof env.SEED_ADMIN_PASSWORD === "string" ? env.SEED_ADMIN_PASSWORD : "";
  if (!adminPassword) return null;
  const ownerOnly = str(env.SEED_MODE) === "owner_only";
  // owner_only requires SEED_OWNER_EMAIL (checked in seedStep); no admin@example.com fallback.
  const adminEmail = (ownerOnly
    ? str(env.SEED_OWNER_EMAIL)
    : (str(env.SEED_ADMIN_EMAIL) || "admin@example.com")).toLowerCase();
  const adminName = ownerOnly
    ? (str(env.SEED_OWNER_NAME) || str(env.SEED_ADMIN_NAME) || "Owner")
    : (str(env.SEED_ADMIN_NAME) || undefined);
  // owner_only no longer forces MFA; REQUIRE_MFA (or an Admin in Settings) turns it on.
  const requireMfa = flag(env.REQUIRE_MFA);
  const strictPasswords = flag(env.STRICT_PASSWORDS);
  const steps: Step[] = [{
    name: "data_admin",
    run: async () => {
      const r = await seedDatabase(db, {
        adminEmail, adminPassword, adminName: adminName || undefined,
        mode: ownerOnly ? "owner_only" : "full",
        requireMfa,
        strictPasswords
      });
      log(ownerOnly
        ? `seed: admin ${r.adminCreated ? "created" : "already present"}; owner_only (no sample data).`
        : `seed: admin ${r.adminCreated ? "created" : "already present"}; sample data ${r.recordsLoaded ? "loaded" : "already present"}.`);
    }
  }];
  if (ownerOnly) return steps;
  const user = (name: string, email: string, password: unknown, role: string, displayName: string) => {
    if (!email || typeof password !== "string" || !password) return;
    steps.push({
      name,
      run: async () => {
        const r = await createUser(db, { email, name: displayName, role, password });
        log(r.status === "error" ? `seed: ${name} not created: ${r.error.replace(/CREATE_USER_PASSWORD/g, "password")}` : `seed: ${name} ${r.status}.`);
      }
    });
  };
  // The step keeps its "viewer" name so instances seeded before keep their progress; the login (Ray) is now a Manager.
  user("viewer", str(env.SEED_VIEWER_EMAIL), env.SEED_VIEWER_PASSWORD, "manager", str(env.SEED_VIEWER_NAME) || "Demo manager (records, no Settings)");
  user("extra", str(env.SEED_EXTRA_EMAIL), env.SEED_EXTRA_PASSWORD, str(env.SEED_EXTRA_ROLE) || "Member", str(env.SEED_EXTRA_NAME) || "Extra test user");
  return steps;
}

/** Instances seeded before migration 005 made the demo login a Viewer. It becomes a Manager once; an Admin can change it later. */
function upgradeDemoLogin(db: DB, env: EnvVars, log: (msg: string) => void) {
  if (str(env.SEED_MODE) === "owner_only") return;
  const email = str(env.SEED_VIEWER_EMAIL).toLowerCase();
  const u = email ? db.prepare("SELECT id, email FROM users WHERE email = ? AND role = 'Viewer'").get(email) as { id: number; email: string } | undefined : undefined;
  if (!u) return;
  db.prepare("UPDATE users SET role = 'Manager' WHERE id = ?").run(u.id);
  logActivity(db, { id: null, email: "seed" }, "user_edit", "user", String(u.id), `Updated user ${u.email}: role (demo login is a Manager)`, { role: { from: "Viewer", to: "Manager" } });
  log("seed: viewer role changed to Manager.");
}

/**
 * owner_only instances: keeps the sole owner's login email in step with SEED_OWNER_EMAIL, so the owner's sign-in can be
 * renamed before they finish first-login setup (when the UI cannot). Only the email column changes; password hash, MFA,
 * must_change_password, role and is_owner stay as they are. No-op unless exactly one owner exists and no user already
 * has the new email. Runs at every boot (cheap) and marks owner_email_sync after an actual change.
 */
function syncOwnerEmail(db: DB, env: EnvVars, log: (msg: string) => void): boolean {
  if (str(env.SEED_MODE) !== "owner_only") return false;
  const email = str(env.SEED_OWNER_EMAIL).toLowerCase();
  if (!email) return false;
  if (db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(email)) return false;
  const owners = db.prepare("SELECT id, email FROM users WHERE is_owner = 1").all() as { id: number; email: string }[];
  if (owners.length !== 1) return false;
  const u = owners[0];
  db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, u.id);
  logActivity(db, { id: null, email: "seed" }, "user_edit", "user", String(u.id), `Updated user ${email}: email (owner login renamed from SEED_OWNER_EMAIL)`, { email: { from: u.email, to: email } });
  log("seed: owner login email updated from SEED_OWNER_EMAIL.");
  return true;
}

/**
 * owner_only instances seeded while owner_only forced require_mfa=1: turn the setting off once (unless REQUIRE_MFA is on),
 * then mark mfa_default_off so a later Admin choice in Settings is never overwritten.
 */
function mfaDefaultOff(db: DB, env: EnvVars, log: (msg: string) => void) {
  if (str(env.SEED_MODE) !== "owner_only" || flag(env.REQUIRE_MFA)) return;
  const row = db.prepare("SELECT value FROM settings WHERE key = 'require_mfa'").get() as { value: string } | undefined;
  if (row?.value !== "1") return;
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'require_mfa'").run();
  logActivity(db, { id: null, email: "seed" }, "security_edit", "setting", "require_mfa", "MFA no longer required for every user (owner_only default; an Admin can turn it back on in Settings)", { require_mfa: { from: "1", to: "0" } });
  log("seed: require_mfa turned off once for owner_only.");
}

/** One-shot env-driven Admin login. No-op unless email+password are set and seed_state already has "complete". */
function extraAdminWanted(env: EnvVars, done: Set<string>): { email: string; name: string; password: string; step: string } | null {
  const email = str(env.SEED_EXTRA_ADMIN_EMAIL).toLowerCase();
  const password = str(env.SEED_EXTRA_ADMIN_PASSWORD);
  if (!email || !password) return null;
  const step = `extra_admin:${email}`;
  if (done.has(step)) return null;
  return { email, password, name: str(env.SEED_EXTRA_ADMIN_NAME) || "Shared admin", step };
}

/**
 * Adds ONE extra Admin from SEED_EXTRA_ADMIN_* when the instance is already seeded. Idempotent via createUser:
 * an existing email is left completely untouched. At most one password hash — callers pass hashedThisCall to defer.
 */
async function extraAdmin(db: DB, env: EnvVars, log: (msg: string) => void, done: Set<string>, mark: (step: string) => void, hashedThisCall: boolean): Promise<"done" | "deferred" | "skipped"> {
  const wanted = extraAdminWanted(env, done);
  if (!wanted) return "skipped";
  if (hashedThisCall) return "deferred";
  const useStrict = flag(env.STRICT_PASSWORDS) || str(env.SEED_MODE) === "owner_only";
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(wanted.email);
  if (!existing) {
    const problem = passwordProblem(wanted.password, useStrict);
    if (problem) {
      log(`seed: extra admin not created: ${problem}`);
      return "skipped";
    }
  }
  const r = await createUser(db, { email: wanted.email, name: wanted.name, role: "Admin", password: wanted.password });
  if (r.status === "error") {
    log(`seed: extra admin not created: ${r.error.replace(/CREATE_USER_PASSWORD/g, "password")}`);
    return "skipped";
  }
  mark(wanted.step);
  done.add(wanted.step);
  log(r.status === "created" ? "seed: extra admin created." : "seed: extra admin already exists; left unchanged.");
  return "done";
}

/**
 * Runs the next pending seed step. Returns true when nothing is left to do for this instance.
 * Callers must serialize calls (the Durable Object wraps it in blockConcurrencyWhile).
 */
export async function seedStep(db: DB, env: EnvVars, log: (msg: string) => void = () => {}): Promise<boolean> {
  db.exec("CREATE TABLE IF NOT EXISTS seed_state (step TEXT PRIMARY KEY, done_at TEXT NOT NULL)");
  const done = new Set((db.prepare("SELECT step FROM seed_state").all() as any[]).map(r => r.step as string));
  const mark = (step: string) => db.prepare("INSERT OR IGNORE INTO seed_state (step, done_at) VALUES (?, ?)").run(step, new Date().toISOString());
  if (done.has("viewer") && !done.has("viewer_manager")) {
    db.transaction(() => { upgradeDemoLogin(db, env, log); mark("viewer_manager"); })();
    done.add("viewer_manager");
  }
  if (db.transaction(() => { const changed = syncOwnerEmail(db, env, log); if (changed) mark("owner_email_sync"); return changed; })()) done.add("owner_email_sync");
  if (done.has("complete") && !done.has("mfa_default_off")) {
    db.transaction(() => { mfaDefaultOff(db, env, log); mark("mfa_default_off"); })();
    done.add("mfa_default_off");
  }

  let hashedThisCall = false;
  if (!done.has("complete")) {
    // A database that already has users and never went through this seeding is left alone.
    if (!done.size && (db.prepare("SELECT COUNT(*) n FROM users").get() as any).n > 0) {
      mark("complete");
      done.add("complete");
    } else {
      const ownerOnly = str(env.SEED_MODE) === "owner_only";
      if (ownerOnly) {
        // Trim so whitespace-only secrets are treated as missing (same as unset).
        const missing: string[] = [];
        if (!str(env.SEED_OWNER_EMAIL)) missing.push("SEED_OWNER_EMAIL");
        if (!str(env.SEED_ADMIN_PASSWORD)) missing.push("SEED_ADMIN_PASSWORD");
        if (missing.length) {
          // Do not create users, write activity, or mark complete — a later request can succeed once secrets are set.
          log(`seed: owner_only requires ${missing.join(" and ")}; not seeding until set.`);
          return false;
        }
      }

      const steps = plan(db, env, log);
      if (!steps) { log("seed: SEED_ADMIN_PASSWORD is not set; the database stays empty."); return true; }
      const next = steps.find(s => !done.has(s.name));
      if (next) {
        try {
          await next.run();
        } catch (err) {
          if (ownerOnly) {
            // Weak / invalid SEED_ADMIN_PASSWORD: leave seed unmarked so a later request can retry. Never log the secret.
            const msg = err instanceof Error ? err.message : String(err);
            log(msg.startsWith("SEED_ADMIN_PASSWORD:")
              ? `seed: owner_only ${msg}; not seeding until fixed.`
              : "seed: owner_only SEED_ADMIN_PASSWORD is invalid; not seeding until fixed.");
            return false;
          }
          throw err;
        }
        // Plan steps may hash a password; at most one hash per call (PBKDF2 CPU limit).
        hashedThisCall = true;
        mark(next.name);
        done.add(next.name);
        if (steps.some(s => !done.has(s.name))) return false;
      }
      mark("complete");
      done.add("complete");
    }
  }

  // Every-boot one-shot (like owner_email_sync / mfa_default_off): only after normal seeding has "complete".
  const extra = await extraAdmin(db, env, log, done, mark, hashedThisCall);
  if (extra === "deferred") return false;
  return true;
}
