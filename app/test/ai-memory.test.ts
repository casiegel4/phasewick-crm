// Per-user AI memory (AI_MEMORY_ENABLED): routes, roles, CSRF, limits, settings, extraction, injection.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN, addUser, login, setup, type Client } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../src/ai.js";
import { buildChatSystem } from "../src/chat.js";
import { RESTORE_TABLES } from "../src/backup.js";

const KEY = "test-key-not-real";
const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z");
const FIXED = new Date(FIXED_MS);

/** Drain fire-and-forget memory_extract work kicked off after a Chat Home reply. */
async function waitExtract() {
  for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r));
}

interface Sent { body: any }
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 80, output_tokens: 40 }
});

async function rig(o: {
  aiMemoryEnabled?: boolean;
  aiMemoryAutoExtract?: boolean;
  chatHomeEnabled?: boolean;
  aiAssistantEnabled?: boolean;
  aiConfig?: Partial<AiConfig>;
  extractReply?: string;
  chatReply?: string;
  now?: () => number;
  waitUntil?: (p: Promise<unknown>) => void;
} = {}) {
  const sent: Sent[] = [];
  let extractN = 0;
  const fetch = (async (_url: any, init: any = {}) => {
    const body = JSON.parse(init.body);
    sent.push({ body });
    if (body.system && String(body.system).includes("Extract at most 3 durable")) {
      extractN++;
      return modelSays(o.extractReply ?? JSON.stringify({
        memories: [
          { text: "Prefers concise bullet answers", kind: "preference" },
          { text: "Works on cloud migration pursuits", kind: "fact" }
        ]
      }));
    }
    return modelSays(o.chatReply ?? "Chat answer.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: { ...loadAiConfig({}), ...o.aiConfig },
    apiKey: () => KEY,
    fetch,
    now: o.now ?? (() => FIXED_MS)
  };
  const { app, db } = await setup({
    aiMemoryEnabled: o.aiMemoryEnabled ?? true,
    aiMemoryAutoExtract: o.aiMemoryAutoExtract ?? true,
    chatHomeEnabled: o.chatHomeEnabled ?? true,
    aiAssistantEnabled: o.aiAssistantEnabled ?? true
  }, { ai: deps, waitUntil: o.waitUntil });
  const admin = await login(app, ADMIN);
  const as = async (role: "Editor" | "Manager" | "Member" | "Viewer", prefix = role.toLowerCase()) => {
    const email = `${prefix}@example.com`;
    const id = await addUser(db, email, role);
    const client = await login(app, email);
    return { id, email, client };
  };
  return { app, db, sent, admin, as, extractCalls: () => extractN };
}

test("migration 039 is additive only and creates memory + company profile columns", () => {
  const sql = fs.readFileSync(new URL("../migrations/039_ai_memory.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS ai_memories\b/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS ai_memory_settings\b/);
  assert.match(sql, /ALTER TABLE company_profile ADD COLUMN capabilities\b/);
  assert.match(sql, /past_performance|certifications|key_people|differentiators|voice_tone/);
});

test("flag off: memory routes 404; bootstrap and ai/status unchanged", async () => {
  const { admin } = await rig({ aiMemoryEnabled: false });
  assert.equal((await admin.get("/api/me/memories")).statusCode, 404);
  assert.equal((await admin.send("POST", "/api/me/memories", { text: "x" })).statusCode, 404);
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 404);
  const boot = (await admin.get("/api/bootstrap")).json();
  assert.equal("aiMemory" in boot, false);
  const status = (await admin.get("/api/ai/status")).json();
  assert.ok(Array.isArray(status.features));
  assert.equal(status.features.includes("memory_extract"), false);
});

test("CRUD round trip; newest first; other user PUT/DELETE → 404", async () => {
  const { admin, as } = await rig();
  const a = await as("Editor", "mem-a");
  const b = await as("Editor", "mem-b");

  const c1 = await a.client.send("POST", "/api/me/memories", { text: "Likes short answers", kind: "preference" });
  assert.equal(c1.statusCode, 201, c1.body);
  const id1 = c1.json().memory.id;
  await new Promise(r => setTimeout(r, 2));
  const c2 = await a.client.send("POST", "/api/me/memories", { text: "Focuses on civilian agencies", kind: "fact" });
  assert.equal(c2.statusCode, 201);
  const list = await a.client.get("/api/me/memories");
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().enabled, true);
  assert.equal(list.json().memories.length, 2);
  assert.equal(list.json().memories[0].text, "Focuses on civilian agencies");

  const put = await a.client.send("PUT", `/api/me/memories/${id1}`, { text: "Prefers short answers" });
  assert.equal(put.statusCode, 200);
  assert.equal(put.json().memory.text, "Prefers short answers");

  assert.equal((await b.client.send("PUT", `/api/me/memories/${id1}`, { text: "hijack" })).statusCode, 404);
  assert.equal((await b.client.send("DELETE", `/api/me/memories/${id1}`)).statusCode, 404);
  assert.deepEqual((await b.client.send("PUT", `/api/me/memories/${id1}`, { text: "hijack" })).json(), { error: "Not found." });

  assert.equal((await a.client.send("DELETE", `/api/me/memories/${id1}`)).statusCode, 200);
  assert.equal((await a.client.get("/api/me/memories")).json().memories.length, 1);
  assert.equal((await a.client.send("DELETE", "/api/me/memories")).statusCode, 200);
  assert.equal((await a.client.get("/api/me/memories")).json().memories.length, 0);
  void admin;
});

test("Viewer/Member get 403 on writes; signed-out 401; missing CSRF 403", async () => {
  const { app, as, admin } = await rig();
  for (const role of ["Viewer", "Member"] as const) {
    const u = await as(role, `deny-${role.toLowerCase()}`);
    assert.equal((await u.client.get("/api/me/memories")).statusCode, 403);
    assert.equal((await u.client.send("POST", "/api/me/memories", { text: "nope" })).statusCode, 403);
    assert.equal((await u.client.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 403);
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/me/memories" })).statusCode, 401);
  const created = await admin.send("POST", "/api/me/memories", { text: "csrf check memory" });
  assert.equal(created.statusCode, 201);
  const id = created.json().memory.id;
  const sid = admin.sid;
  const missing = await app.inject({
    method: "DELETE", url: `/api/me/memories/${id}`, cookies: { iqsig_sid: sid }
  });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().code, "csrf");
});

test("limits: 501 chars → 400; 201st memory → 409", async () => {
  const { admin, db } = await rig();
  assert.equal((await admin.send("POST", "/api/me/memories", { text: "x".repeat(501) })).statusCode, 400);
  const adminId = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as { id: number }).id;
  const ins = db.prepare(
    `INSERT INTO ai_memories (id, user_id, text, kind, source, created_at, updated_at)
     VALUES (?, ?, ?, 'fact', 'manual', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
  );
  for (let i = 0; i < 200; i++) ins.run(`memseed${i}`, adminId, `Seed memory ${i} for cap test`);
  const over = await admin.send("POST", "/api/me/memories", { text: "one more" });
  assert.equal(over.statusCode, 409);
});

test("secret-looking strings rejected on manual create and skipped on extraction", async () => {
  const { admin, db, extractCalls } = await rig({
    chatHomeEnabled: true,
    extractReply: JSON.stringify({
      memories: [
        { text: "ANTHROPIC_API_KEY=sk-ant-not-a-real-key-value", kind: "fact" },
        { text: "api_key: sk-abcdefghijklmnopqrstuvwxyz", kind: "fact" },
        { text: "Prefers short bullet answers", kind: "preference" }
      ]
    })
  });
  const secretPost = await admin.send("POST", "/api/me/memories", {
    text: "password: hunter2-not-real"
  });
  assert.equal(secretPost.statusCode, 400);
  assert.match(secretPost.json().error, /secret|password|API key/i);
  // Prose that only mentions the word is fine.
  assert.equal((await admin.send("POST", "/api/me/memories", {
    text: "Never ask teammates for their passwords"
  })).statusCode, 201);

  assert.equal((await admin.send("POST", "/api/chats", { question: "Remember my style?" })).statusCode, 201);
  await waitExtract();
  assert.ok(extractCalls() >= 1);
  const mems = (await admin.get("/api/me/memories")).json().memories.map((m: any) => m.text);
  assert.ok(mems.some((t: string) => /short bullet/i.test(t)));
  assert.equal(mems.some((t: string) => /ANTHROPIC_API_KEY|api_key:|sk-ant-/i.test(t)), false);
  assert.ok((db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE feature = 'memory_extract' AND status = 'ok'").get() as any).n >= 1);
});

test("memory-settings off stops injection and extraction", async () => {
  const { admin, sent, extractCalls } = await rig({ chatHomeEnabled: true });
  assert.equal((await admin.send("POST", "/api/me/memories", {
    text: "Prefers cloud migration work for civilian agencies", kind: "preference"
  })).statusCode, 201);
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 200);

  sent.length = 0;
  const beforeExtract = extractCalls();
  const chat = await admin.send("POST", "/api/chats", { question: "What about cloud migration?" });
  assert.equal(chat.statusCode, 201, chat.body);
  await waitExtract();
  assert.equal(extractCalls(), beforeExtract, "no extraction when memory settings off");
  const system = String(sent[0].body.system);
  assert.doesNotMatch(system, /user_memory/);
  assert.equal(system, buildChatSystem(FIXED));
});

test("remember returns 409 when memory-settings are off", async () => {
  const { admin } = await rig({ aiMemoryAutoExtract: false });
  const chat = await admin.send("POST", "/api/chats", { question: "Hello remember?" });
  assert.equal(chat.statusCode, 201);
  const chatId = chat.json().chat.id;
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 200);
  const rem = await admin.send("POST", `/api/chats/${chatId}/remember`, { text: "Should not store" });
  assert.equal(rem.statusCode, 409);
  assert.match(rem.json().error, /turned off/i);
  assert.equal((await admin.get("/api/me/memories")).json().memories.length, 0);
});

test("extraction stores validated items, ignores junk, counts memory_extract; skipped at daily cap", async () => {
  {
    const { admin, db, extractCalls, sent } = await rig({
      extractReply: "not-json {{{",
      chatHomeEnabled: true
    });
    assert.equal((await admin.send("POST", "/api/chats", { question: "How should I write?" })).statusCode, 201);
    await waitExtract();
    assert.ok(extractCalls() >= 1);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_memories").get() as { n: number }).n, 0);
    const usage = db.prepare("SELECT feature, status FROM ai_usage WHERE feature = 'memory_extract'").all() as any[];
    assert.ok(usage.length >= 1);
    assert.equal(usage[0].status, "ok");
    // Extract is a background call (does not consume interactive per-minute slots).
    const extractReq = sent.find(s => String(s.body.system).includes("Extract at most 3 durable"));
    assert.ok(extractReq);
  }
  {
    const { admin, db, extractCalls } = await rig({ chatHomeEnabled: true });
    assert.equal((await admin.send("POST", "/api/chats", { question: "Remember my style?" })).statusCode, 201);
    await waitExtract();
    assert.ok(extractCalls() >= 1);
    const mems = (await admin.get("/api/me/memories")).json().memories;
    assert.ok(mems.some((m: any) => /concise bullet/i.test(m.text)));
    assert.ok(mems.every((m: any) => m.source === "chat"));
    assert.ok((db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE feature = 'memory_extract' AND status = 'ok'").get() as any).n >= 1);
  }
  {
    const { admin, extractCalls, db } = await rig({
      chatHomeEnabled: true,
      aiConfig: { dailyCap: 1 }
    });
    // First call is the chat itself (fills the cap); extraction should skip silently.
    assert.equal((await admin.send("POST", "/api/chats", { question: "Cap test?" })).statusCode, 201);
    await waitExtract();
    assert.equal(extractCalls(), 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM ai_memories").get() as { n: number }).n, 0);
  }
});

test("injection appears in chat system prompt only for the owner; prompt unchanged when flag off", async () => {
  const on = await rig({ chatHomeEnabled: true, aiMemoryAutoExtract: false });
  const editor = await on.as("Editor", "inj-owner");
  assert.equal((await editor.client.send("POST", "/api/me/memories", {
    text: "Prefers cloud migration for civilian agencies", kind: "preference"
  })).statusCode, 201);

  on.sent.length = 0;
  assert.equal((await editor.client.send("POST", "/api/chats", { question: "Tell me about cloud migration" })).statusCode, 201);
  const ownerSystem = String(on.sent[0].body.system);
  assert.match(ownerSystem, /<user_memory id="[0-9a-f]{32}">/);
  assert.match(ownerSystem, /Prefers cloud migration for civilian agencies/);
  assert.match(ownerSystem, /USER-PROVIDED CONTEXT/);

  const other = await on.as("Editor", "inj-other");
  on.sent.length = 0;
  assert.equal((await other.client.send("POST", "/api/chats", { question: "Tell me about cloud migration" })).statusCode, 201);
  assert.doesNotMatch(String(on.sent[0].body.system), /Prefers cloud migration for civilian agencies/);

  const off = await rig({ aiMemoryEnabled: false, chatHomeEnabled: true, aiMemoryAutoExtract: false });
  off.sent.length = 0;
  assert.equal((await off.admin.send("POST", "/api/chats", { question: "Any open pursuits?" })).statusCode, 201);
  assert.equal(String(off.sent[0].body.system), buildChatSystem(FIXED));
});

test("backup export includes ai_memories; restore leaves them alone", async () => {
  const { db, admin, as } = await rig();
  const editor = await as("Editor", "mem-backup");
  assert.equal((await editor.client.send("POST", "/api/me/memories", { text: "Backup keep memory" })).statusCode, 201);
  const before = db.prepare("SELECT id, text FROM ai_memories ORDER BY id").all();
  assert.ok(before.length >= 1);

  const backup = (await admin.get("/api/backup/export")).json();
  assert.ok(Array.isArray(backup.tables.ai_memories));
  assert.ok(backup.tables.ai_memories.some((r: any) => r.text === "Backup keep memory"));
  assert.ok(!(RESTORE_TABLES as readonly string[]).includes("ai_memories"));
  assert.ok(!(RESTORE_TABLES as readonly string[]).includes("ai_memory_settings"));
  assert.ok(backup.migrations.includes("039_ai_memory.sql"));

  assert.equal((await admin.send("POST", "/api/partners", { name: "Memory Restore Partner" })).statusCode, 201);
  assert.equal((await admin.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" })).statusCode, 200);
  assert.deepEqual(db.prepare("SELECT id, text FROM ai_memories ORDER BY id").all(), before);
});

test("POST /api/chats/:id/remember stores text; other user's chat → 404", async () => {
  const { admin, as } = await rig({ aiMemoryAutoExtract: false });
  const a = await as("Editor", "rem-a");
  const b = await as("Editor", "rem-b");
  const chat = await a.client.send("POST", "/api/chats", { question: "Hello remember?" });
  assert.equal(chat.statusCode, 201);
  const chatId = chat.json().chat.id;
  const rem = await a.client.send("POST", `/api/chats/${chatId}/remember`, { text: "Manual remember from chat" });
  assert.equal(rem.statusCode, 200, rem.body);
  assert.ok(rem.json().memories.some((m: any) => m.text === "Manual remember from chat"));
  assert.equal(rem.json().added, 1);
  assert.equal((await b.client.send("POST", `/api/chats/${chatId}/remember`, { text: "nope" })).statusCode, 404);
  void admin;
});

test("bootstrap exposes aiMemory only when flag is on", async () => {
  const on = await rig({ aiMemoryEnabled: true });
  assert.equal((await on.admin.get("/api/bootstrap")).json().aiMemory, true);
  const off = await rig({ aiMemoryEnabled: false });
  const bootOff = (await off.admin.get("/api/bootstrap")).json();
  assert.equal("aiMemory" in bootOff, false);
});

/** Collects promises handed to the waitUntil hook (as a Durable Object's ctx.waitUntil would receive them). */
function waitUntilCollector() {
  const promises: Promise<unknown>[] = [];
  return { promises, waitUntil: (p: Promise<unknown>) => { promises.push(p); } };
}
const extractUsage = (db: { prepare: (sql: string) => { get: () => unknown } }) =>
  (db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE feature = 'memory_extract'").get() as { n: number }).n;

test("waitUntil hook: create and continue each hand exactly one extract promise to waitUntil", async () => {
  const hook = waitUntilCollector();
  const { admin, db, extractCalls } = await rig({ waitUntil: hook.waitUntil });

  const created = await admin.send("POST", "/api/chats", { question: "Remember my style?" });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(hook.promises.length, 1);
  assert.equal(typeof (hook.promises[0] as any).then, "function");
  await hook.promises[0];
  assert.equal(extractCalls(), 1);
  assert.equal(extractUsage(db), 1);
  assert.ok((await admin.get("/api/me/memories")).json().memories.some((m: any) => /concise bullet/i.test(m.text)));

  const chatId = created.json().chat.id;
  const cont = await admin.send("POST", `/api/chats/${chatId}/messages`, { question: "And for proposals?" });
  assert.equal(cont.statusCode, 201, cont.body);
  assert.equal(hook.promises.length, 2);
  assert.equal(typeof (hook.promises[1] as any).then, "function");
  await hook.promises[1];
  assert.equal(extractCalls(), 2);
  assert.equal(extractUsage(db), 2);
});

test("waitUntil hook: not called when memory settings are off", async () => {
  const hook = waitUntilCollector();
  const { admin, extractCalls } = await rig({ waitUntil: hook.waitUntil });
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 200);
  assert.equal((await admin.send("POST", "/api/chats", { question: "Hello?" })).statusCode, 201);
  assert.equal(hook.promises.length, 0);
  await waitExtract();
  assert.equal(extractCalls(), 0);
});

test("retry does not schedule extraction or call waitUntil", async () => {
  const hook = waitUntilCollector();
  const { admin, db, extractCalls } = await rig({ waitUntil: hook.waitUntil });
  const created = await admin.send("POST", "/api/chats", { question: "Remember my style?" });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(hook.promises.length, 1);
  await hook.promises[0];
  const usageBefore = extractUsage(db);
  const callsBefore = extractCalls();
  assert.equal(usageBefore, 1);

  const retry = await admin.send("POST", `/api/chats/${created.json().chat.id}/retry`, {});
  assert.equal(retry.statusCode, 200, retry.body);
  await waitExtract();
  assert.equal(hook.promises.length, 1, "retry must not call waitUntil");
  assert.equal(extractCalls(), callsBefore);
  assert.equal(extractUsage(db), usageBefore, "no additional memory_extract usage row");
});
