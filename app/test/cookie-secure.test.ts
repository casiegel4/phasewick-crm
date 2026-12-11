import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

test("cookies are Secure when PUBLIC_URL is https unless COOKIE_SECURE=false, and an explicit true always wins", () => {
  assert.equal(loadConfig({}).cookieSecure, false);
  assert.equal(loadConfig({ PUBLIC_URL: "http://localhost:3100" }).cookieSecure, false);
  assert.equal(loadConfig({ PUBLIC_URL: "https://crm.example.com" }).cookieSecure, true);
  assert.equal(loadConfig({ PUBLIC_URL: "https://crm.example.com", COOKIE_SECURE: "false" }).cookieSecure, false);
  assert.equal(loadConfig({ COOKIE_SECURE: "true" }).cookieSecure, true);
});
