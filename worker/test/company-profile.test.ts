// Worker twin of app/test/company-profile.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiDeps } from "../../app/src/ai.js";
import { buildAssistantSystem } from "../../app/src/ai-assistant.js";
import { RESTORE_CONFIRM, restoreBackup } from "../../app/src/backup.js";

const KEY = "test-key-not-real";
const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z");
const FIXED = new Date(FIXED_MS);

interface Sent { body: any }
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 80, output_tokens: 40 }
});

const SAMPLE = {
  capabilities: "e.g. Cloud migration for civilian agencies",
  pastPerformance: "Contract Alpha — Agency X — 2022–2024 — delivered on time",
  certifications: "ISO 9001",
  keyPeople: "Jordan Example — capture lead — 12 years",
  differentiators: "Fast clearance processing",
  voiceTone: "Plain, confident, specific; avoid jargon"
};

async function rig(o: {
  companyProfileEnabled?: boolean;
  aiAssistantEnabled?: boolean;
} = {}) {
  const sent: Sent[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push({ body: JSON.parse(init.body) });
    return modelSays("Answer.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: loadAiConfig({}),
    apiKey: () => KEY,
    fetch,
    now: () => FIXED_MS
  };
  const { app, db } = await setup({
    companyProfileEnabled: o.companyProfileEnabled ?? true,
    aiAssistantEnabled: o.aiAssistantEnabled ?? true
  }, undefined, { ai: deps });
  const admin = await login(app, ADMIN);
  const as = async (role: "Editor" | "Manager" | "Member" | "Viewer", prefix = role.toLowerCase()) => {
    const email = `${prefix}@example.com`;
    const id = await addUser(db, email, role);
    const client = await login(app, email);
    return { id, email, client };
  };
  return { app, db, sent, admin, as };
}

test("Worker: flag off → company-knowledge 404; bootstrap unchanged", async () => {
  const { admin } = await rig({ companyProfileEnabled: false });
  assert.equal((await admin.get("/api/company-knowledge")).statusCode, 404);
  assert.equal((await admin.send("PUT", "/api/company-knowledge", SAMPLE)).statusCode, 404);
  assert.equal("companyProfile" in (await admin.get("/api/bootstrap")).json(), false);
});

test("Worker: bootstrap companyProfile only when flag on", async () => {
  const on = await rig({ companyProfileEnabled: true });
  assert.equal((await on.admin.get("/api/bootstrap")).json().companyProfile, true);
});

test("Worker: Admin PUT/GET round trip", async () => {
  const { admin } = await rig();
  const put = await admin.send("PUT", "/api/company-knowledge", { ...SAMPLE, capabilities: "  Cloud migration  " });
  assert.equal(put.statusCode, 200, put.body);
  assert.equal(put.json().knowledge.capabilities, "Cloud migration");
  const get = await admin.get("/api/company-knowledge");
  assert.equal(get.statusCode, 200);
  assert.equal(get.json().knowledge.certifications, SAMPLE.certifications);
});

test("Worker: Editor/Manager GET ok, PUT 403; Member/Viewer 403; CSRF", async () => {
  const { app, admin, as } = await rig();
  assert.equal((await admin.send("PUT", "/api/company-knowledge", SAMPLE)).statusCode, 200);

  for (const role of ["Editor", "Manager"] as const) {
    const { client } = await as(role, `w-ck-${role.toLowerCase()}`);
    assert.equal((await client.get("/api/company-knowledge")).statusCode, 200, role);
    assert.equal((await client.get("/api/company-knowledge")).json().canEdit, false);
    assert.equal((await client.send("PUT", "/api/company-knowledge", { capabilities: "nope" })).statusCode, 403, role);
  }
  for (const role of ["Member", "Viewer"] as const) {
    const { client } = await as(role, `w-ck-${role.toLowerCase()}`);
    assert.equal((await client.get("/api/company-knowledge")).statusCode, 403, role);
  }
  const csrf = await app.inject({
    method: "PUT", url: "/api/company-knowledge",
    payload: SAMPLE,
    cookies: { iqsig_sid: admin.sid }
  });
  assert.equal(csrf.statusCode, 403);
  assert.equal(csrf.json().code, "csrf");
});

test("Worker: 4001 chars → 400", async () => {
  const { admin } = await rig();
  const res = await admin.send("PUT", "/api/company-knowledge", { ...SAMPLE, capabilities: "x".repeat(4001) });
  assert.equal(res.statusCode, 400);
});

test("Worker: partial PUT merges; omitted fields keep prior values", async () => {
  const { admin } = await rig();
  assert.equal((await admin.send("PUT", "/api/company-knowledge", SAMPLE)).statusCode, 200);
  const partial = await admin.send("PUT", "/api/company-knowledge", { capabilities: "Updated caps only" });
  assert.equal(partial.statusCode, 200, partial.body);
  assert.equal(partial.json().knowledge.capabilities, "Updated caps only");
  assert.equal(partial.json().knowledge.pastPerformance, SAMPLE.pastPerformance);
  assert.equal(partial.json().knowledge.voiceTone, SAMPLE.voiceTone);
});

test("Worker: company-knowledge and /api/profile do not clobber each other", async () => {
  const { admin } = await rig();
  assert.equal((await admin.send("PUT", "/api/profile", {
    naics: ["541512"], setAsides: ["Small Business"], vehicles: ["Sample Vehicle"]
  })).statusCode, 200);
  assert.equal((await admin.send("PUT", "/api/company-knowledge", SAMPLE)).statusCode, 200);
  assert.deepEqual((await admin.get("/api/profile")).json().profile.naics, ["541512"]);
  assert.equal((await admin.send("PUT", "/api/profile", {
    naics: ["541511"], setAsides: [], vehicles: []
  })).statusCode, 200);
  assert.equal((await admin.get("/api/company-knowledge")).json().knowledge.capabilities, SAMPLE.capabilities);
});

test("Worker: company profile is never fed to Ask AI (auto-feed removed)", async () => {
  const on = await rig({ aiAssistantEnabled: true });
  assert.equal((await on.admin.send("PUT", "/api/company-knowledge", SAMPLE)).statusCode, 200);
  on.sent.length = 0;
  assert.equal((await on.admin.send("POST", "/api/ai/ask", { question: "What can we do?" })).statusCode, 200);
  const sys = String(on.sent[0].body.system);
  assert.equal(sys, buildAssistantSystem(FIXED));
  assert.doesNotMatch(sys, /company_profile|user_memory|Capabilities:/);
  assert.ok(!JSON.stringify(on.sent[0].body).includes(SAMPLE.certifications));
  // Old memory routes are gone.
  assert.equal((await on.admin.get("/api/me/memories")).statusCode, 404);
});

test("Worker: backup round trip and older backup without narrative columns", async () => {
  const { db, admin } = await rig();
  assert.equal((await admin.send("PUT", "/api/company-knowledge", SAMPLE)).statusCode, 200);
  assert.equal((await admin.send("PUT", "/api/profile", {
    naics: ["541512"], setAsides: [], vehicles: ["Veh A"]
  })).statusCode, 200);

  const backup = (await admin.get("/api/backup/export")).json();
  assert.equal(backup.tables.company_profile[0].capabilities, SAMPLE.capabilities);
  assert.equal(backup.tables.company_profile[0].voice_tone, SAMPLE.voiceTone);

  db.prepare(`UPDATE company_profile SET capabilities = '', voice_tone = '' WHERE id = 1`).run();
  assert.equal((await admin.send("POST", "/api/backup/restore", { backup, confirm: RESTORE_CONFIRM })).statusCode, 200);
  assert.equal((await admin.get("/api/company-knowledge")).json().knowledge.capabilities, SAMPLE.capabilities);

  const old = JSON.parse(JSON.stringify(backup));
  for (const col of ["capabilities", "past_performance", "certifications", "key_people", "differentiators", "voice_tone"]) {
    delete old.tables.company_profile[0][col];
  }
  db.prepare(`UPDATE company_profile SET capabilities = 'stale' WHERE id = 1`).run();
  const r = restoreBackup(db, old.tables, () => {});
  assert.ok(!("error" in r), (r as any).error);
  const after = db.prepare("SELECT capabilities, naics FROM company_profile WHERE id = 1").get() as any;
  assert.equal(after.capabilities, "");
  assert.equal(JSON.parse(after.naics)[0], "541512");
});

test("Worker: client.js placeholders stay generic", () => {
  const js = fs.readFileSync(new URL("../../app/public/client.js", import.meta.url), "utf8");
  const start = js.indexOf("COMPANY_KNOWLEDGE_FIELDS");
  const end = js.indexOf("canViewCompanyKnowledge");
  const block = js.slice(start, end);
  for (const bad of ["IQ Sig", "SWATIS", "UEI", "CAGE"]) {
    assert.doesNotMatch(block, new RegExp(bad));
  }
});
