// Worker twin of app/test/ai-memory.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../../app/src/ai.js";
import { buildChatSystem } from "../../app/src/chat.js";
import { RESTORE_TABLES } from "../../app/src/backup.js";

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
  aiConfig?: Partial<AiConfig>;
  extractReply?: string;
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
        memories: [{ text: "Prefers concise bullet answers", kind: "preference" }]
      }));
    }
    return modelSays("Chat answer.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: { ...loadAiConfig({}), ...o.aiConfig },
    apiKey: () => KEY,
    fetch,
    now: () => FIXED_MS
  };
  const { app, db } = await setup({
    aiMemoryEnabled: o.aiMemoryEnabled ?? true,
    aiMemoryAutoExtract: o.aiMemoryAutoExtract ?? true,
    chatHomeEnabled: o.chatHomeEnabled ?? true,
    aiAssistantEnabled: true
  }, undefined, { ai: deps, waitUntil: o.waitUntil });
  const admin = await login(app, ADMIN);
  const as = async (role: "Editor" | "Manager" | "Member" | "Viewer", prefix = role.toLowerCase()) => {
    const email = `${prefix}@example.com`;
    const id = await addUser(db, email, role);
    const client = await login(app, email);
    return { id, email, client };
  };
  return { app, db, sent, admin, as, extractCalls: () => extractN };
}

test("Worker: flag off → memory routes 404", async () => {
  const { admin } = await rig({ aiMemoryEnabled: false });
  assert.equal((await admin.get("/api/me/memories")).statusCode, 404);
  assert.equal((await admin.send("POST", "/api/me/memories", { text: "x" })).statusCode, 404);
});

test("Worker: CRUD round trip; other user → 404", async () => {
  const { as } = await rig();
  const a = await as("Editor", "w-mem-a");
  const b = await as("Editor", "w-mem-b");
  const c1 = await a.client.send("POST", "/api/me/memories", { text: "Worker memory one", kind: "fact" });
  assert.equal(c1.statusCode, 201, c1.body);
  const id = c1.json().memory.id;
  assert.equal((await a.client.get("/api/me/memories")).json().memories.length, 1);
  assert.equal((await b.client.send("PUT", `/api/me/memories/${id}`, { text: "hijack" })).statusCode, 404);
  assert.equal((await b.client.send("DELETE", `/api/me/memories/${id}`)).statusCode, 404);
  assert.equal((await a.client.send("DELETE", `/api/me/memories/${id}`)).statusCode, 200);
});

test("Worker: Viewer/Member 403; signed-out 401; missing CSRF 403", async () => {
  const { app, as, admin } = await rig();
  const viewer = await as("Viewer", "w-deny-v");
  assert.equal((await viewer.client.send("POST", "/api/me/memories", { text: "nope" })).statusCode, 403);
  const member = await as("Member", "w-deny-m");
  assert.equal((await member.client.get("/api/me/memories")).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/api/me/memories" })).statusCode, 401);
  const created = await admin.send("POST", "/api/me/memories", { text: "csrf mem" });
  const id = created.json().memory.id;
  const missing = await app.inject({
    method: "DELETE", url: `/api/me/memories/${id}`, cookies: { iqsig_sid: admin.sid }
  });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().code, "csrf");
});

test("Worker: 501 chars 400; 201st memory 409", async () => {
  const { admin, db } = await rig();
  assert.equal((await admin.send("POST", "/api/me/memories", { text: "x".repeat(501) })).statusCode, 400);
  const adminId = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as { id: number }).id;
  const ins = db.prepare(
    `INSERT INTO ai_memories (id, user_id, text, kind, source, created_at, updated_at)
     VALUES (?, ?, ?, 'fact', 'manual', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
  );
  for (let i = 0; i < 200; i++) ins.run(`wmemseed${i}`, adminId, `Seed ${i}`);
  assert.equal((await admin.send("POST", "/api/me/memories", { text: "one more" })).statusCode, 409);
});

test("Worker: secret-looking strings rejected on manual create and skipped on extraction", async () => {
  const { admin, db, extractCalls } = await rig({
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

test("Worker: settings off stops injection and extraction", async () => {
  const { admin, sent, extractCalls } = await rig();
  assert.equal((await admin.send("POST", "/api/me/memories", {
    text: "Prefers cloud migration work for civilian agencies"
  })).statusCode, 201);
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 200);
  sent.length = 0;
  const before = extractCalls();
  assert.equal((await admin.send("POST", "/api/chats", { question: "cloud migration?" })).statusCode, 201);
  await waitExtract();
  assert.equal(extractCalls(), before);
  assert.equal(String(sent[0].body.system), buildChatSystem(FIXED));
});

test("Worker: remember returns 409 when memory-settings are off", async () => {
  const { admin } = await rig({ aiMemoryAutoExtract: false });
  const chat = await admin.send("POST", "/api/chats", { question: "Hello remember?" });
  assert.equal(chat.statusCode, 201);
  const chatId = chat.json().chat.id;
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 200);
  const rem = await admin.send("POST", `/api/chats/${chatId}/remember`, { text: "Should not store" });
  assert.equal(rem.statusCode, 409);
  assert.match(rem.json().error, /turned off/i);
});

test("Worker: extraction stores items and counts memory_extract; skipped at daily cap", async () => {
  const ok = await rig();
  assert.equal((await ok.admin.send("POST", "/api/chats", { question: "style?" })).statusCode, 201);
  await waitExtract();
  assert.ok(ok.extractCalls() >= 1);
  assert.ok((await ok.admin.get("/api/me/memories")).json().memories.some((m: any) => /concise/i.test(m.text)));
  assert.ok((ok.db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE feature = 'memory_extract' AND status = 'ok'").get() as any).n >= 1);

  const capped = await rig({ aiConfig: { dailyCap: 1 } });
  assert.equal((await capped.admin.send("POST", "/api/chats", { question: "cap?" })).statusCode, 201);
  await waitExtract();
  assert.equal(capped.extractCalls(), 0);
});

test("Worker: injection only for owner; flag off prompt unchanged", async () => {
  const on = await rig({ aiMemoryAutoExtract: false });
  const editor = await on.as("Editor", "w-inj");
  assert.equal((await editor.client.send("POST", "/api/me/memories", {
    text: "Prefers cloud migration for civilian agencies"
  })).statusCode, 201);
  on.sent.length = 0;
  assert.equal((await editor.client.send("POST", "/api/chats", { question: "cloud migration" })).statusCode, 201);
  assert.match(String(on.sent[0].body.system), /user_memory/);

  const off = await rig({ aiMemoryEnabled: false, aiMemoryAutoExtract: false });
  off.sent.length = 0;
  assert.equal((await off.admin.send("POST", "/api/chats", { question: "open?" })).statusCode, 201);
  assert.equal(String(off.sent[0].body.system), buildChatSystem(FIXED));
});

test("Worker: backup export includes ai_memories; restore leaves them alone", async () => {
  const { db, admin, as } = await rig();
  const editor = await as("Editor", "w-mem-bak");
  assert.equal((await editor.client.send("POST", "/api/me/memories", { text: "Worker backup memory" })).statusCode, 201);
  const before = db.prepare("SELECT id, text FROM ai_memories ORDER BY id").all();
  const backup = (await admin.get("/api/backup/export")).json();
  assert.ok(backup.tables.ai_memories.some((r: any) => r.text === "Worker backup memory"));
  assert.ok(!(RESTORE_TABLES as readonly string[]).includes("ai_memories"));
  assert.ok(backup.migrations.includes("039_ai_memory.sql"));
  assert.equal((await admin.send("POST", "/api/partners", { name: "W Mem Partner" })).statusCode, 201);
  assert.equal((await admin.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" })).statusCode, 200);
  assert.deepEqual(db.prepare("SELECT id, text FROM ai_memories ORDER BY id").all(), before);
});

/** Collects promises handed to the waitUntil hook (as a Durable Object's ctx.waitUntil would receive them). */
function waitUntilCollector() {
  const promises: Promise<unknown>[] = [];
  return { promises, waitUntil: (p: Promise<unknown>) => { promises.push(p); } };
}
const extractUsage = (db: { prepare: (sql: string) => { get: () => unknown } }) =>
  (db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE feature = 'memory_extract'").get() as { n: number }).n;

test("Worker: waitUntil hook: create and continue each hand exactly one extract promise to waitUntil", async () => {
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

test("Worker: waitUntil hook: not called when memory settings are off", async () => {
  const hook = waitUntilCollector();
  const { admin, extractCalls } = await rig({ waitUntil: hook.waitUntil });
  assert.equal((await admin.send("PUT", "/api/me/memory-settings", { enabled: false })).statusCode, 200);
  assert.equal((await admin.send("POST", "/api/chats", { question: "Hello?" })).statusCode, 201);
  assert.equal(hook.promises.length, 0);
  await waitExtract();
  assert.equal(extractCalls(), 0);
});

test("Worker: retry does not schedule extraction or call waitUntil", async () => {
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
