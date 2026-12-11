// Worker mirror of app/test/notify-email.test.ts. Forgot password (PASSWORD_RESET_ENABLED), the morning follow-up email (FOLLOWUP_EMAILS_ENABLED), each person's
// switch for it, and the dashboard's "Mine" follow-ups list.
import test from "node:test";
import assert from "node:assert/strict";

import { ADMIN, PW, addUser, login, openTestDb, setup, tryLogin } from "./helpers.js";
import type { Mailer, MailMessage } from "../../app/src/welcome-email.js";
import { FOLLOWUP_EMAILS_LAST_RUN, RESET_TTL_MS, sendFollowupEmails } from "../../app/src/notify-email.js";
import { loadConfig } from "../src/config.js";
import { sha256 } from "../../app/src/security.js";

function fakeMailer() {
  const sent: MailMessage[] = [];
  const mailer: Mailer = { async send(m) { sent.push(m); } };
  return { mailer, sent };
}

async function prelogin(app: any) {
  const token = (await app.inject({ method: "GET", url: "/api/auth/csrf" })).json().csrfToken;
  return (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as any, headers: { "x-csrf-token": token }, cookies: { iqsig_csrf: token } });
}

const ON = { passwordResetEnabled: true, publicUrl: "https://crm.example.test" };

test("password reset: off by default, and off without a mail sender even when the flag is on", async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ method: "GET", url: "/api/auth/options" })).json().passwordReset, false);
  const post = await prelogin(app);
  assert.equal((await post("/api/auth/password-reset/request", { email: ADMIN })).statusCode, 404);
  assert.equal((await post("/api/auth/password-reset/complete", { token: "x".repeat(40), newPassword: "another long passphrase" })).statusCode, 404);

  const flagOnly = await setup(ON);
  assert.equal((await flagOnly.app.inject({ method: "GET", url: "/api/auth/options" })).json().passwordReset, false);
});

test("password reset: same answer for any address; only a real account gets an email, holding a link whose token is not stored", async () => {
  const { mailer, sent } = fakeMailer();
  const waits: Promise<unknown>[] = [];
  const { app, db } = await setup(ON, openTestDb(), { mailer, waitUntil: p => { waits.push(p); } });
  assert.equal((await app.inject({ method: "GET", url: "/api/auth/options" })).json().passwordReset, true);
  const post = await prelogin(app);

  const nobody = await post("/api/auth/password-reset/request", { email: "nobody@example.com" });
  const real = await post("/api/auth/password-reset/request", { email: ADMIN.toUpperCase() });
  assert.equal(nobody.statusCode, 200);
  assert.deepEqual(nobody.json(), real.json());
  await Promise.all(waits);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ADMIN);
  const m = /https:\/\/crm\.example\.test\/login#reset=([A-Za-z0-9_-]+)/.exec(sent[0].text);
  assert.ok(m, "link in the text body");
  assert.ok(sent[0].html.includes(m![0]));
  const rows = db.prepare("SELECT token_hash, expires_at - created_at AS ttl FROM password_resets").all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, sha256(m![1]));
  assert.notEqual(rows[0].token_hash, m![1]);
  assert.equal(rows[0].ttl, RESET_TTL_MS);
  assert.equal((await post("/api/auth/password-reset/request", { email: "" })).statusCode, 400);
});

test("password reset: the link sets a new password once, signs out every session and clears a lockout", async () => {
  const { mailer, sent } = fakeMailer();
  const waits: Promise<unknown>[] = [];
  const { app, db } = await setup(ON, openTestDb(), { mailer, waitUntil: p => { waits.push(p); } });
  const before = await login(app, ADMIN);
  db.prepare("UPDATE users SET failed_attempts = 4, must_change_password = 1 WHERE lower(email) = ?").run(ADMIN);
  const post = await prelogin(app);
  await post("/api/auth/password-reset/request", { email: ADMIN });
  await Promise.all(waits);
  const token = decodeURIComponent(/#reset=([A-Za-z0-9_%-]+)/.exec(sent[0].text)![1]);

  const weak = await post("/api/auth/password-reset/complete", { token, newPassword: "short" });
  assert.equal(weak.statusCode, 400);
  assert.ok(weak.json().fields.newPassword);

  const fresh = "a brand new long passphrase 42";
  const ok = await post("/api/auth/password-reset/complete", { token, newPassword: fresh });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal((await before.get("/api/auth/me")).statusCode, 401, "old session signed out");
  const u = db.prepare("SELECT failed_attempts, must_change_password FROM users WHERE lower(email) = ?").get(ADMIN) as any;
  assert.equal(u.failed_attempts, 0);
  assert.equal(u.must_change_password, 0);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 401);
  assert.equal((await tryLogin(app, ADMIN, fresh)).statusCode, 200);

  const again = await post("/api/auth/password-reset/complete", { token, newPassword: "yet another long passphrase" });
  assert.equal(again.statusCode, 400);
  assert.equal(again.json().code, "reset_expired");
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM password_resets").get() as any).n), 0);
});

test("password reset: expired links fail; deactivated, SSO-only and QA accounts get no email", async () => {
  const { mailer, sent } = fakeMailer();
  const waits: Promise<unknown>[] = [];
  const { app, db } = await setup({ ...ON, qaAccountEmails: ["qa@example.com"] }, openTestDb(), { mailer, waitUntil: p => { waits.push(p); } });
  const id = await addUser(db, "old@example.com", "Editor");
  db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(sha256("expired-token-value-xxxxxxxx"), id, Date.now() - 2 * RESET_TTL_MS, Date.now() - RESET_TTL_MS);
  const post = await prelogin(app);
  assert.equal((await post("/api/auth/password-reset/complete", { token: "expired-token-value-xxxxxxxx", newPassword: "a brand new long passphrase 42" })).json().code, "reset_expired");

  await addUser(db, "gone@example.com", "Editor");
  db.prepare("UPDATE users SET active = 0 WHERE email = ?").run("gone@example.com");
  await addUser(db, "sso@example.com", "Editor");
  db.prepare("UPDATE users SET password_hash = 'sso-only' WHERE email = ?").run("sso@example.com");
  await addUser(db, "qa@example.com", "Editor");
  for (const email of ["gone@example.com", "sso@example.com", "qa@example.com"]) assert.equal((await post("/api/auth/password-reset/request", { email })).statusCode, 200);
  await Promise.all(waits);
  assert.equal(sent.length, 0);
});

test("password reset: backups never carry reset links", async () => {
  const { mailer } = fakeMailer();
  const { app } = await setup(ON, openTestDb(), { mailer });
  const post = await prelogin(app);
  await post("/api/auth/password-reset/request", { email: ADMIN });
  const a = await login(app, ADMIN);
  const backup = (await a.get("/api/backup/export")).json();
  assert.equal(backup.tables.password_resets, undefined);
});

const today = "2026-12-11";
function seedFollowups(db: any, adminId: number, editorId: number) {
  db.prepare("DELETE FROM followups").run();
  const add = db.prepare("INSERT INTO followups (id, text, type, due, owner, owner_user, done) VALUES (?, ?, 'Call', ?, ?, ?, ?)");
  add.run("f1", "Call the program office", "2026-12-09", "", adminId, 0);   // overdue, admin
  add.run("f2", "Send capability statement", today, "", adminId, 0);       // due today, admin
  add.run("f3", "Next week", "2026-12-18", "", adminId, 0);                 // not yet
  add.run("f4", "Already done", "2026-12-01", "", adminId, 1);              // done
  add.run("f5", "Editor's call", today, "", editorId, 0);                   // editor
}

test("follow-up email: off by default, then one email per person with only their own overdue and due-today items, once a day", async () => {
  const { db } = await setup();
  const adminId = Number((db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(ADMIN) as any).id);
  const editorId = await addUser(db, "ed@example.com", "Editor");
  await addUser(db, "idle@example.com", "Editor");
  seedFollowups(db, adminId, editorId);
  const { mailer, sent } = fakeMailer();

  const offCfg = loadConfig({}, { logLevel: "silent" });
  assert.deepEqual(await sendFollowupEmails(db, offCfg, mailer, today), { skipped: "off" });
  const cfg = loadConfig({}, { logLevel: "silent", followupEmailsEnabled: true, publicUrl: "https://crm.example.test", appName: "Sample CRM" });
  assert.deepEqual(await sendFollowupEmails(db, cfg, undefined, today), { skipped: "no_mailer" });

  assert.deepEqual(await sendFollowupEmails(db, cfg, mailer, today), { sent: 2, failed: 0 });
  const toAdmin = sent.find(m => m.to === ADMIN)!;
  assert.equal(toAdmin.subject, "Sample CRM: 1 overdue, 1 due today");
  assert.match(toAdmin.text, /Call the program office/);
  assert.match(toAdmin.text, /Send capability statement/);
  assert.doesNotMatch(toAdmin.text, /Next week|Already done|Editor's call/);
  assert.match(toAdmin.text, /https:\/\/crm\.example\.test\/#\/followups/);
  assert.equal(sent.find(m => m.to === "ed@example.com")!.subject, "Sample CRM: 1 due today");
  assert.ok(!sent.some(m => m.to === "idle@example.com"), "nothing due, no email");

  assert.deepEqual(await sendFollowupEmails(db, cfg, mailer, today), { skipped: "already_sent" });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key = ?").get(FOLLOWUP_EMAILS_LAST_RUN) as any).value, today);

  db.prepare("UPDATE users SET followup_emails = 0 WHERE email = ?").run("ed@example.com");
  sent.length = 0;
  assert.deepEqual(await sendFollowupEmails(db, cfg, mailer, "2026-12-12"), { sent: 1, failed: 0 });
  assert.equal(sent[0].to, ADMIN);
});

test("follow-up email: each person's switch, offered only when the site sends the email", async () => {
  const plain = await setup();
  const a0 = await login(plain.app, ADMIN);
  assert.deepEqual((await a0.get("/api/account/notifications")).json(), { followupEmails: { available: false, on: true } });

  const { mailer } = fakeMailer();
  const { app, db } = await setup({ followupEmailsEnabled: true }, openTestDb(), { mailer });
  const a = await login(app, ADMIN);
  assert.deepEqual((await a.get("/api/account/notifications")).json(), { followupEmails: { available: true, on: true } });
  assert.equal((await a.send("PUT", "/api/account/notifications", { followupEmails: "no" })).statusCode, 400);
  assert.deepEqual((await a.send("PUT", "/api/account/notifications", { followupEmails: false })).json(), { followupEmails: { available: true, on: false } });
  assert.equal((db.prepare("SELECT followup_emails FROM users WHERE lower(email) = ?").get(ADMIN) as any).followup_emails, 0);
  assert.equal((await app.inject({ method: "GET", url: "/api/account/notifications" })).statusCode, 401);
});

test("dashboard: followupsDueMine lists only the signed-in person's follow-ups", async () => {
  const { app, db } = await setup();
  const adminId = Number((db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(ADMIN) as any).id);
  const editorId = await addUser(db, "ed2@example.com", "Editor");
  const d = new Date(), iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  db.prepare("DELETE FROM followups").run();
  const add = db.prepare("INSERT INTO followups (id, text, type, due, owner, owner_user) VALUES (?, ?, 'Call', ?, '', ?)");
  add.run("m1", "Mine", iso, adminId);
  add.run("t1", "Theirs", iso, editorId);
  const dash = (await (await login(app, ADMIN)).get("/api/dashboard")).json();
  assert.equal(dash.followupsDue.total, 2);
  assert.equal(dash.followupsDueMine.total, 1);
  assert.deepEqual(dash.followupsDueMine.items.map((f: any) => f.id), ["m1"]);
});
