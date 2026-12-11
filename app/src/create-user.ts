// Usage: CREATE_USER_PASSWORD=... npm run create-user -- --email ray@example.com --role manager --name "Ray"
// The password is read only from the environment, never from argv, and is never printed.
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { openDb, type DB } from "./db.js";
import { ROLES, type Role } from "./records.js";
import { hashPassword, passwordProblem } from "./security.js";
import { logActivity } from "./activity.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface CreateUserInput { email: string; name: string; role: string; password: string | undefined }
export type CreateUserResult = { status: "created" | "exists"; id: number; role: Role; roleDiffers?: boolean } | { status: "error"; error: string };

export const roleFrom = (s: string): Role | null => ROLES.find(r => r.toLowerCase() === s.trim().toLowerCase()) ?? null;

/** Idempotent: an existing account (same email) is left untouched, including its password and role. */
export async function createUser(db: DB, input: CreateUserInput): Promise<CreateUserResult> {
  const email = input.email.trim().toLowerCase(), name = input.name.trim(), role = roleFrom(input.role);
  if (!EMAIL.test(email) || email.length > 200) return { status: "error", error: "--email must be a valid email address." };
  if (!role) return { status: "error", error: `--role must be one of: ${ROLES.map(r => r.toLowerCase()).join(", ")}.` };
  const existing = db.prepare("SELECT id, role FROM users WHERE email = ?").get(email) as { id: number; role: Role } | undefined;
  if (existing) return { status: "exists", id: existing.id, role: existing.role, roleDiffers: existing.role !== role };
  if (!name || name.length > 120) return { status: "error", error: "--name is required (up to 120 characters)." };
  if (!input.password) return { status: "error", error: "CREATE_USER_PASSWORD is not set. Set it in your shell (at least 12 characters); it is never read from the command line." };
  const problem = passwordProblem(input.password);
  if (problem) return { status: "error", error: `CREATE_USER_PASSWORD: ${problem}` };
  const hash = await hashPassword(input.password);
  const id = Number(db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").run(email, name, role, hash).lastInsertRowid);
  logActivity(db, { id: null, email: "create-user script" }, "user_create", "user", String(id), `Created user ${email} as ${role} (create-user script)`, { email, name, role });
  return { status: "created", id, role };
}

export function parseArgs(argv: string[]): { args: Record<string, string>; error?: string } {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) return { args, error: `Unexpected argument: ${argv[i].startsWith("-") ? argv[i] : "(value)"}` };
    const key = m[1];
    if (key === "password") return { args, error: "Passwords are not accepted on the command line. Set CREATE_USER_PASSWORD in your shell instead." };
    if (!["email", "role", "name"].includes(key)) return { args, error: `Unknown option --${key}. Use --email, --role and --name.` };
    const value = m[2] ?? argv[++i];
    if (value === undefined) return { args, error: `--${key} needs a value.` };
    args[key] = value;
  }
  return { args };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const { args, error } = parseArgs(process.argv.slice(2));
  if (error || !args.email || !args.role) {
    console.error(error || "Usage: CREATE_USER_PASSWORD=... npm run create-user -- --email X --role viewer --name \"Name\"");
    process.exit(1);
  }
  const config = loadConfig();
  const db = openDb(config.dbFile);
  createUser(db, { email: args.email, role: args.role, name: args.name ?? "", password: process.env.CREATE_USER_PASSWORD })
    .then(r => {
      db.close();
      if (r.status === "error") { console.error(r.error); process.exit(1); }
      const email = args.email.trim().toLowerCase();
      if (r.status === "created") console.log(`Created ${r.role} user ${email} (password taken from CREATE_USER_PASSWORD).`);
      else console.log(`User ${email} already exists as ${r.role}; left unchanged.${r.roleDiffers ? " Its role differs from --role; change it on the Users page if needed." : ""}`);
    })
    .catch(err => { db.close(); console.error(String(err?.message || err)); process.exit(1); });
}
