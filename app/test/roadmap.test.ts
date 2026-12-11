// Visual capability roadmap: CRUD, company vs personal scope, COCOM/platform filters, editRoadmap capability, CSRF, activity log, backup/restore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { COCOMS } from "../../app/src/roadmap.js";

test("roadmap CRUD, filters, validation, CSRF, activity logging, and pursuit delete cleanup", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);

  // Create shared company roadmap item linked to o1
  const created = await a.send("POST", "/api/roadmap", {
    scope: "company", pursuitId: "o1", platform: "SWATIS 360", cocom: "INDOPACOM",
    startDate: "2026-10-01", endDate: "2027-06-30", status: "In Progress", notes: "Initial fielding"
  });
  assert.equal(created.statusCode, 201, created.body);
  const item = created.json();
  assert.match(item.id, /^rm[0-9a-f]{12}$/);
  assert.equal(item.scope, "company");
  assert.equal(item.ownerUserId, null);
  assert.equal(item.platform, "SWATIS 360");
  assert.equal(item.cocom, "INDOPACOM");
  assert.ok(item.pursuitTitle.length > 0, "joins pursuit title");

  // Second item in EUCOM
  const second = await a.send("POST", "/api/roadmap", {
    scope: "company", platform: "Edge Relay", cocom: "EUCOM",
    startDate: "2027-01-01", endDate: "2027-09-30", status: "Planned"
  });
  assert.equal(second.statusCode, 201);

  // GET filters: cocom and platform (case-insensitive substring)
  const all = (await a.get("/api/roadmap?scope=company")).json();
  assert.equal(all.items.length, 2);
  assert.deepEqual(all.cocoms, [...COCOMS]);
  assert.equal((await a.get("/api/roadmap?scope=company&cocom=INDOPACOM")).json().items.length, 1);
  assert.equal((await a.get("/api/roadmap?scope=company&platform=swatis")).json().items.length, 1);
  assert.equal((await a.get("/api/roadmap?scope=company&cocom=SOCOM")).json().items.length, 0);
  assert.equal((await a.get("/api/roadmap?scope=company&cocom=BOGUS")).statusCode, 400);

  // Validation
  assert.equal((await a.send("POST", "/api/roadmap", { scope: "company", platform: "", cocom: "INDOPACOM", startDate: "2026-10-01", endDate: "2027-01-01" })).statusCode, 400);
  assert.equal((await a.send("POST", "/api/roadmap", { scope: "company", platform: "X", cocom: "BADCOM", startDate: "2026-10-01", endDate: "2027-01-01" })).statusCode, 400);
  assert.equal((await a.send("POST", "/api/roadmap", { scope: "company", platform: "X", cocom: "Other", startDate: "2027-05-01", endDate: "2027-01-01" })).statusCode, 400);
  assert.equal((await a.send("POST", "/api/roadmap", { scope: "company", pursuitId: "no-such-pursuit", platform: "X", cocom: "Other", startDate: "2027-01-01", endDate: "2027-02-01" })).statusCode, 400);

  // CSRF required
  const noCsrf = await app.inject({ method: "POST", url: "/api/roadmap", payload: { scope: "company", platform: "X", cocom: "Other", startDate: "2027-01-01", endDate: "2027-02-01" }, cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");

  // Update
  const updated = await a.send("PUT", `/api/roadmap/${item.id}`, { status: "Fielded", notes: "Fielded Q2" });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().status, "Fielded");

  // Activity log recorded create and edit
  const log = activity(db).filter(r => r.entity === "roadmap");
  assert.ok(log.some(r => r.action === "create" && r.entity_id === item.id));
  assert.ok(log.some(r => r.action === "edit" && r.entity_id === item.id));

  // Deleting linked pursuit clears pursuit_id on roadmap_items
  assert.equal((await a.send("DELETE", "/api/pursuits/o1")).statusCode, 200);
  const afterPursuitDel = (await a.get("/api/roadmap?scope=company")).json().items.find((x: any) => x.id === item.id);
  assert.equal(afterPursuitDel.pursuitId, "");

  // Delete roadmap item
  assert.equal((await a.send("DELETE", `/api/roadmap/${item.id}`)).statusCode, 200);
  assert.ok(activity(db).some(r => r.entity === "roadmap" && r.action === "delete" && r.entity_id === item.id));
});

test("roadmap permissions: Viewer 403 on all writes, Member personal ok / company needs editRoadmap, backup/restore accepts editRoadmap", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "member-rm@example.com", "Member");
  await addUser(db, "editor-rm@example.com", "Editor");
  await addUser(db, "viewer-rm@example.com", "Viewer");
  const m = await login(app, "member-rm@example.com");
  const e = await login(app, "editor-rm@example.com");
  const v = await login(app, "viewer-rm@example.com");

  const payload = { platform: "SWATIS 360", cocom: "CYBERCOM", startDate: "2026-10-01", endDate: "2027-03-31" };

  // Viewer gets 403 on both company and personal writes
  assert.equal((await v.send("POST", "/api/roadmap", { ...payload, scope: "company" })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/roadmap", { ...payload, scope: "mine" })).statusCode, 403);
  assert.equal((await v.send("PUT", "/api/roadmap/missing", { notes: "x" })).statusCode, 403);
  assert.equal((await v.send("DELETE", "/api/roadmap/missing")).statusCode, 403);
  assert.equal((await v.get("/api/roadmap?scope=company")).statusCode, 200);

  // Member: personal roadmap write allowed, company roadmap write denied (403)
  const mine = await m.send("POST", "/api/roadmap", { ...payload, scope: "mine" });
  assert.equal(mine.statusCode, 201);
  assert.equal(mine.json().scope, "mine");
  assert.equal((await m.send("POST", "/api/roadmap", { ...payload, scope: "company" })).statusCode, 403);
  assert.equal((await m.send("PUT", `/api/roadmap/${mine.json().id}`, { notes: "Updated mine" })).statusCode, 200);

  // Another user cannot see or edit Member's personal roadmap item (404)
  assert.equal((await e.get("/api/roadmap?scope=mine")).json().items.length, 0);
  assert.equal((await e.send("PUT", `/api/roadmap/${mine.json().id}`, { notes: "Hijack" })).statusCode, 404);
  assert.equal((await e.send("DELETE", `/api/roadmap/${mine.json().id}`)).statusCode, 404);

  // Editor can edit company roadmap by default
  const co = await e.send("POST", "/api/roadmap", { ...payload, scope: "company" });
  assert.equal(co.statusCode, 201);

  // Admin grants editRoadmap to Member -> Member can now edit company roadmap
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Member: { editRoadmap: true } } })).statusCode, 200);
  const coByMember = await m.send("PUT", `/api/roadmap/${co.json().id}`, { notes: "Member updated company item" });
  assert.equal(coByMember.statusCode, 200);

  // Settings permissions matrix includes editRoadmap with plain label 'Edit roadmap'
  const matrix = (await a.get("/api/permissions")).json();
  const rmRow = matrix.rows.find((r: any) => r.key === "editRoadmap");
  assert.ok(rmRow);
  assert.equal(rmRow.label, "Edit roadmap");

  // Backup export + restore preserves roadmap_items and editRoadmap override
  const backup = (await a.get("/api/backup/export")).json();
  assert.ok(backup.tables.roadmap_items.length >= 2);
  assert.ok(backup.tables.role_permissions.some((r: any) => r.role === "Member" && r.capability === "editRoadmap" && r.allowed === 1));
  const dry = await a.send("POST", "/api/backup/restore", { backup, dryRun: true });
  assert.equal(dry.statusCode, 200, dry.body);
  const restored = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().counts.roadmap_items, backup.tables.roadmap_items.length);
});

test("roadmap Member own-records-only pursuit scoping: cannot link or see not-owned pursuit titles", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "member-scope@example.com", "Member");
  await addUser(db, "viewer-scope@example.com", "Viewer");
  const m = await login(app, "member-scope@example.com");
  const v = await login(app, "viewer-scope@example.com");

  // Admin creates a company roadmap item linked to Admin's seeded pursuit o1
  const coRes = await a.send("POST", "/api/roadmap", {
    scope: "company", pursuitId: "o1", platform: "Secret Sensor", cocom: "INDOPACOM",
    startDate: "2026-10-01", endDate: "2027-03-31", status: "Planned"
  });
  assert.equal(coRes.statusCode, 201, coRes.body);
  const coItem = coRes.json();
  assert.ok(coItem.pursuitTitle.length > 0, "Admin sees pursuit title");

  // Member creates their own pursuit
  const ownPursuitRes = await m.send("POST", "/api/pursuits", { title: "Member Own Effort", agency: "USAF" });
  assert.equal(ownPursuitRes.statusCode, 201, ownPursuitRes.body);
  const ownPursuitId = ownPursuitRes.json().id;

  // Member CANNOT link Admin's pursuit o1 on their personal roadmap (400, no existence leak)
  const badLink = await m.send("POST", "/api/roadmap", {
    scope: "mine", pursuitId: "o1", platform: "My Platform", cocom: "EUCOM",
    startDate: "2026-11-01", endDate: "2027-01-31", status: "Planned"
  });
  assert.equal(badLink.statusCode, 400);
  assert.ok(badLink.json().fields?.pursuitId);

  // Member CAN link their own pursuit and sees its title
  const goodLink = await m.send("POST", "/api/roadmap", {
    scope: "mine", pursuitId: ownPursuitId, platform: "My Platform", cocom: "EUCOM",
    startDate: "2026-11-01", endDate: "2027-01-31", status: "Planned"
  });
  assert.equal(goodLink.statusCode, 201, goodLink.body);
  assert.equal(goodLink.json().pursuitId, ownPursuitId);
  assert.equal(goodLink.json().pursuitTitle, "Member Own Effort");

  // Member CANNOT update their item to link Admin's pursuit o1
  const badPut = await m.send("PUT", `/api/roadmap/${goodLink.json().id}`, { pursuitId: "o1" });
  assert.equal(badPut.statusCode, 400);

  // Member reading company roadmap NEVER sees Admin's pursuit title/id/agency/stage
  const mList = (await m.get("/api/roadmap?scope=company")).json().items;
  const seenCo = mList.find((x: any) => x.id === coItem.id);
  assert.ok(seenCo, "Member still sees the company roadmap item");
  assert.equal(seenCo.pursuitId, "");
  assert.equal(seenCo.pursuitTitle, "");
  assert.equal(seenCo.pursuitAgency, "");
  assert.equal(seenCo.pursuitStage, "");

  // Viewer (read-all) and Admin still see the linked pursuit title
  const vItem = (await v.get("/api/roadmap?scope=company")).json().items.find((x: any) => x.id === coItem.id);
  assert.equal(vItem.pursuitTitle, coItem.pursuitTitle);
});
