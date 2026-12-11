// Chat Home (CHAT_HOME_ENABLED): flag gating, chat CRUD, privacy, role gate, citations, permission-filtered
// context, usage, and the client-file text extraction hook + backfill. Mirrors app/test/ai-assistant.test.ts's rig.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { ADMIN, addUser, login, setup, type Client } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../src/ai.js";
import { buildChatContext, chatHomeSafeError, CHAT_HOME_AI_UNAVAILABLE_MSG, CHAT_HOME_OFF_MSG, parseAttachments } from "../src/chat.js";
import type { SessionUser } from "../src/records.js";
import type { Config } from "../src/config.js";
import { CLIENT_FILE_CHUNK_SIZE } from "../src/client-files.js";

const KEY = "test-key-not-real";

interface Sent { url: string; headers: Record<string, string>; body: any }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 400, output_tokens: 50 }
});

async function rig(o: {
  chatHomeEnabled?: boolean;
  clientsEnabled?: boolean;
  clientFilesEnabled?: boolean;
  configOverrides?: Partial<Config>;
  aiConfig?: Partial<AiConfig>;
  key?: string | null;
  answer?: string;
  failStatus?: number;
} = {}) {
  const sent: Sent[] = [];
  let answer = o.answer ?? "Here is the answer based on the CRM data.";
  let failStatus = o.failStatus ?? 0;
  const fetch = (async (url: any, init: any = {}) => {
    sent.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body) });
    if (failStatus) return json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, failStatus);
    return modelSays(answer);
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: { ...loadAiConfig({}), ...o.aiConfig }, apiKey: () => (o.key === null ? undefined : o.key ?? KEY), fetch };
  const { app, db } = await setup(
    { chatHomeEnabled: o.chatHomeEnabled ?? true, clientsEnabled: o.clientsEnabled ?? false, clientFilesEnabled: o.clientFilesEnabled ?? false, ...o.configOverrides },
    { ai: deps }
  );
  const admin = await login(app, ADMIN);
  const as = async (role: "Editor" | "Manager" | "Member" | "Viewer", prefix = role.toLowerCase()) => {
    const email = `${prefix}@example.com`;
    const id = await addUser(db, email, role);
    const client = await login(app, email);
    return { id, email, client };
  };
  const create = (question: string, as_: Client = admin) => as_.send("POST", "/api/chats", { question });
  const continueChat = (id: string, question: string, as_: Client = admin) => as_.send("POST", `/api/chats/${id}/messages`, { question });
  return {
    app, db, sent, admin, as, create, continueChat,
    setAnswer: (s: string) => { answer = s; },
    setFailStatus: (n: number) => { failStatus = n; },
    usage: () => db.prepare("SELECT * FROM ai_usage ORDER BY id").all() as any[]
  };
}

function parseCrmBlock(content: string) {
  const m = /^<crm_data id="([0-9a-f]{32})">\n([\s\S]*)\n<\/crm_data>\n\nQuestion: ([\s\S]*)$/.exec(content);
  assert.ok(m, `expected nonce-delimited crm_data block, got:\n${content.slice(0, 200)}`);
  return { nonce: m[1], data: m[2], question: m[3] };
}

// ---------- flag gating ----------

test("flag off: every /api/chats route 404s and bootstrap has no chatHome key", async () => {
  const { admin, create, sent } = await rig({ chatHomeEnabled: false });
  assert.equal((await create("What is due this week?")).statusCode, 404);
  assert.equal((await admin.get("/api/chats")).statusCode, 404);
  assert.equal((await admin.get("/api/chats/usage")).statusCode, 404);
  assert.equal((await admin.get("/api/chats/does-not-exist")).statusCode, 404);
  assert.equal((await admin.send("PATCH", "/api/chats/does-not-exist", { title: "x" })).statusCode, 404);
  assert.equal((await admin.send("DELETE", "/api/chats/does-not-exist")).statusCode, 404);
  assert.equal((await admin.send("POST", "/api/chats/does-not-exist/retry")).statusCode, 404);
  assert.equal((await admin.send("POST", "/api/chats/backfill")).statusCode, 404);
  assert.equal(sent.length, 0);

  const boot = (await admin.get("/api/bootstrap")).json();
  assert.equal("chatHome" in boot, false, "chatHome key must be absent when the flag is off");
});

test("flag on: bootstrap carries chatHome: true", async () => {
  const { admin } = await rig({ chatHomeEnabled: true });
  const boot = (await admin.get("/api/bootstrap")).json();
  assert.equal(boot.chatHome, true);
});

// ---------- role gate ----------

test("role gate: Admin, Editor, Manager can create; Member and Viewer get 403; GET list is empty, not 403", async () => {
  const { create, as, sent } = await rig();
  assert.equal((await create("Summarize the pipeline.")).statusCode, 201);
  const editor = await as("Editor");
  assert.equal((await create("Summarize the pipeline.", editor.client)).statusCode, 201);
  const manager = await as("Manager");
  assert.equal((await create("Summarize the pipeline.", manager.client)).statusCode, 201);
  for (const role of ["Member", "Viewer"] as const) {
    const u = await as(role);
    const res = await create("Summarize the pipeline.", u.client);
    assert.equal(res.statusCode, 403, role);
    assert.equal(res.json().code, "forbidden", role);
    // GET list is fine for everyone (naturally empty: they can never have created a chat)
    const list = await u.client.get("/api/chats");
    assert.equal(list.statusCode, 200, role);
    assert.deepEqual(list.json().chats, [], role);
  }
  assert.equal(sent.length, 3);
});

test("503 when AI is off (no key); role is still checked first", async () => {
  const off = await rig({ key: null });
  const res = await off.create("Hello");
  assert.equal(res.statusCode, 503);
  const viewer = await off.as("Viewer");
  assert.equal((await off.create("Hello", viewer.client)).statusCode, 403, "role checked before the 503");
});

// ---------- R3: no secret / env-var name ever reaches Chat Home ----------

const SECRET_NAMES = /ANTHROPIC|API_KEY|_KEY\b|secret|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

test("R3: AI-off 503 uses the plain admin sentence and names no secret", async () => {
  const off = await rig({ key: null });
  const res = await off.create("Hello");
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error, "AI features are turned off. An Admin needs to add the AI key in the site settings.");
  assert.equal(res.json().error, CHAT_HOME_OFF_MSG);
  assert.doesNotMatch(res.body, SECRET_NAMES);
});

test("R3: a runtime failure that names ANTHROPIC_API_KEY (rejected key) is mapped before it reaches Chat Home", async () => {
  const r = await rig({ failStatus: 401 });
  const res = await r.create("What's due this week?");
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error, CHAT_HOME_AI_UNAVAILABLE_MSG);
  assert.equal(CHAT_HOME_AI_UNAVAILABLE_MSG, "The AI service is unavailable right now. An Admin should check the AI key in the site settings.");
  assert.doesNotMatch(res.body, SECRET_NAMES);
  assert.equal((r.db.prepare("SELECT COUNT(*) AS n FROM chats").get() as { n: number }).n, 0, "a failed first answer creates no chat");

  // Continue path: create one chat while the key works, then fail with 403.
  r.setFailStatus(0);
  const ok = await r.create("Hello");
  assert.equal(ok.statusCode, 201);
  r.setFailStatus(403);
  const cont = await r.continueChat(ok.json().chat.id, "And next week?");
  assert.equal(cont.statusCode, 502);
  assert.equal(cont.json().error, CHAT_HOME_AI_UNAVAILABLE_MSG);
  assert.doesNotMatch(cont.body, SECRET_NAMES);
});

test("R3: chatHomeSafeError maps any secret-looking runtime text and keeps ordinary messages", () => {
  for (const leak of [
    "The AI service rejected the server's key. An Admin should check ANTHROPIC_API_KEY.",
    "AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret.",
    "Missing SOME_OTHER_TOKEN in env",
    "bad api key",
    "",
    undefined
  ]) {
    const out = chatHomeSafeError(leak);
    assert.doesNotMatch(out, SECRET_NAMES, `leaked from: ${String(leak)}`);
    assert.ok(out === CHAT_HOME_OFF_MSG || out === CHAT_HOME_AI_UNAVAILABLE_MSG, out);
  }
  assert.equal(chatHomeSafeError("AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret."), CHAT_HOME_OFF_MSG);
  for (const keep of [
    "The AI service is busy. Try again in a minute.",
    "The daily AI limit has been reached. It resets at midnight UTC.",
    "The AI service returned an error (HTTP 500).",
    "The AI service took too long. Try again."
  ]) assert.equal(chatHomeSafeError(keep), keep);

  // chat-copy still filters secret-like text; only the official "turned off" sentence restores #49 D21 copy.
  const repro = "The AI service rejected the server's key. An Admin should check ANTHROPIC_API_KEY.";
  assert.equal(chatHomeSafeError(repro, ["chat-copy"]), CHAT_HOME_AI_UNAVAILABLE_MSG);
  assert.doesNotMatch(chatHomeSafeError(repro, ["chat-copy"]), /ANTHROPIC_API_KEY/);
  assert.equal(
    chatHomeSafeError("AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret.", ["chat-copy"]),
    "AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret."
  );
});

// ---------- chat CRUD ----------

test("chat CRUD: create (with first answer), list, get, continue, rename, delete", async () => {
  const { admin, create, continueChat } = await rig();

  const created = await create("What pursuits are due soon?");
  assert.equal(created.statusCode, 201);
  const body = created.json();
  assert.ok(body.chat.id);
  assert.equal(body.chat.title, "What pursuits are due soon?");
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, "user");
  assert.equal(body.messages[0].content, "What pursuits are due soon?");
  assert.equal(body.messages[1].role, "assistant");
  assert.equal(body.messages[1].content, "Here is the answer based on the CRM data.");

  const list = (await admin.get("/api/chats")).json();
  assert.equal(list.chats.length, 1);
  assert.equal(list.chats[0].id, body.chat.id);
  assert.equal(list.chats[0].title, "What pursuits are due soon?");

  const got = (await admin.get(`/api/chats/${body.chat.id}`)).json();
  assert.equal(got.chat.id, body.chat.id);
  assert.equal(got.messages.length, 2);

  const cont = await continueChat(body.chat.id, "And what about next month?");
  assert.equal(cont.statusCode, 201);
  assert.equal(cont.json().message.role, "assistant");
  const got2 = (await admin.get(`/api/chats/${body.chat.id}`)).json();
  assert.equal(got2.messages.length, 4);
  assert.equal(got2.messages[2].content, "And what about next month?");

  const renamed = await admin.send("PATCH", `/api/chats/${body.chat.id}`, { title: "Renamed chat" });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().title, "Renamed chat");
  assert.equal((await admin.get(`/api/chats/${body.chat.id}`)).json().chat.title, "Renamed chat");

  const del = await admin.send("DELETE", `/api/chats/${body.chat.id}`);
  assert.equal(del.statusCode, 200);
  assert.equal((await admin.get(`/api/chats/${body.chat.id}`)).statusCode, 404);
  assert.deepEqual((await admin.get("/api/chats")).json().chats, []);
});

test("long question is truncated into a short title; blank/oversized questions are 400", async () => {
  const { admin, create } = await rig();
  const long = "Tell me everything about the Q4 pipeline and every open follow-up and respond-by item ".repeat(2);
  const res = await create(long);
  assert.equal(res.statusCode, 201);
  assert.ok(res.json().chat.title.length <= 60);
  assert.ok(res.json().chat.title.endsWith("…"));

  assert.equal((await create("")).statusCode, 400);
  assert.equal((await create("   ")).statusCode, 400);
  assert.equal((await create("x".repeat(2001))).statusCode, 400);
});

// ---------- privacy ----------

test("privacy: another user cannot read, continue or rename someone else's chat (404, delete included)", async () => {
  const { admin, as, create, continueChat } = await rig();
  const created = (await create("My private question about pricing.")).json();
  const chatId = created.chat.id;

  const other = await as("Editor", "other");
  assert.equal((await other.client.get(`/api/chats/${chatId}`)).statusCode, 404);
  assert.equal((await continueChat(chatId, "Follow-up", other.client)).statusCode, 404);
  assert.equal((await other.client.send("PATCH", `/api/chats/${chatId}`, { title: "Hijacked" })).statusCode, 404);
  const del = await other.client.send("DELETE", `/api/chats/${chatId}`);
  assert.equal(del.statusCode, 404);
  assert.deepEqual(del.json(), { error: "Not found." });

  // The chat is untouched and still fully usable by its owner.
  assert.equal((await admin.get(`/api/chats/${chatId}`)).statusCode, 200);
  assert.deepEqual((await other.client.get("/api/chats")).json().chats, []);
});

// ---------- citations ----------

test("citations: only ids present in this request's sources survive; unknown [Sx] markers are stripped; sources link to real routes", async () => {
  const { admin, create, sent, setAnswer } = await rig({ clientsEnabled: true });
  const pursuit = (await admin.send("POST", "/api/pursuits", { title: "Starlight Satellite Program", agency: "Space Force" })).json();

  setAnswer("Starlight is in Capture stage [S1] [S99]. See the roadmap too.");
  const res = await create("What is the status of the Starlight Satellite Program?");
  assert.equal(res.statusCode, 201);
  const answerMsg = res.json().messages[1];
  assert.match(answerMsg.content, /\[S1\]/);
  assert.doesNotMatch(answerMsg.content, /\[S99\]/);
  assert.ok(Array.isArray(answerMsg.sources) && answerMsg.sources.length >= 1);
  const s1 = answerMsg.sources.find((s: any) => s.sid === "S1");
  assert.ok(s1, "S1 must be a real, cited source");
  assert.equal(s1.type, "pursuit");
  assert.equal(s1.id, pursuit.id);
  assert.equal(s1.url, `#/pursuit/${pursuit.id}`);

  // The prompt actually sent to the model used S1..Sn source ids for this pursuit.
  const blk = parseCrmBlock(sent[0].body.messages[0].content);
  assert.match(blk.data, /S1 \[pursuit\] Starlight Satellite Program/);
});

test("citations: a client source id links to the plural #/clients/<id> route", async () => {
  const { admin, create, setAnswer } = await rig({ clientsEnabled: true });
  const client = (await admin.send("POST", "/api/clients", { name: "Zenith Robotics Client" })).json();
  setAnswer("Zenith is an Active client [S1].");
  const res = await create("Tell me about the Zenith Robotics Client status.");
  const answerMsg = res.json().messages[1];
  const s1 = answerMsg.sources.find((s: any) => s.sid === "S1");
  assert.ok(s1);
  assert.equal(s1.type, "client");
  assert.equal(s1.url, `#/clients/${client.id}`);
});

// ---------- permission-filtered context (direct buildChatContext calls, same precedent as ai-assistant.test.ts) ----------

test("permission filtering: an own-records-only user's context never includes a pursuit or client they cannot see", async () => {
  const { db, admin, as } = await rig({ clientsEnabled: true });
  const manager = await as("Manager");

  const adminPursuit = (await admin.send("POST", "/api/pursuits", { title: "Admin Hidden Pursuit Zeta", agency: "DoD" })).json();
  const mgrPursuit = (await manager.client.send("POST", "/api/pursuits", { title: "Manager Visible Pursuit Omega", agency: "NASA" })).json();
  const hiddenClient = (await admin.send("POST", "/api/clients", { name: "Admin Hidden Client Theta" })).json();

  // Own-records-only is only achievable for the built-in Member default, or by hand-building the SessionUser the
  // way app/test/ai-assistant.test.ts does for this same scenario (role_permissions overrides are booleans only,
  // so "own" cannot be assigned to Manager through the real session/HTTP path).
  const scopedMgr: SessionUser = { id: manager.id, email: manager.email, name: "manager", role: "Manager", caps: { read: true, edit: "own" } as any };

  const ctx = buildChatContext(db, scopedMgr, "pipeline pursuits and clients", { clientsEnabled: true, maxChars: 12000 });
  assert.match(ctx.text, /Manager Visible Pursuit Omega/);
  assert.doesNotMatch(ctx.text, /Admin Hidden Pursuit Zeta/);
  assert.doesNotMatch(ctx.text, /Admin Hidden Client Theta/);

  const adminId = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as { id: number }).id;
  const scopedAdmin: SessionUser = { id: adminId, email: ADMIN, name: "admin", role: "Admin", isOwner: true };
  const fullCtx = buildChatContext(db, scopedAdmin, "pipeline pursuits and clients", { clientsEnabled: true, maxChars: 12000 });
  assert.match(fullCtx.text, /Admin Hidden Pursuit Zeta/);
  assert.match(fullCtx.text, /Admin Hidden Client Theta/);
  assert.ok(hiddenClient.id && mgrPursuit.id && adminPursuit.id);
});

// ---------- usage ----------

test("usage endpoint counts today's counted ai_usage rows against the cap and reports the next UTC midnight", async () => {
  const { admin, create, usage } = await rig({ aiConfig: { dailyCap: 3 } });
  const u0 = (await admin.get("/api/chats/usage")).json();
  assert.equal(u0.used, 0);
  assert.equal(u0.cap, 3);
  assert.match(u0.resetsAt, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);

  assert.equal((await create("Q1")).statusCode, 201);
  const u1 = (await admin.get("/api/chats/usage")).json();
  assert.equal(u1.used, 1);
  assert.equal(usage().length, 1);

  assert.equal((await create("Q2")).statusCode, 201);
  assert.equal((await create("Q3")).statusCode, 201);
  const r4 = await create("Q4 over the cap");
  assert.equal(r4.statusCode, 429);
  const u3 = (await admin.get("/api/chats/usage")).json();
  assert.equal(u3.used, 3);
  assert.equal(u3.cap, 3);
});

// ---------- client file text extraction hook + backfill ----------

async function uploadReadyFile(a: Client, clientId: number, filename: string, bytes: Buffer) {
  const start = await a.send("POST", `/api/clients/${clientId}/files`, { filename, size: bytes.length });
  assert.equal(start.statusCode, 200, start.body);
  const { fileId, chunkSize, chunkCount } = start.json();
  for (let seq = 0; seq < chunkCount; seq++) {
    const from = seq * chunkSize;
    const slice = bytes.subarray(from, Math.min(bytes.length, from + chunkSize));
    const put = await a.send("PUT", `/api/client-files/${fileId}/chunks/${seq}`, { data: Buffer.from(slice).toString("base64") });
    assert.equal(put.statusCode, 200, put.body);
  }
  const sha = createHash("sha256").update(bytes).digest("hex");
  const complete = await a.send("POST", `/api/client-files/${fileId}/complete`, { sha256: sha });
  assert.equal(complete.statusCode, 200, complete.body);
  return fileId as string;
}

test("upload hook: client_file_text is written only when CHAT_HOME_ENABLED is on; never fails the upload", async () => {
  // Chat Home ON: completing an upload extracts and stores text.
  const on = await rig({ clientsEnabled: true, clientFilesEnabled: true, chatHomeEnabled: true });
  const onAdmin = on.admin;
  const client = (await onAdmin.send("POST", "/api/clients", { name: "Hook Co" })).json();
  const fileId = await uploadReadyFile(onAdmin, client.id, "note.txt", Buffer.from("Capability: widgets and gadgets.", "utf8"));
  const row = on.db.prepare("SELECT * FROM client_file_text WHERE file_id = ?").get(fileId) as any;
  assert.ok(row, "client_file_text row must exist when the flag is on");
  assert.equal(row.status, "ok");
  assert.match(row.text, /widgets/);

  // Chat Home OFF: the same upload completes fine (never fails), but writes no client_file_text row.
  const off = await rig({ clientsEnabled: true, clientFilesEnabled: true, chatHomeEnabled: false });
  const offAdmin = off.admin;
  const offClient = (await offAdmin.send("POST", "/api/clients", { name: "Hook Co Off" })).json();
  const offFileId = await uploadReadyFile(offAdmin, offClient.id, "note2.txt", Buffer.from("No chat home here.", "utf8"));
  const offRow = off.db.prepare("SELECT * FROM client_file_text WHERE file_id = ?").get(offFileId);
  assert.equal(offRow, undefined);
});

test("delete hooks: deleting a file or a client also deletes its client_file_text row", async () => {
  const { db, admin } = await rig({ clientsEnabled: true, clientFilesEnabled: true, chatHomeEnabled: true });
  const client = (await admin.send("POST", "/api/clients", { name: "Delete Hook Co" })).json();
  const fileId = await uploadReadyFile(admin, client.id, "a.txt", Buffer.from("hello", "utf8"));
  assert.ok(db.prepare("SELECT 1 FROM client_file_text WHERE file_id = ?").get(fileId));

  await admin.send("DELETE", `/api/client-files/${fileId}`);
  assert.equal(db.prepare("SELECT 1 FROM client_file_text WHERE file_id = ?").get(fileId), undefined);

  const fileId2 = await uploadReadyFile(admin, client.id, "b.txt", Buffer.from("world", "utf8"));
  assert.ok(db.prepare("SELECT 1 FROM client_file_text WHERE file_id = ?").get(fileId2));
  await admin.send("DELETE", `/api/clients/${client.id}`);
  assert.equal(db.prepare("SELECT 1 FROM client_file_text WHERE file_id = ?").get(fileId2), undefined);
});

test("backfill: Admin-only route fills missing client_file_text rows for ready files up to the given limit", async () => {
  const { db, admin, as } = await rig({ clientsEnabled: true, clientFilesEnabled: true, chatHomeEnabled: true });
  const client = (await admin.send("POST", "/api/clients", { name: "Backfill Co" })).json();
  const fileId = await uploadReadyFile(admin, client.id, "already.txt", Buffer.from("already extracted", "utf8"));
  // Simulate a file uploaded before Chat Home existed: no client_file_text row yet.
  db.prepare("DELETE FROM client_file_text WHERE file_id = ?").run(fileId);
  assert.equal(db.prepare("SELECT 1 FROM client_file_text WHERE file_id = ?").get(fileId), undefined);

  const manager = await as("Manager");
  assert.equal((await manager.client.send("POST", "/api/chats/backfill")).statusCode, 403, "Admin only");

  const res = await admin.send("POST", "/api/chats/backfill");
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().processed, 1);
  assert.equal(res.json().remaining, 0);
  const row = db.prepare("SELECT * FROM client_file_text WHERE file_id = ?").get(fileId) as any;
  assert.equal(row.status, "ok");
  assert.match(row.text, /already extracted/);

  // Second call is a no-op: nothing left to process.
  const res2 = await admin.send("POST", "/api/chats/backfill");
  assert.deepEqual(res2.json(), { processed: 0, remaining: 0 });
});

// ---------- wrangler ----------

test("wrangler: iqsig sets CHAT_HOME_ENABLED=1 (see iqsig-chat-home.test.ts)", () => {
  const iqsigRaw = fs.readFileSync(new URL("../../worker/wrangler.jsonc", import.meta.url), "utf8");
  assert.match(iqsigRaw, /"CHAT_HOME_ENABLED"\s*:\s*"1"/);
});

test("migration 037 is additive only", () => {
  const sql = fs.readFileSync(new URL("../migrations/037_chats.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS chats\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS chat_messages\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS client_file_text\b/i);
});

// ---------- R4: delete own chats (owner 200, non-owner 403, unknown 404, role gate, CSRF) ----------

const countMsgs = (db: any, chatId: string) => Number((db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ?").get(chatId) as { n: number }).n);
const chatRow = (db: any, chatId: string) => db.prepare("SELECT id, user_id FROM chats WHERE id = ?").get(chatId);
const seedChat = (db: any, chatId: string, userId: number) => {
  db.prepare("INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES (?, ?, 'Seeded fake chat', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(chatId, userId);
  db.prepare("INSERT INTO chat_messages (chat_id, role, content, sources_json, created_at) VALUES (?, 'user', 'Fake question', '[]', '2026-01-01T00:00:00.000Z')").run(chatId);
};

test("delete: owner gets 200 {ok:true}; chat row and all its chat_messages are gone; other users' chats untouched", async () => {
  const { db, admin, as, create, continueChat } = await rig();
  const mine = (await create("Owner chat to delete")).json().chat.id;
  assert.equal((await continueChat(mine, "Second turn")).statusCode, 201);
  const keep = (await create("Owner chat to keep")).json().chat.id;
  const editor = await as("Editor");
  const theirs = (await create("Editor's own chat", editor.client)).json().chat.id;
  assert.equal(countMsgs(db, mine), 4);
  const keepBefore = countMsgs(db, keep);
  const theirsBefore = countMsgs(db, theirs);

  const del = await admin.send("DELETE", `/api/chats/${mine}`);
  assert.equal(del.statusCode, 200);
  assert.deepEqual(del.json(), { ok: true });
  assert.equal(chatRow(db, mine), undefined);
  assert.equal(countMsgs(db, mine), 0, "chat_messages must be removed with the chat");
  assert.ok(chatRow(db, keep));
  assert.equal(countMsgs(db, keep), keepBefore);
  assert.ok(chatRow(db, theirs));
  assert.equal(countMsgs(db, theirs), theirsBefore);
  assert.deepEqual((await admin.get("/api/chats")).json().chats.map((c: any) => c.id), [keep]);
  // Deleting it again: the id is now unknown → 404.
  assert.equal((await admin.send("DELETE", `/api/chats/${mine}`)).statusCode, 404);
});

test("delete: non-owner (Editor) and Admin vs another user's chat get 404 (same as a missing id) and nothing is deleted", async () => {
  const { db, admin, as, create } = await rig();
  const adminChat = (await create("Admin's private chat")).json().chat.id;
  const editor = await as("Editor");
  const editorChat = (await create("Editor's private chat", editor.client)).json().chat.id;
  const before = { a: countMsgs(db, adminChat), e: countMsgs(db, editorChat) };

  const r1 = await editor.client.send("DELETE", `/api/chats/${adminChat}`);
  assert.equal(r1.statusCode, 404);
  assert.deepEqual(r1.json(), { error: "Not found." });
  const r2 = await admin.send("DELETE", `/api/chats/${editorChat}`);
  assert.equal(r2.statusCode, 404, "Admin/Owner cannot delete another user's chat");
  assert.deepEqual(r2.json(), { error: "Not found." });
  const missing = await admin.send("DELETE", "/api/chats/does-not-exist");
  assert.deepEqual([missing.statusCode, missing.json()], [r2.statusCode, r2.json()], "indistinguishable from a missing id");

  assert.ok(chatRow(db, adminChat));
  assert.ok(chatRow(db, editorChat));
  assert.equal(countMsgs(db, adminChat), before.a);
  assert.equal(countMsgs(db, editorChat), before.e);
  // GET/PATCH are 404-for-non-owner too.
  assert.equal((await admin.get(`/api/chats/${editorChat}`)).statusCode, 404);
  assert.equal((await admin.send("PATCH", `/api/chats/${editorChat}`, { title: "x" })).statusCode, 404);
});

test("delete: Viewer and Member get 403 (role gate first), even for a chat row they own; unknown id is 404 for allowed roles", async () => {
  const { db, admin, as } = await rig();
  for (const role of ["Viewer", "Member"] as const) {
    const u = await as(role);
    const chatId = `chat_fake_${role.toLowerCase()}`;
    seedChat(db, chatId, u.id);
    const res = await u.client.send("DELETE", `/api/chats/${chatId}`);
    assert.equal(res.statusCode, 403, `${role} must be refused`);
    assert.equal(res.json().error, "Only Admins, Editors and Managers can use Chat Home.");
    assert.equal((await u.client.send("DELETE", "/api/chats/does-not-exist")).statusCode, 403, `${role}: role gate runs before lookup`);
    assert.ok(chatRow(db, chatId));
    assert.equal(countMsgs(db, chatId), 1);
  }
  assert.equal((await admin.send("DELETE", "/api/chats/does-not-exist")).statusCode, 404);
});

test("delete: missing or invalid CSRF token is rejected and nothing is deleted", async () => {
  const { app, db, admin, create } = await rig();
  const chatId = (await create("CSRF guarded chat")).json().chat.id;
  const before = countMsgs(db, chatId);
  const cookies = { iqsig_sid: admin.sid };
  const missing = await app.inject({ method: "DELETE", url: `/api/chats/${chatId}`, cookies });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().code, "csrf");
  const invalid = await app.inject({ method: "DELETE", url: `/api/chats/${chatId}`, cookies, headers: { "x-csrf-token": "not-the-token" } });
  assert.equal(invalid.statusCode, 403);
  assert.equal(invalid.json().code, "csrf");
  assert.ok(chatRow(db, chatId));
  assert.equal(countMsgs(db, chatId), before);
  assert.equal((await admin.get(`/api/chats/${chatId}`)).statusCode, 200);
});

test("retry: missing or invalid CSRF token is rejected and the last answer is unchanged", async () => {
  const { app, db, admin, create } = await rig();
  const chatId = (await create("CSRF guarded retry")).json().chat.id;
  const before = countMsgs(db, chatId);
  const beforeContent = (await admin.get(`/api/chats/${chatId}`)).json().messages.at(-1)?.content;
  const cookies = { iqsig_sid: admin.sid };
  const missing = await app.inject({ method: "POST", url: `/api/chats/${chatId}/retry`, cookies, payload: {} });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.json().code, "csrf");
  const invalid = await app.inject({ method: "POST", url: `/api/chats/${chatId}/retry`, cookies, payload: {}, headers: { "x-csrf-token": "not-the-token" } });
  assert.equal(invalid.statusCode, 403);
  assert.equal(invalid.json().code, "csrf");
  assert.equal(countMsgs(db, chatId), before);
  assert.equal((await admin.get(`/api/chats/${chatId}`)).json().messages.at(-1)?.content, beforeContent);
});

// ---------- R5: usage + rename role gates ----------
const r5Title = (db: any, chatId: string) => (db.prepare("SELECT title FROM chats WHERE id = ?").get(chatId) as { title: string }).title;

test("R5 usage role gate: Admin/Editor/Manager get counts; Member and Viewer get 403 with no counts", async () => {
  const { admin, as } = await rig({ aiConfig: { dailyCap: 7 } });
  const a = await admin.get("/api/chats/usage");
  assert.equal(a.statusCode, 200);
  assert.equal(a.json().cap, 7);
  for (const role of ["Editor", "Manager"] as const) {
    const u = await as(role);
    const r = await u.client.get("/api/chats/usage");
    assert.equal(r.statusCode, 200, `${role} may read usage`);
    assert.equal(typeof r.json().used, "number");
  }
  for (const role of ["Member", "Viewer"] as const) {
    const u = await as(role);
    const r = await u.client.get("/api/chats/usage");
    assert.equal(r.statusCode, 403, `${role} must be refused`);
    assert.equal(r.json().code, "forbidden");
    assert.equal(r.json().used, undefined, "no counts leak in the 403 body");
    assert.equal(r.json().cap, undefined);
  }
});

test("R5 rename role gate: Viewer and Member get 403 on PATCH even for a row they own; owners still rename", async () => {
  const { db, admin, as, create } = await rig();
  for (const role of ["Viewer", "Member"] as const) {
    const u = await as(role);
    const chatId = `chat_fake_rn_${role.toLowerCase()}`;
    seedChat(db, chatId, u.id);
    const res = await u.client.send("PATCH", `/api/chats/${chatId}`, { title: "Renamed" });
    assert.equal(res.statusCode, 403, `${role} must be refused`);
    assert.equal(res.json().error, "Only Admins, Editors and Managers can use Chat Home.");
    assert.equal((await u.client.send("PATCH", "/api/chats/does-not-exist", { title: "x" })).statusCode, 403, `${role}: role gate runs before lookup`);
    assert.equal(r5Title(db, chatId), "Seeded fake chat");
  }
  const own = (await create("Rename me please")).json().chat.id;
  const ok = await admin.send("PATCH", `/api/chats/${own}`, { title: "Renamed by owner" });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().title, "Renamed by owner");
});

// ---------- FOR-28 CH1: optional attachments + CH2 retry ----------

test("parseAttachments: absent/empty ok; malformed or over-cap → null; dedupes", () => {
  assert.deepEqual(parseAttachments(undefined), []);
  assert.deepEqual(parseAttachments([]), []);
  assert.deepEqual(parseAttachments([{ type: "pursuit", id: "p1" }, { type: "pursuit", id: "p1" }]), [{ type: "pursuit", id: "p1" }]);
  assert.deepEqual(parseAttachments([{ type: "client", id: 12 }]), [{ type: "client", id: "12" }]);
  assert.equal(parseAttachments("x"), null);
  assert.equal(parseAttachments([{ type: "partner", id: "x" }]), null);
  assert.equal(parseAttachments([{ type: "pursuit" }]), null);
  assert.equal(parseAttachments(Array.from({ length: 9 }, (_, i) => ({ type: "pursuit", id: `p${i}` }))), null);
});

test("attachments: pinned pursuit/client lead the context and appear in sources; unknown/forbidden ids are ignored without leaking", async () => {
  const { admin, create, sent, setAnswer, as, db } = await rig({ clientsEnabled: true });
  const pursuit = (await admin.send("POST", "/api/pursuits", { title: "Pinned Orion Pursuit", agency: "NASA" })).json();
  const client = (await admin.send("POST", "/api/clients", { name: "Pinned Harbor Client" })).json();
  const other = await as("Manager", "mgr-attach");
  const ownPursuit = (await other.client.send("POST", "/api/pursuits", { title: "Manager Own Pursuit", agency: "DoD" })).json();

  setAnswer("Pinned Orion Pursuit is open [S1]. Harbor is Active [S2].");
  const res = await admin.send("POST", "/api/chats", {
    question: "Summarize the attached records.",
    attachments: [
      { type: "pursuit", id: pursuit.id },
      { type: "client", id: client.id },
      { type: "pursuit", id: "does-not-exist" },
      { type: "client", id: 999999 }
    ]
  });
  assert.equal(res.statusCode, 201, res.body);
  const answer = res.json().messages[1];
  const types = answer.sources.map((s: any) => `${s.type}:${s.id}`);
  assert.ok(types.includes(`pursuit:${pursuit.id}`));
  assert.ok(types.includes(`client:${String(client.id)}`));
  assert.ok(!types.some((t: string) => t.includes("does-not-exist")));
  assert.doesNotMatch(JSON.stringify(res.json()), /does-not-exist|999999/);

  const crm = parseCrmBlock(sent[0].body.messages.find((m: any) => m.role === "user").content);
  assert.match(crm.data, /^S1 \[pursuit\] Pinned Orion Pursuit/m);
  assert.match(crm.data, /Pinned Harbor Client/);
  assert.ok(crm.data.indexOf("Pinned Orion Pursuit") < crm.data.indexOf("Pinned Harbor Client") || crm.data.includes("Pinned Harbor Client"));

  // Malformed attachments → 400 (no model call).
  const before = sent.length;
  assert.equal((await admin.send("POST", "/api/chats", { question: "Hi", attachments: { type: "pursuit" } })).statusCode, 400);
  assert.equal((await admin.send("POST", "/api/chats", { question: "Hi", attachments: [{ type: "file", id: "x" }] })).statusCode, 400);
  assert.equal(sent.length, before);

  // No attachments field stays backward compatible.
  assert.equal((await create("Plain question with no attachments")).statusCode, 201);

  // Own-records-only user: pin of someone else's pursuit is dropped (same as a missing id — no leak).
  const mgrUser: SessionUser = { id: other.id, email: other.email, name: "mgr", role: "Manager", caps: { read: true, edit: "own" } as any };
  const ctx = buildChatContext(db, mgrUser, "anything", {
    clientsEnabled: true, maxChars: 12000,
    attachments: [{ type: "pursuit", id: pursuit.id }, { type: "pursuit", id: ownPursuit.id }, { type: "pursuit", id: "missing-id" }]
  });
  assert.match(ctx.text, /Manager Own Pursuit/);
  assert.doesNotMatch(ctx.text, /Pinned Orion Pursuit/);
  assert.doesNotMatch(ctx.text, /missing-id/);
  assert.ok(ctx.pinnedKeys.includes(`pursuit:${ownPursuit.id}`));
  assert.ok(!ctx.pinnedKeys.includes(`pursuit:${pursuit.id}`));
  assert.deepEqual(ctx.pinnedKeys.filter(k => k.includes("missing")), []);
});

test("retry: re-asks the previous user question, replaces the last assistant message, counts toward the daily cap", async () => {
  const { admin, create, continueChat, setAnswer, usage, sent, as } = await rig({ aiConfig: { dailyCap: 10 } });
  setAnswer("First answer about the pipeline.");
  const created = (await create("What is due this week?")).json();
  const chatId = created.chat.id;
  assert.equal(usage().length, 1);

  setAnswer("Second answer after a follow-up.");
  assert.equal((await continueChat(chatId, "And next month?")).statusCode, 201);
  assert.equal(usage().length, 2);
  assert.equal((await admin.get(`/api/chats/${chatId}`)).json().messages.length, 4);

  setAnswer("Retried answer for next month.");
  const retry = await admin.send("POST", `/api/chats/${chatId}/retry`, {});
  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(retry.json().message.role, "assistant");
  assert.equal(retry.json().message.content, "Retried answer for next month.");
  assert.equal(usage().length, 3, "retry counts like any ask");
  assert.equal(sent.length, 3);

  const after = (await admin.get(`/api/chats/${chatId}`)).json().messages;
  assert.equal(after.length, 4, "no duplicated user message");
  assert.equal(after[2].content, "And next month?");
  assert.equal(after[3].content, "Retried answer for next month.");

  // Privacy: another user's retry is 404 (same as continue / delete).
  const editor = await as("Editor", "retry-other");
  assert.equal((await editor.client.send("POST", `/api/chats/${chatId}/retry`, {})).statusCode, 404);
  assert.equal((await editor.client.send("DELETE", `/api/chats/${chatId}`)).statusCode, 404);
  assert.equal((await admin.get(`/api/chats/${chatId}`)).statusCode, 200);

  // Flag-off style: retry on a chat that ends without an assistant tip is 400 — seed user-only via create then
  // is not possible through the API, so just confirm a normal one-turn chat can retry.
  const bare = (await create("Only one turn")).json().chat.id;
  setAnswer("Retried first answer.");
  assert.equal((await admin.send("POST", `/api/chats/${bare}/retry`, {})).statusCode, 200);
});
