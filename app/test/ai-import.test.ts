// AI-assisted import (POST /api/import/ai-suggest) and valueMap translations at preview/commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig } from "../src/ai.js";

const AI_KEY = "test-only-anthropic-key";
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const aiTextReply = (obj: unknown) => jsonRes({
  content: [{ type: "text", text: JSON.stringify(obj) }],
  usage: { input_tokens: 120, output_tokens: 80 },
  stop_reason: "end_turn"
});

test("POST /api/import/ai-suggest returns 503 when AI is off and enforces role + import permissions", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "ed-aiimp@example.com", "Editor");
  await addUser(db, "mem-aiimp@example.com", "Member");
  await addUser(db, "vw-aiimp@example.com", "Viewer");
  const e = await login(app, "ed-aiimp@example.com");
  const m = await login(app, "mem-aiimp@example.com");
  const v = await login(app, "vw-aiimp@example.com");

  const csv = "Company,Type\nAcme Corp,Sub\n";
  // AI off -> Admin gets 503
  assert.equal((await a.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 503);
  // Member and Viewer get 403
  assert.equal((await m.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 403);
  assert.equal((await v.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 403);
  // Editor without importPursuits gets 403 on pursuits
  assert.equal((await e.send("POST", "/api/import/ai-suggest", { kind: "pursuits", csv: "Title,Agency\nFoo,USAF\n" })).statusCode, 403);
  // Editor with import gets 503 on partners when AI is off
  assert.equal((await e.send("POST", "/api/import/ai-suggest", { kind: "partners", csv })).statusCode, 503);
});

test("AI import sends ONLY headers + <=5 sample rows (sentinel from row 10 never sent), clamps confidence, drops unknown fields", async () => {
  let capturedBody = "";
  const fakeFetch = (async (_url: any, init: any) => {
    capturedBody = String(init?.body || "");
    return aiTextReply({
      mappings: [
        { column: "Opp Name", field: "title", confidence: 1.75 },
        { column: "Customer", field: "agency", confidence: -0.4 },
        { column: "Status", field: "stage", confidence: 0.88 },
        { column: "Unknown Col", field: "nonexistent_field", confidence: 0.9 },
        { column: "Bogus Header Not In File", field: "notes", confidence: 0.95 }
      ],
      values: [
        { field: "stage", value: "Early Lead", match: "Capture", confidence: 1.5, createNew: false },
        { field: "nonexistent_field", value: "foo", match: "bar", confidence: 0.8, createNew: false },
        { field: "agency", value: "New Agency X", match: null, confidence: -0.2, createNew: true }
      ]
    });
  }) as typeof fetch;

  const { app } = await setup({}, { ai: { config: loadAiConfig({ AI_ENABLED: "1" }), apiKey: () => AI_KEY, fetch: fakeFetch } });
  const a = await login(app, ADMIN);

  const lines = ["Opp Name,Customer,Status,Notes"];
  for (let i = 1; i <= 12; i++) {
    const title = i === 10 ? "SENTINEL_ROW10_TITLE_SECRET" : `Fictional Opp ${i}`;
    const note = i === 10 ? "SENTINEL_ROW10_NOTES_SECRET" : `Note ${i}`;
    lines.push(`${title},US Army,Early Lead,${note}`);
  }
  const csv = lines.join("\n");

  const res = await a.send("POST", "/api/import/ai-suggest", { kind: "pursuits", csv });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();

  // Verify sentinel values from row 10 NEVER appeared in the request sent to Anthropic
  assert.ok(capturedBody.length > 0);
  assert.equal(capturedBody.includes("SENTINEL_ROW10_TITLE_SECRET"), false);
  assert.equal(capturedBody.includes("SENTINEL_ROW10_NOTES_SECRET"), false);
  assert.equal(capturedBody.includes("Fictional Opp 5"), true);
  assert.equal(capturedBody.includes("Fictional Opp 6"), false);

  // Verify confidence clamping and unknown field/column dropping
  const byCol = Object.fromEntries(body.mappings.map((m: any) => [m.column, m]));
  assert.equal(byCol["Opp Name"].field, "title");
  assert.equal(byCol["Opp Name"].confidence, 1);
  assert.equal(byCol["Customer"].field, "agency");
  assert.equal(byCol["Customer"].confidence, 0);
  assert.equal(byCol["Status"].field, "stage");
  assert.equal(byCol["Status"].confidence, 0.88);
  assert.equal(byCol["Bogus Header Not In File"], undefined);

  assert.equal(body.values.length, 2);
  assert.deepEqual(body.values[0], { field: "stage", value: "Early Lead", match: "Capture", confidence: 1, createNew: false });
  assert.deepEqual(body.values[1], { field: "agency", value: "New Agency X", match: null, confidence: 0, createNew: true });
});

test("value translations (valueMap) are applied at preview and commit", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);

  const csv = [
    "Opp Title,Customer,Phase,Funding",
    "Translated Pursuit One,USAF,Early Lead,Firm Fixed"
  ].join("\n");
  const mapping = { title: 0, agency: 1, stage: 2, contractType: 3 };
  const valueMap = {
    stage: { "Early Lead": "Capture" },
    contractType: { "Firm Fixed": "Standard" }
  };

  const prev = await a.send("POST", "/api/import/preview", { kind: "pursuits", csv, mapping, valueMap });
  assert.equal(prev.statusCode, 200, prev.body);
  assert.equal(prev.json().counts.new, 1);
  assert.equal(prev.json().rows[0].values.stage, "Capture");
  assert.equal(prev.json().rows[0].values.contractType, "Standard");

  const commit = await a.send("POST", "/api/import/commit", { kind: "pursuits", csv, mapping, valueMap, filename: "translated.csv" });
  assert.equal(commit.statusCode, 201, commit.body);
  assert.equal(commit.json().added, 1);

  const pursuits = (await a.get("/api/pursuits")).json();
  const created = pursuits.find((p: any) => p.title === "Translated Pursuit One");
  assert.ok(created);
  assert.equal(created.stage, "Capture");
  assert.equal(created.contractType, "Standard");
});


test("client keeps manual mapping fallback when AI is off or fails", () => {
  const clientJs = fs.readFileSync(new URL("../public/client.js", import.meta.url), "utf8");
  assert.match(clientJs, /\/api\/import\/ai-suggest/);
  assert.match(clientJs, /Silent fallback to manual mapping/);
});
