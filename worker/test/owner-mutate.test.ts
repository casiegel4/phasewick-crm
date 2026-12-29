// Port of app/test/owner-mutate.test.ts.
// Gauge findings: non-owner Admins must not mutate the account owner; Member own-rights mutations must not leak existence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, addUser, login, setup, tryLogin } from "./helpers.js";
import { OWN_MFA_MSG, OWN_PASSWORD_MSG } from "../../app/src/admin.js";
import { OWNER_MUTATE_MSG, isProtectedOwnerTarget } from "../../app/src/owner.js";
import { cleanOverrides } from "../../app/src/permissions.js";

const ownerIdOf = (db: any) => (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id as number;
const sessionsOf = (db: any, id: number) => (db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ?").get(id) as any).n as number;

test("isProtectedOwnerTarget is true only for a non-owner caller against the owner", () => {
  assert.equal(isProtectedOwnerTarget({ is_owner: 1 }, { isOwner: false }), true);
  assert.equal(isProtectedOwnerTarget({ isOwner: true }, { isOwner: false }), true);
  assert.equal(isProtectedOwnerTarget({ is_owner: 1 }, { isOwner: true }), false);
  assert.equal(isProtectedOwnerTarget({ is_owner: 0 }, { isOwner: false }), false);
  assert.equal(isProtectedOwnerTarget({ is_owner: null }, { isOwner: false }), false);
});

test("a second Admin cannot reset the owner's password; sessions and login stay intact", async () => {
  const { app, db } = await setup();
  const ownerId = ownerIdOf(db);
  await addUser(db, "admin2@example.com", "Admin");
  const owner = await login(app, ADMIN);
  const other = await login(app, ADMIN); // second owner session
  const admin2 = await login(app, "admin2@example.com");
  const beforeSessions = sessionsOf(db, ownerId);
  assert.ok(beforeSessions >= 2);

  const denied = await admin2.send("POST", `/api/users/${ownerId}/reset-password`);
  assert.equal(denied.statusCode, 400);
  assert.equal(denied.json().error, OWNER_MUTATE_MSG);
  assert.equal(sessionsOf(db, ownerId), beforeSessions, "owner sessions unchanged");
  assert.equal((await owner.get("/api/auth/me")).statusCode, 200);
  assert.equal((await other.get("/api/auth/me")).statusCode, 200);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 200, "old password still works");

  const self = await owner.send("POST", `/api/users/${ownerId}/reset-password`);
  assert.equal(self.statusCode, 400, "nobody uses the admin reset on their own account, the owner included");
  assert.equal(self.json().error, OWN_PASSWORD_MSG);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 200, "the owner's password did not change");

  const target = await addUser(db, "ed@example.com", "Editor");
  assert.equal((await admin2.send("POST", `/api/users/${target}/reset-password`)).statusCode, 200, "non-owner Admin may still reset others");
});

test("a second Admin cannot reset the owner's MFA; secret and sessions stay intact", async () => {
  const { app, db } = await setup();
  const ownerId = ownerIdOf(db);
  await addUser(db, "admin2@example.com", "Admin");
  const owner = await login(app, ADMIN);
  const admin2 = await login(app, "admin2@example.com");
  db.prepare("UPDATE users SET mfa_secret = ?, mfa_enabled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run("plain:JBSWY3DPEHPK3PXP", ownerId);
  db.prepare("INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)").run(ownerId, "hash-placeholder");
  const beforeSessions = sessionsOf(db, ownerId);
  const beforeSecret = (db.prepare("SELECT mfa_secret FROM users WHERE id = ?").get(ownerId) as any).mfa_secret;
  const beforeCodes = (db.prepare("SELECT COUNT(*) n FROM mfa_recovery_codes WHERE user_id = ?").get(ownerId) as any).n;

  const denied = await admin2.send("POST", `/api/users/${ownerId}/reset-mfa`);
  assert.equal(denied.statusCode, 400);
  assert.equal(denied.json().error, OWNER_MUTATE_MSG);
  assert.equal((db.prepare("SELECT mfa_secret FROM users WHERE id = ?").get(ownerId) as any).mfa_secret, beforeSecret);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM mfa_recovery_codes WHERE user_id = ?").get(ownerId) as any).n, beforeCodes);
  assert.equal(sessionsOf(db, ownerId), beforeSessions);
  assert.equal((await owner.get("/api/auth/me")).statusCode, 200);

  const self = await owner.send("POST", `/api/users/${ownerId}/reset-mfa`);
  assert.equal(self.statusCode, 400);
  assert.equal(self.json().error, OWN_MFA_MSG);
  assert.equal((db.prepare("SELECT mfa_secret FROM users WHERE id = ?").get(ownerId) as any).mfa_secret, beforeSecret, "the owner turns their own MFA off in Account security");

  const ed = await addUser(db, "ed@example.com", "Editor");
  db.prepare("UPDATE users SET mfa_secret = ? WHERE id = ?").run("plain:JBSWY3DPEHPK3PXP", ed);
  assert.equal((await admin2.send("POST", `/api/users/${ed}/reset-mfa`)).statusCode, 200, "non-owner Admin may still reset others");
});

test("a second Admin cannot unlock the owner; demote and deactivate stay refused", async () => {
  const { app, db } = await setup();
  const ownerId = ownerIdOf(db);
  await addUser(db, "admin2@example.com", "Admin");
  const admin2 = await login(app, "admin2@example.com");
  const owner = await login(app, ADMIN);
  db.prepare("UPDATE users SET locked_until = ?, failed_attempts = 5 WHERE id = ?").run(Date.now() + 600_000, ownerId);

  const unlock = await admin2.send("PATCH", `/api/users/${ownerId}`, { unlock: true });
  assert.equal(unlock.statusCode, 400);
  assert.equal(unlock.json().error, OWNER_MUTATE_MSG);
  const row = db.prepare("SELECT locked_until, failed_attempts FROM users WHERE id = ?").get(ownerId) as any;
  assert.ok(row.locked_until > Date.now());
  assert.equal(row.failed_attempts, 5);

  assert.equal((await admin2.send("PATCH", `/api/users/${ownerId}`, { role: "Editor" })).statusCode, 400);
  assert.equal((await admin2.send("PATCH", `/api/users/${ownerId}`, { active: false })).statusCode, 400);

  const selfUnlock = await owner.send("PATCH", `/api/users/${ownerId}`, { unlock: true });
  assert.equal(selfUnlock.statusCode, 200, "owner may unlock themselves");
  assert.equal((db.prepare("SELECT locked_until FROM users WHERE id = ?").get(ownerId) as any).locked_until, null);
});

test("Member PUT/DELETE missing partner and unowned partner both return 404 (no existence leak)", async () => {
  const { app, db } = await setup();
  await addUser(db, "mem@example.com", "Member");
  const m = await login(app, "mem@example.com");
  const a = await login(app, ADMIN);
  const theirs = (await a.send("POST", "/api/partners", { name: "Fictional Admin Partner" })).json().id;

  const missingPut = await m.send("PUT", "/api/partners/zz-missing-id-0001", { notes: "x" });
  const unownedPut = await m.send("PUT", `/api/partners/${theirs}`, { notes: "x" });
  assert.equal(missingPut.statusCode, unownedPut.statusCode);
  assert.equal(missingPut.statusCode, 404);
  assert.equal(missingPut.json().error, unownedPut.json().error);

  const missingDel = await m.send("DELETE", "/api/partners/zz-missing-id-0001");
  const unownedDel = await m.send("DELETE", `/api/partners/${theirs}`);
  assert.equal(missingDel.statusCode, unownedDel.statusCode);
  assert.equal(missingDel.statusCode, 404);

  const missingContact = await m.send("PUT", "/api/contacts/zz-missing-id-0001", { phone: "x" });
  const seededContact = await m.send("PUT", "/api/contacts/k1", { phone: "x" });
  assert.equal(missingContact.statusCode, seededContact.statusCode);
  assert.equal(missingContact.statusCode, 404);
});

test("Member touchpoints: missing and unowned contact are 404; own contact is 201; Viewer is 403", async () => {
  const { app, db } = await setup();
  await addUser(db, "mem@example.com", "Member");
  await addUser(db, "view@example.com", "Viewer");
  const m = await login(app, "mem@example.com");
  const v = await login(app, "view@example.com");
  const a = await login(app, ADMIN);
  const today = new Date();
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const body = { date, method: "Call" as const };
  const logLen = (await a.get("/api/contacts/k1")).json().log.length;
  const actBefore = activity(db).length;

  const missing = await m.send("POST", "/api/contacts/zz-missing-id-0001/touchpoints", body);
  const unowned = await m.send("POST", "/api/contacts/k1/touchpoints", body);
  assert.equal(missing.statusCode, 404);
  assert.equal(unowned.statusCode, 404);
  assert.equal(missing.json().error, unowned.json().error);
  assert.equal(missing.json().error, "Not found.");
  assert.equal((await a.get("/api/contacts/k1")).json().log.length, logLen);
  assert.equal(activity(db).length, actBefore);

  const mine = (await m.send("POST", "/api/contacts", { name: "Fictional Own Contact", org: "Example Org" })).json();
  const own = await m.send("POST", `/api/contacts/${mine.id}/touchpoints`, { ...body, notes: "Logged." });
  assert.equal(own.statusCode, 201, own.body);
  assert.equal((await a.get(`/api/contacts/${mine.id}`)).json().log.length, 1);

  assert.equal((await v.send("POST", "/api/contacts/k1/touchpoints", body)).statusCode, 403);
  assert.equal((await v.send("POST", `/api/contacts/${mine.id}/touchpoints`, body)).statusCode, 403);
  assert.equal((await a.get("/api/contacts/k1")).json().log.length, logLen);
});

test("cleanOverrides rejects prototype role keys and ignores an own __proto__ key without polluting Object.prototype", () => {
  const beforeNames = Object.getOwnPropertyNames(Object).slice().sort();
  const protoToString = Object.prototype.toString;
  const body = { overrides: Object.create(null) as Record<string, unknown> };
  Object.defineProperty(body.overrides, "__proto__", { value: { manageUsers: false }, enumerable: true, configurable: true, writable: true });
  body.overrides.constructor = { create: false };
  body.overrides.toString = { edit: false };
  const bad = cleanOverrides(body);
  assert.ok("error" in bad);
  assert.match((bad as { error: string }).error, /Unknown role/);
  assert.deepEqual(Object.getOwnPropertyNames(Object).slice().sort(), beforeNames);
  assert.equal(Object.prototype.toString, protoToString);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "manageUsers"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "create"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "edit"), false);

  const ok = cleanOverrides({ overrides: { Editor: { export: false }, Member: { create: false } } });
  assert.ok("overrides" in ok);
  const o = (ok as { overrides: any }).overrides;
  assert.equal(o.Editor.export, false);
  assert.equal(o.Member.create, false);
  assert.equal(Object.getPrototypeOf(o), null);
  assert.equal(Object.getPrototypeOf(o.Editor), null);
});
