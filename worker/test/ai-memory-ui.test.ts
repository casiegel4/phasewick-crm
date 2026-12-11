// Worker twin of app/test/ai-memory-ui.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { renderPage } from "../src/pages.js";
import { ASSETS } from "../src/generated/assets.js";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiDeps } from "../../app/src/ai.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const readPublic = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const KEY = "test-key-not-real";
const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 80, output_tokens: 40 }
});

async function rig(o: { aiMemoryEnabled?: boolean; chatHomeEnabled?: boolean; extractReply?: string } = {}) {
  const fetch = (async (_url: any, init: any = {}) => {
    const body = JSON.parse(init.body);
    if (body.system && String(body.system).includes("Extract at most 3 durable")) {
      return modelSays(o.extractReply ?? JSON.stringify({
        memories: [{ text: "Prefers concise bullet answers", kind: "preference" }]
      }));
    }
    return modelSays("Chat answer.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: loadAiConfig({}),
    apiKey: () => KEY,
    fetch,
    now: () => FIXED_MS
  };
  const { app, db } = await setup({
    aiMemoryEnabled: o.aiMemoryEnabled ?? true,
    aiMemoryAutoExtract: false,
    chatHomeEnabled: o.chatHomeEnabled ?? true,
    aiAssistantEnabled: true
  }, undefined, { ai: deps });
  const admin = await login(app, ADMIN);
  return { app, db, admin };
}

test("Worker renderPage: flag off has no ai-memory.js", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  assert.ok(!off.includes("ai-memory.js"));
  assert.equal(off, renderPage("index.html", { ...base, aiMemoryEnabled: false }));
});

test("Worker renderPage: flag on injects ai-memory.js; stripping restores flag-off", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const on = renderPage("index.html", { ...base, aiMemoryEnabled: true });
  assert.match(on, /ai-memory\.js\?v=[0-9a-f]+/);
  const stripped = on.replace(/\n {2}<script src="\/ai-memory\.js\?v=[0-9a-f]*"><\/script>/, "");
  assert.equal(stripped, off);
});

test("Worker: ASSETS embeds ai-memory.js matching app/public", () => {
  const bytes = readPublic("ai-memory.js");
  const asset = ASSETS["/ai-memory.js"];
  assert.ok(asset, "/ai-memory.js in ASSETS");
  assert.equal(asset.text, bytes);
});

test("Worker: authenticated bootstrap/home gate aiMemory + script", async () => {
  const off = await setup({ aiMemoryEnabled: false });
  const a = await login(off.app, ADMIN);
  assert.ok(!(await a.get("/")).body.includes("ai-memory.js"));
  assert.ok(!("aiMemory" in (await a.get("/api/bootstrap")).json()));

  const on = await setup({ aiMemoryEnabled: true });
  const b = await login(on.app, ADMIN);
  assert.match((await b.get("/")).body as string, /ai-memory\.js/);
  assert.equal((await b.get("/api/bootstrap")).json().aiMemory, true);
});

test("Worker: ai-memory.js uses textContent; chat-home Remember gates on aiMemory", () => {
  const mem = readPublic("ai-memory.js");
  execFileSync(process.execPath, ["--check", fileURLToPath(new URL("ai-memory.js", PUBLIC))]);
  assert.match(mem, /\.textContent\s*=/);
  assert.doesNotMatch(mem, /innerHTML\s*=\s*[^;]*\$\{\s*(?:m\.text|text|memory)\b/);
  const chat = readPublic("chat-home.js");
  assert.match(chat, /ch-answer-remember/);
  assert.match(chat, /A\.db\.aiMemory/);
});

test("Worker: hostile memory round-trip; remember returns added", async () => {
  const { admin } = await rig();
  const hostile = '<img src=x onerror=alert(1)>';
  const created = await admin.send("POST", "/api/me/memories", { text: hostile });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().memory.text, hostile);
  const chat = await admin.send("POST", "/api/chats", { question: "Hello?" });
  assert.equal(chat.statusCode, 201);
  const rem = await admin.send("POST", `/api/chats/${chat.json().chat.id}/remember`, {});
  assert.equal(rem.statusCode, 200, rem.body);
  assert.equal(typeof rem.json().added, "number");
  assert.ok(rem.json().added >= 1);
});

test("Worker: Member/Viewer 403 on memory list", async () => {
  const { app, db } = await rig();
  for (const role of ["Member", "Viewer"] as const) {
    const email = `w-${role.toLowerCase()}-ui@example.com`;
    await addUser(db, email, role);
    const c = await login(app, email);
    assert.equal((await c.get("/api/me/memories")).statusCode, 403, role);
  }
});
