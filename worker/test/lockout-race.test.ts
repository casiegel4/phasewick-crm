import { test } from "node:test";
import assert from "node:assert/strict";
import { PW, addUser, setup, tryLogin } from "./helpers.js";

const failures = (db: any, email: string) => (db.prepare("SELECT failed_attempts, locked_until FROM users WHERE email = ?").get(email) as any);

test("parallel bad logins are all counted (no lost updates)", async () => {
  const { app, db } = await setup();
  await addUser(db, "race@example.com", "Member");
  const res = await Promise.all([1, 2, 3, 4].map(() => tryLogin(app, "race@example.com", "wrong-wrong-wrong")));
  assert.ok(res.every(r => r.statusCode === 401));
  assert.equal(failures(db, "race@example.com").failed_attempts, 4);
});

test("a parallel burst of bad logins locks the account, and the correct password is then refused", async () => {
  const { app, db } = await setup();
  await addUser(db, "burst@example.com", "Member");
  await Promise.all(Array.from({ length: 12 }, () => tryLogin(app, "burst@example.com", "wrong-wrong-wrong")));
  assert.ok(failures(db, "burst@example.com").locked_until > Date.now());
  assert.equal((await tryLogin(app, "burst@example.com", PW)).statusCode, 423);
  const locks = (db.prepare("SELECT COUNT(*) n FROM activity_log WHERE action = 'lockout' AND user_email = ?").get("burst@example.com") as any).n;
  assert.ok(locks >= 1);
});
