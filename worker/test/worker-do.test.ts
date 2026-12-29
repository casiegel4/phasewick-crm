// Worker-specific checks: the shim over a fake Durable Object storage, staged seeding, and Fastify parity of mini-fastify.
import { statSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, login, openTestDb, setup, tryLogin } from "./helpers.js";
import { fakeDurableObjectStorage } from "./node-sqlite.js";
import { asAppDb, createShimDb, durableObjectExecutor } from "../src/sqlite-shim.js";
import { migrate } from "../src/migrate.js";
import { seedStep } from "../src/do-seed.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

test("shim over DO-style storage: run() results, transactions, rollback and append-only triggers", () => {
  const storage = fakeDurableObjectStorage();
  const db = asAppDb(createShimDb(durableObjectExecutor(storage)));
  assert.deepEqual(migrate(db), ["001_init.sql", "002_respond_profile.sql", "003_ai.sql", "004_role_permissions.sql", "005_manager_role.sql", "006_followups.sql", "007_custom_fields.sql", "008_mfa_sso.sql", "009_pipeline_phases.sql", "010_financial.sql", "011_contact_division.sql", "012_response_market_survey.sql", "013_activity_owner.sql", "014_contracts_integrations.sql", "015_partner_details.sql", "016_partner_contributions.sql", "017_qa_cutoff.sql", "018_saved_searches.sql", "019_require_pw_change.sql", "020_target_pct.sql", "021_roadmap.sql", "022_proposals.sql", "023_pursuit_import.sql", "026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql", "047_dashboards.sql", "048_step_up.sql"]);
  assert.deepEqual(migrate(db), [], "migrations are recorded in schema_migrations");
  const info = db.prepare("INSERT INTO team (id, name, role) VALUES (?, ?, ?)").run("ZZ", "Zed", "Capture");
  assert.equal(info.changes, 1);
  assert.equal(typeof info.lastInsertRowid, "number");
  const u = db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)").run("a@example.com", "A", "Admin", "x");
  assert.ok(u.lastInsertRowid > 0);
  assert.equal(db.prepare("UPDATE team SET name = ? WHERE id = ?").run("Zed2", "nope").changes, 0);
  assert.equal(db.prepare("SELECT name FROM team WHERE id = ?").get("missing"), undefined);
  assert.throws(() => db.transaction(() => {
    db.prepare("INSERT INTO team (id, name, role) VALUES ('YY', 'Y', 'R')").run();
    db.transaction(() => db.prepare("INSERT INTO team (id, name, role) VALUES ('XX', 'X', 'R')").run())();
    throw new Error("boom");
  })(), /boom/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM team WHERE id IN ('XX', 'YY')").get()!.n, 0, "outer and nested work rolled back");
  db.prepare("INSERT INTO activity_log (user_id, user_email, action, entity, entity_id, summary, changes, ip) VALUES (NULL, '', 'login', 'user', '', 's', '{}', '')").run();
  assert.throws(() => db.prepare("UPDATE activity_log SET summary = 'x'").run(), /append-only/);
  assert.throws(() => db.prepare("DELETE FROM activity_log").run(), /append-only/);
  assert.throws(() => storage.sql.exec("BEGIN"), /transactionSync/);
});

test("main flows run through the DO-style shim", async () => {
  const { app, db } = await setup({}, openTestDb("do"));
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.partners.length, 8);
  assert.equal(boot.followups.length, 29);
  const p = await a.send("POST", "/api/partners", { name: "DO Sample Co" });
  assert.equal(p.statusCode, 201);
  assert.equal((await a.send("PUT", `/api/partners/${p.json().id}`, { ta: "Signed" })).json().ta, "Signed");
  assert.equal((await a.send("DELETE", `/api/partners/${p.json().id}`)).statusCode, 200);
  const imp = await a.send("POST", "/api/import/commit", { kind: "contacts", csv: "name,org\nDO Person,Office of Demo Programs\n", filename: "do.csv" });
  assert.equal(imp.statusCode, 201);
  assert.equal((await a.send("POST", `/api/import/batches/${imp.json().batchId}/undo`)).json().removed, 1);
  assert.equal((await a.get("/api/export/partners.csv")).statusCode, 200);
  assert.equal((await a.get("/api/dashboard")).statusCode, 200);
  assert.equal((await a.send("PUT", "/api/profile", { naics: ["541512"], setAsides: [], vehicles: [] })).statusCode, 200);
  const made = await a.send("POST", "/api/users", { email: "v@example.com", name: "V", role: "Viewer", password: "long-enough-password" });
  assert.equal(made.statusCode, 201);
  const actions = activity(db).map(r => r.action);
  for (const x of ["login", "create", "edit", "delete", "import", "import_undo", "export", "profile_edit", "user_create"]) assert.ok(actions.includes(x), x);
});

test("staged seeding: one password hash per request, idempotent, nothing secret in the log", async () => {
  const db = openTestDb("do");
  const env = {
    SEED_ADMIN_EMAIL: "Admin@Example.com", SEED_ADMIN_PASSWORD: "admin-" + PW,
    SEED_VIEWER_EMAIL: "ray@example.com", SEED_VIEWER_PASSWORD: "viewer-" + PW, SEED_VIEWER_NAME: "Ray",
    SEED_EXTRA_EMAIL: "cpu@example.com", SEED_EXTRA_PASSWORD: "extra-" + PW, SEED_EXTRA_ROLE: "Editor"
  };
  const logs: string[] = [];
  const users = () => (db.prepare("SELECT email, role FROM users ORDER BY id").all() as any[]).map(u => `${u.email}:${u.role}`);
  assert.equal(await seedStep(db, env, m => logs.push(m)), false);
  assert.deepEqual(users(), ["admin@example.com:Admin"]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pursuits").get()!.n, 18);
  assert.equal(await seedStep(db, env, m => logs.push(m)), false);
  assert.deepEqual(users(), ["admin@example.com:Admin", "ray@example.com:Manager"]);
  assert.equal(await seedStep(db, env, m => logs.push(m)), true);
  assert.deepEqual(users(), ["admin@example.com:Admin", "ray@example.com:Manager", "cpu@example.com:Editor"]);
  assert.equal(await seedStep(db, env, m => logs.push(m)), true);
  assert.equal(users().length, 3);
  for (const pw of [env.SEED_ADMIN_PASSWORD, env.SEED_VIEWER_PASSWORD, env.SEED_EXTRA_PASSWORD]) assert.ok(!logs.join("\n").includes(pw));

  const app = await buildApp(loadConfig({}, { logLevel: "silent" }), db);
  assert.equal((await tryLogin(app, "admin@example.com", env.SEED_ADMIN_PASSWORD)).statusCode, 200);
  const v = await login(app, "ray@example.com", env.SEED_VIEWER_PASSWORD);
  assert.equal((await v.get("/api/auth/me")).json().user.name, "Ray");

  const empty = openTestDb("do");
  assert.equal(await seedStep(empty, {}, m => logs.push(m)), true, "no admin password: nothing to do");
  assert.equal(empty.prepare("SELECT COUNT(*) n FROM users").get()!.n, 0);
  assert.equal(empty.prepare("SELECT COUNT(*) n FROM seed_state").get()!.n, 0, "seeds later once the secret is set");
});

test("mini-fastify matches Fastify on body errors, cookies, headers, HEAD and 404s", async () => {
  const { app } = await setup({ cookieSecure: true });
  const pre = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  assert.match(String(pre.headers["set-cookie"]), /^iqsig_csrf=[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  const tok = pre.json().csrfToken;
  const post = (payload: string | undefined, ct?: string) => app.inject({ method: "POST", url: "/api/auth/login", payload, headers: { "x-csrf-token": tok, ...(ct ? { "content-type": ct } : {}) }, cookies: { iqsig_csrf: tok } });
  assert.match((await post("{bad", "application/json")).json().error, /^Expected property name or '}' in JSON at position 1( \(line 1 column 2\))?$/);
  const empty = await post(undefined, "application/json");
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json().error, "Body cannot be empty when content-type is set to 'application/json'");
  const xml = await post("<x/>", "text/xml");
  assert.equal(xml.statusCode, 415);
  assert.equal(xml.json().error, "Unsupported Media Type: text/xml");
  assert.equal((await post('{"__proto__":{"x":1}}', "application/json")).json().error, "Object contains forbidden prototype property");
  const big = await post(JSON.stringify({ email: "x".repeat(6 * 1024 * 1024) }), "application/json");
  assert.equal(big.statusCode, 413);

  const ok = await tryLogin(app, ADMIN, PW);
  const cookies = ok.headers["set-cookie"] as string[];
  assert.match(cookies[0], /^iqsig_sid=[\w-]+; Max-Age=43200; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  assert.equal(cookies[1], "iqsig_csrf=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  assert.equal(ok.headers["cache-control"], "no-store");
  assert.equal(ok.headers["x-frame-options"], "DENY");
  assert.equal(ok.headers["x-content-type-options"], "nosniff");
  assert.equal(ok.headers["referrer-policy"], "no-referrer");
  assert.match(ok.headers["content-security-policy"], /frame-ancestors 'none'/);

  const css = await app.inject({ method: "GET", url: "/styles.css?v=1" });
  assert.equal(css.headers["content-type"], "text/css; charset=UTF-8");
  assert.equal(css.headers["cache-control"], "no-cache");
  assert.equal(css.headers["x-frame-options"], "DENY");
  const head = await app.inject({ method: "HEAD", url: "/styles.css" });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "");
  assert.equal(head.headers["content-length"], css.headers["content-length"]);
  assert.equal((await app.inject({ method: "GET", url: "/styles.css", headers: { "if-none-match": css.headers.etag } })).statusCode, 304);
  const png = await app.inject({ method: "GET", url: "/brand/og-card.png" });
  assert.equal(png.rawPayload.length, statSync(new URL("../../app/public/brand/og-card.png", import.meta.url)).size);

  const html404 = await app.inject({ method: "GET", url: "/nope" });
  assert.equal(html404.statusCode, 404);
  assert.equal(html404.headers["content-type"], "text/html");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/nope" })).json(), { error: "Not found." });
  assert.equal((await app.inject({ method: "GET", url: "/brand/" })).statusCode, 404);
  const root = await app.inject({ method: "GET", url: "/" });
  assert.equal(root.statusCode, 302);
  assert.equal(root.headers.location, "/login");
  assert.equal(root.body, "");
});
