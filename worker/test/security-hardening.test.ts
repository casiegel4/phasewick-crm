// Worker side of the security hardening: CUI mode refuses requests until its settings are in place, idle sign-out
// works through mini-fastify and the Durable Object SQL shim, and the sign-in page carries the notice.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { register } from "node:module";
import { loadConfig } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import { loadAiConfig } from "../../app/src/ai.js";
import { DEFAULT_CUI_NOTICE } from "../../app/src/hardening.js";
import { setup, login, activity, ADMIN } from "./helpers.js";

const hooks = `export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:workers") return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent("export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }") };
  return next(specifier, context);
}`;
register("data:text/javascript," + encodeURIComponent(hooks));

test("Worker config: CUI mode requires MFA, sets the idle window and notice, and never trusts a forwarded address", () => {
  const c = loadConfig({ CUI_MODE: "1", PUBLIC_URL: "https://crm.example.com" });
  assert.equal(c.cuiMode, true);
  assert.equal(c.requireMfa, true);
  assert.equal(c.sessionIdleMinutes, 15);
  assert.equal(c.loginNotice, DEFAULT_CUI_NOTICE);
  assert.equal(c.trustProxy, false);
  assert.equal(loadAiConfig({ AI_ENABLED: "1", CUI_MODE: "1" }).enabled, false);
});

test("a CUI Worker missing its encryption key answers 503 naming the setting, and never reaches the app", async () => {
  const mod: any = await import("../src/index.ts");
  let reached = false;
  const env: any = { CUI_MODE: "1", PUBLIC_URL: "https://crm.example.com", CRM_DO: { idFromName: () => { reached = true; return "x"; }, get: () => { reached = true; return {}; } } };
  const res: Response = await mod.default.fetch(new Request("https://crm.example.com/login"), env);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /MFA_ENCRYPTION_KEY is not set/);
  assert.equal(reached, false);
});

test("a CUI Worker with its key in place passes requests through", async () => {
  const mod: any = await import("../src/index.ts");
  let reached = false;
  const stub = { fetch: async () => { reached = true; return new Response("ok"); } };
  const env: any = { CUI_MODE: "1", PUBLIC_URL: "https://crm.example.com", MFA_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"), CRM_DO: { idFromName: (n: string) => n, get: () => stub } };
  const res: Response = await mod.default.fetch(new Request("https://crm.example.com/login"), env);
  assert.notEqual(res.status, 503);
  assert.equal(reached, true);
});

test("Worker: an idle session is signed out with code idle and logged", async () => {
  const { app, db } = await setup({ sessionIdleMinutes: 15 });
  const c = await login(app, ADMIN);
  assert.equal((await c.get("/api/auth/me")).json().idleMinutes, 15);
  db.prepare("UPDATE sessions SET last_seen_at = ?, created_at = ?").run(Date.now() - 16 * 60_000, Date.now() - 20 * 60_000);
  const res = await c.get("/api/auth/me");
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().code, "idle");
  assert.ok(activity(db).some(a => a.action === "logout" && /without activity/.test(a.summary)));
});

test("Worker: a background request does not keep a session alive; an active one does", async () => {
  const { app, db } = await setup({ sessionIdleMinutes: 15 });
  const c = await login(app, ADMIN);
  const old = Date.now() - 10 * 60_000;
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(old);
  await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": String(9 * 60_000) } });
  assert.equal((db.prepare("SELECT last_seen_at FROM sessions").get() as any).last_seen_at, old);
  await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": "500" } });
  assert.ok((db.prepare("SELECT last_seen_at FROM sessions").get() as any).last_seen_at > old);
});

test("Worker: keep-alive requests with a small X-Idle-Ms keep a typing session alive past the idle window", async () => {
  const { app, db } = await setup({ sessionIdleMinutes: 2 });
  const c = await login(app, ADMIN);
  for (let i = 0; i < 3; i++) {
    db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 90_000);
    const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": "500" } });
    assert.equal(res.statusCode, 200);
  }
  assert.equal((await c.get("/api/auth/me")).statusCode, 200, "session survived past the idle window via keep-alives");
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 3 * 60_000);
  const expired = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": String(3 * 60_000) } });
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.json().code, "idle");
});

test("Worker: with idle sign-out off, keep-alive-shaped requests never sign out and idleMinutes is 0", async () => {
  const { app, db } = await setup();
  const c = await login(app, ADMIN);
  for (let i = 0; i < 3; i++) {
    db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 90_000);
    const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": "500" } });
    assert.equal(res.statusCode, 200);
  }
  db.prepare("UPDATE sessions SET last_seen_at = ?").run(Date.now() - 3 * 60_000);
  const res = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { iqsig_sid: c.sid }, headers: { "x-idle-ms": String(3 * 60_000) } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().idleMinutes, 0);
});

test("Worker: the sign-in page shows the notice escaped, and nothing when unset", () => {
  const base = loadConfig({});
  const plain = renderPage("login.html", base);
  assert.doesNotMatch(plain, /auth-notice|\{\{LOGIN_NOTICE\}\}/);
  assert.match(renderPage("login.html", { ...base, loginNotice: "Use <only> if authorized." }), /<div class="auth-notice" role="note"><p>Use &lt;only&gt; if authorized\.<\/p><\/div>/);
});
