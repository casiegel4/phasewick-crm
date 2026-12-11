// MFA (authenticator app + recovery codes), required MFA, self-service password change, Admin security settings and
// OIDC single sign-on against a mocked provider. Port of app/test/mfa-sso.test.ts on the Worker HTTP layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { ADMIN, PW, activity, addUser, login, setup as baseSetup, tryLogin } from "./helpers.js";
import { base32Decode, base32Encode, hotp, totpAt, totpStep, verifyTotp, generateRecoveryCodes, normalizeRecoveryCode, otpauthUri } from "../../app/src/totp.js";
import { qrMatrix, qrDataUri } from "../../app/src/qr.js";
import { open, parseKey, seal } from "../../app/src/secret-box.js";
import { loadAuthConfig, identityFrom, type AuthConfig, type OidcConfig } from "../../app/src/oidc.js";
import { applyOwnerEmail } from "../../app/src/owner.js";
import type { Config } from "../src/config.js";

const setup = (o: Partial<Config> = {}, extra: { auth?: Partial<AuthConfig>; fetch?: typeof fetch } = {}) => baseSetup(o, undefined, extra);
type App = Awaited<ReturnType<typeof setup>>["app"];
type DBT = Awaited<ReturnType<typeof setup>>["db"];

const setCookies = (res: { headers: Record<string, any> }) => {
  const raw = res.headers["set-cookie"];
  const list: string[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Object.fromEntries(list.map(c => c.split(";")[0]).map(c => [c.slice(0, c.indexOf("=")), decodeURIComponent(c.slice(c.indexOf("=") + 1))]));
};

/** Password step of a sign-in, keeping the pre-sign-in token and the challenge cookie for the second step. */
async function startLogin(app: App, email: string, password = PW) {
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const csrf = pre.json().csrfToken;
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password }, headers: { "x-csrf-token": csrf }, cookies: { iqsig_csrf: csrf } });
  const mfa = setCookies(res).iqsig_mfa || "";
  const step = (url: string, payload: unknown = {}) => app.inject({ method: "POST", url, payload: payload as any, headers: { "x-csrf-token": csrf }, cookies: { iqsig_csrf: csrf, iqsig_mfa: mfa } });
  return { res, csrf, mfa, step };
}
const sessionFrom = (app: App, res: any) => {
  const sid = setCookies(res).iqsig_sid, csrf = res.json().csrfToken;
  return {
    sid,
    get: (url: string) => app.inject({ method: "GET", url, cookies: { iqsig_sid: sid } }),
    send: (method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => app.inject({ method, url, payload: payload as any, cookies: { iqsig_sid: sid }, headers: { "x-csrf-token": csrf } })
  };
};
/** Lets a test use the current code again: the replay guard only accepts steps after the last one used. */
const allowCode = (db: DBT, email: string) => db.prepare("UPDATE users SET mfa_last_step = ? WHERE email = ?").run(totpStep() - 5, email);

/** Signs in with a password session and turns MFA on; returns the secret and recovery codes. */
async function enroll(app: App, db: DBT, email: string, password = PW) {
  const c = await login(app, email, password);
  const s = await c.send("POST", "/api/account/mfa/setup");
  assert.equal(s.statusCode, 200, s.body);
  const { secret } = s.json();
  const ok = await c.send("POST", "/api/account/mfa/confirm", { code: totpAt(secret) });
  assert.equal(ok.statusCode, 200, ok.body);
  allowCode(db, email);
  return { c, secret, codes: ok.json().recoveryCodes as string[] };
}

// ---------- building blocks ----------
test("TOTP matches the RFC 6238 SHA-1 test vectors and base32 round-trips", () => {
  const key = Buffer.from("12345678901234567890");
  assert.equal(hotp(key, Math.floor(59 / 30), 8), "94287082");
  assert.equal(hotp(key, Math.floor(1111111109 / 30), 8), "07081804");
  assert.equal(hotp(key, Math.floor(20000000000 / 30), 8), "65353130");
  const b32 = base32Encode(key);
  assert.equal(b32, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.deepEqual(base32Decode(b32.toLowerCase()), key);
  assert.equal(base32Decode("not base32!"), null);
});

test("verifyTotp accepts one step of drift, refuses older steps, replays and malformed input", () => {
  const secret = base32Encode(crypto.randomBytes(20)), now = Date.now(), step = totpStep(now);
  assert.equal(verifyTotp(secret, totpAt(secret, now), null, now), step);
  assert.equal(verifyTotp(secret, totpAt(secret, now - 30000), null, now), step - 1);
  assert.equal(verifyTotp(secret, totpAt(secret, now + 30000), null, now), step + 1);
  assert.equal(verifyTotp(secret, totpAt(secret, now - 90000), null, now), null);
  assert.equal(verifyTotp(secret, totpAt(secret, now), step, now), null, "replay of the same step");
  assert.equal(verifyTotp(secret, totpAt(secret, now).replace(/^(\d{3})/, "$1 "), null, now), step, "spaces are ignored");
  for (const bad of ["", "12345", "1234567", "abcdef", null, undefined, {}]) assert.equal(verifyTotp(secret, bad as any, null, now), null);
});

test("recovery codes are 10 distinct 12-character codes; otpauth URI names the app and account", () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) { assert.match(c, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/); assert.equal(normalizeRecoveryCode(c.toUpperCase().replace(/-/g, " ")), c.replace(/-/g, "")); }
  const uri = otpauthUri("Phasewick", "a@example.com", "JBSWY3DPEHPK3PXP");
  assert.equal(uri, "otpauth://totp/Phasewick%3Aa%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Phasewick&algorithm=SHA1&digits=6&period=30");
});

test("QR encoder picks the smallest version and draws the three finder patterns", () => {
  assert.equal(qrMatrix("hi").length, 21);
  const m = qrMatrix(otpauthUri("Phasewick", "someone.long.name@example.com", base32Encode(crypto.randomBytes(20))));
  const n = m.length;
  assert.ok(n >= 41 && n <= 57, `version 6 to 10 for an otpauth URI, got size ${n}`);
  for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    for (let i = 0; i < 7; i++) { assert.equal(m[y][x + i], true); assert.equal(m[y + 6][x + i], true); assert.equal(m[y + i][x], true); }
    assert.equal(m[y + 1][x + 1], false);
    assert.equal(m[y + 3][x + 3], true);
  }
  assert.match(qrDataUri("hi"), /^data:image\/svg\+xml;base64,/);
  assert.throws(() => qrMatrix("x".repeat(3000)));
});

test("secret box seals with AES-GCM, refuses a wrong key, and keeps plain mode readable", () => {
  const key = crypto.randomBytes(32), other = crypto.randomBytes(32);
  const s = seal("SECRET", key);
  assert.match(s, /^enc1:/);
  assert.ok(!s.includes("SECRET"));
  assert.equal(open(s, key), "SECRET");
  assert.equal(open(s, other), null);
  assert.equal(open(s, null), null);
  assert.equal(open(seal("SECRET", null), key), "SECRET");
  assert.equal(parseKey(key.toString("hex"))!.equals(key), true);
  assert.equal(parseKey(key.toString("base64"))!.equals(key), true);
  assert.equal(parseKey(""), null);
  assert.throws(() => parseKey("too-short"), /32 bytes/);
});

test("loadAuthConfig: SSO is off without settings, explains what is missing, and reads every option", () => {
  assert.equal(loadAuthConfig({}).oidc, null);
  assert.match(loadAuthConfig({ OIDC_ISSUER: "https://idp.example.com" }).oidcProblem, /OIDC_CLIENT_ID/);
  assert.match(loadAuthConfig({ OIDC_ISSUER: "http://idp.example.com", OIDC_CLIENT_ID: "a", OIDC_CLIENT_SECRET: "b" }, "https://crm.example.com").oidcProblem, /https/);
  const c = loadAuthConfig({
    OIDC_ISSUER: "https://login.example.com/tenant/v2.0/", OIDC_CLIENT_ID: "cid", OIDC_CLIENT_SECRET: "sec", OIDC_PROVIDER_NAME: "Microsoft",
    OIDC_ALLOWED_DOMAINS: "IQSig.com, example.org", OIDC_JIT_PROVISIONING: "true", OIDC_DEFAULT_ROLE: "Member", OIDC_ROLE_CLAIM: "roles",
    OIDC_ROLE_MAP: "CRM.Admin=Admin, CRM Editors=Editor", OIDC_EMAIL_CLAIM: "preferred_username", OIDC_REQUIRE_MFA_CLAIM: "1", SSO_REQUIRED: "1"
  }, "https://crm.example.com");
  assert.equal(c.ssoRequired, true);
  assert.deepEqual({ ...c.oidc!, clientSecret: "x" }, {
    issuer: "https://login.example.com/tenant/v2.0", clientId: "cid", clientSecret: "x", redirectUri: "https://crm.example.com/api/auth/sso/callback",
    scopes: "openid email profile", label: "Microsoft", allowedDomains: ["iqsig.com", "example.org"], jit: true, defaultRole: "Member",
    emailClaim: "preferred_username", roleClaim: "roles", roleMap: { "CRM.Admin": "Admin", "CRM Editors": "Editor" }, tokenAuth: "client_secret_post", requireMfaClaim: true
  });
  assert.match(loadAuthConfig({ OIDC_ISSUER: "https://i", OIDC_CLIENT_ID: "a", OIDC_CLIENT_SECRET: "b", OIDC_ROLE_MAP: "x=Boss" }, "https://c").oidcProblem, /OIDC_ROLE_MAP/);
});

// ---------- MFA on an account ----------
test("turning on MFA: QR and secret, confirm with a code, ten recovery codes shown once, logged", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN);
  const s = await c.send("POST", "/api/account/mfa/setup");
  assert.equal(s.statusCode, 200);
  const { secret, otpauthUri: uri, qr } = s.json();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.match(uri, /^otpauth:\/\/totp\/Phasewick%3Aadmin%40example\.com\?secret=/);
  assert.match(qr, /^data:image\/svg\+xml;base64,/);
  assert.equal((await c.send("POST", "/api/account/mfa/confirm", { code: "000000" })).statusCode, 400);
  const ok = await c.send("POST", "/api/account/mfa/confirm", { code: totpAt(secret) });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().recoveryCodes.length, 10);
  const row = db.prepare("SELECT mfa_secret, mfa_pending_secret FROM users WHERE email = ?").get(ADMIN) as any;
  assert.equal(row.mfa_pending_secret, null);
  assert.equal(row.mfa_secret, `plain:${secret}`);
  const hashes = (db.prepare("SELECT code_hash FROM mfa_recovery_codes").all() as any[]).map(r => r.code_hash);
  assert.equal(hashes.length, 10);
  assert.ok(!JSON.stringify(hashes).includes(ok.json().recoveryCodes[0].replace(/-/g, "")), "only hashes are stored");
  const sec = (await c.get("/api/account/security")).json();
  assert.deepEqual(sec.mfa, { enabled: true, enabledAt: sec.mfa.enabledAt, recoveryCodesLeft: 10, required: false });
  assert.equal(sec.signedInWith, "mfa");
  assert.ok(activity(db).some(r => r.action === "mfa_enroll" && r.user_email === ADMIN));
  assert.equal((await c.send("POST", "/api/account/mfa/setup")).statusCode, 409);
});

test("with MFA on, the password alone gives no session; the code completes sign-in", async () => {
  const { app, db } = await setup();
  const { secret } = await enroll(app, db, ADMIN);
  const s = await startLogin(app, ADMIN);
  assert.equal(s.res.statusCode, 200);
  assert.deepEqual(s.res.json(), { mfaRequired: true });
  assert.equal(setCookies(s.res).iqsig_sid, undefined);
  assert.ok(s.mfa);
  assert.match(String(s.res.headers["set-cookie"]), /iqsig_mfa=[^;]+;.*HttpOnly.*SameSite=Strict/);
  // Without the challenge cookie there is nothing to verify.
  const noCookie = await app.inject({ method: "POST", url: "/api/auth/mfa/verify", payload: { code: totpAt(secret) }, headers: { "x-csrf-token": s.csrf }, cookies: { iqsig_csrf: s.csrf } });
  assert.equal(noCookie.statusCode, 401);
  const ok = await s.step("/api/auth/mfa/verify", { code: totpAt(secret) });
  assert.equal(ok.statusCode, 200, ok.body);
  const c = sessionFrom(app, ok);
  assert.equal((await c.get("/api/auth/me")).json().user.email, ADMIN);
  const login = activity(db).filter(r => r.action === "login").pop();
  assert.equal(login.summary, "Signed in with MFA");
  assert.equal(JSON.parse(login.changes).method, "mfa");
  // The challenge is single use.
  assert.equal((await s.step("/api/auth/mfa/verify", { code: totpAt(secret) })).statusCode, 401);
});

test("a code cannot be used twice (replay guard)", async () => {
  const { app, db } = await setup();
  const { secret } = await enroll(app, db, ADMIN);
  const code = totpAt(secret);
  assert.equal((await (await startLogin(app, ADMIN)).step("/api/auth/mfa/verify", { code })).statusCode, 200);
  const again = await (await startLogin(app, ADMIN)).step("/api/auth/mfa/verify", { code });
  assert.equal(again.statusCode, 401);
});

test("wrong codes: five per challenge, and they count toward the account lockout", async () => {
  const { app, db } = await setup();
  const { secret } = await enroll(app, db, ADMIN);
  const s = await startLogin(app, ADMIN);
  for (let i = 1; i <= 4; i++) {
    const r = await s.step("/api/auth/mfa/verify", { code: "000000" });
    assert.equal(r.statusCode, 401);
    assert.equal(r.json().attemptsLeft, 5 - i);
  }
  const fifth = await s.step("/api/auth/mfa/verify", { code: "000000" });
  assert.equal(fifth.json().code, "challenge_expired");
  // The fifth wrong code reached the lockout threshold, so even the right password and code are refused now.
  const locked = await startLogin(app, ADMIN);
  assert.equal(locked.res.statusCode, 423);
  const log = activity(db);
  assert.equal(log.filter(r => r.summary === "Failed sign-in: wrong MFA code").length, 5);
  assert.ok(log.some(r => r.action === "lockout"));
  db.prepare("UPDATE users SET locked_until = ? WHERE email = ?").run(Date.now() - 1, ADMIN);
  allowCode(db, ADMIN);
  const s2 = await startLogin(app, ADMIN);
  assert.equal((await s2.step("/api/auth/mfa/verify", { code: totpAt(secret) })).statusCode, 200);
  assert.equal((db.prepare("SELECT failed_attempts FROM users WHERE email = ?").get(ADMIN) as any).failed_attempts, 0);
});

test("a correct password does not reset the counter of wrong MFA codes", async () => {
  const { app, db } = await setup();
  await enroll(app, db, ADMIN);
  for (let i = 0; i < 5; i++) {
    const s = await startLogin(app, ADMIN);
    assert.equal(s.res.statusCode, 200);
    await s.step("/api/auth/mfa/verify", { code: "000000" });
  }
  assert.equal((await startLogin(app, ADMIN)).res.statusCode, 423);
});

test("recovery codes sign in once each and are logged with the count left", async () => {
  const { app, db } = await setup();
  const { codes } = await enroll(app, db, ADMIN);
  const s = await startLogin(app, ADMIN);
  const ok = await s.step("/api/auth/mfa/verify", { code: codes[0].toUpperCase() });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().recoveryCodesLeft, 9);
  assert.equal((await (await startLogin(app, ADMIN)).step("/api/auth/mfa/verify", { code: codes[0] })).statusCode, 401);
  assert.ok(activity(db).some(r => r.action === "mfa_recovery_used" && /9 codes left/.test(r.summary)));
});

test("new recovery codes need a current code and replace the old ones", async () => {
  const { app, db } = await setup();
  const { c, secret, codes } = await enroll(app, db, ADMIN);
  assert.equal((await c.send("POST", "/api/account/mfa/recovery-codes", { code: "000000" })).statusCode, 400);
  const r = await c.send("POST", "/api/account/mfa/recovery-codes", { code: totpAt(secret) });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().recoveryCodes.length, 10);
  assert.equal((await (await startLogin(app, ADMIN)).step("/api/auth/mfa/verify", { code: codes[1] })).statusCode, 401, "old code stopped working");
  assert.equal((await (await startLogin(app, ADMIN)).step("/api/auth/mfa/verify", { code: r.json().recoveryCodes[1] })).statusCode, 200);
  assert.ok(activity(db).some(r => r.action === "mfa_recovery_regen"));
});

test("turning MFA off needs the password and a code", async () => {
  const { app, db } = await setup();
  const { c, secret } = await enroll(app, db, ADMIN);
  assert.equal((await c.send("POST", "/api/account/mfa/disable", { password: "wrong-wrong-wrong", code: totpAt(secret) })).json().fields.password !== undefined, true);
  assert.equal((await c.send("POST", "/api/account/mfa/disable", { password: PW, code: "000000" })).json().fields.code !== undefined, true);
  const off = await c.send("POST", "/api/account/mfa/disable", { password: PW, code: totpAt(secret) });
  assert.equal(off.statusCode, 200);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM mfa_recovery_codes").get() as any).n, 0);
  assert.equal((await tryLogin(app, ADMIN, PW)).json().csrfToken !== undefined, true, "password alone works again");
  assert.ok(activity(db).some(r => r.action === "mfa_disable"));
});

test("MFA secrets are encrypted at rest when MFA_ENCRYPTION_KEY is set", async () => {
  const key = crypto.randomBytes(32);
  const { app, db } = await setup({}, { auth: { mfaKey: key } });
  const { secret } = await enroll(app, db, ADMIN);
  const stored = (db.prepare("SELECT mfa_secret FROM users WHERE email = ?").get(ADMIN) as any).mfa_secret;
  assert.match(stored, /^enc1:/);
  assert.ok(!stored.includes(secret));
  assert.equal(open(stored, key), secret);
  assert.equal((await (await startLogin(app, ADMIN)).step("/api/auth/mfa/verify", { code: totpAt(secret) })).statusCode, 200);
});

test("a plain secret stored before the key was set still works and is sealed on next use", async () => {
  const { app, db } = await setup();
  const { secret } = await enroll(app, db, ADMIN);
  const key = crypto.randomBytes(32);
  const { app: app2 } = await baseSetupOn(db, { mfaKey: key });
  assert.equal((await (await startLogin(app2, ADMIN)).step("/api/auth/mfa/verify", { code: totpAt(secret) })).statusCode, 200);
  assert.match((db.prepare("SELECT mfa_secret FROM users WHERE email = ?").get(ADMIN) as any).mfa_secret, /^enc1:/);
  void app;
});

test("backups never include MFA secrets or recovery code hashes", async () => {
  const { app, db } = await setup();
  const { c, secret } = await enroll(app, db, ADMIN);
  const res = await c.get("/api/backup/export");
  assert.equal(res.statusCode, 200);
  assert.ok(!res.body.includes(secret));
  const b = res.json();
  assert.equal(b.tables.mfa_recovery_codes, undefined);
  assert.equal(b.tables.auth_challenges, undefined);
  assert.ok(b.tables.users.every((u: any) => !("mfa_secret" in u)));
});

// ---------- required MFA (Admin setting) ----------
test("Require MFA: the Admin must have MFA first; then password-only sessions end and sign-in asks for setup", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const edBefore = await login(app, "ed@example.com");
  const plainAdmin = await login(app, ADMIN);
  assert.equal((await plainAdmin.send("PUT", "/api/security", { requireMfa: true })).statusCode, 400);
  const { c } = await enroll(app, db, ADMIN);
  const on = await c.send("PUT", "/api/security", { requireMfa: true });
  assert.equal(on.statusCode, 200, on.body);
  assert.ok(on.json().sessionsRevoked >= 2);
  assert.equal((await edBefore.get("/api/auth/me")).statusCode, 401, "password-only session ended");
  assert.equal((await c.get("/api/auth/me")).statusCode, 200, "the Admin's own session stays");
  assert.equal((await c.get("/api/security")).json().requireMfa, true);
  assert.ok(activity(db).some(r => r.action === "security_edit" && /Required MFA/.test(r.summary)));

  const s = await startLogin(app, "ed@example.com");
  assert.deepEqual(s.res.json(), { mfaSetupRequired: true });
  assert.equal((await s.step("/api/auth/mfa/verify", { code: "123456" })).statusCode, 401, "an enroll challenge is not a code challenge");
  const setupRes = await s.step("/api/auth/mfa/setup");
  assert.equal(setupRes.statusCode, 200);
  const again = await s.step("/api/auth/mfa/setup");
  assert.equal(again.json().secret, setupRes.json().secret, "the same secret until confirmed");
  assert.equal((await s.step("/api/auth/mfa/setup/confirm", { code: "000000" })).statusCode, 400);
  const done = await s.step("/api/auth/mfa/setup/confirm", { code: totpAt(setupRes.json().secret) });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().recoveryCodes.length, 10);
  const ed = sessionFrom(app, done);
  assert.equal((await ed.get("/api/auth/me")).json().user.email, "ed@example.com");
  const sec = (await ed.get("/api/account/security")).json();
  assert.equal(sec.mfa.required, true);
  allowCode(db, "ed@example.com");
  assert.match((await ed.send("POST", "/api/account/mfa/disable", { password: PW, code: totpAt(setupRes.json().secret) })).json().error, /requires MFA/);
});

test("Admins can reset another user's MFA; it signs them out and is logged", async () => {
  const { app, db } = await setup();
  const id = await addUser(db, "ed@example.com", "Editor");
  const { c: ed } = await enroll(app, db, "ed@example.com");
  const admin = await login(app, ADMIN);
  const users = (await admin.get("/api/users")).json();
  assert.equal(users.find((u: any) => u.id === id).mfa, true);
  assert.equal(users.find((u: any) => u.email === ADMIN).mfa, false);
  assert.equal((await ed.send("POST", `/api/users/${id}/reset-mfa`)).statusCode, 403);
  assert.equal((await admin.send("POST", `/api/users/${id}/reset-mfa`)).statusCode, 200);
  assert.equal((await ed.get("/api/auth/me")).statusCode, 401);
  assert.equal((await admin.send("POST", `/api/users/${id}/reset-mfa`)).statusCode, 400);
  assert.ok((await tryLogin(app, "ed@example.com", PW)).json().csrfToken);
  assert.ok(activity(db).some(r => r.action === "mfa_reset" && r.entity_id === String(id)));
});

test("only Admins see and change the security settings", async () => {
  const { app, db } = await setup();
  await addUser(db, "mgr@example.com", "Manager");
  const m = await login(app, "mgr@example.com");
  assert.equal((await m.get("/api/security")).statusCode, 403);
  assert.equal((await m.send("PUT", "/api/security", { requireMfa: false })).statusCode, 403);
  const a = await login(app, ADMIN);
  const s = (await a.get("/api/security")).json();
  assert.deepEqual(s, { requireMfa: false, requireMfaLocked: false, mfaEncrypted: false, activeUsers: 2, usersWithMfa: 0, usersWithSso: 0, sso: { enabled: false, problem: null, required: false } });
  assert.equal((await a.send("PUT", "/api/security", { requireMfa: "yes" })).statusCode, 400);
});

// ---------- password change ----------
test("changing your own password: checks the current one, applies the rules, signs out other sessions", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN), other = await login(app, ADMIN);
  const wrong = await c.send("POST", "/api/account/password", { currentPassword: "nope-nope-nope", newPassword: "a-new-long-passphrase" });
  assert.equal(wrong.statusCode, 400);
  assert.ok(wrong.json().fields.currentPassword);
  assert.ok((await c.send("POST", "/api/account/password", { currentPassword: PW, newPassword: "short" })).json().fields.newPassword);
  assert.ok((await c.send("POST", "/api/account/password", { currentPassword: PW, newPassword: PW })).json().fields.newPassword);
  const ok = await c.send("POST", "/api/account/password", { currentPassword: PW, newPassword: "a-new-long-passphrase" });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().otherSessionsSignedOut, 1);
  assert.equal((await c.get("/api/auth/me")).statusCode, 200);
  assert.equal((await other.get("/api/auth/me")).statusCode, 401);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 401);
  assert.equal((await tryLogin(app, ADMIN, "a-new-long-passphrase")).statusCode, 200);
  const log = activity(db).find(r => r.action === "password_change");
  assert.match(log.summary, /Changed own password \(signed out 1 other session\)/);
  assert.ok(!JSON.stringify(activity(db)).includes("a-new-long-passphrase"));
});

test("Viewers, read-only elsewhere, can change their own password and set up MFA", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  assert.equal((await v.send("POST", "/api/partners", { name: "X" })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/account/mfa/setup")).statusCode, 200);
  assert.equal((await v.send("POST", "/api/account/password", { currentPassword: PW, newPassword: "viewer-new-passphrase" })).statusCode, 200);
  assert.equal((await v.send("PUT", "/api/security", { requireMfa: true })).statusCode, 403);
});

test("account routes need a session and a CSRF token", async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ method: "GET", url: "/api/account/security" })).statusCode, 401);
  const c = await login(app, ADMIN);
  const res = await app.inject({ method: "POST", url: "/api/account/password", payload: { currentPassword: PW, newPassword: "a-new-long-passphrase" }, cookies: { iqsig_sid: c.sid } });
  assert.equal(res.statusCode, 403);
});

// ---------- single sign-on ----------
const ISSUER = "https://idp.example.com/tenant";
const OIDC: OidcConfig = {
  issuer: ISSUER, clientId: "crm-client", clientSecret: "test-only-client-secret", redirectUri: "https://crm.example.com/api/auth/sso/callback",
  scopes: "openid email profile", label: "Example ID", allowedDomains: ["example.com"], jit: true, defaultRole: "Viewer",
  emailClaim: "email", roleClaim: "", roleMap: {}, tokenAuth: "client_secret_post", requireMfaClaim: false
};

/** A fake provider: discovery, keys and a token endpoint that signs whatever claims the test sets. */
function fakeProvider() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const state = { claims: {} as Record<string, unknown>, nonce: "", key: privateKey, kid: "k1", alg: "RS256", tokenCalls: [] as URLSearchParams[], status: 200 };
  const sign = (claims: Record<string, unknown>) => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const head = enc({ alg: state.alg, kid: state.kid, typ: "JWT" }), body = enc(claims);
    return `${head}.${body}.${crypto.sign("sha256", Buffer.from(`${head}.${body}`), state.key).toString("base64url")}`;
  };
  const fetchFn = (async (input: any, init?: any) => {
    const url = String(input);
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url === `${ISSUER}/.well-known/openid-configuration`) return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys` });
    if (url === `${ISSUER}/keys`) return json({ keys: [jwk] });
    if (url === `${ISSUER}/token`) {
      state.tokenCalls.push(new URLSearchParams(String(init?.body || "")));
      if (state.status !== 200) return json({ error: "invalid_grant" }, state.status);
      const t = Math.floor(Date.now() / 1000);
      return json({ id_token: sign({ iss: ISSUER, aud: OIDC.clientId, sub: "user-123", email: "jo@example.com", name: "Jo Doe", iat: t, exp: t + 300, nonce: state.nonce, ...state.claims }), access_token: "x" });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { fetchFn, state, sign };
}

async function ssoSetup(oidc: Partial<OidcConfig> = {}, auth: Partial<AuthConfig> = {}) {
  const p = fakeProvider();
  const { app, db } = await setup({ cookieSecure: true }, { auth: { oidc: { ...OIDC, ...oidc }, ...auth }, fetch: p.fetchFn });
  /** Runs start and callback; returns the callback response. */
  const signIn = async (opts: { tamperState?: boolean; noCookie?: boolean; query?: string } = {}) => {
    const start = await app.inject({ method: "GET", url: "/api/auth/sso/start" });
    assert.equal(start.statusCode, 302, start.body);
    const loc = new URL(String(start.headers.location));
    p.state.nonce = loc.searchParams.get("nonce")!;
    const st = loc.searchParams.get("state")!;
    const cookie = setCookies(start).iqsig_sso;
    const q = opts.query ?? `code=abc&state=${encodeURIComponent(opts.tamperState ? st + "x" : st)}`;
    return { start, loc, res: await app.inject({ method: "GET", url: `/api/auth/sso/callback?${q}`, cookies: opts.noCookie ? {} : { iqsig_sso: cookie } }) };
  };
  return { app, db, p, signIn };
}
const ssoError = (res: any) => /sso_error=([\w-]+)/.exec(res.body)?.[1] || null;

test("SSO start sends the browser to the provider with PKCE, state and nonce; the state cookie is Lax and scoped", async () => {
  const { signIn } = await ssoSetup();
  const { start, loc } = await signIn();
  assert.equal(loc.origin + loc.pathname, `${ISSUER}/authorize`);
  const q = Object.fromEntries(loc.searchParams);
  assert.equal(q.response_type, "code");
  assert.equal(q.client_id, "crm-client");
  assert.equal(q.redirect_uri, OIDC.redirectUri);
  assert.equal(q.code_challenge_method, "S256");
  assert.match(q.code_challenge, /^[\w-]{43}$/);
  assert.ok(q.state.length >= 40 && q.nonce.length >= 40);
  assert.match(String(start.headers["set-cookie"]), /iqsig_sso=.*Path=\/api\/auth\/sso.*HttpOnly.*Secure.*SameSite=Lax/i);
});

test("SSO callback: verifies the ID token, provisions the user just in time, and starts an SSO session", async () => {
  const { app, db, p, signIn } = await ssoSetup();
  const { res } = await signIn();
  assert.equal(res.statusCode, 200, res.body);
  assert.match(res.body, /http-equiv="refresh" content="0;url=\/"/);
  const sid = setCookies(res).iqsig_sid;
  assert.ok(sid);
  const me = (await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: sid } })).json();
  assert.equal(me.user.email, "jo@example.com");
  assert.equal(me.user.role, "Viewer");
  const u = db.prepare("SELECT * FROM users WHERE email = ?").get("jo@example.com") as any;
  assert.equal(u.sso_subject, "user-123");
  assert.equal(u.password_hash, "sso-only");
  assert.equal((await tryLogin(app, "jo@example.com", "sso-only")).statusCode, 401, "no password works for an SSO-only user");
  const call = p.state.tokenCalls[0];
  assert.equal(call.get("grant_type"), "authorization_code");
  assert.equal(call.get("code"), "abc");
  assert.match(call.get("code_verifier")!, /^[\w-]{64}$/);
  assert.equal(call.get("client_secret"), OIDC.clientSecret);
  const log = activity(db);
  assert.ok(log.some(r => r.action === "sso_provision" && /as Viewer/.test(r.summary)));
  assert.ok(log.some(r => r.action === "login" && r.summary === "Signed in with Example ID" && JSON.parse(r.changes).method === "sso"));
  assert.ok(!JSON.stringify(log).includes(OIDC.clientSecret));
  // Second sign-in finds the same user by subject.
  const again = await signIn();
  assert.ok(setCookies(again.res).iqsig_sid);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM users WHERE email = ?").get("jo@example.com") as any).n, 1);
  // The state is single use.
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sso_states").get() as any).n, 0);
});

test("SSO links an existing user by email and keeps their role; without JIT an unknown email is refused", async () => {
  const { db, signIn } = await ssoSetup({ jit: false });
  assert.equal(ssoError((await signIn()).res), "no_account");
  const id = await addUser(db, "jo@example.com", "Editor");
  const ok = (await signIn()).res;
  assert.ok(setCookies(ok).iqsig_sid, ok.body);
  const u = db.prepare("SELECT role, sso_subject FROM users WHERE id = ?").get(id) as any;
  assert.deepEqual({ ...u }, { role: "Editor", sso_subject: "user-123" });
  assert.ok(activity(db).some(r => r.action === "sso_link"));
});

test("SSO refuses: tampered or missing state, wrong nonce, bad signature, wrong audience, expired token, other domains", async () => {
  const { p, signIn, db } = await ssoSetup();
  assert.equal(ssoError((await signIn({ tamperState: true })).res), "state");
  assert.equal(ssoError((await signIn({ noCookie: true })).res), "state");
  assert.equal(ssoError((await signIn({ query: "error=access_denied" })).res), "provider_denied");
  p.state.claims = { nonce: "someone-elses-nonce-value-xxxxxxxxxxxxxxx" };
  assert.equal(ssoError((await signIn()).res), "bad_token");
  p.state.claims = { aud: "another-app" };
  assert.equal(ssoError((await signIn()).res), "bad_token");
  p.state.claims = { exp: Math.floor(Date.now() / 1000) - 3600 };
  assert.equal(ssoError((await signIn()).res), "bad_token");
  p.state.claims = { iss: "https://evil.example.com" };
  assert.equal(ssoError((await signIn()).res), "bad_token");
  p.state.claims = { email: "jo@other.org" };
  assert.equal(ssoError((await signIn()).res), "domain");
  p.state.claims = { email_verified: false };
  assert.equal(ssoError((await signIn()).res), "email_unverified");
  p.state.claims = {};
  p.state.key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  assert.equal(ssoError((await signIn()).res), "bad_token");
  p.state.key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  p.state.alg = "HS256";
  assert.equal(ssoError((await signIn()).res), "bad_token");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM users WHERE email LIKE 'jo@%'").get() as any).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sessions").get() as any).n, 0);
  assert.ok(activity(db).filter(r => r.action === "failed_login" && /^Failed SSO sign-in/.test(r.summary)).length >= 10);
});

test("SSO: a provider error at the token step is a clean failure; a deactivated user is refused", async () => {
  const { p, signIn, db } = await ssoSetup();
  p.state.status = 400;
  assert.equal(ssoError((await signIn()).res), "provider_error");
  p.state.status = 200;
  assert.ok(setCookies((await signIn()).res).iqsig_sid);
  db.prepare("UPDATE users SET active = 0 WHERE email = ?").run("jo@example.com");
  assert.equal(ssoError((await signIn()).res), "inactive");
});

test("SSO role mapping: the provider's groups set the role on every sign-in, highest wins", async () => {
  const { app, db, p, signIn } = await ssoSetup({ roleClaim: "groups", roleMap: { "crm-editors": "Editor", "crm-admins": "Admin" } });
  p.state.claims = { groups: ["crm-editors", "staff"] };
  await signIn();
  assert.equal((db.prepare("SELECT role FROM users WHERE email = ?").get("jo@example.com") as any).role, "Editor");
  p.state.claims = { groups: ["crm-editors", "crm-admins"] };
  await signIn();
  assert.equal((db.prepare("SELECT role FROM users WHERE email = ?").get("jo@example.com") as any).role, "Admin");
  assert.ok(activity(db).some(r => r.action === "user_edit" && /from Example ID groups/.test(r.summary)));
  void app;
});

test("SSO role mapping never demotes the account owner", async () => {
  const { db, p, signIn } = await ssoSetup({ roleClaim: "groups", roleMap: { "crm-editors": "Editor", "crm-admins": "Admin" } });
  await addUser(db, "jo@example.com", "Admin");
  assert.equal(applyOwnerEmail(db, "jo@example.com"), "set");
  const roleOf = () => ({ ...(db.prepare("SELECT role, is_owner FROM users WHERE email = ?").get("jo@example.com") as any) });
  p.state.claims = { groups: ["crm-editors"] };
  const { res } = await signIn();
  assert.ok(setCookies(res).iqsig_sid, res.body);
  assert.deepEqual(roleOf(), { role: "Admin", is_owner: 1 }, "two active Admins, so only the owner rule keeps the role");
  assert.equal(applyOwnerEmail(db, ADMIN), "set");
  await signIn();
  assert.deepEqual(roleOf(), { role: "Editor", is_owner: 0 }, "once someone else is the owner the groups apply again");
});

test("SSO can require the provider to report MFA (amr)", async () => {
  const { p, signIn } = await ssoSetup({ requireMfaClaim: true });
  p.state.claims = { amr: ["pwd"] };
  assert.equal(ssoError((await signIn()).res), "mfa_claim");
  p.state.claims = { amr: ["pwd", "mfa"] };
  assert.ok(setCookies((await signIn()).res).iqsig_sid);
});

test("SSO_REQUIRED: password sign-in is refused except an Admin's, which must use MFA (break-glass)", async () => {
  const { app, db } = await ssoSetup({}, { ssoRequired: true });
  await addUser(db, "ed@example.com", "Editor");
  const opts = (await app.inject({ method: "GET", url: "/api/auth/options" })).json();
  assert.deepEqual(opts, { password: true, sso: { enabled: true, label: "Example ID", url: "/api/auth/sso/start" }, ssoRequired: true, passwordReset: false });
  const ed = await tryLogin(app, "ed@example.com", PW);
  assert.equal(ed.statusCode, 403);
  assert.equal(ed.json().code, "sso_required");
  const admin = await startLogin(app, ADMIN);
  assert.deepEqual(admin.res.json(), { mfaSetupRequired: true });
});

test("/api/auth/options without SSO; SSO routes are 404 when it is not set up", async () => {
  const { app } = await setup();
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/auth/options" })).json(), { password: true, sso: { enabled: false }, ssoRequired: false, passwordReset: false });
  assert.equal((await app.inject({ method: "GET", url: "/api/auth/sso/start" })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/api/auth/sso/callback?code=x&state=y" })).statusCode, 404);
});

test("identityFrom reads the configured email claim and refuses missing emails", () => {
  const cfg = { ...OIDC, emailClaim: "preferred_username", allowedDomains: [] };
  assert.deepEqual(identityFrom(cfg, { sub: "s", preferred_username: "Pat@Example.COM", name: "Pat" }), { sub: "s", email: "pat@example.com", name: "Pat", role: null });
  assert.deepEqual(identityFrom(cfg, { sub: "s" }), { error: "no_email" });
});

/** A second app over the same database, for tests that change the auth settings between runs. */
async function baseSetupOn(db: DBT, auth: Partial<AuthConfig>) {
  const { buildApp } = await import("../src/app.js");
  const { loadConfig } = await import("../src/config.js");
  const config = loadConfig({}, { logLevel: "silent", loginRateLimit: 1000 });
  return { app: await buildApp(config, db, { auth: { mfaKey: null, ssoRequired: false, oidc: null, oidcProblem: "", ...auth } }) as unknown as App };
}
