import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";

test("saved searches: CRUD, validation, activity log summary without full filters dump", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const bad = await a.send("POST", "/api/saved-searches", { name: "", entity: "pursuits", filters: { q: "x" } });
  assert.equal(bad.statusCode, 400);
  assert.ok(bad.json().fields.name);

  const badEnt = await a.send("POST", "/api/saved-searches", { name: "Mine", entity: "widgets", filters: {} });
  assert.equal(badEnt.statusCode, 400);

  const badFilters = await a.send("POST", "/api/saved-searches", { name: "Mine", entity: "pursuits", filters: "[]" });
  assert.equal(badFilters.statusCode, 400);

  const created = await a.send("POST", "/api/saved-searches", {
    name: "Prime open", entity: "pursuits", filters: { q: "", role: "Prime", closed: false }, isWatchlist: true
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().id;
  assert.equal(created.json().name, "Prime open");
  assert.equal(created.json().isWatchlist, true);
  assert.deepEqual(created.json().lastSeenIds, []);

  const listed = (await a.get("/api/saved-searches")).json();
  assert.equal(listed.length, 1);

  const renamed = await a.send("PUT", `/api/saved-searches/${id}`, { name: "Prime only" });
  assert.equal(renamed.json().name, "Prime only");

  const entChange = await a.send("PUT", `/api/saved-searches/${id}`, { entity: "partners" });
  assert.equal(entChange.statusCode, 400);

  await a.send("DELETE", `/api/saved-searches/${id}`);
  assert.equal((await a.get("/api/saved-searches")).json().length, 0);

  const logs = activity(db).filter(r => r.entity === "saved_search");
  assert.ok(logs.some(r => r.action === "create"));
  assert.ok(logs.some(r => r.action === "edit"));
  assert.ok(logs.some(r => r.action === "delete"));
  for (const r of logs) {
    const changes = JSON.parse(r.changes || "{}");
    assert.ok(!("filters" in changes) || Object.keys(changes).length <= 3, "activity keeps a short summary");
  }
});

test("saved searches: strict user isolation; Viewer may manage their own", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  await addUser(db, "view@example.com", "Viewer");
  const ed = await login(app, "ed@example.com");
  const v = await login(app, "view@example.com");

  const mine = await ed.send("POST", "/api/saved-searches", { name: "Editor search", entity: "partners", filters: { type: "Sub" } });
  assert.equal(mine.statusCode, 201);
  const id = mine.json().id;

  assert.equal((await v.get("/api/saved-searches")).json().length, 0);
  assert.equal((await v.send("PUT", `/api/saved-searches/${id}`, { name: "hack" })).statusCode, 404);
  assert.equal((await v.send("DELETE", `/api/saved-searches/${id}`)).statusCode, 404);
  assert.equal((await v.send("POST", `/api/saved-searches/${id}/viewed`, { ids: ["p1"] })).statusCode, 404);

  const vs = await v.send("POST", "/api/saved-searches", { name: "Viewer watch", entity: "contacts", filters: { kind: "Government" }, isWatchlist: true });
  assert.equal(vs.statusCode, 201, "Viewer can save their own searches");
  assert.equal((await v.get("/api/saved-searches")).json().length, 1);
  assert.equal((await ed.get("/api/saved-searches")).json().length, 1, "Editor still sees only their own");

  const bootV = (await v.get("/api/bootstrap")).json();
  assert.equal(bootV.savedSearches.length, 1);
  assert.equal(bootV.savedSearches[0].name, "Viewer watch");
  const bootE = (await ed.get("/api/bootstrap")).json();
  assert.ok(bootE.savedSearches.every((s: any) => s.name !== "Viewer watch"));
});

test("watchlist new-count: new match increments, viewing resets, last_seen_ids do not count", async () => {
  const { app, db } = await setup();
  await addUser(db, "ed@example.com", "Editor");
  const ed = await login(app, "ed@example.com");
  const created = await ed.send("POST", "/api/saved-searches", {
    name: "All partners", entity: "partners", filters: { q: "", type: "", ta: "" }, isWatchlist: true
  });
  const id = created.json().id;
  const boot = (await ed.get("/api/bootstrap")).json();
  const partnerIds = boot.partners.map((p: any) => p.id as string);
  assert.ok(partnerIds.length >= 2);

  // Baseline: mark all current partners as seen.
  const viewed = await ed.send("POST", `/api/saved-searches/${id}/viewed`, { ids: partnerIds });
  assert.equal(viewed.statusCode, 200);
  assert.deepEqual(viewed.json().lastSeenIds.sort(), partnerIds.slice().sort());

  // Client badge: ids already in last_seen_ids do not count as new.
  const seen = new Set(viewed.json().lastSeenIds);
  assert.equal(partnerIds.filter((x: string) => !seen.has(x)).length, 0);

  // A new matching record appears.
  const neu = await ed.send("POST", "/api/partners", { name: "Fresh Watch Partner", type: "Sub" });
  assert.equal(neu.statusCode, 201);
  const newId = neu.json().id;
  const after = (await ed.get("/api/saved-searches")).json().find((s: any) => s.id === id);
  const matchNow = [...partnerIds, newId];
  const newCount = matchNow.filter(x => !(after.lastSeenIds || []).includes(x)).length;
  assert.equal(newCount, 1);

  // Opening / viewing resets baseline.
  const reset = await ed.send("POST", `/api/saved-searches/${id}/viewed`, { ids: matchNow });
  assert.equal(reset.json().lastSeenIds.includes(newId), true);
  assert.equal(matchNow.filter(x => !reset.json().lastSeenIds.includes(x)).length, 0);

  // Cap / validation on viewed ids.
  const tooBig = await ed.send("POST", `/api/saved-searches/${id}/viewed`, { ids: Array.from({ length: 2001 }, (_, i) => `p${i}`) });
  assert.equal(tooBig.statusCode, 400);
});

test("saved views: Respond-by (responses) entity can be saved and listed", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const created = await a.send("POST", "/api/saved-searches", {
    name: "Harbor overdue RFIs", entity: "responses", filters: { q: "harbor", late: true, hide: true }, isWatchlist: false
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().entity, "responses");
  assert.equal(created.json().name, "Harbor overdue RFIs");
  assert.deepEqual(created.json().filters, { q: "harbor", late: true, hide: true });
  const listed = (await a.get("/api/saved-searches")).json();
  assert.ok(listed.some((s: any) => s.entity === "responses" && s.name === "Harbor overdue RFIs"));
});

test("backup skips saved_searches", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await a.send("POST", "/api/saved-searches", { name: "Backup skip", entity: "pursuits", filters: {} });
  assert.ok(db.prepare("SELECT 1 FROM saved_searches LIMIT 1").get());
  const backup = (await a.get("/api/backup/export")).json();
  assert.equal(backup.tables.saved_searches, undefined);
  assert.ok(!Object.keys(backup.tables).includes("saved_searches"));
});
