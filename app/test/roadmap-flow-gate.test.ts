// ROADMAP_FLOW_ENABLED injects the Flow script and exposes bootstrap.roadmapFlow so the Flow toggle appears.
// iqsig sets the var; a default/unflagged instance stays without either.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadConfig } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import { ADMIN, addUser, login, setup } from "./helpers.js";

const parseJsonc = (raw: string): any => {
  const stripped = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*/g, m => (m.startsWith("//") ? "" : m));
  return JSON.parse(stripped);
};

const wranglerUrl = (name: string) => {
  const local = new URL("../" + name, import.meta.url);
  const fromApp = new URL("../../worker/" + name, import.meta.url);
  return fs.existsSync(fileURLToPath(local)) ? local : fromApp;
};

const PUBLIC = new URL("../../app/public/", import.meta.url);
const readPublic = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");

const hashNorm = (s: string) => s.replace(/\?v=[0-9a-f]+/g, "?v=");

test("ROADMAP_FLOW_ENABLED defaults off and only turns on for 1/true/yes/on", () => {
  assert.equal(loadConfig({}).roadmapFlowEnabled, false);
  assert.equal(loadConfig({ ROADMAP_FLOW_ENABLED: "" }).roadmapFlowEnabled, false);
  assert.equal(loadConfig({ ROADMAP_FLOW_ENABLED: "0" }).roadmapFlowEnabled, false);
  assert.equal(loadConfig({ ROADMAP_FLOW_ENABLED: "1" }).roadmapFlowEnabled, true);
  assert.equal(loadConfig({ ROADMAP_FLOW_ENABLED: "true" }).roadmapFlowEnabled, true);
  assert.equal(loadConfig({ ROADMAP_FLOW_ENABLED: "yes" }).roadmapFlowEnabled, true);
  assert.equal(loadConfig({ ROADMAP_FLOW_ENABLED: "on" }).roadmapFlowEnabled, true);
});

test("wrangler: iqsig sets ROADMAP_FLOW_ENABLED=1 and keep_vars", () => {
  const iqsigRaw = fs.readFileSync(wranglerUrl("wrangler.jsonc"), "utf8");
  const iqsig = parseJsonc(iqsigRaw);
  assert.equal(iqsig.keep_vars, true);
  assert.equal(iqsig.vars?.ROADMAP_FLOW_ENABLED, "1");
});

test("renderPage injects /roadmap-flow.js only when roadmapFlowEnabled is on; flag off matches default HTML", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const offExplicit = renderPage("index.html", { ...base, roadmapFlowEnabled: false });
  assert.ok(!off.includes("roadmap-flow.js"));
  assert.equal(off, offExplicit, "explicit false is byte-identical to unset");
  const on = renderPage("index.html", { ...base, roadmapFlowEnabled: true });
  assert.match(on, /<script src="\/roadmap\.js\?v=[0-9a-f]+"><\/script>\n  <script src="\/roadmap-flow\.js\?v=[0-9a-f]+"><\/script>/);
  assert.ok(on.indexOf("/roadmap-flow.js") > on.indexOf("/roadmap.js"));
  assert.ok(on.indexOf("/roadmap-flow.js") < on.indexOf("/proposals.js"));
  assert.equal(on.replace(/\n  <script src="\/roadmap-flow\.js\?v=[0-9a-f]+"><\/script>/, ""), off);
  assert.ok(!renderPage("login.html", { ...base, roadmapFlowEnabled: true }).includes("roadmap-flow.js"));
  assert.ok(!renderPage("logout.html", { ...base, roadmapFlowEnabled: true }).includes("roadmap-flow.js"));
});

test("page flags include the Flow script when roadmapFlowEnabled is on; flag-off still omits it", () => {
  const flowPage = {
    appName: "Phasewick", demoMode: false, publicUrl: "https://iqsig.crmpicks.org",
    sampleNotices: false, aiAssistantEnabled: true, roadmapFlowEnabled: true
  };
  const html = renderPage("index.html", flowPage);
  assert.match(html, /<script src="\/roadmap\.js\?v=[0-9a-f]+"><\/script>\n  <script src="\/roadmap-flow\.js\?v=[0-9a-f]+"><\/script>/);
  assert.ok(html.indexOf("/roadmap-flow.js") > html.indexOf("/roadmap.js"));
  assert.match(html, /Phasewick/);
  assert.ok(!renderPage("login.html", flowPage).includes("roadmap-flow.js"));
  assert.ok(!renderPage("logout.html", flowPage).includes("roadmap-flow.js"));

  const flagOff = renderPage("index.html", { ...flowPage, roadmapFlowEnabled: false });
  assert.ok(!flagOff.includes("roadmap-flow.js"), "flag-off home still omits the Flow script");
  const withoutFlagKey = { ...flowPage, roadmapFlowEnabled: false };
  delete (withoutFlagKey as { roadmapFlowEnabled?: boolean }).roadmapFlowEnabled;
  assert.equal(flagOff, renderPage("index.html", withoutFlagKey));
});

test("authenticated home and bootstrap: flag off has no script and no roadmapFlow key; flag on has both", async () => {
  const off = await setup();
  const a = await login(off.app, ADMIN);
  const homeOff = (await a.get("/")).body as string;
  const bootOff = (await a.get("/api/bootstrap")).json();
  assert.equal((await a.get("/")).statusCode, 200);
  assert.ok(!homeOff.includes("roadmap-flow.js"));
  assert.equal(bootOff.roadmapFlow, undefined);

  const on = await setup({ roadmapFlowEnabled: true });
  const b = await login(on.app, ADMIN);
  const homeOn = (await b.get("/")).body as string;
  const bootOn = (await b.get("/api/bootstrap")).json();
  assert.match(homeOn, /<script src="\/roadmap-flow\.js\?v=[0-9a-f]+"><\/script>/);
  assert.equal(bootOn.roadmapFlow, true);
  assert.equal(hashNorm(homeOn).replace(/\n  <script src="\/roadmap-flow\.js\?v="><\/script>/, ""), hashNorm(homeOff));

  const flow = await setup({ roadmapFlowEnabled: true, aiAssistantEnabled: true, clientsEnabled: true });
  const c = await login(flow.app, ADMIN);
  const bootFlow = (await c.get("/api/bootstrap")).json();
  assert.equal(bootFlow.roadmapFlow, true);
  assert.match((await c.get("/")).body as string, /roadmap-flow\.js/);

  await addUser(flow.db, "viewer-flow@example.com", "Viewer");
  const v = await login(flow.app, "viewer-flow@example.com");
  const rm = (await v.get("/api/roadmap?scope=company")).json();
  assert.equal(rm.canEditCompany, false, "Viewer cannot write company roadmap");
  assert.equal((await v.send("POST", "/api/roadmap", {
    scope: "company", platform: "Probe Platform", cocom: "INDOPACOM",
    startDate: "2026-10-01", endDate: "2026-12-31"
  })).statusCode, 403);
  const count = Number((flow.db.prepare("SELECT COUNT(*) AS n FROM roadmap_items").get() as { n: number }).n);
  assert.equal(count, 0, "fresh database has no roadmap_items");

  const roadmapJs = (await c.get("/roadmap.js")).body as string;
  assert.ok(!roadmapJs.includes("SWATIS"), "served roadmap.js has no SWATIS placeholder");
  assert.match(roadmapJs, /Platform name/);
});

test("roadmap.js uses a generic platform placeholder; SWATIS is gone", () => {
  const roadmap = readPublic("roadmap.js");
  assert.ok(!roadmap.includes("SWATIS"));
  assert.match(roadmap, /placeholder:\s*"e\.g\. Platform name"/);
  assert.match(roadmap, /placeholder="Filter by platform"/);
});

function renderRoadmapPage(opts: { roadmapFlow?: boolean; moduleLoaded?: boolean; rmMode?: string }) {
  const el: any = {
    innerHTML: "",
    isConnected: true,
    addEventListener() {},
    querySelector() {
      return { isConnected: true, innerHTML: "", textContent: "", setAttribute() {}, addEventListener() {}, querySelector() { return { addEventListener() {} }; }, querySelectorAll() { return []; } };
    },
    querySelectorAll() { return []; }
  };
  const A: any = {
    prefs: { rmMode: opts.rmMode || "timeline" },
    savePrefs() {},
    db: opts.roadmapFlow ? { roadmapFlow: true, pursuits: [] } : { pursuits: [] },
    roadmapFlow: opts.moduleLoaded === false ? undefined : {
      renderFlow() { return "<div class='rmf-stub'></div>"; },
      mountFlow() { return () => {}; }
    },
    esc: (s: any) => String(s ?? ""),
    icon: (n: string) => n,
    unique: (arr: any[]) => arr,
    TODAY: "2026-12-02",
    plural: (n: number, w: string) => n + " " + w,
    ui: {
      readOnlyNote: () => "",
      filterChip: () => "",
      bindFilters() {},
      bindChips() {},
      empty: () => "empty",
      errorCard: (m: string) => m
    },
    api: async () => ({ items: [], canEditCompany: false, canEditMine: false }),
    views: {}
  };
  A.$ = (sel: string, root: any) => root.querySelector(sel);
  A.$$ = (sel: string, root: any) => Array.from(root.querySelectorAll(sel) || []);
  const ctx: any = { window: { App: A }, document: { addEventListener() {} }, URLSearchParams };
  ctx.globalThis = ctx;
  vm.runInNewContext(readPublic("roadmap.js"), ctx, { filename: "roadmap.js" });
  // render is async and calls load(); run it against the stub element.
  const view = ctx.window.App.views.roadmap;
  return { el, view, A };
}

test("Flow toggle appears when bootstrap.roadmapFlow is on; flag off stays on Timeline/Board", async () => {
  const flagOff = renderRoadmapPage({ roadmapFlow: false, moduleLoaded: false });
  await flagOff.view.render(flagOff.el);
  assert.ok(flagOff.el.innerHTML.includes('data-rm-mode="timeline"'));
  assert.ok(flagOff.el.innerHTML.includes('data-rm-mode="board"'));
  assert.ok(!flagOff.el.innerHTML.includes('data-rm-mode="flow"'), "flag off must not show the Flow toggle");
  assert.ok(!flagOff.el.innerHTML.includes("SWATIS"), "rendered roadmap HTML has no SWATIS placeholder");
  assert.match(flagOff.el.innerHTML, /placeholder="Filter by platform"/);

  const savedFlow = renderRoadmapPage({ roadmapFlow: false, moduleLoaded: true, rmMode: "flow" });
  await savedFlow.view.render(savedFlow.el);
  assert.ok(!savedFlow.el.innerHTML.includes('data-rm-mode="flow"'), "stale flow pref does not surface the toggle when the flag is off");
  assert.match(savedFlow.el.innerHTML, /data-rm-mode="timeline"[^>]*aria-pressed="true"/);

  const flagOn = renderRoadmapPage({ roadmapFlow: true, moduleLoaded: true });
  await flagOn.view.render(flagOn.el);
  assert.ok(flagOn.el.innerHTML.includes('data-rm-mode="flow"'), "flag on shows the Flow toggle");
  assert.ok(!flagOn.el.innerHTML.includes("SWATIS"));
});
