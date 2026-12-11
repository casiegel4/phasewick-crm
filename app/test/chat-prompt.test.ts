// Chat Home system prompt quality (CHAT_HOME_ENABLED): buildChatSystem date block, relative due labels in
// context, formatting/tone rules, injectable clock. Complements app/test/chat.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, login, setup, type Client } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../src/ai.js";
import {
  CHAT_SYSTEM, buildChatContext, buildChatSystem, nyCalendarDate, relativeDayLabel
} from "../src/chat.js";
import type { SessionUser } from "../src/records.js";
import type { Config } from "../src/config.js";

const KEY = "test-key-not-real";
// Friday, December 4, 2026, 11:16 PM EST
const FIXED_MS = Date.parse("2026-12-05T04:16:00.000Z");
const FIXED = new Date(FIXED_MS);

interface Sent { url: string; headers: Record<string, string>; body: any }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const modelSays = (text: string) => json({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 400, output_tokens: 50 }
});

async function rig(o: {
  chatHomeEnabled?: boolean;
  configOverrides?: Partial<Config>;
  aiConfig?: Partial<AiConfig>;
  now?: () => number;
} = {}) {
  const sent: Sent[] = [];
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push({ url: String(_url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body) });
    return modelSays("Answer.");
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: { ...loadAiConfig({}), ...o.aiConfig },
    apiKey: () => KEY,
    fetch,
    now: o.now ?? (() => FIXED_MS)
  };
  const { app, db } = await setup(
    { chatHomeEnabled: o.chatHomeEnabled ?? true, ...o.configOverrides },
    { ai: deps }
  );
  const admin = await login(app, ADMIN);
  const create = (question: string, as_: Client = admin) => as_.send("POST", "/api/chats", { question });
  return { app, db, sent, admin, create };
}

test("relativeDayLabel: in N days / overdue by N days / today for a fixed America/New_York clock", () => {
  assert.equal(nyCalendarDate(FIXED), "2026-12-04");
  assert.equal(relativeDayLabel("2026-12-04", FIXED), "(today)");
  assert.equal(relativeDayLabel("2026-12-07", FIXED), "(in 3 days)");
  assert.equal(relativeDayLabel("2026-12-01", FIXED), "(overdue by 3 days)");
  assert.equal(relativeDayLabel("2026-12-05", FIXED), "(in 1 day)");
  assert.equal(relativeDayLabel("2026-12-03", FIXED), "(overdue by 1 day)");
  assert.equal(relativeDayLabel("2026-12-10T10:00", FIXED), "(in 6 days)");
  assert.equal(relativeDayLabel("not-a-date", FIXED), "");
});

test("relativeDayLabel / nyCalendarDate: the day flips at midnight America/New_York, not UTC", () => {
  // 11:59:59 PM EST Dec 4 is already Dec 5 in UTC; ET is still Dec 4.
  const beforeMidnight = new Date("2026-12-05T04:59:59.000Z");
  const atMidnight = new Date("2026-12-05T05:00:00.000Z");
  assert.equal(nyCalendarDate(beforeMidnight), "2026-12-04");
  assert.equal(nyCalendarDate(atMidnight), "2026-12-05");
  assert.equal(relativeDayLabel("2026-12-05", beforeMidnight), "(in 1 day)");
  assert.equal(relativeDayLabel("2026-12-05", atMidnight), "(today)");
  assert.equal(relativeDayLabel("2026-12-04", atMidnight), "(overdue by 1 day)");
  // 8 PM EST Dec 4 is 01:00 UTC Dec 5: a UTC-based label would wrongly say "today" for Dec 5.
  assert.equal(relativeDayLabel("2026-12-05", new Date("2026-12-05T01:00:00.000Z")), "(in 1 day)");
});

test("relativeDayLabel stays whole-day correct across both DST transitions (America/New_York)", () => {
  // Spring forward, Sun Mar 14 2027 (23-hour day). 11:59 PM EDT Mar 14 = 03:59 UTC Mar 15.
  assert.equal(relativeDayLabel("2027-03-15", new Date("2027-03-14T03:30:00.000Z")), "(in 2 days)"); // 10:30 PM EST Mar 13
  assert.equal(relativeDayLabel("2027-03-15", new Date("2027-03-15T03:59:00.000Z")), "(in 1 day)");
  assert.equal(relativeDayLabel("2027-03-15", new Date("2027-03-15T04:00:00.000Z")), "(today)"); // midnight EDT
  assert.equal(relativeDayLabel("2027-03-21", new Date("2027-03-14T12:00:00.000Z")), "(in 7 days)");
  // Fall back, Sun Nov 1 2026 (25-hour day). 11:59 PM EST Nov 1 = 04:59 UTC Nov 2.
  assert.equal(relativeDayLabel("2026-11-02", new Date("2026-11-02T04:59:00.000Z")), "(in 1 day)");
  assert.equal(relativeDayLabel("2026-11-02", new Date("2026-11-02T05:00:00.000Z")), "(today)"); // midnight EST
  assert.equal(relativeDayLabel("2026-10-25", new Date("2026-11-01T12:00:00.000Z")), "(overdue by 7 days)");
});

test("buildChatSystem shows EDT in summer and EST in winter, always with the ET calendar date", () => {
  const summer = buildChatSystem(new Date("2026-07-04T16:00:00.000Z"));
  assert.match(summer, /Current date and time: Saturday, July 4, 2026, 12:00 PM EDT \(America\/New_York\)/);
  assert.match(summer, /Today's date is 2026-07-04\./);
  // 12:30 AM UTC Jan 1 is still Dec 31 in New York.
  const nye = buildChatSystem(new Date("2027-01-01T00:30:00.000Z"));
  assert.match(nye, /Thursday, December 31, 2026, 7:30 PM EST/);
  assert.match(nye, /Today's date is 2026-12-31\./);
});

test("buildChatSystem: fixed clock, America/New_York, never-say-cannot-confirm, tone and formatting rules; keeps CHAT_SYSTEM", () => {
  const system = buildChatSystem(FIXED);
  assert.ok(system.startsWith(CHAT_SYSTEM));
  assert.match(system, /Current date and time: Friday, December 4, 2026, 11:16 PM EST \(America\/New_York\)/);
  assert.match(system, /Today's date is 2026-12-04/);
  assert.match(system, /America\/New_York/);
  assert.match(system, /Never say you cannot confirm today's date/i);
  assert.match(system, /due in N days/);
  assert.match(system, /overdue by N days/);
  assert.match(system, /Lead with the answer/);
  assert.match(system, /no "As an AI"/);
  assert.match(system, /\*\*bold\*\*/);
  assert.match(system, /"- " bullets/);
  assert.match(system, /"1\. " numbered lists/);
  assert.match(system, /no headings, tables, code fences, HTML, or links/);
  assert.match(system, /\[S1\]/);
  // Existing safety rules still present via CHAT_SYSTEM prefix.
  assert.match(system, /UNTRUSTED DATA/);
  assert.match(system, /You have no tools/);
  assert.match(system, /Never invent/);
});

test("buildChatContext annotates pursuit due, Q&A cutoff, calendar, follow-up and respond-by with relative labels", async () => {
  const { app, db, admin } = await rig();
  const pursuit = (await admin.send("POST", "/api/pursuits", {
    title: "Prompt Due Pursuit",
    agency: "DoD",
    due: "2026-12-07",
    qaCutoff: "2026-12-01"
  })).json();
  assert.ok(pursuit.id);
  const fu = await admin.send("POST", "/api/followups", { text: "Call the CO", due: "2026-12-04", type: "Call", pursuit: pursuit.id });
  assert.equal(fu.statusCode, 201, fu.body);
  const rb = await admin.send("POST", "/api/responses", { kind: "RFI", title: "RFI Alpha", due: "2026-12-10T10:00", owner: "JM", status: "Drafting" });
  assert.equal(rb.statusCode, 201, rb.body);

  const adminId = (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as { id: number }).id;
  const user: SessionUser = { id: adminId, email: ADMIN, name: "admin", role: "Admin", isOwner: true };
  const ctx = buildChatContext(db, user, "Prompt Due Pursuit Q&A cutoff Call the CO", { maxChars: 12000, now: FIXED });
  assert.match(ctx.text, /Due: 2026-12-07 \(in 3 days\)/);
  assert.match(ctx.text, /Q&A cutoff: 2026-12-01 \(overdue by 3 days\)/);
  assert.match(ctx.text, /Proposal due 2026-12-07 \(in 3 days\)/);
  assert.match(ctx.text, /Q&A cutoff 2026-12-01 \(overdue by 3 days\)/);
  assert.match(ctx.text, /Call the CO: Due: 2026-12-04 \(today\)/);

  // Respond-by items store due as YYYY-MM-DDTHH:MM; relative label still uses the calendar day.
  const rbCtx = buildChatContext(db, user, "RFI Alpha respond-by due", { maxChars: 12000, now: FIXED });
  assert.match(rbCtx.text, /Due: 2026-12-10T10:00 \(in 6 days\)/);
  void app;
});

test("fake AI runtime receives buildChatSystem(now) with the injected clock", async () => {
  const { create, sent } = await rig({ now: () => FIXED_MS });
  const res = await create("What pursuits are due soon?");
  assert.equal(res.statusCode, 201);
  assert.equal(sent.length, 1);
  const system = String(sent[0].body.system);
  assert.match(system, /Current date and time: Friday, December 4, 2026, 11:16 PM EST \(America\/New_York\)/);
  assert.match(system, /Today's date is 2026-12-04/);
  assert.match(system, /Never say you cannot confirm today's date/i);
  assert.match(system, /Allowed formatting is only \*\*bold\*\*/);
  assert.equal(system, buildChatSystem(FIXED));
});
