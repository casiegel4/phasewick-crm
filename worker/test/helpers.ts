// Port of app/test/helpers.ts: same helpers, but the app is the Worker HTTP layer (mini-fastify + SQL shim over
// in-memory better-sqlite3 + PBKDF2 + embedded assets).
import { loadConfig, type Config } from "../src/config.js";
import type { DB } from "../../app/src/db.js";
import { buildApp } from "../src/app.js";
import { seedDatabase } from "../src/seed.js";
import { hashPassword } from "../src/security.js";
import { migrate } from "../src/migrate.js";
import { asAppDb, createShimDb, durableObjectExecutor, type SqlExecutor } from "../src/sqlite-shim.js";
import type { MiniApp } from "../src/mini-fastify.js";
import type { Role } from "../../app/src/records.js";
import { loadAiConfig, type AiDeps } from "../../app/src/ai.js";
import type { AuthConfig } from "../../app/src/oidc.js";
import { loadSamConfig, type SamDeps } from "../../app/src/sam.js";
import type { GovwinDeps } from "../../app/src/govwin.js";
import type { Mailer, WelcomeAssets } from "../../app/src/welcome-email.js";
import type { EmbeddedManual } from "../../app/src/manual.js";
import { MANUAL } from "../src/generated/manual.js";
import { betterSqliteExecutor, fakeDurableObjectStorage } from "./node-sqlite.js";

export type App = MiniApp;
export const PW = "test-only-passphrase-" + Math.random().toString(36).slice(2);
export const ADMIN = "admin@example.com";

/** WORKER_TEST_EXECUTOR=do runs every test through the fake Durable Object storage instead of plain better-sqlite3. */
export function openTestDb(kind = process.env.WORKER_TEST_EXECUTOR || "direct"): DB {
  const executor: SqlExecutor = kind === "do" ? durableObjectExecutor(fakeDurableObjectStorage()) : betterSqliteExecutor();
  const db = asAppDb(createShimDb(executor));
  migrate(db);
  return db;
}

/** Tests never reach the network or read a real key: AI, SAM.gov and GovWin are off and fetch throws unless a test injects its own. */
export const noNetwork = (async () => { throw new Error("network disabled in tests"); }) as typeof fetch;

export async function setup(overrides: Partial<Config> = {}, db = openTestDb(), extra: { ai?: Partial<AiDeps>; auth?: Partial<AuthConfig>; fetch?: typeof fetch; sam?: Partial<SamDeps>; govwin?: Partial<GovwinDeps>; mailer?: Mailer; loadAssets?: () => WelcomeAssets | Promise<WelcomeAssets> | undefined; loadManual?: () => EmbeddedManual | undefined; waitUntil?: (p: Promise<unknown>) => void } = {}): Promise<{ app: App; db: DB }> {
  const config = loadConfig({}, { logLevel: "silent", loginRateLimit: 1000, ...overrides });
  await seedDatabase(db, { adminEmail: ADMIN, adminPassword: PW });
  // Auth settings never come from the test runner's environment: no SSO, no MFA key, unless a test passes them.
  const auth: AuthConfig = { mfaKey: null, ssoRequired: false, oidc: null, oidcProblem: "", ...extra.auth };
  const app = await buildApp(config, db, { ai: { config: loadAiConfig({}), apiKey: () => undefined, fetch: noNetwork, ...extra.ai }, auth, fetch: extra.fetch ?? noNetwork,
    sam: { config: loadSamConfig({}), apiKey: () => undefined, fetch: noNetwork, ...extra.sam }, govwin: { credentials: () => ({}), ...extra.govwin },
    mailer: extra.mailer, loadAssets: extra.loadAssets,
    loadManual: extra.loadManual ?? (() => MANUAL), waitUntil: extra.waitUntil });
  return { app, db };
}

export async function addUser(db: DB, email: string, role: Role, password = PW) {
  const hash = await hashPassword(password);
  return Number(db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").run(email, email.split("@")[0], role, hash).lastInsertRowid);
}

const cookiesFrom = (res: { headers: Record<string, any> }) => {
  const raw = res.headers["set-cookie"];
  const list: string[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Object.fromEntries(list.map(c => c.split(";")[0].split("=")).map(([k, ...v]) => [k, v.join("=")]));
};

export async function tryLogin(app: App, email: string, password: string) {
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const token = pre.json().csrfToken;
  return app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password }, headers: { "x-csrf-token": token }, cookies: { iqsig_csrf: token } });
}

export interface Client { sid: string; get(url: string): ReturnType<App["inject"]>; send(method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown): ReturnType<App["inject"]> }

/** Like the browser, the client answers a "step_up_required" 403 with the password and repeats the request. `stepUp: false` returns the raw 403. */
export async function login(app: App, email: string, password = PW, opts: { stepUp?: boolean } = {}): Promise<Client> {
  const res = await tryLogin(app, email, password);
  if (res.statusCode !== 200) throw new Error(`login failed for ${email}: ${res.statusCode} ${res.body}`);
  const sid = cookiesFrom(res).iqsig_sid;
  const csrf = res.json().csrfToken;
  const cookies = { iqsig_sid: sid };
  type Req = Parameters<typeof app.inject>[0];
  const call = async (req: Req) => {
    const res = await app.inject(req as any);
    if (opts.stepUp === false || res.statusCode !== 403 || !res.body.includes('"step_up_required"')) return res;
    const up = await app.inject({ method: "POST", url: "/api/account/step-up", payload: { password }, cookies, headers: { "x-csrf-token": csrf } });
    return up.statusCode === 200 ? app.inject(req as any) : res;
  };
  return {
    sid,
    get: url => call({ method: "GET", url, cookies }),
    send: (method, url, payload) => call({ method, url, payload: payload as any, cookies, headers: { "x-csrf-token": csrf } })
  } as Client;
}

export const activity = (db: DB) => db.prepare("SELECT * FROM activity_log ORDER BY id").all() as any[];
