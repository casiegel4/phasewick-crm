// "See everyone's pursuits" (viewTeam): on for every role by default. Off, a role sees only pursuits the person created or is assigned to, on every page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAssistantContext } from "../../app/src/ai-assistant.js";
import { ADMIN, addUser, login, setup, type Client } from "./helpers.js";

async function rig(role: "Editor" | "Member" | "Manager" = "Editor") {
  const { app, db } = await setup({ clientsEnabled: true });
  await addUser(db, "person@example.com", role);
  const admin = await login(app, ADMIN), person = await login(app, "person@example.com");
  const make = async (c: Client, title: string) => (await c.send("POST", "/api/pursuits", { title, agency: "Example Agency", stage: "Capture", role: "Prime", totalValue: "2000000", awardDate: "2027-03-01" })).json().id as string;
  const mine = await make(person, "Zebrafish mine"), theirs = await make(admin, "Zebrafish theirs");
  const set = (on: boolean) => admin.send("PUT", "/api/permissions", { overrides: on ? {} : { [role]: { viewTeam: false } } });
  return { app, db, admin, person, mine, theirs, set };
}

test("on by default for all five roles, listed in Settings, and Members see the whole team's pursuits", async () => {
  const { admin, person, theirs } = await rig("Member");
  const row = (await admin.get("/api/permissions")).json().rows.find((r: any) => r.key === "viewTeam");
  assert.equal(row.label, "See everyone's pursuits");
  assert.deepEqual(row.allowed, { Admin: true, Manager: true, Editor: true, Member: true, Viewer: true });
  assert.equal((await person.get("/api/auth/me")).json().capabilities.viewTeam, true);
  assert.equal((await person.get(`/api/pursuits/${theirs}`)).statusCode, 200);
  assert.ok((await person.get("/api/bootstrap")).json().pursuits.some((p: any) => p.id === theirs));
});

test("off: lists, Home, Financials, search and export hold only the person's own pursuits, and turning it on restores them", async () => {
  const { person, mine, set } = await rig();
  const all = async () => ({
    list: (await person.get("/api/pursuits")).json().map((p: any) => p.id),
    boot: (await person.get("/api/bootstrap")).json().pursuits.map((p: any) => p.id),
    open: (await person.get("/api/dashboard")).json().counts.openPursuits,
    tcv: (await person.get("/api/financials")).json().totals.tcv,
    found: (await person.get("/api/search?q=zebrafish")).json().groups.find((g: any) => g.type === "pursuits").total,
    csv: (await person.get("/api/export/pursuits.csv")).body.trim().split("\n").length - 1
  });
  const before = await all();
  assert.ok(before.list.length > 2);
  assert.equal(before.found, 2);
  await set(false);
  assert.deepEqual(await all(), { list: [mine], boot: [mine], open: 1, tcv: 2000000, found: 1, csv: 1 });
  assert.equal((await person.get("/api/auth/me")).json().capabilities.viewTeam, false);
  await set(true);
  assert.deepEqual(await all(), before);
});

test("off: someone else's pursuit is a 404 to open, edit, delete, write proposals on or set a client for", async () => {
  const { person, mine, theirs, set } = await rig("Manager");
  await set(false);
  const at = `/api/pursuits/${theirs}`;
  for (const r of [person.get(at), person.send("PUT", at, { title: "x" }), person.send("DELETE", at), person.get(`${at}/proposals`), person.send("POST", `${at}/proposals`, { kind: "Cover letter", title: "x", body: "" }), person.send("PUT", `${at}/client`, { client_id: null })]) {
    assert.equal((await r).statusCode, 404);
  }
  assert.equal((await person.send("PUT", `/api/pursuits/${mine}`, { title: "Zebrafish renamed" })).statusCode, 200);
});

test("off: contracts are limited to the person's own and those under their pursuits; profile edits do not name others' pursuits", async () => {
  const { admin, person, mine, theirs, set } = await rig();
  const add = async (c: Client, number: string, pursuit: string) => (await c.send("POST", "/api/contracts", { number, pursuit, status: "Active", value: "1000" })).json().id as string;
  const hidden = await add(admin, "SAMPLE-H", theirs), shown = await add(admin, "SAMPLE-S", mine);
  await set(false);
  const ids = (rows: any[]) => rows.map(r => r.id);
  assert.deepEqual(ids((await person.get("/api/contracts")).json()), [shown]);
  assert.deepEqual(ids((await person.get("/api/bootstrap")).json().contracts), [shown]);
  assert.equal((await person.get(`/api/contracts/${hidden}`)).statusCode, 404);
  assert.equal((await person.send("PUT", `/api/contracts/${hidden}`, { notes: "x" })).statusCode, 404);
  assert.equal((await person.send("DELETE", `/api/contracts/${hidden}`)).statusCode, 404);
  const profile = (await person.get("/api/profile")).json().profile;
  const saved = (await person.send("PUT", "/api/profile", { ...profile, naics: [], setAsides: [] })).json();
  assert.deepEqual(Object.keys(saved.scores), [mine]);
  assert.ok(saved.rescored.every((p: any) => p.id === mine));
});

test("the account owner always sees everyone's pursuits, and client pages follow the setting", async () => {
  const { db, admin, person, theirs, set } = await rig();
  const client = (await admin.send("POST", "/api/clients", { name: "Example Client Co" })).json();
  assert.equal((await admin.send("PUT", `/api/pursuits/${theirs}/client`, { client_id: client.id })).statusCode, 200);
  assert.equal((await person.get(`/api/clients/${client.id}`)).statusCode, 200);
  await set(false);
  assert.equal((await person.get(`/api/clients/${client.id}`)).statusCode, 404);
  db.prepare("UPDATE users SET is_owner = 0").run();
  db.prepare("UPDATE users SET is_owner = 1 WHERE email = 'person@example.com'").run();
  assert.equal((await person.get(`/api/clients/${client.id}`)).statusCode, 200);
  assert.equal((await person.get(`/api/pursuits/${theirs}`)).statusCode, 200);
});

test("off: follow-ups and Respond-by items are the person's own, assigned to them or on their pursuits, everywhere they show", async () => {
  const { db, admin, person, mine, theirs, set } = await rig();
  const me = (await person.get("/api/auth/me")).json().user.id, boss = (await admin.get("/api/auth/me")).json().user.id;
  const partner = (await admin.send("POST", "/api/partners", { name: "Example Quokka Partner", type: "Sub" })).json().id;
  const fu = async (text: string, extra: object) => { const r = await admin.send("POST", "/api/followups", { text: `Quokka ${text}`, type: "Task", due: "2026-01-05", ownerUser: boss, ...extra }); assert.equal(r.statusCode, 201, r.body); return r.json().id as string; };
  const rb = async (title: string, extra: object) => { const r = await admin.send("POST", "/api/responses", { title: `Quokka ${title}`, kind: "RFI", due: "2026-01-05T09:00", owner: String(boss), ...extra }); assert.equal(r.statusCode, 201, r.body); return r.json().id as string; };
  const fuHidden = await fu("hidden", { pursuit: theirs }), fuPartner = await fu("partner", { partner });
  const fuShown = [await fu("on mine", { pursuit: mine }), await fu("assigned", { pursuit: theirs, ownerUser: me })].sort();
  const rbHidden = [await rb("hidden", { pursuit: theirs }), await rb("loose", {})];
  const rbShown = [await rb("on mine", { pursuit: mine }), await rb("assigned", { owner: String(me) })].sort();
  const ids = (rows: any[]) => rows.map(r => r.id).sort();
  const all = async () => {
    const boot = (await person.get("/api/bootstrap")).json(), dash = (await person.get("/api/dashboard")).json(), found = (await person.get("/api/search?q=quokka")).json().groups;
    return {
      fu: ids((await person.get("/api/followups")).json()), rb: ids((await person.get("/api/responses")).json()), bootFu: ids(boot.followups), bootRb: ids(boot.responses),
      dashFu: dash.counts.followupsOpen, dashRb: dash.counts.respondOpen, groups: dash.respondGroups.reduce((n: number, g: any) => n + g.open, 0),
      foundFu: found.find((g: any) => g.type === "followups").total, foundRb: found.find((g: any) => g.type === "responses").total
    };
  };
  const before = await all();
  for (const id of [fuHidden, fuPartner, ...fuShown]) assert.ok(before.fu.includes(id));
  for (const id of [...rbHidden, ...rbShown]) assert.ok(before.rb.includes(id));
  assert.equal(before.foundFu, 4);
  assert.equal(before.foundRb, 4);
  await set(false);
  assert.deepEqual(await all(), { fu: fuShown, rb: rbShown, bootFu: fuShown, bootRb: rbShown, dashFu: 2, dashRb: 2, groups: 2, foundFu: 2, foundRb: 2 });
  for (const r of [person.send("PUT", `/api/followups/${fuHidden}`, { text: "x" }), person.send("POST", `/api/followups/${fuHidden}/done`, {}), person.send("DELETE", `/api/followups/${fuHidden}`),
    person.send("PUT", `/api/responses/${rbHidden[0]}`, { title: "x" }), person.send("POST", `/api/responses/${rbHidden[0]}/status`, { status: "Drafting" }), person.send("DELETE", `/api/responses/${rbHidden[0]}`)]) assert.equal((await r).statusCode, 404);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM followups WHERE id = ?").get(fuHidden) as any).n, 1);
  // An assigned follow-up on a hidden pursuit can still be edited and completed, without losing its link.
  const assigned = (await person.get("/api/followups?scope=mine")).json()[0];
  assert.equal((await person.send("PUT", `/api/followups/${assigned.id}`, { ...assigned, notes: "Called" })).json().pursuit, theirs);
  assert.equal((await person.send("POST", `/api/followups/${assigned.id}/done`, {})).json().done, true);
  await person.send("POST", `/api/followups/${assigned.id}/done`, { done: false });
  await set(true);
  assert.deepEqual(await all(), before);
});

test("off: nothing can be linked to a pursuit the person cannot see", async () => {
  const { person, mine, theirs, set } = await rig();
  const tries = (pursuit: string) => [person.send("POST", "/api/followups", { text: "Sample", type: "Task", due: "2026-01-05", pursuit }),
    person.send("POST", "/api/contracts", { number: `S-${pursuit}`, pursuit, status: "Active", value: "1" })];
  await set(false);
  for (const r of tries(theirs)) { assert.equal((await r).statusCode, 400); assert.equal((await r).json().fields.pursuit, "That pursuit does not exist."); }
  for (const r of tries(mine)) assert.equal((await r).statusCode, 201);
  await set(true);
  for (const r of tries(theirs)) assert.equal((await r).statusCode, 201);
});

test("off: partner joint pursuits, contributions and history leave out pursuits the person cannot see", async () => {
  const { admin, person, mine, theirs, set } = await rig();
  const partner = (await admin.send("POST", "/api/partners", { name: "Example Joint Partner", type: "Sub" })).json().id;
  for (const id of [mine, theirs]) {
    assert.equal((await admin.send("PUT", `/api/pursuits/${id}`, { partners: [partner] })).statusCode, 200);
    assert.equal((await admin.send("PUT", `/api/partners/${partner}/contributions/${id}`, { capability: "Radar" })).statusCode, 200);
  }
  const views = async () => [(await person.get(`/api/partners/${partner}`)).json(), (await person.get("/api/partners")).json().find((p: any) => p.id === partner), (await person.get("/api/bootstrap")).json().partners.find((p: any) => p.id === partner)];
  for (const p of await views()) { assert.equal(p.jointPursuits, 2); assert.deepEqual(Object.keys(p.contributions).sort(), [mine, theirs].sort()); assert.match(JSON.stringify(p.history), /Zebrafish theirs/); }
  await set(false);
  for (const p of await views()) {
    assert.equal(p.jointPursuits, 1);
    assert.deepEqual(Object.keys(p.contributions), [mine]);
    assert.doesNotMatch(JSON.stringify(p), /Zebrafish theirs/);
    assert.match(JSON.stringify(p.history), /Zebrafish mine/);
  }
  assert.equal((await person.send("PUT", `/api/partners/${partner}/contributions/${theirs}`, { capability: "x" })).statusCode, 404);
  const saved = await person.send("PUT", `/api/partners/${partner}`, { notes: "Sample note" });
  assert.equal(saved.statusCode, 200);
  assert.doesNotMatch(saved.body, /Zebrafish theirs/);
  await set(true);
  for (const p of await views()) { assert.equal(p.jointPursuits, 2); assert.match(JSON.stringify(p.history), /Zebrafish theirs/); }
});

test("off: a company roadmap item hides its pursuit, and saving the item keeps the hidden link", async () => {
  const { db, admin, person, theirs, set } = await rig();
  const item = (await admin.send("POST", "/api/roadmap", { platform: "Sample platform", cocom: "Other", startDate: "2027-01-01", endDate: "2027-06-01", pursuitId: theirs })).json();
  const seen = async () => (await person.get("/api/roadmap")).json().items.find((i: any) => i.id === item.id);
  assert.equal((await seen()).pursuitTitle, "Zebrafish theirs");
  await set(false);
  const hidden = await seen();
  assert.deepEqual([hidden.pursuitId, hidden.pursuitTitle], ["", ""]);
  assert.equal((await person.send("PUT", `/api/roadmap/${item.id}`, { ...hidden, notes: "Sample note" })).statusCode, 200);
  assert.equal((db.prepare("SELECT pursuit_id FROM roadmap_items WHERE id = ?").get(item.id) as any).pursuit_id, theirs);
});

test("client page activity: each person sees only their own entries, and only the account owner sees everyone's", async () => {
  const { app, db, admin, person, mine } = await rig("Member");
  await addUser(db, "admin2@example.com", "Admin");
  const admin2 = await login(app, "admin2@example.com");
  const client = (await admin.send("POST", "/api/clients", { name: "Example Activity Client" })).json();
  assert.equal((await admin.send("PUT", `/api/pursuits/${mine}/client`, { client_id: client.id })).statusCode, 200);
  assert.equal((await admin.send("PUT", `/api/pursuits/${mine}`, { notes: "Secret from the owner" })).statusCode, 200);
  assert.equal((await person.send("PUT", `/api/pursuits/${mine}`, { notes: "Written by the member" })).statusCode, 200);
  assert.equal((await admin2.send("PUT", `/api/clients/${client.id}`, { description: "Written by the second admin" })).statusCode, 200);
  const log = async (c: Client) => JSON.stringify((await c.get(`/api/clients/${client.id}`)).json().recentActivity.map((r: any) => [r.summary, r.changes.notes?.to, r.changes.description?.to, r.user_email]));
  const member = await log(person), second = await log(admin2), owner = await log(admin);
  assert.match(member, /Written by the member/);
  assert.doesNotMatch(member, /Secret from the owner|second admin|@example\.com/);
  assert.match(second, /Written by the second admin/);
  assert.doesNotMatch(second, /Secret from the owner|by the member|@example\.com/);
  for (const s of [/Secret from the owner/, /Written by the member/, /Written by the second admin/, /person@example\.com/]) assert.match(owner, s);
});

test("off: someone else's pursuit import is hidden and cannot be undone by this person", async () => {
  const { admin, person } = await rig();
  const csv = "Opportunity Title,Customer,Stage\nSample Imported Pursuit,Example Agency,Capture";
  const commit = async (c: Client) => { const r = await c.send("POST", "/api/import/commit", { kind: "pursuits", csv }); assert.equal(r.statusCode, 201, r.body); return r.json().batchId as string; };
  const batch = await commit(admin);
  const allow = (viewTeam: boolean) => admin.send("PUT", "/api/permissions", { overrides: { Editor: { importPursuits: true, ...(viewTeam ? {} : { viewTeam: false }) } } });
  const listed = async () => (await person.get("/api/import/batches")).json().some((b: any) => b.id === batch);
  await allow(true);
  assert.equal(await listed(), true);
  await allow(false);
  assert.equal(await listed(), false);
  assert.equal((await person.send("POST", `/api/import/batches/${batch}/undo`)).statusCode, 404);
  await allow(true);
  assert.equal((await person.send("POST", `/api/import/batches/${batch}/undo`)).statusCode, 200);
});

test("AI context for a pursuit quotes only the activity the person may see", async () => {
  const { db, admin, person, mine } = await rig("Member");
  const me = (await person.get("/api/auth/me")).json(), boss = (await admin.get("/api/auth/me")).json();
  await admin.send("PUT", `/api/pursuits/${mine}`, { title: "Renamed by the owner" });
  await person.send("PUT", `/api/pursuits/${mine}`, { title: "Renamed by the member" });
  const context = (u: any) => { const r = buildAssistantContext(db, { ...u.user, caps: u.capabilities }, { type: "pursuit", id: mine }, { clientsEnabled: true }); assert.ok(r.ok); return r.data.split("Recent activity")[1]; };
  assert.doesNotMatch(context(me), /Renamed by the owner/);
  assert.match(context(me), /Renamed by the member/);
  assert.match(context(boss), /Renamed by the owner/);
});

const partnerViews = async (c: Client, id: string) => [(await c.get(`/api/partners/${id}`)).json(), (await c.get("/api/partners")).json().find((p: any) => p.id === id), (await c.get("/api/bootstrap")).json().partners.find((p: any) => p.id === id)];
const storedHistory = (db: any, id: string) => JSON.parse(db.prepare("SELECT history FROM partners WHERE id = ?").get(id).history) as any[];
const storeHistory = (db: any, id: string, rows: unknown[]) => db.prepare("UPDATE partners SET history = ? WHERE id = ?").run(JSON.stringify(rows), id);
const note = (text: string, extra: object = {}) => ({ d: "2026-01-05", by: "Sample", text, ...extra });

test("off: the sample partner history does not name the pursuit it is about, for any role", async () => {
  const { app, db, admin } = await rig("Manager");
  assert.equal(storedHistory(db, "p7")[0].pursuitId, "o9");
  const roles = ["Manager", "Editor", "Member", "Viewer"] as const;
  await admin.send("PUT", "/api/permissions", { overrides: Object.fromEntries(roles.map(r => [r, { viewTeam: false }])) });
  const people: Client[] = [];
  for (const role of roles) {
    await addUser(db, `${role.toLowerCase()}@example.com`, role);
    const c = await login(app, `${role.toLowerCase()}@example.com`);
    people.push(c);
    assert.equal((await c.get("/api/pursuits/o9")).statusCode, 404);
    for (const p of await partnerViews(c, "p7")) assert.doesNotMatch(JSON.stringify(p), /Prototype Field Data Hub/, role);
    assert.match(JSON.stringify((await c.get("/api/partners/p8")).json().history), /Referred by Example Prime Systems/, "ordinary history stays");
  }
  await admin.send("PUT", "/api/permissions", { overrides: {} });
  const expected = storedHistory(db, "p7").map(({ d, by, text }) => ({ d, by, text }));
  assert.equal(expected[0].text, "New call posted: Prototype Field Data Hub.");
  for (const c of [admin, ...people]) for (const p of await partnerViews(c, "p7")) assert.deepEqual(p.history, expected);
});

test("off: newly written partner history follows its pursuit through renames and deletes", async () => {
  const { db, admin, person, mine, theirs, set } = await rig();
  const partner = (await admin.send("POST", "/api/partners", { name: "Example Linked Partner", type: "Sub", history: [note("Forged", { pursuitId: theirs })] })).json().id;
  assert.deepEqual(storedHistory(db, partner).map(h => [h.text, h.pursuitId]), [["Created.", undefined]]);
  for (const id of [mine, theirs]) {
    await admin.send("PUT", `/api/pursuits/${id}`, { partners: [partner] });
    const saved = await admin.send("PUT", `/api/partners/${partner}/contributions/${id}`, { capability: id === mine ? "Radar" : "Sonar" });
    assert.equal(storedHistory(db, partner)[0].pursuitId, id);
    assert.deepEqual(Object.keys(saved.json().history[0]), ["d", "by", "text"]);
  }
  await admin.send("PUT", `/api/partners/${partner}/contributions/${theirs}`, { capability: "", pursuitId: mine });
  assert.equal(storedHistory(db, partner)[0].pursuitId, theirs);
  await admin.send("PUT", `/api/pursuits/${mine}`, { title: "Renamed mine" });
  await admin.send("PUT", `/api/pursuits/${theirs}`, { title: "Renamed theirs" });
  // A client cannot relink history by sending it back.
  assert.equal((await person.send("PUT", `/api/partners/${partner}`, { history: storedHistory(db, partner).map(h => ({ ...h, pursuitId: mine })) })).statusCode, 200);
  assert.equal(storedHistory(db, partner)[0].pursuitId, theirs);
  await set(false);
  const texts = async () => (await partnerViews(person, partner)).map(p => { assert.ok(p.history.every((h: any) => !("pursuitId" in h))); return p.history.map((h: any) => h.text).join("|"); });
  for (const t of await texts()) assert.equal(t, 'Capability on "Zebrafish mine": Radar.|Created.');
  for (const url of [`/api/partners/${partner}`, `/api/partners/${partner}/contributions/${mine}`]) {
    const saved = await person.send("PUT", url, url.includes("contributions") ? { capability: "Radar" } : {});
    assert.equal(saved.statusCode, 200);
    assert.doesNotMatch(saved.body, /Zebrafish theirs|pursuitId/);
  }
  assert.equal((await person.send("DELETE", `/api/pursuits/${mine}`)).statusCode, 200);
  for (const t of await texts()) assert.equal(t, "Created.");
  const backup = (await admin.get("/api/backup/export")).json().tables.partners.find((p: any) => p.id === partner);
  assert.deepEqual(JSON.parse(backup.history).map((h: any) => h.pursuitId), [theirs, theirs, mine, undefined]);
  await set(true);
  for (const p of await partnerViews(person, partner)) assert.deepEqual(p.history.map((h: any) => Object.keys(h)), Array(4).fill(["d", "by", "text"]));
});

test("off: unlinked older partner history is shown only when it clearly belongs to one pursuit the person sees", async () => {
  const { db, admin, person, mine, theirs, set } = await rig();
  const partner = (await admin.send("POST", "/api/partners", { name: "Example Legacy Partner", type: "Sub" })).json().id;
  storeHistory(db, "p7", storedHistory(db, "p7").map(({ pursuitId, ...h }) => h));
  storeHistory(db, "p1", storedHistory(db, "p1").map(({ pursuitId, ...h }) => h));
  storeHistory(db, partner, [
    note('Capability on "Zebrafish mine": Radar.'), note('Cleared the capability on "Zebrafish mine".'),
    note('Capability on "Zebrafish theirs": Sonar.'), note("New call posted: Zebrafish theirs."), note('Capability on "Long gone": Radio.'),
    note("Spoke about zebrafish theirs today."), note("Met at the trade show."), note("Updated notes.")
  ]);
  await set(false);
  const texts = async (id = partner) => { const v = (await partnerViews(person, id)).map(p => p.history.map((h: any) => h.text)); assert.deepEqual(v[1], v[0]); assert.deepEqual(v[2], v[0]); return v[0] as string[]; };
  const plain = ["Met at the trade show.", "Updated notes."];
  assert.deepEqual(await texts(), ['Capability on "Zebrafish mine": Radar.', 'Cleared the capability on "Zebrafish mine".', ...plain]);
  assert.deepEqual(await texts("p7"), []);
  assert.deepEqual(await texts("p1"), []);
  db.prepare("UPDATE pursuits SET title = ? WHERE id = ?").run("Zebrafish mine", "o6");
  assert.deepEqual(await texts(), plain, "a duplicate title hides the note");
  db.prepare("UPDATE pursuits SET title = ? WHERE id = ?").run('Zebrafish mine": Radar', "o6");
  assert.deepEqual(await texts(), ['Cleared the capability on "Zebrafish mine".', ...plain], "a hidden title inside the text hides the note");
  db.prepare("UPDATE pursuits SET title = ?, created_by = (SELECT created_by FROM pursuits WHERE id = ?) WHERE id = ?").run('Zebrafish mine": Radar.', mine, "o6");
  storeHistory(db, partner, [note('Capability on "Zebrafish mine": Radar.": Radio.'), note("Updated notes.")]);
  assert.deepEqual(await texts(), ["Updated notes."], "overlapping titles hide the note");

  // Renaming or deleting a pursuit fixes the link of its older notes, so a later pursuit with the same title cannot claim them.
  storeHistory(db, partner, [note('Capability on "Zebrafish theirs": Sonar.'), note("Spoke about Zebrafish theirs today.")]);
  await admin.send("PUT", `/api/pursuits/${theirs}`, { title: "Somewhere else" });
  await person.send("PUT", `/api/pursuits/${mine}`, { title: "Zebrafish theirs" });
  assert.deepEqual(storedHistory(db, partner).map(h => h.pursuitId), [theirs, theirs]);
  assert.deepEqual(await texts(), []);
  await admin.send("PUT", "/api/pursuits/o9", { title: "Renamed hub" });
  assert.deepEqual(await texts("p7"), []);
  await admin.send("DELETE", `/api/pursuits/${mine}`);
  storeHistory(db, partner, [note('Capability on "Somewhere else": Sonar.')]);
  await admin.send("DELETE", `/api/pursuits/${theirs}`);
  assert.equal(storedHistory(db, partner)[0].pursuitId, theirs);
});

test("off: partner history with a forged or broken pursuit link is hidden", async () => {
  const { db, admin, person, mine, theirs, set } = await rig();
  const partner = (await admin.send("POST", "/api/partners", { name: "Example Forged Partner", type: "Sub" })).json().id;
  storeHistory(db, partner, [
    ...["o-missing", "", null, 7, [mine], { id: mine }, theirs].map(pursuitId => note("Linked somewhere.", { pursuitId })),
    note('Capability on "Zebrafish theirs": Sonar.', { pursuitId: mine }),
    null, "Loose text", { d: "2026-01-05", text: ["Zebrafish theirs"] },
    note("Kept.", { pursuitId: mine }), note("Created.")
  ]);
  await set(false);
  for (const p of await partnerViews(person, partner)) assert.deepEqual(p.history, [note("Kept."), note("Created.")]);
  for (const url of ["/api/search?q=zebrafish", "/api/export/partners.csv"]) assert.doesNotMatch((await person.get(url)).body, /Zebrafish theirs|pursuitId/, url);
  const me = (await person.get("/api/auth/me")).json().user.id;
  db.prepare("UPDATE partners SET created_by = ? WHERE id = ?").run(me, partner);
  const auth = (await person.get("/api/auth/me")).json();
  const ctx = buildAssistantContext(db, { ...auth.user, caps: auth.capabilities }, { type: "partner", id: partner }, { clientsEnabled: true });
  assert.ok(ctx.ok);
  assert.doesNotMatch(ctx.data, /Zebrafish theirs/);
});
