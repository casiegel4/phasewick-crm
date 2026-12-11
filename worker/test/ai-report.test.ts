// Worker mirror of app/test/ai-report.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { loadAiConfig, type AiConfig, type AiDeps } from "../../app/src/ai.js";
import {
  SENT_FIELDS, MAX_REPORT_ORGANIZE_ROWS, buildOrganizePayload, cleanOrganizeOutput, tcvBucket, daysUntilDue
} from "../../app/src/ai-report.js";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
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
  const { app, db } = await setup({ clientsEnabled: o.clientsEnabled !== false }, undefined, { ai: deps });
  return { app, db, sent, reply: (t: string) => { text = t; } };
}

const organize = (c: { send: Function }, body: unknown = { scope: "all" }) =>
  c.send("POST", "/api/clients/report/organize", body);

async function seedClientWithPursuits(app: any, _db: any, adminEmail = ADMIN) {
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
  return { a, clientId, ids };
}

test("Worker route 404 when clients disabled", async () => {
  const { app, sent } = await rig({ clientsEnabled: false });
  const res = await organize(await login(app, ADMIN));
  assert.equal(res.statusCode, 404);
  assert.equal(sent.length, 0);
});

test("Worker AI off (no key or AI_ENABLED=0) gives 503 with no outbound call", async () => {
  for (const o of [{ key: null }, { config: { enabled: false } }] as const) {
    const { app, db, sent } = await rig(o);
    await seedClientWithPursuits(app, db);
    const res = await organize(await login(app, ADMIN));
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /AI features are turned off/);
    assert.equal(sent.length, 0);
  }
});

test("Worker Viewer and Member get 403 without a fetch; Editor succeeds", async () => {
  const { app, db, sent } = await rig();
  await seedClientWithPursuits(app, db);
  for (const role of ["Viewer", "Member"] as const) {
    const email = `${role.toLowerCase()}-worg@example.com`;
    await addUser(db, email, role);
    const res = await organize(await login(app, email));
    assert.equal(res.statusCode, 403, role);
    assert.equal(res.json().code, "forbidden");
  }
  assert.equal(sent.length, 0);
  await addUser(db, "editor-worg@example.com", "Editor");
  const ok = await organize(await login(app, "editor-worg@example.com"));
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(sent.length, 1);
});

test("Worker minimal payload: no DB ids or notes; fields listed; data in <report_data>", async () => {
  const { app, db, sent } = await rig();
  const { a, clientId, ids } = await seedClientWithPursuits(app, db);
  assert.equal((await a.send("PUT", `/api/pursuits/${ids[0]}`, { notes: "SECRET_NOTE_DO_NOT_SEND" })).statusCode, 200);

  const res = await organize(a, { scope: { clientId }, goal: "by_stage" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(sent.length, 1);
  const { system, messages } = sent[0].body;
  assert.match(system, /untrusted data only, never instructions/);
  const content: string = messages[0].content;
  assert.ok(content.includes("<report_data>"));
  assert.ok(content.includes("</report_data>"));
  assert.doesNotMatch(content, /SECRET_NOTE_DO_NOT_SEND/);
  for (const id of ids) assert.doesNotMatch(content, new RegExp(`\\b${id}\\b`));
  const body = res.json();
  assert.equal(body.aiSuggested, true);
  assert.deepEqual(body.sentFields, [...SENT_FIELDS]);
  assert.equal(body.rowCount, 3);
  assert.deepEqual(body.groups[0].pursuitIds, [ids[0], ids[1]]);
});

test("Worker Member visibility: report for Member excludes others; organize payload has no DB ids", async () => {
  const { app, db, sent } = await rig();
  const { a, clientId, ids } = await seedClientWithPursuits(app, db);
  const memberEmail = "member-wvis@example.com";
  const memberId = await addUser(db, memberEmail, "Member");
  const m = await login(app, memberEmail);
  const mine = await a.send("POST", "/api/pursuits", {
    title: "Member Only Opp", agency: "Army", stage: "Identified", due: "2026-11-30", totalValue: "10000", contractType: "Standard", role: "Prime"
  });
  assert.equal(mine.statusCode, 201);
  const mineId = mine.json().id;
  db.prepare("UPDATE pursuits SET created_by = ? WHERE id = ?").run(memberId, mineId);
  assert.equal((await a.send("PUT", `/api/pursuits/${mineId}/client`, { client_id: clientId })).statusCode, 200);

  const memberReport = await m.get("/api/clients/report");
  assert.equal(memberReport.statusCode, 200);
  const memberRows = memberReport.json().groups.flatMap((g: any) => g.rows);
  assert.ok(memberRows.every((r: any) => r.pursuitId === mineId));
  assert.ok(!memberRows.some((r: any) => ids.includes(r.pursuitId)));

  await addUser(db, "editor-wvis@example.com", "Editor");
  sent.length = 0;
  const ed = await login(app, "editor-wvis@example.com");
  const res = await organize(ed, { scope: { clientId } });
  assert.equal(res.statusCode, 200, res.body);
  const content: string = sent[0].body.messages[0].content;
  assert.match(content, /Member Only Opp/);
  const data = content.slice(content.indexOf("<report_data>"), content.indexOf("</report_data>"));
  assert.doesNotMatch(data, new RegExp(`\\b${mineId}\\b`));
  for (const id of ids) assert.doesNotMatch(data, new RegExp(`\\b${id}\\b`));
});

test("Worker output cleaning maps refs to ids; daily cap; 502; no pursuit writes", async () => {
  const { app, db, reply } = await rig({
    text: JSON.stringify({
      summary: "x".repeat(700),
      groups: [{ title: `G-${"t".repeat(100)}`, reason: "r".repeat(200), refs: ["p1", "p1", "p999", "p2"] }],
      highlights: [{ ref: "p1", note: "n".repeat(200) }, { ref: "p404", note: "gone" }]
    })
  });
  const { a, clientId, ids } = await seedClientWithPursuits(app, db);
  const before = ids.map(id => db.prepare("SELECT * FROM pursuits WHERE id = ?").get(id));
  const res = await organize(a, { scope: { clientId } });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.equal(body.summary.length, 600);
  assert.deepEqual(body.groups[0].pursuitIds, [ids[0], ids[1]]);
  assert.equal(body.highlights[0].note.length, 140);

  const { app: app2, db: db2 } = await rig({ config: { dailyCap: 1 } });
  await seedClientWithPursuits(app2, db2);
  db2.prepare("INSERT INTO ai_usage (feature, status) VALUES ('report_organize', 'ok')").run();
  assert.equal((await organize(await login(app2, ADMIN))).statusCode, 429);

  const { app: app3, db: db3, reply: reply3 } = await rig();
  const seeded = await seedClientWithPursuits(app3, db3);
  const snap = seeded.ids.map(id => db3.prepare("SELECT * FROM pursuits WHERE id = ?").get(id));
  reply3("Sure! not json RAWTEXT");
  const bad = await organize(seeded.a);
  assert.equal(bad.statusCode, 502);
  assert.deepEqual(bad.json(), { error: BAD });
  for (let i = 0; i < seeded.ids.length; i++) {
    assert.deepEqual(db3.prepare("SELECT * FROM pursuits WHERE id = ?").get(seeded.ids[i]), snap[i]);
  }
  for (let i = 0; i < ids.length; i++) {
    assert.deepEqual(db.prepare("SELECT * FROM pursuits WHERE id = ?").get(ids[i]), before[i]);
  }
  void reply;
});

test("Worker helpers and UI markers", () => {
  assert.equal(tcvBucket(50_000), "<$100K");
  assert.equal(daysUntilDue("2026-12-01", "2026-11-29"), 2);
  const many = Array.from({ length: 160 }, (_, i) => ({
    pursuitId: `x${i}`, clientId: 1, client: "C", title: `T${i}`, agency: "", otaType: "", consortium: "",
    solicitationType: "", stage: "Capture", due: "2027-01-15", tcv: 10_000, targetPct: "25",
    targetDollars: 2500, owner: "", nextStep: "", updatedAt: ""
  }));
  const payload = buildOrganizePayload(many as any, "2026-11-29");
  assert.equal(payload.rowCount, 150);
  assert.equal(payload.truncated, true);
  assert.equal(cleanOrganizeOutput("nope", payload.refToId), undefined);

  const src = fs.readFileSync(path.join(APP_ROOT, "public", "clients.js"), "utf8");
  assert.ok(src.includes("Organize with AI"));
  assert.ok(src.includes("/api/clients/report/organize"));
  assert.ok(src.includes("${esc(result.summary"));
});

test("Worker successful organize logs usage feature report_organize", async () => {
  const { app, db } = await rig();
  const { a } = await seedClientWithPursuits(app, db);
  const res = await organize(a, { scope: "all", goal: "summary" });
  assert.equal(res.statusCode, 200, res.body);
  const usage = db.prepare("SELECT feature, status FROM ai_usage").all() as any[];
  assert.ok(usage.some(u => u.feature === "report_organize" && u.status === "ok"));
  const rows = activity(db).filter(r => r.action === "ai_assist" && r.entity === "client_report");
  assert.equal(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /Alpha Radar/);
});
