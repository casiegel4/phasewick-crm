import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { APP_ROOT, loadConfig } from "./config.js";
import { openDb, type DB } from "./db.js";
import { COLLECTIONS, cleanInput, insert } from "./records.js";
import { hashPassword, passwordProblem } from "./security.js";
import { logActivity } from "./activity.js";
import { createUser } from "./create-user.js";

const FIXTURE = path.join(APP_ROOT, "fixtures", "seed.json");

const pad = (n: number) => String(n).padStart(2, "0");
const localDT = (t: Date) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;

/** Fixture dates are "@<days from today>", "@<hours from now>h" or "@<days>THH:MM" so the sample data always looks current. */
function resolveDates(v: any, base: Date): any {
  if (typeof v === "string") {
    const hours = /^@(-?\d+)h$/.exec(v);
    if (hours) {
      const t = new Date(base.getTime() + Number(hours[1]) * 36e5);
      t.setMinutes(Math.round(t.getMinutes() / 5) * 5, 0, 0);
      return localDT(t);
    }
    const m = /^@(-?\d+)(T\d{2}:\d{2})?$/.exec(v);
    if (!m) return v;
    const d = new Date(Date.UTC(base.getFullYear(), base.getMonth(), base.getDate()) + Number(m[1]) * 864e5);
    return d.toISOString().slice(0, 10) + (m[2] || "");
  }
  if (Array.isArray(v)) return v.map(x => resolveDates(x, base));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveDates(x, base)]));
  return v;
}

export type SeedMode = "full" | "owner_only";

export interface SeedOpts {
  adminEmail: string;
  adminPassword: string;
  adminName?: string;
  /** Default "full" (sample data). "owner_only" creates one Admin owner and no fixtures. */
  mode?: SeedMode;
  /** When true, ensure settings.require_mfa=1 (Admin page shows MFA required). */
  requireMfa?: boolean;
  /** When true, require upper+lower+digit (also forced for owner_only). Does not change the process-wide flag. */
  strictPasswords?: boolean;
}

export interface SeedResult { adminCreated: boolean; recordsLoaded: boolean; counts: Record<string, number> }

function ensureRequireMfa(db: DB) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('require_mfa', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
}

export async function seedDatabase(db: DB, opts: SeedOpts): Promise<SeedResult> {
  const mode: SeedMode = opts.mode === "owner_only" ? "owner_only" : "full";
  opts = { ...opts, adminEmail: opts.adminEmail.trim().toLowerCase() };
  // owner_only always uses the strict rule; full seed stays length-only unless STRICT_PASSWORDS / opts.strictPasswords.
  const useStrict = mode === "owner_only" || opts.strictPasswords === true;
  const problem = passwordProblem(opts.adminPassword, useStrict ? true : undefined);
  if (problem) throw new Error(`SEED_ADMIN_PASSWORD: ${problem}`);

  let adminId: number;
  const existing = db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(opts.adminEmail) as any;
  const adminCreated = !existing;
  if (existing) adminId = existing.id;
  else {
    const hash = await hashPassword(opts.adminPassword);
    const name = opts.adminName || (mode === "owner_only" ? "Owner" : "Sample Admin");
    if (mode === "owner_only") {
      adminId = Number(db.prepare("INSERT INTO users (email, name, role, password_hash, must_change_password) VALUES (?, ?, 'Admin', ?, 1)").run(opts.adminEmail, name, hash).lastInsertRowid);
    } else {
      adminId = Number(db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, 'Admin', ?)").run(opts.adminEmail, name, hash).lastInsertRowid);
    }
  }

  if (opts.requireMfa) ensureRequireMfa(db);

  if (mode === "owner_only") {
    // Audit trail: who was seeded as the sole owner (business tables stay empty).
    if (adminCreated) logActivity(db, { id: adminId, email: opts.adminEmail }, "user_create", "user", String(adminId), `Seed created admin ${opts.adminEmail}`);
    return { adminCreated, recordsLoaded: false, counts: {} };
  }

  const data = resolveDates(JSON.parse(fs.readFileSync(FIXTURE, "utf8")), new Date());
  const counts: Record<string, number> = {};
  const hasRecords = ["partners", "contacts", "pursuits"].some(t => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as any).n > 0);
  if (!hasRecords) {
    db.transaction(() => {
      for (const m of data.team) db.prepare("INSERT OR IGNORE INTO team (id, name, role) VALUES (?, ?, ?)").run(m.id, m.name, m.role);
      db.prepare("INSERT OR IGNORE INTO company_profile (id, naics, set_asides, vehicles) VALUES (1, ?, ?, ?)").run(JSON.stringify(data.profile.naics), JSON.stringify(data.profile.setAsides), JSON.stringify(data.profile.vehicles));
      for (const name of ["partners", "contacts", "pursuits"] as const) {
        const c = COLLECTIONS[name];
        for (const rec of data[name]) {
          const { values, errors } = cleanInput(c, rec);
          if (Object.keys(errors).length) throw new Error(`Fixture ${name}/${rec.id} is invalid: ${JSON.stringify(errors)}`);
          insert(db, c, values, { id: rec.id, createdBy: adminId, history: rec.history, log: rec.log });
        }
        counts[name] = data[name].length;
      }
      logActivity(db, { id: adminId, email: opts.adminEmail }, "import", "seed", "", "Loaded fictional sample data", counts);
    })();
  }
  // Follow-ups and respond-by items arrived in migration 002. Load them once, only alongside the sample pursuits they point to.
  const extrasDone = db.prepare("SELECT 1 FROM settings WHERE key = 'seeded_respond_followups'").get();
  const samplePursuits = !!db.prepare("SELECT 1 FROM pursuits WHERE id = 'o1'").get();
  if (!extrasDone && samplePursuits) {
    db.transaction(() => {
      const fu = db.prepare("INSERT OR IGNORE INTO followups (id, text, type, due, owner, contact, pursuit, done, done_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      for (const f of data.followups || []) fu.run(f.id, f.text, f.type, f.due, f.owner, f.contact, f.pursuit, f.done ? 1 : 0, f.doneOn, adminId);
      const rb = db.prepare("INSERT OR IGNORE INTO responses (id, kind, title, org, pursuit, owner, due, status, draft, sent_by, sent_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const team = new Map((data.team as any[]).map(m => [m.id, m.name]));
      for (const r of data.responses || []) rb.run(r.id, r.kind, r.title, r.org, r.pursuit, r.owner, r.due, r.status, r.draft, r.sentBy ? team.get(r.sentBy) || r.sentBy : "", r.sentOn, adminId);
      db.prepare("INSERT INTO settings (key, value) VALUES ('seeded_respond_followups', ?)").run(new Date().toISOString());
      counts.followups = (data.followups || []).length;
      counts.responses = (data.responses || []).length;
      logActivity(db, { id: adminId, email: opts.adminEmail }, "import", "seed", "", "Loaded fictional follow-ups and respond-by items", { followups: counts.followups, responses: counts.responses });
    })();
  }
  if (adminCreated) logActivity(db, { id: adminId, email: opts.adminEmail }, "user_create", "user", String(adminId), `Seed created admin ${opts.adminEmail}`);
  return { adminCreated, recordsLoaded: !hasRecords || "responses" in counts, counts };
}

/**
 * Hosting on a free plan with a disk that resets on every restart: when AUTO_SEED=1 and the database is empty, rebuild
 * the demo data and logins from environment variables (passwords are never in the repo). The SEED_VIEWER_* login is
 * the outside demo user (Ray), seeded as a Manager: every record right, no Settings. Returns true when it seeded.
 */
export async function autoSeed(db: DB, env: Record<string, string | undefined>): Promise<boolean> {
  if (env.AUTO_SEED !== "1") return false;
  const empty = (db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number }).n === 0;
  if (!empty) return false;
  const adminPassword = env.SEED_ADMIN_PASSWORD;
  const ownerOnly = env.SEED_MODE === "owner_only";
  if (ownerOnly) {
    const ownerEmail = (env.SEED_OWNER_EMAIL || "").trim();
    // Whitespace-only passwords count as missing — refuse until a real secret is set.
    const passwordPresent = typeof adminPassword === "string" && adminPassword.trim().length > 0;
    // No admin@example.com / SEED_ADMIN_EMAIL fallback in owner_only — refuse until both are set.
    if (!ownerEmail || !passwordPresent) return false;
    const name = env.SEED_OWNER_NAME || env.SEED_ADMIN_NAME || "Owner";
    // owner_only no longer forces MFA; REQUIRE_MFA (or an Admin in Settings) turns it on.
    const requireMfa = /^(1|true|yes|on)$/i.test(String(env.REQUIRE_MFA || "").trim());
    try {
      await seedDatabase(db, { adminEmail: ownerEmail, adminPassword, adminName: name, mode: "owner_only", requireMfa });
    } catch {
      // Weak / invalid seed password: create nothing so a later call can retry.
      return false;
    }
    return true;
  }
  const adminEmail = env.SEED_ADMIN_EMAIL;
  if (!adminEmail || !adminPassword) return false;
  const requireMfa = /^(1|true|yes|on)$/i.test(String(env.REQUIRE_MFA || "").trim());
  const strictPasswords = /^(1|true|yes|on)$/i.test(String(env.STRICT_PASSWORDS || "").trim());
  await seedDatabase(db, { adminEmail, adminPassword, mode: "full", requireMfa, strictPasswords });
  const demoEmail = env.SEED_VIEWER_EMAIL, demoPassword = env.SEED_VIEWER_PASSWORD;
  if (demoEmail && demoPassword) {
    await createUser(db, { email: demoEmail, name: env.SEED_VIEWER_NAME || "Demo manager (records, no Settings)", role: "manager", password: demoPassword });
  }
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const password = process.env.SEED_ADMIN_PASSWORD;
  const ownerOnly = process.env.SEED_MODE === "owner_only";
  if (!password || (ownerOnly && !password.trim())) {
    console.error("SEED_ADMIN_PASSWORD is not set. Set it in your shell (at least 12 characters) and run `npm run seed` again.\nExample: SEED_ADMIN_PASSWORD='choose-a-long-passphrase' npm run seed");
    process.exit(1);
  }
  if (ownerOnly) {
    const ownerEmail = (process.env.SEED_OWNER_EMAIL || "").trim();
    if (!ownerEmail) {
      console.error("SEED_MODE=owner_only requires SEED_OWNER_EMAIL. Set it in your shell and run `npm run seed` again.\nExample: SEED_MODE=owner_only SEED_OWNER_EMAIL='owner@example.com' SEED_ADMIN_PASSWORD='choose-a-long-passphrase' npm run seed");
      process.exit(1);
    }
  }
  const email = (ownerOnly ? process.env.SEED_OWNER_EMAIL! : process.env.SEED_ADMIN_EMAIL || "admin@example.com").trim().toLowerCase();
  const name = ownerOnly ? (process.env.SEED_OWNER_NAME || process.env.SEED_ADMIN_NAME || "Owner") : undefined;
  const requireMfa = /^(1|true|yes|on)$/i.test(String(process.env.REQUIRE_MFA || "").trim());
  const strictPasswords = /^(1|true|yes|on)$/i.test(String(process.env.STRICT_PASSWORDS || "").trim());
  const config = loadConfig();
  const db = openDb(config.dbFile);
  seedDatabase(db, { adminEmail: email, adminPassword: password, adminName: name, mode: ownerOnly ? "owner_only" : "full", requireMfa, strictPasswords })
    .then(r => {
      console.log(`Database: ${config.dbFile}`);
      console.log(r.adminCreated ? `Created admin user ${email} (password taken from SEED_ADMIN_PASSWORD).` : `Admin user ${email} already exists; password left unchanged.`);
      console.log(r.recordsLoaded ? `Loaded fictional sample data: ${Object.entries(r.counts).map(([k, n]) => `${n} ${k}`).join(", ")}.` : ownerOnly ? "Owner-only seed: no sample CRM data." : "Records already present; sample data not reloaded.");
      db.close();
    })
    .catch(err => { console.error(String(err.message || err)); db.close(); process.exit(1); });
}
