// Worker mirror of app/test/reset-link-cleanup.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, addUser, login, openTestDb, setup, tryLogin } from "./helpers.js";
import type { Mailer, MailMessage } from "../../app/src/welcome-email.js";
import { renderFollowupEmail, renderPasswordResetEmail } from "../../app/src/notify-email.js";

const SETUP = (overrides: any, extra: any) => setup(overrides, openTestDb(), extra);

const ON = { passwordResetEnabled: true, publicUrl: "https://crm.example.test" };
const NEW_PW = "a brand new long passphrase 42";

/** Requests a reset link for `email` and returns its token, the way the emailed link carries it. */
async function requestResetToken(app: any, sent: MailMessage[], waits: Promise<unknown>[], email: string) {
  const token = (await app.inject({ method: "GET", url: "/api/auth/csrf" })).json().csrfToken;
  const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as any, headers: { "x-csrf-token": token }, cookies: { iqsig_csrf: token } });
  await post("/api/auth/password-reset/request", { email });
  await Promise.all(waits);
  const m = /#reset=([A-Za-z0-9_%-]+)/.exec(sent[sent.length - 1].text);
  assert.ok(m, "reset link emailed");
  return { post, token: decodeURIComponent(m![1]) };
}

test("reset link: changing your own password voids a link requested earlier", async () => {
  const sent: MailMessage[] = [], waits: Promise<unknown>[] = [];
  const mailer: Mailer = { async send(m) { sent.push(m); } };
  const { app, db } = await SETUP(ON, { mailer, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
  const id = await addUser(db, "ed@example.com", "Editor");
  const { post, token } = await requestResetToken(app, sent, waits, "ed@example.com");
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM password_resets WHERE user_id = ?").get(id) as any).n), 1);

  const ed = await login(app, "ed@example.com");
  const changed = await ed.send("POST", "/api/account/password", { currentPassword: PW, newPassword: NEW_PW });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM password_resets WHERE user_id = ?").get(id) as any).n), 0);

  const late = await post("/api/auth/password-reset/complete", { token, newPassword: "an attacker chosen long passphrase" });
  assert.equal(late.statusCode, 400);
  assert.equal(late.json().code, "reset_expired");
  assert.equal((await tryLogin(app, "ed@example.com", NEW_PW)).statusCode, 200, "the password set in Account still works");
});

test("reset link: an Admin reset voids a link requested earlier, and other people's links stay", async () => {
  const sent: MailMessage[] = [], waits: Promise<unknown>[] = [];
  const mailer: Mailer = { async send(m) { sent.push(m); } };
  const { app, db } = await SETUP(ON, { mailer, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
  const id = await addUser(db, "ed@example.com", "Editor");
  const otherId = await addUser(db, "other@example.com", "Editor");
  const mine = await requestResetToken(app, sent, waits, "ed@example.com");
  await requestResetToken(app, sent, waits, "other@example.com");

  const admin = await login(app, ADMIN);
  const reset = await admin.send("POST", `/api/users/${id}/reset-password`);
  assert.equal(reset.statusCode, 200, reset.body);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM password_resets WHERE user_id = ?").get(id) as any).n), 0);
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM password_resets WHERE user_id = ?").get(otherId) as any).n), 1);

  const late = await mine.post("/api/auth/password-reset/complete", { token: mine.token, newPassword: NEW_PW });
  assert.equal(late.statusCode, 400);
  assert.equal(late.json().code, "reset_expired");
  assert.equal((await tryLogin(app, "ed@example.com", reset.json().tempPassword)).statusCode, 200);
});

test("notification emails: the button uses Phasewick violet", () => {
  const items = [{ id: "f1", text: "Call", due: "2026-12-11", type: "Call" }];
  const pw = { appName: "Phasewick", publicUrl: "https://crm.example.test" };
  for (const html of [renderFollowupEmail(pw, "Ed", "2026-12-11", items).html, renderPasswordResetEmail(pw, "Ed", "https://crm.example.test/login#reset=x").html]) {
    assert.match(html, /background:#6338f0/);
  }
});
