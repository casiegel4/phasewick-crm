// Chat Home user prefs (CHAT_HOME_ENABLED): GET/PUT /api/me/prefs theme, privacy, role access, flag gating,
// and backup export-without-restore for user_prefs. Mirrors app/test/chat.test.ts's rig.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { RESTORE_TABLES } from "../src/backup.js";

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

test("migration 038 is additive only", () => {
  const sql = fs.readFileSync(new URL("../migrations/038_user_prefs.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_prefs\b/i);
  assert.match(sql, /theme IN \('light',\s*'dark',\s*'system'\)/);
});

test("flag off: /api/me/prefs routes 404", async () => {
  const { admin } = await rig(false);
  assert.equal((await admin.get("/api/me/prefs")).statusCode, 404);
  assert.equal((await admin.send("PUT", "/api/me/prefs", { theme: "light" })).statusCode, 404);
});

test("default theme is dark when the user has no row", async () => {
  const { admin, db } = await rig(true);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM user_prefs").get() as { n: number }).n, 0);
  const res = await admin.get("/api/me/prefs");
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { theme: "dark" });
});

test("PUT/GET round trip for light, dark, and system", async () => {
  const { admin } = await rig(true);
  for (const theme of ["light", "dark", "system"] as const) {
    const put = await admin.send("PUT", "/api/me/prefs", { theme });
    assert.equal(put.statusCode, 200, theme);
    assert.deepEqual(put.json(), { theme });
    const get = await admin.get("/api/me/prefs");
    assert.equal(get.statusCode, 200, theme);
    assert.deepEqual(get.json(), { theme });
  }
});

test("per-user privacy: user B's PUT never changes user A's theme", async () => {
  const { as } = await rig(true);
  const a = await as("Editor", "prefs-a");
  const b = await as("Editor", "prefs-b");
  assert.equal((await a.client.send("PUT", "/api/me/prefs", { theme: "light" })).statusCode, 200);
  assert.equal((await b.client.send("PUT", "/api/me/prefs", { theme: "system" })).statusCode, 200);
  assert.deepEqual((await a.client.get("/api/me/prefs")).json(), { theme: "light" });
  assert.deepEqual((await b.client.get("/api/me/prefs")).json(), { theme: "system" });
});

test("invalid theme → 400; missing theme → 400", async () => {
  const { admin } = await rig(true);
  for (const body of [{ theme: "neon" }, { theme: "" }, { theme: 1 }, {}, { theme: null }]) {
    const res = await admin.send("PUT", "/api/me/prefs", body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.deepEqual((await admin.get("/api/me/prefs")).json(), { theme: "dark" });
});

test("Viewer can set their own theme", async () => {
  const { as } = await rig(true);
  const viewer = await as("Viewer");
  const put = await viewer.client.send("PUT", "/api/me/prefs", { theme: "light" });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(put.json(), { theme: "light" });
  assert.deepEqual((await viewer.client.get("/api/me/prefs")).json(), { theme: "light" });
});

test("backup export includes user_prefs; restore leaves it alone", async () => {
  const { db, admin, as } = await rig(true);
  const editor = await as("Editor", "prefs-keep");
  assert.equal((await editor.client.send("PUT", "/api/me/prefs", { theme: "system" })).statusCode, 200);
  const before = db.prepare("SELECT user_id, theme FROM user_prefs ORDER BY user_id").all();
  assert.ok(before.length >= 1);

  const backup = (await admin.get("/api/backup/export")).json();
  assert.ok(Array.isArray(backup.tables.user_prefs));
  assert.ok(backup.tables.user_prefs.some((r: any) => r.theme === "system"));
  assert.ok(!(RESTORE_TABLES as readonly string[]).includes("user_prefs"));

  // Change CRM data so restore has something to do, then restore — user_prefs must stay.
  assert.equal((await admin.send("POST", "/api/partners", { name: "Prefs Restore Partner" })).statusCode, 201);
  const restored = await admin.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);

  const after = db.prepare("SELECT user_id, theme FROM user_prefs ORDER BY user_id").all();
  assert.deepEqual(after, before);

  // And a second PUT after restore still works for the same user.
  assert.equal((await editor.client.send("PUT", "/api/me/prefs", { theme: "dark" })).statusCode, 200);
  assert.deepEqual((await editor.client.get("/api/me/prefs")).json(), { theme: "dark" });
});
