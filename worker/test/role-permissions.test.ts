// Port of app/test/role-permissions.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup, type Client } from "./helpers.js";
import { COLLECTIONS, ROLES, can, canEditProfile, cleanInput, insert, type Role, type SessionUser } from "../../app/src/records.js";
import { permissionMatrix } from "../../app/src/admin.js";

type App = Awaited<ReturnType<typeof setup>>["app"];
type DB = Awaited<ReturnType<typeof setup>>["db"];
type Cell = Record<Role, boolean | "own">;

// The rules as they were hard-coded in records.ts before they became editable, plus the fixed Manager role (migration 005).
const OLD: Record<string, Cell> = {
  read: { Admin: true, Manager: true, Editor: true, Member: true, Viewer: true },
  create: { Admin: true, Manager: true, Editor: true, Member: true, Viewer: false },
  edit: { Admin: true, Manager: true, Editor: true, Member: "own", Viewer: false },
  delete: { Admin: true, Manager: true, Editor: true, Member: "own", Viewer: false },
  import: { Admin: true, Manager: true, Editor: true, Member: true, Viewer: false },
  importPursuits: { Admin: true, Manager: false, Editor: false, Member: false, Viewer: false },
  export: { Admin: true, Manager: true, Editor: true, Member: false, Viewer: false },
  viewActivity: { Admin: true, Manager: true, Editor: true, Member: false, Viewer: false },
  editProfile: { Admin: true, Manager: false, Editor: true, Member: false, Viewer: false },
  manageUsers: { Admin: true, Manager: false, Editor: false, Member: false, Viewer: false },
  resetPasswords: { Admin: true, Manager: false, Editor: false, Member: false, Viewer: false },
  backup: { Admin: true, Manager: false, Editor: false, Member: false, Viewer: false },
  manageSchema: { Admin: true, Manager: false, Editor: false, Member: false, Viewer: false },
  editRoadmap: { Admin: true, Manager: true, Editor: true, Member: false, Viewer: false },
  viewTeam: { Admin: true, Manager: true, Editor: true, Member: true, Viewer: true }
};
const KEYS = Object.keys(OLD);
const URL = "/api/permissions";

const overrideCount = (db: DB) => (db.prepare("SELECT COUNT(*) n FROM role_permissions").get() as any).n as number;
const permLog = (db: DB) => activity(db).filter(r => r.action === "permission_edit");
const table = (m: any) => Object.fromEntries(m.rows.map((r: any) => [r.key, r.allowed])) as Record<string, Cell>;
const column = (t: Record<string, Cell>, role: Role) => Object.fromEntries(KEYS.map(k => [k, t[k][role]]));

async function team() {
  const { app, db } = await setup();
  const ids = { Admin: (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id } as Record<Role, number>;
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) ids[role] = await addUser(db, `${role.toLowerCase()}@example.com`, role);
  const target = await addUser(db, "target@example.com", "Member");
  const c = {} as Record<Role, Client>;
  for (const role of ROLES) c[role] = await login(app, role === "Admin" ? ADMIN : `${role.toLowerCase()}@example.com`);
  return { app, db, ids, target, c };
}

/** What a session can actually do: one real request per capability. */
async function probe(db: DB, c: Client, uid: number, target: number) {
  const rec = (createdBy: number | null) => insert(db, COLLECTIONS.partners, cleanInput(COLLECTIONS.partners, { name: "Fictional Probe Co" }).values, { createdBy });
  const ok = async (p: ReturnType<Client["get"]>) => {
    const s = (await p).statusCode;
    assert.ok(s < 300 || s === 403 || s === 404, `unexpected ${s}`);
    return s < 300;
  };
  const forRecord = async (call: (id: string) => ReturnType<Client["get"]>) => ((await ok(call(rec(null)))) ? true : (await ok(call(rec(uid)))) ? "own" : false);
  const profile = (await c.get("/api/profile")).json().profile;
  return {
    read: await ok(c.get("/api/partners")),
    create: await ok(c.send("POST", "/api/partners", { name: "Fictional Probe Add" })),
    edit: await forRecord(id => c.send("PUT", `/api/partners/${id}`, { notes: "Probe note." })),
    delete: await forRecord(id => c.send("DELETE", `/api/partners/${id}`)),
    import: await ok(c.get("/api/import/targets")),
    importPursuits: await ok(c.send("POST", "/api/import/preview", { kind: "pursuits", csv: "Title,Agency\nProbe Opp,VA\n" })),
    export: await ok(c.get("/api/export/partners.csv")),
    viewActivity: await ok(c.get("/api/activity")),
    editProfile: await ok(c.send("PUT", "/api/profile", profile)),
    manageUsers: await ok(c.get("/api/users")),
    resetPasswords: await ok(c.send("POST", `/api/users/${target}/reset-password`)),
    backup: await ok(c.get("/api/backup/export")),
    manageSchema: await ok(c.send("POST", "/api/custom-fields", { entity: "partners", type: "text", label: `Probe field ${Math.random().toString(36).slice(2, 8)}` })),
    editRoadmap: await ok(c.send("POST", "/api/roadmap", { scope: "company", platform: "Probe Platform", cocom: "INDOPACOM", startDate: "2026-10-01", endDate: "2026-12-31" })),
    viewTeam: (await c.get("/api/bootstrap")).json().pursuits.length > 0
  };
}

async function anon(app: App, method: "GET" | "PUT" | "POST", url: string, payload?: unknown) {
  const token = (await app.inject({ method: "GET", url: "/api/auth/csrf" })).json().csrfToken;
  return app.inject({ method, url, payload: payload as any, headers: { "x-csrf-token": token }, cookies: { iqsig_csrf: token } });
}

test("defaults are unchanged for every role and capability", async () => {
  const { app, db, ids, target, c } = await team();
  const sample = (role: Role): SessionUser => ({ id: 7, email: "", name: role, role });
  const record = (check: (u: SessionUser, r: { createdBy: number }) => boolean) => (u: SessionUser) => (check(u, { createdBy: 999 }) ? true : check(u, { createdBy: u.id }) ? "own" : false);
  const noDb: Record<string, (u: SessionUser) => boolean | "own"> = {
    read: can.read, create: can.create, edit: record(can.edit), delete: record(can.delete), import: can.import, importPursuits: can.importPursuits, export: can.export,
    viewActivity: can.viewActivity, editProfile: canEditProfile, manageUsers: can.manageUsers, resetPasswords: can.resetPasswords, backup: can.backup, manageSchema: can.manageSchema, editRoadmap: can.editRoadmap, viewTeam: can.viewTeam
  };
  for (const k of KEYS) for (const role of ROLES) assert.equal(noDb[k](sample(role)), OLD[k][role], `can.${k} for ${role} without caps`);
  for (const role of ROLES) assert.equal(record(can.modify)(sample(role)), OLD.edit[role], `can.modify for ${role}`);
  const undo = (role: Role, by: number | null) => can.undoImport(sample(role), { created_by: by });
  assert.deepEqual(ROLES.map(r => [undo(r, 7), undo(r, 999)]), [[true, true], [true, true], [true, true], [true, false], [false, false]]);

  const m = (await c.Admin.get(URL)).json();
  assert.deepEqual(m, permissionMatrix());
  assert.equal(m.customized, false);
  assert.deepEqual(table(m), OLD);
  for (const row of m.rows) {
    assert.deepEqual(row.defaults, OLD[row.key]);
    assert.deepEqual(row.locked, { Admin: false, Editor: false, Member: false, Viewer: false, Manager: false }, row.key);
  }
  for (const role of ROLES) assert.deepEqual(await probe(db, c[role], ids[role], target), column(OLD, role), `${role} enforcement`);
});

test("Admin can edit previously locked cells; owner keeps every capability when Admin caps are off", async () => {
  const { app, db, ids, target, c } = await team();
  const admin2 = await addUser(db, "admin2@example.com", "Admin");
  const c2 = await login(app, "admin2@example.com");
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Admin: { viewActivity: false, manageUsers: false, resetPasswords: false, backup: false, manageSchema: false, create: false }, Viewer: { create: true }, Manager: { manageSchema: true } } })).statusCode, 200);
  assert.equal((await c.Viewer.send("POST", "/api/partners", { name: "Fictional Viewer Grant" })).statusCode, 201, "Viewer create granted");
  assert.equal((await c.Manager.send("POST", "/api/custom-fields", { entity: "partners", type: "text", label: "Mgr schema field" })).statusCode, 201, "Manager manageSchema granted");
  assert.equal((await c2.get(URL)).statusCode, 403, "non-owner Admin loses manageUsers");
  assert.equal((await c2.get("/api/users")).statusCode, 403);
  assert.equal((await c2.get("/api/auth/me")).json().permissions.manageUsers, false);
  assert.equal((await c2.get("/api/auth/me")).json().permissions.create, false, "non-owner Admin loses create");
  assert.equal((await c2.send("POST", "/api/partners", { name: "Fictional Admin2 Create" })).statusCode, 403);
  assert.equal((await c.Admin.get(URL)).statusCode, 200, "owner still reads permissions");
  assert.equal((await c.Admin.get("/api/auth/me")).json().permissions.manageUsers, true, "owner keeps manageUsers in /me");
  assert.equal((await c.Admin.get("/api/auth/me")).json().permissions.create, true, "owner keeps create in /me");
  assert.equal((await c.Admin.get("/api/auth/me")).json().capabilities.create, true, "owner capabilities.create stays true");
  assert.equal((await c.Admin.send("POST", "/api/partners", { name: "Fictional Owner Create" })).statusCode, 201, "owner can still create");
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Admin: { manageUsers: false, create: false }, Viewer: { create: true } } })).statusCode, 200, "owner still writes permissions");
  assert.equal((await c2.get(URL)).statusCode, 403, "non-owner Admin still locked out after owner edit");
  assert.equal((await c.Admin.send("POST", `${URL}/reset`)).statusCode, 200);
  assert.deepEqual(table((await c.Admin.get(URL)).json()), OLD);
  assert.deepEqual(await probe(db, c.Viewer, ids.Viewer, target), column(OLD, "Viewer"));
  void admin2;
});

test("Viewer stays read-only by default until an Admin grants more", async () => {
  const { db, ids, target, c } = await team();
  for (const [method, url, error] of [
    ["POST", "/api/partners", "Your role cannot add records."],
    ["PUT", "/api/partners/p1", "Your role cannot edit records."],
    ["DELETE", "/api/partners/p1", "Your role cannot delete records."],
    ["PUT", "/api/profile", "Your role cannot edit the company profile."],
    ["POST", "/api/import/commit", "Your role cannot import."]
  ] as const) {
    const res = await c.Viewer.send(method, url, {});
    assert.equal(res.statusCode, 403, `${method} ${url}`);
    assert.equal(res.json().error, error);
  }
  assert.equal((await c.Viewer.send("PUT", URL, { overrides: {} })).statusCode, 403);
  assert.deepEqual((await c.Viewer.get("/api/auth/me")).json().permissions, { create: false, export: false, import: false, editProfile: false, viewActivity: false, manageUsers: false, useAi: false });
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Viewer: { export: true, viewActivity: true } } })).statusCode, 200);
  assert.equal((await c.Viewer.get("/api/export/partners.csv")).statusCode, 200);
  assert.equal((await c.Viewer.get("/api/activity")).statusCode, 200);
  assert.deepEqual(await probe(db, c.Viewer, ids.Viewer, target), { ...column(OLD, "Viewer"), export: true, viewActivity: true });
  assert.equal((await c.Admin.send("POST", `${URL}/reset`)).statusCode, 200);
  assert.deepEqual(await probe(db, c.Viewer, ids.Viewer, target), column(OLD, "Viewer"));
});

test("Editor export revoked then re-granted takes effect on the next request of the same session", async () => {
  const { c } = await team();
  assert.equal((await c.Editor.get("/api/export/partners.csv")).statusCode, 200);
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Editor: { export: false } } })).statusCode, 200);
  const denied = await c.Editor.get("/api/export/partners.csv");
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error, "Your role cannot export.");
  assert.equal((await c.Editor.get("/api/auth/me")).json().permissions.export, false);
  assert.equal((await c.Admin.send("PUT", URL, { overrides: {} })).statusCode, 200);
  assert.equal((await c.Editor.get("/api/export/partners.csv")).statusCode, 200);
  assert.equal((await c.Editor.get("/api/auth/me")).json().permissions.export, true);
});

test("Member granted export and the activity log; edit and delete stay own-records-only", async () => {
  const { db, ids, target, c } = await team();
  const res = await c.Admin.send("PUT", URL, { overrides: { Member: { export: true, viewActivity: true } } });
  assert.equal(res.statusCode, 200);
  assert.equal((await c.Member.get("/api/export/contacts.csv")).statusCode, 200);
  assert.equal((await c.Member.get("/api/activity")).statusCode, 200);
  assert.deepEqual(await probe(db, c.Member, ids.Member, target), { ...column(OLD, "Member"), export: true, viewActivity: true });
  const other = await c.Member.send("PUT", "/api/partners/p1", { notes: "Not mine." });
  assert.equal(other.statusCode, 404);
  assert.equal(other.json().error, "Not found.");
  assert.equal((await c.Member.send("DELETE", "/api/partners/p1")).statusCode, 404);
  assert.equal((await c.Member.send("DELETE", "/api/partners/p1")).json().error, "Not found.");
  const rows = table(res.json());
  assert.equal(rows.edit.Member, "own");
  assert.equal(rows.delete.Member, "own");

  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Member: { edit: false } } })).statusCode, 200);
  const own = (await c.Member.send("POST", "/api/partners", { name: "Fictional Own Co" })).json();
  const res2 = await c.Member.send("PUT", `/api/partners/${own.id}`, { notes: "x" });
  assert.equal(res2.statusCode, 403);
  assert.equal(res2.json().error, "Your role cannot edit records.");
  assert.equal((await c.Member.send("DELETE", `/api/partners/${own.id}`)).statusCode, 200, "delete still own");
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Member: { edit: true } } })).statusCode, 200);
  assert.equal(overrideCount(db), 0, "edit: true is the Member default (own records) and is not stored");
  const own2 = (await c.Member.send("POST", "/api/partners", { name: "Fictional Own Two" })).json();
  assert.equal((await c.Member.send("PUT", `/api/partners/${own2.id}`, { notes: "y" })).statusCode, 200);
  assert.equal((await c.Member.send("PUT", "/api/partners/p1", { notes: "y" })).statusCode, 404);

  const batch = (await c.Member.send("POST", "/api/import/commit", { kind: "partners", csv: "Company Name\nFictional Undo Co\n" })).json().batchId;
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Member: { import: false } } })).statusCode, 200);
  assert.equal((await c.Member.send("POST", `/api/import/batches/${batch}/undo`)).statusCode, 403, "undo needs import rights");
  assert.equal((await c.Admin.send("POST", `${URL}/reset`)).statusCode, 200);
  assert.equal((await c.Member.send("POST", `/api/import/batches/${batch}/undo`)).statusCode, 200);
});

test("Editor with create, import, edit, delete and profile revoked gets 403 on each", async () => {
  const { db, ids, target, c } = await team();
  const batch = (await c.Editor.send("POST", "/api/import/commit", { kind: "partners", csv: "Company Name\nFictional Undo Co\n" })).json().batchId;
  const off = { create: false, import: false, edit: false, delete: false, editProfile: false };
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Editor: off } })).statusCode, 200);
  const profile = (await c.Editor.get("/api/profile")).json();
  assert.equal(profile.canEdit, false);
  const checks: [ReturnType<Client["get"]>, string][] = [
    [c.Editor.send("POST", "/api/partners", { name: "Fictional New Co" }), "Your role cannot add records."],
    [c.Editor.send("POST", "/api/responses", { title: "Sample", kind: "RFI", due: "2030-01-01T10:00", owner: "t1" }), "Your role cannot add items."],
    [c.Editor.send("PUT", "/api/partners/p1", { notes: "x" }), "Your role cannot edit records."],
    [c.Editor.send("DELETE", "/api/partners/p1"), "Your role cannot delete records."],
    [c.Editor.get("/api/import/targets"), "Your role cannot import."],
    [c.Editor.send("POST", "/api/import/preview", { kind: "partners", csv: "Company Name\nX\n" }), "Your role cannot import."],
    [c.Editor.send("POST", `/api/import/batches/${batch}/undo`), "Only Admins, Editors, or the person who ran this import can undo it."],
    [c.Editor.send("PUT", "/api/profile", profile.profile), "Your role cannot edit the company profile."]
  ];
  for (const [p, error] of checks) {
    const res = await p;
    assert.equal(res.statusCode, 403, error);
    assert.equal(res.json().error, error);
  }
  assert.deepEqual(await probe(db, c.Editor, ids.Editor, target), { ...column(OLD, "Editor"), ...off });
  assert.deepEqual((await c.Editor.get("/api/auth/me")).json().permissions, { create: false, export: true, import: false, editProfile: false, viewActivity: true, manageUsers: false, useAi: true });
});

test("read, manageUsers, resetPasswords, backup and manageSchema can be edited for any role", async () => {
  const { db, ids, target, c } = await team();
  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Editor: { manageSchema: true, backup: true }, Member: { manageUsers: true }, Viewer: { read: false } } })).statusCode, 200);
  assert.equal((await c.Editor.send("POST", "/api/custom-fields", { entity: "partners", type: "text", label: "Editor schema" })).statusCode, 201);
  assert.equal((await c.Editor.get("/api/backup/export")).statusCode, 200);
  assert.equal((await c.Member.get("/api/users")).statusCode, 200);
  assert.equal((await c.Viewer.get("/api/auth/me")).json().capabilities.read, false, "Viewer read revoked in caps");
  assert.equal((await c.Viewer.get("/api/search?q=fictional")).statusCode, 403, "Viewer search needs read");
  assert.ok(overrideCount(db) >= 4);
  assert.equal((await c.Admin.send("POST", `${URL}/reset`)).statusCode, 200);
  assert.deepEqual(await probe(db, c.Editor, ids.Editor, target), column(OLD, "Editor"));
});

test("only signed-in Admins with a form token can read or change permissions", async () => {
  const { app, db, c } = await team();
  const body = { overrides: { Editor: { export: false } } };
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) {
    assert.equal((await c[role].get(URL)).statusCode, 403, `${role} GET`);
    assert.equal((await c[role].send("PUT", URL, body)).statusCode, 403, `${role} PUT`);
    assert.equal((await c[role].send("POST", `${URL}/reset`)).statusCode, 403, `${role} reset`);
  }
  assert.equal((await c.Editor.get(URL)).json().error, "Only Admins can manage users.");
  assert.equal((await app.inject({ method: "GET", url: URL })).statusCode, 401);
  assert.equal((await anon(app, "PUT", URL, body)).statusCode, 401);
  assert.equal((await anon(app, "POST", `${URL}/reset`)).statusCode, 401);
  assert.equal((await app.inject({ method: "PUT", url: URL, payload: body, cookies: { iqsig_sid: c.Admin.sid } })).statusCode, 403, "PUT without CSRF");
  db.prepare("INSERT INTO role_permissions (role, capability, allowed) VALUES ('Editor', 'export', 0)").run();
  assert.equal((await app.inject({ method: "POST", url: `${URL}/reset`, cookies: { iqsig_sid: c.Admin.sid } })).statusCode, 403, "reset without CSRF");
  assert.equal(overrideCount(db), 1, "nothing changed");
  assert.equal(permLog(db).length, 0);
});

test("malformed bodies are rejected with 400, all or nothing", async () => {
  const { db, c } = await team();
  const bad: unknown[] = [
    null, [], {}, 42, true, { overrides: null }, { overrides: [] }, { overrides: "Editor" }, { overrides: {}, extra: true },
    { overrides: { Editor: { export: false } }, note: "x" }, { overrides: { Owner: { export: true } } }, { overrides: { editor: { export: true } } },
    { overrides: { Editor: { export: "false" } } },
    { overrides: { Editor: { export: 0 } } }, { overrides: { Editor: { export: null } } }, { overrides: { Editor: { export: [false] } } },
    { overrides: { Editor: null } }, { overrides: { Editor: [] } }, { overrides: { Editor: true } },
    { overrides: { Editor: { export: false }, Member: { export: "true" } } }
  ];
  for (const body of bad) {
    const res = await c.Admin.send("PUT", URL, body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(typeof res.json().error, "string");
  }
  assert.equal(overrideCount(db), 0);
  assert.equal(permLog(db).length, 0);
  assert.equal((await c.Editor.get("/api/export/partners.csv")).statusCode, 200);
});

test("unknown capability names are dropped; prototype role keys are rejected without polluting Object", async () => {
  const { db, c } = await team();
  const objectNames = () => Object.getOwnPropertyNames(Object).slice().sort();
  const protoToString = Object.prototype.toString;
  const beforeNames = objectNames();
  const dropped = await c.Admin.send("PUT", URL, { overrides: { Editor: { fly: true, Export: false }, Member: { export: true, fly: true } } });
  assert.equal(dropped.statusCode, 200);
  assert.equal(overrideCount(db), 1, "only Member export:true is stored");
  assert.deepEqual(db.prepare("SELECT role, capability, allowed FROM role_permissions").all(), [{ role: "Member", capability: "export", allowed: 1 }]);
  const polluted = await c.Admin.send("PUT", URL, { overrides: { constructor: { manageUsers: false }, toString: { create: false } } });
  assert.equal(polluted.statusCode, 400);
  assert.match(polluted.json().error, /Unknown role/);
  assert.deepEqual(objectNames(), beforeNames);
  assert.equal(Object.prototype.toString, protoToString);
  assert.equal(Object.prototype.hasOwnProperty.call(Object, "manageUsers"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "create"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "manageUsers"), false);
  const valid = await c.Admin.send("PUT", URL, { overrides: { Editor: { export: false }, Viewer: { create: true } } });
  assert.equal(valid.statusCode, 200);
  assert.equal((await c.Editor.get("/api/export/partners.csv")).statusCode, 403);
  assert.equal((await c.Viewer.send("POST", "/api/partners", { name: "Fictional Viewer Cap" })).statusCode, 201);
  assert.deepEqual(objectNames(), beforeNames);
  assert.equal(Object.prototype.toString, protoToString);
});

test("values equal to the default are not stored or logged", async () => {
  const { db, c } = await team();
  const res = await c.Admin.send("PUT", URL, { overrides: { Editor: { create: true, export: true, edit: true }, Member: { edit: true, delete: true, export: false, editProfile: false } } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().customized, false);
  assert.equal(overrideCount(db), 0);
  assert.equal(permLog(db).length, 0);
  assert.deepEqual(res.json(), (await c.Admin.get(URL)).json());
});

test("changes are logged per cell with actor, role and capability; reset restores defaults and logs once", async () => {
  const { db, ids, c } = await team();
  const res = await c.Admin.send("PUT", URL, { overrides: { Editor: { export: false }, Member: { export: true, edit: false } } });
  assert.equal(res.statusCode, 200);
  const m = res.json();
  assert.equal(m.customized, true);
  assert.deepEqual(m.rows.find((r: any) => r.key === "export").allowed, { Admin: true, Manager: true, Editor: false, Member: true, Viewer: false });
  assert.deepEqual(m.rows.find((r: any) => r.key === "export").defaults, OLD.export);
  assert.deepEqual(db.prepare("SELECT role, capability, allowed, updated_by FROM role_permissions ORDER BY role, capability").all(), [
    { role: "Editor", capability: "export", allowed: 0, updated_by: ids.Admin },
    { role: "Member", capability: "edit", allowed: 0, updated_by: ids.Admin },
    { role: "Member", capability: "export", allowed: 1, updated_by: ids.Admin }
  ]);
  const log = permLog(db);
  assert.deepEqual(log.map(r => r.summary), ["Member: edit revoked", "Editor: export revoked", "Member: export granted"]);
  for (const r of log) {
    assert.equal(r.user_id, ids.Admin);
    assert.equal(r.user_email, ADMIN);
    assert.equal(r.entity, "role_permission");
  }
  assert.deepEqual(log.map(r => [r.entity_id, JSON.parse(r.changes)]), [
    ["Member", { role: "Member", capability: "edit", from: "own", to: false }],
    ["Editor", { role: "Editor", capability: "export", from: true, to: false }],
    ["Member", { role: "Member", capability: "export", from: false, to: true }]
  ]);

  assert.equal((await c.Admin.send("PUT", URL, { overrides: { Editor: { export: false }, Member: { export: true } } })).statusCode, 200);
  assert.deepEqual(permLog(db).slice(3).map(r => r.summary), ["Member: edit granted"], "only the changed cell is logged");
  assert.deepEqual((await c.Admin.get(`/api/activity?action=permission_edit&entity=role_permission&entityId=Member`)).json().length, 3);

  const reset = await c.Admin.send("POST", `${URL}/reset`);
  assert.equal(reset.statusCode, 200);
  assert.deepEqual(reset.json(), permissionMatrix());
  assert.equal(overrideCount(db), 0);
  const last = permLog(db).slice(4);
  assert.equal(last.length, 1);
  assert.equal(last[0].summary, "Reset role permissions to defaults");
  assert.equal(last[0].user_id, ids.Admin);
  assert.deepEqual(JSON.parse(last[0].changes), { cells: [
    { role: "Editor", capability: "export", from: false, to: true },
    { role: "Member", capability: "export", from: true, to: false }
  ] });
  assert.equal((await c.Editor.get("/api/export/partners.csv")).statusCode, 200);
  assert.equal((await c.Member.get("/api/export/partners.csv")).statusCode, 403);
});

test("the permissions table matches real enforcement for every role and capability after overrides", async () => {
  const { db, ids, target, c } = await team();
  const overrides = { Editor: { export: false, delete: false, editProfile: false }, Member: { create: false, edit: false, export: true, viewActivity: true, editProfile: true } };
  const m = (await c.Admin.send("PUT", URL, { overrides })).json();
  assert.deepEqual(m, (await c.Admin.get(URL)).json());
  assert.deepEqual(m, permissionMatrix(db));
  const t = table(m);
  assert.deepEqual(t.delete, { Admin: true, Manager: true, Editor: false, Member: "own", Viewer: false });
  assert.deepEqual(t.editProfile, { Admin: true, Manager: false, Editor: false, Member: true, Viewer: false });
  for (const role of ROLES) assert.deepEqual(await probe(db, c[role], ids[role], target), column(t, role), `${role} enforcement`);

  const flags = { create: "create", export: "export", import: "import", editProfile: "editProfile", viewActivity: "viewActivity", manageUsers: "manageUsers" };
  for (const role of ROLES) {
    const me = (await c[role].get("/api/auth/me")).json();
    assert.deepEqual(Object.keys(me.user), ["id", "email", "name", "role", "isOwner", "mustChangePassword"]);
    for (const [flag, key] of Object.entries(flags)) assert.equal(me.permissions[flag], t[key][role] === true, `${role} ${flag}`);
    assert.equal((await c[role].get("/api/profile")).json().canEdit, t.editProfile[role] === true);
  }
});

test("the table keeps the own-records-only note for Members", async () => {
  const { c } = await team();
  const note = (m: any) => Object.fromEntries(m.rows.map((r: any) => [r.key, r.note]));
  const m = (await c.Admin.get(URL)).json();
  assert.equal(note(m).edit, "own records only");
  assert.equal(note(m).delete, "own records only");
  assert.equal(note(m).export, undefined);
  const m2 = (await c.Admin.send("PUT", URL, { overrides: { Member: { export: true }, Editor: { edit: false } } })).json();
  assert.equal(note(m2).edit, "own records only");
  assert.equal(note(m2).delete, "own records only");
  assert.deepEqual(table(m2).edit, { Admin: true, Manager: true, Editor: false, Member: "own", Viewer: false });
});
