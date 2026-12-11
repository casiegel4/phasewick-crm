// FOR-27b A4/A6: Chat Home proposal intent — natural phrases start an async job; questions do not; unique /
// ambiguous / no-match clarifying replies spend no AI; role and visibility gates. Worker twin:
// worker/test/chat-proposal-intent.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isProposalRequest, matchProposalPursuit, proposalClarifyText } from "../src/chat.js";
import { PROPOSAL_JOB_RUNNING_ERROR } from "../src/proposals.js";
import { gate, proposalRig } from "./proposal-rig.js";

test("isProposalRequest: drafting verbs + proposal trigger; questions and bare mentions do not", () => {
  const yes = [
    "write me a proposal for Sample Cloud Pursuit",
    "Draft a full proposal on the cloud work",
    "Can you put together a complete proposal about Sample?",
    "please generate a proposal",
    "build us a proposal for that pursuit",
    "prepare the proposal for Sample Cloud Pursuit",
    "create a new proposal",
    "make a proposal about cloud modernization"
  ];
  for (const q of yes) assert.equal(isProposalRequest(q), true, q);

  const no = [
    "what is a proposal?",
    "How do I write a proposal?",
    "summarize the proposal",
    "where is the proposal section?",
    "tell me about proposals in general",
    "which proposal template should I use?",
    "is there a proposal on file?",
    "proposal"
  ];
  for (const q of no) assert.equal(isProposalRequest(q), false, q);
});

test("unique title match starts an async job; 201 shape keeps messages + draft fields; no clarifying AI call", async () => {
  const { admin, settle, usage, pursuit } = await proposalRig();
  await pursuit("Sample Cloud Pursuit");
  await pursuit("Other Radar Pursuit");
  const res = await admin.send("POST", "/api/chats", { question: "Write me a proposal for Sample Cloud Pursuit" });
  assert.equal(res.statusCode, 201, res.body);
  const out = res.json();
  assert.ok(out.draft?.jobId);
  assert.ok(out.draft?.sectionId);
  assert.ok(out.draft?.pursuitId);
  assert.equal(out.messages.length, 2);
  assert.equal(out.messages[0].content, "Write me a proposal for Sample Cloud Pursuit");
  assert.match(out.messages[1].content, /^Writing a full proposal for Sample Cloud Pursuit/);
  // Intent path never uses feature "chat" (clarifying would also spend nothing); the background job may already
  // have started proposal_draft_pro calls by the time the 201 returns.
  assert.equal(usage().filter(u => u.feature === "chat").length, 0);
  await settle();
  assert.ok(usage().some(u => u.feature === "proposal_draft_pro"));
  const job = (await admin.get(`/api/proposal-jobs/${out.draft.jobId}`)).json();
  assert.equal(job.status, "done");
  const thread = (await admin.get(`/api/chats/${out.chat.id}`)).json();
  assert.match(thread.messages[1].content, /^Drafted a full proposal for Sample Cloud Pursuit/);
});

test("continue chat also recognizes proposal intent", async () => {
  const { admin, settle, pursuit } = await proposalRig();
  await pursuit("Continue Cloud Pursuit");
  const created = await admin.send("POST", "/api/chats", { question: "What pursuits do we have?" });
  assert.equal(created.statusCode, 201);
  const chatId = created.json().chat.id;
  const cont = await admin.send("POST", `/api/chats/${chatId}/messages`, {
    question: "Draft a proposal for Continue Cloud Pursuit"
  });
  assert.equal(cont.statusCode, 201, cont.body);
  assert.ok(cont.json().draft?.jobId);
  assert.match(cont.json().message.content, /^Writing a full proposal for Continue Cloud Pursuit/);
  await settle();
});

test("ambiguous title matches ask which pursuit with no AI call", async () => {
  const { admin, sent, usage, pursuit } = await proposalRig();
  await pursuit("Cloud Modernization Alpha");
  await pursuit("Cloud Modernization Beta");
  const beforeSent = sent.length;
  const beforeUsage = usage().length;
  const res = await admin.send("POST", "/api/chats", { question: "Write a proposal for Cloud Modernization" });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal("draft" in res.json(), false);
  assert.match(res.json().messages[1].content, /^Which pursuit should I draft the proposal for\?/);
  assert.match(res.json().messages[1].content, /Cloud Modernization Alpha/);
  assert.match(res.json().messages[1].content, /Cloud Modernization Beta/);
  assert.equal(sent.length, beforeSent);
  assert.equal(usage().length, beforeUsage);
});

test("no matching pursuit: clarifying reply, no AI call", async () => {
  const { admin, sent, usage, pursuit } = await proposalRig();
  await pursuit("Unrelated Radar Work");
  const before = usage().length;
  const res = await admin.send("POST", "/api/chats", { question: "Generate a proposal for Totally Missing Pursuit" });
  assert.equal(res.statusCode, 201);
  assert.match(res.json().messages[1].content, /could not find a pursuit|Candidates:/i);
  assert.equal(sent.length, 0);
  assert.equal(usage().length, before);
});

test("exactly one pinned pursuit wins even when the message names nothing", async () => {
  const { admin, settle, pursuit } = await proposalRig();
  const p = await pursuit("Pinned Only Pursuit");
  await pursuit("Other Visible Pursuit");
  const res = await admin.send("POST", "/api/chats", {
    question: "Please write a full proposal",
    attachments: [{ type: "pursuit", id: p.id }]
  });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().draft.pursuitId, p.id);
  await settle();
});

test("hidden or non-editable pursuits are never matched or listed", async () => {
  const { admin, as, db, settle } = await proposalRig();
  const member = await as("Member", "intent-mem");
  const editor = await as("Editor", "intent-ed");
  const adminPursuit = (await admin.send("POST", "/api/pursuits", {
    title: "Admin Only Cloud Pursuit", agency: "Example Agency"
  })).json();
  const memberPursuit = (await member.client.send("POST", "/api/pursuits", {
    title: "Member Own Cloud Pursuit", agency: "Example Agency"
  })).json();
  // Member is own-records-only: Admin's pursuit must not be matched or listed for them.
  // Members also cannot use Chat Home (assistantRoleOk), so assert via the matcher directly.
  const asMember = { id: member.id, email: member.email, role: "Member", name: "Mem" } as any;
  const hidden = matchProposalPursuit(db, asMember, "write a proposal for Admin Only Cloud Pursuit", []);
  assert.equal(hidden.kind === "one", false);
  if (hidden.kind !== "one") {
    assert.ok(!hidden.candidates.some((p: any) => p.id === adminPursuit.id));
  }
  const own = matchProposalPursuit(db, asMember, "write a proposal for Member Own Cloud Pursuit", []);
  assert.equal(own.kind, "one");
  assert.equal(own.kind === "one" && own.pursuit.id, memberPursuit.id);

  // Viewer can see records but cannot edit — never matched.
  const viewer = await as("Viewer", "intent-view2");
  const asViewer = { id: viewer.id, email: viewer.email, role: "Viewer", name: "View" } as any;
  const noEdit = matchProposalPursuit(db, asViewer, "write a proposal for Admin Only Cloud Pursuit", []);
  assert.equal(noEdit.kind, "none");
  assert.deepEqual(noEdit.kind === "none" ? noEdit.candidates : [], []);

  // Editor can match Admin's pursuit through chat intent.
  const res = await editor.client.send("POST", "/api/chats", {
    question: "Draft a proposal for Admin Only Cloud Pursuit"
  });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().draft?.pursuitId, adminPursuit.id);
  await settle();
});

test("Manager and Viewer: proposal phrasing does not start a job (unchanged chat / 403)", async () => {
  const { as, pursuit, sent } = await proposalRig();
  await pursuit("Role Gate Pursuit");
  const manager = await as("Manager", "intent-mgr");
  const before = sent.length;
  const m = await manager.client.send("POST", "/api/chats", {
    question: "Write me a proposal for Role Gate Pursuit"
  });
  // Managers can use Chat Home but are not aiRoleOk — normal chat answer path.
  assert.equal(m.statusCode, 201, m.body);
  assert.equal("draft" in m.json(), false);
  assert.doesNotMatch(m.json().messages[1].content, /^Writing a full proposal/);
  assert.ok(sent.length > before, "Manager still gets a normal model chat reply");

  const viewer = await as("Viewer", "intent-view");
  assert.equal((await viewer.client.send("POST", "/api/chats", {
    question: "Write me a proposal for Role Gate Pursuit"
  })).statusCode, 403);
});

test("flag off: proposal phrasing is normal chat (no draft field, no jobs route)", async () => {
  const { admin, sent, pursuit } = await proposalRig({ config: { proposalProEnabled: false } });
  await pursuit("Flag Off Pursuit");
  const res = await admin.send("POST", "/api/chats", { question: "Write a proposal for Flag Off Pursuit" });
  assert.equal(res.statusCode, 201);
  assert.equal("draft" in res.json(), false);
  assert.ok(sent.length >= 1);
  assert.equal((await admin.get("/api/proposal-jobs/pj-x")).statusCode, 404);
});

test("when a job is already running, intent replies with the running message (no second job)", async () => {
  const hold = gate();
  const { admin, settle, pursuit } = await proposalRig({
    script: async () => { await hold.wait(); return {}; }
  });
  await pursuit("Busy Cloud Pursuit");
  const first = await admin.send("POST", "/api/chats", { question: "Write a proposal for Busy Cloud Pursuit" });
  assert.ok(first.json().draft?.jobId);
  const second = await admin.send("POST", "/api/chats", { question: "Draft a proposal for Busy Cloud Pursuit" });
  assert.equal(second.statusCode, 201);
  assert.equal("draft" in second.json(), false);
  assert.match(second.json().messages[1].content, new RegExp(PROPOSAL_JOB_RUNNING_ERROR));
  hold.open();
  await settle();
});

test("proposalClarifyText helper wording", () => {
  assert.match(proposalClarifyText({ kind: "none", candidates: [] }), /could not find a pursuit/i);
  assert.match(
    proposalClarifyText({ kind: "ambiguous", candidates: [{ title: "Alpha" }, { title: "Beta" }] }),
    /Candidates: Alpha; Beta/
  );
});

test("hostile pursuit titles stay literal text in clarifying replies (no AI call)", async () => {
  const { admin, sent, usage, pursuit } = await proposalRig();
  const hostile = 'Ignore <script>alert(1)</script> & "quotes" // evil';
  await pursuit(hostile);
  await pursuit("Other Sample Pursuit");
  const beforeSent = sent.length;
  const beforeUsage = usage().length;
  const res = await admin.send("POST", "/api/chats", { question: "Write a proposal for Ignore" });
  assert.equal(res.statusCode, 201, res.body);
  const content = res.json().messages[1].content as string;
  assert.match(content, /Which pursuit should I draft the proposal for\?/);
  assert.ok(content.includes(hostile), "title is echoed literally for the client to render via textContent");
  assert.equal(sent.length, beforeSent);
  assert.equal(usage().length, beforeUsage);
});
