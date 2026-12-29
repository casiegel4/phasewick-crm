import { test } from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, addUser, login, openTestDb, setup, tryLogin } from "./helpers.js";
import { BACKUP_FORMAT, RESTORE_TABLES, restoreBackup, validateBackup } from "../../app/src/backup.js";

type DB = Awaited<ReturnType<typeof setup>>["db"];
const URL = "/api/backup/restore";
const rows = (db: DB, t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
const snapshot = (db: DB) => Object.fromEntries(RESTORE_TABLES.map(t => [t, rows(db, t)]));
const kept = (db: DB) => ({ users: rows(db, "users"), sessions: rows(db, "sessions").length, activity: rows(db, "activity_log").length });

async function admin() {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.get("/api/backup/export");
  assert.equal(res.statusCode, 200);
  return { app, db, a, backup: res.json() };
}

test("Export all: Admin downloads every table as JSON, without sessions or password hashes, and it is logged", async () => {
  const { db, backup } = await admin();
  assert.equal(backup.format, BACKUP_FORMAT);
  assert.equal(backup.version, 1);
  assert.deepEqual(backup.migrations, (db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as any[]).map(r => r.version));
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map(r => r.name).filter(n => !["sessions", "auth_challenges", "sso_states", "mfa_recovery_codes", "saved_searches", "ai_provider_settings", "ai_provider_keys", "password_resets"].includes(n));
  assert.deepEqual(Object.keys(backup.tables).sort(), tables.sort());
  for (const t of tables) assert.equal(backup.tables[t].length, rows(db, t).length - (t === "activity_log" ? 1 : 0), t);
  assert.ok(backup.tables.partners.length > 0 && backup.tables.activity_log.length > 0);
  assert.ok(backup.tables.users.every((u: any) => !("password_hash" in u)));
  assert.ok(backup.tables.users.every((u: any) => !("mfa_secret" in u) && !("mfa_pending_secret" in u)), "no MFA secrets");
  const hash = (db.prepare("SELECT password_hash FROM users WHERE email = ?").get(ADMIN) as any).password_hash as string;
  assert.ok(!JSON.stringify(backup).includes(hash.split("$").pop()!), "no hash material");
  const log = activity(db).filter(r => r.action === "backup_export");
  assert.equal(log.length, 1);
  assert.match(log[0].summary, /^Exported a full backup \(\d+ tables, \d+ rows\)$/);
});

test("export headers: JSON attachment, not cached", async () => {
  const { app } = await setup();
  const res = await (await login(app, ADMIN)).get("/api/backup/export");
  assert.match(String(res.headers["content-type"]), /^application\/json/);
  assert.match(String(res.headers["content-disposition"]), /^attachment; filename="phasewick-backup-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(res.headers["cache-control"], "no-store");
});

test("Manager, Editor, Member and Viewer get 403 on export and restore; signed out gets 401; restore needs CSRF", async () => {
  const { app, db, a, backup } = await admin();
  const before = snapshot(db);
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) {
    await addUser(db, `${role.toLowerCase()}@example.com`, role);
    const c = await login(app, `${role.toLowerCase()}@example.com`);
    assert.equal((await c.get("/api/backup/export")).statusCode, 403, `${role} export`);
    for (const body of [{ backup, dryRun: true }, { backup, confirm: "RESTORE" }]) assert.equal((await c.send("POST", URL, body)).statusCode, 403, `${role} restore`);
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/backup/export" })).statusCode, 401);
  const noCsrf = await app.inject({ method: "POST", url: URL, payload: { backup, confirm: "RESTORE" }, cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");
  assert.deepEqual(snapshot(db), before);
  assert.equal(activity(db).filter(r => r.action === "backup_restore").length, 0);
});


test("restore auth and role checks run before the body is read: invalid JSON is still 401/403, Admin still 400", async () => {
  const { app, db } = await setup({ clientsEnabled: true, clientFilesEnabled: true });
  await addUser(db, "viewer-restore@example.com", "Viewer");
  const bad = "{not-json";
  const headers = { "content-type": "application/json" };

  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const preToken = pre.json().csrfToken;
  const signedOut = await app.inject({
    method: "POST", url: URL, payload: bad,
    headers: { ...headers, "x-csrf-token": preToken },
    cookies: { iqsig_csrf: preToken }
  });
  assert.equal(signedOut.statusCode, 401, signedOut.body);
  assert.equal(signedOut.json().error, "Please sign in.");

  const v = await login(app, "viewer-restore@example.com");
  const csrf = (await v.get("/api/auth/me")).json().csrfToken;
  const forbidden = await app.inject({
    method: "POST", url: URL, payload: bad,
    headers: { ...headers, "x-csrf-token": csrf },
    cookies: { iqsig_sid: v.sid }
  });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  assert.equal(forbidden.json().code, "forbidden");

  const a = await login(app, ADMIN);
  assert.equal((await a.send("POST", "/api/account/step-up", { password: PW })).statusCode, 200);
  const adminCsrf = (await a.get("/api/auth/me")).json().csrfToken;
  const adminBad = await app.inject({
    method: "POST", url: URL, payload: bad,
    headers: { ...headers, "x-csrf-token": adminCsrf },
    cookies: { iqsig_sid: a.sid }
  });
  assert.equal(adminBad.statusCode, 400, adminBad.body);
  assert.equal(activity(db).filter((r: any) => r.action === "backup_restore").length, 0);
});

test("restore round trip: dry run changes nothing, the typed phrase is required, then the data matches the backup", async () => {
  const { app, db, a, backup } = await admin();
  const saved = snapshot(db);
  const pid = (saved.partners[0] as any).id;
  assert.equal((await a.send("DELETE", `/api/partners/${pid}`)).statusCode, 200);
  assert.equal((await a.send("POST", "/api/pursuits", { title: "Fictional pursuit after backup" })).statusCode, 201);
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Editor: { export: false } } })).statusCode, 200);
  const changed = snapshot(db), keptBefore = kept(db);

  const dry = await a.send("POST", URL, { backup, dryRun: true });
  assert.equal(dry.statusCode, 200);
  assert.equal(dry.json().incoming.partners, saved.partners.length);
  assert.equal(dry.json().current.partners, saved.partners.length - 1);
  assert.deepEqual(snapshot(db), changed, "dry run writes nothing");

  for (const confirm of [undefined, "", "restore", "yes"]) {
    const res = await a.send("POST", URL, { backup, confirm });
    assert.equal(res.statusCode, 400, String(confirm));
    assert.match(res.json().error, /Type RESTORE to confirm/);
  }
  assert.deepEqual(snapshot(db), changed);

  const res = await a.send("POST", URL, { backup, confirm: "RESTORE" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().counts.partners, saved.partners.length);
  assert.deepEqual(snapshot(db), saved);
  assert.equal((await a.get("/api/permissions")).json().customized, false, "role permissions restored too");

  const after = kept(db);
  assert.deepEqual(after.users, keptBefore.users, "users untouched");
  assert.equal(after.sessions, keptBefore.sessions, "sessions untouched");
  assert.equal(after.activity, keptBefore.activity + 1, "activity log kept, one restore entry added");
  const entry = activity(db).at(-1);
  assert.equal(entry.action, "backup_restore");
  assert.equal(JSON.parse(entry.changes).after.partners, saved.partners.length);
  assert.equal((await a.get("/api/users")).statusCode, 200, "the Admin's session still works");
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 200, "the Admin can still sign in");
});

test("validation: wrong format, version, schema, tables, columns, values and bad permission rows are refused before any write", async () => {
  const { db, a, backup } = await admin();
  const before = snapshot(db);
  const copy = () => JSON.parse(JSON.stringify(backup));
  const cases: [string, (b: any) => any, RegExp][] = [
    ["not an object", () => "nope", /not a Phasewick backup/],
    ["format", b => ({ ...b, format: "other" }), /not a Phasewick backup/],
    ["version", b => ({ ...b, version: 2 }), /format version 2/],
    // Drop more than the trailing optional suffix (026..048, fifteen migrations) so migrationsMatch still refuses.
    ["migrations", b => ({ ...b, migrations: b.migrations.slice(0, -20) }), /different database version/],
    ["missing table", b => { delete b.tables.partners; return b; }, /missing the partners table/],
    ["unknown column", b => { b.tables.partners[0].is_admin = 1; return b; }, /column this database does not have/],
    ["object value", b => { b.tables.partners[0].notes = { x: 1 }; return b; }, /not text, a number or empty/],
    ["boolean value", b => { b.tables.team[0].name = true; return b; }, /not text, a number or empty/],
    ["unknown role permission", b => { b.tables.role_permissions.push({ role: "Owner", capability: "manageUsers", allowed: 0 }); return b; }, /unknown role or a value that is not 0 or 1/],
    ["bad allowed value", b => { b.tables.role_permissions.push({ role: "Viewer", capability: "create", allowed: 2 }); return b; }, /unknown role or a value that is not 0 or 1/],
    ["unknown capability", b => { b.tables.role_permissions.push({ role: "Viewer", capability: "fly", allowed: 1 }); return b; }, /unknown capability/],
    ["constructor role", b => { b.tables.role_permissions.push({ role: "constructor", capability: "manageUsers", allowed: 0 }); return b; }, /unknown role or a value that is not 0 or 1/],
    ["toString role", b => { b.tables.role_permissions.push({ role: "toString", capability: "create", allowed: 0 }); return b; }, /unknown role or a value that is not 0 or 1/]
  ];
  for (const [label, make, error] of cases) {
    for (const extra of [{ dryRun: true }, { confirm: "RESTORE" }]) {
      const res = await a.send("POST", URL, { backup: make(copy()), ...extra });
      assert.equal(res.statusCode, 400, label);
      assert.match(res.json().error, error, label);
    }
  }
  assert.deepEqual(snapshot(db), before);
  assert.equal(activity(db).filter(r => r.action === "backup_restore").length, 0);
});

test("all or nothing: a row that breaks a database rule late in the file rolls back every table", async () => {
  const { db, a, backup } = await admin();
  assert.equal((await a.send("POST", "/api/partners", { name: "Fictional partner after backup" })).statusCode, 201);
  const before = snapshot(db), logged = activity(db).length;
  const bad = JSON.parse(JSON.stringify(backup));
  bad.tables.partners = [];
  bad.tables.followups.push({ ...bad.tables.followups[0] });
  const res = await a.send("POST", URL, { backup: bad, confirm: "RESTORE" });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /followups row \d+ breaks a database rule.*Nothing was changed\./);
  assert.deepEqual(snapshot(db), before, "earlier tables were not left half-replaced");
  assert.equal(activity(db).length, logged, "no restore entry");

  const badCheck = JSON.parse(JSON.stringify(backup));
  badCheck.tables.responses[0].status = "Shipped";
  assert.equal((await a.send("POST", URL, { backup: badCheck, confirm: "RESTORE" })).statusCode, 400);
  assert.deepEqual(snapshot(db), before);
});

test("restore cannot escalate or lock out: users in the file are ignored, and unknown creators become empty", async () => {
  const { app, db, a, backup } = await admin();
  const editorId = await addUser(db, "editor@example.com", "Editor");
  const users = rows(db, "users");
  const evil = JSON.parse(JSON.stringify(backup));
  evil.tables.users = [{ id: editorId, email: "editor@example.com", name: "editor", role: "Admin", active: 1 }, { id: 1, email: ADMIN, name: "Admin", role: "Viewer", active: 0 }];
  evil.tables.sessions = [{ token_hash: "x", user_id: editorId, csrf_token: "y", created_at: 0, expires_at: Date.now() + 1e9 }];
  evil.tables.partners[0].created_by = 9999;
  const res = await a.send("POST", URL, { backup: evil, confirm: "RESTORE" });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(rows(db, "users"), users, "roles, active flags and passwords unchanged");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sessions WHERE token_hash = 'x'").get() as any).n, 0);
  assert.equal((db.prepare("SELECT created_by FROM partners WHERE id = ?").get(evil.tables.partners[0].id) as any).created_by, null);
  const editor = await login(app, "editor@example.com");
  assert.equal((await editor.get("/api/auth/me")).json().user.role, "Editor");
  assert.equal((await editor.get("/api/backup/export")).statusCode, 403);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 200);
});

test("Durable Object storage: export and an all-or-nothing restore work through transactionSync", async () => {
  const { app, db } = await setup({}, openTestDb("do"));
  const a = await login(app, ADMIN);
  const backup = (await a.get("/api/backup/export")).json();
  assert.ok(!Object.keys(backup.tables).some(t => t.startsWith("_cf_") || t === "sessions"));
  const saved = snapshot(db);
  assert.equal((await a.send("DELETE", `/api/partners/${(saved.partners[0] as any).id}`)).statusCode, 200);
  const changed = snapshot(db);
  const bad = JSON.parse(JSON.stringify(backup));
  bad.tables.ai_suggestions = [{ pursuit_id: "o1", score: 50, reason: "Fictional." }, { pursuit_id: "o1", score: 60, reason: "Duplicate." }];
  assert.equal((await a.send("POST", URL, { backup: bad, confirm: "RESTORE" })).statusCode, 400);
  assert.deepEqual(snapshot(db), changed, "rolled back inside the Durable Object transaction");
  assert.equal((await a.send("POST", URL, { backup, confirm: "RESTORE" })).statusCode, 200);
  assert.deepEqual(snapshot(db), saved);
  assert.equal((await tryLogin(app, ADMIN, PW)).statusCode, 200);
});

const JSON_CASES: [string, string, unknown[]][] = [
  ["partners", "caps", ["not json", "{", '{"a":1}', "[1]", 5, null]],
  ["partners", "vehicles", ["not json", '"text"']],
  ["partners", "history", ["[", '["text"]', "[null]"]],
  ["contacts", "log", ["not json", "{}"]],
  ["pursuits", "partners", ["{", '{"0":"p1"}']],
  ["pursuits", "contacts", ["x", "[[]]"]],
  ["pursuits", "history", ["nope", "[1]"]],
  ["company_profile", "naics", ["x", '"541512"']],
  ["company_profile", "set_asides", ["[", "{}"]],
  ["company_profile", "vehicles", ["]", "[2]"]]
];

test("restore refuses invalid JSON in every JSON-text column, before any write, and every page still loads", async () => {
  const { db, a, backup } = await admin();
  const before = snapshot(db);
  for (const [t, col, values] of JSON_CASES) {
    for (const value of values) {
      const bad = JSON.parse(JSON.stringify(backup));
      bad.tables[t][0][col] = value;
      for (const extra of [{ dryRun: true }, { confirm: "RESTORE" }]) {
        const res = await a.send("POST", URL, { backup: bad, ...extra });
        assert.equal(res.statusCode, 400, `${t}.${col} = ${JSON.stringify(value)}`);
        assert.match(res.json().error, new RegExp(`^${t} row 1 has a ${col} value that is not a valid JSON list`), `${t}.${col}`);
        assert.ok(!res.body.includes("not json"), "the value is not echoed");
      }
    }
  }
  assert.deepEqual(snapshot(db), before);
  assert.equal(activity(db).filter(r => r.action === "backup_restore").length, 0);
  for (const path of ["/api/bootstrap", "/api/partners", "/api/pursuits", "/api/contacts", "/api/dashboard", "/api/profile"]) assert.equal((await a.get(path)).statusCode, 200, path);
});

test("restore refuses values outside the app's choices, ids the app would not make and a profile the editor would refuse", async () => {
  const { db, a, backup } = await admin();
  const before = snapshot(db);
  const cases: [string, (b: any) => void, RegExp][] = [
    ["pursuit stage", b => { b.tables.pursuits[0].stage = "Bogus"; }, /pursuits row 1 has a stage value that is not one of the app's choices/],
    ["partner type", b => { b.tables.partners[0].type = "Overlord"; }, /partners row 1 has a type value/],
    ["partner ta", b => { b.tables.partners[0].ta = 1; }, /partners row 1 has a ta value/],
    ["contact kind", b => { b.tables.contacts[0].kind = "Alien"; }, /contacts row 1 has a kind value/],
    ["response status", b => { b.tables.responses[0].status = "Shipped"; }, /responses row 1 has a status value/],
    ["hostile id", b => { b.tables.partners[0].id = '"><img src=x onerror=alert(1)>'; }, /partners row 1 has an id that is not/],
    ["long id", b => { b.tables.team[0].id = "x".repeat(65); }, /team row 1 has an id that is not/],
    ["numeric id", b => { b.tables.followups[0].id = 7; }, /followups row 1 has an id that is not/],
    ["missing id", b => { delete b.tables.contacts[0].id; }, /contacts row 1 has an id that is not/],
    ["ai suggestion id", b => { b.tables.ai_suggestions.push({ pursuit_id: "o 1", score: 50, reason: "Fictional.", model: "m" }); }, /ai_suggestions row \d+ has an id that is not/],
    ["bad NAICS", b => { b.tables.company_profile[0].naics = '["12"]'; }, /company_profile row 1 has a match-score profile the app would not accept/],
    ["bad set-aside", b => { b.tables.company_profile[0].set_asides = '["Made up"]'; }, /company_profile row 1 has a match-score profile/]
  ];
  for (const [label, edit, error] of cases) {
    const bad = JSON.parse(JSON.stringify(backup));
    edit(bad);
    const res = await a.send("POST", URL, { backup: bad, dryRun: true });
    assert.equal(res.statusCode, 400, label);
    assert.match(res.json().error, error, label);
    assert.ok(!res.body.includes("<img"), label);
  }
  assert.deepEqual(snapshot(db), before);
});

test("restore clears links to records the file does not have; the dry run counts them and the log records it", async () => {
  const { db, a, backup } = await admin();
  const clean = await a.send("POST", URL, { backup, dryRun: true });
  assert.equal(clean.json().cleared, 0);
  const cut = JSON.parse(JSON.stringify(backup));
  cut.tables.team = [];
  cut.tables.partners = cut.tables.partners.slice(0, 3);
  const dry = await a.send("POST", URL, { backup: cut, dryRun: true });
  assert.equal(dry.statusCode, 200, dry.body);
  const cleared = dry.json().cleared;
  assert.ok(cleared > 0);
  const res = await a.send("POST", URL, { backup: cut, confirm: "RESTORE" });
  assert.equal(res.statusCode, 200, res.body);
  const partnerIds = new Set((rows(db, "partners") as any[]).map(p => p.id));
  for (const p of rows(db, "pursuits") as any[]) {
    assert.equal(p.owner, "");
    assert.ok(JSON.parse(p.partners).every((id: string) => partnerIds.has(id)), p.id);
    assert.ok(!p.prime || partnerIds.has(p.prime), p.id);
  }
  for (const t of ["contacts", "responses", "followups"]) assert.ok((rows(db, t) as any[]).every(r => r.owner === ""), t);
  const entry = activity(db).at(-1);
  assert.equal(entry.action, "backup_restore");
  assert.match(entry.summary, new RegExp(`cleared ${cleared} links to missing records`));
  assert.equal(JSON.parse(entry.changes).cleared, cleared);
  for (const path of ["/api/bootstrap", "/api/dashboard"]) assert.equal((await a.get(path)).statusCode, 200, path);
});

test("second layer: restoreBackup reads the data back inside the transaction and rolls back if a page could not load it", async () => {
  const { db, a, backup } = await admin();
  const before = snapshot(db), logged = activity(db).length;
  const checked = validateBackup(db as any, backup);
  assert.ok(!("error" in checked));
  for (const [t, col] of [["partners", "caps"], ["pursuits", "partners"], ["company_profile", "naics"], ["contacts", "log"], ["partners", "vehicles"]]) {
    const tables = JSON.parse(JSON.stringify(checked.tables));
    tables[t][0][col] = t === "contacts" ? "{}" : "not json";
    let done = false;
    const result = restoreBackup(db as any, tables, () => { done = true; });
    assert.ok("error" in result, `${t}.${col}`);
    assert.match(result.error, /could not read the restored data back\. Nothing was changed\./);
    assert.equal(done, false);
    assert.deepEqual(snapshot(db), before, `${t}.${col} rolled back`);
  }
  assert.equal(activity(db).length, logged);
  assert.equal((await a.get("/api/bootstrap")).statusCode, 200);
});

test("Durable Object storage: invalid JSON is refused, and the read-back check rolls back inside transactionSync", async () => {
  const { app, db } = await setup({}, openTestDb("do"));
  const a = await login(app, ADMIN);
  const backup = (await a.get("/api/backup/export")).json();
  const before = snapshot(db);
  for (const [t, col, value] of [["partners", "caps", "not json"], ["pursuits", "partners", "{"], ["company_profile", "naics", "x"]]) {
    const bad = JSON.parse(JSON.stringify(backup));
    bad.tables[t][0][col] = value;
    const res = await a.send("POST", URL, { backup: bad, confirm: "RESTORE" });
    assert.equal(res.statusCode, 400, `${t}.${col}`);
    assert.match(res.json().error, /not a valid JSON list/);
  }
  const checked = validateBackup(db as any, backup);
  assert.ok(!("error" in checked));
  const tables = JSON.parse(JSON.stringify(checked.tables));
  tables.company_profile[0].naics = "x";
  const result = restoreBackup(db as any, tables, () => assert.fail("onDone must not run"));
  assert.ok("error" in result);
  assert.match(result.error, /could not read the restored data back/);
  assert.deepEqual(snapshot(db), before, "rolled back inside the Durable Object transaction");
  assert.equal((await a.get("/api/bootstrap")).statusCode, 200);
});

test("restore keeps custom field definitions and values together, and refuses a broken custom object", async () => {
  const { db, a } = await admin();
  const made = await a.send("POST", "/api/custom-fields", { entity: "partners", type: "text", label: "Badge code", key: "badge_code", searchable: true });
  assert.equal(made.statusCode, 201, made.body);
  const partner = await a.send("POST", "/api/partners", { name: "Fictional Backup Co", custom: { badge_code: "zephyr-token" } });
  assert.equal(partner.statusCode, 201, partner.body);
  const fresh = (await a.get("/api/backup/export")).json();
  assert.ok(fresh.tables.custom_fields.some((r: any) => r.key === "badge_code" && r.searchable === 1));
  assert.ok(fresh.tables.partners.some((r: any) => r.custom === '{"badge_code":"zephyr-token"}'));
  assert.equal((await a.send("POST", `/api/custom-fields/${made.json().id}/archive`)).statusCode, 200);
  assert.equal((await a.send("PUT", `/api/partners/${partner.json().id}`, { name: "Renamed Co" })).statusCode, 200);

  const res = await a.send("POST", URL, { backup: fresh, confirm: "RESTORE" });
  assert.equal(res.statusCode, 200, res.body);
  const defs = (await a.get("/api/custom-fields")).json().fields;
  assert.ok(defs.some((d: any) => d.key === "badge_code" && !d.archivedAt && d.searchable));
  const got = (await a.get("/api/partners")).json().find((p: any) => p.name === "Fictional Backup Co");
  assert.equal(got.custom.badge_code, "zephyr-token");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM custom_fields WHERE key = 'badge_code' AND archived_at IS NULL").get() as any).n, 1);

  const bad = JSON.parse(JSON.stringify(fresh));
  const row = bad.tables.partners.find((p: any) => p.name === "Fictional Backup Co");
  row.custom = "{";
  const refused = await a.send("POST", URL, { backup: bad, confirm: "RESTORE" });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /custom value that is not a valid JSON object/);
  assert.equal((await a.get("/api/partners")).json().find((p: any) => p.name === "Fictional Backup Co").custom.badge_code, "zephyr-token");

  const brokenDef = JSON.parse(JSON.stringify(fresh));
  brokenDef.tables.custom_fields.find((d: any) => d.key === "badge_code").options = "{";
  const refusedDef = await a.send("POST", URL, { backup: brokenDef, dryRun: true });
  assert.equal(refusedDef.statusCode, 400);
  assert.match(refusedDef.json().error, /options that are not a valid JSON list/);
  assert.equal((await a.get("/api/partners")).json().find((p: any) => p.name === "Fictional Backup Co").custom.badge_code, "zephyr-token");
});

test("backup page: the size check uses the compact request body, the dry run shows cleared links, and the preview headers do not wrap", () => {
  const read = (f: string) => fs.readFileSync(new globalThis.URL(f, new globalThis.URL("../../app/public/", import.meta.url)), "utf8");
  const client = read("client.js"), css = read("styles.css");
  assert.match(client, /new Blob\(\[JSON\.stringify\(\{ backup, confirm: PHRASE \}\)\]\)\.size > MAX_BODY_BYTES/);
  assert.match(client, /MAX_BODY_BYTES = \(A\.db && A\.db\.clientFilesEnabled\) \? \(32 \* 1024 \* 1024 - 1024\) : \(6 \* 1024 \* 1024 - 1024\)/);
  assert.ok(!/file\.size > MAX_BYTES/.test(client));
  assert.match(client, /check\.cleared/);
  assert.match(css, /\.bk-table thead th \{ white-space: nowrap; \}/);
});

