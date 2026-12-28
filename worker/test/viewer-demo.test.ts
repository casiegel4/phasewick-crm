import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ADMIN, PW, activity, addUser, login, setup, tryLogin } from "./helpers.js";
import { createUser, parseArgs } from "../src/create-user.js";
import { loadWhatsNew } from "../src/whats-new.js";

// The create-user CLI is the Node app's tool (the Worker seeds its viewer from env instead); it is exercised from ../app.
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");

const VIEWER = "ray@example.com";

async function viewerSetup() {
  const { app, db } = await setup();
  await addUser(db, VIEWER, "Viewer");
  // An import batch by the admin, so the undo route has a real target.
  const a = await login(app, ADMIN);
  const batch = (await a.send("POST", "/api/import/commit", { kind: "partners", csv: "name\nViewer Test Partner Co\n", mapping: { name: 0 }, filename: "t.csv" })).json();
  assert.ok(batch.batchId, "admin import should succeed");
  const v = await login(app, VIEWER);
  return { app, db, v, batchId: batch.batchId as string };
}

test("Viewer gets 403 on every admin view and every write", async () => {
  const { db, v, batchId } = await viewerSetup();
  const before = activity(db).length;
  const reads = ["/api/users", "/api/import/targets", "/api/import/batches", "/api/activity", "/api/activity?limit=5",
    "/api/export/partners.csv", "/api/export/contacts.csv", "/api/export/pursuits.csv"];
  for (const url of reads) assert.equal((await v.get(url)).statusCode, 403, `GET ${url}`);

  const writes: ["POST" | "PUT" | "PATCH" | "DELETE", string, unknown?][] = [
    ["POST", "/api/users", { email: "x@example.com", name: "X", role: "Admin", password: "long-enough-password" }],
    ["PATCH", "/api/users/1", { role: "Viewer" }],
    ["POST", "/api/import/preview", { kind: "partners", csv: "name\nA\n", mapping: { name: 0 } }],
    ["POST", "/api/import/commit", { kind: "partners", csv: "name\nA\n", mapping: { name: 0 } }],
    ["POST", `/api/import/batches/${batchId}/undo`],
    ["PUT", "/api/profile", { naics: [], setAsides: [], vehicles: [] }],
    ["POST", "/api/partners", { name: "New Co" }], ["PUT", "/api/partners/p1", { name: "Renamed" }], ["DELETE", "/api/partners/p1"],
    ["POST", "/api/contacts", { name: "New Person" }], ["PUT", "/api/contacts/k1", { name: "Renamed" }], ["DELETE", "/api/contacts/k1"],
    ["POST", "/api/pursuits", { title: "New Pursuit" }], ["PUT", "/api/pursuits/o1", { stage: "Won" }], ["DELETE", "/api/pursuits/o1"],
    ["POST", "/api/responses", { title: "x", kind: "RFI", owner: "JM", due: "2030-01-01T10:00" }],
    ["PUT", "/api/responses/r1", { title: "Renamed" }], ["POST", "/api/responses/r1/status", { status: "Skipped" }], ["DELETE", "/api/responses/r1"],
    ["POST", "/api/followups/f1/done", { done: true }],
    ["POST", "/api/some-future-route", {}], ["DELETE", "/api/users/1"]
  ];
  for (const [method, url, body] of writes) {
    const res = await v.send(method, url, body);
    // 403 when the route exists and the Viewer is refused; 404 when the method/route does not exist.
    assert.ok(res.statusCode === 403 || res.statusCode === 404, `${method} ${url} -> ${res.statusCode} ${res.body}`);
  }
  assert.equal(activity(db).length, before, "denied requests must not write anything");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM users").get() as any).n, 2);
  assert.equal((db.prepare("SELECT undone_at FROM import_batches WHERE id = ?").get(batchId) as any).undone_at, null);
});

test("Viewer nav permissions hide Users, Import, Export, Activity log and profile edit", async () => {
  const { v } = await viewerSetup();
  const me = (await v.get("/api/auth/me")).json();
  assert.equal(me.user.role, "Viewer");
  assert.deepEqual(me.permissions, { create: false, export: false, import: false, editProfile: false, viewActivity: false, manageUsers: false, useAi: false });
  assert.equal((await v.get("/api/profile")).json().canEdit, false);
});

test("Viewer can still read dashboard, pipeline, partners, contacts and the respond-by queue, and sign out", async () => {
  const { v } = await viewerSetup();
  for (const url of ["/api/dashboard", "/api/bootstrap", "/api/pursuits", "/api/pursuits/o1", "/api/partners", "/api/contacts", "/api/responses", "/api/followups", "/api/profile", "/api/whats-new"]) {
    const res = await v.get(url);
    assert.equal(res.statusCode, 200, `GET ${url}`);
  }
  assert.ok((await v.get("/api/pursuits")).json().length >= 18);
  assert.ok((await v.get("/api/responses")).json().length >= 1);
  assert.equal((await v.send("POST", "/api/auth/logout")).statusCode, 200);
  assert.equal((await v.get("/api/dashboard")).statusCode, 401);
});

test("What's new reads the fixture file, newest first, for signed-in users only", async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ method: "GET", url: "/api/whats-new" })).statusCode, 401);
  const a = await login(app, ADMIN);
  const items = (await a.get("/api/whats-new")).json().items;
  assert.ok(items.length >= 4);
  for (const i of items) assert.match(i.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(items.map((i: any) => i.date), items.map((i: any) => i.date).slice().sort().reverse());
  assert.match(items[0].text, /role permissions|Respond-by|Users/i);
  assert.equal(items[0].date, "2026-11-20");
  // FOR-28 G3: the "working demo on fictional data" note is demoOnly, so it is left out unless DEMO_MODE=1.
  assert.ok(!items.some((it: any) => /working demo|fictional/i.test(it.text)));
  assert.ok(loadWhatsNew(undefined, { demo: true }).some((it: any) => /^Welcome to Phasewick\. This is a working demo/.test(it.text)));
  assert.ok(!loadWhatsNew().some((it: any) => /^Welcome to Phasewick/.test(it.text)));
  assert.ok(items.some((it: any) => /Dashboard/.test(it.text)));
  // The Worker reads an embedded copy of the file; unreadable content gives an empty list, as a missing file does in Node.
  assert.deepEqual(loadWhatsNew(""), []);
});

test("APP_NAME brands the login page and header; DEMO_MODE adds no note to the login page", async () => {
  const plain = (await setup()).app;
  const login1 = await plain.inject({ method: "GET", url: "/login" });
  assert.equal(login1.statusCode, 200);
  assert.match(login1.body, /<title>Sign in · Phasewick<\/title>/);
  assert.ok(!login1.body.includes("{{"), "no unfilled placeholders");
  assert.ok(!login1.body.includes("Demo on fictional data"));
  assert.equal((await plain.inject({ method: "GET", url: "/login.html" })).statusCode, 404);
  assert.equal((await plain.inject({ method: "GET", url: "/index.html" })).statusCode, 404);

  const { app } = await setup({ appName: "Acme <Pipeline>", demoMode: true });
  const page = (await app.inject({ method: "GET", url: "/login" })).body;
  assert.match(page, /<div class="brand-name">Acme &lt;Pipeline&gt;<\/div>/);
  assert.doesNotMatch(page, /fictional data/);
  const res = await tryLogin(app, ADMIN, PW);
  const sid = String(res.headers["set-cookie"]).match(/iqsig_sid=([^;]+)/)![1];
  const home = (await app.inject({ method: "GET", url: "/", cookies: { iqsig_sid: sid } })).body;
  assert.match(home, /<header class="topbar">[\s\S]*Acme &lt;Pipeline&gt;/);
  assert.match(home, /<meta name="application-name" content="Acme &lt;Pipeline&gt;">/);
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/app-info" })).json(), { appName: "Acme <Pipeline>", demoMode: true });
});

test("createUser makes a Viewer once and leaves an existing account untouched", async () => {
  const { app, db } = await setup();
  const password = "ray-test-passphrase-" + Math.random().toString(36).slice(2);
  const first = await createUser(db, { email: "Ray@Example.com", role: "viewer", name: "Ray", password });
  assert.equal(first.status, "created");
  const again = await createUser(db, { email: "ray@example.com", role: "admin", name: "Ray", password: "a-different-password-123" });
  assert.equal(again.status, "exists");
  assert.equal((again as any).role, "Viewer");
  assert.equal((again as any).roleDiffers, true);
  const row = db.prepare("SELECT name, role, password_hash FROM users WHERE email = 'ray@example.com'").get() as any;
  assert.equal(row.role, "Viewer");
  assert.ok(!row.password_hash.includes(password));
  const v = await login(app, "ray@example.com", password);
  assert.equal((await v.get("/api/auth/me")).json().user.name, "Ray");
  assert.equal((await createUser(db, { email: "x@example.com", role: "owner", name: "X", password })).status, "error");
  assert.equal((await createUser(db, { email: "x@example.com", role: "viewer", name: "X", password: undefined })).status, "error");
  assert.equal((await createUser(db, { email: "x@example.com", role: "viewer", name: "X", password: "short" })).status, "error");
  assert.ok(activity(db).some(r => r.action === "user_create" && r.summary.includes("ray@example.com")));
});

test("create-user CLI refuses a password in argv and never prints the password", async () => {
  assert.match(parseArgs(["--email", "a@example.com", "--password", "hunter2hunter2"]).error!, /not accepted on the command line/);
  assert.match(parseArgs(["--password=hunter2hunter2"]).error!, /not accepted/);
  assert.deepEqual(parseArgs(["--email", "a@example.com", "--role=viewer", "--name", "Ray"]).args, { email: "a@example.com", role: "viewer", name: "Ray" });

  const run = promisify(execFile);
  const password = "cli-test-passphrase-" + Math.random().toString(36).slice(2);
  const env = { ...process.env, DB_FILE: ":memory:", CREATE_USER_PASSWORD: password };
  const script = path.join(APP_ROOT, "src", "create-user.ts");
  const ok = await run(process.execPath, ["--import", "tsx", script, "--email", "ray@example.com", "--role", "viewer", "--name", "Ray"], { env, cwd: APP_ROOT });
  assert.match(ok.stdout, /Created Viewer user ray@example.com/);
  assert.ok(!(ok.stdout + ok.stderr).includes(password));

  const bad = await run(process.execPath, ["--import", "tsx", script, "--email", "ray@example.com", "--role", "viewer", "--password", password], { env, cwd: APP_ROOT }).catch(e => e);
  assert.equal(bad.code, 1);
  assert.ok(!(bad.stdout + bad.stderr).includes(password));

  const missing = await run(process.execPath, ["--import", "tsx", script, "--email", "ray@example.com", "--role", "viewer", "--name", "Ray"], { env: { ...env, CREATE_USER_PASSWORD: "" }, cwd: APP_ROOT }).catch(e => e);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /CREATE_USER_PASSWORD is not set/);
});
