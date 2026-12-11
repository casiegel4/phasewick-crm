// IQ Sig layer (app/src/brands/iqsig): the shared page and bootstrap code only reach IQ Sig through the brand-layer
// interface, and IQ Sig gets its own sheets, shell and Dashboard.
// Mirror of app/test/iqsig-layer.test.ts for the Worker (the layer is registered by src/generated/brand-layers.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import "../src/generated/brand-layers.js";
import { brandIdFor, brandLayerFor, registeredBrandLayers } from "../../app/src/brand-layer.js";
import { IQSIG_APP_SCRIPTS, IQSIG_APP_STYLES, IQSIG_AUTH_STYLES } from "../../app/src/brands/iqsig/ui.js";
import { IQSIG_PROPOSAL_TEMPLATE_ID } from "../../app/src/brands/iqsig/proposal-template.js";
import { ADMIN, login, setup } from "./helpers.js";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
const IQSIG_PUBLIC = path.join(APP, "src", "brands", "iqsig", "public");
const iqsigVars = { APP_NAME: "Phasewick", CHAT_HOME_ENABLED: "1", AI_ASSISTANT_ENABLED: "1", ROADMAP_FLOW_ENABLED: "1" };
const IQ_FILES = [...IQSIG_APP_STYLES, ...IQSIG_APP_SCRIPTS];

test("brand registry: the IQ Sig layer is the only layer and every config maps to it", () => {
  assert.deepEqual(registeredBrandLayers().map(l => l.id), ["iqsig"]);
  assert.equal(brandIdFor(loadConfig(iqsigVars)), "iqsig");
  assert.equal(brandIdFor(loadConfig({})), "iqsig");
  assert.equal(brandLayerFor(loadConfig(iqsigVars))?.productName, "Phasewick");
});

test("every IQ Sig UI file lives in the IQ Sig layer, not in the shared public folder", () => {
  for (const f of [...IQ_FILES, ...IQSIG_AUTH_STYLES]) {
    assert.ok(fs.existsSync(path.join(IQSIG_PUBLIC, f)), `${f} in brands/iqsig/public`);
    assert.ok(!fs.existsSync(path.join(APP, "public", f)), `${f} not in app/public`);
  }
});

test("iqsig index page loads the IQ Sig sheets after the shared ones and its scripts before first-run.js, each versioned", () => {
  const html = renderPage("index.html", loadConfig(iqsigVars));
  let last = html.indexOf('<link rel="stylesheet" href="/styles.css');
  assert.ok(last > 0);
  for (const f of IQSIG_APP_STYLES) {
    const at = html.indexOf(`<link rel="stylesheet" href="/${f}?v=`);
    assert.ok(at > last, `${f} after the shared sheets, in order`);
    last = at;
  }
  for (const f of IQSIG_APP_SCRIPTS) {
    const at = html.indexOf(`<script src="/${f}?v=`);
    assert.ok(at > html.indexOf("/client.js") && at < html.indexOf("/first-run.js"), `${f} between client.js and first-run.js`);
  }
  assert.match(html, /<body[^>]*class="[^"]*\biq-app\b/, "the IQ Sig look is on");
  assert.doesNotMatch(html, /chat-home/);
});

test("iqsig sign-in and signed-out pages load the IQ Sig auth sheets, not the app shell scripts", () => {
  for (const page of ["login.html", "logout.html"] as const) {
    const html = renderPage(page, loadConfig(iqsigVars));
    for (const f of IQSIG_AUTH_STYLES) assert.match(html, new RegExp(`href="/${f.replace(".", "\\.")}\\?v=[0-9a-f]+"`), `${page}: ${f}`);
    for (const f of IQSIG_APP_SCRIPTS) assert.ok(!html.includes(f), `${page}: no ${f}`);
  }
});

test("bootstrap: IQ Sig adds its UI id and preferred outline", async () => {
  const iq = await setup();
  const a = (await (await login(iq.app, ADMIN)).get("/api/bootstrap")).json();
  assert.equal(a.brandUi, "iqsig");
  assert.equal(a.preferredProposalTemplateId, IQSIG_PROPOSAL_TEMPLATE_ID);
});

test("the Worker serves each IQ Sig UI file from the IQ Sig layer", async () => {
  const { app } = await setup();
  for (const f of IQ_FILES) {
    const res = await app.inject({ method: "GET", url: "/" + f });
    assert.equal(res.statusCode, 200, f);
    assert.equal(res.body, fs.readFileSync(path.join(IQSIG_PUBLIC, f), "utf8"), f);
  }
});

test("iq-dashboard.js replaces the shared Dashboard view and draws it from the real dashboard data", async () => {
  const { app } = await setup({ demoMode: true });
  const c = await login(app, ADMIN);
  const dash = (await c.get("/api/dashboard")).json();
  const shared = { title: "Dashboard", render() { throw new Error("shared view must not run"); } };
  const A: any = {
    views: { dashboard: shared }, TODAY: "2026-12-11", user: { id: 1, name: "Ada Admin" }, db: {},
    esc: (s: unknown) => String(s ?? "").replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`), icon: () => "",
    fmtNum: (n: number) => String(n), fmtMoney: (n: number) => `$${n}`, fmtLong: (s: string) => s, fmtDate: (s: string) => s,
    plural: (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`, can: () => true, get: () => null, member: () => ({ name: "Someone" }),
    route: () => "dashboard", render() {}, demoMode: () => true, valueLabel: () => "Value",
    api: async (method: string, url: string) => { assert.equal(`${method} ${url}`, "GET /api/dashboard"); return dash; }
  };
  const store = new Map<string, string>();
  const ctx = vm.createContext({ window: { App: A }, document: { querySelector: () => null }, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }, Date, Math, Number, String, Array, Object, JSON, Set, Map, console });
  vm.runInContext(fs.readFileSync(path.join(IQSIG_PUBLIC, "iq-dashboard.js"), "utf8"), ctx);
  assert.notEqual(A.views.dashboard, shared);
  assert.equal(A.views.dashboard.title, "Dashboard");
  const el = { innerHTML: "", querySelector: () => null };
  await A.views.dashboard.render(el);
  for (const cls of ["iq-dash", "iq-hero", "iq-kpis", "iq-board", "iq-card"]) assert.ok(el.innerHTML.includes(`class="${cls}`), cls);
  assert.ok(!el.innerHTML.includes("kpi-strip"), "not the shared layout");
  assert.ok(el.innerHTML.includes("Ada"), "greets the signed-in user");
});
