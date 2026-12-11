import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { setup } from "./helpers.js";

test("Worker config defaults to Secure cookies and only an explicit COOKIE_SECURE=false turns them off", () => {
  assert.equal(loadConfig({}).cookieSecure, true);
  assert.equal(loadConfig({ COOKIE_SECURE: "true" }).cookieSecure, true);
  assert.equal(loadConfig({ COOKIE_SECURE: "" }).cookieSecure, true);
  assert.equal(loadConfig({ COOKIE_SECURE: "false" }).cookieSecure, false);
});

test("the CSRF cookie carries Secure when the app is built with the default config", async () => {
  const { app } = await setup();
  const res = await app.inject({ method: "GET", url: "/api/auth/csrf" });
  const raw = res.headers["set-cookie"];
  const cookie = String(Array.isArray(raw) ? raw[0] : raw);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /;\s*Secure/i);
});
