// Time-context gap fill: Ask AI / proposal-draft system prompts get a Current date and time line;
// invalid AI_TIME_ZONE falls back to America/New_York; Chat Home stays byte-identical when unset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, login, setup } from "./helpers.js";
import { loadAiConfig, type AiDeps } from "../src/ai.js";
import { ASSISTANT_SYSTEM, buildAssistantSystem } from "../src/ai-assistant.js";
import { proposalDraftSystem, PROPOSAL_DRAFT_SYSTEM } from "../src/proposals.js";
import { buildChatSystem } from "../src/chat.js";
import { loadConfig } from "../src/config.js";
import { nowContextLine, resolveAiTimeZone } from "../src/time-context.js";

const KEY = "test-key-not-real";
const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z"); // Friday, December 4, 2026, 11:16 PM EST
const FIXED = new Date(FIXED_MS);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 40, output_tokens: 20 }
});

test("nowContextLine: fixed clock, weekday and America/New_York zone", () => {
  const line = nowContextLine(FIXED, "America/New_York");
  assert.equal(line, "Current date and time: Friday, December 4, 2026, 11:16 PM EST (America/New_York)");
});

test("resolveAiTimeZone: invalid falls back to America/New_York; loadConfig uses fallback", () => {
  assert.equal(resolveAiTimeZone("Not/AZone"), "America/New_York");
  assert.equal(resolveAiTimeZone(""), "America/New_York");
  assert.equal(loadConfig({ AI_TIME_ZONE: "Totally/Invalid" }).aiTimeZone, "America/New_York");
  assert.equal(loadConfig({}).aiTimeZone, "America/New_York");
});

test("buildChatSystem is byte-identical when AI_TIME_ZONE is unset vs explicit America/New_York", () => {
  assert.equal(buildChatSystem(FIXED), buildChatSystem(FIXED, "America/New_York"));
  assert.equal(buildChatSystem(FIXED), buildChatSystem(FIXED, undefined));
});

test("Ask AI system prompt includes the time line with fixed now", async () => {
  const sent: any[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push(JSON.parse(init.body));
    return modelSays("ok");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({}), apiKey: () => KEY, fetch, now: () => FIXED_MS };
  const { app } = await setup({ aiAssistantEnabled: true }, { ai: deps });
  const admin = await login(app, ADMIN);
  const res = await admin.send("POST", "/api/ai/ask", { question: "What is open?" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(sent.length, 1);
  const system = String(sent[0].system);
  assert.ok(system.startsWith(ASSISTANT_SYSTEM + "\n"));
  assert.match(system, /Current date and time: Friday, December 4, 2026, 11:16 PM EST \(America\/New_York\)/);
  assert.equal(system, buildAssistantSystem(FIXED));
});

test("proposal-draft system prompt includes the time line with fixed now", async () => {
  const sent: any[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push(JSON.parse(init.body));
    return modelSays("Draft body.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({}), apiKey: () => KEY, fetch, now: () => FIXED_MS };
  const { app } = await setup({}, { ai: deps });
  const admin = await login(app, ADMIN);
  const pursuit = (await admin.send("POST", "/api/pursuits", { title: "Time Context Pursuit" })).json();
  const sec = (await admin.send("POST", `/api/pursuits/${pursuit.id}/proposals`, {
    kind: "RFI response", title: "Section A"
  })).json();
  const res = await admin.send("POST", `/api/pursuits/${pursuit.id}/proposals/${sec.id}/ai-draft`, {});
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(sent.length, 1);
  const system = String(sent[0].system);
  assert.ok(system.startsWith(PROPOSAL_DRAFT_SYSTEM + "\n"));
  assert.match(system, /Current date and time: Friday, December 4, 2026, 11:16 PM EST \(America\/New_York\)/);
  assert.equal(system, proposalDraftSystem(FIXED));
});

test("invalid AI_TIME_ZONE on Ask AI falls back in the system prompt line", async () => {
  const sent: any[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push(JSON.parse(init.body));
    return modelSays("ok");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({}), apiKey: () => KEY, fetch, now: () => FIXED_MS };
  const { app } = await setup(
    { aiAssistantEnabled: true, aiTimeZone: "Definitely/Not_Real" },
    { ai: deps }
  );
  const admin = await login(app, ADMIN);
  assert.equal((await admin.send("POST", "/api/ai/ask", { question: "Hello?" })).statusCode, 200);
  assert.match(String(sent[0].system), /\(America\/New_York\)/);
});
