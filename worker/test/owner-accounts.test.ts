// Any account whose role can edit can be a pursuit's Owner, next to the older team list entries: menus, imports, exports,
// reports, backups and "See everyone's pursuits" all read both.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAssistantContext } from "../../app/src/ai-assistant.js";
import { ADMIN, addUser, login, setup } from "./helpers.js";

async function rig() {
  const { app, db } = await setup({ clientsEnabled: true });
  const id = String(await addUser(db, "person@example.com", "Member")), viewer = String(await addUser(db, "looker@example.com", "Viewer"));
  db.prepare("INSERT INTO team (id, name, role) VALUES ('OX', 'Sample Lead', 'Capture lead')").run();
  const admin = await login(app, ADMIN), person = await login(app, "person@example.com");
  const ok = async (r: any) => { const x = await r; assert.ok(x.statusCode < 300, x.body); return x.json(); };
  const add = (owner: string, title = "Okapi radar") => admin.send("POST", "/api/pursuits", { title, stage: "Capture", role: "Prime", owner });
  const deactivate = () => db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(Number(id));
  return { app, db, id, viewer, admin, person, ok, add, deactivate };
}

test("an account can be the owner; a Viewer, an inactive account and an unknown id cannot, and contacts stay on the team list", async () => {
  const { id, viewer, admin, add, ok, deactivate } = await rig();
  assert.equal((await ok(add(id))).owner, id);
  assert.equal((await ok(add("OX"))).owner, "OX");
  for (const bad of [viewer, "99999"]) { const r = await add(bad); assert.equal(r.statusCode, 400); assert.match(r.json().fields.owner, /team member or account/); }
  assert.equal((await admin.send("POST", "/api/contacts", { name: "Sample Contact", owner: id })).statusCode, 400);
  deactivate();
  assert.equal((await add(id)).statusCode, 400);
});

test("a pursuit whose owner was deactivated still saves and still shows the name, but can't be given back to them", async () => {
  const { id, admin, add, ok, deactivate } = await rig();
  const p = (await ok(add(id))).id;
  assert.ok(!("pastOwners" in await ok(admin.get("/api/bootstrap"))));
  deactivate();
  assert.equal((await ok(admin.send("PUT", `/api/pursuits/${p}`, { owner: id, notes: "Sample" }))).notes, "Sample");
  assert.deepEqual((await ok(admin.get("/api/bootstrap"))).pastOwners, [{ id, name: "person" }]);
  await ok(admin.send("PUT", `/api/pursuits/${p}`, { owner: "OX" }));
  assert.equal((await admin.send("PUT", `/api/pursuits/${p}`, { owner: id })).statusCode, 400);
});

test("with See everyone's pursuits off, choosing the account shows the pursuit, and choosing someone else hides it at once", async () => {
  const { app, db, id, admin, person, add, ok } = await rig();
  const p = (await ok(add(id))).id, other = (await ok(add("OX"))).id;
  await ok(admin.send("PUT", "/api/permissions", { overrides: { Member: { viewTeam: false } } }));
  assert.deepEqual((await ok(person.get("/api/pursuits"))).map((x: any) => x.id), [p]);
  assert.equal((await person.get(`/api/pursuits/${other}`)).statusCode, 404);
  // Two accounts with one name never mix: the id says which.
  await addUser(db, "twin@example.com", "Member"); db.prepare("UPDATE users SET name = 'person' WHERE email = 'twin@example.com'").run();
  const twin = await login(app, "twin@example.com");
  assert.equal((await twin.get(`/api/pursuits/${p}`)).statusCode, 404);
  assert.equal((await person.get(`/api/pursuits/${p}`)).statusCode, 200);
  await ok(admin.send("PUT", `/api/pursuits/${p}`, { owner: "OX" }));
  assert.equal((await person.get(`/api/pursuits/${p}`)).statusCode, 404);
});

test("an import takes an account's name, and the export writes it", async () => {
  const { db, id, admin, add, ok } = await rig();
  const run = async (title: string, owner: string) => admin.send("POST", "/api/import/commit", { kind: "pursuits", csv: `title,owner\n${title},${owner}\n`, mapping: { title: 0, owner: 1 }, filename: "fictional.csv" });
  const owner = (title: string) => (db.prepare("SELECT owner FROM pursuits WHERE title = ?").get(title) as any)?.owner;
  await run("Okapi one", " PERSON "); assert.equal(owner("Okapi one"), id);
  await run("Okapi two", "sample lead"); assert.equal(owner("Okapi two"), "OX", "the team list comes first");
  await addUser(db, "twin@example.com", "Member"); db.prepare("UPDATE users SET name = 'Person' WHERE email = 'twin@example.com'").run();
  await run("Okapi three", "person"); assert.ok(!owner("Okapi three"), "a shared name is not guessed");
  await ok(add(id, "Okapi four"));
  const line = (await admin.get("/api/export/pursuits.csv")).body.split("\n").find((l: string) => l.includes("Okapi four"))!;
  assert.match(line, /person/);
});

test("the client report and the assistant use the account's name", async () => {
  const { db, id, admin, add, ok } = await rig();
  const p = (await ok(add(id))).id, client = (await ok(admin.send("POST", "/api/clients", { name: "Sample Client" }))).id;
  await ok(admin.send("PUT", `/api/pursuits/${p}/client`, { client_id: client }));
  assert.match(JSON.stringify(await ok(admin.get("/api/clients/report"))), /"owner\w*":"person"/i);
  const me = await ok(admin.get("/api/auth/me"));
  const r = buildAssistantContext(db, { ...me.user, caps: me.capabilities }, { type: "pursuit", id: p }, { clientsEnabled: true });
  assert.ok(r.ok && /person/.test(r.data));
});

test("a restore keeps an account owner only when the id is the same person here", async () => {
  const { db, id, admin, add, ok } = await rig();
  const p = (await ok(add(id))).id, kept = (await ok(add("OX"))).id;
  const reply = (await ok(admin.send("POST", "/api/responses", { title: "Sample RFI", kind: "RFI", due: "2027-01-05T09:00", owner: id }))).id;
  const backup = (await admin.get("/api/backup/export")).json();
  const owner = (t: string, x: string) => (db.prepare(`SELECT owner FROM ${t} WHERE id = ?`).get(x) as any).owner;
  const restore = (b: any) => ok(admin.send("POST", "/api/backup/restore", { backup: b, confirm: "RESTORE" }));
  await restore(backup);
  assert.deepEqual([owner("pursuits", p), owner("responses", reply), owner("pursuits", kept)], [id, id, "OX"]);
  const elsewhere = structuredClone(backup);
  elsewhere.tables.users.find((u: any) => String(u.id) === id).email = "stranger@example.com";
  await restore(elsewhere);
  assert.deepEqual([owner("pursuits", p) || "", owner("responses", reply) || "", owner("pursuits", kept)], ["", "", "OX"]);
});
