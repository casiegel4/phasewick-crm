// FOR-27b A3/A6: async pro draft jobs — 202 lifecycle, polling, owner-only 404, role/CSRF gates, one-running-job
// 409, stale-job read, waitUntil handoff, backup export-without-restore. Worker twin: worker/test/proposal-jobs.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RESTORE_TABLES } from "../src/backup.js";
import {
  PROPOSAL_JOB_RUNNING_ERROR, PROPOSAL_JOB_STALE_EMPTY_MESSAGE, PROPOSAL_JOB_STALE_MESSAGE,
  PROPOSAL_PRO_SECTIONS, proposalJobChatText
} from "../src/proposals.js";
import { draftUrl, gate, proposalRig, signedOut } from "./proposal-rig.js";

const H = PROPOSAL_PRO_SECTIONS;

test("migration 041 is additive only", () => {
  const sql = fs.readFileSync(new URL("../migrations/041_proposal_jobs.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS proposal_draft_jobs\b/);
  assert.match(sql, /status IN \('running',\s*'done',\s*'partial',\s*'failed'\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS proposal_draft_jobs_one_running\b/);
  assert.match(sql, /WHERE status = 'running'/);
});

test("async ai-draft: 202 + jobId, waitUntil gets the promise, poll reaches done with progressive steps", async () => {
  const { admin, promises, settle, pursuitWithSection, sectionBody } = await proposalRig();
  const { p, s } = await pursuitWithSection();
  assert.equal(promises.length, 0);
  const res = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  assert.equal(res.statusCode, 202, res.body);
  const { jobId, sectionId, pursuitId, status } = res.json();
  assert.equal(status, "running");
  assert.equal(sectionId, s.id);
  assert.equal(pursuitId, p.id);
  assert.equal(typeof jobId, "string");
  assert.equal(promises.length, 1, "waitUntil receives the job promise");

  const mid = await admin.get(`/api/proposal-jobs/${jobId}`);
  assert.equal(mid.statusCode, 200);
  const midBody = mid.json();
  assert.equal(midBody.id, jobId);
  assert.ok(["running", "done"].includes(midBody.status));
  assert.equal(midBody.total, 8);
  assert.equal(midBody.pursuitId, p.id);
  assert.equal(midBody.sectionId, s.id);
  assert.equal(midBody.chatId, null);
  assert.ok(Array.isArray(midBody.missing));

  await settle();
  const done = await admin.get(`/api/proposal-jobs/${jobId}`);
  assert.equal(done.statusCode, 200);
  assert.deepEqual(done.json(), {
    id: jobId, status: "done", step: 8, total: 8, message: "The full proposal draft is ready.",
    missing: [], pursuitId: p.id, sectionId: s.id, chatId: null
  });
  for (const h of H) assert.match(sectionBody(s.id), new RegExp(`## ${h}\\n`));
});

test("flag off: no /api/proposal-jobs route; async is ignored (sync legacy)", async () => {
  const { admin, sent, pursuitWithSection } = await proposalRig({ config: { proposalProEnabled: false } });
  const { p, s } = await pursuitWithSection();
  assert.equal((await admin.get("/api/proposal-jobs/pj-nope")).statusCode, 404);
  const res = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(sent.length, 1, "legacy single call when flag off");
  assert.equal("jobId" in res.json(), false);
});

test("GET /api/proposal-jobs/:id: owner-only 404, Viewer/Manager 403, signed-out 401", async () => {
  const { admin, as, settle, pursuitWithSection } = await proposalRig();
  const { p, s } = await pursuitWithSection();
  const start = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  const jobId = start.json().jobId;
  await settle();

  const editor = await as("Editor", "jobs-ed");
  assert.equal((await editor.client.get(`/api/proposal-jobs/${jobId}`)).statusCode, 404);
  assert.deepEqual((await editor.client.get(`/api/proposal-jobs/${jobId}`)).json(), { error: "Not found." });
  assert.deepEqual((await admin.get("/api/proposal-jobs/pj-missing")).json(), { error: "Not found." });

  for (const role of ["Manager", "Viewer"] as const) {
    const u = await as(role, `jobs-${role.toLowerCase()}`);
    const r = await u.client.get(`/api/proposal-jobs/${jobId}`);
    assert.equal(r.statusCode, 403, role);
    assert.equal(r.json().code, "forbidden");
  }
  assert.equal((await signedOut((await proposalRig()).app, "GET", `/api/proposal-jobs/${jobId}`)).statusCode, 401);
});

test("async ai-draft: CSRF required; Viewer/Manager cannot start; Member without edit gets 404", async () => {
  const { app, admin, as, pursuitWithSection } = await proposalRig();
  const { p, s } = await pursuitWithSection();
  const noCsrf = await app.inject({
    method: "POST", url: draftUrl(p.id, s.id), payload: { style: "pro", async: true },
    cookies: { iqsig_sid: admin.sid }
  });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");

  for (const role of ["Manager", "Viewer"] as const) {
    const u = await as(role, `start-${role.toLowerCase()}`);
    const r = await u.client.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
    assert.equal(r.statusCode, 403, role);
  }
  const member = await as("Member", "jobs-mem");
  const own = await member.client.send("POST", "/api/pursuits", { title: "Member Own Pursuit", agency: "Example Agency" });
  const ownP = own.json();
  const ownS = (await member.client.send("POST", `/api/pursuits/${ownP.id}/proposals`, { kind: "Proposal", title: "Vol" })).json();
  // Member is not aiRoleOk → 403 (same as sync ai-draft).
  assert.equal((await member.client.send("POST", draftUrl(ownP.id, ownS.id), { style: "pro", async: true })).statusCode, 403);
  assert.equal((await member.client.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true })).statusCode, 403);
});

test("one running job per user: second async start is 409; after settle a new job is allowed", async () => {
  const hold = gate();
  let held = false;
  const { admin, settle, pursuitWithSection } = await proposalRig({
    script: async i => {
      if (i === 0 && !held) { held = true; await hold.wait(); }
      return {};
    }
  });
  const a = await pursuitWithSection("Job A Pursuit");
  const b = await pursuitWithSection("Job B Pursuit");
  const first = await admin.send("POST", draftUrl(a.p.id, a.s.id), { style: "pro", async: true });
  assert.equal(first.statusCode, 202);
  const second = await admin.send("POST", draftUrl(b.p.id, b.s.id), { style: "pro", async: true });
  assert.equal(second.statusCode, 409);
  assert.deepEqual(second.json(), { error: PROPOSAL_JOB_RUNNING_ERROR });
  hold.open();
  await settle();
  const third = await admin.send("POST", draftUrl(b.p.id, b.s.id), { style: "pro", async: true });
  assert.equal(third.statusCode, 202, third.body);
  await settle();
});

test("one-running UNIQUE index: a pre-inserted running row blocks async start (race-proof)", async () => {
  const { admin, db, pursuitWithSection } = await proposalRig();
  const { p, s } = await pursuitWithSection("Unique Race Pursuit");
  const adminId = (db.prepare("SELECT id FROM users WHERE lower(email) = lower(?)").get("admin@example.com") as any)?.id
    ?? (db.prepare("SELECT id FROM users ORDER BY id ASC LIMIT 1").get() as any).id;
  db.prepare(`INSERT INTO proposal_draft_jobs (id, user_id, pursuit_id, section_id, chat_id, status, step, total, message, missing_json)
    VALUES ('pj_race_blocker', ?, ?, ?, NULL, 'running', 1, 8, 'Writing…', '[]')`).run(adminId, p.id, s.id);
  const blocked = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  assert.equal(blocked.statusCode, 409);
  assert.deepEqual(blocked.json(), { error: PROPOSAL_JOB_RUNNING_ERROR });
  // A second running insert for the same user must fail at the database.
  assert.throws(() => {
    db.prepare(`INSERT INTO proposal_draft_jobs (id, user_id, pursuit_id, section_id, status, step, total, message, missing_json)
      VALUES ('pj_race_two', ?, ?, ?, 'running', 0, 8, 'x', '[]')`).run(adminId, p.id, s.id);
  }, /UNIQUE|constraint/i);
});

test("stale running job with written sections reads as partial; empty stale job as failed", async () => {
  const { admin, db, settle, pursuitWithSection, sectionBody } = await proposalRig();
  const { p, s } = await pursuitWithSection();
  const start = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  const jobId = start.json().jobId;
  await settle();
  // Force a fake 'running' row with old updated_at and a partial body (isolate died mid-run).
  // step=3 mimics "currently writing section 3" while only 2 sections were saved — missing must come from the body.
  db.prepare("UPDATE pursuit_proposals SET body = ? WHERE id = ?").run("## Executive Summary\n\nKept.\n\n## Understanding of the Need\n\nKept too.", s.id);
  db.prepare(`UPDATE proposal_draft_jobs SET status = 'running', step = 3, message = 'Writing section 3 of 8.', missing_json = ?,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-200 seconds') WHERE id = ?`)
    .run(JSON.stringify(H.slice(3)), jobId);
  const partial = await admin.get(`/api/proposal-jobs/${jobId}`);
  assert.equal(partial.statusCode, 200);
  assert.equal(partial.json().status, "partial");
  assert.equal(partial.json().message, PROPOSAL_JOB_STALE_MESSAGE);
  assert.equal(partial.json().step, 2, "stale settle stores finished count from the body");
  assert.deepEqual(partial.json().missing, H.slice(2));
  assert.match(sectionBody(s.id), /## Executive Summary/);

  const empty = await pursuitWithSection("Empty Stale Pursuit");
  const start2 = await admin.send("POST", draftUrl(empty.p.id, empty.s.id), { style: "pro", async: true });
  const job2 = start2.json().jobId;
  await settle();
  db.prepare("UPDATE pursuit_proposals SET body = '' WHERE id = ?").run(empty.s.id);
  db.prepare(`UPDATE proposal_draft_jobs SET status = 'running', step = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-200 seconds') WHERE id = ?`)
    .run(job2);
  const failed = await admin.get(`/api/proposal-jobs/${job2}`);
  assert.equal(failed.json().status, "failed");
  assert.equal(failed.json().message, PROPOSAL_JOB_STALE_EMPTY_MESSAGE);
});

test("async chat draft-proposal: 202 + Writing message, then assistant message rewritten on done", async () => {
  const { admin, settle, pursuit } = await proposalRig();
  const p = await pursuit("Chat Draft Pursuit");
  const res = await admin.send("POST", "/api/chats/draft-proposal", { pursuitId: p.id, async: true });
  assert.equal(res.statusCode, 202, res.body);
  const out = res.json();
  assert.equal(out.status, "running");
  assert.ok(out.jobId);
  assert.match(out.message.content, /^Writing a full proposal for Chat Draft Pursuit/);
  assert.ok(out.chat?.id);
  assert.equal(out.messages.length, 2);
  await settle();
  const job = (await admin.get(`/api/proposal-jobs/${out.jobId}`)).json();
  assert.equal(job.status, "done");
  assert.equal(job.chatId, out.chat.id);
  const thread = (await admin.get(`/api/chats/${out.chat.id}`)).json();
  assert.match(thread.messages[1].content, /^Drafted a full proposal for Chat Draft Pursuit/);
});

test("async job that fails on the first call: job failed, empty Full proposal removed (chat path)", async () => {
  const { admin, settle, db, pursuit } = await proposalRig({ script: () => ({ status: 500 }) });
  const p = await pursuit("Fail First Pursuit");
  const res = await admin.send("POST", "/api/chats/draft-proposal", { pursuitId: p.id, async: true });
  assert.equal(res.statusCode, 202);
  const { jobId, sectionId, chat } = res.json();
  await settle();
  const job = (await admin.get(`/api/proposal-jobs/${jobId}`)).json();
  assert.equal(job.status, "failed");
  assert.equal(db.prepare("SELECT 1 FROM pursuit_proposals WHERE id = ?").get(sectionId), undefined);
  const thread = (await admin.get(`/api/chats/${chat.id}`)).json();
  assert.match(thread.messages[1].content, /^Could not draft a full proposal for Fail First Pursuit/);
});

test("partial async run: job status partial and chat text lists missing sections", async () => {
  const { admin, settle, pursuit } = await proposalRig({ script: i => (i === 2 ? { status: 500 } : {}) });
  const p = await pursuit("Partial Job Pursuit");
  const res = await admin.send("POST", "/api/chats/draft-proposal", { pursuitId: p.id, async: true });
  const { jobId, chat } = res.json();
  await settle();
  const job = (await admin.get(`/api/proposal-jobs/${jobId}`)).json();
  assert.equal(job.status, "partial");
  assert.deepEqual(job.missing, H.slice(2));
  const thread = (await admin.get(`/api/chats/${chat.id}`)).json();
  assert.equal(thread.messages[1].content, proposalJobChatText("Partial Job Pursuit", job));
  assert.match(thread.messages[1].content, /missing: Technical Approach/);
});

test("backup export includes proposal_draft_jobs; restore leaves them alone", async () => {
  const { admin, db, settle, pursuitWithSection } = await proposalRig();
  const { p, s } = await pursuitWithSection();
  const start = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  await settle();
  const before = db.prepare("SELECT id, status FROM proposal_draft_jobs ORDER BY id").all();
  assert.ok(before.length >= 1);
  const backup = (await admin.get("/api/backup/export")).json();
  assert.ok(Array.isArray(backup.tables.proposal_draft_jobs));
  assert.ok(backup.tables.proposal_draft_jobs.some((r: any) => r.id === start.json().jobId));
  assert.ok(!(RESTORE_TABLES as readonly string[]).includes("proposal_draft_jobs"));
  const restore = await admin.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(restore.statusCode, 200, restore.body);
  assert.deepEqual(db.prepare("SELECT id, status FROM proposal_draft_jobs ORDER BY id").all(), before);
});

test("without waitUntil hook the async job still completes (floating promise)", async () => {
  const { admin, pursuitWithSection, sectionBody } = await proposalRig({ waitUntil: false });
  const { p, s } = await pursuitWithSection();
  const res = await admin.send("POST", draftUrl(p.id, s.id), { style: "pro", async: true });
  assert.equal(res.statusCode, 202);
  const jobId = res.json().jobId;
  for (let i = 0; i < 100; i++) {
    const j = (await admin.get(`/api/proposal-jobs/${jobId}`)).json();
    if (j.status === "done") {
      assert.match(sectionBody(s.id), /## Compliance Notes/);
      return;
    }
    await new Promise(r => setTimeout(r, 20));
  }
  assert.fail("job never reached done");
});
