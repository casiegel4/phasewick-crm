import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, addUser, login, setup, tryLogin } from "./helpers.js";
import { ROLES, can, canEditProfile, type Role, type SessionUser } from "../../app/src/records.js";
import { permissionMatrix } from "../../app/src/admin.js";
import { applyOwnerEmail } from "../../app/src/owner.js";

const LAST_ADMIN = "There must be at least one active Admin.";
const adminIdOf = (db: any) => (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id as number;

test("non-Admin roles get 403 on every Settings API", async () => {
  const { app, db } = await setup();
  const adminId = adminIdOf(db);
  const hash = (db.prepare("SELECT password_hash FROM users WHERE id = ?").get(adminId) as any).password_hash;
  const userLog = () => activity(db).filter(r => r.action === "user_edit" || r.action === "user_create").length;
  const logged = userLog();
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) {
    await addUser(db, `${role.toLowerCase()}@example.com`, role);
    const c = await login(app, `${role.toLowerCase()}@example.com`);
    const calls = [
      await c.get("/api/users"),
      await c.get("/api/permissions"),
      await c.send("POST", "/api/users", { email: "x@example.com", name: "X", role: "Admin", password: "long-enough-password" }),
      await c.send("PATCH", `/api/users/${adminId}`, { role: "Viewer" }),
      await c.send("POST", `/api/users/${adminId}/reset-password`)
    ];
    calls.forEach((res, i) => assert.equal(res.statusCode, 403, `${role} call ${i}`));
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/permissions" })).statusCode, 401);
  assert.equal((db.prepare("SELECT password_hash FROM users WHERE id = ?").get(adminId) as any).password_hash, hash);
  assert.equal(userLog(), logged, "nothing changed");
});

test("Admin password reset: one-time temp password, old one fails, sessions revoked, nothing secret logged", async () => {
  const { app, db } = await setup();
  const id = await addUser(db, "reset@example.com", "Editor");
  const s1 = await login(app, "reset@example.com"), s2 = await login(app, "reset@example.com");
  db.prepare("UPDATE users SET failed_attempts = 3, locked_until = ? WHERE id = ?").run(Date.now() + 600000, id);
  const a = await login(app, ADMIN);

  assert.equal((await app.inject({ method: "POST", url: `/api/users/${id}/reset-password`, cookies: { iqsig_sid: a.sid } })).statusCode, 403, "CSRF required");
  assert.equal((await a.send("POST", "/api/users/99999/reset-password")).statusCode, 404);

  const res = await a.send("POST", `/api/users/${id}/reset-password`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.deepEqual(Object.keys(res.json()), ["tempPassword"]);
  const temp: string = res.json().tempPassword;
  assert.ok(temp.length >= 16, "at least 16 characters");

  for (const s of [s1, s2]) assert.equal((await s.get("/api/auth/me")).statusCode, 401, "existing sessions revoked");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ?").get(id) as any).n, 0);
  const row = db.prepare("SELECT password_hash, failed_attempts, locked_until FROM users WHERE id = ?").get(id) as any;
  assert.equal(row.failed_attempts, 0);
  assert.equal(row.locked_until, null);
  assert.ok(!row.password_hash.includes(temp));

  assert.equal((await tryLogin(app, "reset@example.com", PW)).statusCode, 401, "old password fails");
  assert.equal((await tryLogin(app, "reset@example.com", temp)).statusCode, 200, "temp password signs in");
  assert.equal((await a.get("/api/users")).statusCode, 200, "the Admin's own session is untouched");

  const entries = activity(db).filter(r => r.action === "user_edit" && r.entity === "user" && r.entity_id === String(id));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].summary, "Reset password for reset@example.com");
  const log = JSON.stringify(activity(db));
  assert.ok(!log.includes(temp), "temp password never logged");
  for (const part of [row.password_hash, ...row.password_hash.split("$").filter((p: string) => p.length >= 16)]) assert.ok(!log.includes(part), "no hash material logged");

  const again = (await a.send("POST", `/api/users/${id}/reset-password`)).json().tempPassword;
  assert.notEqual(again, temp);
  assert.equal((await tryLogin(app, "reset@example.com", temp)).statusCode, 401, "a newer reset replaces the previous temp password");
});

test("the last active Admin can be neither demoted nor deactivated", async () => {
  const { app, db } = await setup();
  const adminId = adminIdOf(db);
  const a = await login(app, ADMIN);
  for (const body of [{ role: "Editor" }, { active: false }, { role: "Viewer", active: false }]) {
    const res = await a.send("PATCH", `/api/users/${adminId}`, body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.json().error, LAST_ADMIN);
  }
  const other = await addUser(db, "admin2@example.com", "Admin");
  assert.equal((await a.send("PATCH", `/api/users/${other}`, { active: false })).statusCode, 200, "two active Admins: one may go");
  assert.equal((await a.send("PATCH", `/api/users/${adminId}`, { role: "Member" })).json().error, LAST_ADMIN, "a deactivated Admin does not count");
  assert.equal((await a.send("PATCH", `/api/users/${other}`, { role: "Editor" })).statusCode, 200, "demoting an inactive Admin is fine");
  assert.equal((await a.send("PATCH", `/api/users/${other}`, { role: "Admin", active: true })).statusCode, 200);
  const o = await login(app, "admin2@example.com");
  assert.equal((await o.send("PATCH", `/api/users/${adminId}`, { active: false })).statusCode, 400, "the account owner cannot be deactivated");
  applyOwnerEmail(db, "admin2@example.com");
  assert.equal((await o.send("PATCH", `/api/users/${adminId}`, { active: false })).statusCode, 200);
  assert.equal((await o.send("PATCH", `/api/users/${other}`, { active: false })).json().error, LAST_ADMIN);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'Admin' AND active = 1").get() as any).n, 1);
});

test("creating a user logs user_create and a role change logs user_edit, without the password", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const password = "throwaway-start-" + Math.random().toString(36).slice(2);
  const made = await a.send("POST", "/api/users", { email: "new@example.com", name: "New Person", role: "Member", password });
  assert.equal(made.statusCode, 201);
  const id = String(made.json().id);
  assert.equal((await a.send("PATCH", `/api/users/${id}`, { role: "Editor" })).statusCode, 200);
  const log = activity(db).filter(r => r.entity === "user" && r.entity_id === id);
  assert.deepEqual(log.map(r => r.action), ["user_create", "user_edit"]);
  assert.deepEqual(JSON.parse(log[1].changes), { role: { from: "Member", to: "Editor" } });
  assert.ok(!JSON.stringify(activity(db)).includes(password));
});

test("the permissions matrix is derived from the real rules and matches each role's session permissions", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.get("/api/permissions");
  assert.equal(res.statusCode, 200);
  const m = res.json();
  assert.deepEqual(m, permissionMatrix());
  assert.deepEqual(m.roles, [...ROLES]);
  assert.deepEqual(m.rows.map((r: any) => r.label), ["View records", "Add records", "Edit records", "Delete records", "Import CSV", "Import opportunities", "Export CSV",
    "View activity log", "Edit match-score profile", "Manage users and settings", "Reset passwords", "Back up and restore", "Manage custom fields", "Edit roadmap", "See everyone's pursuits"]);

  const sample = (role: Role): SessionUser => ({ id: 7, email: "", name: role, role });
  const record = (u: SessionUser) => (can.modify(u, { createdBy: 999 }) ? true : can.modify(u, { createdBy: u.id }) ? "own" : false);
  const expected: Record<string, (u: SessionUser) => boolean | "own"> = {
    read: can.read, create: can.create, edit: record, delete: record, import: can.import, importPursuits: can.importPursuits, export: can.export,
    viewActivity: can.viewActivity, editProfile: canEditProfile, manageUsers: can.manageUsers, resetPasswords: can.manageUsers, backup: can.backup, manageSchema: can.manageUsers, editRoadmap: can.editRoadmap, viewTeam: can.viewTeam
  };
  for (const row of m.rows) {
    for (const role of ROLES) assert.equal(row.allowed[role], expected[row.key](sample(role)), `${row.key} for ${role}`);
    assert.equal(row.note, Object.values(row.allowed).includes("own") ? "own records only" : undefined);
  }
  const at = (key: string) => m.rows.find((r: any) => r.key === key).allowed;
  assert.deepEqual(at("edit"), { Admin: true, Manager: true, Editor: true, Member: "own", Viewer: false });
  assert.deepEqual(at("resetPasswords"), { Admin: true, Manager: false, Editor: false, Member: false, Viewer: false });

  const PERM_KEYS: Record<string, string> = { create: "create", import: "import", export: "export", viewActivity: "viewActivity", editProfile: "editProfile", manageUsers: "manageUsers" };
  for (const role of ROLES) {
    const email = role === "Admin" ? ADMIN : `${role.toLowerCase()}@example.com`;
    if (role !== "Admin") await addUser(db, email, role);
    const perms = (await (await login(app, email)).get("/api/auth/me")).json().permissions;
    for (const [rowKey, permKey] of Object.entries(PERM_KEYS)) assert.equal(perms[permKey], at(rowKey)[role] === true, `${role} ${permKey}`);
  }
});
