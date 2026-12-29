// "See everyone's pursuits" (viewTeam): on for every role by default. Off, a role sees only the pursuits it created, on every page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup, type Client } from "./helpers.js";

async function rig(role: "Editor" | "Member" | "Manager" = "Editor") {
  const { app, db } = await setup({ clientsEnabled: true });
  await addUser(db, "person@example.com", role);
  const admin = await login(app, ADMIN), person = await login(app, "person@example.com");
  const make = async (c: Client, title: string) => (await c.send("POST", "/api/pursuits", { title, agency: "Example Agency", stage: "Capture", role: "Prime", totalValue: "2000000", awardDate: "2027-03-01" })).json().id as string;
  const mine = await make(person, "Zebrafish mine"), theirs = await make(admin, "Zebrafish theirs");
  const set = (on: boolean) => admin.send("PUT", "/api/permissions", { overrides: on ? {} : { [role]: { viewTeam: false } } });
  return { app, db, admin, person, mine, theirs, set };
}

test("on by default for all five roles, listed in Settings, and Members see the whole team's pursuits", async () => {
  const { admin, person, theirs } = await rig("Member");
  const row = (await admin.get("/api/permissions")).json().rows.find((r: any) => r.key === "viewTeam");
  assert.equal(row.label, "See everyone's pursuits");
  assert.deepEqual(row.allowed, { Admin: true, Manager: true, Editor: true, Member: true, Viewer: true });
  assert.equal((await person.get("/api/auth/me")).json().capabilities.viewTeam, true);
  assert.equal((await person.get(`/api/pursuits/${theirs}`)).statusCode, 200);
  assert.ok((await person.get("/api/bootstrap")).json().pursuits.some((p: any) => p.id === theirs));
});

test("off: lists, Home, Financials, search and export hold only the person's own pursuits, and turning it on restores them", async () => {
  const { person, mine, set } = await rig();
  const all = async () => ({
    list: (await person.get("/api/pursuits")).json().map((p: any) => p.id),
    boot: (await person.get("/api/bootstrap")).json().pursuits.map((p: any) => p.id),
    open: (await person.get("/api/dashboard")).json().counts.openPursuits,
    tcv: (await person.get("/api/financials")).json().totals.tcv,
    found: (await person.get("/api/search?q=zebrafish")).json().groups.find((g: any) => g.type === "pursuits").total,
    csv: (await person.get("/api/export/pursuits.csv")).body.trim().split("\n").length - 1
  });
  const before = await all();
  assert.ok(before.list.length > 2);
  assert.equal(before.found, 2);
  await set(false);
  assert.deepEqual(await all(), { list: [mine], boot: [mine], open: 1, tcv: 2000000, found: 1, csv: 1 });
  assert.equal((await person.get("/api/auth/me")).json().capabilities.viewTeam, false);
  await set(true);
  assert.deepEqual(await all(), before);
});

test("off: someone else's pursuit is a 404 to open, edit, delete, write proposals on or set a client for", async () => {
  const { person, mine, theirs, set } = await rig("Manager");
  await set(false);
  const at = `/api/pursuits/${theirs}`;
  for (const r of [person.get(at), person.send("PUT", at, { title: "x" }), person.send("DELETE", at), person.get(`${at}/proposals`), person.send("POST", `${at}/proposals`, { kind: "Cover letter", title: "x", body: "" }), person.send("PUT", `${at}/client`, { client_id: null })]) {
    assert.equal((await r).statusCode, 404);
  }
  assert.equal((await person.send("PUT", `/api/pursuits/${mine}`, { title: "Zebrafish renamed" })).statusCode, 200);
});

test("off: contracts are limited to the person's own and those under their pursuits; profile edits do not name others' pursuits", async () => {
  const { admin, person, mine, theirs, set } = await rig();
  const add = async (c: Client, number: string, pursuit: string) => (await c.send("POST", "/api/contracts", { number, pursuit, status: "Active", value: "1000" })).json().id as string;
  const hidden = await add(admin, "SAMPLE-H", theirs), shown = await add(admin, "SAMPLE-S", mine);
  await set(false);
  const ids = (rows: any[]) => rows.map(r => r.id);
  assert.deepEqual(ids((await person.get("/api/contracts")).json()), [shown]);
  assert.deepEqual(ids((await person.get("/api/bootstrap")).json().contracts), [shown]);
  assert.equal((await person.get(`/api/contracts/${hidden}`)).statusCode, 404);
  assert.equal((await person.send("PUT", `/api/contracts/${hidden}`, { notes: "x" })).statusCode, 404);
  assert.equal((await person.send("DELETE", `/api/contracts/${hidden}`)).statusCode, 404);
  const profile = (await person.get("/api/profile")).json().profile;
  const saved = (await person.send("PUT", "/api/profile", { ...profile, naics: [], setAsides: [] })).json();
  assert.deepEqual(Object.keys(saved.scores), [mine]);
  assert.ok(saved.rescored.every((p: any) => p.id === mine));
});

test("the account owner always sees everyone's pursuits, and client pages follow the setting", async () => {
  const { db, admin, person, theirs, set } = await rig();
  const client = (await admin.send("POST", "/api/clients", { name: "Example Client Co" })).json();
  assert.equal((await admin.send("PUT", `/api/pursuits/${theirs}/client`, { client_id: client.id })).statusCode, 200);
  assert.equal((await person.get(`/api/clients/${client.id}`)).statusCode, 200);
  await set(false);
  assert.equal((await person.get(`/api/clients/${client.id}`)).statusCode, 404);
  db.prepare("UPDATE users SET is_owner = 0").run();
  db.prepare("UPDATE users SET is_owner = 1 WHERE email = 'person@example.com'").run();
  assert.equal((await person.get(`/api/clients/${client.id}`)).statusCode, 200);
  assert.equal((await person.get(`/api/pursuits/${theirs}`)).statusCode, 200);
});
