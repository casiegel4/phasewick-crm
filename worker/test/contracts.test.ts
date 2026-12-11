import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, openTestDb, setup } from "./helpers.js";
import { CONTRACT_STATUSES } from "../../app/src/contracts.js";

const C = "/api/contracts";
const contract = (over: Record<string, unknown> = {}) => ({ number: "SAMPLE-K-0001", vehicle: "Sample Enterprise IDIQ", value: 1250000.5, popStart: "2026-01-01", popEnd: "2027-12-31", status: "Active", pursuit: "o1", ...over });
const order = (over: Record<string, unknown> = {}) => ({ number: "SAMPLE-TO-0001", title: "Fictional help desk surge", value: "250,000", startDate: "2026-02-01", endDate: "2026-12-31", ...over });
const rows = (db: any, t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();

async function admin(db = openTestDb()) {
  const { app } = await setup({}, db);
  return { app, db, a: await login(app, ADMIN) };
}

test("contract CRUD under a pursuit and a partner, with task orders, each write logged", async () => {
  const { db, a } = await admin();
  const made = await a.send("POST", C, contract({ partner: "p1", notes: "Fictional notes." }));
  assert.equal(made.statusCode, 201, made.body);
  const k = made.json();
  assert.match(k.id, /^c[0-9a-f]{12}$/);
  assert.deepEqual({ number: k.number, value: k.value, popStart: k.popStart, popEnd: k.popEnd, status: k.status, pursuit: k.pursuit, partner: k.partner, taskOrders: k.taskOrders },
    { number: "SAMPLE-K-0001", value: 1250000.5, popStart: "2026-01-01", popEnd: "2027-12-31", status: "Active", pursuit: "o1", partner: "p1", taskOrders: [] });

  const partnerOnly = await a.send("POST", C, { number: "SAMPLE-K-0002", partner: "p2" });
  assert.equal(partnerOnly.statusCode, 201, partnerOnly.body);
  assert.equal(partnerOnly.json().status, "Active", "status defaults to Active");
  assert.equal(partnerOnly.json().value, null, "no value is null, not 0");

  const byPursuit = (await a.get(`${C}?pursuit=o1`)).json();
  assert.deepEqual(byPursuit.map((x: any) => x.id), [k.id]);
  assert.deepEqual((await a.get(`${C}?partner=p2`)).json().map((x: any) => x.id), [partnerOnly.json().id]);
  assert.ok((await a.get("/api/bootstrap")).json().contracts.some((x: any) => x.id === k.id), "bootstrap carries contracts for the record pages");

  const to = await a.send("POST", `${C}/${k.id}/task-orders`, order());
  assert.equal(to.statusCode, 201, to.body);
  const t = to.json().taskOrders[0];
  assert.equal(t.value, 250000, "numeric text with commas is read as an amount");
  assert.equal(t.contractId, k.id);
  const toEdit = await a.send("PUT", `${C}/${k.id}/task-orders/${t.id}`, { title: "Fictional surge, option year", value: 300000 });
  assert.equal(toEdit.statusCode, 200, toEdit.body);
  assert.equal(toEdit.json().taskOrders[0].title, "Fictional surge, option year");
  assert.equal((await a.send("POST", `${C}/${k.id}/task-orders`, order({ number: "SAMPLE-TO-0002", value: "" }))).statusCode, 201);

  const ed = await a.send("PUT", `${C}/${k.id}`, { status: "Option period", vehicle: "Sample BPA" });
  assert.equal(ed.statusCode, 200, ed.body);
  assert.equal(ed.json().status, "Option period");
  assert.equal(ed.json().taskOrders.length, 2);
  const logged = activity(db).length;
  assert.equal((await a.send("PUT", `${C}/${k.id}`, { status: "Option period" })).statusCode, 200);
  assert.equal(activity(db).length, logged, "a no-op edit is not logged");

  assert.equal((await a.send("DELETE", `${C}/${k.id}/task-orders/${t.id}`)).statusCode, 200);
  assert.equal((await a.get(`${C}/${k.id}`)).json().taskOrders.length, 1);
  const del = await a.send("DELETE", `${C}/${k.id}`);
  assert.equal(del.statusCode, 200);
  assert.equal((await a.get(`${C}/${k.id}`)).statusCode, 404);
  assert.equal(rows(db, "task_orders").length, 0, "task orders go with their contract");

  const log = activity(db).filter(r => r.entity === "contract" || r.entity === "task_order").map(r => [r.action, r.entity, r.summary]);
  assert.deepEqual(log, [
    ["create", "contract", 'Added contract "SAMPLE-K-0001"'],
    ["create", "contract", 'Added contract "SAMPLE-K-0002"'],
    ["create", "task_order", 'Added task order "SAMPLE-TO-0001" to contract "SAMPLE-K-0001"'],
    ["edit", "task_order", 'Edited task order "SAMPLE-TO-0001" on contract "SAMPLE-K-0001": title, value'],
    ["create", "task_order", 'Added task order "SAMPLE-TO-0002" to contract "SAMPLE-K-0001"'],
    ["edit", "contract", 'Edited contract "SAMPLE-K-0001": vehicle, status'],
    ["delete", "task_order", 'Deleted task order "SAMPLE-TO-0001" from contract "SAMPLE-K-0001"'],
    ["delete", "contract", 'Deleted contract "SAMPLE-K-0001" and its 1 task order']
  ]);
  assert.equal(JSON.parse(activity(db).at(-1).changes).taskOrders[0].number, "SAMPLE-TO-0002", "the delete keeps a snapshot");
});

test("contract and task order validation: parent required and must exist, real dates in order, amounts, statuses", async () => {
  const { db, a } = await admin();
  const cases: [Record<string, unknown>, string, RegExp][] = [
    [{ number: "" }, "number", /contract number/],
    [{ number: "x".repeat(61) }, "number", /under 60/],
    [{ pursuit: "", partner: "" }, "pursuit", /under a pursuit, a partner, or both/],
    [{ pursuit: "o-missing" }, "pursuit", /does not exist/],
    [{ partner: "p-missing" }, "partner", /does not exist/],
    [{ pursuit: ["o1"] }, "pursuit", /does not exist/],
    [{ popStart: "2026-02-30" }, "popStart", /valid date/],
    [{ popStart: "2027-01-01", popEnd: "2026-01-01" }, "popEnd", /cannot be before/],
    [{ value: -1 }, "value", /amount/],
    [{ value: "lots" }, "value", /amount/],
    [{ value: 2e12 }, "value", /amount/],
    [{ status: "Shipped" }, "status", new RegExp(CONTRACT_STATUSES[0])],
    [{ notes: "x".repeat(2001) }, "notes", /under 2000/]
  ];
  for (const [over, field, msg] of cases) {
    const res = await a.send("POST", C, contract(over));
    assert.equal(res.statusCode, 400, JSON.stringify(over));
    assert.match(res.json().fields[field], msg, JSON.stringify(over));
  }
  assert.equal(rows(db, "contracts").length, 0);
  const k = (await a.send("POST", C, contract())).json();
  assert.equal((await a.send("PUT", `${C}/${k.id}`, { pursuit: "" })).statusCode, 400, "an edit cannot leave the contract without a parent");
  assert.match((await a.send("PUT", `${C}/${k.id}`, { popEnd: "2025-01-01" })).json().fields.popEnd, /cannot be before/, "edits check against the saved start date");
  for (const [over, field] of [[{ number: "" }, "number"], [{ startDate: "2026-12-01", endDate: "2026-01-01" }, "endDate"], [{ value: "1e3x" }, "value"], [{ title: "x".repeat(201) }, "title"]] as const) {
    const res = await a.send("POST", `${C}/${k.id}/task-orders`, order(over));
    assert.equal(res.statusCode, 400, JSON.stringify(over));
    assert.ok(res.json().fields[field], field);
  }
  assert.equal((await a.send("POST", `${C}/c-missing/task-orders`, order())).statusCode, 404);
  assert.equal((await a.send("PUT", `${C}/${k.id}/task-orders/t-missing`, order())).statusCode, 404);
  assert.equal((await a.send("PUT", `${C}/c-missing`, { status: "Active" })).statusCode, 404);
});

test("role rules: Viewer gets 403 on every write; Manager and Editor have full rights; Members only on contracts they added", async () => {
  const { app, db, a } = await admin();
  const k = (await a.send("POST", C, contract())).json();
  const t = (await a.send("POST", `${C}/${k.id}/task-orders`, order())).json().taskOrders[0];
  for (const role of ["Viewer", "Manager", "Editor", "Member"] as const) await addUser(db, `${role.toLowerCase()}@example.com`, role);

  const viewer = await login(app, "viewer@example.com");
  const before = { contracts: rows(db, "contracts"), orders: rows(db, "task_orders"), log: activity(db).length };
  const writes: [string, string, unknown][] = [["POST", C, contract({ number: "SAMPLE-V-1" })], ["PUT", `${C}/${k.id}`, { status: "Completed" }], ["DELETE", `${C}/${k.id}`, undefined],
    ["POST", `${C}/${k.id}/task-orders`, order()], ["PUT", `${C}/${k.id}/task-orders/${t.id}`, { title: "Changed" }], ["DELETE", `${C}/${k.id}/task-orders/${t.id}`, undefined]];
  for (const [method, url, body] of writes) {
    const res = await viewer.send(method as any, url, body);
    assert.equal(res.statusCode, 403, `Viewer ${method} ${url}`);
  }
  assert.deepEqual({ contracts: rows(db, "contracts"), orders: rows(db, "task_orders"), log: activity(db).length }, before, "Viewer writes change nothing");
  assert.equal((await viewer.get(C)).statusCode, 200, "Viewers can read");
  assert.equal((await viewer.get(`${C}/${k.id}`)).json().taskOrders.length, 1);

  for (const role of ["manager", "editor"]) {
    const u = await login(app, `${role}@example.com`);
    assert.equal((await u.send("PUT", `${C}/${k.id}`, { notes: `Edited by ${role}` })).statusCode, 200, role);
    assert.equal((await u.send("PUT", `${C}/${k.id}/task-orders/${t.id}`, { title: `TO edited by ${role}` })).statusCode, 200, role);
    const own = await u.send("POST", C, contract({ number: `SAMPLE-${role}` }));
    assert.equal(own.statusCode, 201, role);
    assert.equal((await u.send("DELETE", `${C}/${own.json().id}`)).statusCode, 200, role);
  }

  const member = await login(app, "member@example.com");
  const mine = await member.send("POST", C, contract({ number: "SAMPLE-M-1", pursuit: "", partner: "p1" }));
  assert.equal(mine.statusCode, 201);
  assert.equal((await member.send("PUT", `${C}/${mine.json().id}`, { status: "Completed" })).statusCode, 200);
  assert.equal((await member.send("POST", `${C}/${mine.json().id}/task-orders`, order())).statusCode, 201);
  const theirs = await member.send("PUT", `${C}/${k.id}`, { status: "Completed" });
  assert.equal(theirs.statusCode, 404);
  assert.match(theirs.json().error, /Contract not found/);
  assert.equal((await member.send("DELETE", `${C}/${k.id}`)).statusCode, 404);
  assert.equal((await member.send("POST", `${C}/${k.id}/task-orders`, order())).statusCode, 404, "a task order is part of someone else's contract");
  assert.equal((await member.send("DELETE", `${C}/${k.id}/task-orders/${t.id}`)).statusCode, 404);
  assert.equal((await member.send("DELETE", `${C}/${mine.json().id}`)).statusCode, 200);

  assert.equal((await app.inject({ method: "GET", url: C })).statusCode, 401);
  const noCsrf = await app.inject({ method: "POST", url: C, payload: contract(), cookies: { iqsig_sid: a.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(noCsrf.json().code, "csrf");
});

test("deleting a pursuit or partner deletes contracts linked only to it (with task orders) and clears the other links", async () => {
  const { db, a } = await admin();
  const only = (await a.send("POST", C, contract({ number: "SAMPLE-ONLY", pursuit: "o2" }))).json();
  await a.send("POST", `${C}/${only.id}/task-orders`, order());
  const both = (await a.send("POST", C, contract({ number: "SAMPLE-BOTH", pursuit: "o2", partner: "p3" }))).json();
  assert.equal((await a.send("DELETE", "/api/pursuits/o2")).statusCode, 200);
  assert.equal((await a.get(`${C}/${only.id}`)).statusCode, 404);
  assert.equal(rows(db, "task_orders").length, 0);
  const kept = (await a.get(`${C}/${both.id}`)).json();
  assert.deepEqual([kept.pursuit, kept.partner], ["", "p3"]);
  const entry = activity(db).find(r => r.entity === "contract" && r.entity_id === only.id && r.action === "delete");
  assert.equal(entry.summary, 'Deleted contract "SAMPLE-ONLY" with its pursuit');
  assert.equal((await a.send("DELETE", "/api/partners/p3")).statusCode, 200);
  assert.equal((await a.get(`${C}/${both.id}`)).statusCode, 404);
});

test("backups include contracts and task orders, a restore brings them back, and bad rows are refused before any write", async () => {
  const { db, a } = await admin();
  const k = (await a.send("POST", C, contract({ partner: "p1" }))).json();
  await a.send("POST", `${C}/${k.id}/task-orders`, order());
  const backup = (await a.get("/api/backup/export")).json();
  assert.equal(backup.tables.contracts.length, 1);
  assert.equal(backup.tables.contracts[0].number, "SAMPLE-K-0001");
  assert.equal(backup.tables.task_orders.length, 1);
  assert.equal(backup.tables.task_orders[0].contract_id, k.id);
  assert.ok(Array.isArray(backup.tables.sam_searches) && Array.isArray(backup.tables.sam_notices));

  assert.equal((await a.send("DELETE", `${C}/${k.id}`)).statusCode, 200);
  const dry = (await a.send("POST", "/api/backup/restore", { backup, dryRun: true })).json();
  assert.equal(dry.incoming.contracts, 1);
  assert.equal(dry.incoming.task_orders, 1);
  assert.equal(dry.current.contracts, 0);
  const res = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(res.statusCode, 200, res.body);
  const back = (await a.get(`${C}/${k.id}`)).json();
  assert.equal(back.taskOrders[0].number, "SAMPLE-TO-0001");
  assert.equal(back.value, 1250000.5);

  const before = { contracts: rows(db, "contracts"), orders: rows(db, "task_orders") };
  const bad: [string, (b: any) => void, RegExp][] = [
    ["status", b => { b.tables.contracts[0].status = "Shipped"; }, /contracts row 1 has a status value that is not one of the app's choices/],
    ["value", b => { b.tables.contracts[0].value = -5; }, /contracts row 1 has a value that is not an amount/],
    ["value text", b => { b.tables.task_orders[0].value = "lots"; }, /task_orders row 1 has a value that is not an amount/],
    ["date", b => { b.tables.contracts[0].pop_end = "2027-02-30"; }, /contracts row 1 has a pop_end value that is not a YYYY-MM-DD date/],
    ["id", b => { b.tables.task_orders[0].id = "<img src=x>"; }, /task_orders row 1 has an id that is not/],
    ["source link", b => { b.tables.pursuits[0].source_url = "javascript:alert(1)"; }, /pursuits row 1 has a source link that is not a sam.gov page/]
  ];
  for (const [label, edit, error] of bad) {
    const copy = JSON.parse(JSON.stringify(backup));
    edit(copy);
    const r = await a.send("POST", "/api/backup/restore", { backup: copy, confirm: "RESTORE" });
    assert.equal(r.statusCode, 400, label);
    assert.match(r.json().error, error, label);
  }
  const orphan = JSON.parse(JSON.stringify(backup));
  orphan.tables.contracts = [];
  const r = await a.send("POST", "/api/backup/restore", { backup: orphan, confirm: "RESTORE" });
  assert.equal(r.statusCode, 400, "a task order without its contract breaks a database rule");
  assert.match(r.json().error, /task_orders row 1 breaks a database rule.*Nothing was changed/);
  assert.deepEqual({ contracts: rows(db, "contracts"), orders: rows(db, "task_orders") }, before);

  const cut = JSON.parse(JSON.stringify(backup));
  cut.tables.partners = cut.tables.partners.filter((p: any) => p.id !== "p1");
  const cleared = await a.send("POST", "/api/backup/restore", { backup: cut, confirm: "RESTORE" });
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal((await a.get(`${C}/${k.id}`)).json().partner, "", "a link to a partner the file does not have is cleared");
});

test("Durable Object storage: contract, task order and cascade writes run inside transactionSync", async () => {
  const { db, a } = await admin(openTestDb("do"));
  const k = (await a.send("POST", C, contract({ pursuit: "o3" }))).json();
  assert.equal((await a.send("POST", `${C}/${k.id}/task-orders`, order())).statusCode, 201);
  assert.equal((await a.send("PUT", `${C}/${k.id}`, { status: "Completed" })).statusCode, 200);
  assert.equal((await a.send("DELETE", "/api/pursuits/o3")).statusCode, 200);
  assert.deepEqual([rows(db, "contracts").length, rows(db, "task_orders").length], [0, 0]);
  assert.ok(activity(db).some(r => r.entity === "contract" && r.summary === 'Deleted contract "SAMPLE-K-0001" with its pursuit'));
});
