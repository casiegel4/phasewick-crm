// IQ Sig layer (app/src/brands/iqsig): the shared page and bootstrap code only reach IQ Sig through the brand-layer
// interface, and IQ Sig gets its own sheets and shell.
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
import { ADMIN, login, setup } from "./helpers.js";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
const IQSIG_PUBLIC = path.join(APP, "src", "brands", "iqsig", "public");
const iqsigVars = { APP_NAME: "Phasewick", AI_ASSISTANT_ENABLED: "1", ROADMAP_FLOW_ENABLED: "1" };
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

test("bootstrap: IQ Sig adds its UI id", async () => {
  const iq = await setup();
  const a = (await (await login(iq.app, ADMIN)).get("/api/bootstrap")).json();
  assert.equal(a.brandUi, "iqsig");
  assert.equal(a.preferredProposalTemplateId, undefined, "no AI draft dialog to preselect an outline in");
});

test("the Worker serves each IQ Sig UI file from the IQ Sig layer", async () => {
  const { app } = await setup();
  for (const f of IQ_FILES) {
    const res = await app.inject({ method: "GET", url: "/" + f });
    assert.equal(res.statusCode, 200, f);
    assert.equal(res.body, fs.readFileSync(path.join(IQSIG_PUBLIC, f), "utf8"), f);
  }
});

test("Home greets the person and hands over to their dashboards; its number cards, week board, funnel and lists draw from the records and the real dashboard data, all escaped", async () => {
  const { app } = await setup({ demoMode: true });
  const c = await login(app, ADMIN);
  const dash = (await c.get("/api/dashboard")).json();
  dash.bestMatches = [{ id: "p1", title: "<img src=x>", agency: "Dept", stage: "Capture", score: { total: 88 } }];
  const DAY = 864e5, TODAY = "2026-12-11", ms = (s: string) => Date.parse(`${s}T00:00:00Z`);
  const plus = (n: number) => new Date(ms(TODAY) + n * DAY).toISOString().slice(0, 10);
  const pursuit = (id: string, n: number, over: Record<string, unknown> = {}) => ({ id, title: `Bid ${id} <b>`, stage: "Capture", due: plus(n), ...over });
  const mounted: unknown[] = [];
  const A: any = {
    views: {}, TODAY, user: { id: 1, name: "Ada Admin" }, RESPONDED: ["Submitted", "Pending Award"],
    db: { pursuits: [pursuit("a", 0), pursuit("b", 8), ...[15, 16, 17, 18, 19].map(n => pursuit(`w${n}`, n)), pursuit("late", -3), pursuit("far", 60), pursuit("sent", 5, { stage: "Submitted" })] },
    esc: (s: unknown) => String(s ?? "").replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`), icon: () => "",
    fmtNum: (n: number) => String(n), fmtMoney: (n: number) => `$${n}`, fmtLong: (s: string) => s, fmtDate: (s: string) => s, isISO: () => true, isOpen: () => true,
    daysFrom: (s: string) => Math.round((ms(s) - ms(TODAY)) / DAY), addDays: (_s: string, n: number) => plus(n),
    can: () => true, route: () => "home", valueLabel: () => "TCV",
    dashboards: { mount: (at: unknown) => { mounted.push(at); } }
  };
  const ctx = vm.createContext({ window: { App: A }, document: { querySelector: () => null }, Date, Math, Number, String, Array, Object, JSON, Set, Map, console });
  vm.runInContext(fs.readFileSync(path.join(APP, "public", "ui-kit.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(APP, "public", "home.js"), "utf8"), ctx);
  const parts: Record<string, any> = {};
  const el = { innerHTML: "", isConnected: true, querySelector: (sel: string) => (parts[sel] ??= { innerHTML: "", textContent: "" }) };
  await A.views.home.render(el);
  assert.ok(el.innerHTML.includes("Ada"), "greets the signed-in user");
  assert.deepEqual(mounted, [parts["#home-dash"]], "the dashboards go in their own block under the greeting");
  const P = A.homeParts, weeks = P.weekBoard(), kpis = P.kpiStrip(dash), funnel = P.stageTable(dash.pipelineByStage), best = P.bestList(dash.bestMatches);
  assert.match(weeks, /This week<span class="home-week-n">1</);
  assert.match(weeks, /Next week<span class="home-week-n">1</);
  assert.match(weeks, /home-week-n">5<[\s\S]*?>1 more</, "a busy week shows four and says how many more");
  assert.doesNotMatch(weeks, /Bid (late|far|sent)/, "late, far-off and already submitted ones are not upcoming deadlines");
  assert.equal((kpis.match(/class="home-kpi( is-late)?"/g) || []).length, 6);
  assert.match(kpis, /Open pursuits<\/span><span class="home-kpi-v">\d+</);
  assert.match(funnel, /<th scope="row">Total<\/th>/);
  assert.match(best, />88<[\s\S]*?&#60;img src=x&#62;/);
  const all = el.innerHTML + weeks + kpis + funnel + best + P.fyBars(dash.tcvByFy) + P.activityList(dash.recentActivity.items);
  assert.doesNotMatch(all, /<img|<b>|NaN|undefined/);
});
