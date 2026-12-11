// Chat Home user prefs (CHAT_HOME_ENABLED) through the Worker HTTP layer + sqlite shim.
// Mirrors app/test/user-prefs.test.ts coverage for the shared registerUserPrefsRoutes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { RESTORE_TABLES } from "../../app/src/backup.js";

async function rig(chatHomeEnabled = true) {
  const { app, db } = await setup({ chatHomeEnabled });
  const admin = await login(app, ADMIN);
  const as = async (role: "Editor" | "Manager" | "Member" | "Viewer", prefix = role.toLowerCase()) => {
    const email = `${prefix}@example.com`;
    const id = await addUser(db, email, role);
    const client = await login(app, email);
    return { id, email, client };
  };
  return { app, db, admin, as };
}

test("Worker: flag off → /api/me/prefs routes 404", async () => {
  const { admin } = await rig(false);
  assert.equal((await admin.get("/api/me/prefs")).statusCode, 404);
  assert.equal((await admin.send("PUT", "/api/me/prefs", { theme: "light" })).statusCode, 404);
});

test("Worker: default theme is dark; PUT/GET round trip", async () => {
  const { admin } = await rig(true);
  assert.deepEqual((await admin.get("/api/me/prefs")).json(), { theme: "dark" });
  assert.equal((await admin.send("PUT", "/api/me/prefs", { theme: "light" })).statusCode, 200);
  assert.deepEqual((await admin.get("/api/me/prefs")).json(), { theme: "light" });
});

test("Worker: per-user privacy and Viewer can set their own", async () => {
  const { as } = await rig(true);
  const a = await as("Editor", "w-prefs-a");
  const b = await as("Viewer", "w-prefs-b");
  assert.equal((await a.client.send("PUT", "/api/me/prefs", { theme: "system" })).statusCode, 200);
  assert.equal((await b.client.send("PUT", "/api/me/prefs", { theme: "light" })).statusCode, 200);
  assert.deepEqual((await a.client.get("/api/me/prefs")).json(), { theme: "system" });
  assert.deepEqual((await b.client.get("/api/me/prefs")).json(), { theme: "light" });
});

test("Worker: invalid theme → 400", async () => {
  const { admin } = await rig(true);
  assert.equal((await admin.send("PUT", "/api/me/prefs", { theme: "neon" })).statusCode, 400);
  assert.deepEqual((await admin.get("/api/me/prefs")).json(), { theme: "dark" });
});

test("Worker: backup export includes user_prefs; restore leaves it alone", async () => {
  const { db, admin, as } = await rig(true);
  const editor = await as("Editor", "w-prefs-keep");
  assert.equal((await editor.client.send("PUT", "/api/me/prefs", { theme: "system" })).statusCode, 200);
  const before = db.prepare("SELECT user_id, theme FROM user_prefs ORDER BY user_id").all();

  const backup = (await admin.get("/api/backup/export")).json();
  assert.ok(Array.isArray(backup.tables.user_prefs));
  assert.ok(backup.tables.user_prefs.some((r: any) => r.theme === "system"));
  assert.ok(!(RESTORE_TABLES as readonly string[]).includes("user_prefs"));

  assert.equal((await admin.send("POST", "/api/partners", { name: "Worker Prefs Partner" })).statusCode, 201);
  const restored = await admin.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);

  assert.deepEqual(db.prepare("SELECT user_id, theme FROM user_prefs ORDER BY user_id").all(), before);
});
