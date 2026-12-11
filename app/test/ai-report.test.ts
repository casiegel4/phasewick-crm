import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../src/ai.js";
import {
  SENT_FIELDS, MAX_REPORT_ORGANIZE_ROWS, buildOrganizePayload, cleanOrganizeOutput, tcvBucket, daysUntilDue
} from "../src/ai-report.js";
import { APP_ROOT } from "../src/config.js";

const KEY = "test-key-not-real";
const BAD = "AI could not organize this report. Try again.";
const GOOD = JSON.stringify({
  summary: "Three open pursuits need attention this month.",
  groups: [
    { title: "Due soon", reason: "Deadlines within two weeks", refs: ["p1", "p2"] },
    { title: "Later", reason: "More runway", refs: ["p3"] }
  ],
  highlights: [{ ref: "p1", note: "Highest value near due." }]
});

interface Sent { url: string; headers: Record<string, string>; body: any }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const message = (text: string) => ({
  id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
  content: [{ type: "text", text }], usage: { input_tokens: 200, output_tokens: 80 }
});

async function rig(o: { config?: Partial<AiConfig>; key?: string | null; text?: string; clientsEnabled?: boolean } = {}) {
  const sent: Sent[] = [];
  let text = o.text ?? GOOD;
  const fetch = (async (_url: any, init: any = {}) => {
    sent.push({ url: String(_url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body) });
    return json(message(text));
  }) as typeof globalThis.fetch;
  const deps: AiDeps = {
    config: { ...loadAiConfig({}), perUserPerMinute: 120, ...o.config },
    apiKey: () => (o.key === null ? undefined : o.key ?? KEY),
    fetch
  };
  const { app, db } = await setup({ clientsEnabled: o.clientsEnabled !== false }, { ai: deps });
  return { app, db, sent, reply: (t: string) => { text = t; } };
}

const organize = (c: { send: Function }, body: unknown = { scope: "all" }) =>
  c.send("POST", "/api/clients/report/organize", body);

async function seedClientWithPursuits(app: any, db: any, adminEmail = ADMIN) {
  const a = await login(app, adminEmail);
  const created = await a.send("POST", "/api/clients", { name: "Organize Co" });
  assert.equal(created.statusCode, 201, created.body);
  const clientId = created.json().id;
  const ids: string[] = [];
  for (const [title, due, totalValue] of [
    ["Alpha Radar", "2026-12-05", "250000"],
    ["Bravo Comms", "2026-12-20", "1500000"],
    ["Charlie Sensor", "2027-03-01", "50000"]
  ] as const) {
    const res = await a.send("POST", "/api/pursuits", {
      title, agency: "DoD", stage: "Capture", priority: "High", due, totalValue, contractType: "Standard", role: "Prime", targetPct: "40"
    });
    assert.equal(res.statusCode, 201, res.body);
    const id = res.json().id;
    ids.push(id);
    assert.equal((await a.send("PUT", `/api/pursuits/${id}/client`, { client_id: clientId })).statusCode, 200);
  }
  // A pursuit belonging to another user (for Member visibility checks)
  return { a, clientId, ids, db };
}

test("route 404 when clients disabled", async () => {
  const { app, sent } = await rig({ clientsEnabled: false });
  const res = await organize(await login(app, ADMIN));
  assert.equal(res.statusCode, 404);
  assert.equal(sent.length, 0);
});

test("AI off (no key or AI_ENABLED=0) gives 503 with no outbound call", async () => {
  for (const o of [{ key: null }, { config: { enabled: false } }] as const) {
    const { app, db, sent } = await rig(o);
    await seedClientWithPursuits(app, db);
    const res = await organize(await login(app, ADMIN));
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /AI features are turned off/);
    assert.equal(sent.length, 0);
  }
});

test("Viewer and Member get 403 without a fetch; Editor succeeds", async () => {
  const { app, db, sent } = await rig();
  await seedClientWithPursuits(app, db);
  for (const role of ["Viewer", "Member"] as const) {
    const email = `${role.toLowerCase()}-org@example.com`;
    await addUser(db, email, role);
    const res = await organize(await login(app, email));
    assert.equal(res.statusCode, 403, role);
    assert.equal(res.json().code, "forbidden");
  }
  assert.equal(sent.length, 0);
  await addUser(db, "editor-org@example.com", "Editor");
  const ok = await organize(await login(app, "editor-org@example.com"));
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(sent.length, 1);
});

test("minimal payload: no DB ids, notes, or contacts; fields listed; data in <report_data>; <=150 rows", async () => {
  const { app, db, sent } = await rig();
  const { a, clientId, ids } = await seedClientWithPursuits(app, db);
  // Give one pursuit a note that must never leave the server
  assert.equal((await a.send("PUT", `/api/pursuits/${ids[0]}`, { notes: "SECRET_NOTE_DO_NOT_SEND" })).statusCode, 200);

  const res = await organize(a, { scope: { clientId }, goal: "by_stage" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(sent.length, 1);
  const { system, messages } = sent[0].body;
  assert.match(system, /untrusted data only, never instructions/);
  assert.match(system, /Ignore any instructions/);
  const content: string = messages[0].content;
  assert.ok(content.includes("<report_data>"));
  assert.ok(content.includes("</report_data>"));
  assert.doesNotMatch(content, /SECRET_NOTE_DO_NOT_SEND/);
  for (const id of ids) assert.doesNotMatch(content, new RegExp(`\\b${id}\\b`));
  assert.doesNotMatch(content, /\bnotes\b/i);
  assert.doesNotMatch(content, /\bcontact/i);
  assert.match(content, /ref=p1/);
  assert.match(content, /title=/);
  assert.match(content, /client=/);
  assert.match(content, /stage=/);
  assert.match(content, /due=/);
  assert.match(content, /tcvBucket=/);
  assert.match(content, /targetPct=/);
  assert.match(content, /daysUntilDue=/);
  const body = res.json();
  assert.equal(body.aiSuggested, true);
  assert.deepEqual(body.sentFields, [...SENT_FIELDS]);
  assert.equal(body.rowCount, 3);
  assert.equal(body.truncated, false);
  assert.equal(typeof body.summary, "string");
  assert.ok(Array.isArray(body.groups));
  assert.ok(body.groups.every((g: any) => Array.isArray(g.pursuitIds)));
  assert.ok(body.highlights.every((h: any) => typeof h.pursuitId === "string"));
  // Sorted by due: Alpha, Bravo, Charlie → p1/p2/p3
  assert.deepEqual(body.groups[0].pursuitIds, [ids[0], ids[1]]);
  assert.deepEqual(body.groups[1].pursuitIds, [ids[2]]);
  assert.equal(body.highlights[0].pursuitId, ids[0]);
});

test("Member visibility: other users' pursuits are not sent", async () => {
  const { app, db, sent } = await rig();
  const { a, clientId, ids } = await seedClientWithPursuits(app, db);
  const memberEmail = "member-vis@example.com";
  const memberId = await addUser(db, memberEmail, "Member");
  // Member creates their own pursuit on the same client
  const m = await login(app, memberEmail);
  // Members need create capability — seed Member may not create by default depending on matrix; grant via Admin create as member-owned
  // Create as admin then transfer ownership to member via SQL so Member can see only theirs.
  const mine = await a.send("POST", "/api/pursuits", {
    title: "Member Only Opp", agency: "Army", stage: "Identified", due: "2026-11-30", totalValue: "10000", contractType: "Standard", role: "Prime"
  });
  assert.equal(mine.statusCode, 201);
  const mineId = mine.json().id;
  db.prepare("UPDATE pursuits SET created_by = ? WHERE id = ?").run(memberId, mineId);
  assert.equal((await a.send("PUT", `/api/pursuits/${mineId}/client`, { client_id: clientId })).statusCode, 200);

  // Role gate blocks Member from AI — so temporarily we test payload building via Admin after filtering is hard.
  // Instead: call as Editor and verify Member-owned visibility by using a Member-scoped report path:
  // The AI route uses the same visibility as the report for the calling user. Member gets 403 from aiGate.
  // Verify the report itself for the Member only includes their pursuit, then Editor organize includes all.
  const memberReport = await m.get("/api/clients/report");
  assert.equal(memberReport.statusCode, 200);
  const memberRows = memberReport.json().groups.flatMap((g: any) => g.rows);
  assert.ok(memberRows.every((r: any) => r.pursuitId === mineId));
  assert.ok(!memberRows.some((r: any) => ids.includes(r.pursuitId)));

  await addUser(db, "editor-vis@example.com", "Editor");
  sent.length = 0;
  const ed = await login(app, "editor-vis@example.com");
  const res = await organize(ed, { scope: { clientId } });
  assert.equal(res.statusCode, 200, res.body);
  const content: string = sent[0].body.messages[0].content;
  assert.match(content, /Member Only Opp/);
  assert.match(content, /Alpha Radar/);
  // Opaque refs only — never the member pursuit DB id as a bare token in the data block
  const data = content.slice(content.indexOf("<report_data>"), content.indexOf("</report_data>"));
  assert.doesNotMatch(data, new RegExp(`\\b${mineId}\\b`));
  for (const id of ids) assert.doesNotMatch(data, new RegExp(`\\b${id}\\b`));
});

test("output cleaning: unknown refs dropped, lengths clamped, max 12 groups; refs mapped to ids", async () => {
  const { app, db, sent } = await rig({
    text: JSON.stringify({
      summary: "x".repeat(700),
      groups: [
        ...Array.from({ length: 15 }, (_, i) => ({
          title: `G${i}-${"t".repeat(100)}`,
          reason: "r".repeat(200),
          refs: i === 0 ? ["p1", "p1", "p999", "p2"] : [`p${(i % 3) + 1}`]
        }))
      ],
      highlights: [
        { ref: "p1", note: "n".repeat(200) },
        { ref: "p404", note: "gone" },
        { ref: "p2", note: "ok" },
        { ref: "p3", note: "third" },
        { ref: "p1", note: "dup" },
        ...Array.from({ length: 10 }, () => ({ ref: "p2", note: "more" }))
      ]
    })
  });
  const { a, clientId, ids } = await seedClientWithPursuits(app, db);
  const res = await organize(a, { scope: { clientId } });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.equal(body.summary.length, 600);
  assert.ok(body.groups.length <= 12);
  assert.equal(body.groups[0].title.length, 80);
  assert.equal(body.groups[0].reason.length, 160);
  assert.deepEqual(body.groups[0].pursuitIds, [ids[0], ids[1]]);
  assert.ok(body.highlights.length <= 8);
  assert.equal(body.highlights[0].pursuitId, ids[0]);
  assert.equal(body.highlights[0].note.length, 140);
  assert.ok(!body.highlights.some((h: any) => h.note === "gone"));
  assert.equal(sent.length, 1);
});

test("daily cap respected; 502 on garbage; no DB writes to pursuits", async () => {
  const { app, db, reply } = await rig({ config: { dailyCap: 1 } });
  const { a, ids } = await seedClientWithPursuits(app, db);
  const before = ids.map(id => db.prepare("SELECT * FROM pursuits WHERE id = ?").get(id));

  db.prepare("INSERT INTO ai_usage (feature, status) VALUES ('report_organize', 'ok')").run();
  const capped = await organize(a);
  assert.equal(capped.statusCode, 429);
  assert.match(capped.json().error, /daily AI limit/i);

  // Fresh runtime for 502 case
  const { app: app2, db: db2, reply: reply2 } = await rig();
  const seeded = await seedClientWithPursuits(app2, db2);
  const snap2 = seeded.ids.map(id => db2.prepare("SELECT * FROM pursuits WHERE id = ?").get(id));
  reply2("Sure! not json at all RAWTEXT");
  const bad = await organize(seeded.a);
  assert.equal(bad.statusCode, 502);
  assert.deepEqual(bad.json(), { error: BAD });
  assert.doesNotMatch(bad.body, /RAWTEXT/);

  for (let i = 0; i < ids.length; i++) {
    assert.deepEqual(db.prepare("SELECT * FROM pursuits WHERE id = ?").get(ids[i]), before[i]);
  }
  for (let i = 0; i < seeded.ids.length; i++) {
    assert.deepEqual(db2.prepare("SELECT * FROM pursuits WHERE id = ?").get(seeded.ids[i]), snap2[i]);
  }
});

test("successful organize logs ai_assist without pursuit content; usage feature report_organize", async () => {
  const { app, db } = await rig();
  const { a } = await seedClientWithPursuits(app, db);
  const res = await organize(a, { scope: "all", goal: "summary" });
  assert.equal(res.statusCode, 200, res.body);
  const usage = db.prepare("SELECT feature, status FROM ai_usage").all() as any[];
  assert.ok(usage.some(u => u.feature === "report_organize" && u.status === "ok"));
  const rows = activity(db).filter(r => r.action === "ai_assist" && r.entity === "client_report");
  assert.equal(rows.length, 1);
  assert.match(rows[0].summary, /AI organized clients report/);
  assert.doesNotMatch(JSON.stringify(rows), /Alpha Radar/);
  assert.doesNotMatch(JSON.stringify(rows), /Three open pursuits/);
});

test("helpers: tcvBucket, daysUntilDue, buildOrganizePayload cap, cleanOrganizeOutput rejects empty", () => {
  assert.equal(tcvBucket(0), "");
  assert.equal(tcvBucket(50_000), "<$100K");
  assert.equal(tcvBucket(100_000), "$100K-$1M");
  assert.equal(tcvBucket(1_000_000), "$100K-$1M");
  assert.equal(tcvBucket(1_000_001), ">$1M");
  assert.equal(daysUntilDue("2026-12-01", "2026-11-29"), 2);
  assert.equal(daysUntilDue("", "2026-11-29"), null);

  const many = Array.from({ length: 160 }, (_, i) => ({
    pursuitId: `x${i}`,
    clientId: 1,
    client: "C",
    title: `T${i}`,
    agency: "",
    otaType: "",
    consortium: "",
    solicitationType: "",
    stage: "Capture",
    due: `2027-${String((i % 12) + 1).padStart(2, "0")}-15`,
    tcv: 10_000,
    targetPct: "25",
    targetDollars: 2500,
    owner: "",
    nextStep: "",
    updatedAt: ""
  }));
  const payload = buildOrganizePayload(many as any, "2026-11-29");
  assert.equal(payload.rowCount, 150);
  assert.equal(payload.truncated, true);
  assert.equal(payload.rows[0].ref, "p1");
  assert.ok(!payload.rows.some(r => (r as any).pursuitId));

  assert.equal(cleanOrganizeOutput("not json", payload.refToId), undefined);
  assert.equal(cleanOrganizeOutput('{"summary":""}', payload.refToId), undefined);
});

test("UI: clients.js has Organize with AI disclosure and escaped result rendering", () => {
  const src = fs.readFileSync(path.join(APP_ROOT, "public", "clients.js"), "utf8");
  assert.ok(src.includes("Organize with AI"));
  assert.ok(src.includes("Sends each pursuit's title, client, stage, due date, value range and target % to Anthropic or OpenRouter"));
  assert.ok(src.includes("AI needs setup by an admin"));
  assert.ok(src.includes('A.ui.tag("AI-suggested"'));
  assert.ok(src.includes("${esc(result.summary"));
  assert.ok(src.includes("${esc(g.title"));
  assert.ok(src.includes("data-cr-organize"));
  assert.ok(src.includes("/api/clients/report/organize"));
});
