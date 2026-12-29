// Step-up check: sensitive Admin actions need the current password, or an MFA code when MFA is on, given in this session
// within the last 10 minutes. Admin resets never work on your own account. Mirrored in app/test and worker/test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, addUser, login, setup, tryLogin } from "./helpers.js";
import { OWN_MFA_MSG, OWN_PASSWORD_MSG } from "../src/admin.js";
import { STEP_UP_MS, SSO_ONLY_HASH } from "../src/auth-flow.js";
import { generateTotpSecret, normalizeRecoveryCode, totpAt, totpStep } from "../src/totp.js";
import crypto from "node:crypto";
import fs from "node:fs";
import vm from "node:vm";

type Ctx = Awaited<ReturnType<typeof setup>>;
const STEP = "/api/account/step-up";
const raw = (app: Ctx["app"], email = ADMIN) => login(app, email, PW, { stepUp: false });
const asked = (res: { statusCode: number; json: () => any }, what: string, method = "password") => {
  assert.equal(res.statusCode, 403, what);
  assert.equal(res.json().code, "step_up_required", what);
  assert.equal(res.json().method, method, what);
};
const adminId = (db: Ctx["db"]) => (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id as number;
/** Turns MFA on as if it had been set up an hour ago. */
const mfaOn = (db: Ctx["db"], id: number) => {
  const secret = generateTotpSecret();
  db.prepare("UPDATE users SET mfa_secret = ?, mfa_enabled_at = ? WHERE id = ?").run(`plain:${secret}`, new Date(Date.now() - 3600_000).toISOString(), id);
  return secret;
};

test("every sensitive action is refused without a step-up check, changes nothing, and works after it", async () => {
  const { app, db } = await setup();
  const ed = await addUser(db, "ed@example.com", "Editor");
  const a = await raw(app);
  mfaOn(db, ed);
  const me = adminId(db);
  // Turned on before this session's check so PUT /api/security gets past "turn on your own MFA first"; it counts as set up mid-session.
  db.prepare("UPDATE users SET mfa_secret = ?, mfa_enabled_at = ? WHERE id = ?").run(`plain:${generateTotpSecret()}`, new Date(Date.now() + 1000).toISOString(), me);
  const newAdmin = { email: "new@example.com", name: "New Admin", role: "Admin", password: "long-enough-password" };
  const actions: [string, () => Promise<any>][] = [
    ["change a role", () => a.send("PATCH", `/api/users/${ed}`, { role: "Admin" })],
    ["add an Admin", () => a.send("POST", "/api/users", newAdmin)],
    ["save permissions", () => a.send("PUT", "/api/permissions", { overrides: { Editor: { backup: true } } })],
    ["reset permissions", () => a.send("POST", "/api/permissions/reset")],
    ["security settings", () => a.send("PUT", "/api/security", { requireMfa: true })],
    ["download a backup", () => a.get("/api/backup/export")],
    ["reset MFA", () => a.send("POST", `/api/users/${ed}/reset-mfa`)],
    ["reset a password", () => a.send("POST", `/api/users/${ed}/reset-password`)]
  ];
  const state = () => JSON.stringify([db.prepare("SELECT id, role, password_hash, mfa_secret FROM users ORDER BY id").all(), db.prepare("SELECT * FROM role_permissions").all(), db.prepare("SELECT * FROM settings ORDER BY key").all(), activity(db).length]);
  const before = state();
  for (const [what, run] of actions) asked(await run(), what);
  asked(await a.send("POST", "/api/backup/restore", { backup: {}, dryRun: true }), "restore a backup");
  assert.equal(state(), before, "nothing changed and nothing was logged");

  assert.equal((await a.send("POST", STEP, { password: PW })).statusCode, 200);
  for (const [what, run] of actions) { const res = await run(); assert.ok(res.statusCode < 300, `${what}: ${res.statusCode} ${res.body.slice(0, 200)}`); }
  assert.equal((await a.send("POST", "/api/backup/restore", { backup: {}, dryRun: true })).statusCode, 400, "restore now reads the file");
});

test("everyday user management does not ask", async () => {
  const { app, db } = await setup();
  const ed = await addUser(db, "ed@example.com", "Editor");
  const a = await raw(app);
  assert.equal((await a.send("POST", "/api/users", { email: "m@example.com", name: "M", role: "Member", password: "long-enough-password" })).statusCode, 201);
  assert.equal((await a.send("PATCH", `/api/users/${ed}`, { active: false })).statusCode, 200);
  assert.equal((await a.send("PATCH", `/api/users/${ed}`, { role: "Editor" })).statusCode, 200, "the same role is not a change");
  assert.equal((await a.get("/api/users")).statusCode, 200);
  assert.equal((await a.get("/api/permissions")).statusCode, 200);
  // A role an Admin gave a sensitive right counts as sensitive too.
  db.prepare("INSERT INTO role_permissions (role, capability, allowed) VALUES ('Member', 'backup', 1)").run();
  asked(await a.send("POST", "/api/users", { email: "m2@example.com", name: "M2", role: "Member", password: "long-enough-password" }), "Member with backup rights");
});

test("the check lasts 10 minutes, belongs to one session, and people without the right still get a plain refusal", async () => {
  const { app, db } = await setup();
  const a = await raw(app), other = await raw(app);
  assert.equal((await a.get(STEP)).json().validForMs, 0);
  assert.equal((await a.send("POST", STEP, { password: PW })).json().validForMs, STEP_UP_MS);
  assert.equal((await a.get("/api/backup/export")).statusCode, 200);
  asked(await other.get("/api/backup/export"), "the same person's other session");
  db.prepare("UPDATE sessions SET stepped_up_at = ? WHERE stepped_up_at IS NOT NULL").run(Date.now() - STEP_UP_MS + 5000);
  assert.equal((await a.get("/api/backup/export")).statusCode, 200, "just inside 10 minutes");
  db.prepare("UPDATE sessions SET stepped_up_at = ? WHERE stepped_up_at IS NOT NULL").run(Date.now() - STEP_UP_MS - 1);
  asked(await a.get("/api/backup/export"), "after 10 minutes");

  await addUser(db, "ed@example.com", "Editor");
  const e = await raw(app, "ed@example.com");
  const denied = await e.get("/api/backup/export");
  assert.equal(denied.json().code, "forbidden");
  assert.equal((await app.inject({ method: "GET", url: STEP })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: STEP, payload: { password: PW }, cookies: { iqsig_sid: a.sid } })).statusCode, 403, "CSRF token required");
});

test("wrong passwords are logged, count toward the lockout, and a locked account cannot step up", async () => {
  const { app, db } = await setup();
  const a = await raw(app);
  for (let i = 0; i < 5; i++) {
    const res = await a.send("POST", STEP, { password: `wrong-${i}` });
    assert.equal(res.statusCode, 400);
    assert.ok(res.json().fields.password);
  }
  assert.equal((await a.send("POST", STEP, { password: PW })).statusCode, 423);
  asked(await a.get("/api/backup/export"), "still not confirmed");
  assert.equal(activity(db).filter(r => /^Identity check failed/.test(r.summary)).length, 5);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 423, "the same lock as sign-in");
});

test("with MFA on a code is needed: the password is not enough, a code works once, a recovery code works", async () => {
  const { app, db } = await setup();
  const id = adminId(db), a = await raw(app), secret = mfaOn(db, id);
  asked(await a.get("/api/backup/export"), "asks for a code", "mfa");
  assert.equal((await a.send("POST", STEP, { password: PW })).statusCode, 400);
  const code = totpAt(secret);
  assert.equal((await a.send("POST", STEP, { code })).statusCode, 200);
  assert.equal((await a.get("/api/backup/export")).statusCode, 200);
  assert.equal((await a.send("POST", STEP, { code })).statusCode, 400, "a code cannot be used twice");
  assert.ok((db.prepare("SELECT mfa_last_step FROM users WHERE id = ?").get(id) as any).mfa_last_step >= totpStep() - 1);

  db.prepare("UPDATE sessions SET stepped_up_at = NULL").run();
  const rc = "k7pq-m2xa-9tdf", norm = normalizeRecoveryCode(rc);
  assert.ok(norm, "a well-formed recovery code");
  db.prepare("INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)").run(id, crypto.createHash("sha256").update(norm!).digest("hex"));
  assert.equal((await a.send("POST", STEP, { code: rc })).statusCode, 200);
  assert.ok(activity(db).some(r => r.action === "mfa_recovery_used"));
  assert.equal((await a.send("POST", STEP, { code: rc })).statusCode, 400, "used up");
});

test("MFA set up inside the open session is not proof: the password is still asked", async () => {
  const { app, db } = await setup();
  const a = await raw(app);
  await new Promise(r => setTimeout(r, 5));
  const { secret } = (await a.send("POST", "/api/account/mfa/setup")).json();
  assert.equal((await a.send("POST", "/api/account/mfa/confirm", { code: totpAt(secret) })).statusCode, 200);
  asked(await a.get("/api/backup/export"), "password, not the new code");
  db.prepare("UPDATE users SET mfa_last_step = NULL").run();
  assert.equal((await a.send("POST", STEP, { code: totpAt(secret) })).statusCode, 400);
  assert.equal((await a.send("POST", STEP, { password: PW })).statusCode, 200);
});

test("an SSO-only Admin proves it with a sign-in from the last 10 minutes", async () => {
  const { app, db } = await setup();
  const a = await raw(app);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(SSO_ONLY_HASH, adminId(db));
  asked(await a.get("/api/backup/export"), "a password session is no proof here", "signin");
  db.prepare("UPDATE sessions SET auth_method = 'sso'").run();
  assert.equal((await a.get("/api/backup/export")).statusCode, 200);
  db.prepare("UPDATE sessions SET created_at = ?").run(Date.now() - STEP_UP_MS - 1);
  asked(await a.get("/api/backup/export"), "an older SSO session", "signin");
  assert.equal((await a.send("POST", STEP, { password: SSO_ONLY_HASH })).statusCode, 400);
});

test("Admins cannot use the admin resets on their own account, checked or not", async () => {
  const { app, db } = await setup();
  const id = await addUser(db, "admin2@example.com", "Admin");
  mfaOn(db, id);
  db.prepare("UPDATE users SET mfa_secret = NULL WHERE id = ?").run(id);
  const a = await raw(app, "admin2@example.com");
  for (const checked of [false, true]) {
    if (checked) assert.equal((await a.send("POST", STEP, { password: PW })).statusCode, 200);
    const pw = await a.send("POST", `/api/users/${id}/reset-password`), mfa = await a.send("POST", `/api/users/${id}/reset-mfa`);
    assert.deepEqual([pw.statusCode, pw.json().error], [400, OWN_PASSWORD_MSG]);
    assert.deepEqual([mfa.statusCode, mfa.json().error], [400, OWN_MFA_MSG]);
  }
  assert.equal((await tryLogin(app, "admin2@example.com", PW)).statusCode, 200);
  assert.equal((await a.send("POST", "/api/account/password", { currentPassword: PW, newPassword: "a-brand-new-passphrase" })).statusCode, 200, "the self-service way still works");
});

test("the browser asks once on step_up_required, repeats the same request, and does not loop", async () => {
  const core = fs.readFileSync(new URL("../public/core.js", import.meta.url), "utf8");
  const src = /^  App\.api = async \(method, url, body, extra\) => \{[\s\S]*?\n  \};\n  const rawApi = .*$/m.exec(core);
  assert.ok(src, "App.api found in core.js");
  const run = async (answer: boolean, unlocks: boolean) => {
    const calls: any[] = [], asks: string[] = [];
    let open = false;
    const reply = (status: number, data: unknown) => ({ ok: status < 300, status, headers: { get: () => "application/json" }, json: async () => data });
    const App: any = { csrf: "t", idleMs: () => 0, confirmIdentity: async (m: string) => { asks.push(m); open = answer && unlocks; return answer; } };
    vm.runInNewContext(src![0], { App, Error, String, JSON, Object, location: {}, fetch: async (url: string, o: any) => {
      calls.push([o.method, url, o.body]);
      return open ? reply(200, { done: true }) : reply(403, { error: "Enter your current password", code: "step_up_required", method: "password" });
    } });
    const out = await App.api("PUT", "/api/permissions", { a: 1 }).then((data: any) => ({ data }), (err: any) => ({ err }));
    return { out, calls, asks };
  };
  const yes = await run(true, true);
  assert.equal(yes.out.data.done, true);
  assert.deepEqual(yes.asks, ["password"]);
  assert.deepEqual(yes.calls, [["PUT", "/api/permissions", '{"a":1}'], ["PUT", "/api/permissions", '{"a":1}']]);
  const no = await run(false, false);
  assert.equal(no.calls.length, 1, "closing the prompt sends nothing more");
  assert.match(no.out.err.message, /nothing was changed/);
  const still = await run(true, false);
  assert.equal(still.asks.length, 1, "asked once only");
  assert.equal(still.out.err.status, 403);
});
