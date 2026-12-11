// Worker mirror of app/test/ai-import.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig } from "../../app/src/ai.js";

const AI_KEY = "test-only-anthropic-key";
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const aiTextReply = (obj: unknown) => jsonRes({
  content: [{ type: "text", text: JSON.stringify(obj) }],
  usage: { input_tokens: 120, output_tokens: 80 },
  stop_reason: "end_turn"
});

test("Worker POST /api/import/ai-suggest returns 503 when AI is off and enforces permissions", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "mem-wai@example.com", "Member");
  await addUser(db, "vw-wai@example.com", "Viewer");
  const m = await login(app, "mem-wai@example.com");
  const v = await login(app, "vw-wai@example.com");

  const csv = "Company,Type\nAcme Corp,Sub\n";
  assert.equal((await a.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 503);
  assert.equal((await m.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 403);
});

test("Worker AI import caps sample to <=5 rows (row 10 sentinel excluded), clamps confidence, applies valueMap at commit", async () => {
  let capturedBody = "";
  const fakeFetch = (async (_url: any, init: any) => {
    capturedBody = String(init?.body || "");
    return aiTextReply({
      mappings: [
        { column: "Opp Name", field: "title", confidence: 2.5 },
        { column: "Status", field: "stage", confidence: -1 }
      ],
      values: [
        { field: "stage", value: "Early Lead", match: "Capture", confidence: 1.9, createNew: false }
      ]
    });
  }) as typeof fetch;

  const { app } = await setup({}, undefined, { ai: { config: loadAiConfig({ AI_ENABLED: "1" }), apiKey: () => AI_KEY, fetch: fakeFetch } });
  const a = await login(app, ADMIN);

  const lines = ["Opp Name,Customer,Status"];
  for (let i = 1; i <= 12; i++) {
    lines.push(`${i === 10 ? "SENTINEL_ROW10_WORKER" : `Worker Opp ${i}`},USN,Early Lead`);
  }
  const csv = lines.join("\n");

  const res = await a.send("POST", "/api/import/ai-suggest", { kind: "pursuits", csv });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(capturedBody.includes("SENTINEL_ROW10_WORKER"), false);
  const body = res.json();
  assert.equal(body.mappings[0].confidence, 1);
  assert.equal(body.mappings[1].confidence, 0);
  assert.equal(body.values[0].confidence, 1);

  // Commit with valueMap translation
  const commit = await a.send("POST", "/api/import/commit", {
    kind: "pursuits",
    csv: "Opp Name,Customer,Status\nWorker Translated Opp,USN,Early Lead\n",
    mapping: { title: 0, agency: 1, stage: 2 },
    valueMap: { stage: { "Early Lead": "Capture" } },
    filename: "w.csv"
  });
  assert.equal(commit.statusCode, 201, commit.body);
  const pursuits = (await a.get("/api/pursuits")).json();
  const created = pursuits.find((p: any) => p.title === "Worker Translated Opp");
  assert.ok(created);
  assert.equal(created.stage, "Capture");
});
