import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { ADMIN, PW, activity, addUser, login, openTestDb, setup, type Client } from "./helpers.js";
import { fakeDurableObjectStorage } from "./node-sqlite.js";
import { asAppDb, createShimDb, durableObjectExecutor } from "../src/sqlite-shim.js";
import { migrate } from "../src/migrate.js";
import { seedStep } from "../src/do-seed.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createUser } from "../src/create-user.js";
import { ASSETS } from "../src/generated/assets.js";
import { MIGRATIONS } from "../src/generated/migrations.js";
import { ROLES } from "../../app/src/records.js";
import { permissionMatrix } from "../../app/src/admin.js";

// Port of app/test/manager-role.test.ts on the Worker: Manager has every record right, no Settings; Ray's demo login is one.
const MANAGER = "manager@example.com";
const shipped = (f: string) => ASSETS[`/${f}`].text!;
const MANAGER_CAPS = { read: true, create: true, edit: true, delete: true, import: true, importPursuits: false, export: true, viewActivity: true, editProfile: false, manageUsers: false, resetPasswords: false, backup: false, manageSchema: false, editRoadmap: true };

async function managerSetup() {
  const { app, db } = await setup();
  const adminId = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id as number;
  const managerId = await addUser(db, MANAGER, "Manager");
  const a = await login(app, ADMIN);
  const m = await login(app, MANAGER);
  return { app, db, adminId, managerId, a, m };
}

const status = async (p: ReturnType<Client["get"]>) => (await p).statusCode;

test("Manager creates, edits and deletes any record, imports, undoes any import, exports and reads the activity log", async () => {
  const { db, a, m } = await managerSetup();
  const ok = async (p: ReturnType<Client["get"]>, what: string) => {
    const res = await p;
    assert.ok(res.statusCode >= 200 && res.statusCode < 300, `${what} -> ${res.statusCode} ${res.body.slice(0, 200)}`);
    return res;
  };
  for (const [kind, body, edit] of [["partners", { name: "Fictional Manager Co" }, { notes: "Edited by a Manager." }], ["contacts", { name: "Fictional Manager Person" }, { notes: "Edited by a Manager." }], ["pursuits", { title: "Fictional Manager Pursuit" }, { stage: "Capture" }]] as const) {
    const created = (await ok(m.send("POST", `/api/${kind}`, body), `POST ${kind}`)).json();
    await ok(m.send("PUT", `/api/${kind}/${created.id}`, edit), `PUT own ${kind}`);
    await ok(m.send("DELETE", `/api/${kind}/${created.id}`), `DELETE own ${kind}`);
  }
  await ok(m.send("PUT", "/api/partners/p1", { notes: "Edited by a Manager." }), "PUT p1");
  await ok(m.send("PUT", "/api/contacts/k1", { notes: "Edited by a Manager." }), "PUT k1");
  await ok(m.send("PUT", "/api/pursuits/o1", { stage: "Capture" }), "PUT o1");
  for (const url of ["/api/partners/p1", "/api/contacts/k1", "/api/pursuits/o1"]) await ok(m.send("DELETE", url), `DELETE ${url}`);

  const rb = (await ok(m.send("POST", "/api/responses", { title: "Fictional RFI", kind: "RFI", owner: "JM", due: "2030-01-01T10:00" }), "POST responses")).json();
  await ok(m.send("PUT", "/api/responses/r1", { title: "Renamed by a Manager" }), "PUT r1");
  await ok(m.send("POST", "/api/responses/r1/status", { status: "Skipped" }), "status r1");
  await ok(m.send("DELETE", `/api/responses/${rb.id}`), "DELETE own response");
  await ok(m.send("DELETE", "/api/responses/r1"), "DELETE r1");
  await ok(m.send("POST", "/api/followups/f1/done", { done: true }), "follow-up done");

  await ok(m.get("/api/import/targets"), "import targets");
  await ok(m.send("POST", "/api/import/preview", { kind: "partners", csv: "name\nFictional Preview Co\n", mapping: { name: 0 } }), "import preview");
  const own = (await ok(m.send("POST", "/api/import/commit", { kind: "contacts", csv: "name\nFictional Import Person\n", mapping: { name: 0 }, filename: "m.csv" }), "import commit")).json();
  const theirs = (await ok(a.send("POST", "/api/import/commit", { kind: "partners", csv: "name\nFictional Admin Import Co\n", mapping: { name: 0 }, filename: "a.csv" }), "admin import")).json();
  const batches = (await ok(m.get("/api/import/batches"), "import batches")).json();
  assert.deepEqual(batches.map((b: any) => [b.id, b.canUndo]).sort(), [[own.batchId, true], [theirs.batchId, true]].sort(), "sees and may undo every batch");
  await ok(m.send("POST", `/api/import/batches/${own.batchId}/undo`), "undo own import");
  await ok(m.send("POST", `/api/import/batches/${theirs.batchId}/undo`), "undo the Admin's import");

  for (const kind of ["partners", "contacts", "pursuits"]) {
    const res = await ok(m.get(`/api/export/${kind}.csv`), `export ${kind}`);
    assert.match(String(res.headers["content-type"]), /^text\/csv/);
  }
  const log = (await ok(m.get("/api/activity?limit=500"), "activity log")).json();
  assert.ok(log.length && log.every((r: any) => r.user_email === MANAGER), "the log holds only the Manager's own entries");
  assert.equal(batches.find((b: any) => b.id === theirs.batchId).created_by_email, null, "who ran someone else's import is not shown");
  for (const url of ["/api/activity?entity=partner&entityId=p1", "/api/dashboard", "/api/bootstrap"]) await ok(m.get(url), url);
  assert.ok(activity(db).some(r => r.user_email === MANAGER && r.action === "export"));
});

test("Manager gets 403 forbidden on every Settings API (users, passwords, permissions, profile, AI usage) and nothing changes", async () => {
  const { db, adminId, managerId, m } = await managerSetup();
  const snapshot = () => JSON.stringify({
    users: db.prepare("SELECT id, email, role, active, password_hash FROM users ORDER BY id").all(),
    perms: db.prepare("SELECT * FROM role_permissions").all(),
    settings: db.prepare("SELECT * FROM settings ORDER BY key").all(),
    sessions: db.prepare("SELECT COUNT(*) n FROM sessions").get()
  });
  const before = snapshot(), logged = activity(db).length;
  const profile = (await m.get("/api/profile")).json();
  assert.equal(profile.canEdit, false);
  const calls: [string, ReturnType<Client["get"]>][] = [
    ["GET /api/users", m.get("/api/users")],
    ["POST /api/users", m.send("POST", "/api/users", { email: "x@example.com", name: "X", role: "Admin", password: "long-enough-password" })],
    ["PATCH admin role", m.send("PATCH", `/api/users/${adminId}`, { role: "Viewer" })],
    ["PATCH own role", m.send("PATCH", `/api/users/${managerId}`, { role: "Admin" })],
    ["PATCH admin active", m.send("PATCH", `/api/users/${adminId}`, { active: false })],
    ["reset password", m.send("POST", `/api/users/${adminId}/reset-password`)],
    ["GET /api/permissions", m.get("/api/permissions")],
    ["PUT /api/permissions", m.send("PUT", "/api/permissions", { overrides: { Editor: { export: false } } })],
    ["PUT own permissions", m.send("PUT", "/api/permissions", { overrides: { Manager: { editProfile: true } } })],
    ["reset permissions", m.send("POST", "/api/permissions/reset")],
    ["PUT /api/profile", m.send("PUT", "/api/profile", { naics: ["541512"], setAsides: [], vehicles: [] })],
    ["PUT /api/profile (same values)", m.send("PUT", "/api/profile", profile.profile)],
    ["GET /api/ai/usage", m.get("/api/ai/usage")]
  ];
  for (const [what, p] of calls) {
    const res = await p;
    assert.equal(res.statusCode, 403, `${what} -> ${res.statusCode} ${res.body}`);
    assert.equal(res.json().code, "forbidden", what);
  }
  assert.equal(snapshot(), before, "no user, password, permission, profile or session changed");
  assert.equal(activity(db).length, logged, "denied requests write nothing");
});

/** The rail the Worker ships: NAV_GROUPS and renderNav from the embedded client.js, App.can from core.js, fed /api/auth/me. */
function railFor(me: any) {
  const client = shipped("client.js"), core = shipped("core.js");
  const src = [/  const CAP_KEYS = [\s\S]*?\n  \};\n/.exec(core)?.[0], /  const NAV_GROUPS = \[[\s\S]*?\n  \];\n/.exec(client)?.[0], /  function navGroupItems\(group, items\) \{[\s\S]*?\n  \}\n/.exec(client)?.[0], /  const navHref = .*\n/.exec(client)?.[0], /  function renderNav\(\) \{[\s\S]*?\n  \}\n/.exec(client)?.[0],
    /  const NAV_AREAS = \[[\s\S]*?\n  function renderAreas\(\) \{[\s\S]*?\n  \}\n/.exec(client)?.[0]];
  assert.ok(src.every(Boolean), "rail and can() source found");
  const els: Record<string, any> = {};
  const $ = (sel: string) => (sel.startsWith("#") ? (els[sel] ??= { innerHTML: "", hidden: false }) : null);
  const App = { user: me.user, caps: me.capabilities, perms: me.permissions };
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  vm.runInContext(`${src.join("\n")}\nrenderNav();`, vm.createContext({ App, A: App, $, esc, icon: () => "", navRoute: () => "dashboard" }));
  const nav = els["#nav"];
  // The bar across the top is built from the same list: an area shows only when this role can open a page in it.
  const areas = [...els["#areas"].innerHTML.matchAll(/<a [^>]*>([^<]+)/g)].map(x => x[1]);
  assert.deepEqual(areas, ["Home", "Pursuits", "Proposals", "Relationships", "Planning"]);
  assert.equal(els["#area-admin"].innerHTML !== "", me.capabilities.viewActivity || me.capabilities.import || me.capabilities.manageUsers, "Data and settings shows only for roles with a page in it");
  return [...nav.innerHTML.matchAll(/href="#\/([a-z/]+)"/g)].map(x => x[1]);
}

test("/api/auth/me gives Manager every data capability and no Settings ones; the rail hides Settings and keeps Import and Activity log", async () => {
  const { app, db, a, m } = await managerSetup();
  const me = (await m.get("/api/auth/me")).json();
  assert.equal(me.user.role, "Manager");
  assert.deepEqual(me.capabilities, MANAGER_CAPS);
  assert.deepEqual(me.permissions, { create: true, export: true, import: true, editProfile: false, viewActivity: true, manageUsers: false, useAi: false });

  const rail = railFor(me);
  assert.deepEqual(rail, ["home", "dashboard", "pipeline", "pursuits", "proposals", "respond", "followups", "calendar", "partners", "contacts", "roadmap", "financial", "import", "activity"]);
  assert.ok(!rail.some(r => r.startsWith("settings")));
  const adminRail = railFor((await a.get("/api/auth/me")).json());
  assert.ok(adminRail.includes("settings/profile") && adminRail.includes("settings/users") && adminRail.includes("settings/integrations"), "Admins still see Settings, Users and Integrations");
  await addUser(db, "viewer@example.com", "Viewer");
  assert.deepEqual(railFor((await (await login(app, "viewer@example.com")).get("/api/auth/me")).json()), ["home", "dashboard", "pipeline", "pursuits", "proposals", "respond", "followups", "calendar", "partners", "contacts", "roadmap", "financial"], "Viewer still has no Import, Activity log or Settings");
  const client = shipped("client.js");
  assert.match(client, /A\.views\.settings = \{\s+title: "Settings",\s+async render\(el\) \{\s+if \(!A\.can\("manageUsers"\)\)/);
  assert.match(client, /actions\["edit-profile"\] = \(\) => \{[\s\S]{0,120}if \(!A\.can\("editProfile"\)\)/);
});

test("Manager defaults stay record-only; an Admin can grant Settings caps and the grid shows every cell unlocked", async () => {
  const { db, a, m } = await managerSetup();
  assert.deepEqual((await m.get("/api/auth/me")).json().capabilities, MANAGER_CAPS);
  assert.equal(await status(m.get("/api/users")), 403);
  assert.equal(await status(m.get("/api/export/partners.csv")), 200);

  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Manager: { editProfile: true, manageSchema: true, export: false } } })).statusCode, 200);
  assert.equal(await status(m.send("PUT", "/api/profile", (await m.get("/api/profile")).json().profile)), 200);
  assert.equal(await status(m.send("POST", "/api/custom-fields", { entity: "partners", type: "text", label: "Mgr field" })), 201);
  assert.equal(await status(m.get("/api/export/partners.csv")), 403);
  assert.equal((await a.send("POST", "/api/permissions/reset")).statusCode, 200);
  assert.deepEqual((await m.get("/api/auth/me")).json().capabilities, MANAGER_CAPS);

  const grid = (await a.get("/api/permissions")).json();
  assert.deepEqual(grid.roles, ["Admin", "Manager", "Editor", "Member", "Viewer"]);
  assert.deepEqual(Object.fromEntries(grid.rows.map((r: any) => [r.key, r.allowed.Manager])), MANAGER_CAPS);
  assert.ok(grid.rows.every((r: any) => r.locked.Manager === false && r.defaults.Manager === r.allowed.Manager));
  assert.equal(grid.customized, false);
  assert.deepEqual(grid, permissionMatrix());
  const client = fs.readFileSync(fileURLToPath(new URL("../../app/public/client.js", import.meta.url)), "utf8");
  assert.match(client, /const USER_ROLES = \["Admin", "Manager", "Editor", "Member", "Viewer"\];/);
  assert.match(client, /Admins can change any role's permissions/);
  assert.match(client, /account owner always keeps full access/);
});

test("Admin, Editor, Member and Viewer keep their exact capabilities; Admins can assign the Manager role", async () => {
  const { app, db, a } = await managerSetup();
  assert.deepEqual([...ROLES], ["Admin", "Manager", "Editor", "Member", "Viewer"]);
  const expected = {
    Admin: { read: true, create: true, edit: true, delete: true, import: true, importPursuits: true, export: true, viewActivity: true, editProfile: true, manageUsers: true, resetPasswords: true, backup: true, manageSchema: true, editRoadmap: true },
    Editor: { read: true, create: true, edit: true, delete: true, import: true, importPursuits: false, export: true, viewActivity: true, editProfile: true, manageUsers: false, resetPasswords: false, backup: false, manageSchema: false, editRoadmap: true },
    Member: { read: true, create: true, edit: "own", delete: "own", import: true, importPursuits: false, export: false, viewActivity: false, editProfile: false, manageUsers: false, resetPasswords: false, backup: false, manageSchema: false, editRoadmap: false },
    Viewer: { read: true, create: false, edit: false, delete: false, import: false, importPursuits: false, export: false, viewActivity: false, editProfile: false, manageUsers: false, resetPasswords: false, backup: false, manageSchema: false, editRoadmap: false }
  };
  for (const role of ["Editor", "Member", "Viewer"] as const) await addUser(db, `${role.toLowerCase()}@example.com`, role);
  for (const [role, caps] of Object.entries(expected)) {
    const c = role === "Admin" ? a : await login(app, `${role.toLowerCase()}@example.com`);
    assert.deepEqual((await c.get("/api/auth/me")).json().capabilities, caps, role);
  }
  const v = await login(app, "viewer@example.com");
  const w = await v.send("POST", "/api/partners", { name: "Fictional Viewer Co" });
  assert.deepEqual([w.statusCode, w.json().error, w.json().code], [403, "Your role cannot add records.", "forbidden"], "Viewer stays read-only at defaults");

  const created = await a.send("POST", "/api/users", { email: "new-manager@example.com", name: "Fictional Manager", role: "Manager", password: "long-enough-password" });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().role, "Manager");
  const editor = (db.prepare("SELECT id FROM users WHERE email = 'editor@example.com'").get() as any).id;
  assert.equal((await a.send("PATCH", `/api/users/${editor}`, { role: "Manager" })).json().role, "Manager");
  assert.equal((await a.send("PATCH", `/api/users/${editor}`, { role: "Editor" })).json().role, "Editor");
});

const rayEnv = () => ({ SEED_ADMIN_EMAIL: ADMIN, SEED_ADMIN_PASSWORD: PW, SEED_VIEWER_EMAIL: "Ray@Example.com", SEED_VIEWER_PASSWORD: "ray-" + PW, SEED_VIEWER_NAME: "Ray (Manager demo)" });
const seedAll = async (db: ReturnType<typeof openTestDb>, env: Record<string, string>, logs: string[] = []) => { while (!(await seedStep(db, env, m => logs.push(m)))); };

test("Ray's seeded demo login (SEED_VIEWER_EMAIL) is a Manager", async () => {
  const db = openTestDb("do");
  const env = rayEnv();
  await seedAll(db, env);
  assert.deepEqual(db.prepare("SELECT email, name, role FROM users ORDER BY id").all(), [
    { email: ADMIN, name: "Sample Admin", role: "Admin" },
    { email: "ray@example.com", name: "Ray (Manager demo)", role: "Manager" }
  ]);
  const app = await buildApp(loadConfig({}, { logLevel: "silent" }), db);
  const ray = await login(app, "ray@example.com", env.SEED_VIEWER_PASSWORD);
  assert.deepEqual((await ray.get("/api/auth/me")).json().capabilities, MANAGER_CAPS);
  assert.equal(await status(ray.send("POST", "/api/partners", { name: "Fictional Ray Co" })), 201);
  assert.equal(await status(ray.get("/api/users")), 403);

  const unnamed = openTestDb("do");
  await seedAll(unnamed, { ...env, SEED_VIEWER_NAME: "" });
  assert.deepEqual(unnamed.prepare("SELECT name, role FROM users WHERE email = 'ray@example.com'").get(), { name: "Demo manager (records, no Settings)", role: "Manager" });
  assert.equal((await createUser(openTestDb(), { email: "ray@example.com", name: "Ray", role: "manager", password: env.SEED_VIEWER_PASSWORD }) as any).role, "Manager");
});

test("an instance seeded before 005 upgrades Ray from Viewer to Manager once, logged; an Admin's later change sticks", async () => {
  const db = openTestDb("do");
  const env = rayEnv(), logs: string[] = [];
  await seedAll(db, env);
  // What an older instance looks like: the demo login was created as a Viewer and the upgrade never ran.
  db.prepare("UPDATE users SET role = 'Viewer' WHERE email = 'ray@example.com'").run();
  db.prepare("DELETE FROM seed_state WHERE step = 'viewer_manager'").run();
  const ray = () => (db.prepare("SELECT role FROM users WHERE email = 'ray@example.com'").get() as any).role;

  assert.equal(await seedStep(db, env, m => logs.push(m)), true);
  assert.equal(ray(), "Manager");
  assert.deepEqual(logs, ["seed: viewer role changed to Manager."]);
  const row = activity(db).filter(r => r.action === "user_edit").at(-1);
  assert.equal(row.user_email, "seed");
  assert.deepEqual(JSON.parse(row.changes), { role: { from: "Viewer", to: "Manager" } });
  assert.ok(!logs.join("\n").includes(env.SEED_VIEWER_PASSWORD));

  db.prepare("UPDATE users SET role = 'Viewer' WHERE email = 'ray@example.com'").run();
  assert.equal(await seedStep(db, env), true);
  assert.equal(ray(), "Viewer", "runs once; an Admin's choice is kept");

  // A database that never went through this seeding is left alone, as before.
  const manual = openTestDb("do");
  await addUser(manual, "ray@example.com", "Viewer");
  assert.equal(await seedStep(manual, env), true);
  assert.equal((manual.prepare("SELECT role FROM users WHERE email = 'ray@example.com'").get() as any).role, "Viewer");
});

test("migration 005 is embedded as-is and, on Durable Object storage, keeps every user, id, session and reference", () => {
  const file = fileURLToPath(new URL("../../app/migrations/005_manager_role.sql", import.meta.url));
  assert.deepEqual(MIGRATIONS.find(([f]) => f === "005_manager_role.sql"), ["005_manager_role.sql", fs.readFileSync(file, "utf8")]);
  const db = asAppDb(createShimDb(durableObjectExecutor(fakeDurableObjectStorage())));
  migrate(db, MIGRATIONS.filter(([f]) => f < "005"));
  assert.throws(() => db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('m@example.com', 'M', 'Manager', 'h')").run(), /CHECK constraint failed/, "before 005");
  db.exec(`INSERT INTO users (id, email, name, role, password_hash, active, failed_attempts, locked_until, created_at) VALUES
    (1, 'admin@example.com', 'Admin', 'Admin', 'h1', 1, 0, NULL, '2026-01-01T00:00:00.000Z'),
    (2, 'ray@example.com', 'Ray', 'Viewer', 'h2', 1, 2, 123, '2026-01-02T00:00:00.000Z'),
    (5, 'old@example.com', 'Old', 'Member', 'h5', 0, 0, NULL, '2026-01-03T00:00:00.000Z');
    INSERT INTO sessions VALUES ('tok', 2, 'csrf', 1, 9999999999999);
    INSERT INTO import_batches (id, kind, created_by, undone_by) VALUES ('b1', 'partners', 2, 1);
    INSERT INTO partners (id, name, created_by, import_batch_id) VALUES ('p1', 'Fictional Co', 2, 'b1');
    INSERT INTO responses (id, kind, title, due, created_by) VALUES ('r1', 'RFI', 'Fictional RFI', '2030-01-01T10:00', 5);`);
  const users = db.prepare("SELECT * FROM users ORDER BY id").all();
  assert.deepEqual(migrate(db), ["005_manager_role.sql", "006_followups.sql", "007_custom_fields.sql", "008_mfa_sso.sql", "009_pipeline_phases.sql", "010_financial.sql", "011_contact_division.sql", "012_response_market_survey.sql", "013_activity_owner.sql", "014_contracts_integrations.sql", "015_partner_details.sql", "016_partner_contributions.sql", "017_qa_cutoff.sql", "018_saved_searches.sql", "019_require_pw_change.sql", "020_target_pct.sql", "021_roadmap.sql", "022_proposals.sql", "023_pursuit_import.sql", "026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql"]);
  // Later migrations add columns; every value that was there before is unchanged.
  const keep = (rows: any[], like: any) => rows.map(r => Object.fromEntries(Object.keys(like).map(k => [k, r[k]])));
  assert.deepEqual(keep(db.prepare("SELECT * FROM users ORDER BY id").all(), users[0] as any), users);
  assert.deepEqual(db.prepare("SELECT * FROM sessions").all(), [{ token_hash: "tok", user_id: 2, csrf_token: "csrf", created_at: 1, expires_at: 9999999999999, auth_method: "password", last_seen_at: null }]);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_005'").all(), []);

  db.prepare("UPDATE users SET role = 'Manager' WHERE id = 2").run();
  assert.throws(() => db.prepare("UPDATE users SET role = 'Owner' WHERE id = 2").run(), /CHECK constraint failed/);
  assert.throws(() => db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('RAY@example.com', 'R', 'Viewer', 'h')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("DELETE FROM users WHERE id = 2").run(), /FOREIGN KEY/, "references still enforced");
  assert.equal(db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('n@example.com', 'N', 'Member', 'h')").run().lastInsertRowid, 6, "ids continue after the highest");
});
