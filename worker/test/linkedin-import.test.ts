// Worker mirror of app/test/linkedin-import.test.ts.
// LinkedIn connections import (LINKEDIN_IMPORT_ENABLED on): preamble/header detection, mapping, dedupe (email,
// LinkedIn URL, name+company, in that order, against the DB and against earlier rows in the same file), company
// create vs match, commit and undo. Every person/company/email/URL here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { findLinkedinHeaderRow, linkedinUrlKey, normalizeConnectedOn, normalizeLinkedinUrl } from "../../app/src/linkedin.js";

// A LinkedIn "Connections.csv" export: a "Notes:" line, a quoted paragraph (with an embedded comma and a line
// break inside the quotes) explaining missing emails, a blank line LinkedIn sometimes leaves, then the real header.
const PREAMBLE =
  'Notes:\r\n' +
  '"When you export your connections, the file lists your 1st-degree network: name, public profile link,\n' +
  'company, title, email (only when a connection has chosen to share theirs) and the date you connected."\r\n' +
  "\r\n";
const HEADER = "First Name,Last Name,URL,Email Address,Company,Position,Connected On\r\n";

const row = (first: string, last: string, url: string, email: string, company: string, position: string, connected: string) =>
  [first, last, url, email, company, position, connected].join(",") + "\r\n";

function buildCsv(extraRows: string[] = []) {
  const base = [
    row("Jane", "Example", "https://www.linkedin.com/in/jane-example", "jane@example.com", "Acme Test Co", "Director of Sales", "03 Dec 2026"),
    row("Alex", "Sample", "https://www.linkedin.com/in/alex-sample/", "", "Acme Test Co", "Engineer", "2026-11-20"),
    row("Dana", "Duplicate", "https://www.linkedin.com/in/dana-duplicate", "dana@example.com", "Beta Test LLC", "Manager", "12/01/2026"),
    row("Existing", "Person", "https://www.linkedin.com/in/existing-person", "seed-dup@example.com", "Gamma Test Inc", "Analyst", "2026-10-05"),
    row("New", "SameProfile", "https://linkedin.com/in/seed-profile?utm_source=x", "newmail@example.com", "Delta Test Co", "Lead", "2026-09-01"),
    row("Jane", "Example", "", "", "Acme Test Co", "", ""),
    ",,,,,Unknown,\r\n",
    row("Casey", "Unparsed", "", "caseyu@example.com", "", "", "Not-A-Date")
  ];
  return PREAMBLE + HEADER + base.concat(extraRows).join("");
}

test("findLinkedinHeaderRow finds the header below LinkedIn's Notes preamble, ignoring everything above it", () => {
  const table = [["Notes:"], ["some unrelated text, with a comma"], ["First Name", "Last Name", "URL", "Email Address", "Company", "Position", "Connected On"], ["Jane", "Example"]];
  assert.equal(findLinkedinHeaderRow(table), 2);
  assert.equal(findLinkedinHeaderRow([["a", "b"]]), -1);
  // Case-insensitive, trimmed; "Email Address" also qualifies without "URL".
  assert.equal(findLinkedinHeaderRow([[" first name ", "LAST NAME", "email address"]]), 0);
});

test("normalizeLinkedinUrl accepts only http(s) + a linkedin.com host; normalizeConnectedOn accepts DD Mon YYYY, YYYY-MM-DD and MM/DD/YYYY", () => {
  assert.equal(normalizeLinkedinUrl("https://www.linkedin.com/in/jane-example"), "https://www.linkedin.com/in/jane-example");
  assert.equal(normalizeLinkedinUrl("https://linkedin.com/in/jane-example"), "https://linkedin.com/in/jane-example");
  assert.equal(normalizeLinkedinUrl("ftp://linkedin.com/in/jane-example"), "");
  assert.equal(normalizeLinkedinUrl("https://example.com/in/jane-example"), "");
  assert.equal(normalizeLinkedinUrl(""), "");
  assert.equal(normalizeLinkedinUrl("not a url"), "");
  assert.equal(normalizeConnectedOn("03 Dec 2026"), "2026-12-03");
  assert.equal(normalizeConnectedOn("2026-12-03"), "2026-12-03");
  assert.equal(normalizeConnectedOn("12/01/2026"), "2026-12-01");
  assert.equal(normalizeConnectedOn("Not-A-Date"), "");
  assert.equal(normalizeConnectedOn(""), "");
  // Impossible calendar dates (shape-valid or MM/DD/YYYY) are blanked, not stored.
  assert.equal(normalizeConnectedOn("2024-13-40"), "");
  assert.equal(normalizeConnectedOn("2023-02-29"), "");
  assert.equal(normalizeConnectedOn("02/30/2024"), "");
  assert.equal(normalizeConnectedOn("13/01/2024"), "");
  assert.equal(normalizeConnectedOn("2024-02-29"), "2024-02-29"); // leap day
  assert.equal(normalizeConnectedOn("29 Feb 2024"), "2024-02-29");
  assert.equal(normalizeConnectedOn("29 Feb 2023"), "");
  // Dedupe key: lowercase host, www./protocol/query/trailing slash stripped.
  assert.equal(linkedinUrlKey("https://www.LinkedIn.com/in/Seed-Profile/"), "linkedin.com/in/seed-profile");
  assert.equal(linkedinUrlKey("https://linkedin.com/in/seed-profile?utm_source=x"), "linkedin.com/in/seed-profile");
  assert.equal(linkedinUrlKey(""), null);
});

async function seedExistingDupes(a: Awaited<ReturnType<typeof login>>) {
  await a.send("POST", "/api/contacts", { name: "Seed Dup One", email: "seed-dup@example.com", kind: "Partner" });
  const seedTwo = await a.send("POST", "/api/contacts", {
    name: "Seed Dup Two", email: "someone-else@example.com", kind: "Partner",
    linkedinUrl: "https://www.linkedin.com/in/seed-profile/", connectedOn: "2026-01-01"
  });
  assert.equal(seedTwo.statusCode, 201, seedTwo.body);
  assert.equal(seedTwo.json().linkedinUrl, "https://www.linkedin.com/in/seed-profile/");
  assert.equal(seedTwo.json().connectedOn, "2026-01-01");
}

// "Beta Test LLC" already exists as a partner, so Dana's row (Company: "Beta Test LLC") must match it rather
// than create a second one; "Acme Test Co" has no existing partner, so it must be created (and only once,
// even though two new rows share it).
async function seedExistingPartner(a: Awaited<ReturnType<typeof login>>) {
  const res = await a.send("POST", "/api/partners", { name: "Beta Test LLC" });
  assert.equal(res.statusCode, 201, res.body);
}

test("preview: preamble/header detection, mapping, blank email, date formats, and dedupe in priority order (email, LinkedIn URL, name+company, within-file)", async () => {
  const { app } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  await seedExistingDupes(a);
  await seedExistingPartner(a);

  const res = await a.send("POST", "/api/import/preview", { kind: "linkedin", csv: buildCsv() });
  assert.equal(res.statusCode, 200, res.body);
  const p = res.json();
  assert.equal(p.mapping.firstName, 0);
  assert.equal(p.mapping.url, 2);
  assert.equal(p.mapping.connectedOn, 6);
  assert.deepEqual(p.counts, { new: 4, duplicate: 3, problem: 1 });
  // Acme Test Co is created once (two rows share it); Beta Test LLC matches the existing partner; Alex's row has no email.
  assert.deepEqual(p.summary, { newCompanies: 1, matchedCompanies: 1, withoutEmail: 1 });

  const jane = p.rows.find((r: any) => r.values.firstName === "Jane" && r.values.email === "jane@example.com");
  assert.equal(jane.status, "new");
  assert.equal(jane.values.connectedOn, "2026-12-03"); // "03 Dec 2026"

  const alex = p.rows.find((r: any) => r.values.firstName === "Alex");
  assert.equal(alex.status, "new");
  assert.equal(alex.values.email, ""); // blank email is not a problem
  assert.equal(alex.values.connectedOn, "2026-11-20"); // already ISO

  const dana = p.rows.find((r: any) => r.values.firstName === "Dana");
  assert.equal(dana.status, "new");
  assert.equal(dana.values.connectedOn, "2026-12-01"); // "12/01/2026" MM/DD/YYYY

  const existingByEmail = p.rows.find((r: any) => r.values.email === "seed-dup@example.com");
  assert.equal(existingByEmail.status, "duplicate");
  assert.match(existingByEmail.reason, /already in the CRM/i);
  assert.match(existingByEmail.reason, /email/i);

  const existingByUrl = p.rows.find((r: any) => r.values.firstName === "New" && r.values.email === "newmail@example.com");
  assert.equal(existingByUrl.status, "duplicate");
  assert.match(existingByUrl.reason, /already in the CRM/i);
  assert.match(existingByUrl.reason, /LinkedIn URL/i);

  const withinFileDup = p.rows.find((r: any) => r.values.firstName === "Jane" && r.values.company === "Acme Test Co" && r.values.email === "");
  assert.equal(withinFileDup.status, "duplicate");
  assert.match(withinFileDup.reason, new RegExp(`line ${jane.line} in this file`));
  assert.match(withinFileDup.reason, /name and company/i);

  const problem = p.rows.find((r: any) => r.values.position === "Unknown");
  assert.equal(problem.status, "problem");
  assert.match(problem.reason, /no name/i);

  const unparsedDate = p.rows.find((r: any) => r.values.firstName === "Casey");
  assert.equal(unparsedDate.status, "new"); // unparseable date is not a hard error
  assert.equal(unparsedDate.values.connectedOn, "");

  // Nothing written during preview.
  assert.equal((await a.get("/api/import/batches")).json().length, 0);
});

test("custom column mapping for LinkedIn connections is respected (header detection still needs the canonical First Name/Last Name/URL cells)", async () => {
  const { app } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  // "Role Title" does not match the "position"/"title" synonyms, so it is not auto-mapped.
  const csv = PREAMBLE + "First Name,Last Name,URL,Email Address,Company,Role Title,Connected On\r\n" +
    row("Robin", "Mapped", "https://www.linkedin.com/in/robin-mapped", "robin@example.com", "Mapped Test Co", "Lead Engineer", "2026-05-01");

  const auto = (await a.send("POST", "/api/import/preview", { kind: "linkedin", csv })).json();
  assert.equal(auto.mapping.position, null);
  assert.equal(auto.counts.new, 1);
  assert.equal(auto.rows[0].values.position, "");

  const mapped = (await a.send("POST", "/api/import/preview", { kind: "linkedin", csv, mapping: { ...auto.mapping, position: 5 } })).json();
  assert.equal(mapped.mapping.position, 5);
  assert.equal(mapped.rows[0].values.position, "Lead Engineer");
});

test("commit writes only new rows as contacts kind Partner, creates/matches companies, logs activity; undo removes exactly what it created", async () => {
  const { app, db } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  await seedExistingDupes(a);
  await seedExistingPartner(a);
  const beforeContacts = (db.prepare("SELECT COUNT(*) n FROM contacts").get() as any).n;
  const beforePartners = (db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n;

  const done = await a.send("POST", "/api/import/commit", { kind: "linkedin", csv: buildCsv(), filename: "Connections.csv" });
  assert.equal(done.statusCode, 201, done.body);
  const { batchId, added, skipped, problems, companiesCreated } = done.json();
  assert.equal(added, 4);
  assert.equal(skipped, 3);
  assert.equal(problems, 1);
  assert.equal(companiesCreated, 1); // only Acme Test Co; Beta Test LLC matched the existing partner

  const newContacts = db.prepare("SELECT * FROM contacts WHERE import_batch_id = ?").all(batchId) as any[];
  assert.equal(newContacts.length, 4);
  assert.ok(newContacts.every(c => c.kind === "Partner"));
  const jane = newContacts.find(c => c.name === "Jane Example");
  assert.equal(jane.linkedin_url, "https://www.linkedin.com/in/jane-example");
  assert.equal(jane.connected_on, "2026-12-03");
  assert.equal(jane.org, "Acme Test Co");
  const alex = newContacts.find(c => c.name === "Alex Sample");
  assert.equal(alex.org, "Acme Test Co"); // matched, not a second company
  assert.equal(alex.email, "");
  const dana = newContacts.find(c => c.name === "Dana Duplicate");
  assert.equal(dana.org, "Beta Test LLC"); // matched the pre-existing partner

  const newPartners = db.prepare("SELECT * FROM partners WHERE import_batch_id = ?").all(batchId) as any[];
  assert.equal(newPartners.length, 1);
  assert.equal(newPartners[0].name, "Acme Test Co");
  assert.equal(newPartners[0].type, "Sub");

  assert.equal((db.prepare("SELECT COUNT(*) n FROM contacts").get() as any).n, beforeContacts + 4);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n, beforePartners + 1);

  const log = activity(db);
  assert.ok(log.some(r => r.action === "import" && r.entity_id === batchId && /LinkedIn connections/i.test(r.summary)));

  // History label.
  const batches = (await a.get("/api/import/batches")).json();
  const batch = batches.find((b: any) => b.id === batchId);
  assert.equal(batch.source, "linkedin");

  // Undo removes exactly the 4 contacts and 1 company it created; Beta Test LLC and the two seeded contacts survive untouched.
  const undo = await a.send("POST", `/api/import/batches/${batchId}/undo`);
  assert.equal(undo.statusCode, 200, undo.body);
  assert.equal(undo.json().removed, 5);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM contacts").get() as any).n, beforeContacts);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n, beforePartners);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM contacts WHERE email = 'seed-dup@example.com'").get() as any).n, 1);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partners WHERE name = 'Beta Test LLC'").get() as any).n, 1);
  const undoLog = activity(db);
  assert.ok(undoLog.some(r => r.action === "import_undo" && r.entity_id === batchId && /compan/.test(r.summary)));
});

test("commit with nothing new returns an error and writes nothing", async () => {
  const { app, db } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  await seedExistingDupes(a);
  const onlyDupesCsv = PREAMBLE + HEADER +
    row("Existing", "Person", "https://www.linkedin.com/in/existing-person", "seed-dup@example.com", "Gamma Test Inc", "Analyst", "2026-10-05");
  const res = await a.send("POST", "/api/import/commit", { kind: "linkedin", csv: onlyDupesCsv, filename: "x.csv" });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /no new rows/i);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM import_batches").get() as any).n, 0);
});

test("a row with no name, URL or email is a problem row even with company/position filled in", async () => {
  const { app } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  const csv = PREAMBLE + HEADER + ",,,," + "Solo Co,Freelancer," + "\r\n";
  const p = (await a.send("POST", "/api/import/preview", { kind: "linkedin", csv })).json();
  assert.equal(p.counts.problem, 1);
  assert.match(p.rows[0].reason, /no name/i);
});

test("viewers cannot import LinkedIn connections", async () => {
  const { app, db } = await setup({ linkedinImportEnabled: true });
  await addUser(db, "view@example.com", "Viewer");
  const v = await login(app, "view@example.com");
  const res = await v.send("POST", "/api/import/preview", { kind: "linkedin", csv: buildCsv() });
  assert.equal(res.statusCode, 403);
});

test("impossible calendar dates are blanked on import; a real leap day is kept", async () => {
  const { app, db } = await setup({ linkedinImportEnabled: true });
  const a = await login(app, ADMIN);
  const csv = PREAMBLE + HEADER +
    row("Pat", "BadIso", "https://www.linkedin.com/in/pat-bad-iso", "pat-bad-iso@example.com", "Date Test Co", "Analyst", "2024-13-40") +
    row("Remy", "NonLeap", "https://www.linkedin.com/in/remy-nonleap", "remy-nonleap@example.com", "Date Test Co", "Analyst", "2023-02-29") +
    row("Quinn", "FebThirty", "https://www.linkedin.com/in/quinn-feb-thirty", "quinn-feb-thirty@example.com", "Date Test Co", "Analyst", "02/30/2024") +
    row("Riley", "MonthThirteen", "https://www.linkedin.com/in/riley-month-thirteen", "riley-month-thirteen@example.com", "Date Test Co", "Analyst", "13/01/2024") +
    row("Sam", "LeapDay", "https://www.linkedin.com/in/sam-leap-day", "sam-leap-day@example.com", "Date Test Co", "Analyst", "2024-02-29");
  const p = (await a.send("POST", "/api/import/preview", { kind: "linkedin", csv })).json();
  assert.equal(p.error, undefined, JSON.stringify(p.error));
  const byFirst = Object.fromEntries(p.rows.map((r: any) => [r.values.firstName, r]));
  for (const name of ["Pat", "Remy", "Quinn", "Riley"]) {
    assert.equal(byFirst[name].status, "new", name);
    assert.equal(byFirst[name].values.connectedOn, "", name);
  }
  assert.equal(byFirst.Sam.status, "new");
  assert.equal(byFirst.Sam.values.connectedOn, "2024-02-29");

  const committed = await a.send("POST", "/api/import/commit", { kind: "linkedin", csv, filename: "Connections.csv" });
  assert.equal(committed.statusCode, 201, committed.body);
  const rows = db.prepare("SELECT name, connected_on FROM contacts WHERE org = 'Date Test Co' ORDER BY name").all() as any[];
  assert.deepEqual(rows.map(r => [r.name, r.connected_on]), [
    ["Pat BadIso", ""],
    ["Quinn FebThirty", ""],
    ["Remy NonLeap", ""],
    ["Riley MonthThirteen", ""],
    ["Sam LeapDay", "2024-02-29"]
  ]);
});
