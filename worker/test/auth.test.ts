import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, addUser, login, setup, tryLogin } from "./helpers.js";
import { DUMMY_HASH, hashPassword, needsRehash, pbkdf2Iterations, setPbkdf2Iterations, verifyPassword } from "../src/security.js";

test("pbkdf2 hashes verify and never store the password", async () => {
  const h = await hashPassword("correct horse battery staple");
  assert.match(h, /^pbkdf2\$100000\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/);
  assert.ok(!h.includes("correct horse"));
  assert.equal(await verifyPassword("correct horse battery staple", h), true);
  assert.equal(await verifyPassword("wrong", h), false);
});

test("malformed and legacy scrypt hashes never verify; DUMMY_HASH is a well-formed pbkdf2 hash", async () => {
  const legacy = "scrypt$16384$8$1$c2FsdHNhbHRzYWx0c2FsdA==$" + Buffer.alloc(64, 1).toString("base64");
  for (const bad of [legacy, "", "pbkdf2$", "pbkdf2$abc$x$y", "pbkdf2$100000$!!$!!", "pbkdf2$999999999$c2FsdA==$" + Buffer.alloc(32).toString("base64"), "pbkdf2$1000$c2FsdA==$c2hvcnQ="]) {
    assert.equal(await verifyPassword("anything", bad), false, bad);
  }
  assert.match(DUMMY_HASH, new RegExp(`^pbkdf2\\$${pbkdf2Iterations()}\\$`));
  assert.equal(await verifyPassword("anything", DUMMY_HASH), false);
});

test("a hash with fewer iterations still verifies and is upgraded after a successful sign-in", async () => {
  const { app, db } = await setup();
  setPbkdf2Iterations(1000);
  try {
    await addUser(db, "old@example.com", "Editor");
  } finally {
    setPbkdf2Iterations(undefined);
  }
  const before = (db.prepare("SELECT password_hash FROM users WHERE email = ?").get("old@example.com") as any).password_hash;
  assert.match(before, /^pbkdf2\$1000\$/);
  assert.equal(needsRehash(before), true);
  assert.equal((await tryLogin(app, "old@example.com", PW)).statusCode, 200);
  const after = (db.prepare("SELECT password_hash FROM users WHERE email = ?").get("old@example.com") as any).password_hash;
  assert.match(after, /^pbkdf2\$100000\$/);
  assert.equal(needsRehash(after), false);
  assert.equal((await tryLogin(app, "old@example.com", PW)).statusCode, 200);
});

test("login sets an httpOnly SameSite session cookie and /me works", async () => {
  const { app } = await setup();
  const res = await tryLogin(app, ADMIN, PW);
  assert.equal(res.statusCode, 200);
  const cookie = String(res.headers["set-cookie"]);
  assert.match(cookie, /iqsig_sid=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const c = await login(app, ADMIN);
  const me = await c.get("/api/auth/me");
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.role, "Admin");
});

test("API requires a session", async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ method: "GET", url: "/api/partners" })).statusCode, 401);
  const page = await app.inject({ method: "GET", url: "/" });
  assert.equal(page.statusCode, 302);
  assert.equal(page.headers.location, "/login");
});

test("state-changing requests without a CSRF token are rejected", async () => {
  const { app } = await setup();
  const noToken = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN, password: PW } });
  assert.equal(noToken.statusCode, 403);
  const c = await login(app, ADMIN);
  const bad = await app.inject({ method: "POST", url: "/api/partners", payload: { name: "X" }, cookies: { iqsig_sid: c.sid }, headers: { "x-csrf-token": "wrong" } });
  assert.equal(bad.statusCode, 403);
  const missing = await app.inject({ method: "POST", url: "/api/partners", payload: { name: "X" }, cookies: { iqsig_sid: c.sid } });
  assert.equal(missing.statusCode, 403);
});

test("five failed attempts lock the account for 15 minutes, even with the right password", async () => {
  const { app, db } = await setup();
  await addUser(db, "lock@example.com", "Editor");
  for (let i = 0; i < 4; i++) assert.equal((await tryLogin(app, "lock@example.com", "nope-nope-nope")).statusCode, 401);
  assert.equal((await tryLogin(app, "lock@example.com", "nope-nope-nope")).statusCode, 401);
  const locked = await tryLogin(app, "lock@example.com", PW);
  assert.equal(locked.statusCode, 423);
  assert.match(locked.json().error, /locked/);
  const row = db.prepare("SELECT locked_until FROM users WHERE email = ?").get("lock@example.com") as any;
  const mins = (row.locked_until - Date.now()) / 60000;
  assert.ok(mins > 14 && mins <= 15, `lock lasts ~15 min, got ${mins}`);
  const log = activity(db);
  assert.ok(log.some(r => r.action === "lockout" && r.user_email === "lock@example.com"));
  assert.ok(log.filter(r => r.action === "failed_login").length >= 6);
  // Expired lock lets the user in again.
  db.prepare("UPDATE users SET locked_until = ? WHERE email = ?").run(Date.now() - 1000, "lock@example.com");
  assert.equal((await tryLogin(app, "lock@example.com", PW)).statusCode, 200);
});

test("login is rate limited per IP", async () => {
  const { app } = await setup({ loginRateLimit: 3 });
  for (let i = 0; i < 3; i++) assert.equal((await tryLogin(app, "nobody@example.com", "x")).statusCode, 401);
  assert.equal((await tryLogin(app, "nobody@example.com", "x")).statusCode, 429);
});

test("logout ends the session and is logged", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN);
  assert.equal((await c.send("POST", "/api/auth/logout")).statusCode, 200);
  assert.equal((await c.get("/api/auth/me")).statusCode, 401);
  const actions = activity(db).map(r => r.action);
  assert.ok(actions.includes("login") && actions.includes("logout"));
});

test("only Admin can create users and change roles", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const ed = await login(app, "ed@example.com");
  assert.equal((await ed.send("POST", "/api/users", { email: "x@example.com", name: "X", role: "Viewer", password: "long-enough-password" })).statusCode, 403);
  const admin = await login(app, ADMIN);
  const weak = await admin.send("POST", "/api/users", { email: "x@example.com", name: "X", role: "Viewer", password: "short" });
  assert.equal(weak.statusCode, 400);
  const made = await admin.send("POST", "/api/users", { email: "x@example.com", name: "X", role: "Viewer", password: "long-enough-password" });
  assert.equal(made.statusCode, 201);
  assert.equal(made.json().password_hash, undefined);
  const id = made.json().id;
  const promoted = await admin.send("PATCH", `/api/users/${id}`, { role: "Member" });
  assert.equal(promoted.json().role, "Member");
  const adminId = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id;
  assert.equal((await admin.send("PATCH", `/api/users/${adminId}`, { role: "Viewer" })).statusCode, 400, "cannot remove the last admin");
});

test("pre-login CSRF token is reused while the cookie is present, so a second tab does not break the first", async () => {
  const { app } = await setup();
  const a = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const tokenA = a.json().csrfToken;
  assert.ok(tokenA);
  const b = await app.inject({ method: "GET", url: "/api/auth/csrf", cookies: { iqsig_csrf: tokenA } });
  assert.equal(b.json().csrfToken, tokenA);
  assert.match(String(b.headers["set-cookie"]), new RegExp(`iqsig_csrf=${tokenA}`));
  const page = await app.inject({ method: "GET", url: "/login", cookies: { iqsig_csrf: tokenA } });
  assert.equal(page.statusCode, 200);
  assert.match(String(page.headers["set-cookie"]), new RegExp(`iqsig_csrf=${tokenA}`));
  const fresh = await app.inject({ method: "GET", url: "/login" });
  assert.match(String(fresh.headers["set-cookie"]), /iqsig_csrf=[^;]+/);
});

test("two login tabs: tab one still signs in after tab two loads the page and fetches a token", async () => {
  const { app } = await setup();
  const first = await app.inject({ method: "GET", url: "/login" });
  const cookie = String(first.headers["set-cookie"]).match(/iqsig_csrf=([^;]+)/)![1];
  const tab1 = (await app.inject({ method: "GET", url: "/api/auth/csrf", cookies: { iqsig_csrf: cookie } })).json().csrfToken;
  const second = await app.inject({ method: "GET", url: "/login", cookies: { iqsig_csrf: cookie } });
  const cookie2 = String(second.headers["set-cookie"]).match(/iqsig_csrf=([^;]+)/)![1];
  const tab2 = (await app.inject({ method: "GET", url: "/api/auth/csrf", cookies: { iqsig_csrf: cookie2 } })).json().csrfToken;
  assert.equal(tab1, tab2);
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN, password: PW }, headers: { "x-csrf-token": tab1 }, cookies: { iqsig_csrf: cookie2 } });
  assert.equal(res.statusCode, 200);
  const set = (res.headers["set-cookie"] as string[]).join("\n");
  assert.match(set, /iqsig_sid=/);
  assert.match(set, /iqsig_csrf=;/);
  assert.notEqual(res.json().csrfToken, tab1);
});

test("a missing or wrong pre-login CSRF token is rejected with code csrf", async () => {
  const { app } = await setup();
  const token = (await app.inject({ method: "GET", url: "/api/auth/csrf" })).json().csrfToken;
  const payload = { email: ADMIN, password: PW };
  const missing = await app.inject({ method: "POST", url: "/api/auth/login", payload, cookies: { iqsig_csrf: token } });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().code, "csrf");
  const wrong = await app.inject({ method: "POST", url: "/api/auth/login", payload, headers: { "x-csrf-token": "nope" }, cookies: { iqsig_csrf: token } });
  assert.equal(wrong.statusCode, 403);
  assert.equal(wrong.json().code, "csrf");
});
