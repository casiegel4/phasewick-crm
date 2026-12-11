// LOCKDOWN_ALLOW_EMAILS sign-in lock: off unless set; when set, only listed emails can sign in (password, MFA, SSO)
// and existing sessions of anyone else end. Port of app/test/lockdown-allow-emails.test.ts on the Worker HTTP layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { ADMIN, PW, addUser, login, setup as baseSetup, tryLogin } from "./helpers.js";
import { totpAt, totpStep } from "../../app/src/totp.js";
import { loadConfig } from "../src/config.js";
import { lockdownBlocks, parseLockdownAllowEmails } from "../../app/src/qa-accounts.js";
import type { AuthConfig, OidcConfig } from "../../app/src/oidc.js";
import type { Config } from "../src/config.js";

const setup = (o: Partial<Config> = {}, extra: { auth?: Partial<AuthConfig>; fetch?: typeof fetch } = {}) => baseSetup(o, undefined, extra);
type App = Awaited<ReturnType<typeof setup>>["app"];
type DBT = Awaited<ReturnType<typeof setup>>["db"];

const setCookies = (res: { headers: Record<string, any> }) => {
  const raw = res.headers["set-cookie"];
  const list: string[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Object.fromEntries(list.map(c => c.split(";")[0]).map(c => [c.slice(0, c.indexOf("=")), decodeURIComponent(c.slice(c.indexOf("=") + 1))]));
};
const sessionsOf = (db: DBT, email: string) => (db.prepare("SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE lower(u.email) = ?").get(email.toLowerCase()) as any).n as number;
const allowCode = (db: DBT, email: string) => db.prepare("UPDATE users SET mfa_last_step = ? WHERE email = ?").run(totpStep() - 5, email);

async function startLogin(app: App, email: string, password = PW) {
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const csrf = pre.json().csrfToken;
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password }, headers: { "x-csrf-token": csrf }, cookies: { iqsig_csrf: csrf } });
  const mfa = setCookies(res).iqsig_mfa || "";
  const step = (url: string, payload: unknown = {}) => app.inject({ method: "POST", url, payload: payload as any, headers: { "x-csrf-token": csrf }, cookies: { iqsig_csrf: csrf, iqsig_mfa: mfa } });
  return { res, csrf, mfa, step };
}

test("LOCKDOWN_ALLOW_EMAILS parsing: comma list, trimmed, lower-cased; unset or empty means off", () => {
  assert.deepEqual(parseLockdownAllowEmails(" A@Example.com , b@example.com,,"), ["a@example.com", "b@example.com"]);
  assert.equal(loadConfig({}).lockdownAllowEmails.length, 0);
  assert.equal(loadConfig({ LOCKDOWN_ALLOW_EMAILS: "  " }).lockdownAllowEmails.length, 0);
  assert.deepEqual(loadConfig({ LOCKDOWN_ALLOW_EMAILS: "Owner@Example.com" }).lockdownAllowEmails, ["owner@example.com"]);
  assert.equal(lockdownBlocks({}, "anyone@example.com"), false);
  assert.equal(lockdownBlocks({ lockdownAllowEmails: [] }, "anyone@example.com"), false);
  assert.equal(lockdownBlocks({ lockdownAllowEmails: ["a@example.com"] }, " A@EXAMPLE.COM "), false);
  assert.equal(lockdownBlocks({ lockdownAllowEmails: ["a@example.com"] }, "b@example.com"), true);
});

test("lockdown unset: every active user signs in as before", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 200);
  const ed = await login(app, "ed@example.com");
  assert.equal((await ed.get("/api/auth/me")).statusCode, 200);
});

test("lockdown unset (empty list): no change", async () => {
  const { app, db } = await setup({ lockdownAllowEmails: [] });
  await addUser(db, "ed@example.com", "Editor");
  assert.equal((await tryLogin(app, "ed@example.com", PW)).statusCode, 200);
});

test("lockdown set: a listed user signs in; a non-listed user gets the same generic 401 as a wrong password", async () => {
  const { app, db } = await setup({ lockdownAllowEmails: [ADMIN] });
  await addUser(db, "ed@example.com", "Editor");
  const ok = await tryLogin(app, ADMIN, PW);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.ok(setCookies(ok).iqsig_sid);
  const blocked = await tryLogin(app, "ed@example.com", PW);
  const wrong = await tryLogin(app, ADMIN, "not-the-password");
  assert.equal(blocked.statusCode, 401);
  assert.deepEqual(blocked.json(), wrong.json(), "same generic message, no lockdown hint");
  assert.equal(setCookies(blocked).iqsig_sid, undefined);
  assert.equal(sessionsOf(db, "ed@example.com"), 0);
});

test("lockdown matching is case-insensitive on both the list and the sign-in email", async () => {
  const { app, db } = await setup({ lockdownAllowEmails: parseLockdownAllowEmails(" ADMIN@Example.COM , Mixed@Example.com ") });
  await addUser(db, "Mixed@Example.com", "Editor");
  await addUser(db, "ed@example.com", "Editor");
  assert.equal((await tryLogin(app, ADMIN.toUpperCase(), PW)).statusCode, 200);
  assert.equal((await tryLogin(app, "mixed@example.com", PW)).statusCode, 200);
  assert.equal((await tryLogin(app, "ED@example.com", PW)).statusCode, 401);
});

test("lockdown set: an existing session for a non-listed user is deleted and treated as signed out; a listed user's session stays", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const admin = await login(app, ADMIN);
  const ed = await login(app, "ed@example.com");
  assert.equal((await ed.get("/api/auth/me")).statusCode, 200);
  assert.equal(sessionsOf(db, "ed@example.com"), 1);
  // Same database, app rebuilt with the lockdown on (as after a deploy that sets the Worker var).
  const { buildApp } = await import("../src/app.js");
  const locked = await buildApp(loadConfig({}, { dbFile: ":memory:", logLevel: "silent", lockdownAllowEmails: [ADMIN] }), db);
  assert.equal((await locked.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: ed.sid } })).statusCode, 401);
  assert.equal(sessionsOf(db, "ed@example.com"), 0, "the blocked session row is deleted");
  assert.equal((await locked.inject({ method: "GET", url: "/api/bootstrap", cookies: { iqsig_sid: ed.sid } })).statusCode, 401);
  assert.equal((await locked.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: admin.sid } })).statusCode, 200);
});

test("lockdown set: MFA. A non-listed user is refused at the password step; a challenge started before the lockdown cannot finish", async () => {
  // MFA enrolled while the lockdown is off.
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const c = await login(app, "ed@example.com");
  const s = await c.send("POST", "/api/account/mfa/setup");
  const { secret } = s.json();
  assert.equal((await c.send("POST", "/api/account/mfa/confirm", { code: totpAt(secret) })).statusCode, 200);
  allowCode(db, "ed@example.com");
  const pending = await startLogin(app, "ed@example.com");
  assert.deepEqual(pending.res.json(), { mfaRequired: true });

  const { buildApp } = await import("../src/app.js");
  const locked = await buildApp(loadConfig({}, { dbFile: ":memory:", logLevel: "silent", lockdownAllowEmails: [ADMIN] }), db);
  // Password step under lockdown: refused like a deactivated account, no challenge.
  const first = await startLogin(locked, "ed@example.com");
  assert.equal(first.res.statusCode, 401);
  assert.equal(first.mfa, "");
  // Challenge issued before the lockdown: the code step is refused and issues no session.
  const done = await locked.inject({ method: "POST", url: "/api/auth/mfa/verify", payload: { code: totpAt(secret) }, headers: { "x-csrf-token": pending.csrf }, cookies: { iqsig_csrf: pending.csrf, iqsig_mfa: pending.mfa } });
  assert.equal(done.statusCode, 401, done.body);
  assert.equal(setCookies(done).iqsig_sid, undefined);
  // ed's earlier session from turning MFA on still exists as a row, but the lockdown ends it on its next use.
  assert.equal((await locked.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid } })).statusCode, 401);
  assert.equal(sessionsOf(db, "ed@example.com"), 0);
});

test("lockdown set: a listed MFA user still completes the code step", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN);
  const s = await c.send("POST", "/api/account/mfa/setup");
  const { secret } = s.json();
  assert.equal((await c.send("POST", "/api/account/mfa/confirm", { code: totpAt(secret) })).statusCode, 200);
  allowCode(db, ADMIN);
  const { buildApp } = await import("../src/app.js");
  const locked = await buildApp(loadConfig({}, { dbFile: ":memory:", logLevel: "silent", lockdownAllowEmails: [ADMIN.toUpperCase()] }), db);
  const st = await startLogin(locked, ADMIN);
  assert.deepEqual(st.res.json(), { mfaRequired: true });
  const done = await st.step("/api/auth/mfa/verify", { code: totpAt(secret) });
  assert.equal(done.statusCode, 200, done.body);
  assert.ok(setCookies(done).iqsig_sid);
});

test("lockdown set: required-MFA setup during sign-in cannot finish for a non-listed user", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('require_mfa', '1')").run();
  const pending = await startLogin(app, "ed@example.com");
  assert.deepEqual(pending.res.json(), { mfaSetupRequired: true });
  const setupRes = await pending.step("/api/auth/mfa/setup");
  const { buildApp } = await import("../src/app.js");
  const locked = await buildApp(loadConfig({}, { dbFile: ":memory:", logLevel: "silent", lockdownAllowEmails: [ADMIN] }), db);
  const done = await locked.inject({ method: "POST", url: "/api/auth/mfa/setup/confirm", payload: { code: totpAt(setupRes.json().secret) }, headers: { "x-csrf-token": pending.csrf }, cookies: { iqsig_csrf: pending.csrf, iqsig_mfa: pending.mfa } });
  assert.equal(done.statusCode, 401, done.body);
  assert.equal(sessionsOf(db, "ed@example.com"), 0);
});

// ---------- SSO ----------
const ISSUER = "https://idp.example.com/tenant";
const OIDC: OidcConfig = {
  issuer: ISSUER, clientId: "crm-client", clientSecret: "test-only-client-secret", redirectUri: "https://crm.example.com/api/auth/sso/callback",
  scopes: "openid email profile", label: "Example ID", allowedDomains: ["example.com"], jit: true, defaultRole: "Viewer",
  emailClaim: "email", roleClaim: "", roleMap: {}, tokenAuth: "client_secret_post", requireMfaClaim: false
};
function fakeProvider() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const state = { claims: {} as Record<string, unknown>, nonce: "", key: privateKey };
  const sign = (claims: Record<string, unknown>) => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const head = enc({ alg: "RS256", kid: "k1", typ: "JWT" }), body = enc(claims);
    return `${head}.${body}.${crypto.sign("sha256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
  };
  const fetchFn = (async (input: any) => {
    const url = String(input);
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (url === `${ISSUER}/.well-known/openid-configuration`) return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys` });
    if (url === `${ISSUER}/keys`) return json({ keys: [jwk] });
    if (url === `${ISSUER}/token`) {
      const t = Math.floor(Date.now() / 1000);
      return json({ id_token: sign({ iss: ISSUER, aud: OIDC.clientId, sub: "user-123", email: "jo@example.com", name: "Jo Doe", iat: t, exp: t + 300, nonce: state.nonce, ...state.claims }), access_token: "x" });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { fetchFn, state };
}
async function ssoSetup(overrides: Partial<Config> = {}) {
  const p = fakeProvider();
  const { app, db } = await setup({ cookieSecure: true, ...overrides }, { auth: { oidc: OIDC }, fetch: p.fetchFn });
  const signIn = async () => {
    const start = await app.inject({ method: "GET", url: "/api/auth/sso/start" });
    assert.equal(start.statusCode, 302, start.body);
    const loc = new URL(String(start.headers.location));
    p.state.nonce = loc.searchParams.get("nonce")!;
    const st = loc.searchParams.get("state")!;
    return app.inject({ method: "GET", url: `/api/auth/sso/callback?code=abc&state=${encodeURIComponent(st)}`, cookies: { iqsig_sso: setCookies(start).iqsig_sso } });
  };
  return { app, db, p, signIn };
}
const ssoError = (res: any) => /sso_error=([\w-]+)/.exec(res.body)?.[1] || null;

test("lockdown unset: SSO signs in as before", async () => {
  const { signIn } = await ssoSetup();
  assert.ok(setCookies(await signIn()).iqsig_sid);
});

test("lockdown set: SSO refuses a non-listed email exactly like a deactivated account, creates no user and no session", async () => {
  const { db, signIn } = await ssoSetup({ lockdownAllowEmails: [ADMIN] });
  const res = await signIn();
  assert.equal(ssoError(res), "inactive");
  assert.equal(setCookies(res).iqsig_sid, undefined);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM users WHERE email = ?").get("jo@example.com") as any).n, 0, "no just-in-time account");
  assert.equal(sessionsOf(db, "jo@example.com"), 0);
  // Existing non-listed user: same refusal.
  await addUser(db, "jo@example.com", "Viewer");
  assert.equal(ssoError(await signIn()), "inactive");
  assert.equal(sessionsOf(db, "jo@example.com"), 0);
});

test("lockdown set: SSO lets a listed email in (case-insensitive)", async () => {
  const { signIn } = await ssoSetup({ lockdownAllowEmails: ["JO@example.com"] });
  assert.ok(setCookies(await signIn()).iqsig_sid);
});
