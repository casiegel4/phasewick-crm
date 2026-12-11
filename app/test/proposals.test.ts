// Proposal templates, per-pursuit proposal sections, permissions, AI draft (on/off), and backup/restore.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { loadAiConfig } from "../src/ai.js";
import { MAX_TEMPLATE_BODY } from "../src/proposals.js";
import { DEFAULTED_PROPOSAL_TEMPLATE_SETTING } from "../src/default-proposal-template.js";
// The seeded outline is the IQ Sig layer's (app/src/brands/iqsig/proposal-template.ts).
import {
  IQSIG_PROPOSAL_TEMPLATE_ID as DEFAULT_PROPOSAL_TEMPLATE_ID,
  IQSIG_PROPOSAL_TEMPLATE_NAME as DEFAULT_PROPOSAL_TEMPLATE_NAME,
  ensureIqsigProposalTemplate as ensureDefaultProposalTemplate,
  shouldSeedIqsigProposalTemplate as shouldSeedDefaultProposalTemplate
} from "../src/brands/iqsig/proposal-template.js";
import fs from "node:fs";
import path from "node:path";
import { brandDir } from "../src/brands/index.js";
const loadDefaultProposalTemplateBody = () => fs.readFileSync(path.join(brandDir("iqsig"), "fixtures", "proposal-template.txt"), "utf8").trim();

test("shouldSeedDefaultProposalTemplate truth table", () => {
  assert.equal(shouldSeedDefaultProposalTemplate({ clientsEnabled: false, sampleNotices: true }), true);
  assert.equal(shouldSeedDefaultProposalTemplate({ clientsEnabled: true, sampleNotices: true }), false);
  assert.equal(shouldSeedDefaultProposalTemplate({ clientsEnabled: false, sampleNotices: false }), false);
  assert.equal(shouldSeedDefaultProposalTemplate({ clientsEnabled: true, sampleNotices: false }), false);
});

test("default proposal template seed is gated by clientsEnabled and sampleNotices; default boot seeds once", async () => {
  {
    const { db } = await setup({ clientsEnabled: true });
    assert.equal(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID), undefined);
    assert.equal(db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING), undefined);
  }
  {
    const { db } = await setup({ sampleNotices: false });
    assert.equal(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID), undefined);
    assert.equal(db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING), undefined);
  }
  {
    const { db } = await setup();
    const countDefault = () => Number((db.prepare("SELECT COUNT(*) AS n FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID) as { n: number }).n);
    assert.equal(countDefault(), 1);
    await buildApp(loadConfig({}, { dbFile: ":memory:", logLevel: "silent", loginRateLimit: 1000 }), db);
    assert.equal(countDefault(), 1);
  }
});

test("default IQ Sig proposal template is seeded once on boot and not re-inserted after delete", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const body = loadDefaultProposalTemplateBody();
  assert.ok(body.length > 500, "fixture outline is present");
  assert.match(body, /Executive Summary/);
  assert.match(body, /\[Agency \/ Customer\]/);

  const list = (await a.get("/api/proposal-templates")).json();
  const seeded = list.templates.find((t: any) => t.id === DEFAULT_PROPOSAL_TEMPLATE_ID);
  assert.ok(seeded, "default template pre-loaded");
  assert.equal(seeded.name, DEFAULT_PROPOSAL_TEMPLATE_NAME);
  assert.ok(seeded.body.includes("Proposed Technical Approach"));
  assert.ok(db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING));

  // Idempotent ensure
  assert.equal(ensureDefaultProposalTemplate(db, body), false);

  // Admin delete sticks: ensure does not resurrect after the settings flag is set
  assert.equal((await a.send("DELETE", `/api/proposal-templates/${DEFAULT_PROPOSAL_TEMPLATE_ID}`)).statusCode, 200);
  assert.equal(ensureDefaultProposalTemplate(db, body), false);
  assert.equal((await a.get("/api/proposal-templates")).json().templates.length, 0);
});

test("proposal templates CRUD, 200k char limit, and editProfile capability gating", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "editor-prop@example.com", "Editor");
  await addUser(db, "manager-prop@example.com", "Manager");
  await addUser(db, "member-prop@example.com", "Member");
  await addUser(db, "viewer-prop@example.com", "Viewer");
  const e = await login(app, "editor-prop@example.com");
  const mgr = await login(app, "manager-prop@example.com");
  const m = await login(app, "member-prop@example.com");
  const v = await login(app, "viewer-prop@example.com");

  const before = (await a.get("/api/proposal-templates")).json().templates.length;
  assert.ok(before >= 1, "seeded default template present");

  // Manager, Member, Viewer cannot create templates (editProfile is Admin & Editor by default)
  for (const c of [mgr, m, v]) {
    assert.equal((await c.send("POST", "/api/proposal-templates", { name: "Blocked", body: "x" })).statusCode, 403);
  }

  // Editor can create a template (up to 200k chars)
  const big = "A".repeat(MAX_TEMPLATE_BODY);
  const created = await e.send("POST", "/api/proposal-templates", { name: "Standard RFI", body: big });
  assert.equal(created.statusCode, 201, created.body);
  const tpl = created.json();
  assert.match(tpl.id, /^pt[0-9a-f]{12}$/);
  assert.equal(tpl.body.length, MAX_TEMPLATE_BODY);

  // > 200k chars rejected
  const tooBig = await a.send("POST", "/api/proposal-templates", { name: "Too Big", body: "A".repeat(MAX_TEMPLATE_BODY + 1) });
  assert.equal(tooBig.statusCode, 400);

  // Update & delete
  const upd = await a.send("PUT", `/api/proposal-templates/${tpl.id}`, { name: "Updated RFI", body: "Template outline" });
  assert.equal(upd.statusCode, 200);
  assert.equal(upd.json().name, "Updated RFI");

  const list = (await v.get("/api/proposal-templates")).json();
  assert.equal(list.canManage, false);
  assert.equal(list.templates.length, before + 1);

  assert.equal((await a.send("DELETE", `/api/proposal-templates/${tpl.id}`)).statusCode, 200);
  assert.equal((await v.get("/api/proposal-templates")).json().templates.length, before);
  assert.ok(activity(db).some(r => r.entity === "proposal_template" && r.action === "delete"));
});

test("pursuit proposal sections CRUD, Member own-only, Viewer 403, and backup/restore", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "member-sec@example.com", "Member");
  await addUser(db, "viewer-sec@example.com", "Viewer");
  const m = await login(app, "member-sec@example.com");
  const v = await login(app, "viewer-sec@example.com");

  // Viewer gets 403 on all writes (even for missing pursuit)
  assert.equal((await v.send("POST", "/api/pursuits/o1/proposals", { kind: "Proposal", title: "Exec" })).statusCode, 403);
  assert.equal((await v.send("PUT", "/api/pursuits/o1/proposals/missing", { title: "X" })).statusCode, 403);
  assert.equal((await v.send("DELETE", "/api/pursuits/o1/proposals/missing")).statusCode, 403);

  // Member cannot add/edit/delete sections on Admin's pursuit o1 (404, own-only)
  assert.equal((await m.send("POST", "/api/pursuits/o1/proposals", { kind: "RFI response", title: "Nope" })).statusCode, 404);

  // Member CAN add/edit/delete sections on their own pursuit
  const mp = (await m.send("POST", "/api/pursuits", { title: "Member Pursuit", agency: "DoD" })).json();
  const mSec = await m.send("POST", `/api/pursuits/${mp.id}/proposals`, { kind: "White paper", title: "Tech Approach", body: "Initial", status: "Draft" });
  assert.equal(mSec.statusCode, 201, mSec.body);
  assert.equal((await m.send("PUT", `/api/pursuits/${mp.id}/proposals/${mSec.json().id}`, { status: "In review" })).statusCode, 200);
  assert.equal((await m.send("DELETE", `/api/pursuits/${mp.id}/proposals/${mSec.json().id}`)).statusCode, 200);

  // Admin creates sections of all 4 kinds on o1 + a template
  const tpl = (await a.send("POST", "/api/proposal-templates", { name: "Boilerplate", body: "Intro..." })).json();
  for (const kind of ["RFI response", "Market survey", "White paper", "Proposal"]) {
    const r = await a.send("POST", "/api/pursuits/o1/proposals", { kind, title: `${kind} Draft`, body: "Text", status: "Draft" });
    assert.equal(r.statusCode, 201, r.body);
  }
  // Invalid kind or status rejected
  assert.equal((await a.send("POST", "/api/pursuits/o1/proposals", { kind: "Bogus", title: "X" })).statusCode, 400);
  assert.equal((await a.send("POST", "/api/pursuits/o1/proposals", { kind: "Proposal", title: "X", status: "Sent" })).statusCode, 400);

  // Backup & restore includes proposal_templates (seeded default + new) and pursuit_proposals
  const backup = (await a.get("/api/backup/export")).json();
  assert.equal(backup.tables.proposal_templates.length, 2);
  assert.equal(backup.tables.pursuit_proposals.length, 4);
  assert.ok(backup.tables.proposal_templates.some((t: any) => t.id === tpl.id));
  assert.ok(backup.tables.proposal_templates.some((t: any) => t.id === DEFAULT_PROPOSAL_TEMPLATE_ID));
  const dry = await a.send("POST", "/api/backup/restore", { backup, dryRun: true });
  assert.equal(dry.statusCode, 200, dry.body);
  const restored = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().counts.proposal_templates, 2);
  assert.equal(restored.json().counts.pursuit_proposals, 4);
});

test("restore of backup without default template marks seed setting so ensure and rebuild stay no-ops", async () => {
  const source = await setup({ clientsEnabled: true });
  const srcAdmin = await login(source.app, ADMIN);
  const stripped = (await srcAdmin.get("/api/backup/export")).json();
  assert.equal(stripped.tables.proposal_templates.some((t: any) => t.id === DEFAULT_PROPOSAL_TEMPLATE_ID), false);
  assert.equal(stripped.tables.settings.some((s: any) => s.key === DEFAULTED_PROPOSAL_TEMPLATE_SETTING), false);

  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  assert.ok(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID));

  const restored = await a.send("POST", "/api/backup/restore", { backup: stripped, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID), undefined);
  assert.ok(db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING));

  const body = loadDefaultProposalTemplateBody();
  assert.equal(ensureDefaultProposalTemplate(db, body), false);
  await buildApp(loadConfig({}, { dbFile: ":memory:", logLevel: "silent", loginRateLimit: 1000 }), db);
  assert.equal(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID), undefined);
  assert.equal(ensureDefaultProposalTemplate(db, body), false);
});

test("after deleting seeded template, restore of stripped backup still blocks re-seed", async () => {
  const source = await setup({ clientsEnabled: true });
  const stripped = (await (await login(source.app, ADMIN)).get("/api/backup/export")).json();
  assert.equal(stripped.tables.proposal_templates.some((t: any) => t.id === DEFAULT_PROPOSAL_TEMPLATE_ID), false);

  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const body = loadDefaultProposalTemplateBody();
  assert.equal((await a.send("DELETE", `/api/proposal-templates/${DEFAULT_PROPOSAL_TEMPLATE_ID}`)).statusCode, 200);
  assert.ok(db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING));

  const restored = await a.send("POST", "/api/backup/restore", { backup: stripped, confirm: "RESTORE" });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(db.prepare("SELECT 1 AS ok FROM proposal_templates WHERE id = ?").get(DEFAULT_PROPOSAL_TEMPLATE_ID), undefined);
  assert.ok(db.prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(DEFAULTED_PROPOSAL_TEMPLATE_SETTING));
  assert.equal(ensureDefaultProposalTemplate(db, body), false);
});

test("proposal AI draft: 503 when AI is off, Admin/Editor only when on, always saves as Draft, respects maxInputChars", async () => {
  // 1) AI off -> 503
  {
    const { app } = await setup();
    const a = await login(app, ADMIN);
    const sec = (await a.send("POST", "/api/pursuits/o1/proposals", { kind: "RFI response", title: "Capabilities" })).json();
    const res = await a.send("POST", `/api/pursuits/o1/proposals/${sec.id}/ai-draft`, {});
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /AI features are turned off/);
  }

  // 2) AI on (mocked fetch, tight maxInputChars = 1500)
  const sentPrompts: string[] = [];
  const mockFetch = (async (_url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    sentPrompts.push(body.messages[0].content);
    return new Response(JSON.stringify({
      content: [{ type: "text", text: "Generated draft body for review." }],
      stop_reason: "end_turn",
      usage: { input_tokens: 120, output_tokens: 40 }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const { app, db } = await setup({}, {
    ai: { config: loadAiConfig({ AI_MAX_INPUT_CHARS: "1500" }), apiKey: () => "sk-ant-test-placeholder", fetch: mockFetch }
  });
  const a = await login(app, ADMIN);
  await addUser(db, "editor-ai@example.com", "Editor");
  await addUser(db, "member-ai@example.com", "Member");
  const e = await login(app, "editor-ai@example.com");
  const m = await login(app, "member-ai@example.com");

  const tpl = (await a.send("POST", "/api/proposal-templates", { name: "Long Template", body: "TEMPLATE_MARKER " + "Z".repeat(5000) })).json();
  const sec = (await a.send("POST", "/api/pursuits/o1/proposals", { kind: "Proposal", title: "Exec Summary", status: "Final", body: "Old" })).json();

  // Member gets 403 per aiRoleOk
  assert.equal((await m.send("POST", `/api/pursuits/o1/proposals/${sec.id}/ai-draft`, { templateId: tpl.id })).statusCode, 403);

  // Editor succeeds; prompt bounded to <= 1500 chars; saved status forced back to Draft
  const draftRes = await e.send("POST", `/api/pursuits/o1/proposals/${sec.id}/ai-draft`, { templateId: tpl.id });
  assert.equal(draftRes.statusCode, 200, draftRes.body);
  const out = draftRes.json();
  assert.equal(out.section.status, "Draft");
  assert.equal(out.section.body, "Generated draft body for review.");
  assert.equal(out.truncated, true);
  assert.equal(sentPrompts.length, 1);
  assert.ok(sentPrompts[0].length <= 1500, `prompt length ${sentPrompts[0].length} <= 1500`);
  assert.match(sentPrompts[0], /TEMPLATE_MARKER/);

  // Seeded default template id is accepted by ai-draft (mocked Anthropic; no live key)
  const rfi = (await a.send("POST", "/api/pursuits/o1/proposals", { kind: "RFI response", title: "RFI from default tpl" })).json();
  const fromDefault = await e.send("POST", `/api/pursuits/o1/proposals/${rfi.id}/ai-draft`, { templateId: DEFAULT_PROPOSAL_TEMPLATE_ID });
  assert.equal(fromDefault.statusCode, 200, fromDefault.body);
  assert.equal(fromDefault.json().section.status, "Draft");
  assert.match(sentPrompts[sentPrompts.length - 1], /IQ Sig proposal template|Executive Summary|\[Agency \/ Customer\]/);

  const usage = db.prepare("SELECT feature, status FROM ai_usage ORDER BY id DESC LIMIT 1").get() as any;
  assert.equal(usage.feature, "proposal_draft");
  assert.equal(usage.status, "ok");
});

test("GET /api/pursuits/:id/proposals enforces Member own-records-only (404, no leak), allows own pursuit, keeps Viewer read-all", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await addUser(db, "editor-own@example.com", "Editor");
  await addUser(db, "member-own@example.com", "Member");
  await addUser(db, "viewer-own@example.com", "Viewer");
  const e = await login(app, "editor-own@example.com");
  const m = await login(app, "member-own@example.com");
  const v = await login(app, "viewer-own@example.com");

  // Editor creates a pursuit and a 'White paper' section titled 'Secret section' with body 'hidden-body-text'
  const edPursuitRes = await e.send("POST", "/api/pursuits", { title: "Editor Secret Pursuit", agency: "DIU" });
  assert.equal(edPursuitRes.statusCode, 201, edPursuitRes.body);
  const edPursuit = edPursuitRes.json();
  const secRes = await e.send("POST", `/api/pursuits/${edPursuit.id}/proposals`, {
    kind: "White paper", title: "Secret section", body: "hidden-body-text", status: "Draft"
  });
  assert.equal(secRes.statusCode, 201, secRes.body);

  // Member GET on Editor's pursuit -> 404 { error: "Not found." } with no section data leaked
  const mBlocked = await m.get(`/api/pursuits/${edPursuit.id}/proposals`);
  assert.equal(mBlocked.statusCode, 404);
  assert.deepEqual(mBlocked.json(), { error: "Not found." });
  assert.equal(mBlocked.body.includes("Secret section"), false);
  assert.equal(mBlocked.body.includes("hidden-body-text"), false);

  // Member CAN read proposals on their own pursuit
  const mPursuitRes = await m.send("POST", "/api/pursuits", { title: "Member Own Pursuit", agency: "USAF" });
  assert.equal(mPursuitRes.statusCode, 201, mPursuitRes.body);
  const mPursuit = mPursuitRes.json();
  const mSecRes = await m.send("POST", `/api/pursuits/${mPursuit.id}/proposals`, {
    kind: "White paper", title: "Member Visible Section", body: "member-body-text", status: "Draft"
  });
  assert.equal(mSecRes.statusCode, 201, mSecRes.body);
  const mOwnGet = await m.get(`/api/pursuits/${mPursuit.id}/proposals`);
  assert.equal(mOwnGet.statusCode, 200, mOwnGet.body);
  assert.equal(mOwnGet.json().canEdit, true);
  assert.equal(mOwnGet.json().items.length, 1);
  assert.equal(mOwnGet.json().items[0].title, "Member Visible Section");

  // Viewer (read-all role) behavior unchanged: can read Editor's pursuit proposals, canEdit is false
  const vGet = await v.get(`/api/pursuits/${edPursuit.id}/proposals`);
  assert.equal(vGet.statusCode, 200, vGet.body);
  assert.equal(vGet.json().canEdit, false);
  assert.equal(vGet.json().items.length, 1);
  assert.equal(vGet.json().items[0].title, "Secret section");

  // Revoking Viewer read -> 403
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Viewer: { read: false } } })).statusCode, 200);
  assert.equal((await v.get(`/api/pursuits/${edPursuit.id}/proposals`)).statusCode, 403);
});
