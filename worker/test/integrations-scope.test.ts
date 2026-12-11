// Activity visibility for contracts, task orders and the SAM.gov feed: each entry is recorded under the person who acted and
// seen only by them and the account owner, in the log and its filters, record history, the dashboard, search, backup export
// and the Integrations card's last sync. Scheduled syncs have no user, so only the owner sees them. Port of
// app/test/integrations-scope.test.ts through the Worker HTTP layer and the SQL shim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { SCHEDULED_ACTOR, loadSamConfig, runSamSync, type SamDeps } from "../../app/src/sam.js";

const KEY = "test-only-sam-key-" + Math.random().toString(36).slice(2);
const NOW = Date.UTC(2026, 10, 10, 15, 0);
const ADMIN2 = "admin2@example.com", ADMIN3 = "admin3@example.com", EDITOR = "editor@example.com";
const userIds = (rows: any[]) => [...new Set(rows.map(r => r.user_id))];
const contract = (number: string, over: Record<string, unknown> = {}) => ({ number, vehicle: "Sample Enterprise IDIQ", value: 500000, popStart: "2026-01-01", popEnd: "2027-12-31", pursuit: "o1", ...over });

// Fictional stand-ins for SAM.gov replies; fetch is mocked and nothing reaches the network.
const notice = (id: string) => ({ noticeId: id, title: `Fictional Zephyrine Services ${id}`, solicitationNumber: `SAMPLE-SOL-${id.slice(0, 6)}`, fullParentPathName: "DEPARTMENT OF EXAMPLES",
  postedDate: "2026-11-09", type: "Solicitation", typeOfSetAside: "SBA", responseDeadLine: "2026-12-01", naicsCode: "541512" });
function samMock() {
  const batches = [[notice("f1a2b3c4d5e60001")], [notice("f1a2b3c4d5e60002")], [notice("f1a2b3c4d5e60002"), notice("f1a2b3c4d5e60003")]];
  let n = 0;
  const fetch = (async () => {
    const notices = batches[Math.min(n++, batches.length - 1)];
    return new Response(JSON.stringify({ totalRecords: notices.length, opportunitiesData: notices }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { config: loadSamConfig({}), apiKey: () => KEY, fetch, now: () => NOW } satisfies SamDeps;
}

async function people(sam?: SamDeps) {
  const { app, db } = await setup({}, undefined, sam ? { sam } : {});
  const ids: Record<string, number> = { [ADMIN]: (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id };
  ids[ADMIN2] = await addUser(db, ADMIN2, "Admin");
  ids[ADMIN3] = await addUser(db, ADMIN3, "Admin");
  ids[EDITOR] = await addUser(db, EDITOR, "Editor");
  assert.deepEqual((db.prepare("SELECT id FROM users WHERE is_owner = 1").all() as any[]).map(r => r.id), [ids[ADMIN]], "the seed's admin is the owner");
  return { app, db, ids, owner: await login(app, ADMIN), admin2: await login(app, ADMIN2), admin3: await login(app, ADMIN3), editor: await login(app, EDITOR) };
}

test("contracts and task orders: a non-owner Admin sees only their own entries in the log, filters, record history, dashboard, search and export; the owner sees everyone's", async () => {
  const { db, ids, owner, admin2, editor } = await people();
  const mine = (await owner.send("POST", "/api/contracts", contract("ZEPHYRA-OWN-1"))).json();
  assert.equal((await owner.send("POST", `/api/contracts/${mine.id}/task-orders`, { number: "ZEPHYRA-TO-OWN" })).statusCode, 201);
  const theirs = (await admin2.send("POST", "/api/contracts", contract("ZEPHYRA-ADM-2", { pursuit: "", partner: "p1" }))).json();
  const theirOrder = (await admin2.send("POST", `/api/contracts/${theirs.id}/task-orders`, { number: "ZEPHYRA-TO-ADM" })).json().taskOrders[0].id;
  assert.equal((await admin2.send("PUT", `/api/contracts/${mine.id}`, { status: "Option period" })).statusCode, 200, "a non-owner Admin edits the owner's contract");
  assert.equal((await editor.send("PUT", `/api/contracts/${theirs.id}`, { notes: "Fictional note." })).statusCode, 200);
  const edId = (await editor.send("POST", "/api/contracts", contract("ZEPHYRA-ED-3"))).json().id;

  const entries = activity(db).filter(r => r.entity === "contract" || r.entity === "task_order");
  assert.deepEqual(entries.map(r => r.user_id), [ids[ADMIN], ids[ADMIN], ids[ADMIN2], ids[ADMIN2], ids[ADMIN2], ids[EDITOR], ids[EDITOR]], "recorded under the acting user");

  const ownerLog = (await owner.get("/api/activity?limit=500")).json().filter((r: any) => r.entity === "contract" || r.entity === "task_order");
  assert.deepEqual(ownerLog.map((r: any) => r.id).reverse(), entries.map(r => r.id), "the owner sees every contract and task order entry");
  const a2Log = (await admin2.get("/api/activity?limit=500")).json();
  assert.deepEqual(userIds(a2Log), [ids[ADMIN2]], "the non-owner Admin sees only their own");
  assert.deepEqual(a2Log.filter((r: any) => r.entity === "contract" || r.entity === "task_order").map((r: any) => r.summary).reverse(),
    ['Added contract "ZEPHYRA-ADM-2"', 'Added task order "ZEPHYRA-TO-ADM" to contract "ZEPHYRA-ADM-2"', 'Edited contract "ZEPHYRA-OWN-1": status']);

  for (const q of ["entity=contract", "entity=task_order", "action=create&entity=contract", "action=edit", `entity=contract&entityId=${edId}`]) {
    const rows = (await admin2.get(`/api/activity?${q}`)).json();
    assert.ok(rows.every((r: any) => r.user_id === ids[ADMIN2]), `Admin2 ${q}`);
  }
  assert.deepEqual((await admin2.get(`/api/activity?entity=contract&entityId=${edId}`)).json(), [], "nothing of the Editor's contract");
  assert.deepEqual((await admin2.get("/api/activity?entity=task_order&action=create")).json().map((r: any) => r.entity_id), [theirOrder], "only their own task order, not the owner's");
  assert.equal((await owner.get("/api/activity?entity=task_order&action=create")).json().length, 2);

  const history = async (cl: typeof owner, id: string) => (await cl.get(`/api/activity?entity=contract&entityId=${id}`)).json().map((r: any) => [r.user_id, r.action]).reverse();
  assert.deepEqual(await history(owner, mine.id), [[ids[ADMIN], "create"], [ids[ADMIN2], "edit"]], "owner: the whole history of their contract");
  assert.deepEqual(await history(admin2, mine.id), [[ids[ADMIN2], "edit"]], "Admin2: only their own edit of the owner's contract");
  assert.deepEqual(await history(owner, theirs.id), [[ids[ADMIN2], "create"], [ids[EDITOR], "edit"]], "owner: another person's contract");
  assert.deepEqual(await history(admin2, theirs.id), [[ids[ADMIN2], "create"]], "Admin2: not the Editor's edit");
  assert.deepEqual(await history(editor, theirs.id), [[ids[EDITOR], "edit"]]);

  const ownerDash = (await owner.get("/api/dashboard")).json().recentActivity;
  assert.equal(ownerDash.scope, "team");
  assert.ok(ownerDash.items.some((i: any) => i.user_email === ADMIN2 && i.entity === "contract"), "owner's dashboard shows Admin2's contract work");
  const a2Dash = (await admin2.get("/api/dashboard")).json().recentActivity;
  assert.equal(a2Dash.scope, "mine");
  assert.ok(a2Dash.items.length && a2Dash.items.every((i: any) => i.user_email === ADMIN2));

  const found = async (cl: typeof owner, q: string) => (await cl.get(`/api/search?q=${q}&type=activity`)).json().groups[0];
  assert.equal((await found(owner, "zephyra")).total, 7, "owner: every contract and task order entry");
  assert.equal((await found(admin2, "zephyra")).total, 3, "Admin2: their own three");
  assert.equal((await found(admin2, "zephyra-ed")).total, 0, "Admin2: none of the Editor's");
  assert.equal((await found(admin2, "zephyra-to-own")).total, 0, "Admin2: none of the owner's task order");

  const full = JSON.parse((await owner.get("/api/backup/export")).body).tables.activity_log;
  assert.ok(entries.every(e => full.some((r: any) => r.id === e.id)), "the owner's export has every contract entry");
  const part = JSON.parse((await admin2.get("/api/backup/export")).body);
  assert.deepEqual(userIds(part.tables.activity_log), [ids[ADMIN2]]);
  assert.equal(part.tables.contracts.length, 3, "the records themselves are all exported");

  assert.equal((await owner.send("DELETE", "/api/pursuits/o1")).statusCode, 200, "the owner's pursuit delete takes its contracts with it");
  const cascade = activity(db).filter(r => r.entity === "contract" && r.action === "delete");
  assert.deepEqual(cascade.map(r => r.user_id), [ids[ADMIN], ids[ADMIN]], "cascade deletes are the owner's");
  assert.ok(!(await admin2.get("/api/activity?entity=contract&action=delete")).json().length, "Admin2 does not see them");
  assert.equal((await owner.get("/api/activity?entity=contract&action=delete")).json().length, 2);
});

test("SAM.gov: searches and manual syncs are the acting Admin's, scheduled syncs only the owner's, everywhere activity is read", async () => {
  const sam = samMock();
  const { db, ids, owner, admin2, admin3 } = await people(sam);
  const saved = (await owner.send("POST", "/api/integrations/sam/searches", { name: "Fictional owner search", naics: [] })).json();
  assert.equal((await admin2.send("PUT", `/api/integrations/sam/searches/${saved.id}`, { name: "Fictional search, renamed by Admin2" })).statusCode, 200);
  const manual = (await admin2.send("POST", "/api/integrations/sam/sync")).json();
  assert.equal(manual.imported, 1);
  const scheduled = await runSamSync(db, sam, SCHEDULED_ACTOR, "scheduled");
  assert.ok("ok" in scheduled && scheduled.imported === 1);
  assert.equal((await owner.send("POST", "/api/integrations/sam/sync")).json().imported, 1);

  const sam_ = (rows: any[]) => rows.filter(r => r.action === "sam_sync" || r.entity === "sam_search" || /SAM\.gov notice/.test(r.summary));
  const all = sam_(activity(db));
  assert.deepEqual(all.map(r => [r.user_id, r.action, r.entity]), [
    [ids[ADMIN], "create", "sam_search"], [ids[ADMIN2], "edit", "sam_search"],
    [ids[ADMIN2], "create", "pursuit"], [ids[ADMIN2], "sam_sync", "integration"],
    [null, "create", "pursuit"], [null, "sam_sync", "integration"],
    [ids[ADMIN], "create", "pursuit"], [ids[ADMIN], "sam_sync", "integration"]
  ], "recorded under the acting Admin; the scheduled run under no user");
  assert.equal(all[5].user_email, SCHEDULED_ACTOR.email);

  assert.deepEqual(sam_((await owner.get("/api/activity?limit=500")).json()).map((r: any) => r.id).reverse(), all.map(r => r.id), "the owner sees every entry, scheduled ones included");
  const a2 = (await admin2.get("/api/activity?limit=500")).json();
  assert.deepEqual(userIds(a2), [ids[ADMIN2]]);
  assert.deepEqual(sam_(a2).map((r: any) => r.id).reverse(), all.filter(r => r.user_id === ids[ADMIN2]).map(r => r.id));
  assert.deepEqual((await admin2.get("/api/activity?action=sam_sync")).json().map((r: any) => r.user_id), [ids[ADMIN2]], "the sync filter");
  assert.equal((await owner.get("/api/activity?action=sam_sync&entity=integration")).json().length, 3);
  assert.ok((await admin3.get("/api/activity?entity=integration")).json().length === 0, "an Admin who never synced sees no syncs");

  const scheduledPursuit = all[4].entity_id;
  assert.equal((await owner.get(`/api/activity?entity=pursuit&entityId=${scheduledPursuit}`)).json().length, 1, "owner: the scheduled import in the record's history");
  assert.deepEqual((await admin2.get(`/api/activity?entity=pursuit&entityId=${scheduledPursuit}`)).json(), [], "Admin2: not in the record's history");
  assert.equal((await admin2.get(`/api/pursuits/${scheduledPursuit}`)).statusCode, 200, "the imported pursuit itself is a record everyone can read");

  const status = async (cl: typeof owner) => (await cl.get("/api/integrations")).json().sam.lastSync;
  const ownerLast = await status(owner);
  assert.deepEqual([ownerLast.at, ownerLast.trigger, ownerLast.imported, ownerLast.duplicates], [all[7].at, "manual", 1, 1], "the owner sees the latest sync, whoever ran it");
  const a2Last = await status(admin2);
  assert.deepEqual([a2Last.at, a2Last.trigger, a2Last.imported, a2Last.duplicates], [all[3].at, "manual", 1, 0], "Admin2 sees their own last sync, not the later ones");
  assert.equal(await status(admin3), null, "an Admin who never synced sees none");

  const ownerDash = (await owner.get("/api/dashboard")).json().recentActivity.items;
  assert.ok(ownerDash.some((i: any) => i.user_email === SCHEDULED_ACTOR.email), "owner's dashboard shows the scheduled sync");
  assert.ok((await admin2.get("/api/dashboard")).json().recentActivity.items.every((i: any) => i.user_email === ADMIN2));

  const hits = async (cl: typeof owner) => (await cl.get("/api/search?q=zephyrine&type=activity")).json().groups[0].total;
  assert.equal(await hits(owner), 3, "owner: every import");
  assert.equal(await hits(admin2), 1, "Admin2: their own import");
  assert.equal(await hits(admin3), 0);

  const exported = async (cl: typeof owner) => sam_(JSON.parse((await cl.get("/api/backup/export")).body).tables.activity_log);
  assert.equal((await exported(owner)).length, all.length);
  assert.deepEqual(userIds(await exported(admin2)), [ids[ADMIN2]]);
  assert.deepEqual(await exported(admin3), []);
});
