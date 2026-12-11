// FOR-28 Batch 1 (UX audit G1-G13), Worker side: the same page rendering, bootstrap, What's new and AI-off behavior
// through the Worker's own renderPage / mini-fastify app and embedded assets. Mirrors app/test/ux-batch1.test.ts
// (the browser-only checks on app/public live there).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { renderPage } from "../src/pages.js";
import { loadWhatsNew } from "../src/whats-new.js";
import { ASSETS } from "../src/generated/assets.js";
import { AI_OFF_MESSAGE } from "../../app/src/ai.js";
import { ADMIN, login, setup } from "./helpers.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const SECRET_NAMES = /ANTHROPIC_API_KEY|MFA_ENCRYPTION_KEY|SAM_GOV_API_KEY|GOVWIN_[A-Z_]+|OIDC_[A-Z_*]+|OWNER_EMAIL|SEED_[A-Z_]+|ONEDRIVE_[A-Z_]+_KEY|docs\/[\w.-]+/;
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

test("G2: the Worker renders the one-line footer and the About and privacy text (no OneDrive sentence)", () => {
  const page = renderPage("index.html", { appName: "Acme <CRM>", demoMode: false, publicUrl: "" });
  assert.ok(page.includes(`<footer class="footer">Acme &lt;CRM&gt; · <button type="button" class="link-btn footer-about" data-action="about-privacy" aria-haspopup="dialog">About and privacy</button></footer>`));
  assert.ok(page.includes(`<template id="about-privacy-tpl"><p class="about-privacy-text">Acme &lt;CRM&gt; makes no outside calls`));
  assert.ok(page.includes("public notices from SAM.gov.</p></template>"));
  assert.ok(!page.includes("OneDrive"));
  assert.ok(!page.includes("{{"));
  const demo = renderPage("index.html", { appName: "Phasewick", demoMode: true, publicUrl: "" });
  assert.ok(demo.includes(`<footer class="footer">Phasewick · Phase 1, fictional data. <button`));
  assert.ok(demo.includes("sample-badge"));
  const live = renderPage("index.html", { appName: "Phasewick", demoMode: false, publicUrl: "" });
  assert.doesNotMatch(live, /sample-badge|fictional/);
});

const LEGACY_CHAT_COPY_JS = new Set(["/chat-home.js", "/account.js", "/integrations.js"]);
test("G3: the embedded public scripts never name a secret or a docs/ path (except chat-copy-gated #49 hints), and assets match app/public", () => {
  for (const [p, a] of Object.entries(ASSETS)) {
    if (!p.endsWith(".js") || !a.text) continue;
    const src = stripComments(a.text);
    const m = SECRET_NAMES.exec(src);
    if (LEGACY_CHAT_COPY_JS.has(p) && m) {
      assert.match(src, /A\.legacy\("chat-copy"\)|chatCopyOn|legacy\("chat-copy"\)/, `${p} names ${m[0]} without chat-copy gate`);
      continue;
    }
    assert.equal(m, null, `${p} names ${m && m[0]}`);
  }
  assert.equal(ASSETS["/core.js"].text, fs.readFileSync(PUBLIC + "core.js", "utf8"), "run npm run typecheck (build-assets) after editing app/public");
});

test("G3: bootstrap carries demoMode only in demo mode; AI off keeps its 503 with the plain wording", async () => {
  const { app: live } = await setup();
  const a = await login(live, ADMIN);
  assert.equal("demoMode" in (await a.get("/api/bootstrap")).json(), false);
  const res = await a.send("POST", "/api/ai/fill-notice", { text: "A fictional notice with enough words to pass the length check." });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error, AI_OFF_MESSAGE);
  const { app: demo } = await setup({ demoMode: true });
  assert.equal((await (await login(demo, ADMIN)).get("/api/bootstrap")).json().demoMode, true);
});

test("G3: What's new leaves the demoOnly 'working demo' note out unless DEMO_MODE=1", async () => {
  assert.ok(!loadWhatsNew().some(i => /working demo|fictional/i.test(i.text)));
  assert.ok(loadWhatsNew(undefined, { demo: true }).some(i => /working demo on fictional data/.test(i.text)));
  const json = JSON.stringify({ items: [{ date: "2026-01-02", text: "Plain note." }, { date: "2026-01-03", text: "Demo note.", demoOnly: true }] });
  assert.deepEqual(loadWhatsNew(json).map(i => i.text), ["Plain note."]);
  assert.deepEqual(loadWhatsNew(json, { demo: true }).map(i => i.text), ["Demo note.", "Plain note."]);
  const { app } = await setup();
  assert.ok(!(await (await login(app, ADMIN)).get("/api/whats-new")).json().items.some((i: any) => /working demo|fictional/i.test(i.text)));
  const { app: d } = await setup({ demoMode: true });
  assert.ok((await (await login(d, ADMIN)).get("/api/whats-new")).json().items.some((i: any) => /working demo/.test(i.text)));
});

test("G9: with Chat Home on, the Worker's sign-in and signed-out pages get the product look and keep the same markup", () => {
  const base = { appName: "Sample CRM", demoMode: false, publicUrl: "" };
  for (const page of ["login.html", "logout.html"] as const) {
    const on = renderPage(page, { ...base, chatHomeEnabled: true });
    const off = renderPage(page, { ...base, chatHomeEnabled: false });
    const body = (h: string) => h.slice(h.indexOf("<main")).replace(/\?v=[0-9a-f]+/g, "");
    assert.equal(body(on), body(off), page);
    assert.match(on, /<body class="chat-shell auth-shell">/);
    assert.match(on, /chat-home-dark\.css/);
    assert.match(on, /chat-home-theme\.js/);
    assert.doesNotMatch(on, /\/chat-home\.js|\/chat-home-md\.js|\/chat-home\.css|\/chat-home-pages\.css/);
    assert.doesNotMatch(off, /chat-shell|chat-home/);
  }
});
