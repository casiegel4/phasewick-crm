// "See everyone's pursuits" (viewTeam) off: a person sees the pursuits they created and the ones they are assigned to (the
// pursuit's Owner), on every route, and loses an assigned one as soon as the owner changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAssistantContext } from "../../app/src/ai-assistant.js";
import { buildCalendarEvents } from "../../app/src/calendar.js";
import { ownerIdsFor } from "../../app/src/records.js";
import { ADMIN, addUser, login, setup, type Client } from "./helpers.js";

const WHICH = ["created", "assigned", "neither"] as const;
type Which = (typeof WHICH)[number];

async function rig() {
  const { app, db } = await setup({ clientsEnabled: true, financialsByClientEnabled: true });
  const id = await addUser(db, "person@example.com", "Member");
  await addUser(db, "other@example.com", "Member");
  // The team list names the account with other capitals and spaces.
  db.prepare("INSERT INTO team (id, name, role) VALUES ('PX', ' Person ', 'Capture lead'), ('OX', 'other', 'Capture lead')").run();
  const admin = await login(app, ADMIN), person = await login(app, "person@example.com");
  const ok = async (r: any) => { const x = await r; assert.ok(x.statusCode < 300, x.body); return x.json(); };
  const partner = (await ok(admin.send("POST", "/api/partners", { name: "Example Okapi Partner", type: "Sub" }))).id as string;
  const soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  const p = {} as Record<Which, string>, client = {} as Record<Which, number>, contract = {} as Record<Which, string>;
  for (const w of WHICH) {
    const by: Client = w === "created" ? person : admin;
    p[w] = (await ok(by.send("POST", "/api/pursuits", { title: `Okapi ${w}`, agency: `Agency ${w}`, stage: "Capture", role: "Prime", owner: w === "assigned" ? "PX" : "OX", totalValue: "1000000", due: soon, awardDate: "2027-03-01", partners: [partner] }))).id;
    client[w] = (await ok(admin.send("POST", "/api/clients", { name: `Client ${w}` }))).id;
    await ok(admin.send("PUT", `/api/pursuits/${p[w]}/client`, { client_id: client[w] }));
    contract[w] = (await ok(admin.send("POST", "/api/contracts", { number: `Okapi ${w}`, pursuit: p[w], status: "Active", value: "1000" }))).id;
    await ok(admin.send("POST", "/api/followups", { text: `Okapi ${w}`, type: "Task", due: "2026-01-05", pursuit: p[w] }));
    await ok(admin.send("POST", "/api/responses", { title: `Okapi ${w}`, kind: "RFI", due: "2026-01-05T09:00", owner: "OX", pursuit: p[w] }));
    await ok(admin.send("POST", `/api/pursuits/${p[w]}/proposals`, { kind: "Proposal", title: `Okapi ${w}`, body: "" }));
    await ok(admin.send("PUT", `/api/partners/${partner}/contributions/${p[w]}`, { capability: "Radar" }));
    await ok(admin.send("POST", "/api/roadmap", { platform: `Platform ${w}`, cocom: "Other", startDate: "2027-01-01", endDate: "2027-06-01", pursuitId: p[w] }));
  }
  const set = (on: boolean) => ok(admin.send("PUT", "/api/permissions", { overrides: { Member: { export: true, ...(on ? {} : { viewTeam: false }) } } }));
  const get = async (url: string) => ok(person.get(url));

  /** Which of the three pursuits each route shows, found by the names planted above. */
  const views = async () => {
    const seen = (x: unknown) => WHICH.filter(w => JSON.stringify(x).includes(`Okapi ${w}`));
    const boot = await get("/api/bootstrap"), dash = await get("/api/dashboard"), pt = await get(`/api/partners/${partner}`);
    const found = (await get("/api/search?q=okapi&limit=25")).groups, group = (t: string) => found.find((g: any) => g.type === t).items;
    const me = (await get("/api/auth/me")), user = { ...me.user, caps: me.capabilities, ownerIds: ownerIdsFor(db, me.user) };
    const ai = (ctx: any) => { const r = buildAssistantContext(db, user, ctx, { clientsEnabled: true }); return r.ok ? r.data : ""; };
    const byClient = (rows: any[], key: string) => WHICH.filter(w => rows.some(r => r[key] === `Client ${w}`));
    const status = async (url: (w: Which) => string) => { const out: Which[] = []; for (const w of WHICH) { const c = (await person.get(url(w))).statusCode; assert.ok(c === 200 || c === 404, `${url(w)}: ${c}`); if (c === 200) out.push(w); } return out; };
    return {
      list: seen(await get("/api/pursuits")), record: await status(w => `/api/pursuits/${p[w]}`), proposals: await status(w => `/api/pursuits/${p[w]}/proposals`),
      bootPursuits: seen(boot.pursuits), bootFollowups: seen(boot.followups), bootResponses: seen(boot.responses), bootContracts: seen(boot.contracts), bootClients: byClient(boot.clients, "name"),
      homeUpcoming: seen(dash.upcoming), homeStages: dash.pipelineByStage.find((s: any) => s.stage === "Capture").count, calendar: seen(buildCalendarEvents(boot.pursuits, boot.followups)),
      board: seen(await get("/api/board")), export: seen((await person.get("/api/export/pursuits.csv")).body),
      financials: (await get("/api/financials")).totals.count, financialsByClient: byClient((await get("/api/financials/by-client")).clients, "clientName"), financialsClient: await status(w => `/api/financials?clientId=${client[w]}`),
      searchPursuits: seen(group("pursuits")), searchFollowups: seen(group("followups")), searchResponses: seen(group("responses")),
      contracts: seen(await get("/api/contracts")), contract: await status(w => `/api/contracts/${contract[w]}`),
      followups: seen(await get("/api/followups")), responses: seen(await get("/api/responses")),
      clients: byClient(await get("/api/clients"), "name"), client: await status(w => `/api/clients/${client[w]}`), clientReport: seen(await get("/api/clients/report")), clientBoard: await status(w => `/api/board?scope=client:${client[w]}`),
      roadmap: seen(await get("/api/roadmap")), joint: pt.jointPursuits, contributions: WHICH.filter(w => p[w] in pt.contributions), partnerHistory: seen(pt.history),
      aiPipeline: seen(ai({ type: "pipeline" })), aiPursuit: seen(WHICH.map(w => ai({ type: "pursuit", id: p[w] }))), aiClient: seen(WHICH.map(w => ai({ type: "client", id: client[w] })))
    };
  };
  const expect = (which: Which[]) => {
    const n = which.length, v: Record<string, unknown> = {};
    for (const k of ["list", "record", "proposals", "bootPursuits", "bootFollowups", "bootResponses", "bootContracts", "bootClients", "homeUpcoming", "calendar", "board", "export", "financialsByClient", "financialsClient", "searchPursuits", "searchFollowups",
      "searchResponses", "contracts", "contract", "followups", "responses", "clients", "client", "clientReport", "clientBoard", "roadmap", "contributions", "partnerHistory", "aiPipeline", "aiPursuit", "aiClient"]) v[k] = which;
    for (const k of ["homeStages", "financials", "joint"]) v[k] = n;
    return v;
  };
  return { app, db, id, admin, person, p, partner, contract, set, views, expect, ok };
}

test("off: created and assigned pursuits show on every route, and the third is hidden and a 404", async () => {
  const { person, p, set, views, expect } = await rig();
  await set(false);
  assert.deepEqual(await views(), expect(["created", "assigned"]));
  assert.equal((await person.send("PUT", `/api/pursuits/${p.neither}`, { title: "x" })).statusCode, 404);
  assert.equal((await person.send("POST", "/api/followups", { text: "Sample", type: "Task", due: "2026-01-05", pursuit: p.neither })).statusCode, 400);
  assert.equal((await person.send("POST", "/api/followups", { text: "Sample", type: "Task", due: "2026-01-05", pursuit: p.assigned })).statusCode, 201);
});

test("off: taking the person off a pursuit hides it at once, but not one they created", async () => {
  const { admin, p, set, views, expect, ok } = await rig();
  await ok(admin.send("PUT", `/api/pursuits/${p.created}`, { owner: "PX" }));
  await set(false);
  assert.deepEqual(await views(), expect(["created", "assigned"]));
  for (const id of [p.assigned, p.created]) await ok(admin.send("PUT", `/api/pursuits/${id}`, { owner: "OX" }));
  assert.deepEqual(await views(), expect(["created"]));
});

test("off: assignment gives sight, not editing, which still follows the role", async () => {
  const { id, admin, person, p, set, ok } = await rig();
  await set(false);
  for (const r of [person.send("PUT", `/api/pursuits/${p.assigned}`, { notes: "x" }), person.send("DELETE", `/api/pursuits/${p.assigned}`), person.send("POST", `/api/pursuits/${p.assigned}/proposals`, { kind: "Proposal", title: "x", body: "" })]) assert.equal((await r).statusCode, 404);
  assert.equal((await person.send("PUT", `/api/pursuits/${p.created}`, { notes: "Sample" })).statusCode, 200);
  // An Editor may edit any pursuit they can see.
  await ok(admin.send("PATCH", `/api/users/${id}`, { role: "Editor" }));
  await ok(admin.send("PUT", "/api/permissions", { overrides: { Editor: { viewTeam: false } } }));
  assert.equal((await person.send("PUT", `/api/pursuits/${p.assigned}`, { notes: "Sample" })).statusCode, 200);
  assert.equal((await person.send("PUT", `/api/pursuits/${p.neither}`, { notes: "x" })).statusCode, 404);
});

test("on: every pursuit shows on the team pages, and a Member's client pages and AI still hold only what they created", async () => {
  const { set, views, expect } = await rig();
  await set(true);
  const v = await views(), all = expect([...WHICH]), created = expect(["created"]);
  const strict = ["proposals", "bootClients", "board", "financialsByClient", "financialsClient", "clients", "client", "clientReport", "clientBoard", "roadmap", "aiPipeline", "aiPursuit", "aiClient"];
  for (const k of strict) assert.deepEqual((v as any)[k], created[k], k);
  for (const k of ["list", "record", "bootPursuits", "bootFollowups", "bootResponses", "bootContracts", "board", "export", "searchPursuits", "searchFollowups", "searchResponses", "contracts", "contract", "followups", "responses", "contributions", "partnerHistory", "joint"].filter(k => !strict.includes(k))) assert.deepEqual((v as any)[k], all[k], k);
});

test("a contact's owner gives no access, and two active accounts with one name get nobody's assignments", async () => {
  const { db, admin, person, p, set, ok } = await rig();
  const contact = (await ok(admin.send("POST", "/api/contacts", { name: "Sample Contact", owner: "PX" }))).id;
  await set(false);
  const me = (await ok(person.get("/api/auth/me")));
  const user = { ...me.user, caps: me.capabilities, ownerIds: ownerIdsFor(db, me.user) };
  assert.deepEqual(user.ownerIds, [String(me.user.id), "PX"]);
  assert.equal(buildAssistantContext(db, user, { type: "contact", id: contact }).ok, false);
  const twin = await addUser(db, "twin@example.com", "Viewer");
  db.prepare("UPDATE users SET name = 'PERSON' WHERE id = ?").run(twin);
  assert.equal((await person.get(`/api/pursuits/${p.assigned}`)).statusCode, 404);
  db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(twin);
  assert.equal((await person.get(`/api/pursuits/${p.assigned}`)).statusCode, 200);
});
