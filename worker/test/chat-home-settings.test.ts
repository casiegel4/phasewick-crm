// Chat Home (CHAT_HOME_ENABLED) R1 hardening through the Worker HTTP layer + sqlite shim: the Settings page's data
// routes behave exactly the same with the flag on, and the embedded early theme script carries the applyTheme guard.
// Mirrors the server half of app/test/chat-home-settings.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ASSETS } from "../src/generated/assets.js";
import { ADMIN, addUser, login, setup } from "./helpers.js";

const readPublic = (f: string) => fs.readFileSync(new URL(f, new URL("../../app/public/", import.meta.url)), "utf8");

test("Worker: Settings data routes (/api/users, /api/settings/agreements) work for Admins and stay denied for Editors, flag on and off alike", async () => {
  const seen: Record<string, unknown> = {};
  for (const chatHomeEnabled of [false, true]) {
    const { app, db } = await setup({ chatHomeEnabled });
    const admin = await login(app, ADMIN);
    assert.equal((await admin.get("/api/auth/me")).json().capabilities.manageUsers, true);

    const users = await admin.get("/api/users");
    assert.equal(users.statusCode, 200, `flag ${chatHomeEnabled}`);
    const list = users.json();
    assert.ok(Array.isArray(list) && list.some((u: { email: string }) => u.email === ADMIN));

    const agr = await admin.get("/api/settings/agreements");
    assert.equal(agr.statusCode, 200, `flag ${chatHomeEnabled}`);

    await addUser(db, "settings-editor@example.com", "Editor");
    const editor = await login(app, "settings-editor@example.com");
    assert.equal((await editor.get("/api/users")).statusCode, 403, `flag ${chatHomeEnabled}`);

    seen[String(chatHomeEnabled)] = { emails: list.map((u: { email: string }) => u.email).sort(), agreements: agr.json() };
  }
  assert.deepEqual(seen.true, seen.false, "same Settings data with Chat Home on");
});

test("Worker: flag off adds no Chat Home routes (prefs and chats 404)", async () => {
  const { app } = await setup({ chatHomeEnabled: false });
  const admin = await login(app, ADMIN);
  assert.equal((await admin.get("/api/me/prefs")).statusCode, 404);
  assert.equal((await admin.get("/api/chats")).statusCode, 404);
});

test("Worker: embedded chat-home-theme.js / chat-home.js are the hardened versions (applyTheme guard, Settings rule)", () => {
  const theme = ASSETS["/chat-home-theme.js"];
  assert.ok(theme && theme.text);
  assert.equal(theme.text, readPublic("chat-home-theme.js"));
  assert.match(theme.text!, /new MutationObserver/);
  assert.match(theme.text!, /attributeFilter: \["data-theme"\]/);
  const ch = ASSETS["/chat-home.js"];
  assert.ok(ch && ch.text);
  assert.match(ch.text!, /canOpenSettings = \(\) => !!\(A\.can && A\.can\("manageUsers"\)\)/);
});
