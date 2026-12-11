import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ADMIN, PW, activity, addUser, login, setup } from "./helpers.js";
import { APP_ROOT } from "../src/config.js";

// In-platform user creation (Settings > Users). The starting password is the process test passphrase plus a
// suffix. Assertions compare booleans so a failure does not print it.
const START = PW + "-create";
const EMAIL = "new.person@example.test";

const userCount = (db: { prepare: (q: string) => { get: (...a: unknown[]) => any } }) =>
  (db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number }).n;

test("Admin creates a user: validation, unique email, hashed password, no escalation, and the account can sign in", async () => {
  const { app, db } = await setup();
  await addUser(db, "mgr@example.com", "Manager");
  await addUser(db, "ed@example.com", "Editor");
  await addUser(db, "mem@example.com", "Member");
  await addUser(db, "view@example.com", "Viewer");
  const admin = await login(app, ADMIN);
  const before = userCount(db);
  const body = {
    email: "  New.Person@Example.test  ", name: "  Fictional Person  ", role: "Viewer", password: START,
    password_hash: "not-a-hash", active: false, id: 1
  };

  for (const [role, email] of [["Manager", "mgr@example.com"], ["Editor", "ed@example.com"], ["Member", "mem@example.com"], ["Viewer", "view@example.com"]] as const) {
    const c = await login(app, email);
    const res = await c.send("POST", "/api/users", { email: `from-${role.toLowerCase()}@example.test`, name: "X", role: "Admin", password: START });
    assert.equal(res.statusCode, 403, role);
    assert.equal(res.json().code, "forbidden", role);
  }
  assert.equal(userCount(db), before, "denied creates write no user");
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const anon = await app.inject({ method: "POST", url: "/api/users", payload: body, headers: { "x-csrf-token": pre.json().csrfToken }, cookies: { iqsig_csrf: pre.json().csrfToken } });
  assert.equal(anon.statusCode, 401, "a form token without a session is not a login");
  const noCsrf = await app.inject({ method: "POST", url: "/api/users", payload: body, cookies: { iqsig_sid: admin.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");

  const bad = async (extra: Record<string, unknown>, field: string) => {
    const res = await admin.send("POST", "/api/users", { ...body, ...extra });
    assert.equal(res.statusCode, 400, field);
    assert.equal(typeof res.json().fields[field], "string", field);
    assert.equal(JSON.stringify(res.json()).includes(START), false);
  };
  await bad({ email: "not-an-email" }, "email");
  await bad({ email: "a@b." + "c".repeat(200) }, "email");
  await bad({ name: " " }, "name");
  await bad({ name: "n".repeat(121) }, "name");
  await bad({ role: "Owner" }, "role");
  await bad({ role: "admin" }, "role");
  await bad({ password: "short" }, "password");
  await bad({ password: "p".repeat(257) }, "password");
  assert.equal(userCount(db), before);

  const made = await admin.send("POST", "/api/users", body);
  assert.equal(made.statusCode, 201);
  const user = made.json();
  assert.equal(user.email, EMAIL);
  assert.equal(user.name, "Fictional Person");
  assert.equal(user.role, "Viewer");
  assert.equal(user.active, true);
  assert.notEqual(user.id, 1);
  for (const key of ["password", "password_hash", "tempPassword"]) assert.equal(Object.hasOwn(user, key), false, key);
  assert.equal(JSON.stringify(user).includes(START), false);
  assert.equal(userCount(db), before + 1);

  const row = db.prepare("SELECT id, email, role, active, password_hash FROM users WHERE id = ?").get(user.id) as any;
  assert.equal(row.email, EMAIL);
  assert.equal(row.role, "Viewer");
  assert.equal(row.active, 1);
  assert.equal(row.password_hash === START, false);
  assert.equal(row.password_hash.includes(START), false);
  assert.equal(/^(scrypt|pbkdf2)\$/.test(row.password_hash), true);
  const log = activity(db).filter(r => r.action === "user_create" && r.entity_id === String(user.id));
  assert.equal(log.length, 1);
  assert.equal(JSON.stringify(log[0]).includes(START), false);
  assert.deepEqual(JSON.parse(log[0].changes), { email: EMAIL, name: "Fictional Person", role: "Viewer" });

  const dup = await admin.send("POST", "/api/users", { email: "NEW.PERSON@example.test", name: "Other", role: "Admin", password: START });
  assert.equal(dup.statusCode, 400);
  assert.equal(typeof dup.json().fields.email, "string");
  assert.equal((db.prepare("SELECT role FROM users WHERE email = ?").get(EMAIL) as any).role, "Viewer", "a duplicate email does not change the role");
  assert.equal(userCount(db), before + 1);

  const session = await login(app, EMAIL, START);
  assert.equal((await session.get("/api/auth/me")).json().user.role, "Viewer");
  const write = await session.send("POST", "/api/partners", { name: "Fictional Viewer Co" });
  assert.equal(write.statusCode, 403);
  assert.equal(write.json().code, "forbidden");
  const escalate = await session.send("PATCH", `/api/users/${user.id}`, { role: "Admin" });
  assert.equal(escalate.statusCode, 403);
  assert.equal((db.prepare("SELECT role FROM users WHERE id = ?").get(user.id) as any).role, "Viewer");

  const again = await admin.send("POST", "/api/users", { email: "second.person@example.test", name: "Second Person", role: "Admin", password: START });
  assert.equal(again.statusCode, 201);
  assert.equal(again.json().role, "Admin");
  const second = await login(app, "second.person@example.test", START);
  assert.equal((await second.get("/api/users")).statusCode, 200, "an Admin created in the app can manage users");
  assert.equal((await second.send("POST", "/api/users", { email: "third.person@example.test", name: "Third", role: "Member", password: START })).statusCode, 201);
});

test("the New user form shares the starting password directly and does not send a message", () => {
  const client = fs.readFileSync(path.join(APP_ROOT, "public", "client.js"), "utf8");
  const fn = client.slice(client.indexOf('actions["new-user"]'), client.indexOf("// ================= our profile"));
  assert.ok(fn.includes("new-user"));
  assert.match(fn, /Share the starting password with the person directly, not by email/);
  assert.match(fn, /POST", "\/api\/users"/);
  assert.equal(/mailto:|sendMail|fetch\(|localStorage|sessionStorage|navigator\.sendBeacon/.test(fn), false);
  assert.equal(fn.includes("A.toast(`Created ${x.email}`)"), true);
});
