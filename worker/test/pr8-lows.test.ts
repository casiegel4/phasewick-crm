import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const client = fs.readFileSync(path.join(PUBLIC, "client.js"), "utf8");

test("renderPage replaces placeholders in a single pass: an app name that looks like a placeholder is not expanded again", async () => {
  const { app } = await setup({ appName: "{{PUBLIC_URL}}", publicUrl: "https://crm.example.test" });
  const page = (await app.inject({ method: "GET", url: "/login" })).body;
  assert.ok(page.includes("<title>Sign in · {{PUBLIC_URL}}</title>"), "the name stays literal in the title");
  assert.ok(!page.includes("<title>Sign in · https://crm.example.test"), "no second expansion");
  const { app: app2 } = await setup({ appName: "A {{DEMO_FOOTER}} {{APP_NAME}} B", demoMode: true });
  const page2 = (await app2.inject({ method: "GET", url: "/login" })).body;
  assert.ok(page2.includes("<title>Sign in · A {{DEMO_FOOTER}} {{APP_NAME}} B</title>"));
  assert.equal((page2.match(/demo-footer/g) || []).length, 1, "only the template's own placeholder expands");
});

test("sample-data badge, foot-note and login note render only in demo mode (DEMO_MODE=1), with identical markup to before; DEMO_MODE unset or 0 hides them", async () => {
  // FOR-28 G3: demo wording shows only when config.demoMode is true.
  const { app: demo } = await setup({ demoMode: true });
  const demoAdmin = await login(demo, ADMIN);
  const demoHome = (await demoAdmin.get("/")).body;
  assert.match(demoHome, /<span class="sample-badge" title="Every name, agency, partner and number here is made up"><span class="sb-text">Sample<span class="sb-more"> data<\/span><\/span><\/span>/);
  assert.match(demoHome, /<p class="foot-note"><span class="sample-badge" title="Every name, agency, partner and number here is made up">Sample data<\/span> Phase 1 runs on fictional data only\. Do not enter real records\.<\/p>/);
  const demoLogin = (await demo.inject({ method: "GET", url: "/login" })).body;
  assert.match(demoLogin, /<p class="small muted"><span class="sample-badge">Sample data<\/span> Phase 1 uses fictional data only\.<\/p>/);
  assert.ok(!demoHome.includes("{{"), "no unfilled placeholders");
  assert.ok(!demoLogin.includes("{{"), "no unfilled placeholders");

  for (const overrides of [{}, { sampleNotices: false }]) {
    const { app: live } = await setup(overrides);
    const liveAdmin = await login(live, ADMIN);
    const liveHome = (await liveAdmin.get("/")).body;
    assert.doesNotMatch(liveHome, /sample-badge/);
    assert.doesNotMatch(liveHome, /Phase 1 runs on fictional data only/);
    const liveLogin = (await live.inject({ method: "GET", url: "/login" })).body;
    assert.doesNotMatch(liveLogin, /sample-badge/);
    assert.doesNotMatch(liveLogin, /Phase 1 uses fictional data only/);
    assert.ok(!liveHome.includes("{{") && !liveLogin.includes("{{"), "no unfilled placeholders");
  }
});

test("CSRF 403s carry code \"csrf\"; permission denials carry code \"forbidden\"", async () => {
  const { app, db } = await setup();
  await addUser(db, "editor@example.com", "Editor");
  const admin = await login(app, ADMIN), editor = await login(app, "editor@example.com");
  const noToken = await app.inject({ method: "POST", url: "/api/permissions/reset", cookies: { iqsig_sid: admin.sid } });
  assert.equal(noToken.statusCode, 403);
  assert.equal(noToken.json().code, "csrf");
  const denied = await editor.send("PUT", "/api/permissions", { overrides: {} });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, "forbidden");
});

function permSaveError(err: unknown): string {
  const m = /  function permSaveError\(err\) \{[\s\S]*?\n  \}\n/.exec(client);
  assert.ok(m, "permSaveError found");
  return vm.runInNewContext(`(${m![0].replace("function permSaveError", "function")})`)(err);
}

test("permissions save: 'Only Admins' only for a real permission denial; other 403s get a generic message", () => {
  assert.equal(permSaveError(Object.assign(new Error("Only Admins can manage users."), { status: 403, data: { error: "x", code: "forbidden" } })), "Only Admins can change permissions.");
  const csrf = permSaveError(Object.assign(new Error("Your session form token is missing or expired."), { status: 403, data: { error: "x", code: "csrf" } }));
  assert.equal(csrf, "Could not save. Reload the page and try again.");
  assert.equal(permSaveError(Object.assign(new Error("odd"), { status: 403 })), "Could not save. Reload the page and try again.");
  assert.equal(permSaveError(Object.assign(new Error("Unknown capability."), { status: 400 })), "Unknown capability.");
  assert.equal(permSaveError(null), "Could not save permissions. Try again.");
});

test("after a permissions save or reset the client re-reads /api/auth/me and redraws Quick Create", () => {
  const load = /  async function loadMe\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(load, /A\.api\("GET", "\/api\/auth\/me"\)/);
  assert.match(load, /A\.caps = me\.capabilities \|\| \{\}/);
  const boot = /  async function boot\(\) \{([\s\S]*?)\n  \}\n/.exec(client)?.[1] ?? "";
  assert.match(boot, /await loadMe\(\);/, "boot uses the same call");
  const run = /const run = async \(method, url, body\) => \{([\s\S]*?)\n      \};/.exec(client)?.[1] ?? "";
  assert.match(run, /const next = await A\.api\(method, url, body\);\s+[^\n]*\n\s+try \{ await loadMe\(\); renderQuickCreate\(\); \}/);
  assert.match(run, /const text = permSaveError\(err\);/);
  // both Save and Reset go through run(), so both refresh the capabilities
  assert.match(client, /run\("PUT", "\/api\/permissions"/);
  assert.match(client, /run\("POST", "\/api\/permissions\/reset"\)/);
});

test("footer and form intros: the 'fictional data' claim shows only in demo mode (DEMO_MODE=1) and is dropped otherwise", async () => {
  // FOR-28 G3: bootstrap carries demoMode only when it is on, and every demo intro reads A.demoMode().
  const { app: demo } = await setup({ demoMode: true });
  const d = await login(demo, ADMIN);
  assert.ok((await d.get("/")).body.includes("<footer class=\"footer\">Phasewick · Phase 1, fictional data. <button"));
  assert.equal((await d.get("/api/bootstrap")).json().demoMode, true);
  for (const overrides of [{}, { sampleNotices: false }]) {
    const { app: live } = await setup(overrides);
    const l = await login(live, ADMIN);
    const home = (await l.get("/")).body;
    assert.ok(home.includes("<footer class=\"footer\">Phasewick · <button"));
    assert.doesNotMatch(home, /fictional data/);
    assert.equal("demoMode" in (await l.get("/api/bootstrap")).json(), false, "key absent when off");
  }
  const pub = (f: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../app/public", f), "utf8");
  for (const f of ["contracts.js", "respond.js", "followups.js"]) assert.match(pub(f), /intro: rec \|\| !A\.demoMode\(\) \? "" : "Use made-up details only\. This CRM holds fictional data in Phase 1\.",/, f);
  assert.match(pub("client.js"), /\$\{A\.demoMode\(\) \? " Use made-up details only\. This CRM holds fictional data in Phase 1\." : ""\}/);
  assert.doesNotMatch(pub("client.js"), /sampleNotices === false/);
});

test("sampleNotices: DEMO_MODE unset or \"1\" shows the notices, only exactly \"0\" hides them; demoMode itself is unchanged", () => {
  assert.equal(loadConfig({}).sampleNotices, true);
  assert.equal(loadConfig({ DEMO_MODE: "1" }).sampleNotices, true);
  assert.equal(loadConfig({ DEMO_MODE: "" }).sampleNotices, true);
  assert.equal(loadConfig({ DEMO_MODE: "0" }).sampleNotices, false);
  assert.equal(loadConfig({ DEMO_MODE: " 0 " }).sampleNotices, false);
  assert.equal(loadConfig({}).demoMode, false);
  assert.equal(loadConfig({ DEMO_MODE: "1" }).demoMode, true);
});
