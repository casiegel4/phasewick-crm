// Alex's suggestions, sections 3 to 6: partner details and joint pursuits, agreement expiry dates and automatic follow-ups,
// subcontract Requested support, and consortium fields. All data is fictional.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
// Paths resolve from app/test and worker/test alike, so this file is shared as-is.
import { REMINDER_DEFAULT, isJoint, reminderDays, startAgreementTimer, syncAgreementFollowups } from "../../app/src/partners.js";
import { loadSamConfig } from "../../app/src/sam.js";
import { startScheduledJobs } from "../../app/src/schedule.js";

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (t: Date) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
// Calendar days, so a daylight-saving change between today and the date cannot shift it by one.
const inDays = (d: number) => { const t = new Date(); t.setDate(t.getDate() + d); return localDate(t); };
const MIGRATIONS = new URL("../../app/migrations/", import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, new URL("../../", import.meta.url)), "utf8");
const BAD_LINKS = ["javascript:alert(1)", "  JavaScript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "/sites/partners/x", "../folder", "www.example.com/folder", "//example.com/x"];
const autoFollowups = (db: any, partner?: string) => (db.prepare(`SELECT f.*, r.kind, r.expires FROM followups f JOIN agreement_reminders r ON r.followup = f.id${partner ? " WHERE f.partner = ?" : ""} ORDER BY f.rowid`).all(...(partner ? [partner] : [])) as any[]);

// ---------- section 3: partners ----------
test("partners: main contact name, phone and email, current customers and a SharePoint folder link are saved and validated", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const body = { contactName: "Avery Fictional", contactPhone: "(555) 010-0199", contactEmail: "avery@example.com", customers: ["Office of Demo Programs", " Sample Agency Field Command ", ""],
    sharepoint: "https://sharepoint.example.com/sites/partners/Sample%20Mentor%20Group" };
  const res = await a.send("PUT", "/api/partners/p2", body);
  assert.equal(res.statusCode, 200, res.body);
  const p = res.json();
  assert.deepEqual([p.contactName, p.contactPhone, p.contactEmail, p.sharepoint], [body.contactName, body.contactPhone, body.contactEmail, body.sharepoint]);
  assert.deepEqual(p.customers, ["Office of Demo Programs", "Sample Agency Field Command"], "multiple customers, trimmed, blanks dropped");
  assert.equal(p.contact, "k12", "the linked contact record is kept");
  assert.equal((await a.send("PUT", "/api/partners/p2", { contactEmail: "not-an-email" })).json().fields.contactEmail, "Not a valid email address.");
  assert.equal((await a.send("PUT", "/api/partners/p2", { contactName: "n".repeat(121) })).json().fields.contactName, "Keep it under 120 characters.");
  const made = await a.send("POST", "/api/partners", { name: "Fictional Detail Co", contactName: "Sam Example", customers: ["Example Department of Programs"] });
  assert.equal(made.statusCode, 201);
  assert.deepEqual([made.json().contactName, made.json().customers], ["Sam Example", ["Example Department of Programs"]]);
  const seeded = (await a.get("/api/partners/p1")).json();
  assert.equal(seeded.contactName, "Jordan Example", "fictional seed values");
  assert.match(seeded.sharepoint, /^https:\/\/sharepoint\.example\.com\//);
});

test("partner links (SharePoint folder, official website) and write-up links refuse javascript:, data: and relative links without echoing them", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  for (const bad of BAD_LINKS) {
    for (const field of ["sharepoint", "website"]) {
      const res = await a.send("PUT", "/api/partners/p7", { [field]: bad });
      assert.equal(res.statusCode, 400, `${field}: ${bad}`);
      assert.match(res.json().fields[field], /https:\/\//);
      assert.ok(!res.body.includes("alert(1)") && !res.body.includes("base64"), "the value is not echoed");
    }
    const w = await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "Service desk", writeup: bad });
    assert.equal(w.statusCode, 400, `writeup: ${bad}`);
    assert.match(w.json().fields.writeup, /https:\/\//);
    assert.ok(!w.body.includes("alert(1)"));
    assert.equal((await a.send("POST", "/api/partners", { name: "Fictional Link Co", sharepoint: bad })).statusCode, 400);
  }
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partner_contributions").get() as any).n, 0, "nothing saved");
  assert.equal((await a.get("/api/partners/p7")).json().website, "https://consortium.example.org", "the seed link is untouched");
  const ok = await a.send("PUT", "/api/partners/p7", { sharepoint: "https://sharepoint.example.com/sites/partners/p7", website: "http://consortium.example.org/members" });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual([ok.json().sharepoint, ok.json().website], ["https://sharepoint.example.com/sites/partners/p7", "http://consortium.example.org/members"]);
  assert.equal((await a.send("PUT", "/api/partners/p7", { website: "" })).json().website, "", "a link can be cleared");
});

test("joint pursuit count: every pursuit the partner is on as prime or teaming partner, open or closed, except No-bid", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  for (const p of boot.partners) {
    const expected = boot.pursuits.filter((x: any) => isJoint(x, p.id)).length;
    assert.equal(p.jointPursuits, expected, p.id);
  }
  const byId = Object.fromEntries(boot.partners.map((p: any) => [p.id, p]));
  assert.equal(byId.p1.jointPursuits, 4, "o1, o7, o12 and o15");
  assert.equal(byId.p3.jointPursuits, 5, "closed pursuits count too");
  assert.equal(byId.p5.jointPursuits, 0, "its only pursuit is No-bid");
  assert.equal((await a.get("/api/partners/p5")).json().jointPursuits, 0);
  await a.send("POST", "/api/pursuits", { title: "Fictional Joint Pursuit", partners: ["p5"] });
  assert.equal((await a.get("/api/partners/p5")).json().jointPursuits, 1);
  assert.equal(((await a.get("/api/partners")).json() as any[]).find(p => p.id === "p5").jointPursuits, 1, "the list carries it too");
  await a.send("PUT", "/api/pursuits/o1", { partners: ["p1"] });
  assert.equal((await a.get("/api/partners/p4")).json().jointPursuits, byId.p4.jointPursuits - 1, "leaving a team lowers the count");
});

test("joint pursuit count: moving a pursuit to No-bid takes it out of the count, and moving it back puts it in again", async () => {
  assert.equal(isJoint({ stage: "No-bid", prime: "p1", partners: [] }, "p1"), false, "as prime");
  assert.equal(isJoint({ stage: "No-bid", prime: "", partners: ["p1"] }, "p1"), false, "as teaming partner");
  assert.equal(isJoint({ stage: "Capture", prime: "", partners: ["p1"] }, "p1"), true);
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const before = (await a.get("/api/partners/p1")).json().jointPursuits;
  assert.equal((await a.send("PUT", "/api/pursuits/o1", { stage: "No-bid" })).statusCode, 200);
  assert.equal((await a.get("/api/partners/p1")).json().jointPursuits, before - 1, "No-bid does not count");
  assert.equal(((await a.get("/api/bootstrap")).json().partners as any[]).find(p => p.id === "p1").jointPursuits, before - 1, "bootstrap agrees");
  assert.equal((await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "X" })).statusCode, 400, "no capability entry on a No-bid pursuit");
  await a.send("PUT", "/api/pursuits/o1", { stage: "Capture" });
  assert.equal((await a.get("/api/partners/p1")).json().jointPursuits, before);
});

test("capability contributed per joint pursuit: their capability or free text, an optional write-up link, one entry per pursuit", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const url = "https://sharepoint.example.com/sites/capture/writeups/service-desk";
  const res = await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "Service desk", writeup: url });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().contributions.o1.capability, "Service desk");
  assert.equal(res.json().contributions.o1.writeup, url);
  assert.match(res.json().history[0].text, /Capability on ".+": Service desk\./);
  const free = await a.send("PUT", "/api/partners/p1/contributions/o7", { capability: "  Surge staffing (fictional)  " });
  assert.equal(free.json().contributions.o7.capability, "Surge staffing (fictional)", "free text, trimmed");
  assert.equal(free.json().contributions.o7.writeup, "", "the write-up link is optional");
  const again = await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "Network operations", writeup: url });
  assert.equal(again.json().contributions.o1.capability, "Network operations");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partner_contributions WHERE partner = 'p1' AND pursuit = 'o1'").get() as any).n, 1, "updated in place");
  assert.equal(((await a.get("/api/bootstrap")).json().partners as any[]).find(p => p.id === "p1").contributions.o1.capability, "Network operations");

  assert.equal((await a.send("PUT", "/api/partners/p1/contributions/o2", { capability: "X" })).statusCode, 400, "not on that pursuit's team");
  assert.equal((await a.send("PUT", "/api/partners/p5/contributions/o14", { capability: "X" })).statusCode, 400, "No-bid was never pursued");
  assert.equal((await a.send("PUT", "/api/partners/p1/contributions/o404", { capability: "X" })).statusCode, 404);
  assert.equal((await a.send("PUT", "/api/partners/p404/contributions/o1", { capability: "X" })).statusCode, 404);
  assert.ok((await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "c".repeat(201) })).json().fields.capability);
  assert.ok((await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: ["Service desk"] })).json().fields.capability);

  const log = activity(db).filter(r => r.entity === "partner" && r.entity_id === "p1" && /capability contributed/.test(r.summary));
  assert.equal(log.length, 3);
  assert.deepEqual(JSON.parse(log[2].changes).capability, { from: "Service desk", to: "Network operations" });
  assert.ok(log.every(r => r.user_id !== null), "written with the acting user");

  const cleared = await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "", writeup: "" });
  assert.equal(cleared.json().contributions.o1, undefined, "both empty clears it");
  await a.send("PUT", "/api/pursuits/o7", { partners: [], prime: "", role: "Prime" });
  assert.equal((await a.get("/api/partners/p1")).json().contributions.o7, undefined, "off the team: not shown");
  await a.send("DELETE", "/api/pursuits/o7");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partner_contributions WHERE pursuit = 'o7'").get() as any).n, 0, "deleted with the pursuit");
});

test("Members edit capability entries only on partners they added", async () => {
  const { app, db } = await setup();
  await addUser(db, "member@example.com", "Member");
  const m = await login(app, "member@example.com");
  assert.equal((await m.send("PUT", "/api/partners/p1/contributions/o1", { capability: "Service desk" })).statusCode, 404);
  const mine = (await m.send("POST", "/api/partners", { name: "Fictional Member Co", caps: ["Logistics"] })).json();
  const o = (await m.send("POST", "/api/pursuits", { title: "Fictional Member Pursuit", partners: [mine.id] })).json();
  assert.equal((await m.send("PUT", `/api/partners/${mine.id}/contributions/${o.id}`, { capability: "Logistics" })).statusCode, 200);
});

// ---------- section 4: agreement expiry dates and follow-ups ----------
test("agreements: expiration dates are saved beside each status and validated", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("PUT", "/api/partners/p5", { ta: "Signed", taExpires: inDays(200), nda: "On file", ndaExpires: inDays(300) });
  assert.equal(res.statusCode, 200);
  assert.deepEqual([res.json().ta, res.json().taExpires, res.json().nda, res.json().ndaExpires], ["Signed", inDays(200), "On file", inDays(300)]);
  assert.match(res.json().history[0].text, /Teaming agreement: Signed\./);
  assert.equal((await a.send("PUT", "/api/partners/p5", { taExpires: "next year" })).json().fields.taExpires, "Use a YYYY-MM-DD date.");
  assert.equal((await a.send("PUT", "/api/partners/p5", { ndaExpires: "" })).json().ndaExpires, "", "a date can be cleared");
});

test("expiry follow-up: made N days before, linked to the partner and Follow-ups due, once per agreement date; a new date or partner makes a new one", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  assert.equal(reminderDays(db), REMINDER_DEFAULT);
  assert.equal(REMINDER_DEFAULT, 60);
  assert.deepEqual(syncAgreementFollowups(db), [], "seed dates are all further out than 60 days");
  const dueBefore = (await a.get("/api/dashboard")).json().followupsDue.total;

  const saved = await a.send("PUT", "/api/partners/p2", { taExpires: inDays(60) });
  assert.equal(saved.statusCode, 200);
  const [f] = autoFollowups(db, "p2");
  assert.ok(f, "made on save, at exactly 60 days");
  assert.deepEqual([f.text, f.type, f.due, f.partner, f.kind, f.expires, f.done, f.created_by], ["Renew teaming agreement with Sample Mentor Group", "Task", inDays(0), "p2", "ta", inDays(60), 0, null]);
  assert.match(f.notes, /60 days before the teaming agreement expires/);
  const fus = (await a.get("/api/followups?partner=p2")).json() as any[];
  assert.ok(fus.some(x => x.id === f.id), "listed with the partner's follow-ups");
  assert.equal((await a.get("/api/dashboard")).json().followupsDue.total, dueBefore + 1, "counts in Follow-ups due");
  assert.ok(((await a.get("/api/followups?status=open")).json() as any[]).some(x => x.id === f.id && x.ownerUser !== null), "open, with an owner who can complete it");

  assert.deepEqual(syncAgreementFollowups(db), [], "rerun: nothing new");
  assert.deepEqual(syncAgreementFollowups(db), [], "and again");
  await a.send("PUT", "/api/partners/p2", { notes: "Saved again, same date" });
  assert.equal(autoFollowups(db, "p2").length, 1, "saving again adds nothing");

  await a.send("PUT", "/api/partners/p2", { taExpires: inDays(30) });
  const after = autoFollowups(db, "p2");
  assert.deepEqual(after.map(x => [x.expires, x.done]), [[inDays(30), 0]], "a changed date makes a new one");
  assert.equal((db.prepare("SELECT done FROM followups WHERE id = ?").get(f.id) as any).done, 1, "and the old one is done");
  await a.send("PUT", "/api/partners/p3", { taExpires: inDays(30) });
  assert.equal(autoFollowups(db, "p3").length, 1, "another partner with the same date gets its own");
  await a.send("PUT", "/api/partners/p3", { ndaExpires: inDays(30) });
  assert.deepEqual(autoFollowups(db, "p3").map(x => x.kind), ["ta", "nda"], "teaming agreement and NDA are separate");

  await a.send("PUT", "/api/partners/p6", { ndaExpires: inDays(61) });
  assert.equal(autoFollowups(db, "p6").length, 0, "61 days out: not yet");
  assert.equal(syncAgreementFollowups(db, { today: inDays(1) }).length, 1, "the next day it is 60 days out");
  assert.equal(autoFollowups(db, "p6")[0].due, inDays(1));

  await a.send("DELETE", `/api/followups/${after[0].id}`);
  assert.deepEqual(syncAgreementFollowups(db), [], "a deleted reminder does not come back for the same date");
  await a.send("PUT", "/api/partners/p7", { taExpires: inDays(5) });
  assert.equal(autoFollowups(db, "p7").length, 0, "consortium memberships have no agreement reminders");
  await a.send("PUT", "/api/partners/p8", { ndaExpires: inDays(-3) });
  assert.equal(autoFollowups(db, "p8")[0].due, inDays(0), "already expired: due today");
});

test("expiry follow-ups record no user, so only the account owner sees them in the activity log", async () => {
  const { app, db } = await setup();
  await addUser(db, "admin2@example.com", "Admin");
  const owner = await login(app, ADMIN), other = await login(app, "admin2@example.com");
  await other.send("PUT", "/api/partners/p2", { taExpires: inDays(10) });
  const [f] = autoFollowups(db, "p2");
  const row = activity(db).find(r => r.entity === "followup" && r.entity_id === f.id);
  assert.deepEqual([row.user_id, row.user_email, row.action], [null, "", "create"]);
  assert.match(row.summary, /automatically/);
  const sees = async (c: any) => ((await c.get(`/api/activity?entity=followup&entityId=${f.id}`)).json() as any[]).length;
  assert.equal(await sees(owner), 1);
  assert.equal(await sees(other), 0, "not even the Admin whose save triggered it");
});

test("expiry follow-up: a changed or cleared date completes the open automatic follow-up for the old date; hand-made and done ones are untouched", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const row = (id: string) => db.prepare("SELECT * FROM followups WHERE id = ?").get(id) as any;
  const logFor = (id: string) => activity(db).filter(r => r.entity === "followup" && r.entity_id === id);
  const manual = (await a.send("POST", "/api/followups", { text: "Renew teaming agreement with Sample Mentor Group", partner: "p2", due: inDays(3) })).json();
  assert.ok(manual.id, "a follow-up made by hand on the same partner, with the same wording");
  const manualBefore = row(manual.id);

  await a.send("PUT", "/api/partners/p2", { taExpires: inDays(30), ndaExpires: inDays(40) });
  const [ta1, nda1] = autoFollowups(db, "p2");
  assert.deepEqual([ta1.kind, ta1.done, nda1.kind, nda1.done], ["ta", 0, "nda", 0]);

  await a.send("PUT", "/api/partners/p2", { taExpires: inDays(20) });
  let auto = autoFollowups(db, "p2");
  const ta2 = auto.find(x => x.kind === "ta");
  assert.deepEqual(auto.map(x => x.id), [nda1.id, ta2.id], "a new one for the new date; the old date leaves the ledger");
  assert.deepEqual([row(ta1.id).done, row(ta1.id).done_on], [1, inDays(0)], "the old date's follow-up is done and kept");
  assert.deepEqual([ta2.expires, ta2.done, ta2.due], [inDays(20), 0, inDays(0)], "the new one is open, at the new date minus the lead time");
  assert.equal(row(nda1.id).done, 0, "the NDA follow-up is a separate agreement and stays open");
  const [closed] = logFor(ta1.id).filter(r => r.action === "edit");
  assert.deepEqual([closed.user_id, closed.user_email], [null, ""], "logged with no user");
  assert.match(closed.summary, /^Completed follow-up "Renew teaming agreement with Sample Mentor Group" automatically: the teaming agreement expiration date was changed to \d{4}-\d{2}-\d{2} \(was \d{4}-\d{2}-\d{2}\)$/);
  assert.deepEqual(JSON.parse(closed.changes).done, { from: false, to: true });
  assert.deepEqual(row(manual.id), manualBefore, "the hand-made follow-up is untouched");

  const followupLog = () => activity(db).filter(r => r.entity === "followup").length;
  const logged = followupLog();
  assert.deepEqual(syncAgreementFollowups(db), [], "rerun: nothing new");
  assert.deepEqual(syncAgreementFollowups(db, { partnerId: "p2" }), [], "and for the one partner");
  await a.send("PUT", "/api/partners/p2", { notes: "Saved again, same dates" });
  assert.equal(autoFollowups(db, "p2").length, 2, "saving again adds nothing");
  assert.equal(followupLog(), logged, "and nothing is closed or logged again");

  await a.send("POST", `/api/followups/${nda1.id}/done`, {});
  const ndaDone = row(nda1.id);
  await a.send("PUT", "/api/partners/p2", { ndaExpires: inDays(200) });
  assert.deepEqual(row(nda1.id), ndaDone, "an already-done follow-up is not touched again");
  assert.equal(logFor(nda1.id).filter(r => r.user_id === null && r.action === "edit").length, 0);
  assert.deepEqual(autoFollowups(db, "p2").map(x => x.id), [ta2.id], "200 days out: no new one yet, and the done one's old date leaves the ledger");

  const p2Count = () => (db.prepare("SELECT COUNT(*) n FROM followups WHERE partner = 'p2'").get() as any).n;
  const count = p2Count();
  await a.send("PUT", "/api/partners/p2", { taExpires: "" });
  auto = autoFollowups(db, "p2");
  assert.equal(p2Count(), count, "a cleared date makes nothing new");
  assert.deepEqual(auto, [], "and the cleared date leaves the ledger");
  assert.equal(row(ta2.id).done, 1, "the open one is done");
  assert.match(logFor(ta2.id).at(-1).summary, /teaming agreement expiration date was cleared \(was \d{4}-\d{2}-\d{2}\)$/);
  assert.deepEqual(row(manual.id), manualBefore, "the hand-made follow-up is still untouched");
  const settled = activity(db).length;
  assert.deepEqual(syncAgreementFollowups(db), []);
  assert.equal(activity(db).length, settled, "rerun after clearing: no change and no log");
  assert.equal(row(manual.id).done, 0);
});

test("expiry follow-up: a date changed from A to B and back to A gets one fresh open follow-up for A, even if the user completed or deleted A's; with the date unchanged it is not made again", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const A = inDays(30), B = inDays(20);
  const row = (id: string) => db.prepare("SELECT * FROM followups WHERE id = ?").get(id) as any;
  const made = () => db.prepare("SELECT * FROM followups WHERE partner = 'p2' AND notes LIKE 'Added automatically%' ORDER BY rowid").all() as any[];

  await a.send("PUT", "/api/partners/p2", { taExpires: A });
  const [fa] = made();
  await a.send("PUT", "/api/partners/p2", { taExpires: B });
  const fb = made()[1];
  assert.deepEqual([row(fa.id).done, fb.done], [1, 0], "A's follow-up is closed and B's is open");

  db.prepare("UPDATE partners SET ta_expires = ? WHERE id = 'p2'").run(A);
  const fresh = syncAgreementFollowups(db);
  assert.equal(fresh.length, 1, "the sweep makes a fresh follow-up for A");
  assert.notEqual(fresh[0], fa.id);
  assert.equal(row(fb.id).done, 1, "B's is closed");
  assert.equal(row(fa.id).done, 1, "the first follow-up for A stays done in history");
  assert.deepEqual(made().filter(x => x.done === 0).map(x => x.id), fresh, "exactly one open automatic follow-up");
  assert.deepEqual(autoFollowups(db, "p2").map(x => [x.id, x.kind, x.expires, x.done]), [[fresh[0], "ta", A, 0]], "the ledger holds only the current date");
  assert.match(row(fresh[0]).notes, new RegExp(`expires on ${A}`));

  assert.deepEqual(syncAgreementFollowups(db), [], "rerun: nothing new");
  assert.deepEqual(syncAgreementFollowups(db, { partnerId: "p2" }), [], "and for the one partner");
  await a.send("PUT", "/api/partners/p2", { taExpires: A, notes: "Saved again, same date" });
  assert.equal(made().length, 3, "saving again adds nothing");

  assert.equal((await a.send("POST", `/api/followups/${fresh[0]}/done`, {})).statusCode, 200);
  assert.deepEqual(syncAgreementFollowups(db), [], "a follow-up the user marked done with the date unchanged is not made again");
  await a.send("PUT", "/api/partners/p2", { notes: "Saved after completing it" });
  assert.equal(made().length, 3);
  assert.deepEqual(autoFollowups(db, "p2").map(x => [x.id, x.done]), [[fresh[0], 1]], "its ledger row is kept");

  await a.send("PUT", "/api/partners/p2", { taExpires: B });
  assert.equal(made().length, 4, "B again: a new follow-up for B");
  assert.deepEqual(autoFollowups(db, "p2").map(x => x.expires), [B], "A's completed follow-up leaves the ledger");
  const completedFb = made()[3];
  db.prepare("UPDATE partners SET ta_expires = ? WHERE id = 'p2'").run(A);
  const again = syncAgreementFollowups(db);
  assert.equal(again.length, 1, "the user completed A's follow-up, then the date went A to B to A: the sweep makes a fresh open one for A");
  assert.deepEqual([row(again[0]).done, row(fresh[0]).done, row(completedFb.id).done], [0, 1, 1]);
  assert.deepEqual(autoFollowups(db, "p2").map(x => [x.id, x.expires, x.done]), [[again[0], A, 0]], "the ledger holds only the current date");

  assert.equal((await a.send("DELETE", `/api/followups/${again[0]}`)).statusCode, 200);
  assert.deepEqual(syncAgreementFollowups(db), [], "a deleted follow-up with the date unchanged is not made again");
  await a.send("PUT", "/api/partners/p2", { taExpires: "" });
  assert.deepEqual(autoFollowups(db, "p2"), [], "clearing the date drops the deleted one's ledger row too");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM agreement_reminders WHERE partner = 'p2'").get() as any).n, 0);
  await a.send("PUT", "/api/partners/p2", { taExpires: A });
  const back = autoFollowups(db, "p2");
  assert.deepEqual(back.map(x => [x.expires, x.done]), [[A, 0]], "deleted, cleared, back to A: a fresh open one");
  assert.ok(![fa.id, fresh[0], again[0]].includes(back[0].id));
});

test("Settings: an Admin sets the reminder lead time (default 60, 1 to 365); the sweep uses it at once", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  assert.deepEqual((await a.get("/api/settings/agreements")).json(), { reminderDays: 60, defaultDays: 60, maxDays: 365 });
  assert.equal((await a.get("/api/bootstrap")).json().agreements.reminderDays, 60);
  for (const bad of [0, 366, -5, 1.5, "abc", "", null, "30 days"]) {
    const r = await a.send("PUT", "/api/settings/agreements", { reminderDays: bad });
    assert.equal(r.statusCode, 400, JSON.stringify(bad));
    assert.match(r.json().fields.reminderDays, /1 to 365/);
  }
  assert.equal(autoFollowups(db, "p4").length, 0, "p4's teaming agreement is 75 days out");
  const set = await a.send("PUT", "/api/settings/agreements", { reminderDays: 90 });
  assert.equal(set.statusCode, 200);
  assert.equal(set.json().reminderDays, 90);
  assert.ok(set.json().created >= 1);
  assert.equal(autoFollowups(db, "p4").length, 1, "inside 90 days now");
  assert.match(autoFollowups(db, "p4")[0].notes, /90 days before/);
  assert.equal(autoFollowups(db, "p4")[0].due, inDays(0));
  assert.equal(reminderDays(db), 90);
  assert.equal((await a.get("/api/bootstrap")).json().agreements.reminderDays, 90);
  assert.equal((await a.send("PUT", "/api/settings/agreements", { reminderDays: "30" })).json().reminderDays, 30, "a digit string is fine");
  await a.send("PUT", "/api/partners/p5", { taExpires: inDays(45) });
  assert.equal(autoFollowups(db, "p5").length, 0, "45 days out is outside 30");
  const log = activity(db).filter(r => r.action === "setting_edit");
  assert.equal(log.length, 2);
  assert.match(log[0].summary, /90 days before expiration \(was 60\)/);
  assert.ok(log.every(r => r.user_id !== null));
  for (const role of ["Manager", "Editor"] as const) {
    await addUser(db, `${role.toLowerCase()}@example.com`, role);
    const u = await login(app, `${role.toLowerCase()}@example.com`);
    assert.equal((await u.get("/api/settings/agreements")).statusCode, 403, role);
    assert.equal((await u.send("PUT", "/api/settings/agreements", { reminderDays: 10 })).statusCode, 403, role);
  }
  assert.equal(reminderDays(db), 30);
});

test("schedule hooks: the Node timer sweeps at start from the app's one scheduled-jobs entry, and the Worker's one cron handler runs the same sweep beside the SAM.gov pull", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  db.prepare("UPDATE partners SET nda_expires = ? WHERE id = 'p6'").run(inDays(20));
  const logs: string[] = [];
  const t = startAgreementTimer(db, m => logs.push(m), 36e5);
  clearInterval(t);
  assert.equal(autoFollowups(db, "p6").length, 1);
  assert.deepEqual(logs, ["Added 1 agreement expiry follow-up."]);
  assert.ok(((await a.get("/api/followups?partner=p6")).json() as any[]).length >= 1);
  db.prepare("UPDATE partners SET ta_expires = ? WHERE id = 'p6'").run(inDays(30));
  const jobs: string[] = [];
  let outside = 0;
  const stop = startScheduledJobs(db, { config: loadSamConfig({}), apiKey: () => undefined, fetch: async () => { outside++; throw new Error("no outside call"); } }, m => jobs.push(m));
  stop();
  assert.deepEqual(jobs, ["Added 1 agreement expiry follow-up."], "the one entry point runs the expiry sweep");
  assert.equal(outside, 0, "and leaves SAM.gov off without a key");
  const index = read("app/src/index.ts"), schedule = read("app/src/schedule.ts"), worker = read("worker/src/index.ts"), wrangler = read("worker/wrangler.jsonc");
  assert.deepEqual(index.match(/start\w*(?:Timer|Schedule|Jobs)\(/g), ["startScheduledJobs("], "the Node app starts every scheduled job from one call");
  assert.match(schedule, /startAgreementTimer\(db, /);
  assert.match(schedule, /startSamSchedule\(db, sam, /);
  assert.equal((worker.match(/async scheduled\(/g) || []).length, 1, "one cron handler");
  assert.match(worker, /async scheduled\([^)]*\)[\s\S]*runScheduled\(/);
  assert.match(worker, /async runScheduled\([^)]*\)[\s\S]*syncAgreementFollowups\(this\.db\)[\s\S]*runSamSync\(this\.db/);
  assert.match(wrangler, /"triggers": \{ "crons": \["0 11 \* \* \*"\] \}/, "one cron expression, the deployed SAM.gov one");
});

// ---------- section 5: subcontracts ----------
test("subcontracts: Requested support is its own editable list, separate from Capabilities, and the label changes in that section only", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const before = (await a.get("/api/partners/p3")).json();
  assert.deepEqual(before.requestedSupport, ["Cleared data engineer", "Dashboard developer"], "fictional seed values");
  const res = await a.send("PUT", "/api/partners/p3", { requestedSupport: ["Cloud architect (TS/SCI)", "Data engineer", "Program analyst"] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().requestedSupport, ["Cloud architect (TS/SCI)", "Data engineer", "Program analyst"]);
  assert.deepEqual(res.json().caps, before.caps, "capabilities are untouched");
  assert.match(res.json().history[0].text, /Updated requestedSupport\./);
  assert.equal((await a.send("PUT", "/api/partners/p3", { requestedSupport: "Data engineer" })).json().fields.requestedSupport, "Must be a list.");
  assert.deepEqual((await a.send("PUT", "/api/partners/p3", { requestedSupport: [] })).json().requestedSupport, []);
  const p4 = (await a.get("/api/partners/p4")).json();
  assert.equal(p4.taExpires, inDays(75), "subcontracts carry agreement expiry dates like any partner");

  const client = read("app/public/client.js");
  assert.match(client, /section === "sub" \? '<span title="Technical roles, skills and expertise each subcontract needs">Requested support<\/span>' : "Capabilities"/);
  assert.match(client, /\{ name: "requestedSupport", label: "Requested support", full: true, showIf: x => x\.type === "Sub"/);
  assert.match(client, /\{ name: "caps", label: "Capabilities", full: true/, "the Capabilities field keeps its name");
  assert.match(client, /<td data-label="Teaming agreement">\$\{agrCell\(p\.ta, TA_TONE\[p\.ta\], p\.taExpires\)\}<\/td><td class="hide-sm" data-label="NDA">\$\{agrCell\(p\.nda, NDA_TONE\[p\.nda\], p\.ndaExpires\)\}<\/td>/, "status and expiration date in one cell");
});

// ---------- section 6: consortium ----------
test("consortium: name, type, date joined, owner and official website are saved and validated", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const seeded = (await a.get("/api/partners/p7")).json();
  assert.deepEqual([seeded.consortiumType, seeded.consortiumOwner, seeded.website], ["OTA consortium", "Example Consortium Management Firm", "https://consortium.example.org"]);
  assert.equal(seeded.dateJoined, inDays(-400));
  const made = await a.send("POST", "/api/partners", { name: "Fictional Research Consortium", type: "Consortium", consortiumType: "Research consortium", dateJoined: "2025-04-01",
    consortiumOwner: "Example University Office", website: "https://research-consortium.example.org" });
  assert.equal(made.statusCode, 201, made.body);
  const c = made.json();
  assert.deepEqual([c.name, c.consortiumType, c.dateJoined, c.consortiumOwner, c.website], ["Fictional Research Consortium", "Research consortium", "2025-04-01", "Example University Office", "https://research-consortium.example.org"]);
  const bad = await a.send("PUT", `/api/partners/${c.id}`, { dateJoined: "April 2025", consortiumOwner: "o".repeat(121), consortiumType: "t".repeat(81), website: "javascript:alert(1)" });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(Object.keys(bad.json().fields).sort(), ["consortiumOwner", "consortiumType", "dateJoined", "website"]);

  const client = read("app/public/client.js");
  assert.match(client, /<th scope="col">Partner<\/th><th scope="col">Consortium type<\/th><th scope="col">Date joined<\/th><th scope="col" class="hide-sm">Consortium owner<\/th>/, "the consortium section replaces Teaming agreement and NDA");
  assert.match(client, /<th scope="col">Partner<\/th><th scope="col">Type<\/th><th scope="col">Teaming agreement<\/th><th scope="col" class="hide-sm">NDA<\/th>/, "other sections keep them");
  assert.match(client, /const name = site \? webLink\(p\.website, p\.name\) :/, "the consortium name links to its official website");
  assert.match(client, /const webLink = \(url, label, cls = "web-link"\) => \(A\.isHttpUrl\(url\) \?[^\n]*icon\("globe"\)/, "website links have their own look, apart from SharePoint links");
});

// ---------- permissions ----------
test("Viewer gets 403 on every new write in sections 3 to 6, and nothing changes", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  const snapshot = () => JSON.stringify(["partners", "partner_contributions", "agreement_reminders", "followups", "settings"].map(t => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
  const before = snapshot();
  const writes: ["POST" | "PUT", string, unknown][] = [
    ["PUT", "/api/partners/p1", { contactName: "Viewer Edit", contactPhone: "555", contactEmail: "v@example.com" }],
    ["PUT", "/api/partners/p1", { customers: ["Fictional Customer"] }],
    ["PUT", "/api/partners/p1", { sharepoint: "https://sharepoint.example.com/sites/partners/x" }],
    ["PUT", "/api/partners/p1", { taExpires: inDays(10), ndaExpires: inDays(10) }],
    ["PUT", "/api/partners/p3", { requestedSupport: ["Fictional role"] }],
    ["PUT", "/api/partners/p7", { consortiumType: "X", dateJoined: "2025-01-01", consortiumOwner: "Y", website: "https://example.org" }],
    ["POST", "/api/partners", { name: "Fictional Viewer Partner", type: "Consortium", website: "https://example.org", contactName: "V" }],
    ["PUT", "/api/partners/p1/contributions/o1", { capability: "Service desk", writeup: "https://example.com/w" }],
    ["PUT", "/api/settings/agreements", { reminderDays: 10 }]
  ];
  for (const [method, url, body] of writes) assert.equal((await v.send(method, url, body)).statusCode, 403, `Viewer ${method} ${url}`);
  assert.equal((await v.get("/api/settings/agreements")).statusCode, 403, "the setting is Admin-only to read too");
  assert.equal(snapshot(), before);
});

// ---------- activity scope ----------
test("activity scope: a non-owner Admin does not see another user's partner edits; the owner does", async () => {
  const { app, db } = await setup();
  await addUser(db, "admin2@example.com", "Admin");
  await addUser(db, "editor@example.com", "Editor");
  const owner = await login(app, ADMIN), admin2 = await login(app, "admin2@example.com"), editor = await login(app, "editor@example.com");
  await editor.send("PUT", "/api/partners/p1", { contactName: "Editor Change", customers: ["Fictional Customer"] });
  await editor.send("PUT", "/api/partners/p1/contributions/o1", { capability: "Service desk" });
  await admin2.send("PUT", "/api/partners/p1", { consortiumOwner: "Admin2 Change" });
  const rows = async (c: any) => ((await c.get("/api/activity?entity=partner&entityId=p1")).json() as any[]);
  const editorId = (db.prepare("SELECT id FROM users WHERE email = 'editor@example.com'").get() as any).id;
  const admin2Id = (db.prepare("SELECT id FROM users WHERE email = 'admin2@example.com'").get() as any).id;
  const seen = await rows(owner);
  assert.ok(seen.some(r => r.user_id === editorId && /contactName/.test(r.summary)), "owner sees the Editor's field edit");
  assert.ok(seen.some(r => r.user_id === editorId && /capability contributed/.test(r.summary)), "and the capability edit");
  assert.ok(seen.some(r => r.user_id === admin2Id));
  const theirs = await rows(admin2);
  assert.ok(theirs.length >= 1 && theirs.every(r => r.user_id === admin2Id), "the other Admin sees only their own");
  assert.ok((await rows(editor)).every(r => r.user_id === editorId));
  const dash = (await admin2.get("/api/dashboard")).json().recentActivity;
  assert.equal(dash.scope, "mine");
  assert.ok(!dash.items.some((r: any) => r.user_email === "editor@example.com"));
});

// ---------- backups ----------
test("backups carry capability entries and agreement reminders, restore them, and drop entries whose partner or pursuit is missing", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "Service desk", writeup: "https://sharepoint.example.com/w/1" });
  await a.send("PUT", "/api/partners/p2", { taExpires: inDays(20), customers: ["Fictional Customer"], contactName: "Backup Person" });
  const backup = JSON.parse((await a.get("/api/backup/export")).body);
  assert.equal(backup.tables.partner_contributions.length, 1);
  assert.equal(backup.tables.agreement_reminders.length, 1);
  assert.equal(backup.tables.partners.find((p: any) => p.id === "p2").contact_name, "Backup Person");

  await a.send("PUT", "/api/partners/p1/contributions/o1", { capability: "", writeup: "" });
  await a.send("PUT", "/api/partners/p2", { customers: [] });
  const done = await a.send("POST", "/api/backup/restore", { backup, confirm: "RESTORE" });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().counts.partner_contributions, 1);
  assert.equal((await a.get("/api/partners/p1")).json().contributions.o1.capability, "Service desk");
  assert.deepEqual((await a.get("/api/partners/p2")).json().customers, ["Fictional Customer"]);
  assert.deepEqual(syncAgreementFollowups(db), [], "the restored ledger keeps the reminder from being made twice");

  const orphan = structuredClone(backup);
  orphan.tables.partner_contributions.push({ ...orphan.tables.partner_contributions[0], id: "cOrphan", partner: "p404" });
  const dry = await a.send("POST", "/api/backup/restore", { backup: orphan, dryRun: true });
  assert.equal(dry.json().incoming.partner_contributions, 1, "the orphan is left out");
  assert.ok(dry.json().cleared >= 1);
  const evil = structuredClone(backup);
  evil.tables.partner_contributions[0].writeup = "javascript:alert(1)";
  const refused = await a.send("POST", "/api/backup/restore", { backup: evil, dryRun: true });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /writeup link/);
  const evil2 = structuredClone(backup);
  evil2.tables.partners.find((p: any) => p.id === "p7").website = "data:text/html,x";
  assert.equal((await a.send("POST", "/api/backup/restore", { backup: evil2, dryRun: true })).statusCode, 400);
});

test("deleting a partner removes its capability entries and agreement reminders", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  await a.send("PUT", "/api/partners/p4/contributions/o1", { capability: "Field installs" });
  await a.send("PUT", "/api/partners/p4", { ndaExpires: inDays(5) });
  assert.equal((db.prepare("SELECT COUNT(*) n FROM agreement_reminders WHERE partner = 'p4'").get() as any).n, 1);
  assert.equal((await a.send("DELETE", "/api/partners/p4")).statusCode, 200);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partner_contributions WHERE partner = 'p4'").get() as any).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM agreement_reminders WHERE partner = 'p4'").get() as any).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM followups WHERE partner = 'p4'").get() as any).n, 0, "its follow-ups go with it");
});

// ---------- migrations ----------
test("migrations 015 and 016 apply on a database that already has 001 to 014 and its rows, and lose nothing", async () => {
  const files = fs.readdirSync(MIGRATIONS).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
  assert.deepEqual(files.filter(f => f >= "015"), ["015_partner_details.sql", "016_partner_contributions.sql", "017_qa_cutoff.sql", "018_saved_searches.sql", "019_require_pw_change.sql", "020_target_pct.sql", "021_roadmap.sql", "022_proposals.sql", "023_pursuit_import.sql", "026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql", "047_dashboards.sql", "048_step_up.sql"]);
  assert.ok(files.includes("013_activity_owner.sql") && files.includes("014_contracts_integrations.sql"));
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const run = (f: string) => db.transaction(() => db.exec(fs.readFileSync(new URL(f, MIGRATIONS), "utf8")))();
  for (const f of files.filter(f => f < "015")) run(f);
  db.exec(`INSERT INTO users (id, email, name, role, password_hash) VALUES (1, 'admin@example.com', 'Admin', 'Admin', 'h');
    INSERT INTO contacts (id, name, org) VALUES ('k1', 'Fictional Person', 'Fictional Co');
    INSERT INTO partners (id, name, type, uei, caps, vehicles, ta, nda, contact, notes, history, created_by) VALUES
      ('p1', 'Fictional Co', 'Sub', 'EXAMPLEUEI99', '["Data"]', '["Example BPA"]', 'Signed', 'On file', 'k1', 'Kept.', '[{"d":"2026-01-01","by":"JM","text":"Created."}]', 1),
      ('p2', 'Fictional Consortium', 'Consortium', '', '[]', '[]', 'Not started', 'Not started', '', '', '[]', NULL);
    INSERT INTO pursuits (id, title, stage, prime, partners, created_by) VALUES ('o1', 'Fictional One', 'Capture', 'p1', '["p1","p2"]', 1);
    INSERT INTO followups (id, text, partner, owner_user) VALUES ('f1', 'Fictional follow-up', 'p1', 1);
    INSERT INTO settings (key, value) VALUES ('require_mfa', '0');`);
  const snap = (t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as any[];
  const before = Object.fromEntries(["users", "contacts", "partners", "pursuits", "followups", "settings"].map(t => [t, snap(t)]));
  for (const f of files.filter(f => f >= "015")) run(f);
  const keep = (rows: any[], like: any) => rows.map(r => Object.fromEntries(Object.keys(like).map(k => [k, r[k]])));
  for (const [t, rows] of Object.entries(before)) assert.deepEqual(keep(snap(t), rows[0]), rows, `${t}: every earlier value kept`);
  const [p1] = snap("partners");
  assert.deepEqual([p1.contact_name, p1.contact_phone, p1.contact_email, p1.sharepoint, p1.ta_expires, p1.nda_expires, p1.consortium_type, p1.date_joined, p1.consortium_owner, p1.website],
    ["", "", "", "", "", "", "", "", "", ""]);
  assert.deepEqual([p1.customers, p1.requested_support], ["[]", "[]"]);
  assert.deepEqual(snap("partner_contributions"), []);
  assert.deepEqual(snap("agreement_reminders"), []);
  db.prepare("INSERT INTO partner_contributions (id, partner, pursuit, capability) VALUES ('c1', 'p1', 'o1', 'Data')").run();
  assert.throws(() => db.prepare("INSERT INTO partner_contributions (id, partner, pursuit, capability) VALUES ('c2', 'p1', 'o1', 'Again')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO agreement_reminders (partner, kind, expires) VALUES ('p1', 'msa', '2027-01-01')").run(), /CHECK constraint failed/);
  assert.deepEqual(db.pragma("foreign_key_check"), []);

  const { db: live } = await setup();
  const versions = (live.prepare("SELECT version FROM schema_migrations").all() as any[]).map(r => r.version);
  for (const f of ["015_partner_details.sql", "016_partner_contributions.sql"]) assert.ok(versions.includes(f), `${f} runs on the app's database`);
});
