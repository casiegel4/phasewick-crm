// Welcome email (Phasewick, default off): config flags, HTML/text rendering + escaping, the
// POST /api/users wiring (must_change_password + sendWelcomeEmail), every failure mode, and the admin notice
// script injection in renderPage. Mirrored in app/test/welcome-email.test.ts (same assertions; this copy's
// setup() takes an explicit db, per worker/test/helpers.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { ADMIN, activity, addUser, login, openTestDb, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import { firstName, renderWelcome, sendWelcomeEmail, type Mailer, type MailMessage, type WelcomeAssets } from "../../app/src/welcome-email.js";

const parseJsonc = (raw: string): any => {
  const stripped = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*/g, m => (m.startsWith("//") ? "" : m));
  return JSON.parse(stripped);
};
const wranglerUrl = (name: string) => {
  const local = new URL("../" + name, import.meta.url);
  const fromApp = new URL("../../app/" + name, import.meta.url);
  return fs.existsSync(fileURLToPath(local)) ? local : fromApp;
};

const FAKE_ASSETS: WelcomeAssets = {
  guide: new TextEncoder().encode("%PDF-1.4 fake guide for tests"),
  mark: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
};
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

function fakeMailer(opts: { fail?: Error; hang?: boolean } = {}) {
  const calls: MailMessage[] = [];
  const mailer: Mailer = {
    async send(message) {
      calls.push(message);
      if (opts.hang) return new Promise<void>(() => {});
      if (opts.fail) throw opts.fail;
    }
  };
  return { mailer, calls };
}

const NEW_USER_BODY = { name: "Nina New", email: "nina@example.com", role: "Member", password: "starting-pass-12" };

// ---------- config ----------
test("welcome email config: defaults off; only 1/true/yes/on enable; invalid FROM/REPLY_TO fall back", () => {
  const base = loadConfig({});
  assert.equal(base.welcomeEmailEnabled, false);
  assert.equal(base.forcePasswordChangeOnCreate, false);
  assert.equal(base.welcomeEmailFrom, "welcome@crmpicks.org");
  assert.equal(base.welcomeEmailReplyTo, "");

  for (const v of ["1", "true", "yes", "on", "TRUE", "YES", "On"]) {
    assert.equal(loadConfig({ WELCOME_EMAIL_ENABLED: v }).welcomeEmailEnabled, true, v);
    assert.equal(loadConfig({ FORCE_PASSWORD_CHANGE_ON_CREATE: v }).forcePasswordChangeOnCreate, true, v);
  }
  for (const v of ["", "0", "false", "no", "off", "2", "enabled"]) {
    assert.equal(loadConfig({ WELCOME_EMAIL_ENABLED: v }).welcomeEmailEnabled, false, v);
    assert.equal(loadConfig({ FORCE_PASSWORD_CHANGE_ON_CREATE: v }).forcePasswordChangeOnCreate, false, v);
  }

  assert.equal(loadConfig({ WELCOME_EMAIL_FROM: "not-an-email" }).welcomeEmailFrom, "welcome@crmpicks.org");
  assert.equal(loadConfig({ WELCOME_EMAIL_FROM: "  " }).welcomeEmailFrom, "welcome@crmpicks.org");
  assert.equal(loadConfig({ WELCOME_EMAIL_FROM: "ops@welcome.example.com" }).welcomeEmailFrom, "ops@welcome.example.com");
  assert.equal(loadConfig({ WELCOME_EMAIL_REPLY_TO: "not an email" }).welcomeEmailReplyTo, "");
  assert.equal(loadConfig({ WELCOME_EMAIL_REPLY_TO: "help@welcome.example.com" }).welcomeEmailReplyTo, "help@welcome.example.com");
});

// ---------- wrangler ----------
test("wrangler: iqsig sets only FORCE_PASSWORD_CHANGE_ON_CREATE", () => {
  const iqsigRaw = fs.readFileSync(wranglerUrl("wrangler.jsonc"), "utf8");
  const iqsig = parseJsonc(iqsigRaw);

  // iqsig gets the account-setup half only (forced password change on new users), never auto-send: no
  // WELCOME_EMAIL_ENABLED, no send_email binding, and the build command carries no --email-assets.
  assert.equal(iqsig.vars?.WELCOME_EMAIL_ENABLED, undefined);
  assert.equal(iqsig.vars?.FORCE_PASSWORD_CHANGE_ON_CREATE, "1");
  assert.equal(iqsig.send_email, undefined);
  assert.equal(iqsig.build?.command, "node scripts/build-assets.mjs");
  assert.doesNotMatch(iqsigRaw, /WELCOME_EMAIL|send_email|email-assets/);
});

// ---------- renderPage injection ----------
test("renderPage injects /welcome-email-ui.js only when welcomeEmailEnabled is on; flag off matches default HTML; login/logout never include it", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const offExplicit = renderPage("index.html", { ...base, welcomeEmailEnabled: false });
  assert.ok(!off.includes("welcome-email-ui.js"));
  assert.equal(off, offExplicit, "explicit false is byte-identical to unset");

  const on = renderPage("index.html", { ...base, welcomeEmailEnabled: true });
  assert.match(on, /<script src="\/welcome-email-ui\.js\?v=[0-9a-f]+"><\/script>\n<\/body>/);
  assert.equal(on.replace(/\n {2}<script src="\/welcome-email-ui\.js\?v=[0-9a-f]+"><\/script>/, ""), off);

  assert.ok(!renderPage("login.html", { ...base, welcomeEmailEnabled: true }).includes("welcome-email-ui.js"));
  assert.ok(!renderPage("logout.html", { ...base, welcomeEmailEnabled: true }).includes("welcome-email-ui.js"));
});

test("authenticated home: flag off has no script; flag on has it, hash-normalized otherwise identical", async () => {
  const hashNorm = (s: string) => s.replace(/\?v=[0-9a-f]+/g, "?v=");
  const off = await setup();
  const a = await login(off.app, ADMIN);
  const homeOff = (await a.get("/")).body as string;
  assert.ok(!homeOff.includes("welcome-email-ui.js"));

  const on = await setup({ welcomeEmailEnabled: true });
  const b = await login(on.app, ADMIN);
  const homeOn = (await b.get("/")).body as string;
  assert.match(homeOn, /<script src="\/welcome-email-ui\.js\?v=[0-9a-f]+"><\/script>\n<\/body>/);
  assert.equal(hashNorm(homeOn).replace(/\n {2}<script src="\/welcome-email-ui\.js\?v="><\/script>/, ""), hashNorm(homeOff));
});

// ---------- firstName / renderWelcome ----------
test("firstName: first whitespace token, fallback 'there'", () => {
  assert.equal(firstName("Nina New"), "Nina");
  assert.equal(firstName("  Nina   New  "), "Nina");
  assert.equal(firstName(""), "there");
  assert.equal(firstName("   "), "there");
});

test("renderWelcome: escapes every substituted value in html, leaves text verbatim, no leftover placeholders", () => {
  const name = `<img src=x onerror=alert(1)>`;
  const password = `a&b<c>"d'`;
  const { html, text } = renderWelcome({
    firstName: firstName(name), email: "nina@example.com", tempPassword: password,
    signInUrl: "https://iqsig.crmpicks.org", replyToConfigured: false
  });
  assert.ok(!html.includes(password), "raw password must not appear unescaped in html");
  assert.ok(!html.includes("<img src=x"), "the malicious name must not appear as a live tag (the template's own cid: images are fine)");
  assert.equal(firstName(name), "<img");
  assert.ok(html.includes("&lt;img"));
  assert.ok(html.includes("a&amp;b&lt;c&gt;&quot;d&#39;"));
  assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);
  assert.ok(html.includes("nina@example.com"));
  assert.ok(html.includes("iqsig.crmpicks.org"));
  assert.match(html, /contact your Phasewick administrator/);

  assert.ok(text.includes(password), "text alternative keeps the password verbatim");
  assert.ok(text.includes(firstName(name)));
  assert.ok(text.includes("nina@example.com"));
  assert.ok(text.includes("https://iqsig.crmpicks.org"));
  assert.match(text, /This is an automated message from Phasewick/);
});

test("renderWelcome: help line mentions reply only when replyToConfigured", () => {
  const opts = { firstName: "Nina", email: "n@example.com", tempPassword: "x", signInUrl: "https://iqsig.crmpicks.org" };
  assert.match(renderWelcome({ ...opts, replyToConfigured: true }).html, /reply to this email/);
  assert.doesNotMatch(renderWelcome({ ...opts, replyToConfigured: false }).html, /reply to this email/);
});

// ---------- Phasewick brand: never another product's copy ----------

test("renderWelcome: phasewick brand renders Phasewick copy, escapes values, no leftover placeholders", () => {
  const name = `<img src=x onerror=alert(1)>`;
  const password = `a&b<c>"d'`;
  const { html, text } = renderWelcome({
    firstName: firstName(name), email: "nina@example.com", tempPassword: password,
    signInUrl: "https://iqsig.crmpicks.org", replyToConfigured: false, brand: "phasewick"
  });
  assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);
  assert.ok(!html.includes(password), "raw password must not appear unescaped in html");
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img"));
  assert.ok(html.includes("a&amp;b&lt;c&gt;&quot;d&#39;"));
  assert.ok(html.includes("nina@example.com"));
  assert.ok(html.includes("iqsig.crmpicks.org"));
  assert.match(html, /Welcome to Phasewick/);
  assert.match(html, /Sign in to Phasewick/);
  assert.match(html, /cid:phasewick-mark/);
  assert.match(html, /contact your Phasewick administrator/);
  assert.match(html, /This is an automated message from Phasewick/);

  assert.ok(text.includes(password), "text alternative keeps the password verbatim");
  assert.ok(text.includes("nina@example.com"));
  assert.ok(text.includes("https://iqsig.crmpicks.org"));
  assert.match(text, /This is an automated message from Phasewick/);
});

test("renderWelcome: phasewick help line mentions reply only when replyToConfigured", () => {
  const opts = { firstName: "Nina", email: "n@example.com", tempPassword: "x", signInUrl: "https://iqsig.crmpicks.org", brand: "phasewick" as const };
  assert.match(renderWelcome({ ...opts, replyToConfigured: true }).html, /reply to this email/);
  assert.doesNotMatch(renderWelcome({ ...opts, replyToConfigured: false }).html, /reply to this email/);
});

// ---------- sendWelcomeEmail direct unit tests (failure modes) ----------
test("sendWelcomeEmail: no mailer -> no_mailer; loadAssets undefined -> no_assets", async () => {
  const config = { welcomeEmailFrom: "welcome@crmpicks.org", welcomeEmailReplyTo: "", publicUrl: "https://iqsig.crmpicks.org" };
  const noMailer = await sendWelcomeEmail({ loadAssets: () => FAKE_ASSETS }, config, { name: "Nina", email: "n@example.com" }, "pw");
  assert.deepEqual(noMailer, { sent: false, reason: "no_mailer" });

  const { mailer } = fakeMailer();
  const noAssets = await sendWelcomeEmail({ mailer, loadAssets: () => undefined }, config, { name: "Nina", email: "n@example.com" }, "pw");
  assert.deepEqual(noAssets, { sent: false, reason: "no_assets" });

  const noLoadAssets = await sendWelcomeEmail({ mailer }, config, { name: "Nina", email: "n@example.com" }, "pw");
  assert.deepEqual(noLoadAssets, { sent: false, reason: "no_assets" });
});

test("sendWelcomeEmail: a never-resolving mailer with a small timeoutMs resolves {sent:false, reason:'timeout'}", async () => {
  const config = { welcomeEmailFrom: "welcome@crmpicks.org", welcomeEmailReplyTo: "", publicUrl: "https://iqsig.crmpicks.org" };
  const { mailer } = fakeMailer({ hang: true });
  const result = await sendWelcomeEmail({ mailer, loadAssets: () => FAKE_ASSETS, timeoutMs: 20 }, config, { name: "Nina", email: "n@example.com" }, "pw");
  assert.deepEqual(result, { sent: false, reason: "timeout" });
});

test("sendWelcomeEmail: the Phasewick email is sent for iqsig.crmpicks.org and for an unset publicUrl", async () => {
  const base = { welcomeEmailFrom: "welcome@crmpicks.org", welcomeEmailReplyTo: "" };

  const { mailer: unsetMailer, calls: unsetCalls } = fakeMailer();
  await sendWelcomeEmail({ mailer: unsetMailer, loadAssets: () => FAKE_ASSETS }, { ...base, publicUrl: "" }, { name: "Nina", email: "n@example.com" }, "pw");
  assert.equal(unsetCalls[0].subject, "Welcome to Phasewick", "an unset publicUrl uses the Phasewick email");

  const { mailer: phasewickMailer, calls: phasewickCalls } = fakeMailer();
  await sendWelcomeEmail({ mailer: phasewickMailer, loadAssets: () => FAKE_ASSETS }, { ...base, publicUrl: "https://iqsig.crmpicks.org" }, { name: "Nina", email: "n@example.com" }, "pw");
  const msg = phasewickCalls[0];
  assert.equal(msg.subject, "Welcome to Phasewick");
  assert.equal(msg.from.name, "Phasewick");
  assert.equal(msg.attachments.length, 2);
  assert.equal(msg.attachments.find(a => a.contentId === "phasewick-mark")?.disposition, "inline");
  assert.equal(msg.attachments.find(a => a.filename === "Phasewick-Guide.pdf")?.disposition, "attachment");
});

test("sendWelcomeEmail: phasewick sends fine with guide+mark assets", async () => {
  const iqsigConfig = { welcomeEmailFrom: "welcome@crmpicks.org", welcomeEmailReplyTo: "", publicUrl: "https://iqsig.crmpicks.org" };
  const { mailer } = fakeMailer();
  const ok = await sendWelcomeEmail({ mailer, loadAssets: () => FAKE_ASSETS }, iqsigConfig, { name: "Nina", email: "n@example.com" }, "pw");
  assert.deepEqual(ok, { sent: true });
});

// ---------- POST /api/users ----------
test("flag off (mailer present): response shape unchanged, mailer never called, must_change_password stays 0, user works normally", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup({ welcomeEmailEnabled: false, forcePasswordChangeOnCreate: false }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);
  const res = await admin.send("POST", "/api/users", NEW_USER_BODY);
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  assert.equal("welcomeEmail" in body, false);
  assert.deepEqual(Object.keys(body).sort(), ["active", "createdAt", "email", "hasPassword", "id", "isOwner", "lockedUntil", "mfa", "name", "role", "sso"].sort());
  assert.equal(calls.length, 0);
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(NEW_USER_BODY.email) as any).must_change_password, 0);

  const nu = await login(app, NEW_USER_BODY.email, NEW_USER_BODY.password);
  assert.equal((await nu.get("/api/auth/me")).json().user.mustChangePassword, false);
  assert.equal((await nu.get("/api/pursuits")).statusCode, 200);
});

test("renderPage/index.html with the flag off still omits the script even when a mailer and loadAssets are injected", async () => {
  const { mailer } = fakeMailer();
  const { app } = await setup({}, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const a = await login(app, ADMIN);
  assert.ok(!(await a.get("/")).body.toString().includes("welcome-email-ui.js"));
});

test("flag on: mailer called once with the right shape; 201 includes welcomeEmail {sent:true}; must_change_password=1; password never logged or stored in plaintext", async (t) => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);

  const logSpy = t.mock.method(console, "log");
  const errSpy = t.mock.method(console, "error");
  const warnSpy = t.mock.method(console, "warn");
  const infoSpy = t.mock.method(console, "info");
  const res = await admin.send("POST", "/api/users", NEW_USER_BODY);
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  assert.deepEqual(body.welcomeEmail, { sent: true });

  assert.equal(calls.length, 1);
  const msg = calls[0];
  assert.equal(msg.to, NEW_USER_BODY.email);
  assert.deepEqual(msg.from, { email: "welcome@crmpicks.org", name: "Phasewick" });
  assert.equal(msg.subject, "Welcome to Phasewick");
  assert.ok(msg.html.includes("Nina"));
  assert.ok(msg.html.includes(NEW_USER_BODY.email));
  assert.ok(msg.html.includes(NEW_USER_BODY.password));
  assert.ok(msg.html.includes("https://"));
  assert.doesNotMatch(msg.html, /\{\{[a-z_]+\}\}/);
  assert.ok(msg.text.includes(NEW_USER_BODY.email));
  assert.ok(msg.text.includes(NEW_USER_BODY.password));

  assert.equal(msg.attachments.length, 2);
  const pdf = msg.attachments.find(a => a.filename === "Phasewick-Guide.pdf")!;
  assert.equal(pdf.type, "application/pdf");
  assert.equal(pdf.disposition, "attachment");
  assert.ok(pdf.content.length > 0);
  const mark = msg.attachments.find(a => a.contentId === "phasewick-mark")!;
  assert.equal(mark.disposition, "inline");
  assert.equal(mark.type, "image/png");

  const row = db.prepare("SELECT * FROM users WHERE email = ?").get(NEW_USER_BODY.email) as any;
  assert.equal(row.must_change_password, 1);
  assert.ok(!String(row.password_hash).includes(NEW_USER_BODY.password));

  for (const entry of activity(db)) assert.ok(!JSON.stringify(entry).includes(NEW_USER_BODY.password), JSON.stringify(entry));
  for (const spy of [logSpy, errSpy, warnSpy, infoSpy]) {
    for (const call of spy.mock.calls) assert.ok(!call.arguments.some(a => String(a).includes(NEW_USER_BODY.password)));
  }

  const nu = await login(app, NEW_USER_BODY.email, NEW_USER_BODY.password);
  assert.equal((await nu.get("/api/auth/me")).json().user.mustChangePassword, true);
});

test("flag on: a user name and password containing HTML stay escaped in the sent html but verbatim in the text", async () => {
  const { mailer, calls } = fakeMailer();
  const { app } = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);
  const body = { name: "A B", email: "ab@example.com", role: "Member", password: `a&b<c>"d'xyz1` };
  const res = await admin.send("POST", "/api/users", body);
  assert.equal(res.statusCode, 201, res.body);
  const msg = calls[0];
  assert.ok(!msg.html.includes(body.password));
  assert.ok(msg.html.includes("a&amp;b&lt;c&gt;&quot;d&#39;xyz1"));
  assert.ok(msg.text.includes(body.password));
});

test("send failure: mailer rejects with an error echoing the password/recipient -> 201, user created, welcomeEmail send_failed, nothing sensitive logged", async (t) => {
  const body = NEW_USER_BODY;
  const leaky = new Error(`SMTP rejected to=${body.email} password=${body.password}`);
  const { mailer } = fakeMailer({ fail: leaky });
  const { app, db } = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);

  const errSpy = t.mock.method(console, "error");
  const logSpy = t.mock.method(console, "log");
  const res = await admin.send("POST", "/api/users", body);
  assert.equal(res.statusCode, 201, res.body);
  assert.deepEqual(res.json().welcomeEmail, { sent: false, reason: "send_failed" });
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(body.email) as any).must_change_password, 1);

  for (const spy of [errSpy, logSpy]) {
    for (const call of spy.mock.calls) {
      for (const arg of call.arguments) {
        assert.ok(!String(arg).includes(body.password), "password must never be logged");
        assert.ok(!String(arg).includes(body.email), "recipient address must never be logged");
      }
    }
  }

  const nu = await login(app, body.email, body.password);
  assert.equal(nu.sid.length > 0, true);
});

test("no_mailer and no_assets failures still create the user with must_change_password=1", async () => {
  const noMailer = await setup({ welcomeEmailEnabled: true }, openTestDb(), { loadAssets: () => FAKE_ASSETS });
  const admin1 = await login(noMailer.app, ADMIN);
  const r1 = await admin1.send("POST", "/api/users", { ...NEW_USER_BODY, email: "u1@example.com" });
  assert.equal(r1.statusCode, 201);
  assert.deepEqual(r1.json().welcomeEmail, { sent: false, reason: "no_mailer" });
  assert.equal((noMailer.db.prepare("SELECT must_change_password FROM users WHERE email = ?").get("u1@example.com") as any).must_change_password, 1);

  const { mailer } = fakeMailer();
  const noAssets = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => undefined });
  const admin2 = await login(noAssets.app, ADMIN);
  const r2 = await admin2.send("POST", "/api/users", { ...NEW_USER_BODY, email: "u2@example.com" });
  assert.equal(r2.statusCode, 201);
  assert.deepEqual(r2.json().welcomeEmail, { sent: false, reason: "no_assets" });
  assert.equal((noAssets.db.prepare("SELECT must_change_password FROM users WHERE email = ?").get("u2@example.com") as any).must_change_password, 1);
});

test("no send on non-Admin 403, validation 400, duplicate email 400", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);
  const memberId = await addUser(db, "member@example.com", "Member");
  const member = await login(app, "member@example.com");

  assert.equal((await member.send("POST", "/api/users", NEW_USER_BODY)).statusCode, 403);
  assert.equal((await admin.send("POST", "/api/users", { name: "", email: "bad", role: "Member", password: "x" })).statusCode, 400);
  assert.equal((await admin.send("POST", "/api/users", NEW_USER_BODY)).statusCode, 201);
  assert.equal((await admin.send("POST", "/api/users", NEW_USER_BODY)).statusCode, 400);
  void memberId;
  assert.equal(calls.length, 1, "only the one successful creation sends an email");
});

test("FORCE_PASSWORD_CHANGE_ON_CREATE alone (welcome off): must_change_password=1 and no email sent", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup({ welcomeEmailEnabled: false, forcePasswordChangeOnCreate: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);
  const res = await admin.send("POST", "/api/users", NEW_USER_BODY);
  assert.equal(res.statusCode, 201, res.body);
  assert.equal("welcomeEmail" in res.json(), false);
  assert.equal(calls.length, 0);
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(NEW_USER_BODY.email) as any).must_change_password, 1);
});

test("POST /api/users/:id/reset-password still returns {tempPassword}, sends no email, does not set must_change_password", async () => {
  const { mailer, calls } = fakeMailer();
  const { app, db } = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);
  const created = await admin.send("POST", "/api/users", NEW_USER_BODY);
  assert.equal(created.statusCode, 201);
  calls.length = 0;
  db.prepare("UPDATE users SET must_change_password = 0 WHERE email = ?").run(NEW_USER_BODY.email);
  const id = (db.prepare("SELECT id FROM users WHERE email = ?").get(NEW_USER_BODY.email) as any).id;
  const res = await admin.send("POST", `/api/users/${id}/reset-password`);
  assert.equal(res.statusCode, 200, res.body);
  assert.ok(typeof res.json().tempPassword === "string" && res.json().tempPassword.length > 0);
  assert.equal(calls.length, 0, "reset-password never sends an email");
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(id) as any).must_change_password, 0);
});

// ---------- forced password change end-to-end ----------
test("forced change end-to-end: new user is gated until POST /api/account/password, then unblocked", async () => {
  const { mailer } = fakeMailer();
  const { app, db } = await setup({ welcomeEmailEnabled: true }, openTestDb(), { mailer, loadAssets: () => FAKE_ASSETS });
  const admin = await login(app, ADMIN);
  const created = await admin.send("POST", "/api/users", NEW_USER_BODY);
  assert.equal(created.statusCode, 201, created.body);

  const nu = await login(app, NEW_USER_BODY.email, NEW_USER_BODY.password);
  assert.equal((await nu.get("/api/auth/me")).json().user.mustChangePassword, true);
  assert.equal((await nu.get("/api/pursuits")).statusCode, 403);
  assert.equal((await nu.get("/api/pursuits")).json().code, "password_change_required");

  // Allow-listed routes still work while gated.
  assert.equal((await nu.get("/api/auth/me")).statusCode, 200);
  assert.equal((await nu.get("/api/account/security")).statusCode, 200);

  const reused = await nu.send("POST", "/api/account/password", { currentPassword: NEW_USER_BODY.password, newPassword: NEW_USER_BODY.password });
  assert.equal(reused.statusCode, 400);

  const NEW_PW = "Changed-passphrase-2!";
  const changed = await nu.send("POST", "/api/account/password", { currentPassword: NEW_USER_BODY.password, newPassword: NEW_PW });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal((db.prepare("SELECT must_change_password FROM users WHERE email = ?").get(NEW_USER_BODY.email) as any).must_change_password, 0);

  assert.equal((await nu.get("/api/pursuits")).statusCode, 200);
  assert.equal((await nu.get("/api/auth/me")).json().user.mustChangePassword, false);
  assert.equal((await nu.send("POST", "/api/auth/logout")).statusCode, 200);
});
