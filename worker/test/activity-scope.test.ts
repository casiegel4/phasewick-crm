// Activity visibility: every user sees only the activity they performed; only the account owner (users.is_owner, migration 013)
// sees everyone's. Covers the log and its filters, record feeds, the dashboard, search, backup export, import batches, the owner
// flag staying out of reach of the user APIs, OWNER_EMAIL, and the migration. Port of app/test/activity-scope.test.ts, through the
// Worker HTTP layer and the SQL shim, plus staged seeding in the Durable Object.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ADMIN, PW, activity, addUser, login, openTestDb, setup, type Client } from "./helpers.js";
import { betterSqliteExecutor, fakeDurableObjectStorage } from "./node-sqlite.js";
import type { DB } from "../../app/src/db.js";
import { asAppDb, createShimDb, durableObjectExecutor } from "../src/sqlite-shim.js";
import { migrate } from "../src/migrate.js";
import { MIGRATIONS } from "../src/generated/migrations.js";
import { seedDatabase } from "../src/seed.js";
import { seedStep } from "../src/do-seed.js";
import { applyOwnerEmail, demotesOwner } from "../../app/src/owner.js";
import { activityScope } from "../../app/src/activity.js";

const PEOPLE = { Admin2: ["admin2@example.com", "Admin"], Manager: ["mgr@example.com", "Manager"], Editor: ["ed@example.com", "Editor"], Member: ["mem@example.com", "Member"], Viewer: ["view@example.com", "Viewer"] } as const;
type Who = "Owner" | keyof typeof PEOPLE;
const WHO: Who[] = ["Owner", "Admin2", "Manager", "Editor", "Member", "Viewer"];
const WRITERS: Who[] = ["Owner", "Admin2", "Manager", "Editor", "Member"];
/** Roles that can read the activity log at the default permissions (and edit any record). */
const LOG_READERS: Who[] = ["Owner", "Admin2", "Manager", "Editor"];
const NON_OWNER_READERS: Who[] = ["Admin2", "Manager", "Editor"];

const owners = (db: DB) => (db.prepare("SELECT id FROM users WHERE is_owner = 1").all() as { id: number }[]).map(r => r.id);
const userIds = (rows: any[]) => [...new Set(rows.map(r => r.user_id))];

/** The seed's admin (the owner) plus one user per role. Each writer adds a contact; each log reader edits the seeded contact k1. */
async function team() {
  const { app, db } = await setup();
  const ids = { Owner: (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id } as Record<Who, number>;
  const emails = { Owner: ADMIN } as Record<Who, string>;
  for (const [who, [email, role]] of Object.entries(PEOPLE) as [Who, readonly [string, any]][]) { ids[who] = await addUser(db, email, role); emails[who] = email; }
  const c = {} as Record<Who, Client>;
  for (const who of WHO) c[who] = await login(app, emails[who]);
  const made = {} as Record<Who, string>;
  for (const who of WRITERS) {
    const res = await c[who].send("POST", "/api/contacts", { name: `Quillon ${who} Person`, org: "Office of Sample Programs" });
    assert.equal(res.statusCode, 201, who);
    made[who] = res.json().id;
  }
  for (const who of LOG_READERS) assert.equal((await c[who].send("PUT", "/api/contacts/k1", { notes: `Fictional note from ${who}.` })).statusCode, 200, who);
  return { app, db, ids, emails, c, made };
}

test("activity log: the owner sees everyone's entries; a non-owner Admin, a Manager and an Editor see exactly their own; Members and Viewers get 403", async () => {
  const { db, ids, c } = await team();
  const all = (await c.Owner.get("/api/activity?limit=500")).json();
  assert.equal(all.length, activity(db).length, "the owner sees every row");
  for (const who of WHO) assert.ok(all.some((r: any) => r.user_id === ids[who]), `the owner sees ${who}'s entries`);
  for (const who of NON_OWNER_READERS) {
    const rows = (await c[who].get("/api/activity?limit=500")).json();
    assert.deepEqual(userIds(rows), [ids[who]], `${who} sees only their own`);
    assert.deepEqual(rows.map((r: any) => r.id), activity(db).filter(r => r.user_id === ids[who]).map(r => r.id).reverse(), `${who} sees all of their own`);
    assert.deepEqual(rows.map((r: any) => r.action).sort(), ["create", "edit", "login"], who);
  }
  for (const who of ["Member", "Viewer"] as Who[]) assert.equal((await c[who].get("/api/activity")).statusCode, 403, who);
});

test("filters and record history narrow within the caller's own entries; the owner's record history shows every editor", async () => {
  const { ids, c, made } = await team();
  const k1 = "/api/activity?entity=contact&entityId=k1";
  const ownerFeed = (await c.Owner.get(k1)).json();
  assert.deepEqual(ownerFeed.filter((r: any) => r.action === "edit").map((r: any) => r.user_id).sort(), LOG_READERS.map(w => ids[w]).sort(), "owner: every edit of k1");
  const creates = (await c.Owner.get("/api/activity?action=create&entity=contact")).json();
  assert.deepEqual(creates.map((r: any) => r.user_id).sort(), WRITERS.map(w => ids[w]).sort(), "owner: every create");
  assert.ok((await c.Owner.get(`/api/activity?entity=contact&entityId=${made.Admin2}`)).json().length > 0, "owner: another person's record history");

  for (const who of NON_OWNER_READERS) {
    assert.deepEqual((await c[who].get(k1)).json().map((r: any) => [r.user_id, r.action]), [[ids[who], "edit"]], `${who}: only their own edit of k1`);
    assert.deepEqual((await c[who].get(`/api/activity?entity=contact&entityId=${made.Owner}`)).json(), [], `${who}: nothing of the owner's contact`);
    assert.equal((await c[who].get(`/api/activity?entity=contact&entityId=${made[who]}`)).json().length, 1, `${who}: their own contact's history`);
    assert.equal((await c[who].get("/api/activity?action=create&entity=contact")).json().length, 1, `${who}: one create`);
    for (const q of ["action=create", "action=edit", "action=login", "entity=contact", "entity=user", "limit=500", `before=${Number.MAX_SAFE_INTEGER}`]) {
      const res = await c[who].get(`/api/activity?${q}`);
      assert.equal(res.statusCode, 200, `${who} ${q}`);
      assert.ok(res.json().every((r: any) => r.user_id === ids[who]), `${who} ${q}`);
    }
  }
  for (const who of ["Member", "Viewer"] as Who[]) assert.equal((await c[who].get(k1)).statusCode, 403, `${who}: no record feed`);
});

test("query parameters cannot widen the scope of the log, the dashboard or search", async () => {
  const { ids, emails, c } = await team();
  const me = ids.Admin2, owner = ids.Owner;
  const tries = [`userId=${owner}`, `user_id=${owner}`, `user=${encodeURIComponent(ADMIN)}`, `user_email=${encodeURIComponent(ADMIN)}`, "all=1", "scope=team", "scope=all",
    "owner=1", "isOwner=true", "is_owner=1", `entity=user&entityId=${owner}`, "action=create&action=edit", "action=create'%20OR%201%3D1--", "action=x%22)%20OR%20(1%3D1",
    "limit=100000", "before=1e308", "before=-1", "entityId=k1", "entity%5B%5D=contact", "__proto__%5BisOwner%5D=true", "constructor%5Bprototype%5D%5BisOwner%5D=true"];
  for (const q of tries) {
    const res = await c.Admin2.get(`/api/activity?${q}`);
    assert.ok(res.statusCode === 200 || res.statusCode === 400, `${q}: ${res.statusCode}`);
    if (res.statusCode === 200) assert.ok(res.json().every((r: any) => r.user_id === me), q);
  }
  const dash = (await c.Admin2.get(`/api/dashboard?userId=${owner}&scope=team&all=1&isOwner=true`)).json().recentActivity;
  assert.equal(dash.scope, "mine");
  assert.ok(dash.items.length && dash.items.every((i: any) => i.user_email === emails.Admin2));
  const found = (await c.Admin2.get(`/api/search?q=quillon&type=activity&scope=team&userId=${owner}`)).json().groups[0];
  assert.equal(found.scope, "mine");
  assert.equal(found.total, 1, "only their own create matches");
  assert.equal((await c.Admin2.get("/api/search?q=quillon&type=all")).statusCode, 400, "unknown types are refused, not widened");
});

test("dashboard recent activity is the team's for the owner only; every other role, Admin included, gets its own", async () => {
  const { emails, c } = await team();
  const mine = (await c.Owner.get("/api/dashboard")).json().recentActivity;
  assert.equal(mine.scope, "team");
  assert.ok(new Set(mine.items.map((i: any) => i.user_email)).size > 1, "several people's entries");
  for (const who of ["Admin2", "Manager", "Editor", "Member", "Viewer"] as Who[]) {
    const ra = (await c[who].get("/api/dashboard")).json().recentActivity;
    assert.equal(ra.scope, "mine", who);
    assert.ok(ra.items.every((i: any) => i.user_email === emails[who]), who);
    if (who === "Viewer") assert.deepEqual(ra.items, [], "a Viewer only signed in, and sign-ins are not shown");
    else assert.ok(ra.items.length > 0, who);
  }
});

test("search: activity results are the team's for the owner only; everyone else, any role, matches only their own", async () => {
  const { c } = await team();
  const group = async (who: Who) => (await c[who].get("/api/search?q=quillon")).json().groups.find((g: any) => g.type === "activity");
  const o = await group("Owner");
  assert.equal(o.scope, "team");
  assert.equal(o.total, WRITERS.length);
  for (const who of ["Admin2", "Manager", "Editor", "Member", "Viewer"] as Who[]) {
    const g = await group(who);
    assert.equal(g.scope, "mine", who);
    assert.equal(g.total, who === "Viewer" ? 0 : 1, who);
    assert.ok(g.items.every((i: any) => i.title.includes(`Quillon ${who} Person`) && !i.sub.includes("@")), who);
  }
});

test("backup export: the owner's copy has the whole activity log, a non-owner Admin's only their own entries, other roles get 403; restore still works", async () => {
  const { db, ids, c } = await team();
  const rowsBefore = activity(db).length;
  const full = JSON.parse((await c.Owner.get("/api/backup/export")).body);
  assert.equal(full.tables.activity_log.length, rowsBefore);
  assert.ok(userIds(full.tables.activity_log).length > 1);
  const ownBefore = activity(db).filter(r => r.user_id === ids.Admin2).length;
  const res = await c.Admin2.get("/api/backup/export");
  assert.equal(res.statusCode, 200);
  const part = JSON.parse(res.body);
  assert.deepEqual(userIds(part.tables.activity_log), [ids.Admin2], "only the Admin's own entries");
  assert.equal(part.tables.activity_log.length, ownBefore);
  assert.deepEqual(Object.keys(part.tables).sort(), Object.keys(full.tables).sort(), "same tables");
  for (const t of ["users", "partners", "contacts", "pursuits"]) assert.equal(part.tables[t].length, full.tables[t].length, `${t} complete`);
  for (const who of ["Manager", "Editor", "Member", "Viewer"] as Who[]) assert.equal((await c[who].get("/api/backup/export")).statusCode, 403, who);

  const total = activity(db).length;
  const restored = await c.Admin2.send("POST", "/api/backup/restore", { backup: part, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(activity(db).length, total + 1, "restore never touches the activity log; it adds its own entry");
  assert.ok(activity(db).some(r => r.user_id === ids.Owner), "other people's entries are still there");
});

test("CSV exports carry records only, for every role that may export", async () => {
  const { c } = await team();
  for (const who of ["Owner", "Admin2", "Manager", "Editor"] as Who[]) {
    const res = await c[who].get("/api/export/contacts.csv");
    assert.equal(res.statusCode, 200, who);
    assert.doesNotMatch(res.body.split("\n")[0], /user_email|action|summary/, `${who}: no activity columns`);
  }
  for (const who of ["Member", "Viewer"] as Who[]) assert.equal((await c[who].get("/api/export/contacts.csv")).statusCode, 403, who);
});

test("import undo still works across people, but who ran or undid someone else's import is shown only to the owner", async () => {
  const { ids, emails, c } = await team();
  const commit = async (cl: Client, name: string) => (await cl.send("POST", "/api/import/commit", { kind: "partners", csv: `name\n${name}\n`, mapping: { name: 0 }, filename: "fictional.csv" })).json().batchId as string;
  const ob = await commit(c.Owner, "Quillon Owner Import Co"), eb = await commit(c.Editor, "Quillon Editor Import Co");
  const seen = async (who: Who) => Object.fromEntries((await c[who].get("/api/import/batches")).json().map((b: any) => [b.id, b]));
  const ed = await seen("Editor");
  assert.deepEqual([ed[ob].created_by, ed[ob].created_by_email, ed[ob].canUndo], [null, null, true], "someone else's batch: no name, still undoable");
  assert.deepEqual([ed[eb].created_by, ed[eb].created_by_email], [ids.Editor, emails.Editor], "their own batch");
  assert.equal((await c.Editor.send("POST", `/api/import/batches/${ob}/undo`)).json().removed, 1, "an Editor undoes the owner's import");
  assert.equal((await c.Admin2.send("POST", `/api/import/batches/${eb}/undo`)).json().removed, 1, "a non-owner Admin undoes the Editor's import");

  const own = await seen("Owner");
  assert.deepEqual([own[ob].undone_by_email, own[eb].created_by_email, own[eb].undone_by_email], [emails.Editor, emails.Editor, emails.Admin2], "the owner sees everyone");
  const ed2 = await seen("Editor");
  assert.equal(ed2[ob].undone_by_email, emails.Editor, "their own undo is shown");
  assert.deepEqual([ed2[eb].undone_by, ed2[eb].undone_by_email], [null, null], "someone else's undo is not");
  const log = (await c.Editor.get("/api/activity?limit=500")).json();
  assert.ok(log.some((r: any) => r.action === "import_undo" && r.entity_id === ob), "the Editor's own undo is in their log");
  assert.ok(!log.some((r: any) => r.action === "import" && r.entity_id === ob), "the owner's import is not");
  assert.deepEqual((await c.Member.get("/api/import/batches")).json(), [], "Members still see only their own batches");
});

test("the owner flag cannot be set through any user API, and the owner cannot be demoted or deactivated", async () => {
  const { db, ids, c } = await team();
  assert.deepEqual(owners(db), [ids.Owner]);
  const pw = "fictional-long-passphrase-" + Math.random().toString(36).slice(2);
  for (const flag of [{ isOwner: true }, { is_owner: 1 }, { isOwner: false }, { is_owner: "1" }]) {
    for (const by of ["Owner", "Admin2"] as Who[]) {
      const made = await c[by].send("POST", "/api/users", { email: "new@example.com", name: "New Person", role: "Admin", password: pw, ...flag });
      assert.equal(made.statusCode, 400, `${by} POST ${JSON.stringify(flag)}`);
      assert.match(made.json().error, /owner cannot be changed here/);
      for (const target of [ids.Owner, ids.Admin2, ids.Manager]) {
        const res = await c[by].send("PATCH", `/api/users/${target}`, { role: "Admin", ...flag });
        assert.equal(res.statusCode, 400, `${by} PATCH ${target} ${JSON.stringify(flag)}`);
        assert.match(res.json().error, /owner cannot be changed here/);
      }
    }
  }
  assert.equal(db.prepare("SELECT 1 FROM users WHERE email = 'new@example.com'").get(), undefined, "refused creates wrote nothing");
  assert.equal((db.prepare("SELECT role FROM users WHERE id = ?").get(ids.Manager) as any).role, "Manager", "refused patches wrote nothing");
  const plain = await c.Admin2.send("POST", "/api/users", { email: "new@example.com", name: "New Person", role: "Admin", password: pw });
  assert.equal(plain.statusCode, 201);
  assert.equal(plain.json().isOwner, false, "a new Admin is not the owner");

  for (const body of [{ role: "Editor" }, { role: "Manager" }, { role: "Viewer" }, { active: false }, { role: "Admin", active: false }]) {
    for (const by of ["Admin2", "Owner"] as Who[]) {
      const res = await c[by].send("PATCH", `/api/users/${ids.Owner}`, body);
      assert.equal(res.statusCode, 400, `${by} ${JSON.stringify(body)}`);
      assert.match(res.json().error, by === "Owner" && body.active === false ? /cannot deactivate your own account|owner cannot be deactivated/ : /account owner cannot be (demoted|deactivated)/);
    }
  }
  assert.equal((await c.Admin2.send("PATCH", `/api/users/${ids.Owner}`, { role: "Admin" })).statusCode, 200, "a no-op is fine");
  assert.deepEqual(db.prepare("SELECT role, active, is_owner FROM users WHERE id = ?").get(ids.Owner), { role: "Admin", active: 1, is_owner: 1 });
  assert.equal((await c.Owner.send("PATCH", `/api/users/${ids.Admin2}`, { role: "Editor" })).statusCode, 200, "other Admins are managed as before");
  assert.equal((await c.Owner.send("PUT", "/api/permissions", { overrides: { Editor: { isOwner: true } } })).statusCode, 200, "unknown permission names are dropped");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM role_permissions WHERE capability = 'isOwner'").get() as any).n, 0);

  const list = (await c.Owner.get("/api/users")).json();
  assert.deepEqual(list.filter((u: any) => u.isOwner).map((u: any) => u.id), [ids.Owner], "the users list marks one owner");
  assert.equal((await c.Owner.get("/api/auth/me")).json().user.isOwner, true);
  for (const who of ["Admin2", "Manager", "Editor", "Member", "Viewer"] as Who[]) assert.equal((await c[who].get("/api/auth/me")).json().user.isOwner, false, who);
  assert.throws(() => db.prepare("UPDATE users SET is_owner = 1 WHERE id = ?").run(ids.Manager), /UNIQUE/, "the database refuses a second owner");
  assert.deepEqual(owners(db), [ids.Owner]);
});

test("OWNER_EMAIL moves the owner (case-insensitive), clears the old one and logs it; unknown or deactivated accounts are refused", async () => {
  const { db, ids, emails, c } = await team();
  assert.equal(applyOwnerEmail(db, undefined), "skipped");
  assert.equal(applyOwnerEmail(db, "   "), "skipped");
  assert.equal(applyOwnerEmail(db, "nobody@example.com"), "not_found");
  db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(ids.Member);
  assert.equal(applyOwnerEmail(db, emails.Member), "inactive");
  assert.deepEqual(owners(db), [ids.Owner], "refusals change nothing");
  assert.equal(applyOwnerEmail(db, emails.Owner), "unchanged");

  const logs: string[] = [];
  assert.equal(applyOwnerEmail(db, "  MGR@Example.COM ", m => logs.push(m)), "set");
  assert.deepEqual(owners(db), [ids.Manager]);
  assert.match(logs.join("\n"), /mgr@example\.com/);
  const entry = activity(db).at(-1);
  assert.deepEqual([entry.action, entry.user_id, JSON.parse(entry.changes)], ["owner_set", null, { owner: { from: ADMIN, to: emails.Manager } }]);
  assert.equal(applyOwnerEmail(db, emails.Manager), "unchanged");
  assert.equal(activity(db).filter(r => r.action === "owner_set").length, 1, "logged once");

  const mgr = (await c.Manager.get("/api/activity?limit=500")).json();
  assert.ok(userIds(mgr).length > 2 && mgr.some((r: any) => r.action === "owner_set"), "the new owner sees everyone's on the next request");
  assert.equal((await c.Manager.get("/api/dashboard")).json().recentActivity.scope, "team");
  assert.deepEqual(userIds((await c.Owner.get("/api/activity?limit=500")).json()), [ids.Owner], "the former owner, still an Admin, sees only their own");
  assert.equal((await c.Owner.get("/api/dashboard")).json().recentActivity.scope, "mine");

  assert.equal((await c.Owner.send("PATCH", `/api/users/${ids.Manager}`, { role: "Editor" })).statusCode, 400, "a non-Admin owner is not demoted further");
  assert.equal((await c.Owner.send("PATCH", `/api/users/${ids.Manager}`, { role: "Admin" })).statusCode, 200, "but may be made an Admin");
  assert.equal((await c.Admin2.send("PATCH", `/api/users/${ids.Owner}`, { active: false })).statusCode, 200, "the former owner can now be deactivated");
});

for (const kind of ["direct", "do"] as const) {
  test(`migration 013 (${kind} storage): on an existing install the lowest-id user becomes the owner and every row is kept; never two owners`, () => {
    const db = asAppDb(createShimDb(kind === "do" ? durableObjectExecutor(fakeDurableObjectStorage()) : betterSqliteExecutor()));
    migrate(db, MIGRATIONS.filter(([f]) => f < "009"));
    db.exec(`INSERT INTO users (id, email, name, role, password_hash) VALUES
      (4, 'first.admin@example.com', 'First Admin', 'Admin', 'h4'), (9, 'later.admin@example.com', 'Later Admin', 'Admin', 'h9'), (12, 'ed@example.com', 'Ed', 'Editor', 'h12');`);
    const before = db.prepare("SELECT * FROM users ORDER BY id").all() as any[];
    assert.deepEqual(migrate(db), ["009_pipeline_phases.sql", "010_financial.sql", "011_contact_division.sql", "012_response_market_survey.sql", "013_activity_owner.sql", "014_contracts_integrations.sql", "015_partner_details.sql", "016_partner_contributions.sql", "017_qa_cutoff.sql", "018_saved_searches.sql", "019_require_pw_change.sql", "020_target_pct.sql", "021_roadmap.sql", "022_proposals.sql", "023_pursuit_import.sql", "026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql", "047_dashboards.sql", "048_step_up.sql"]);
    const after = db.prepare("SELECT * FROM users ORDER BY id").all() as any[];
    assert.deepEqual(after.map(({ is_owner, must_change_password, followup_emails, ...rest }) => rest), before, "every other value unchanged");
    assert.equal(after.every((u: any) => u.must_change_password === 0), true);
    assert.deepEqual(after.map(u => [u.id, u.is_owner]), [[4, 1], [9, 0], [12, 0]]);
    db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES ('new@example.com', 'New', 'Admin', 'h')").run();
    assert.deepEqual(owners(db), [4], "later accounts are not owners");
    assert.throws(() => db.prepare("UPDATE users SET is_owner = 1 WHERE id = 9").run(), /UNIQUE/);
    assert.deepEqual(migrate(db), [], "runs once");
  });
}

test("staged Durable Object seeding: the seeded admin is the owner, and OWNER_EMAIL applied after seeding can name a seeded login", async () => {
  const db = openTestDb("do");
  const env = { SEED_ADMIN_PASSWORD: PW, SEED_VIEWER_EMAIL: "ray@example.com", SEED_VIEWER_PASSWORD: PW, OWNER_EMAIL: "RAY@example.com" };
  assert.equal(applyOwnerEmail(db, env.OWNER_EMAIL), "not_found", "before seeding there is no such login");
  let done = false;
  for (let i = 0; i < 5 && !done; i++) done = await seedStep(db, env);
  assert.ok(done);
  const id = (email: string) => (db.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id;
  assert.deepEqual(owners(db), [id(ADMIN)], "the seed's admin");
  assert.equal(applyOwnerEmail(db, env.OWNER_EMAIL), "set");
  assert.deepEqual(owners(db), [id("ray@example.com")]);
});

test("fresh install: the seed's admin is the owner, and seeding again or adding users does not move it", async () => {
  const { db } = await setup();
  const admin = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id;
  assert.deepEqual(owners(db), [admin]);
  await addUser(db, "first.editor@example.com", "Editor");
  await seedDatabase(db, { adminEmail: "other.admin@example.com", adminPassword: PW });
  assert.deepEqual(owners(db), [admin]);
});

test("scope helpers: the owner flag alone widens the scope, and the owner stays an Admin", () => {
  assert.deepEqual(activityScope({ id: 7, isOwner: true }), { sql: "1 = 1", args: [] });
  for (const u of [{ id: 7 }, { id: 7, isOwner: false }, { id: 7, role: "Admin" }]) assert.deepEqual(activityScope(u), { sql: "user_id = ?", args: [7] });
  assert.equal(demotesOwner({ role: "Admin", is_owner: 1 }, "Editor"), true);
  assert.equal(demotesOwner({ role: "Admin", is_owner: 1 }, "Admin"), false);
  assert.equal(demotesOwner({ role: "Manager", is_owner: 1 }, "Admin"), false);
  assert.equal(demotesOwner({ role: "Admin", is_owner: 0 }, "Viewer"), false);
});

test("the UI says whose activity is shown and marks the owner without offering to demote or deactivate them", () => {
  const client = fs.readFileSync(fileURLToPath(new URL("../../app/public/client.js", import.meta.url)), "utf8");
  assert.match(client, /\(A\.user \|\| \{\}\)\.isOwner \? "You are the account owner, so you see everyone's activity\." : "You see only your own activity\. Only the account owner sees everyone's\."/);
  assert.match(client, /\$\{u\.isOwner \? A\.ui\.tag\("Owner"/);
  assert.match(client, /\$\{u\.isOwner && u\.role === "Admin" \? " disabled" : ""\}/);
  assert.match(client, /u\.id !== A\.user\.id && !\(u\.isOwner && u\.active\)/);
  assert.match(client, /owner_set: \["Owner set", "b-purple"\]/);
});
