import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, PW, activity, addUser, login, setup, tryLogin } from "./helpers.js";

const SAMPLE = { name: "Sample Person", role: "Program manager", org: "Office of Demo Programs", kind: "Partner", owner: "JM", email: "sample.person@example.gov", phone: "(555) 010-9999", notes: "Fictional." };

test("app shell: pages are no-store and load scripts and styles with ?v=<content hash>; versioned files are cached for a year", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const home = await a.get("/");
  assert.equal(home.statusCode, 200);
  assert.equal(home.headers["cache-control"], "no-store");
  assert.match(home.body, /<link rel="stylesheet" href="\/styles\.css\?v=[0-9a-f]{6,}">/);
  for (const f of ["theme", "core", "ui-kit", "client", "respond"]) assert.match(home.body, new RegExp(`<script src="/${f}\\.js\\?v=[0-9a-f]{6,}"></script>`), f);
  assert.match(home.body, /src="\/brand\/phasewick-mark\.svg\?v=[0-9a-f]{12}"/, "brand images are versioned too");
  const v = /styles\.css\?v=([0-9a-f]+)/.exec(home.body)![1];

  const signIn = await app.inject({ method: "GET", url: "/login" });
  assert.equal(signIn.headers["cache-control"], "no-store");
  assert.match(signIn.body, new RegExp(`href="/styles\\.css\\?v=${v}"`), "same file, same version");
  assert.match(signIn.body, /src="\/login\.js\?v=[0-9a-f]+"/);

  const css = await app.inject({ method: "GET", url: `/styles.css?v=${v}` });
  assert.equal(css.statusCode, 200);
  assert.equal(css.headers["cache-control"], "public, max-age=31536000, immutable");
  assert.ok(css.headers.etag);
  assert.equal((await app.inject({ method: "GET", url: "/styles.css", headers: { "if-none-match": String(css.headers.etag) } })).statusCode, 304);
  const js = await app.inject({ method: "GET", url: "/client.js?v=anything" });
  assert.equal(js.statusCode, 200, "a wrong version still serves the file, but revalidates");
  assert.equal(js.headers["cache-control"], "no-cache");
  const kit = await app.inject({ method: "GET", url: "/ui-kit.js" });
  assert.equal(kit.statusCode, 200, "the UI kit is served like the other scripts");
  assert.match(String(kit.headers["content-type"]), /javascript/);
  assert.ok(kit.headers.etag && kit.body.includes("A.ui"));
});

test("contacts: create, edit with a logged diff, and the per-record activity filter", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const made = await a.send("POST", "/api/contacts", SAMPLE);
  assert.equal(made.statusCode, 201);
  const c = made.json();
  assert.match(c.id, /^k[0-9a-f]+$/);
  assert.equal(c.kind, "Partner");
  assert.equal(c.owner, "JM");

  const edited = await a.send("PUT", `/api/contacts/${c.id}`, { role: "Contracting officer", phone: "" });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().role, "Contracting officer");
  assert.equal(edited.json().name, SAMPLE.name, "partial update keeps other fields");
  const log = activity(db).filter(r => r.entity === "contact" && r.entity_id === c.id);
  assert.deepEqual(log.map(r => r.action), ["create", "edit"]);
  assert.deepEqual(JSON.parse(log[1].changes), { role: { from: "Program manager", to: "Contracting officer" }, phone: { from: SAMPLE.phone, to: "" } });

  const feed = await a.get(`/api/activity?entity=contact&entityId=${c.id}&limit=10`);
  assert.equal(feed.statusCode, 200);
  assert.deepEqual(feed.json().map((r: any) => r.action), ["edit", "create"]);
  assert.equal(feed.json()[0].changes.role.to, "Contracting officer");
  const contactsOnly = (await a.get("/api/activity?entity=contact")).json();
  assert.ok(contactsOnly.length >= 2 && contactsOnly.every((r: any) => r.entity === "contact"));
  assert.deepEqual((await a.get("/api/activity?entity=contact&entityId=k000none")).json(), []);
  for (const bad of ["entity=Contact", "entity=contact%3BDROP", "entity=", "entityId=a'b", `entityId=${"x".repeat(65)}`, "entityId="]) {
    assert.equal((await a.get(`/api/activity?${bad}`)).statusCode, 400, bad);
  }
});

test("contacts: validation errors per field, 404 for unknown ids", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const bad = await a.send("POST", "/api/contacts", { name: "", email: "not-an-email", kind: "Vendor", role: "r".repeat(81), org: "o".repeat(121), phone: "1".repeat(41), notes: "n".repeat(4001) });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(Object.keys(bad.json().fields).sort(), ["email", "kind", "name", "notes", "org", "phone", "role"]);
  assert.equal(bad.json().fields.name, "Required.");
  assert.match(bad.json().fields.email, /valid email/);
  assert.match((await a.send("POST", "/api/contacts", { name: "x".repeat(121) })).json().fields.name, /under 120/);
  const before = (await a.get("/api/contacts/k1")).json();
  const badEdit = await a.send("PUT", "/api/contacts/k1", { email: "still not email", name: "  " });
  assert.equal(badEdit.statusCode, 400);
  assert.deepEqual(Object.keys(badEdit.json().fields).sort(), ["email", "name"]);
  assert.deepEqual((await a.get("/api/contacts/k1")).json(), before, "nothing saved on a 400");
  assert.equal((await a.get("/api/contacts/k404")).statusCode, 404);
  assert.equal((await a.send("PUT", "/api/contacts/k404", { name: "X" })).statusCode, 404);
  assert.equal((await a.send("DELETE", "/api/contacts/k404")).statusCode, 404);
});

test("contacts: every write needs the CSRF token", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const count = () => (db.prepare("SELECT COUNT(*) n FROM contacts").get() as any).n;
  const n = count();
  const cookies = { iqsig_sid: a.sid };
  for (const [method, url] of [["POST", "/api/contacts"], ["PUT", "/api/contacts/k1"], ["DELETE", "/api/contacts/k1"]] as const) {
    for (const headers of [{}, { "x-csrf-token": "wrong-token" }]) {
      const res = await app.inject({ method, url, payload: SAMPLE, cookies, headers });
      assert.equal(res.statusCode, 403, `${method} ${url} ${JSON.stringify(headers)}`);
      assert.match(res.json().error, /form token/);
    }
  }
  assert.equal(count(), n);
  assert.equal((await a.get("/api/contacts/k1")).json().name, "Pat Donovan");
});

test("contacts: Members edit only their own, Editors any, Viewers nothing; the record activity feed is Admin/Editor only", async () => {
  const { app, db } = await setup();
  for (const [email, role] of [["mem@example.com", "Member"], ["mem2@example.com", "Member"], ["ed@example.com", "Editor"], ["view@example.com", "Viewer"]] as const) await addUser(db, email, role);
  const [m, m2, e, v] = await Promise.all(["mem@example.com", "mem2@example.com", "ed@example.com", "view@example.com"].map(x => login(app, x)));
  const own = (await m.send("POST", "/api/contacts", SAMPLE)).json();
  assert.equal((await m.send("PUT", `/api/contacts/${own.id}`, { phone: "(555) 010-1111" })).statusCode, 200);
  const other = await m2.send("PUT", `/api/contacts/${own.id}`, { phone: "(555) 010-2222" });
  assert.equal(other.statusCode, 404);
  assert.equal(other.json().error, "Not found.");
  assert.equal((await m2.send("DELETE", `/api/contacts/${own.id}`)).statusCode, 404);
  assert.equal((await m.send("PUT", "/api/contacts/k1", { phone: "x" })).statusCode, 404, "seeded record belongs to the admin");
  assert.equal((await e.send("PUT", `/api/contacts/${own.id}`, { notes: "Editor note." })).statusCode, 200);

  for (const [method, url, error] of [
    ["POST", "/api/contacts", "Your role cannot add records."],
    ["PUT", "/api/contacts/k1", "Your role cannot edit records."],
    ["DELETE", "/api/contacts/k1", "Your role cannot delete records."],
    ["PUT", `/api/contacts/${own.id}`, "Your role cannot edit records."]
  ] as const) {
    const res = await v.send(method, url, SAMPLE);
    assert.equal(res.statusCode, 403, `Viewer ${method} ${url}`);
    assert.equal(res.json().error, error);
  }
  assert.equal((await v.get("/api/contacts/k1")).statusCode, 200, "Viewers still read");
  for (const c of [v, m]) assert.equal((await c.get("/api/activity?entity=contact&entityId=k1")).statusCode, 403);
  const feed = `/api/activity?entity=contact&entityId=${own.id}`;
  assert.deepEqual((await e.get(feed)).json().map((r: any) => r.user_email), ["ed@example.com"], "an Editor's record feed holds only their own entries");
  assert.equal((await (await login(app, ADMIN)).get(feed)).json().length, 3, "the account owner sees everyone's");

  assert.equal((await m.send("DELETE", `/api/contacts/${own.id}`)).statusCode, 200);
  assert.equal(activity(db).filter(r => r.entity_id === own.id).at(-1).action, "delete");
  assert.equal((await tryLogin(app, "view@example.com", PW)).statusCode, 200, "Viewer can still sign in");
});
