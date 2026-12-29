// Sign-in after the password check: authenticator-app MFA (with recovery codes), single sign-on with OIDC, self-service
// password change, and the Admin security settings. Shared by app/src/app.ts and the Worker, which passes its own password
// hashing (PBKDF2) and crypto helpers through deps. Every sign-in, MFA and SSO event is written to the activity log.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import type { DB } from "./db.js";
import { logActivity, type Actor } from "./activity.js";
import { can } from "./records.js";
import { OWN_MFA_MSG, isLastActiveAdmin } from "./admin.js";
import { OWNER_MUTATE_MSG, demotesOwner, isProtectedOwnerTarget } from "./owner.js";
import { isQaAccount, lockdownBlocks, QA_PASSWORD_MSG } from "./qa-accounts.js";
import { createLoginLimiter } from "./rate-limit.js";
import type { Helpers } from "./features.js";
import { createOidcClient, identityFrom, OidcError, type AuthConfig, type OidcClient } from "./oidc.js";
import { open, seal, isSealed } from "./secret-box.js";
import { qrDataUri } from "./qr.js";
import { generateRecoveryCodes, generateTotpSecret, normalizeRecoveryCode, otpauthUri, verifyTotp, cleanTotpCode } from "./totp.js";

export type AuthMethod = "password" | "mfa" | "sso";

export interface AuthDeps extends Helpers {
  config: Config;
  auth: AuthConfig;
  fetch: typeof fetch;
  hashPassword: (pw: string) => Promise<string>;
  verifyPassword: (pw: string, stored: string) => Promise<boolean>;
  dummyHash: () => string;
  randomToken: (bytes?: number) => string;
  sha256: (s: string) => string;
  safeEqual: (a: string, b: string) => boolean;
  passwordProblem: (pw: unknown) => string | null;
  cookies: { sid: string; preCsrf: string; opts: { httpOnly: boolean; sameSite: "strict"; secure: boolean; path: string } };
  /** True when "Forgot password?" works on this site (notify-email.ts passwordResetAvailable). */
  passwordReset?: boolean;
}

export const MFA_COOKIE = "iqsig_mfa";
export const SSO_COOKIE = "iqsig_sso";
/** Password hash for users made by SSO provisioning: matches neither hash format, so no password ever verifies against it. */
export const SSO_ONLY_HASH = "sso-only";
const CHALLENGE_MS = 5 * 60 * 1000, ENROLL_MS = 10 * 60 * 1000, SSO_STATE_MS = 10 * 60 * 1000;
/** Wrong codes allowed on one challenge before the user must enter the password again. */
export const MAX_CHALLENGE_ATTEMPTS = 5;
/** How long one step-up check (current password or MFA code) covers sensitive actions in the same session. */
export const STEP_UP_MS = 10 * 60 * 1000;
const REQUIRE_MFA = "require_mfa";

const hasPassword = (u: { password_hash: string }) => !!u.password_hash && u.password_hash !== SSO_ONLY_HASH;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// Cookie helpers typed locally: the Worker's request adapter has the same cookie API but not @fastify/cookie's type augmentation.
interface CookieOpts { httpOnly?: boolean; sameSite?: "strict" | "lax"; secure?: boolean; path?: string; maxAge?: number }
const setCookie = (reply: FastifyReply, name: string, value: string, opts: CookieOpts) => (reply as any).setCookie(name, value, opts);
const clearCookie = (reply: FastifyReply, name: string, opts: CookieOpts) => (reply as any).clearCookie(name, opts);
const cookieOf = (req: FastifyRequest, name: string): string => String((req as any).cookies?.[name] || "");

export function createAuthFlow(db: DB, deps: AuthDeps) {
  const { config, auth, cookies } = deps;
  const oidc: OidcClient | null = auth.oidc ? createOidcClient(auth.oidc, deps.fetch) : null;
  // Code guesses are limited per IP (like passwords) and per user for the signed-in screens.
  const codeLimiter = createLoginLimiter(() => config.loginRateLimit, () => config.loginRateWindowMs);
  const userCodeLimiter = createLoginLimiter(() => 10, () => 5 * 60 * 1000);
  const actor = (u: { id: number; email: string }, ip: string): Actor => ({ id: u.id, email: u.email, ip });

  const requireMfaSetting = () => (db.prepare("SELECT value FROM settings WHERE key = ?").get(REQUIRE_MFA) as any)?.value === "1";
  /** Env REQUIRE_MFA=true stays on even if an Admin clears the setting row. */
  const requireMfaEffective = () => !!config.requireMfa || requireMfaSetting();
  /** MFA is required for this user: by the Admin setting / env flag, or for an Admin's break-glass password sign-in when SSO is required. */
  const mfaRequiredFor = (u: { role: string }) => requireMfaEffective() || (auth.ssoRequired && u.role === "Admin");
  const userRow = (id: number) => db.prepare("SELECT * FROM users WHERE id = ?").get(id) as any;
  const recoveryLeft = (id: number) => (db.prepare("SELECT COUNT(*) n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL").get(id) as any).n as number;
  const lockMessage = (mins: number) => `This account is locked after too many failed attempts. Try again in ${plural(mins, "minute")}.`;

  /** Counts one failed attempt and locks the account at the threshold, in one atomic UPDATE (see the login route). */
  function recordFailure(user: { id: number; email: string }, ip: string, now = Date.now()) {
    const t = config.lockoutThreshold;
    const after = db.prepare(
      "UPDATE users SET failed_attempts = CASE WHEN failed_attempts + 1 >= ? THEN 0 ELSE failed_attempts + 1 END, locked_until = CASE WHEN failed_attempts + 1 >= ? THEN ? ELSE locked_until END WHERE id = ? RETURNING failed_attempts"
    ).get(t, t, now + config.lockoutMinutes * 60000, user.id) as { failed_attempts: number } | undefined;
    if (after && after.failed_attempts === 0) {
      logActivity(db, actor(user, ip), "lockout", "user", String(user.id), `Account locked for ${config.lockoutMinutes} minutes after ${t} failed attempts`);
      db.prepare("DELETE FROM auth_challenges WHERE user_id = ?").run(user.id);
    }
  }

  /** Creates the session and sets its cookie. Clears the pre-sign-in cookies and the failed-attempt counter. */
  function startSession(reply: FastifyReply, user: any, method: AuthMethod, ip: string, summary?: string) {
    const now = Date.now();
    const token = deps.randomToken(), csrf = deps.randomToken(24);
    db.prepare("INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at, auth_method) VALUES (?, ?, ?, ?, ?, ?)")
      .run(deps.sha256(token), user.id, csrf, now, now + config.sessionTtlHours * 3600000, method);
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
    db.prepare("DELETE FROM auth_challenges WHERE user_id = ? OR expires_at < ?").run(user.id, now);
    if (method !== "password") db.prepare("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?").run(user.id);
    setCookie(reply, cookies.sid, token, { ...cookies.opts, maxAge: config.sessionTtlHours * 3600 });
    clearCookie(reply, cookies.preCsrf, { path: "/" });
    clearCookie(reply, MFA_COOKIE, { path: "/" });
    logActivity(db, actor(user, ip), "login", "user", String(user.id), summary || (method === "mfa" ? "Signed in with MFA" : method === "sso" ? "Signed in with SSO" : "Signed in"), { method });
    return { user: { id: user.id, email: user.email, name: user.name, role: user.role }, csrfToken: csrf };
  }

  function newChallenge(reply: FastifyReply, userId: number, kind: "mfa" | "enroll") {
    const now = Date.now(), token = deps.randomToken(), ttl = kind === "mfa" ? CHALLENGE_MS : ENROLL_MS;
    db.prepare("DELETE FROM auth_challenges WHERE user_id = ? OR expires_at < ?").run(userId, now);
    db.prepare("INSERT INTO auth_challenges (token_hash, user_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(deps.sha256(token), userId, kind, now, now + ttl);
    setCookie(reply, MFA_COOKIE, token, { ...cookies.opts, maxAge: Math.floor(ttl / 1000) });
  }

  /**
   * Called by the login route once the password is right and the account is active and not locked.
   * Sends the reply: a session, a request for an MFA code, or a request to set up MFA first.
   */
  async function passwordAccepted(req: FastifyRequest, reply: FastifyReply, user: any, now = Date.now()) {
    if (auth.ssoRequired && user.role !== "Admin") {
      logActivity(db, actor(user, req.ip), "failed_login", "user", String(user.id), "Sign-in refused: SSO is required");
      return reply.code(403).send({ error: `Sign in with ${auth.oidc?.label || "SSO"}. Password sign-in is turned off for your account.`, code: "sso_required" });
    }
    const needsCode = !!user.mfa_secret, mustEnroll = !needsCode && mfaRequiredFor(user);
    if (!needsCode && !mustEnroll) {
      // Clear the counter only if the account is not locked right now: a lock set by parallel bad guesses while this request was hashing still wins.
      if (db.prepare("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)").run(user.id, now).changes === 0) {
        logActivity(db, actor(user, req.ip), "failed_login", "user", String(user.id), "Sign-in refused: account locked");
        return reply.code(423).send({ error: lockMessage(config.lockoutMinutes) });
      }
      return startSession(reply, user, "password", req.ip);
    }
    // The failed-attempt counter is not cleared yet: wrong codes keep counting toward the lockout until the second step passes.
    const locked = db.prepare("SELECT locked_until FROM users WHERE id = ? AND locked_until > ?").get(user.id, now) as any;
    if (locked) {
      logActivity(db, actor(user, req.ip), "failed_login", "user", String(user.id), "Sign-in refused: account locked");
      return reply.code(423).send({ error: lockMessage(Math.ceil((locked.locked_until - now) / 60000)) });
    }
    newChallenge(reply, user.id, needsCode ? "mfa" : "enroll");
    return needsCode ? { mfaRequired: true } : { mfaSetupRequired: true };
  }

  /** The challenge behind the MFA cookie, with its user, or null when it is missing, expired or the user can no longer sign in. */
  function challengeFor(req: FastifyRequest, kind: "mfa" | "enroll") {
    const token = cookieOf(req, MFA_COOKIE);
    if (!token) return null;
    const hash = deps.sha256(token);
    const ch = db.prepare("SELECT * FROM auth_challenges WHERE token_hash = ?").get(hash) as any;
    if (!ch || ch.kind !== kind) return null;
    if (ch.expires_at < Date.now()) { db.prepare("DELETE FROM auth_challenges WHERE token_hash = ?").run(hash); return null; }
    const user = userRow(ch.user_id);
    if (!user || !user.active || lockdownBlocks(config, user.email)) { db.prepare("DELETE FROM auth_challenges WHERE token_hash = ?").run(hash); return null; }
    return { ch, hash, user };
  }

  /** Checks a TOTP code or an unused recovery code. Marks a recovery code used and advances the replay guard on success. */
  function checkSecondFactor(user: any, input: unknown): { ok: true; via: "totp" | "recovery"; left?: number } | { ok: false } {
    const secret = open(user.mfa_secret, auth.mfaKey);
    if (!secret) return { ok: false };
    if (cleanTotpCode(input)) {
      const step = verifyTotp(secret, input, user.mfa_last_step ?? null);
      if (step === null) return { ok: false };
      // Conditional, so two requests with the same code cannot both pass.
      if (db.prepare("UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)").run(step, user.id, step).changes === 0) return { ok: false };
      // A secret stored before MFA_ENCRYPTION_KEY was set is sealed now.
      if (auth.mfaKey && !isSealed(user.mfa_secret)) db.prepare("UPDATE users SET mfa_secret = ? WHERE id = ?").run(seal(secret, auth.mfaKey), user.id);
      return { ok: true, via: "totp" };
    }
    const rc = normalizeRecoveryCode(input);
    if (!rc) return { ok: false };
    const used = db.prepare("UPDATE mfa_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL").run(new Date().toISOString(), user.id, deps.sha256(rc)).changes;
    return used ? { ok: true, via: "recovery", left: recoveryLeft(user.id) } : { ok: false };
  }

  /** Stores the confirmed secret and fresh recovery codes, replacing any old ones. Returns the codes, shown once. */
  function enable(userId: number, secret: string, step: number): string[] {
    const codes = generateRecoveryCodes();
    db.prepare("UPDATE users SET mfa_secret = ?, mfa_enabled_at = ?, mfa_last_step = ?, mfa_pending_secret = NULL WHERE id = ?").run(seal(secret, auth.mfaKey), new Date().toISOString(), step, userId);
    replaceRecoveryCodes(userId, codes);
    return codes;
  }
  function replaceRecoveryCodes(userId: number, codes: string[]) {
    db.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?").run(userId);
    const add = db.prepare("INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)");
    for (const c of codes) add.run(userId, deps.sha256(normalizeRecoveryCode(c)!));
  }
  const setupPayload = (email: string, secret: string) => {
    const uri = otpauthUri(config.appName, email, secret);
    return { secret, otpauthUri: uri, qr: qrDataUri(uri) };
  };

  // ---------- step-up check before sensitive actions ----------
  type StepUpMethod = "mfa" | "password" | "signin";
  const sessionRow = (req: FastifyRequest) =>
    db.prepare("SELECT created_at, auth_method, stepped_up_at FROM sessions WHERE token_hash = ?").get(req.session!.tokenHash) as { created_at: number; auth_method: AuthMethod; stepped_up_at: number | null };

  /**
   * What this session must show. MFA turned on during this very session does not count as proof: whoever took over an
   * open session could have set it up themselves, so the password is asked instead. An account with neither (SSO only)
   * proves itself with a fresh sign-in.
   */
  function stepUpMethod(u: any, s: { created_at: number }): StepUpMethod {
    if (u.mfa_secret && Date.parse(u.mfa_enabled_at || "") <= s.created_at) return "mfa";
    return hasPassword(u) ? "password" : "signin";
  }

  function stepUpState(req: FastifyRequest): { validForMs: number; method: StepUpMethod } {
    const s = sessionRow(req), method = stepUpMethod(userRow(req.user!.id), s), now = Date.now();
    const at = Math.max(s.stepped_up_at ?? 0, method === "signin" && s.auth_method === "sso" ? s.created_at : 0);
    return { validForMs: at > now ? 0 : Math.max(0, at + STEP_UP_MS - now), method };
  }

  function stepUpDenied(req: FastifyRequest, reply: FastifyReply): FastifyReply | null {
    const { validForMs, method } = stepUpState(req);
    if (validForMs > 0) return null;
    const how = method === "mfa" ? "Enter a code from your authenticator app" : method === "password" ? "Enter your current password"
      : `Sign out and sign in again with ${auth.oidc?.label || "SSO"}`;
    return reply.code(403).send({ error: `${how} to confirm it's you before this action.`, code: "step_up_required", method });
  }

  function register(app: FastifyInstance) {
    const { requireUser, deny } = deps;
    const pre = { preHandler: requireUser };

    app.get("/api/auth/options", async () => ({
      password: true,
      passwordReset: !!deps.passwordReset,
      sso: auth.oidc ? { enabled: true, label: auth.oidc.label, url: "/api/auth/sso/start" } : { enabled: false },
      ssoRequired: auth.ssoRequired && !!auth.oidc
    }));

    // ---------- second step of a password sign-in ----------
    app.post("/api/auth/mfa/verify", async (req, reply) => {
      if (codeLimiter.hit(req.ip)) return reply.code(429).send({ error: "Too many code attempts. Wait a minute and try again." });
      const c = challengeFor(req, "mfa");
      if (!c) return reply.code(401).send({ error: "Your sign-in timed out. Enter your email and password again.", code: "challenge_expired" });
      const { ch, hash, user } = c, now = Date.now();
      if (user.locked_until && user.locked_until > now) {
        db.prepare("DELETE FROM auth_challenges WHERE token_hash = ?").run(hash);
        return reply.code(423).send({ error: lockMessage(Math.ceil((user.locked_until - now) / 60000)) });
      }
      const r = checkSecondFactor(user, (req.body as any)?.code);
      if (!r.ok) {
        const attempts = ch.attempts + 1;
        if (attempts >= MAX_CHALLENGE_ATTEMPTS) db.prepare("DELETE FROM auth_challenges WHERE token_hash = ?").run(hash);
        else db.prepare("UPDATE auth_challenges SET attempts = ? WHERE token_hash = ?").run(attempts, hash);
        logActivity(db, actor(user, req.ip), "failed_login", "user", String(user.id), "Failed sign-in: wrong MFA code");
        recordFailure(user, req.ip, now);
        if (attempts >= MAX_CHALLENGE_ATTEMPTS) return reply.code(401).send({ error: "Too many wrong codes. Enter your email and password again.", code: "challenge_expired" });
        return reply.code(401).send({ error: "That code is not right. Check your authenticator app and try again.", attemptsLeft: MAX_CHALLENGE_ATTEMPTS - attempts });
      }
      if (r.via === "recovery") logActivity(db, actor(user, req.ip), "mfa_recovery_used", "user", String(user.id), `Used a recovery code to sign in (${plural(r.left!, "code")} left)`, { left: r.left });
      const out = startSession(reply, user, "mfa", req.ip, r.via === "recovery" ? "Signed in with MFA (recovery code)" : undefined);
      return r.via === "recovery" ? { ...out, recoveryCodesLeft: r.left } : out;
    });

    // ---------- required setup during sign-in (Admin requires MFA, or an Admin signs in with a password while SSO is required) ----------
    app.post("/api/auth/mfa/setup", async (req, reply) => {
      const c = challengeFor(req, "enroll");
      if (!c) return reply.code(401).send({ error: "Your sign-in timed out. Enter your email and password again.", code: "challenge_expired" });
      let secret = c.ch.pending_secret ? open(c.ch.pending_secret, auth.mfaKey) : null;
      if (!secret) {
        secret = generateTotpSecret();
        db.prepare("UPDATE auth_challenges SET pending_secret = ? WHERE token_hash = ?").run(seal(secret, auth.mfaKey), c.hash);
      }
      return setupPayload(c.user.email, secret);
    });

    app.post("/api/auth/mfa/setup/confirm", async (req, reply) => {
      if (codeLimiter.hit(req.ip)) return reply.code(429).send({ error: "Too many code attempts. Wait a minute and try again." });
      const c = challengeFor(req, "enroll");
      if (!c) return reply.code(401).send({ error: "Your sign-in timed out. Enter your email and password again.", code: "challenge_expired" });
      const secret = c.ch.pending_secret ? open(c.ch.pending_secret, auth.mfaKey) : null;
      const step = secret ? verifyTotp(secret, (req.body as any)?.code) : null;
      if (!secret || step === null) {
        const attempts = c.ch.attempts + 1;
        if (attempts >= MAX_CHALLENGE_ATTEMPTS) db.prepare("DELETE FROM auth_challenges WHERE token_hash = ?").run(c.hash);
        else db.prepare("UPDATE auth_challenges SET attempts = ? WHERE token_hash = ?").run(attempts, c.hash);
        return reply.code(400).send({ error: secret ? "That code is not right. Enter the 6-digit code your app shows now." : "Start the setup again.", ...(attempts >= MAX_CHALLENGE_ATTEMPTS ? { code: "challenge_expired" } : {}) });
      }
      const a = actor(c.user, req.ip);
      const out = db.transaction(() => {
        const codes = enable(c.user.id, secret, step);
        logActivity(db, a, "mfa_enroll", "user", String(c.user.id), "Turned on MFA (authenticator app) during sign-in", { method: "totp" });
        return { ...startSession(reply, c.user, "mfa", req.ip), recoveryCodes: codes };
      })();
      reply.header("Cache-Control", "no-store");
      return out;
    });

    // ---------- the signed-in user's own security settings ----------
    app.get("/api/account/security", pre, async req => {
      const u = userRow(req.user!.id);
      return {
        email: u.email,
        hasPassword: hasPassword(u),
        passwordChangedAt: u.password_changed_at || null,
        mustChangePassword: !!u.must_change_password,
        mfa: { enabled: !!u.mfa_secret, enabledAt: u.mfa_enabled_at || null, recoveryCodesLeft: u.mfa_secret ? recoveryLeft(u.id) : 0, required: mfaRequiredFor(u) },
        sso: { enabled: !!auth.oidc, label: auth.oidc?.label || "", linked: !!u.sso_subject, required: auth.ssoRequired && !!auth.oidc },
        signedInWith: (req.session as any)?.method || "password"
      };
    });

    app.post("/api/account/password", pre, async (req, reply) => {
      const u = userRow(req.user!.id);
      if (userCodeLimiter.hit(`pw:${u.id}`)) return reply.code(429).send({ error: "Too many attempts. Wait a few minutes and try again." });
      if (!hasPassword(u)) return reply.code(400).send({ error: `Your account signs in with ${auth.oidc?.label || "SSO"} and has no password here.` });
      if (isQaAccount(config, u.email)) return reply.code(400).send({ error: QA_PASSWORD_MSG });
      const b = (req.body || {}) as any;
      const current = String(b.currentPassword ?? "").slice(0, 256), next = b.newPassword;
      if (!(await deps.verifyPassword(current, u.password_hash))) {
        logActivity(db, actor(u, req.ip), "failed_login", "user", String(u.id), "Password change refused: current password wrong");
        return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { currentPassword: "Your current password is not right." } });
      }
      const problem = deps.passwordProblem(next);
      if (problem) return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { newPassword: problem } });
      if (next === current) return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { newPassword: "Choose a password different from your current one." } });
      const hash = await deps.hashPassword(next);
      const revoked = db.transaction(() => {
        db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ?, must_change_password = 0, failed_attempts = 0, locked_until = NULL WHERE id = ?").run(hash, new Date().toISOString(), u.id);
        // Other browsers are signed out; this one stays signed in.
        const n = db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(u.id, req.session!.tokenHash).changes;
        db.prepare("DELETE FROM auth_challenges WHERE user_id = ?").run(u.id);
        // An emailed reset link requested before this change must not set the password again.
        db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(u.id);
        logActivity(db, actor(u, req.ip), "password_change", "user", String(u.id), `Changed own password${n ? ` (signed out ${plural(n, "other session")})` : ""}`, { sessionsRevoked: n });
        return n;
      })();
      if (req.user) req.user.mustChangePassword = false;
      return { ok: true, otherSessionsSignedOut: revoked };
    });

    app.post("/api/account/mfa/setup", pre, async (req, reply) => {
      const u = userRow(req.user!.id);
      if (u.mfa_secret) return reply.code(409).send({ error: "MFA is already on. Turn it off first to set up a new device." });
      const secret = generateTotpSecret();
      db.prepare("UPDATE users SET mfa_pending_secret = ? WHERE id = ?").run(seal(secret, auth.mfaKey), u.id);
      reply.header("Cache-Control", "no-store");
      return setupPayload(u.email, secret);
    });

    app.post("/api/account/mfa/confirm", pre, async (req, reply) => {
      const u = userRow(req.user!.id);
      if (userCodeLimiter.hit(`mfa:${u.id}`)) return reply.code(429).send({ error: "Too many code attempts. Wait a few minutes and try again." });
      if (u.mfa_secret) return reply.code(409).send({ error: "MFA is already on." });
      const secret = u.mfa_pending_secret ? open(u.mfa_pending_secret, auth.mfaKey) : null;
      if (!secret) return reply.code(400).send({ error: "Start the setup again." });
      const step = verifyTotp(secret, (req.body as any)?.code);
      if (step === null) return reply.code(400).send({ error: "That code is not right. Enter the 6-digit code your app shows now.", fields: { code: "Code not accepted." } });
      const codes = db.transaction(() => {
        const out = enable(u.id, secret, step);
        // This browser now counts as a second-factor session, so turning on "Require MFA" later does not sign it out.
        db.prepare("UPDATE sessions SET auth_method = 'mfa' WHERE token_hash = ? AND auth_method = 'password'").run(req.session!.tokenHash);
        logActivity(db, actor(u, req.ip), "mfa_enroll", "user", String(u.id), "Turned on MFA (authenticator app)", { method: "totp" });
        return out;
      })();
      reply.header("Cache-Control", "no-store");
      return { ok: true, recoveryCodes: codes };
    });

    app.post("/api/account/mfa/disable", pre, async (req, reply) => {
      const u = userRow(req.user!.id);
      if (userCodeLimiter.hit(`mfa:${u.id}`)) return reply.code(429).send({ error: "Too many code attempts. Wait a few minutes and try again." });
      if (!u.mfa_secret) return reply.code(400).send({ error: "MFA is not on." });
      if (mfaRequiredFor(u)) return reply.code(400).send({ error: "Your organization requires MFA, so it cannot be turned off. An Admin can reset it if you lost your device." });
      const b = (req.body || {}) as any;
      if (hasPassword(u) && !(await deps.verifyPassword(String(b.password ?? "").slice(0, 256), u.password_hash))) {
        return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { password: "Your password is not right." } });
      }
      if (!checkSecondFactor(u, b.code).ok) return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { code: "That code is not right." } });
      db.transaction(() => {
        db.prepare("UPDATE users SET mfa_secret = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL, mfa_pending_secret = NULL WHERE id = ?").run(u.id);
        db.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?").run(u.id);
        logActivity(db, actor(u, req.ip), "mfa_disable", "user", String(u.id), "Turned off MFA");
      })();
      return { ok: true };
    });

    app.post("/api/account/mfa/recovery-codes", pre, async (req, reply) => {
      const u = userRow(req.user!.id);
      if (userCodeLimiter.hit(`mfa:${u.id}`)) return reply.code(429).send({ error: "Too many code attempts. Wait a few minutes and try again." });
      if (!u.mfa_secret) return reply.code(400).send({ error: "MFA is not on." });
      const secret = open(u.mfa_secret, auth.mfaKey);
      const step = secret ? verifyTotp(secret, (req.body as any)?.code, u.mfa_last_step ?? null) : null;
      if (step === null || db.prepare("UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)").run(step, u.id, step).changes === 0) {
        return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: { code: "Enter the current 6-digit code from your app." } });
      }
      const codes = generateRecoveryCodes();
      db.transaction(() => {
        replaceRecoveryCodes(u.id, codes);
        logActivity(db, actor(u, req.ip), "mfa_recovery_regen", "user", String(u.id), "Made new recovery codes (old ones stop working)");
      })();
      reply.header("Cache-Control", "no-store");
      return { recoveryCodes: codes };
    });

    app.get("/api/account/step-up", pre, async req => stepUpState(req));

    app.post("/api/account/step-up", pre, async (req, reply) => {
      const u = userRow(req.user!.id), now = Date.now();
      if (userCodeLimiter.hit(`stepup:${u.id}`)) return reply.code(429).send({ error: "Too many attempts. Wait a few minutes and try again." });
      if (u.locked_until && u.locked_until > now) return reply.code(423).send({ error: lockMessage(Math.ceil((u.locked_until - now) / 60000)) });
      const method = stepUpMethod(u, sessionRow(req)), b = (req.body || {}) as any;
      if (method === "signin") return reply.code(400).send({ error: `Your account has no password here. Sign out and sign in again with ${auth.oidc?.label || "SSO"}.` });
      let ok: boolean;
      if (method === "mfa") {
        const r = checkSecondFactor(u, b.code);
        ok = r.ok;
        if (r.ok && r.via === "recovery") logActivity(db, actor(u, req.ip), "mfa_recovery_used", "user", String(u.id), `Used a recovery code to confirm a sensitive action (${plural(r.left!, "code")} left)`, { left: r.left });
      } else ok = await deps.verifyPassword(String(b.password ?? "").slice(0, 256), u.password_hash);
      if (!ok) {
        // Counts toward the account lockout like a failed sign-in, so an open session cannot be used to guess the password.
        logActivity(db, actor(u, req.ip), "failed_login", "user", String(u.id), `Identity check failed: wrong ${method === "mfa" ? "MFA code" : "password"}`);
        recordFailure(u, req.ip, now);
        return reply.code(400).send({ error: "Please fix the highlighted fields.", fields: method === "mfa"
          ? { code: "That code is not right, or was already used. Wait for the next code and try again." }
          : { password: "Your password is not right." } });
      }
      // As at sign-in, a lock set by parallel wrong guesses while this request was hashing still wins.
      if (db.prepare("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)").run(u.id, now).changes === 0) {
        return reply.code(423).send({ error: lockMessage(config.lockoutMinutes) });
      }
      db.prepare("UPDATE sessions SET stepped_up_at = ? WHERE token_hash = ?").run(Date.now(), req.session!.tokenHash);
      return { ok: true, validForMs: STEP_UP_MS };
    });

    // ---------- Admin: security settings and MFA resets ----------
    app.get("/api/security", pre, async (req, reply) => {
      if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage security settings.");
      const counts = db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN mfa_secret IS NOT NULL THEN 1 ELSE 0 END) mfa, SUM(CASE WHEN sso_subject IS NOT NULL THEN 1 ELSE 0 END) sso FROM users WHERE active = 1").get() as any;
      const o = auth.oidc;
      return {
        requireMfa: requireMfaEffective(),
        requireMfaLocked: !!config.requireMfa,
        mfaEncrypted: !!auth.mfaKey,
        activeUsers: counts.total || 0, usersWithMfa: counts.mfa || 0, usersWithSso: counts.sso || 0,
        sso: o
          ? { enabled: true, label: o.label, issuer: o.issuer, redirectUri: o.redirectUri, jit: o.jit, defaultRole: o.defaultRole, allowedDomains: o.allowedDomains, roleClaim: o.roleClaim || null, requireMfaClaim: !!o.requireMfaClaim, required: auth.ssoRequired }
          : { enabled: false, problem: auth.oidcProblem || null, required: auth.ssoRequired }
      };
    });

    app.put("/api/security", pre, async (req, reply) => {
      if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage security settings.");
      const b = (req.body || {}) as any;
      if (typeof b.requireMfa !== "boolean") return reply.code(400).send({ error: "requireMfa must be true or false." });
      if (config.requireMfa && !b.requireMfa) {
        return reply.code(400).send({ error: "MFA is required by the server configuration and cannot be turned off here." });
      }
      const before = requireMfaEffective();
      if (b.requireMfa === before) return { requireMfa: before, requireMfaLocked: !!config.requireMfa };
      const me = userRow(req.user!.id);
      if (b.requireMfa && !me.mfa_secret) return reply.code(400).send({ error: "Turn on MFA for your own account first, so you are not locked out." });
      const ask = stepUpDenied(req, reply);
      if (ask) return ask;
      const revoked = db.transaction(() => {
        db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(REQUIRE_MFA, b.requireMfa ? "1" : "0");
        // Sessions signed in with a password alone end now; those people set up MFA at their next sign-in.
        const n = b.requireMfa ? db.prepare("DELETE FROM sessions WHERE auth_method = 'password' AND token_hash != ?").run(req.session!.tokenHash).changes : 0;
        logActivity(db, deps.actorOf(req), "security_edit", "setting", REQUIRE_MFA, b.requireMfa ? `Required MFA for every user${n ? ` (signed out ${plural(n, "password-only session")})` : ""}` : "Stopped requiring MFA", { requireMfa: { from: before, to: b.requireMfa }, sessionsRevoked: n });
        return n;
      })();
      return { requireMfa: b.requireMfa, requireMfaLocked: !!config.requireMfa, sessionsRevoked: revoked };
    });

    app.post("/api/users/:id/reset-mfa", pre, async (req, reply) => {
      if (!can.manageUsers(req.user!)) return deny(reply, "Only Admins can manage users.");
      const id = Number((req.params as any).id);
      const u = db.prepare("SELECT id, email, mfa_secret, is_owner FROM users WHERE id = ?").get(id) as any;
      if (!u) return reply.code(404).send({ error: "User not found." });
      if (id === req.user!.id) return reply.code(400).send({ error: OWN_MFA_MSG });
      if (isProtectedOwnerTarget(u, req.user!)) return reply.code(400).send({ error: OWNER_MUTATE_MSG });
      if (!u.mfa_secret) return reply.code(400).send({ error: "This user does not have MFA on." });
      const ask = stepUpDenied(req, reply);
      if (ask) return ask;
      db.transaction(() => {
        db.prepare("UPDATE users SET mfa_secret = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL, mfa_pending_secret = NULL WHERE id = ?").run(id);
        db.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?").run(id);
        const n = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id).changes;
        db.prepare("DELETE FROM auth_challenges WHERE user_id = ?").run(id);
        logActivity(db, deps.actorOf(req), "mfa_reset", "user", String(id), `Reset MFA for ${u.email}`, { sessionsRevoked: n });
      })();
      return { ok: true };
    });

    // ---------- single sign-on (OIDC) ----------
    const htmlRedirect = (reply: FastifyReply, to: string) => {
      // A page that moves on by itself: the session cookie is SameSite=Strict, so the browser must reach "/" from this
      // same-site page, not as part of the redirect chain that started at the provider.
      const safe = to.replace(/[^\w/?=&.-]/g, "");
      return reply.header("Cache-Control", "no-store").type("text/html; charset=utf-8")
        .send(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${safe}"><title>Signing in</title><link rel="stylesheet" href="/styles.css"><main class="auth-page"><div class="auth-card"><p>Signing you in… <a href="${safe}">Continue</a></p></div></main>`);
    };
    const ssoFail = (req: FastifyRequest, reply: FastifyReply, code: string, detail: string, user?: { id: number; email: string }) => {
      logActivity(db, { id: user?.id ?? null, email: user?.email ?? "", ip: req.ip }, "failed_login", "user", user ? String(user.id) : "", `Failed SSO sign-in: ${detail}`.slice(0, 300), { method: "sso", reason: code });
      return htmlRedirect(reply, `/login?sso_error=${encodeURIComponent(code)}`);
    };
    const ssoCookieOpts = { httpOnly: true, sameSite: "lax" as const, secure: config.cookieSecure, path: "/api/auth/sso" };

    app.get("/api/auth/sso/start", async (req, reply) => {
      if (!oidc || !auth.oidc) return reply.code(404).send({ error: "Single sign-on is not set up." });
      if (req.user) return reply.redirect("/");
      if (codeLimiter.hit(req.ip)) return reply.code(429).send({ error: "Too many sign-in attempts. Wait a minute and try again." });
      let a;
      try { a = await oidc.authorizationUrl(); }
      catch (err) { return ssoFail(req, reply, err instanceof OidcError ? err.code : "provider_error", err instanceof Error ? err.message : "provider error"); }
      const now = Date.now();
      db.prepare("DELETE FROM sso_states WHERE expires_at < ?").run(now);
      db.prepare("INSERT INTO sso_states (state_hash, nonce, code_verifier, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(deps.sha256(a.state), a.nonce, a.verifier, now, now + SSO_STATE_MS);
      setCookie(reply, SSO_COOKIE, a.state, { ...ssoCookieOpts, maxAge: SSO_STATE_MS / 1000 });
      reply.header("Cache-Control", "no-store");
      return reply.redirect(a.url);
    });

    app.get("/api/auth/sso/callback", async (req, reply) => {
      if (!oidc || !auth.oidc) return reply.code(404).send({ error: "Single sign-on is not set up." });
      const cfg = auth.oidc;
      const q = req.query as Record<string, unknown>;
      const one = (v: unknown) => (typeof v === "string" ? v : "");
      const state = one(q.state), code = one(q.code), cookie = cookieOf(req, SSO_COOKIE);
      clearCookie(reply, SSO_COOKIE, { path: ssoCookieOpts.path });
      if (one(q.error)) return ssoFail(req, reply, "provider_denied", `provider returned ${one(q.error).replace(/[^\w.-]/g, "").slice(0, 60)}`);
      // The state must match the cookie this browser got at the start, so nobody can sign a victim in to the attacker's account.
      if (!state || !code || !cookie || !deps.safeEqual(state, cookie)) return ssoFail(req, reply, "state", "state did not match this browser");
      const row = db.prepare("DELETE FROM sso_states WHERE state_hash = ? RETURNING *").get(deps.sha256(state)) as any;
      if (!row || row.expires_at < Date.now()) return ssoFail(req, reply, "expired", "sign-in took too long or was already used");
      let claims: Record<string, unknown>;
      try { claims = await oidc.finish(code, row.code_verifier, row.nonce); }
      catch (err) { return ssoFail(req, reply, err instanceof OidcError ? err.code : "provider_error", err instanceof Error ? err.message : "provider error"); }
      if (cfg.requireMfaClaim) {
        const amr = Array.isArray(claims.amr) ? claims.amr.map(String) : [];
        if (!amr.includes("mfa")) return ssoFail(req, reply, "mfa_claim", "the provider did not report multi-factor sign-in (amr has no mfa)");
      }
      const id = identityFrom(cfg, claims);
      if ("error" in id) return ssoFail(req, reply, id.error, id.error === "domain" ? "email domain not allowed" : id.error === "email_unverified" ? "email not verified by the provider" : `no usable ${cfg.emailClaim} claim`);
      // Lockdown: refuse before any account is linked or created, so a blocked sign-in changes no user record.
      if (lockdownBlocks(config, id.email)) return ssoFail(req, reply, "inactive", "account deactivated");
      let user = db.prepare("SELECT * FROM users WHERE sso_issuer = ? AND sso_subject = ?").get(cfg.issuer, id.sub) as any;
      if (!user) {
        user = db.prepare("SELECT * FROM users WHERE lower(email) = ?").get(id.email) as any;
        if (user && user.sso_subject && user.sso_issuer === cfg.issuer) return ssoFail(req, reply, "conflict", `${id.email} is already linked to a different SSO identity`, user);
        if (user) {
          db.prepare("UPDATE users SET sso_issuer = ?, sso_subject = ? WHERE id = ?").run(cfg.issuer, id.sub, user.id);
          logActivity(db, actor(user, req.ip), "sso_link", "user", String(user.id), `Linked ${user.email} to ${cfg.label} sign-in`, { issuer: cfg.issuer });
        }
      }
      if (!user) {
        if (!cfg.jit) return ssoFail(req, reply, "no_account", `no CRM account for ${id.email} and provisioning is off`);
        const role = id.role ?? cfg.defaultRole;
        const info = db.prepare("INSERT INTO users (email, name, role, password_hash, sso_issuer, sso_subject) VALUES (?, ?, ?, ?, ?, ?)").run(id.email, id.name, role, SSO_ONLY_HASH, cfg.issuer, id.sub);
        user = userRow(Number(info.lastInsertRowid));
        logActivity(db, actor(user, req.ip), "sso_provision", "user", String(user.id), `Created user ${id.email} as ${role} on first ${cfg.label} sign-in`, { email: id.email, name: id.name, role });
      }
      if (!user.active) return ssoFail(req, reply, "inactive", "account deactivated", user);
      if (lockdownBlocks(config, user.email)) return ssoFail(req, reply, "inactive", "account deactivated", user);
      // With a role claim, the provider's groups decide the role at every sign-in (never demoting the last active Admin or the account owner).
      if (id.role && id.role !== user.role && !(user.role === "Admin" && isLastActiveAdmin(db, user)) && !demotesOwner(user, id.role)) {
        db.prepare("UPDATE users SET role = ? WHERE id = ?").run(id.role, user.id);
        logActivity(db, actor(user, req.ip), "user_edit", "user", String(user.id), `Role set to ${id.role} from ${cfg.label} groups`, { role: { from: user.role, to: id.role } });
        user = userRow(user.id);
      }
      startSession(reply, user, "sso", req.ip, `Signed in with ${cfg.label}`);
      return htmlRedirect(reply, "/");
    });
  }

  return { passwordAccepted, recordFailure, startSession, register, requireMfaSetting, stepUpDenied };
}

/** Users table extras for the Admin list. */
export const securityColumns = (u: any) => ({ mfa: !!u.mfa_secret, sso: !!u.sso_subject, hasPassword: hasPassword(u) });
