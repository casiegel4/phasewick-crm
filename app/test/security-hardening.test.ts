import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { loadAiConfig, aiStatus } from "../src/ai.js";
import { renderPage } from "../src/pages.js";
import { openDb } from "../src/db.js";
import {
  parseHardening, cuiProblems, cuiProblemMessage, parseTrustProxy, idleExpired, shouldTouch, cleanNotice,
  CUI_DEFAULT_IDLE_MINUTES, CUI_MAX_IDLE_MINUTES, DEFAULT_CUI_NOTICE
} from "../src/hardening.js";
import { loadBackupSchedule, encryptBackup, decryptBackup, runBackup } from "../src/scheduled-backup.js";
import { setup, login, activity, ADMIN } from "./helpers.js";

// A throwaway key made for this run only; never a real secret.
const testKey = () => crypto.randomBytes(32).toString("hex");
const envOf = (o: Record<string, string>) => (k: string) => o[k];

// ---------- CUI mode settings ----------

test("hardening settings: off by default, CUI mode turns on idle sign-out and the notice", () => {
  assert.deepEqual(parseHardening(envOf({})), { cuiMode: false, sessionIdleMinutes: 0, loginNotice: "" });
  const cui = parseHardening(envOf({ CUI_MODE: "1" }));
  assert.equal(cui.cuiMode, true);
  assert.equal(cui.sessionIdleMinutes, CUI_DEFAULT_IDLE_MINUTES);
  assert.equal(cui.loginNotice, DEFAULT_CUI_NOTICE);
  assert.equal(parseHardening(envOf({ CUI_MODE: "1", SESSION_IDLE_MINUTES: "240" })).sessionIdleMinutes, CUI_MAX_IDLE_MINUTES, "CUI mode caps the idle window");
  assert.equal(parseHardening(envOf({ CUI_MODE: "1", SESSION_IDLE_MINUTES: "10" })).sessionIdleMinutes, 10);
  assert.equal(parseHardening(envOf({ SESSION_IDLE_MINUTES: "45" })).sessionIdleMinutes, 45);
  assert.equal(parseHardening(envOf({ SESSION_IDLE_MINUTES: "nope" })).sessionIdleMinutes, 0);
  assert.equal(parseHardening(envOf({ CUI_MODE: "yes", LOGIN_NOTICE: "Authorized use only." })).loginNotice, "Authorized use only.");
});

test("the sign-in notice is plain text: control characters removed, line breaks kept, length capped", () => {
  assert.equal(cleanNotice("  Line one\r\nLine\u0007 two \u0000 "), "Line one\nLine two");
  assert.equal(cleanNotice("x".repeat(5000)).length, 1200);
});

test("CUI mode turns on MFA, and the app config carries the idle window and notice", () => {
  const c = loadConfig({ CUI_MODE: "1", SESSION_IDLE_MINUTES: "20", LOGIN_NOTICE: "Notice" });
  assert.equal(c.cuiMode, true);
  assert.equal(c.requireMfa, true);
  assert.equal(c.sessionIdleMinutes, 20);
  assert.equal(c.loginNotice, "Notice");
  assert.equal(loadConfig({}).requireMfa, false);
});

test("a CUI server names every missing setting, and never prints a value", () => {
  const bad = { CUI_MODE: "1", MFA_ENCRYPTION_KEY: "short-secret-value", AUTO_SEED: "1", BACKUP_DIR: "/var/backups" };
  const problems = cuiProblems(envOf(bad), { cuiMode: true, cookieSecure: false, demoMode: true, publicUrl: "http://crm.example.com" }, "node");
  const text = cuiProblemMessage(problems);
  for (const name of ["MFA_ENCRYPTION_KEY", "COOKIE_SECURE", "PUBLIC_URL", "DEMO_MODE", "AUTO_SEED", "BACKUP_KEY"]) assert.match(text, new RegExp(name));
  assert.doesNotMatch(text, /short-secret-value/);
  // The Worker has no AUTO_SEED or BACKUP_DIR, so it is not told about them.
  const w = cuiProblems(envOf(bad), { cuiMode: true, cookieSecure: true, demoMode: false, publicUrl: "https://crm.example.com" }, "worker");
  assert.equal(w.length, 1);
  assert.match(w[0], /MFA_ENCRYPTION_KEY/);
});

test("a fully set CUI server has no problems, and CUI off never checks", () => {
  const ok = { CUI_MODE: "1", MFA_ENCRYPTION_KEY: testKey(), BACKUP_DIR: "/var/backups", BACKUP_KEY: testKey() };
  assert.deepEqual(cuiProblems(envOf(ok), { cuiMode: true, cookieSecure: true, demoMode: false, publicUrl: "https://crm.example.com" }, "node"), []);
  assert.deepEqual(cuiProblems(envOf({}), { cuiMode: false, cookieSecure: false, demoMode: true, publicUrl: "http://x" }, "node"), []);
});

test("CUI mode keeps AI off even when AI_ENABLED is on, and says why", () => {
  assert.equal(loadAiConfig({ AI_ENABLED: "1" }).enabled, true);
  const ai = loadAiConfig({ AI_ENABLED: "1", CUI_MODE: "1" });
  assert.equal(ai.enabled, false);
  assert.equal(ai.cuiLocked, true);
  const user = { id: 1, email: "a@example.com", name: "A", role: "admin", caps: {}, isOwner: true } as any;
  const status = aiStatus(user, { config: ai, apiKey: () => "sk-test-not-real", fetch: (async () => { throw new Error("no network"); }) as typeof fetch } as any);
  assert.equal(status.enabled, false);
  assert.match(String((status as any).reason || ""), /CUI mode/);
});

test("the sign-in page shows the notice escaped, one paragraph per line, and nothing when unset", () => {
  const base = loadConfig({});
  assert.doesNotMatch(renderPage("login.html", base), /auth-notice/);
  assert.doesNotMatch(renderPage("login.html", base), /\{\{LOGIN_NOTICE\}\}/);
  const html = renderPage("login.html", { ...base, loginNotice: "Authorized <b>use</b> only.\nActivity is logged." });
  assert.match(html, /<div class="auth-notice" role="note"><p>Authorized &lt;b&gt;use&lt;\/b&gt; only\.<\/p><p>Activity is logged\.<\/p><\/div>/);
});

// ---------- visitor address behind a proxy ----------

test("TRUST_PROXY takes a hop count or an address list, and refuses true", () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy("true"), false);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("9"), false);
  assert.equal(parseTrustProxy("loopback"), "loopback");
  assert.equal(parseTrustProxy(" 10.0.0.0/8, loopback "), "10.0.0.0/8,loopback");
  assert.equal(parseTrustProxy("loopback, evil.example.com"), false);
  assert.equal(loadConfig({ TRUST_PROXY: "loopback" }).trustProxy, "loopback");
});

test("behind a trusted proxy the activity log records the visitor's address, not the proxy's", async () => {
  const { app, db } = await setup({ trustProxy: "loopback" });
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const token = pre.json().csrfToken;
  await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN, password: "wrong-password" }, headers: { "x-csrf-token": token, "x-forwarded-for": "203.0.113.7" }, cookies: { iqsig_csrf: token } });
  const failed = activity(db).filter(a => a.action === "failed_login").pop();
  assert.equal(failed.ip, "203.0.113.7");
  await app.close();
});

test("without TRUST_PROXY a forwarded address is ignored, so nobody can pick their own", async () => {
  const { app, db } = await setup();
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const token = pre.json().csrfToken;
  await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN, password: "wrong-password" }, headers: { "x-csrf-token": token, "x-forwarded-for": "203.0.113.7" }, cookies: { iqsig_csrf: token } });
  const failed = activity(db).filter(a => a.action === "failed_login").pop();
  assert.notEqual(failed.ip, "203.0.113.7");
  await app.close();
});

// ---------- idle sign-out ----------

test("idle rules: background requests do not count as activity, and writes are throttled", () => {
  const now = 10_000_000;
  const row = { created_at: now - 120_000, last_seen_at: null };
  assert.equal(idleExpired(row, now, 0), false, "0 turns it off");
  assert.equal(idleExpired(row, now, 1), true);
  assert.equal(idleExpired({ ...row, last_seen_at: now - 30_000 }, now, 1), false);
  assert.equal(shouldTouch(row, now, "1000", 15), true);
  assert.equal(shouldTouch(row, now, undefined, 15), true, "a request without the header counts");
  assert.equal(shouldTouch(row, now, "600000", 15), false, "a page left open does not keep itself signed in");
  assert.equal(shouldTouch(row, now, "abc", 15), false);
  assert.equal(shouldTouch({ ...row, last_seen_at: now - 5_000 }, now, "0", 15), false, "at most one write every 30 seconds");
  assert.equal(shouldTouch(row, now, "0", 0), false);
});

test("an idle session is signed out with code idle, logged, and cannot be reused", async () => {
  const { app, db } = await setup({ sessionIdleMinutes: 15 });
  const c = await login(app, ADMIN);
  const me = await c.get("/api/auth/me");
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().idleMinutes, 15);
  db.prepare("UPDATE sessions SET last_seen_at = ?, created_at = ?").run(Date.now() - 16 * 60_000, Date.now() - 20 * 60_000);
  const res = await c.get("/api/auth/me");
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().code, "idle");
  assert.match(res.json().error, /15 minutes without activity/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as any).n, 0);
  assert.ok(activity(db).some(a => a.action === "logout" && /without activity/.test(a.summary)));
  assert.equal((await c.get("/api/auth/me")).statusCode, 401);
  await app.close();
});

test("an active request moves the session's last activity forward; a background one does not", async () => {
  const { app, db } = await setup({ sessionIdleMinutes: 15 });
  const c = await login(app, ADMIN);
  const old = Date.now() - 10 * 60_000;
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(old);
  await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": String(9 * 60_000) } });
  assert.equal((db.prepare("SELECT last_seen_at FROM sessions").get() as any).last_seen_at, old);
  await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": "500" } });
  assert.ok((db.prepare("SELECT last_seen_at FROM sessions").get() as any).last_seen_at > old);
  await app.close();
});

test("idle sign-out is off unless SESSION_IDLE_MINUTES or CUI mode sets it", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN);
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 6 * 60 * 60_000);
  const res = await c.get("/api/auth/me");
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().idleMinutes, 0);
  await app.close();
});

test("keep-alive requests with a small X-Idle-Ms keep a typing session alive past the idle window", async () => {
  const { app, db } = await setup({ sessionIdleMinutes: 2 });
  const c = await login(app, ADMIN);
  // Simulate typing longer than 2 minutes: nudge last_seen_at back, then a keep-alive with a small idle header.
  for (let i = 0; i < 3; i++) {
    db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 90_000);
    const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": "500" } });
    assert.equal(res.statusCode, 200);
  }
  assert.equal((await c.get("/api/auth/me")).statusCode, 200, "session survived past the idle window via keep-alives");
  // Stop activity: last_seen past the window and a background-sized idle header does not save the session.
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 3 * 60_000);
  const expired = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": String(3 * 60_000) } });
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.json().code, "idle");
  await app.close();
});

test("with idle sign-out off, keep-alive-shaped requests never sign out and idleMinutes is 0", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN);
  for (let i = 0; i < 3; i++) {
    db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 90_000);
    const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": "500" } });
    assert.equal(res.statusCode, 200);
  }
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 3 * 60_000);
  const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": String(3 * 60_000) } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().idleMinutes, 0);
  await app.close();
});

// ---------- scheduled encrypted backups ----------

test("backup settings: off without BACKUP_DIR, refused without a valid BACKUP_KEY, limits clamped", () => {
  assert.equal(loadBackupSchedule({}), null);
  assert.throws(() => loadBackupSchedule({ BACKUP_DIR: "/tmp/x" }), /BACKUP_KEY/);
  const s = loadBackupSchedule({ BACKUP_DIR: "/tmp/x", BACKUP_KEY: testKey(), BACKUP_EVERY_HOURS: "999", BACKUP_KEEP: "0" })!;
  assert.equal(s.everyHours, 168);
  assert.equal(s.keep, 1);
  const d = loadBackupSchedule({ BACKUP_DIR: "/tmp/x", BACKUP_KEY: testKey() })!;
  assert.equal(d.everyHours, 24);
  assert.equal(d.keep, 14);
});

test("an encrypted backup round-trips with its key and fails with any other", () => {
  const key = crypto.randomBytes(32);
  const plain = Buffer.from("SQLite format 3\u0000 sample bytes");
  const enc = encryptBackup(plain, key);
  assert.ok(!enc.includes(Buffer.from("sample bytes")));
  assert.deepEqual(decryptBackup(enc, key), plain);
  assert.throws(() => decryptBackup(enc, crypto.randomBytes(32)), /wrong BACKUP_KEY/);
  const tampered = Buffer.from(enc); tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptBackup(tampered, key));
  assert.throws(() => decryptBackup(Buffer.from("not a backup"), key), /Not a Phasewick/);
});

test("a scheduled backup writes only encrypted files, keeps the newest, and restores to a working database", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-backup-"));
  const db = openDb(":memory:");
  db.prepare("CREATE TABLE IF NOT EXISTS backup_probe (v TEXT)").run();
  db.prepare("INSERT INTO backup_probe (v) VALUES ('kept')").run();
  const key = crypto.randomBytes(32);
  const s = { dir, key, everyHours: 24, keep: 2 };
  try {
    for (const [i, t] of ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"].entries()) {
      const r = await runBackup(db, s, new Date(t));
      assert.equal(r.pruned, i === 2 ? 1 : 0);
    }
    const files = fs.readdirSync(dir).sort();
    assert.deepEqual(files, ["phasewick-backup-20260102T000000Z.sqlite.gz.enc", "phasewick-backup-20260103T000000Z.sqlite.gz.enc"], "no plain snapshot is left behind");
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, files[1])).mode & 0o777, 0o600);
    const restored = path.join(dir, "restored.sqlite");
    fs.writeFileSync(restored, decryptBackup(fs.readFileSync(path.join(dir, files[1])), key));
    const back = openDb(restored);
    assert.equal((back.prepare("SELECT v FROM backup_probe").get() as any).v, "kept");
    back.close();
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
