// Worker twin of app/test/time-context.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, login, setup } from "./helpers.js";
import { loadAiConfig, type AiDeps } from "../../app/src/ai.js";
import { ASSISTANT_SYSTEM, buildAssistantSystem } from "../../app/src/ai-assistant.js";
import { proposalDraftSystem, PROPOSAL_DRAFT_SYSTEM } from "../../app/src/proposals.js";
import { buildChatSystem } from "../../app/src/chat.js";
import { loadConfig } from "../src/config.js";
import { nowContextLine, resolveAiTimeZone } from "../../app/src/time-context.js";

const KEY = "test-key-not-real";
const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z");
const FIXED = new Date(FIXED_MS);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 40, output_tokens: 20 }
});

test("Worker: nowContextLine fixed clock + weekday + zone", () => {
  assert.equal(
    nowContextLine(FIXED, "America/New_York"),
    "Current date and time: Friday, December 4, 2026, 11:16 PM EST (America/New_York)"
  );
});

test("Worker: invalid AI_TIME_ZONE falls back", () => {
  assert.equal(resolveAiTimeZone("Not/AZone"), "America/New_York");
  assert.equal(loadConfig({ AI_TIME_ZONE: "Totally/Invalid" }).aiTimeZone, "America/New_York");
});

test("Worker: buildChatSystem byte-identical for unset vs America/New_York", () => {
  assert.equal(buildChatSystem(FIXED), buildChatSystem(FIXED, "America/New_York"));
});

test("Worker: Ask AI system prompt includes time line with fixed now", async () => {
  const sent: any[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push(JSON.parse(init.body));
    return modelSays("ok");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({}), apiKey: () => KEY, fetch, now: () => FIXED_MS };
  const { app } = await setup({ aiAssistantEnabled: true }, undefined, { ai: deps });
  const admin = await login(app, ADMIN);
  assert.equal((await admin.send("POST", "/api/ai/ask", { question: "What is open?" })).statusCode, 200);
  const system = String(sent[0].system);
  assert.ok(system.startsWith(ASSISTANT_SYSTEM + "\n"));
  assert.match(system, /Current date and time: Friday, December 4, 2026, 11:16 PM EST \(America\/New_York\)/);
  assert.equal(system, buildAssistantSystem(FIXED));
});

test("Worker: proposal-draft system prompt includes time line with fixed now", async () => {
  const sent: any[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push(JSON.parse(init.body));
    return modelSays("Draft body.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({}), apiKey: () => KEY, fetch, now: () => FIXED_MS };
  const { app } = await setup({}, undefined, { ai: deps });
  const admin = await login(app, ADMIN);
  const pursuit = (await admin.send("POST", "/api/pursuits", { title: "Worker Time Context Pursuit" })).json();
  const sec = (await admin.send("POST", `/api/pursuits/${pursuit.id}/proposals`, {
    kind: "RFI response", title: "Section A"
  })).json();
  assert.equal((await admin.send("POST", `/api/pursuits/${pursuit.id}/proposals/${sec.id}/ai-draft`, {})).statusCode, 200);
  const system = String(sent[0].system);
  assert.ok(system.startsWith(PROPOSAL_DRAFT_SYSTEM + "\n"));
  assert.match(system, /Current date and time: Friday, December 4, 2026, 11:16 PM EST \(America\/New_York\)/);
  assert.equal(system, proposalDraftSystem(FIXED));
});

test("Worker: invalid AI_TIME_ZONE falls back in Ask AI system prompt", async () => {
  const sent: any[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push(JSON.parse(init.body));
    return modelSays("ok");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: loadAiConfig({}), apiKey: () => KEY, fetch, now: () => FIXED_MS };
  const { app } = await setup({ aiAssistantEnabled: true, aiTimeZone: "Definitely/Not_Real" }, undefined, { ai: deps });
  const admin = await login(app, ADMIN);
  assert.equal((await admin.send("POST", "/api/ai/ask", { question: "Hello?" })).statusCode, 200);
  assert.match(String(sent[0].system), /\(America\/New_York\)/);
});
