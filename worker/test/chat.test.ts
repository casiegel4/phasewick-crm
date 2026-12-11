// Chat Home (CHAT_HOME_ENABLED) through the Worker HTTP layer + sqlite shim (and DO executor for delete cascade).
// Mirrors the core coverage in app/test/chat.test.ts; setup() takes an explicit db, per worker/test/helpers.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ADMIN, addUser, login, openTestDb, setup, type Client } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../../app/src/ai.js";
import type { Config } from "../src/config.js";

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
  db?: ReturnType<typeof openTestDb>;
} = {}) {
  const sent: Sent[] = [];
  let answer = o.answer ?? "Here is the answer based on the CRM data.";
  const fetch = (async (url: any, init: any = {}) => {
    sent.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body) });
    return modelSays(answer);
  }) as typeof globalThis.fetch;
  const deps: AiDeps = { config: { ...loadAiConfig({}), ...o.aiConfig }, apiKey: () => (o.key === null ? undefined : o.key ?? KEY), fetch };
  const { app, db } = await setup(
    { chatHomeEnabled: o.chatHomeEnabled ?? true, clientsEnabled: o.clientsEnabled ?? false, clientFilesEnabled: o.clientFilesEnabled ?? false, ...o.configOverrides },
    o.db,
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
    usage: () => db.prepare("SELECT * FROM ai_usage ORDER BY id").all() as any[]
  };
}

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

// ---------- flag gating ----------

test("Worker: flag off → every /api/chats route 404s and bootstrap has no chatHome key", async () => {
  const { admin, create, sent } = await rig({ chatHomeEnabled: false });
  assert.equal((await create("What is due this week?")).statusCode, 404);
  assert.equal((await admin.get("/api/chats")).statusCode, 404);
  assert.equal((await admin.get("/api/chats/usage")).statusCode, 404);
  assert.equal((await admin.get("/api/chats/does-not-exist")).statusCode, 404);
  assert.equal((await admin.send("DELETE", "/api/chats/does-not-exist")).statusCode, 404);
  assert.equal(sent.length, 0);

  const boot = (await admin.get("/api/bootstrap")).json();
  assert.equal("chatHome" in boot, false, "chatHome key must be absent when the flag is off");
});

test("Worker: flag on → bootstrap carries chatHome: true", async () => {
  const { admin } = await rig({ chatHomeEnabled: true });
  assert.equal((await admin.get("/api/bootstrap")).json().chatHome, true);
});

// ---------- CRUD with fake AI runtime ----------

test("Worker: create/list/get/continue/delete with a fake AI runtime", async () => {
  const { admin, create, continueChat, sent } = await rig();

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
  assert.equal(sent.length, 1);

  const list = (await admin.get("/api/chats")).json();
  assert.equal(list.chats.length, 1);
  assert.equal(list.chats[0].id, body.chat.id);

  const got = (await admin.get(`/api/chats/${body.chat.id}`)).json();
  assert.equal(got.chat.id, body.chat.id);
  assert.equal(got.messages.length, 2);

  const cont = await continueChat(body.chat.id, "And what about next month?");
  assert.equal(cont.statusCode, 201);
  assert.equal(cont.json().message.role, "assistant");
  assert.equal((await admin.get(`/api/chats/${body.chat.id}`)).json().messages.length, 4);

  const del = await admin.send("DELETE", `/api/chats/${body.chat.id}`);
  assert.equal(del.statusCode, 200);
  assert.equal((await admin.get(`/api/chats/${body.chat.id}`)).statusCode, 404);
  assert.deepEqual((await admin.get("/api/chats")).json().chats, []);
});

// ---------- privacy ----------

test("Worker: privacy — another user cannot read/continue someone else's chat (404, delete included)", async () => {
  const { admin, as, create, continueChat } = await rig();
  const chatId = (await create("My private question about pricing.")).json().chat.id;

  const other = await as("Editor", "other");
  assert.equal((await other.client.get(`/api/chats/${chatId}`)).statusCode, 404);
  assert.equal((await continueChat(chatId, "Follow-up", other.client)).statusCode, 404);
  const del = await other.client.send("DELETE", `/api/chats/${chatId}`);
  assert.equal(del.statusCode, 404);
  assert.deepEqual(del.json(), { error: "Not found." });
  assert.equal((await admin.get(`/api/chats/${chatId}`)).statusCode, 200);
  assert.deepEqual((await other.client.get("/api/chats")).json().chats, []);
});

// ---------- citations ----------

test("Worker: citations — unknown [Sx] markers are stripped; sources link to real routes", async () => {
  const { admin, create, setAnswer } = await rig({ clientsEnabled: true });
  const pursuit = (await admin.send("POST", "/api/pursuits", { title: "Starlight Satellite Program", agency: "Space Force" })).json();

  setAnswer("Starlight is in Capture stage [S1] [S99]. See the roadmap too.");
  const res = await create("What is the status of the Starlight Satellite Program?");
  assert.equal(res.statusCode, 201);
  const answerMsg = res.json().messages[1];
  assert.match(answerMsg.content, /\[S1\]/);
  assert.doesNotMatch(answerMsg.content, /\[S99\]/);
  const s1 = answerMsg.sources.find((s: any) => s.sid === "S1");
  assert.ok(s1, "S1 must be a real, cited source");
  assert.equal(s1.type, "pursuit");
  assert.equal(s1.id, pursuit.id);
  assert.equal(s1.url, `#/pursuit/${pursuit.id}`);
});

// ---------- usage ----------

test("Worker: usage endpoint counts today's counted ai_usage rows against the cap", async () => {
  const { admin, create, usage } = await rig({ aiConfig: { dailyCap: 3 } });
  const u0 = (await admin.get("/api/chats/usage")).json();
  assert.equal(u0.used, 0);
  assert.equal(u0.cap, 3);
  assert.match(u0.resetsAt, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);

  assert.equal((await create("Q1")).statusCode, 201);
  assert.equal((await admin.get("/api/chats/usage")).json().used, 1);
  assert.equal(usage().length, 1);

  assert.equal((await create("Q2")).statusCode, 201);
  assert.equal((await create("Q3")).statusCode, 201);
  assert.equal((await create("Q4 over the cap")).statusCode, 429);
  const u3 = (await admin.get("/api/chats/usage")).json();
  assert.equal(u3.used, 3);
  assert.equal(u3.cap, 3);
});

// ---------- delete removes chat_messages (DO shim has no FK cascade) ----------

test("Worker: delete removes chat_messages explicitly (DO shim has no FK cascade)", async () => {
  const { db, admin, create } = await rig({ db: openTestDb("do") });
  const chatId = (await create("Cascade check on DO shim")).json().chat.id;
  const before = Number((db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ?").get(chatId) as { n: number }).n);
  assert.ok(before >= 2, "create should have written user + assistant messages");

  assert.equal((await admin.send("DELETE", `/api/chats/${chatId}`)).statusCode, 200);
  assert.equal((await admin.get(`/api/chats/${chatId}`)).statusCode, 404);
  const after = Number((db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ?").get(chatId) as { n: number }).n);
  assert.equal(after, 0, "chat_messages must be deleted explicitly; DO shim cannot rely on ON DELETE CASCADE");
});

// ---------- client file text extraction when Chat Home is on ----------

test("Worker: upload of a .txt client file writes client_file_text when Chat Home is on", async () => {
  const on = await rig({ clientsEnabled: true, clientFilesEnabled: true, chatHomeEnabled: true });
  const client = (await on.admin.send("POST", "/api/clients", { name: "Hook Co" })).json();
  const fileId = await uploadReadyFile(on.admin, client.id, "note.txt", Buffer.from("Capability: widgets and gadgets.", "utf8"));
  const row = on.db.prepare("SELECT * FROM client_file_text WHERE file_id = ?").get(fileId) as any;
  assert.ok(row, "client_file_text row must exist when the flag is on");
  assert.equal(row.status, "ok");
  assert.match(row.text, /widgets/);

  const off = await rig({ clientsEnabled: true, clientFilesEnabled: true, chatHomeEnabled: false });
  const offClient = (await off.admin.send("POST", "/api/clients", { name: "Hook Co Off" })).json();
  const offFileId = await uploadReadyFile(off.admin, offClient.id, "note2.txt", Buffer.from("No chat home here.", "utf8"));
  assert.equal(off.db.prepare("SELECT * FROM client_file_text WHERE file_id = ?").get(offFileId), undefined);
});

// ---------- R4: delete own chats (owner 200, non-owner 403, unknown 404, role gate, CSRF) ----------

const countMsgs = (db: any, chatId: string) => Number((db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ?").get(chatId) as { n: number }).n);
const chatRow = (db: any, chatId: string) => db.prepare("SELECT id, user_id FROM chats WHERE id = ?").get(chatId);
const seedChat = (db: any, chatId: string, userId: number) => {
  db.prepare("INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES (?, ?, 'Seeded fake chat', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(chatId, userId);
  db.prepare("INSERT INTO chat_messages (chat_id, role, content, sources_json, created_at) VALUES (?, 'user', 'Fake question', '[]', '2026-01-01T00:00:00.000Z')").run(chatId);
};

test("Worker: delete: owner gets 200 {ok:true}; chat row and all its chat_messages are gone; other users' chats untouched", async () => {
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

test("Worker: delete: non-owner (Editor) and Admin vs another user's chat get 404 (same as a missing id) and nothing is deleted", async () => {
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

test("Worker: delete: Viewer and Member get 403 (role gate first), even for a chat row they own; unknown id is 404 for allowed roles", async () => {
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

test("Worker: delete: missing or invalid CSRF token is rejected and nothing is deleted", async () => {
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

test("Worker: retry: missing or invalid CSRF token is rejected and the last answer is unchanged", async () => {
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

test("Worker: R5 usage role gate: Admin/Editor/Manager get counts; Member and Viewer get 403 with no counts", async () => {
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

test("Worker: R5 rename role gate: Viewer and Member get 403 on PATCH even for a row they own; owners still rename", async () => {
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

// ---------- FOR-28 CH1 attachments + CH2 retry ----------

test("Worker: attachments pin visible records into context; unknown ids ignored; malformed 400", async () => {
  const { admin, create, setAnswer, sent } = await rig({ clientsEnabled: true });
  const pursuit = (await admin.send("POST", "/api/pursuits", { title: "Pinned Worker Pursuit", agency: "NASA" })).json();
  const client = (await admin.send("POST", "/api/clients", { name: "Pinned Worker Client" })).json();
  setAnswer("Pinned Worker Pursuit is open [S1].");
  const res = await admin.send("POST", "/api/chats", {
    question: "Summarize attachments.",
    attachments: [
      { type: "pursuit", id: pursuit.id },
      { type: "client", id: client.id },
      { type: "pursuit", id: "missing-pursuit" },
      { type: "client", id: 999999 }
    ]
  });
  assert.equal(res.statusCode, 201, res.body);
  const sources = res.json().messages[1].sources.map((s: any) => `${s.type}:${s.id}`);
  assert.ok(sources.includes(`pursuit:${pursuit.id}`));
  assert.ok(sources.includes(`client:${String(client.id)}`));
  assert.doesNotMatch(JSON.stringify(res.json()), /missing-pursuit|999999/);
  assert.equal((await admin.send("POST", "/api/chats", { question: "Hi", attachments: [{ type: "file", id: "x" }] })).statusCode, 400);
  assert.equal((await create("No attachments field")).statusCode, 201);
  assert.ok(sent.length >= 2);
});

test("Worker: retry replaces the last assistant message without duplicating the user turn; other users get 404", async () => {
  const { admin, create, continueChat, setAnswer, usage, as } = await rig({ aiConfig: { dailyCap: 10 } });
  setAnswer("First.");
  const chatId = (await create("Q1")).json().chat.id;
  setAnswer("Second.");
  assert.equal((await continueChat(chatId, "Q2")).statusCode, 201);
  assert.equal(usage().length, 2);
  setAnswer("Retried second.");
  const retry = await admin.send("POST", `/api/chats/${chatId}/retry`, {});
  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(retry.json().message.content, "Retried second.");
  assert.equal(usage().length, 3);
  const msgs = (await admin.get(`/api/chats/${chatId}`)).json().messages;
  assert.equal(msgs.length, 4);
  assert.equal(msgs[2].content, "Q2");
  assert.equal(msgs[3].content, "Retried second.");
  const editor = await as("Editor", "retry-w");
  assert.equal((await editor.client.send("POST", `/api/chats/${chatId}/retry`, {})).statusCode, 404);
  assert.equal((await editor.client.send("DELETE", `/api/chats/${chatId}`)).statusCode, 404);
});
