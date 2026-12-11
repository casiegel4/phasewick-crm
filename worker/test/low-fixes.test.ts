import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, addUser, login, setup, tryLogin } from "./helpers.js";
import { openTestDb } from "./helpers.js";
import { seedDatabase } from "../src/seed.js";
import { createLoginLimiter } from "../../app/src/rate-limit.js";

const SEED_REC = (over: Record<string, unknown> = {}) => ({ name: "Sample pursuit", title: "Sample pursuit", stage: "Identified", ...over });

test("login ignores email case, and seeding lowercases the admin email", async () => {
  const { app } = await setup();
  assert.equal((await tryLogin(app, "  Admin@Example.COM ", PW)).statusCode, 200);
  const db = openTestDb();
  await seedDatabase(db, { adminEmail: "Boss@Example.com", adminPassword: PW });
  assert.equal((db.prepare("SELECT email FROM users WHERE role = 'Admin'").get() as any).email, "boss@example.com");
  await seedDatabase(db, { adminEmail: "BOSS@example.com", adminPassword: PW });
  assert.equal((db.prepare("SELECT COUNT(*) n FROM users").get() as any).n, 1);
});

test("a legacy mixed-case stored email can still sign in", async () => {
  const { app, db } = await setup();
  await addUser(db, "Legacy.User@Example.com", "Member");
  assert.equal((await tryLogin(app, "legacy.user@example.com", PW)).statusCode, 200);
});

test("PATCH active must be a real boolean (the string \"false\" no longer reads as true)", async () => {
  const { app, db } = await setup();
  const id = await addUser(db, "who@example.com", "Member");
  const a = await login(app, ADMIN);
  for (const bad of ["false", "0", 0, null, "yes"]) {
    assert.equal((await a.send("PATCH", `/api/users/${id}`, { active: bad })).statusCode, 400, `active=${JSON.stringify(bad)}`);
  }
  assert.equal((db.prepare("SELECT active FROM users WHERE id = ?").get(id) as any).active, 1);
  assert.equal((await a.send("PATCH", `/api/users/${id}`, { active: false })).statusCode, 200);
  assert.equal((db.prepare("SELECT active FROM users WHERE id = ?").get(id) as any).active, 0);
  assert.equal((await a.send("PATCH", `/api/users/${id}`, { active: true })).statusCode, 200);
});

test("clients cannot set pursuit created/closed dates; the server stamps them", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/pursuits", SEED_REC({ created: "2001-01-01", closed: "2002-02-02" }));
  assert.equal(res.statusCode, 201, res.body);
  const rec = res.json();
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(rec.created, today);
  assert.ok(!rec.closed);
  const won = (await a.send("POST", "/api/pursuits", SEED_REC({ stage: "Won", closed: "2002-02-02" }))).json();
  assert.equal(won.closed, today);
  const put = await a.send("PUT", `/api/pursuits/${rec.id}`, { created: "1999-09-09", closed: "1999-10-10" });
  assert.equal(put.statusCode, 200, put.body);
  const after = (await a.get(`/api/pursuits/${rec.id}`)).json();
  assert.equal(after.created, today);
  assert.ok(!after.closed);
});

test("Members see only their own import batches; Admins and Editors see all", async () => {
  const { app, db } = await setup();
  await addUser(db, "mem1@example.com", "Member");
  await addUser(db, "mem2@example.com", "Member");
  await addUser(db, "ed@example.com", "Editor");
  const m1 = await login(app, "mem1@example.com");
  const m2 = await login(app, "mem2@example.com");
  assert.equal((await m1.send("POST", "/api/import/commit", { kind: "contacts", csv: "name,org\nOne Sample,Org One\n", filename: "one.csv" })).statusCode, 201);
  assert.equal((await m2.send("POST", "/api/import/commit", { kind: "contacts", csv: "name,org\nTwo Sample,Org Two\n", filename: "two.csv" })).statusCode, 201);
  const mine = (await m1.get("/api/import/batches")).json();
  assert.deepEqual(mine.map((b: any) => b.filename), ["one.csv"]);
  assert.ok(!JSON.stringify(mine).includes("mem2@example.com"));
  for (const who of [ADMIN, "ed@example.com"]) {
    const all = (await (await login(app, who)).get("/api/import/batches")).json();
    assert.equal(all.length, 2);
  }
});

test("HSTS is sent only when cookies are Secure", async () => {
  const secure = await setup({ cookieSecure: true });
  assert.match(String((await secure.app.inject({ method: "GET", url: "/api/auth/csrf" })).headers["strict-transport-security"]), /max-age=\d+/);
  const plain = await setup({ cookieSecure: false });
  assert.equal((await plain.app.inject({ method: "GET", url: "/api/auth/csrf" })).headers["strict-transport-security"], undefined);
});

test("login limiter sweeps expired windows so the map stays bounded", () => {
  let t = 1000;
  const lim = createLoginLimiter(() => 2, () => 100, () => t);
  for (let i = 0; i < 600; i++) lim.hit(`10.0.${i >> 8}.${i & 255}`);
  assert.equal(lim.size, 600);
  t += 500;
  lim.hit("fresh");
  assert.equal(lim.size, 1);
  assert.equal(lim.hit("fresh"), false);
  assert.equal(lim.hit("fresh"), true);
});
