// Financials per client (FINANCIALS_BY_CLIENT_ENABLED): config, bootstrap, GET /api/financials?clientId=, GET /api/financials/by-client, RBAC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, addUser, login, setup } from "./helpers.js";
import { loadConfig } from "../src/config.js";

test("FINANCIALS_BY_CLIENT_ENABLED defaults false and requires CLIENTS_ENABLED", () => {
  assert.equal(loadConfig({}).financialsByClientEnabled, false);
  assert.equal(loadConfig({ FINANCIALS_BY_CLIENT_ENABLED: "1" }).financialsByClientEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1" }).financialsByClientEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1", FINANCIALS_BY_CLIENT_ENABLED: "0" }).financialsByClientEnabled, false);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "1", FINANCIALS_BY_CLIENT_ENABLED: "1" }).financialsByClientEnabled, true);
  assert.equal(loadConfig({ CLIENTS_ENABLED: "true", FINANCIALS_BY_CLIENT_ENABLED: "true" }).financialsByClientEnabled, true);
});

test("when FINANCIALS_BY_CLIENT_ENABLED is off: bootstrap omits key, /by-client returns 404, clientId param is ignored", async () => {
  const { app } = await setup({ clientsEnabled: true, financialsByClientEnabled: false });
  const a = await login(app, ADMIN);

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("financialsByClient" in boot, false);

  assert.equal((await a.get("/api/financials/by-client?period=fy")).statusCode, 404);

  const plain = await a.get("/api/financials?period=fy");
  const withParam = await a.get("/api/financials?period=fy&clientId=999");
  assert.equal(plain.statusCode, 200);
  assert.equal(withParam.statusCode, 200);
  assert.equal(withParam.body, plain.body, "response must be byte-identical when flag is off");
  assert.equal("client" in withParam.json(), false);
});

test("when CLIENTS_ENABLED is off even with financialsByClientEnabled override: bootstrap omits key and /by-client returns 404", async () => {
  const { app } = await setup({ clientsEnabled: false, financialsByClientEnabled: true });
  const a = await login(app, ADMIN);

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("financialsByClient" in boot, false);
  assert.equal((await a.get("/api/financials/by-client?period=fy")).statusCode, 404);
});

test("FINANCIALS_BY_CLIENT_ENABLED on: per-client filtering, unassigned, /by-client totals & sort, RBAC and Member isolation", async () => {
  const { app, db } = await setup({ clientsEnabled: true, financialsByClientEnabled: true });
  const a = await login(app, ADMIN);
  await addUser(db, "member-fbc@example.com", "Member");
  await addUser(db, "viewer-fbc@example.com", "Viewer");
  const m = await login(app, "member-fbc@example.com");
  const v = await login(app, "viewer-fbc@example.com");

  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.financialsByClient, true);

  // Create two clients: Alpha (owned by Admin), Beta (created by Member)
  const cAlpha = (await a.send("POST", "/api/clients", { name: "Fictional Alpha Corp" })).json();
  const cBeta = (await m.send("POST", "/api/clients", { name: "Fictional Beta Labs" })).json();

  // Pursuits for Alpha: one open ($3M, 20%), one closed Won ($1M, 10%), one IDIQ placeholder
  await a.send("POST", "/api/pursuits", {
    title: "Alpha Open FY27", stage: "Capture", role: "Prime", totalValue: "3000000", targetPct: "20", due: "2026-11-15", client_id: cAlpha.id
  });
  await a.send("POST", "/api/pursuits", {
    title: "Alpha Won FY27", stage: "Won", role: "Prime", totalValue: "1000000", targetPct: "10", due: "2026-12-01", client_id: cAlpha.id
  });
  await a.send("POST", "/api/pursuits", {
    title: "Alpha IDIQ", stage: "Proposal", role: "Prime", contractType: "IDIQ", totalValue: "50000000", targetPct: "10", due: "2026-11-20", client_id: cAlpha.id
  });

  // Pursuit for Beta (created by Member): $5M, 10%
  await m.send("POST", "/api/pursuits", {
    title: "Beta Open FY27", stage: "Capture", role: "Prime", totalValue: "5000000", targetPct: "10", due: "2026-10-10", client_id: cBeta.id
  });

  // Unassigned pursuit (created by Admin): $2M, 25%
  await a.send("POST", "/api/pursuits", {
    title: "Unassigned Open FY27", stage: "Capture", role: "Prime", totalValue: "2000000", targetPct: "25", due: "2027-02-01"
  });

  // Without clientId: no client key
  const allRes = (await a.get("/api/financials?period=fy")).json();
  assert.equal("client" in allRes, false);

  // Filter by Alpha (open only)
  const alphaOpen = (await a.get(`/api/financials?period=fy&clientId=${cAlpha.id}`)).json();
  assert.deepEqual(alphaOpen.client, { id: cAlpha.id, name: "Fictional Alpha Corp" });
  assert.deepEqual(alphaOpen.totals, { count: 2, tcv: 3000000, targetDollars: 600000, weighted: 750000, placeholders: 1, dueFallbacks: 2 });

  // Filter by Alpha (include closed)
  const alphaAll = (await a.get(`/api/financials?period=fy&closed=1&clientId=${cAlpha.id}`)).json();
  assert.deepEqual(alphaAll.client, { id: cAlpha.id, name: "Fictional Alpha Corp" });
  assert.deepEqual(alphaAll.totals, { count: 3, tcv: 4000000, targetDollars: 700000, weighted: 1750000, placeholders: 1, dueFallbacks: 3 });

  // Filter by unassigned
  const unass = (await a.get("/api/financials?period=fy&clientId=unassigned")).json();
  assert.deepEqual(unass.client, { id: null, name: "Unassigned" });
  assert.ok(unass.totals.tcv >= 2000000);

  // Invalid and unknown clientId
  assert.equal((await a.get("/api/financials?period=fy&clientId=999999")).statusCode, 404);
  assert.equal((await a.get("/api/financials?period=fy&clientId=999999")).json().error, "Client not found.");
  assert.equal((await a.get("/api/financials?period=fy&clientId=abc")).statusCode, 400);
  assert.equal((await a.get("/api/financials?period=fy&clientId=0")).statusCode, 400);

  // GET /api/financials/by-client sorted by tcv desc
  const byClient = (await a.get("/api/financials/by-client?period=fy")).json();
  assert.equal(byClient.period, "fy");
  assert.equal(byClient.includeClosed, false);
  const rows = byClient.clients as Array<{ clientId: number | null; clientName: string; count: number; tcv: number; targetDollars: number; placeholders: number }>;
  assert.ok(rows.length >= 3);
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i - 1].tcv >= rows[i].tcv, "by-client must be sorted by tcv desc");
  }
  const betaRow = rows.find(r => r.clientId === cBeta.id)!;
  assert.deepEqual(betaRow, { clientId: cBeta.id, clientName: "Fictional Beta Labs", count: 1, tcv: 5000000, targetDollars: 500000, weighted: 1250000, placeholders: 0 });
  const alphaRow = rows.find(r => r.clientId === cAlpha.id)!;
  assert.deepEqual(alphaRow, { clientId: cAlpha.id, clientName: "Fictional Alpha Corp", count: 2, tcv: 3000000, targetDollars: 600000, weighted: 750000, placeholders: 1 });
  assert.ok(rows.some(r => r.clientId === null && r.clientName === "Unassigned"));

  // Member isolation: Member cannot see Alpha (404), can see Beta, and /by-client omits Alpha
  assert.equal((await m.get(`/api/financials?period=fy&clientId=${cAlpha.id}`)).statusCode, 404);
  const mBeta = (await m.get(`/api/financials?period=fy&clientId=${cBeta.id}`)).json();
  assert.equal(mBeta.totals.tcv, 5000000);
  const mByClient = (await m.get("/api/financials/by-client?period=fy")).json();
  assert.equal(mByClient.clients.some((r: any) => r.clientId === cAlpha.id), false);
  assert.equal(mByClient.clients.some((r: any) => r.clientId === cBeta.id), true);

  // Viewer can read both endpoints; revoked read -> 403
  assert.equal((await v.get(`/api/financials?period=fy&clientId=${cAlpha.id}`)).statusCode, 200);
  assert.equal((await v.get("/api/financials/by-client?period=fy")).statusCode, 200);
  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Viewer: { read: false } } })).statusCode, 200);
  assert.equal((await v.get("/api/financials/by-client?period=fy")).statusCode, 403);
  assert.equal((await a.send("POST", "/api/permissions/reset")).statusCode, 200);
});
