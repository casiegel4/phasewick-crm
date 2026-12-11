import { test } from "node:test";
import assert from "node:assert/strict";
import { addUser, login, setup } from "./helpers.js";

// Hostile value from the security review: breaks out of a data-id="..." attribute and adds a privileged action.
const HOSTILE = `x" data-action="user-patch" data-patch='{"role":"Admin"}' data-id="2`;

test("pursuit with the hostile partners value from the review is rejected and nothing is stored", async () => {
  const { app, db } = await setup();
  await addUser(db, "mem@example.com", "Member");
  const m = await login(app, "mem@example.com");
  const before = (db.prepare("SELECT COUNT(*) n FROM pursuits").get() as any).n;
  const res = await m.send("POST", "/api/pursuits", { title: "T", partners: [HOSTILE] });
  assert.equal(res.statusCode, 400);
  assert.ok(res.json().fields.partners);
  assert.ok(!res.body.includes("data-action"), "error must not echo the submitted value");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM pursuits").get() as any).n, before);
});

test("prime, partners, contacts and owner must point at existing records", async () => {
  const { app } = await setup();
  const c = await login(app, "admin@example.com");
  const boot = (await c.get("/api/bootstrap")).json();
  const p = boot.partners[0].id, k = boot.contacts[0].id, t = boot.team[0].id;
  for (const bad of [{ prime: HOSTILE }, { prime: "nope" }, { partners: ["nope"] }, { partners: [p, "nope"] }, { contacts: ["nope"] }, { contacts: [p] }, { owner: "ZZ" }, { owner: HOSTILE }]) {
    const res = await c.send("POST", "/api/pursuits", { title: "T", ...bad });
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
    assert.ok(!res.body.includes("data-action"));
  }
  const ok = await c.send("POST", "/api/pursuits", { title: "T", prime: p, partners: [p], contacts: [k], owner: t });
  assert.equal(ok.statusCode, 201);
  // Empty values stay allowed.
  assert.equal((await c.send("POST", "/api/pursuits", { title: "T2", prime: "", partners: [], contacts: [], owner: "" })).statusCode, 201);
});

test("editing a pursuit rejects bad ids too", async () => {
  const { app } = await setup();
  const c = await login(app, "admin@example.com");
  assert.equal((await c.send("PUT", "/api/pursuits/o1", { partners: [HOSTILE] })).statusCode, 400);
  assert.equal((await c.send("PUT", "/api/pursuits/o1", { prime: "nope" })).statusCode, 400);
  const after = (await c.get("/api/pursuits/o1")).json();
  assert.ok(!JSON.stringify(after).includes("data-action"));
});

test("partner contact and contact owner must exist", async () => {
  const { app } = await setup();
  const c = await login(app, "admin@example.com");
  const boot = (await c.get("/api/bootstrap")).json();
  assert.equal((await c.send("POST", "/api/partners", { name: "Co", contact: HOSTILE })).statusCode, 400);
  assert.equal((await c.send("POST", "/api/partners", { name: "Co", contact: boot.contacts[0].id })).statusCode, 201);
  assert.equal((await c.send("POST", "/api/contacts", { name: "Pat", owner: HOSTILE })).statusCode, 400);
  assert.equal((await c.send("POST", "/api/contacts", { name: "Pat", owner: boot.team[0].id })).statusCode, 201);
});

test("deleting a partner still clears references, and the cleaned record stays valid", async () => {
  const { app } = await setup();
  const c = await login(app, "admin@example.com");
  const boot = (await c.get("/api/bootstrap")).json();
  const p = boot.partners[0].id;
  await c.send("POST", "/api/pursuits", { title: "Ref", prime: p, partners: [p] });
  assert.equal((await c.send("DELETE", `/api/partners/${p}`)).statusCode, 200);
  const list = (await c.get("/api/pursuits")).json();
  assert.ok(list.every((x: any) => x.prime !== p && !x.partners.includes(p)));
});
