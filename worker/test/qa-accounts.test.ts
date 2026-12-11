// QA_ACCOUNT_EMAILS: locked QA/test accounts through the Worker HTTP layer. Twin of app/test/qa-accounts.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, addUser, login, openTestDb, setup, tryLogin } from "./helpers.js";
import { loadConfig, parseQaAccountEmails, isQaAccount, QA_RESET_MSG, QA_DEACTIVATE_MSG, QA_PASSWORD_MSG } from "../src/config.js";
import type { Mailer, MailMessage, WelcomeAssets } from "../../app/src/welcome-email.js";

const QA_EMAIL = "qa.lock@example.com";
const OTHER_EMAIL = "regular.user@example.com";
const START_PW = "starting-pass-12chars";
const NEW_PW = "changed-passphrase-99";

const FAKE_ASSETS: WelcomeAssets = {
  guide: new TextEncoder().encode("%PDF-1.4 fake guide for tests"),
  mark: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
};

function fakeMailer() {
  const calls: MailMessage[] = [];
  const mailer: Mailer = { async send(message) { calls.push(message); } };
  return { mailer, calls };
}

const userBody = (email: string) => ({ name: "Test User", email, role: "Member", password: START_PW });

// ---------- parser / config ----------
test("parseQaAccountEmails: unset/empty/whitespace/,/,/, -> []; trim+lower; duplicates dropped", () => {
  assert.deepEqual(parseQaAccountEmails(undefined), []);
  assert.deepEqual(parseQaAccountEmails(null), []);
  assert.deepEqual(parseQaAccountEmails(""), []);
  assert.deepEqual(parseQaAccountEmails("   "), []);
  assert.deepEqual(parseQaAccountEmails(",,,,"), []);
  assert.deepEqual(parseQaAccountEmails(" , , "), []);
  assert.deepEqual(parseQaAccountEmails("  QA.Lock@Example.COM , other@EXAMPLE.com,qa.lock@example.com "), [
    "qa.lock@example.com",
    "other@example.com"
  ]);
  assert.deepEqual(loadConfig({}).qaAccountEmails, []);
  assert.deepEqual(loadConfig({ QA_ACCOUNT_EMAILS: "  A@Example.com , a@example.com " }).qaAccountEmails, ["a@example.com"]);
  assert.equal(isQaAccount({ qaAccountEmails: ["qa.lock@example.com"] }, "  QA.Lock@Example.COM "), true);
  assert.equal(isQaAccount({ qaAccountEmails: [] }, "qa.lock@example.com"), false);
  assert.equal(isQaAccount({ qaAccountEmails: ["qa.lock@example.com"] }, "other@example.com"), false);
});

// ---------- create (force + welcome) ----------
test("POST /api/users: QA skips must_change_password and welcome mail; non-QA keeps both", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup(
    { qaAccountEmails: [QA_EMAIL], forcePasswordChangeOnCreate: true, welcomeEmailEnabled: true },
    openTestDb(),
    { mailer, loadAssets: () => FAKE_ASSETS }
  );
  const admin = await login(app, ADMIN);

  const qaRes = await admin.send("POST", "/api/users", userBody(QA_EMAIL));
  assert.equal(qaRes.statusCode, 201, qaRes.body);
  assert.equal("welcomeEmail" in qaRes.json(), false);
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(QA_EMAIL) as any).must_change_password, 0);
  assert.equal(calls.length, 0);

  const otherRes = await admin.send("POST", "/api/users", userBody(OTHER_EMAIL));
  assert.equal(otherRes.statusCode, 201, otherRes.body);
  assert.deepEqual(otherRes.json().welcomeEmail, { sent: true });
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(OTHER_EMAIL) as any).must_change_password, 1);
  assert.equal(calls.length, 1);
});

test("POST /api/users with FORCE alone: QA stays 0; non-QA gets 1; no mail either way", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup(
    { qaAccountEmails: [QA_EMAIL], forcePasswordChangeOnCreate: true, welcomeEmailEnabled: false },
    openTestDb(),
    { mailer, loadAssets: () => FAKE_ASSETS }
  );
  const admin = await login(app, ADMIN);
  assert.equal((await admin.send("POST", "/api/users", userBody(QA_EMAIL))).statusCode, 201);
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(QA_EMAIL) as any).must_change_password, 0);
  assert.equal((await admin.send("POST", "/api/users", userBody(OTHER_EMAIL))).statusCode, 201);
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(OTHER_EMAIL) as any).must_change_password, 1);
  assert.equal(calls.length, 0);
});

// ---------- reset-password ----------
test("Admin reset-password: QA refused (hash+sessions kept); non-QA still resets", async () => {
  const { app, db } = await setup({ qaAccountEmails: [QA_EMAIL] });
  const qaId = await addUser(db, QA_EMAIL, "Editor");
  const otherId = await addUser(db, OTHER_EMAIL, "Editor");
  const qaSession = await login(app, QA_EMAIL);
  const beforeHash = (db.prepare("SELECT password_hash FROM users WHERE id = ?").get(qaId) as any).password_hash;
  const beforeSessions = (db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ?").get(qaId) as any).n;
  assert.ok(beforeSessions >= 1);

  const admin = await login(app, ADMIN);
  const refused = await admin.send("POST", `/api/users/${qaId}/reset-password`);
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, QA_RESET_MSG);
  assert.equal((db.prepare("SELECT password_hash FROM users WHERE id = ?").get(qaId) as any).password_hash, beforeHash);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ?").get(qaId) as any).n, beforeSessions);
  assert.equal((await qaSession.get("/api/auth/me")).statusCode, 200);

  const ok = await admin.send("POST", `/api/users/${otherId}/reset-password`);
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.json().tempPassword);
});

// ---------- deactivate / reactivate ----------
test("Deactivate QA refused; deactivate non-QA works; reactivate QA allowed", async () => {
  const { app, db } = await setup({ qaAccountEmails: [QA_EMAIL] });
  const qaId = await addUser(db, QA_EMAIL, "Editor");
  const otherId = await addUser(db, OTHER_EMAIL, "Editor");
  const admin = await login(app, ADMIN);

  const refused = await admin.send("PATCH", `/api/users/${qaId}`, { active: false });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, QA_DEACTIVATE_MSG);
  assert.equal((db.prepare("SELECT active FROM users WHERE id = ?").get(qaId) as any).active, 1);

  assert.equal((await admin.send("PATCH", `/api/users/${otherId}`, { active: false })).statusCode, 200);
  assert.equal((db.prepare("SELECT active FROM users WHERE id = ?").get(otherId) as any).active, 0);

  db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(qaId);
  const reactivated = await admin.send("PATCH", `/api/users/${qaId}`, { active: true });
  assert.equal(reactivated.statusCode, 200, reactivated.body);
  assert.equal(reactivated.json().active, true);
  assert.equal((await admin.send("PATCH", `/api/users/${qaId}`, { role: "Member" })).statusCode, 200);
});

// ---------- own password change ----------
test("Own password change: QA refused (hash kept); non-QA works; QA login still works", async () => {
  const { app, db } = await setup({ qaAccountEmails: [QA_EMAIL] });
  await addUser(db, QA_EMAIL, "Editor");
  await addUser(db, OTHER_EMAIL, "Editor");
  const beforeHash = (db.prepare("SELECT password_hash FROM users WHERE email = ?").get(QA_EMAIL) as any).password_hash;

  const qa = await login(app, QA_EMAIL);
  const refused = await qa.send("POST", "/api/account/password", { currentPassword: PW, newPassword: NEW_PW });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, QA_PASSWORD_MSG);
  assert.equal((db.prepare("SELECT password_hash FROM users WHERE email = ?").get(QA_EMAIL) as any).password_hash, beforeHash);
  assert.equal((await tryLogin(app, QA_EMAIL, PW)).statusCode, 200);

  const other = await login(app, OTHER_EMAIL);
  assert.equal((await other.send("POST", "/api/account/password", { currentPassword: PW, newPassword: NEW_PW })).statusCode, 200);
  assert.equal((await tryLogin(app, OTHER_EMAIL, NEW_PW)).statusCode, 200);
});

// ---------- unset: behavior matches main ----------
test("Unset QA_ACCOUNT_EMAILS: create/force/welcome/reset/deactivate/own-change behave as on main", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup(
    { forcePasswordChangeOnCreate: true, welcomeEmailEnabled: true },
    openTestDb(),
    { mailer, loadAssets: () => FAKE_ASSETS }
  );
  assert.deepEqual(loadConfig({}).qaAccountEmails, []);
  const admin = await login(app, ADMIN);

  const created = await admin.send("POST", "/api/users", userBody(QA_EMAIL));
  assert.equal(created.statusCode, 201, created.body);
  assert.deepEqual(created.json().welcomeEmail, { sent: true });
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(QA_EMAIL) as any).must_change_password, 1);
  assert.equal(calls.length, 1);

  const id = created.json().id as number;
  db.prepare("UPDATE users SET must_change_password = 0 WHERE id = ?").run(id);
  const reset = await admin.send("POST", `/api/users/${id}/reset-password`);
  assert.equal(reset.statusCode, 200);
  const temp = reset.json().tempPassword as string;

  const otherId = await addUser(db, OTHER_EMAIL, "Editor");
  assert.equal((await admin.send("PATCH", `/api/users/${otherId}`, { active: false })).statusCode, 200);

  const nu = await login(app, QA_EMAIL, temp);
  assert.equal((await nu.send("POST", "/api/account/password", { currentPassword: temp, newPassword: NEW_PW })).statusCode, 200);
});
