// Alex's suggestions, phase 1: response groups, Pending Award, phase dates, SharePoint links, Financial valuation, contact division
// and touchpoints, and partner CSV capabilities. All data is fictional.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
// Paths resolve from app/test and worker/test alike, so this file is shared as-is.
import { CLOSED_STAGES, OPEN_STAGES, RESPONDED_STAGES, STAGES, cleanMoney, isHttpUrl, phaseOf, valuation } from "../../app/src/pipeline.js";
import { scorePursuit } from "../../app/src/scoring.js";
import { TARGETS, nameKey, topCaps } from "../../app/src/importer.js";

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (t: Date) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
// Calendar days, so a daylight-saving change between today and the date cannot shift it by one.
const inDays = (d: number) => { const t = new Date(); t.setDate(t.getDate() + d); return localDate(t); };
const inHours = (h: number) => { const t = new Date(Date.now() + h * 36e5); return `${localDate(t)}T${pad(t.getHours())}:${pad(t.getMinutes())}`; };
const utcToday = () => new Date().toISOString().slice(0, 10);
const MIGRATIONS = new URL("../../app/migrations/", import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, new URL("../../app/", import.meta.url)), "utf8");

// ---------- stages ----------
test("Pending Award is a stage right after Submitted, still open, sent to the browser in that order, and not penalized on timing", async () => {
  assert.equal(STAGES.indexOf("Pending Award"), STAGES.indexOf("Submitted") + 1);
  assert.ok(STAGES.indexOf("Pending Award") < STAGES.indexOf("Won"));
  assert.ok(OPEN_STAGES.includes("Pending Award") && !CLOSED_STAGES.includes("Pending Award") && RESPONDED_STAGES.includes("Pending Award"));
  const ctx = { profile: { naics: [], setAsides: [], vehicles: [] }, partners: [], today: "2026-11-10" };
  const time = (stage: string) => scorePursuit({ stage, due: "2026-01-01" }, ctx).factors.find(f => f.key === "time")!.points;
  assert.equal(time("Pending Award"), 10, "response already in: full timing points");
  assert.equal(time("Submitted"), 10);
  assert.equal(time("Proposal"), 0, "past due and not submitted");

  const { app } = await setup();
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.deepEqual(boot.stages.all, STAGES);
  assert.deepEqual(boot.stages.open, OPEN_STAGES);
  const openBefore = (await a.get("/api/dashboard")).json().counts.openPursuits;
  const moved = await a.send("PUT", "/api/pursuits/o1", { stage: "Pending Award" });
  assert.equal(moved.statusCode, 200);
  assert.equal(moved.json().stage, "Pending Award");
  assert.equal(moved.json().closed, "", "Pending Award does not close the pursuit");
  assert.match(moved.json().history[0].text, /Stage moved from Proposal to Pending Award/);
  assert.equal((await a.get("/api/dashboard")).json().counts.openPursuits, openBefore, "still counted as open");
  assert.equal((await a.send("PUT", "/api/pursuits/o1", { stage: "Pending" })).statusCode, 400);
});

// ---------- phase dates ----------
test("phase time: whole days from the current stage's entry date, as 'Identified: 12 days'", () => {
  assert.deepEqual(phaseOf({ stage: "Identified", stageEntered: "2026-01-01" }, "2026-01-13"), { stage: "Identified", since: "2026-01-01", days: 12, label: "Identified: 12 days" });
  assert.equal(phaseOf({ stage: "Capture", stageEntered: "2026-01-12" }, "2026-01-13").label, "Capture: 1 day");
  assert.equal(phaseOf({ stage: "Capture", stageEntered: "2026-01-13" }, "2026-01-13").label, "Capture: 0 days");
  assert.deepEqual(phaseOf({ stage: "Capture", stageEntered: "" }, "2026-01-13"), { stage: "Capture", since: "", days: null, label: "Capture" });
});

test("phase dates: a new pursuit enters its stage today, the client cannot set the date, and only a real stage change stamps a new entry", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const made = await a.send("POST", "/api/pursuits", { title: "Fictional Phase Test", stageEntered: "2020-01-01" });
  assert.equal(made.statusCode, 201);
  const p = made.json();
  assert.equal(p.stageEntered, utcToday(), "server-owned date");
  assert.deepEqual(p.stages, [{ stage: "Identified", d: utcToday() }]);
  db.prepare("UPDATE pursuits SET stage_entered = ? WHERE id = ?").run(inDays(-12), p.id);
  const got = (await a.get(`/api/pursuits/${p.id}`)).json();
  assert.equal(got.phase.days, 12);
  assert.equal(got.phase.label, "Identified: 12 days");
  assert.ok((await a.get("/api/bootstrap")).json().pursuits.find((x: any) => x.id === p.id).phase.label === "Identified: 12 days", "bootstrap carries it too");

  assert.equal((await a.send("PUT", `/api/pursuits/${p.id}`, { notes: "No stage change", stageEntered: "2020-01-01" })).json().stageEntered, inDays(-12), "other edits keep the date");
  const q = (await a.send("PUT", `/api/pursuits/${p.id}`, { stage: "Qualifying" })).json();
  assert.equal(q.stageEntered, utcToday());
  assert.deepEqual(q.stages.map((s: any) => s.stage), ["Identified", "Qualifying"]);
  assert.equal(q.stages[1].d, utcToday());
  assert.equal(q.phase.stage, "Qualifying");
  assert.equal((await a.send("PUT", `/api/pursuits/${p.id}`, { stage: "Qualifying" })).json().stages.length, 2, "same stage again: no new entry");
  const won = (await a.send("PUT", `/api/pursuits/${p.id}`, { stage: "Won" })).json();
  assert.equal(won.closed, utcToday());
  assert.equal(won.stages.length, 3);
});

test("migrations 009 to 014 apply on a database that already has 001 to 008 and its rows, and lose nothing", async () => {
  const files = fs.readdirSync(MIGRATIONS).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
  assert.deepEqual(files.filter(f => f >= "009"), ["009_pipeline_phases.sql", "010_financial.sql", "011_contact_division.sql", "012_response_market_survey.sql", "013_activity_owner.sql", "014_contracts_integrations.sql", "015_partner_details.sql", "016_partner_contributions.sql", "017_qa_cutoff.sql", "018_saved_searches.sql", "019_require_pw_change.sql", "020_target_pct.sql", "021_roadmap.sql", "022_proposals.sql", "023_pursuit_import.sql", "026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql", "047_dashboards.sql", "048_step_up.sql"]);
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const run = (f: string) => db.transaction(() => db.exec(fs.readFileSync(new URL(f, MIGRATIONS), "utf8")))();
  for (const f of files.filter(f => f < "009")) run(f);
  db.exec(`INSERT INTO users (id, email, name, role, password_hash) VALUES (1, 'admin@example.com', 'Admin', 'Admin', 'h');
    INSERT INTO pursuits (id, title, stage, created, created_at, updated_at, created_by) VALUES
      ('o1', 'Fictional One', 'Capture', '2026-01-05', '2026-01-01T09:00:00.000Z', '2026-03-01T09:00:00.000Z', 1),
      ('o2', 'Fictional Two', 'Submitted', '', '2026-01-02T09:00:00.000Z', '2026-02-03T09:00:00.000Z', 1);
    INSERT INTO contacts (id, name, org, log) VALUES ('k1', 'Fictional Person', 'Office of Demo Programs', '[{"id":"l1","d":"2026-01-02","type":"Call","by":"JM","text":"Intro."}]');
    INSERT INTO responses (id, kind, title, due, status, draft, created_by) VALUES
      ('r1', 'RFI', 'Fictional RFI', '2030-01-01T10:00', 'New', '', 1), ('r2', 'Sources sought', 'Fictional SS', '2030-01-02T10:00', 'Drafting', 'Draft text', 1),
      ('r3', 'Solicitation', 'Fictional Sol', '2030-01-03T10:00', 'Sent', '', 1), ('r4', 'Partner request', 'Fictional PR', '2030-01-04T10:00', 'Skipped', '', NULL);
    INSERT INTO followups (id, text, contact) VALUES ('f1', 'Fictional follow-up', 'k1');`);
  const snap = (t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all() as any[];
  const before = { pursuits: snap("pursuits"), contacts: snap("contacts"), responses: snap("responses"), followups: snap("followups") };
  for (const f of files.filter(f => f >= "009")) run(f);

  const keep = (rows: any[], like: any) => rows.map(r => Object.fromEntries(Object.keys(like).map(k => [k, r[k]])));
  for (const t of ["pursuits", "contacts", "followups"] as const) assert.deepEqual(keep(snap(t), before[t][0]), before[t], `${t}: every earlier value kept`);
  assert.deepEqual(snap("responses"), before.responses, "responses rebuilt with the same columns, ids and values");
  const [o1, o2] = snap("pursuits");
  assert.equal(o1.stage_entered, "2026-01-05", "backfilled from created");
  assert.equal(o2.stage_entered, "2026-02-03", "created empty: falls back to updated_at");
  assert.deepEqual(JSON.parse(o1.stages), [{ stage: "Capture", d: "2026-01-05" }]);
  assert.deepEqual([o1.sharepoint, o1.total_value, o1.share_value, o1.contract_type], ["", "", "", ""]);
  assert.equal(snap("contacts")[0].division, "");
  db.prepare("INSERT INTO responses (id, kind, title, due) VALUES ('r5', 'Market Survey', 'Fictional MS', '2030-01-05T10:00')").run();
  assert.throws(() => db.prepare("INSERT INTO responses (id, kind, title, due) VALUES ('r6', 'Bogus', 'X', '2030-01-05T10:00')").run(), /CHECK constraint failed/);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'responses_due'").get(), "index recreated");
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_012'").all(), []);
  assert.deepEqual(db.pragma("foreign_key_check"), []);

  const { db: live } = await setup();
  const versions = (live.prepare("SELECT version FROM schema_migrations").all() as any[]).map(r => r.version);
  for (const f of files.filter(f => f >= "009")) assert.ok(versions.includes(f), `${f} runs on the app's database`);
});

// ---------- SharePoint links ----------
test("SharePoint folder links: only absolute http(s) links are saved; javascript:, data: and relative links are refused without echoing them", async () => {
  for (const ok of ["https://sharepoint.example.com/sites/capture/Fictional%20One", "http://example.com/folder", "HTTPS://EXAMPLE.COM/x?y=1#z"]) assert.ok(isHttpUrl(ok), ok);
  for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<b>x</b>", "/sites/capture", "sites/capture", "sharepoint.example.com/x", "https://", "https:// example.com",
    "ftp://example.com/x", "vbscript:msgbox(1)", "https://exa mple.com", "//example.com/x", "https:/example.com"]) assert.ok(!isHttpUrl(bad), bad);

  const { app } = await setup();
  const a = await login(app, ADMIN);
  for (const bad of ["javascript:alert(1)", "  javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "../folder", "www.example.com/folder"]) {
    const res = await a.send("PUT", "/api/pursuits/o1", { sharepoint: bad });
    assert.equal(res.statusCode, 400, bad);
    assert.match(res.json().fields.sharepoint, /https:\/\//);
    assert.ok(!res.body.includes("alert(1)") && !res.body.includes("base64"), "the value is not echoed");
  }
  assert.equal((await a.get("/api/pursuits/o1")).json().sharepoint, "");
  const url = "https://sharepoint.example.com/sites/capture/Fictional%20One";
  assert.equal((await a.send("PUT", "/api/pursuits/o1", { sharepoint: url })).json().sharepoint, url);
  assert.equal((await a.send("POST", "/api/pursuits", { title: "Fictional Link Test", sharepoint: "javascript:alert(1)" })).statusCode, 400);
  assert.equal((await a.send("PUT", "/api/pursuits/o1", { sharepoint: "" })).json().sharepoint, "", "a link can be cleared");
});

// ---------- financial ----------
test("valuation: prime uses total value, sub uses work share, and the $1 placeholder wins for no value, IDIQ, GWAC and unfunded", () => {
  assert.deepEqual(valuation({ role: "Prime", totalValue: "1000000", shareValue: "250000" }), { value: 1000000, placeholder: false, basis: "total", reason: "Prime effort: total contract value." });
  assert.deepEqual(valuation({ role: "Sub", totalValue: "1000000", shareValue: "250000" }), { value: 250000, placeholder: false, basis: "share", reason: "Sub effort: our work-share value." });
  assert.equal(valuation({ role: "Sub", totalValue: "1000000", shareValue: "250000.50", contractType: "Standard" }).value, 250000.5);
  for (const p of [{ role: "Prime" }, { role: "Prime", totalValue: "" }, { role: "Prime", totalValue: "0" }, { role: "Prime", shareValue: "900" }, { role: "Sub", totalValue: "1000000" }]) {
    const v = valuation(p);
    assert.equal(v.value, 1, JSON.stringify(p));
    assert.equal(v.placeholder, true);
    assert.match(v.reason, /\$1 placeholder, not expected revenue/);
  }
  for (const contractType of ["IDIQ", "GWAC", "Unfunded"]) {
    for (const p of [{ role: "Prime", totalValue: "48000000" }, { role: "Sub", totalValue: "48000000", shareValue: "6500000" }]) {
      const v = valuation({ ...p, contractType });
      assert.deepEqual([v.value, v.placeholder, v.basis], [1, true, "placeholder"], `${contractType} beats a filled ${p.role} value`);
      assert.match(v.reason, new RegExp(`^${contractType}: \\$1 placeholder`));
    }
  }
  assert.equal(cleanMoney("$1,250,000.50"), "1250000.50");
  assert.equal(cleanMoney("0012"), "12");
  for (const bad of ["12abc", "-5", "1.234", "1,25", "$", "", "1e6", "Infinity", "NaN", "1".repeat(14)]) assert.equal(cleanMoney(bad), null, String(bad));
  for (const bad of ["1e6", "1e21", "Infinity", "NaN", Infinity, NaN, "9".repeat(14), 1e21]) {
    const v = valuation({ role: "Prime", totalValue: bad as any, shareValue: "250000" });
    assert.deepEqual([v.value, v.placeholder, v.basis], [1, true, "placeholder"], `valuation refuses ${String(bad)}`);
  }
});

test("financial values are entered on the pursuit, kept apart, validated, and the API returns the valuation", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const o1 = (await a.get("/api/pursuits/o1")).json();
  assert.deepEqual([o1.contractType, o1.totalValue, o1.shareValue], ["IDIQ", "48000000", "6500000"], "fictional seed values");
  assert.deepEqual([o1.valuation.value, o1.valuation.placeholder], [1, true], "IDIQ beats the ceiling and the work share");
  assert.equal((await a.get("/api/pursuits/o2")).json().valuation.value, 12500000, "prime, total value");
  const sub = await a.send("PUT", "/api/pursuits/o1", { contractType: "Standard", shareValue: "$1,250,000.50" });
  assert.equal(sub.statusCode, 200);
  assert.equal(sub.json().shareValue, "1250000.50", "stored as plain number text");
  assert.equal(sub.json().totalValue, "48000000", "total value kept separately");
  assert.deepEqual([sub.json().valuation.value, sub.json().valuation.basis], [1250000.5, "share"]);
  assert.equal((await a.send("PUT", "/api/pursuits/o1", { role: "Prime", prime: "" })).json().valuation.value, 48000000);
  assert.equal((await a.send("PUT", "/api/pursuits/o1", { contractType: "Unfunded" })).json().valuation.value, 1);
  const bad = await a.send("PUT", "/api/pursuits/o1", { totalValue: "12abc", shareValue: "-1", contractType: "Ceiling" });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(Object.keys(bad.json().fields).sort(), ["contractType", "shareValue", "totalValue"]);
  assert.ok((await a.get("/api/bootstrap")).json().pursuits.every((p: any) => typeof p.valuation.value === "number"), "every row has a value for the Financial tab");
});

// ---------- touchpoints ----------
const followup = (over: Record<string, unknown> = {}) => ({ text: "Fictional follow-up", type: "Call", due: inDays(3), contact: "k1", ...over });

test("logging a touchpoint linked to a follow-up completes only that follow-up; the contact's other follow-ups stay open", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const fa = (await a.send("POST", "/api/followups", followup({ text: "Call about the page limit" }))).json();
  const fb = (await a.send("POST", "/api/followups", followup({ text: "Send the capability sheet" }))).json();
  const before = (await a.get("/api/contacts/k1")).json();
  const doneBefore = new Map(((await a.get("/api/followups")).json() as any[]).map(f => [f.id, f.done]));
  await a.get("/api/contacts/k1"); await a.get("/api/bootstrap");
  assert.equal(((await a.get("/api/followups")).json() as any[]).find(f => f.id === fa.id).done, false, "viewing completes nothing");

  const res = await a.send("POST", "/api/contacts/k1/touchpoints", { date: inDays(0), method: "Call", notes: "Discussed <b>timing</b>.", followup: fa.id });
  assert.equal(res.statusCode, 201, res.body);
  const tp = res.json().touchpoint;
  assert.match(tp.id, /^t[0-9a-f]{12}$/);
  assert.deepEqual({ d: tp.d, type: tp.type, text: tp.text, followup: tp.followup }, { d: inDays(0), type: "Call", text: "Discussed <b>timing</b>.", followup: fa.id });
  assert.equal(res.json().followup.done, true);
  const after = ((await a.get("/api/followups")).json() as any[]);
  for (const f of after) assert.equal(f.done, f.id === fa.id ? true : doneBefore.get(f.id), `${f.id}: only the linked follow-up changes`);
  assert.equal(after.find(f => f.id === fb.id).done, false);
  const contact = (await a.get("/api/contacts/k1")).json();
  assert.equal(contact.log.length, before.log.length + 1, "interaction count goes up by one");
  assert.deepEqual(contact.log.slice(1), before.log, "earlier log entries are kept as they were");
  const log = activity(db);
  assert.ok(log.some(r => r.action === "touchpoint" && r.entity === "contact" && r.entity_id === "k1"));
  assert.ok(log.some(r => r.action === "edit" && r.entity === "followup" && r.entity_id === fa.id && /by logging a touchpoint/.test(r.summary)));

  const again = await a.send("POST", "/api/contacts/k1/touchpoints", { date: inDays(0), method: "Email", followup: fa.id });
  assert.equal(again.statusCode, 400);
  assert.match(again.json().fields.followup, /already done/);
  const other = (await a.send("POST", "/api/followups", followup({ contact: "k2", text: "Other contact" }))).json();
  assert.equal((await a.send("POST", "/api/contacts/k1/touchpoints", { date: inDays(0), method: "Email", followup: other.id })).statusCode, 400, "a follow-up for another contact");
  const plain = await a.send("POST", "/api/contacts/k1/touchpoints", { date: inDays(-1), method: "Meeting" });
  assert.equal(plain.statusCode, 201);
  assert.equal(plain.json().followup, null);
  assert.equal(((await a.get("/api/followups")).json() as any[]).find(f => f.id === fb.id).done, false, "no link, nothing completed");
});

test("touchpoint validation, unknown contacts, and Member own-rights on touchpoints", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const bad = async (body: unknown) => { const r = await a.send("POST", "/api/contacts/k1/touchpoints", body); assert.equal(r.statusCode, 400, JSON.stringify(body)); return r.json().fields; };
  assert.ok((await bad({ date: "2026-02-30", method: "Call" })).date);
  assert.ok((await bad({ date: inDays(0), method: "Fax" })).method);
  assert.ok((await bad({ date: inDays(0), method: "Call", notes: "x".repeat(1001) })).notes);
  assert.ok((await bad({ date: inDays(0), method: "Call", followup: ["f1"] })).followup);
  assert.ok((await bad({ date: inDays(0), method: "Call", followup: "nope" })).followup);
  assert.equal((await a.send("POST", "/api/contacts/k404/touchpoints", { date: inDays(0), method: "Call" })).statusCode, 404);

  await addUser(db, "member@example.com", "Member");
  const m = await login(app, "member@example.com");
  const theirs = (await a.send("POST", "/api/followups", followup())).json();
  const logLen = (await a.get("/api/contacts/k1")).json().log.length;
  const actBefore = activity(db).length;
  const missing = await m.send("POST", "/api/contacts/zz-missing-id-0001/touchpoints", { date: inDays(0), method: "Call" });
  const unownedWithFu = await m.send("POST", "/api/contacts/k1/touchpoints", { date: inDays(0), method: "Call", followup: theirs.id });
  const unownedPlain = await m.send("POST", "/api/contacts/k1/touchpoints", { date: inDays(0), method: "Call" });
  assert.equal(missing.statusCode, 404);
  assert.equal(unownedWithFu.statusCode, 404);
  assert.equal(unownedPlain.statusCode, 404);
  assert.equal(missing.json().error, unownedWithFu.json().error);
  assert.equal(unownedWithFu.json().error, unownedPlain.json().error);
  assert.equal(missing.json().error, "Not found.");
  assert.equal((await a.get("/api/contacts/k1")).json().log.length, logLen, "nothing written");
  assert.equal(((await a.get("/api/followups")).json() as any[]).find(f => f.id === theirs.id).done, false);
  assert.equal(activity(db).length, actBefore, "no activity row");

  const mine = (await m.send("POST", "/api/contacts", { name: "Fictional Member Contact", org: "Example Org" })).json();
  const own = await m.send("POST", `/api/contacts/${mine.id}/touchpoints`, { date: inDays(0), method: "Call", notes: "Checked in." });
  assert.equal(own.statusCode, 201, own.body);
  assert.equal(own.json().touchpoint.type, "Call");
});

// ---------- contacts ----------
test("contacts: Division supported is saved, validated and importable", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const made = await a.send("POST", "/api/contacts", { name: "Fictional Division Person", org: "Office of Demo Programs", division: "Example Analytics Division" });
  assert.equal(made.statusCode, 201);
  assert.equal(made.json().division, "Example Analytics Division");
  assert.equal((await a.send("PUT", `/api/contacts/${made.json().id}`, { division: "d".repeat(121) })).json().fields.division, "Keep it under 120 characters.");
  assert.equal((await a.get("/api/contacts/k1")).json().division, "Sample Service Desk Division", "fictional seed value");
  const pre = (await a.send("POST", "/api/import/preview", { kind: "contacts", csv: "Name,Organization,Division supported\nCasey Fictional,Office of Demo Programs,Example Range Division\n" })).json();
  assert.equal(pre.rows[0].values.division, "Example Range Division");
});

// ---------- responses ----------
test("Market Survey is a Respond-by kind; the dashboard splits RFI / Market Survey / Sources Sought from Solicitation, each with due and overdue counts", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const groups = async () => Object.fromEntries(((await a.get("/api/dashboard")).json().respondGroups as any[]).map(g => [g.key, g]));
  const before = await groups();
  assert.deepEqual(Object.keys(before), ["rfi", "solicitation", "partner"]);
  assert.deepEqual(before.rfi.kinds, ["RFI", "Market Survey", "Sources sought"]);
  assert.equal(before.rfi.label, "RFI / Market Survey / Sources Sought");
  assert.deepEqual(before.solicitation.kinds, ["Solicitation"]);
  const item = (kind: string, due: string) => a.send("POST", "/api/responses", { kind, title: `Fictional ${kind}`, owner: "JM", due });
  assert.equal((await item("Market Survey", inHours(48))).statusCode, 201);
  assert.equal((await item("Sources sought", inHours(-30))).statusCode, 201);
  assert.equal((await item("Solicitation", inHours(-5))).statusCode, 201);
  assert.equal((await item("Market survey", inHours(48))).statusCode, 400, "kinds are exact");
  const after = await groups();
  assert.deepEqual([after.rfi.open - before.rfi.open, after.rfi.overdue - before.rfi.overdue], [2, 1]);
  assert.deepEqual([after.solicitation.open - before.solicitation.open, after.solicitation.overdue - before.solicitation.overdue], [1, 1]);
  assert.deepEqual([after.partner.open, after.partner.overdue], [before.partner.open, before.partner.overdue], "partner requests keep their own group");
});

// ---------- partner CSV ----------
test("partner CSV: the top capability columns lead in file column order, then the Capabilities column, with repeats dropped", () => {
  const targets = TARGETS.partners;
  assert.deepEqual(targets.filter(t => t.top).map(t => t.key), ["cap1", "cap2", "cap3"]);
  const row = { cap1: ["Alpha"], cap2: ["Beta"], cap3: ["Gamma"], caps: ["Delta", "alpha", "Epsilon"] };
  assert.deepEqual(topCaps(row, { cap1: 3, cap2: 1, cap3: 2 }, targets), ["Beta", "Gamma", "Alpha", "Delta", "Epsilon"], "column order, not target number");
  assert.deepEqual(topCaps(row, { cap1: 1, cap2: 2, cap3: 3 }, targets), ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]);
  assert.deepEqual(topCaps({ caps: ["Delta", "Alpha", "Beta", "Gamma"] }, {}, targets), ["Delta", "Alpha", "Beta", "Gamma"], "no top columns: the written order");
});

test("partner CSV: companies match existing partners by normalized name, nothing is duplicated, and capabilities land in column order", async () => {
  const { app, db } = await setup();
  const a = await login(app, ADMIN);
  const count = (name: string) => (db.prepare("SELECT COUNT(*) n FROM partners WHERE lower(trim(name)) = ?").get(name) as any).n;
  assert.equal(count("example prime systems"), 1);
  const csv = [
    "Company Name,Top capability 1,Top capability 2,Top capability 3,Capabilities",
    "  example   PRIME systems ,Service desk,Cloud,Help desk,",
    "Fictional Order Co,Data engineering,Cyber,Training,Training; Logistics",
    "fictional  ORDER co,Other,Other,Other,"
  ].join("\n");
  const pre = (await a.send("POST", "/api/import/preview", { kind: "partners", csv })).json();
  assert.deepEqual([pre.mapping.cap1, pre.mapping.cap2, pre.mapping.cap3, pre.mapping.caps], [1, 2, 3, 4], "top capability headers are matched");
  assert.deepEqual(pre.counts, { new: 1, duplicate: 2, problem: 0 });
  assert.match(pre.rows[0].reason, /Same name already in the CRM/);
  assert.match(pre.rows[2].reason, /as line 3 of this file/);
  assert.deepEqual(pre.rows[1].values.caps, ["Data engineering", "Cyber", "Training", "Logistics"]);
  const done = await a.send("POST", "/api/import/commit", { kind: "partners", csv, filename: "fictional.csv" });
  assert.equal(done.statusCode, 201);
  assert.equal(done.json().added, 1);
  assert.equal(count("example prime systems"), 1, "no second partner with the same normalized name");
  assert.equal(count("fictional order co"), 1);
  assert.deepEqual(JSON.parse((db.prepare("SELECT caps FROM partners WHERE name = 'Fictional Order Co'").get() as any).caps), ["Data engineering", "Cyber", "Training", "Logistics"]);

  const reordered = "Partner,Capability 3,Capability 1,Capability 2\nFictional Column Co,Gamma,Alpha,Beta\n";
  const r = (await a.send("POST", "/api/import/preview", { kind: "partners", csv: reordered })).json();
  assert.deepEqual(r.rows[0].values.caps, ["Gamma", "Alpha", "Beta"], "the file's column order decides, nothing is re-ranked");
});

test("partner CSV: name matching folds punctuation and zero-width characters", async () => {
  assert.equal(nameKey("  Example   PRIME systems "), nameKey("Example Prime Systems"));
  assert.equal(nameKey("Example-Prime Systems"), nameKey("Example Prime Systems"));
  assert.equal(nameKey("Example, Prime Systems."), nameKey("Example Prime Systems"));
  assert.equal(nameKey("Example​Prime Systems"), nameKey("Example Prime Systems"));
  assert.equal(nameKey("Example‌‍ Prime Systems"), nameKey("Example Prime Systems"));
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const csv = [
    "Company Name",
    "Example-Prime Systems",
    "\"Example, Prime Systems.\"",
    "Example​Prime Systems"
  ].join("\n");
  const pre = (await a.send("POST", "/api/import/preview", { kind: "partners", csv })).json();
  assert.deepEqual(pre.counts, { new: 0, duplicate: 3, problem: 0 });
  for (const row of pre.rows) assert.match(row.reason, /Same name already in the CRM/);
});

// ---------- permissions ----------
test("Viewer gets 403 on every new write in this scope, and nothing changes", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  const a = await login(app, ADMIN);
  const fu = (await a.send("POST", "/api/followups", followup())).json();
  const snapshot = () => JSON.stringify([db.prepare("SELECT * FROM pursuits WHERE id = 'o1'").get(), db.prepare("SELECT * FROM contacts WHERE id = 'k1'").get(),
    db.prepare("SELECT done FROM followups WHERE id = ?").get(fu.id), (db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n, (db.prepare("SELECT COUNT(*) n FROM responses").get() as any).n,
    (db.prepare("SELECT COUNT(*) n FROM contacts").get() as any).n]);
  const before = snapshot();
  const csv = "Company Name,Top capability 1\nFictional Viewer Co,Data\n";
  const writes: ["POST" | "PUT", string, unknown][] = [
    ["POST", "/api/contacts/k1/touchpoints", { date: inDays(0), method: "Call", followup: fu.id }],
    ["PUT", "/api/pursuits/o1", { sharepoint: "https://sharepoint.example.com/sites/capture/o1" }],
    ["PUT", "/api/pursuits/o1", { totalValue: "100", shareValue: "50", contractType: "GWAC" }],
    ["PUT", "/api/pursuits/o1", { stage: "Pending Award" }],
    ["POST", "/api/pursuits", { title: "Fictional Viewer Pursuit", sharepoint: "https://example.com/x", totalValue: "1" }],
    ["PUT", "/api/contacts/k1", { division: "Fictional Division" }],
    ["POST", "/api/contacts", { name: "Fictional Viewer Contact", division: "Fictional Division" }],
    ["POST", "/api/responses", { kind: "Market Survey", title: "Fictional MS", owner: "JM", due: inHours(24) }],
    ["POST", "/api/import/preview", { kind: "partners", csv }],
    ["POST", "/api/import/commit", { kind: "partners", csv, filename: "v.csv" }]
  ];
  for (const [method, url, body] of writes) {
    const res = await v.send(method, url, body);
    assert.equal(res.statusCode, 403, `Viewer ${method} ${url}`);
  }
  assert.equal(snapshot(), before);
});

// ---------- docs and UI ----------
test("the match score and the capability rule are explained in the README and the UI, with the real weights", () => {
  const readme = read("README.md"), client = read("public/client.js");
  assert.match(readme, /## Match score/);
  assert.match(readme, /calculated automatically/);
  for (const [factor, points] of [["NAICS fit", 30], ["Set-aside fit", 25], ["Route and vehicle fit", 20], ["Partner coverage", 15], ["Time to due date", 10]] as const) {
    assert.match(readme, new RegExp(`\\| ${factor} \\| ${points} \\|`), factor);
  }
  assert.match(readme, /\*\*Strong\*\* 80 or more, \*\*Fair\*\* 60 to 79, \*\*Weak\*\* under 60/);
  assert.match(readme, /column order/);
  assert.match(client, /NAICS fit 30, set-aside fit 25, route and vehicle fit 20, partner coverage 15, time to due date 10\. Strong is 80 or more, Fair 60 to 79, Weak under 60\./);
  assert.match(client, /const scoreInfoTip = \(s, band\) => `Match score \$\{s\.total\} of 100, \$\{band\} fit\. \$\{SCORE_HOW\(\)\} \$\{SCORE_NOTE\}`/, "the score tooltip carries the explanation");
  assert.match(client, /title="\$\{esc\(tip\)\}"/);
  assert.match(client, /\["financial", "Financials", "chart"\]/);
  assert.match(client, /v\.placeholder \? "Not valued" : A\.money\(v\.value\)/);
  assert.match(client, /const CAP_RULE = "Top three capabilities: /);
});
