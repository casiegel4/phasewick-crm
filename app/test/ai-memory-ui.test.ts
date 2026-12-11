// AI memory front end (AI_MEMORY_ENABLED): bootstrap.aiMemory, renderPage injects ai-memory.js, static safety,
// remember `added`, hostile memory text stays literal. Mirrored in worker/test/ai-memory-ui.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { renderPage } from "../src/pages.js";
import { APP_ROOT } from "../src/config.js";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiDeps } from "../src/ai.js";

const PUBLIC = path.join(APP_ROOT, "public");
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
  }, { ai: deps });
  const admin = await login(app, ADMIN);
  return { app, db, admin };
}

test("renderPage: flag off is byte-identical to unset (no ai-memory.js)", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const offExplicit = renderPage("index.html", { ...base, aiMemoryEnabled: false });
  assert.ok(!off.includes("ai-memory.js"));
  assert.ok(!off.includes("ai-memory"));
  assert.equal(off, offExplicit);
});

test("renderPage: flag on injects /ai-memory.js once before </body>; stripping restores flag-off HTML", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const on = renderPage("index.html", { ...base, aiMemoryEnabled: true });
  assert.match(on, /<script src="\/ai-memory\.js\?v=[0-9a-f]+"><\/script>\n<\/body>/);
  assert.equal((on.match(/\/ai-memory\.js\?v=/g) || []).length, 1);
  const stripped = on.replace(/\n {2}<script src="\/ai-memory\.js\?v=[0-9a-f]*"><\/script>/, "");
  assert.equal(stripped, off);
});

test("authenticated home and bootstrap: flag off has no aiMemory key and no script; flag on has both", async () => {
  const off = await setup({ aiMemoryEnabled: false });
  const a = await login(off.app, ADMIN);
  const homeOff = (await a.get("/")).body as string;
  assert.ok(!homeOff.includes("ai-memory.js"));
  assert.ok(!("aiMemory" in (await a.get("/api/bootstrap")).json()));

  const on = await setup({ aiMemoryEnabled: true });
  const b = await login(on.app, ADMIN);
  const homeOn = (await b.get("/")).body as string;
  assert.match(homeOn, /ai-memory\.js\?v=[0-9a-f]+/);
  assert.equal((await b.get("/api/bootstrap")).json().aiMemory, true);
});

test("worker build:assets embeds ai-memory.js byte-for-byte", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "mem-assets-"));
  try {
    execFileSync(process.execPath, [path.join(APP_ROOT, "..", "worker", "scripts", "build-assets.mjs"), "--out", out], { stdio: "pipe" });
    const generated = fs.readFileSync(path.join(out, "assets.ts"), "utf8");
    const bytes = fs.readFileSync(path.join(PUBLIC, "ai-memory.js"), "utf8");
    const line = generated.split("\n").find(l => l.startsWith(`  ${JSON.stringify("/ai-memory.js")}: `));
    assert.ok(line, "/ai-memory.js missing from ASSETS");
    assert.ok(line.includes(`text: ${JSON.stringify(bytes)}`));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("ai-memory.js: valid syntax; uses textContent/esc for memory text; no eval; menu gates", () => {
  const file = path.join(PUBLIC, "ai-memory.js");
  execFileSync(process.execPath, ["--check", file]);
  const js = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(js, /\beval\(|new Function|document\.write/i);
  assert.match(js, /\.textContent\s*=/, "uses textContent for memory strings");
  assert.match(js, /createTextNode/, "Settings link builds text nodes");
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^;]*\$\{\s*(?:m\.text|text|memory)\b/);
  assert.match(js, /#\/memory/);
  assert.match(js, /\/api\/me\/memory-settings/);
  assert.match(js, /\/api\/me\/memories/);
  assert.match(js, /MEMORY_ROLES|Admin.*Editor.*Manager/);
  assert.match(js, /What the AI remembers/);
  assert.match(js, /ch-memory-link|data-memory-link/);
});

test("Members/Viewers get 403 on memory routes (no panel use)", async () => {
  const { app, db } = await rig();
  for (const role of ["Member", "Viewer"] as const) {
    const email = `${role.toLowerCase()}-ui@example.com`;
    await addUser(db, email, role);
    const c = await login(app, email);
    assert.equal((await c.get("/api/me/memories")).statusCode, 403, role);
  }
});
