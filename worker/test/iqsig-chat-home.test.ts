// iqsig turns on Chat Home + Ask AI, keeps Phasewick branding (APP_NAME "Phasewick") and every IQ Sig feature flag.
// Mirrored in worker/test/iqsig-chat-home.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { loadAiConfig } from "../../app/src/ai.js";
import { renderPage } from "../src/pages.js";
import { ADMIN, login, setup } from "./helpers.js";

const parseJsonc = (raw: string): any => {
  const stripped = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*/g, m => (m.startsWith("//") ? "" : m));
  return JSON.parse(stripped);
};
const rawWrangler = (name: string) => {
  const local = new URL("../" + name, import.meta.url);
  const fromApp = new URL("../../worker/" + name, import.meta.url);
  return fs.readFileSync(fileURLToPath(fs.existsSync(fileURLToPath(local)) ? local : fromApp), "utf8");
};
const wrangler = (name: string) => parseJsonc(rawWrangler(name));
const iqsig = wrangler("wrangler.jsonc").vars as Record<string, string>;
const AI_VARS = ["AI_ENABLED", "AI_ASSISTANT_ENABLED", "CHAT_HOME_ENABLED", "AI_DAILY_CAP", "AI_MAX_TOKENS"];
const pageOf = (vars: Record<string, string>) => {
  const c = loadConfig(vars);
  return { appName: c.appName, demoMode: c.demoMode, publicUrl: c.publicUrl, sampleNotices: c.sampleNotices, 
    aiAssistantEnabled: c.aiAssistantEnabled, roadmapFlowEnabled: c.roadmapFlowEnabled, welcomeEmailEnabled: c.welcomeEmailEnabled, chatHomeEnabled: c.chatHomeEnabled };
};

test("wrangler.jsonc (iqsig) sets the five AI/chat vars, and never holds a key", () => {
  assert.deepEqual(AI_VARS.map(k => iqsig[k]), ["1", "1", "1", "150", "1024"]);
  const raw = rawWrangler("wrangler.jsonc");
  assert.doesNotMatch(raw, /sk-ant|"ANTHROPIC_API_KEY"\s*:/);
  assert.equal(wrangler("wrangler.jsonc").keep_vars, true);
});

test("iqsig keeps Phasewick branding and every existing IQ Sig flag", () => {
  assert.equal(iqsig.APP_NAME, "Phasewick");
  for (const k of ["CLIENTS_ENABLED", "CLIENT_FILES_ENABLED", "ROADMAP_FLOW_ENABLED", "LINKEDIN_IMPORT_ENABLED", "FORCE_PASSWORD_CHANGE_ON_CREATE"]) assert.equal(iqsig[k], "1", k);
  for (const k of ["WELCOME_EMAIL_ENABLED", "FINANCIALS_BY_CLIENT_ENABLED"]) assert.equal(iqsig[k], undefined, `${k} stays unset on iqsig`);
});

test("iqsig config: chat home, Ask AI and AI are on with their caps; Flow roadmap and clients stay on", () => {
  const c = loadConfig(iqsig);
  assert.equal(c.chatHomeEnabled, true);
  assert.equal(c.aiAssistantEnabled, true);
  assert.equal(c.roadmapFlowEnabled, true);
  assert.equal(c.clientsEnabled, true);
  const ai = loadAiConfig(iqsig);
  assert.equal(ai.enabled, true);
  assert.equal(ai.dailyCap, 150);
  assert.equal(ai.maxTokens, 1024);
});

test("iqsig page: chat shell on with the Phasewick wordmark and mark, and the Flow script still present", () => {
  const html = renderPage("index.html", pageOf(iqsig));
  assert.match(html, /<body class="chat-shell">/);
  assert.match(html, /<script src="\/chat-home\.js\?v=[0-9a-f]+"><\/script>\n<\/body>/);
  assert.match(html, /<link rel="stylesheet" href="\/chat-home\.css\?v=[0-9a-f]+">/);
  assert.ok(html.includes("/ai-assistant.js"));
  assert.ok(html.includes("/roadmap-flow.js"));
  assert.match(html, /<meta name="application-name" content="Phasewick">/);
  assert.ok(html.includes("/brand/phasewick-mark.svg"));
});

test("an iqsig-config app serves the chat shell and bootstrap.chatHome; IQ Sig bootstrap data is the same as with chat home off", async () => {
  const flags = { chatHomeEnabled: true, aiAssistantEnabled: true, roadmapFlowEnabled: true, clientsEnabled: true, clientFilesEnabled: true };
  const on = await setup(flags);
  const off = await setup({ ...flags, chatHomeEnabled: false, aiAssistantEnabled: false });
  const a = await login(on.app, ADMIN);
  const b = await login(off.app, ADMIN);
  const bootOn = (await a.get("/api/bootstrap")).json();
  const bootOff = (await b.get("/api/bootstrap")).json();
  assert.equal(bootOn.chatHome, true);
  assert.equal(bootOn.roadmapFlow, true);
  assert.equal(bootOff.chatHome, undefined);
  for (const k of ["pursuits", "partners", "contacts", "followups"]) assert.equal(bootOn[k].length, bootOff[k].length, k);
  const home = (await a.get("/")).body as string;
  assert.match(home, /<body class="chat-shell">/);
  assert.ok(home.includes("/brand/phasewick-mark.svg"));
});
