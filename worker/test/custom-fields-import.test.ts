// Port of app/test/custom-fields-import.test.ts: the same cases through the Worker HTTP layer and SQL shim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, activity, addUser, login, setup, type Client } from "./helpers.js";

type Ctx = Awaited<ReturnType<typeof setup>>;

async function team() {
  const ctx = await setup();
  for (const role of ["Editor", "Viewer"] as const) await addUser(ctx.db, `${role.toLowerCase()}@example.com`, role);
  const c: Record<string, Client> = { Admin: await login(ctx.app, ADMIN) };
  for (const role of ["Editor", "Viewer"]) c[role] = await login(ctx.app, `${role.toLowerCase()}@example.com`);
  return { ...ctx, c };
}
const field = async (c: Client, body: Record<string, unknown>) => {
  const res = await c.send("POST", "/api/custom-fields", { entity: "partners", type: "text", ...body });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
};
async function typedFields(c: Client) {
  await field(c, { label: "Clearance level", type: "select", options: [{ value: "secret", label: "Secret" }, { value: "top_secret", label: "Top secret" }] });
  await field(c, { label: "Branches", type: "multiselect", options: ["Army", "Navy", "Air Force"] });
  await field(c, { label: "Capture budget", type: "number" });
  await field(c, { label: "Review date", type: "date" });
  await field(c, { label: "Preferred", type: "checkbox" });
  await field(c, { label: "Teaming page", type: "url" });
  await field(c, { label: "Proposal desk", type: "email" });
}
const partnerByName = (db: Ctx["db"], name: string) => db.prepare("SELECT * FROM partners WHERE name = ?").get(name) as any;

test("import targets list active custom fields after the built-in ones, matched by label or key; archived fields are left out", async () => {
  const { c } = await team();
  await typedFields(c.Admin);
  const gone = await field(c.Admin, { label: "Old code" });
  await c.Admin.send("POST", `/api/custom-fields/${gone.id}/archive`);
  await field(c.Admin, { entity: "contacts", label: "Badge number", required: true });
  const t = (await c.Editor.get("/api/import/targets")).json();
  const custom = t.partners.filter((x: any) => x.custom);
  assert.equal(t.partners[0].key, "name");
  assert.deepEqual(custom.map((x: any) => x.key), ["custom.clearance_level", "custom.branches", "custom.capture_budget", "custom.review_date", "custom.preferred", "custom.teaming_page", "custom.proposal_desk"]);
  assert.equal(custom.find((x: any) => x.field === "preferred").label, "Preferred (Yes or No)");
  assert.ok(custom.find((x: any) => x.field === "capture_budget").synonyms.includes("capture budget"));
  assert.ok(!t.partners.some((x: any) => x.key === "custom.old_code"));
  assert.deepEqual(t.contacts.filter((x: any) => x.custom).map((x: any) => [x.key, x.required]), [["custom.badge_number", true]]);
  assert.equal((await c.Viewer.get("/api/import/targets")).statusCode, 403);
});

test("custom columns are auto-mapped, validated by type, stored typed, and undone with the batch", async () => {
  const { db, c } = await team();
  await typedFields(c.Admin);
  const csv = [
    "Company,Clearance level,branches,Capture budget,Review date,Preferred,Teaming page,Proposal desk",
    "Fictional Alpha LLC,Top secret,Army; air force,\"1,250\",2026-12-01,yes,https://example.com/alpha,bids@example.com",
    "Fictional Beta LLC,secret,Navy,42.5,,No,,",
    "Fictional Gamma LLC,Cosmic,Marines,12abc,2026-02-30,maybe,javascript:alert(1),not-an-email",
    "Fictional Delta LLC,,,,,,,"
  ].join("\n");
  const pre = await c.Editor.send("POST", "/api/import/preview", { kind: "partners", csv });
  assert.equal(pre.statusCode, 200, pre.body);
  const p = pre.json();
  assert.deepEqual([p.mapping["custom.clearance_level"], p.mapping["custom.branches"], p.mapping["custom.proposal_desk"]], [1, 2, 7]);
  assert.deepEqual(p.counts, { new: 3, duplicate: 0, problem: 1 });
  const bad = p.rows.find((r: any) => r.status === "problem");
  for (const label of ["Clearance level (one option)", "Branches (options, separate with ;)", "Capture budget (number)", "Review date (YYYY-MM-DD)", "Preferred (Yes or No)", "Teaming page (http(s) link)", "Proposal desk"]) {
    assert.ok(bad.reason.includes(`${label}: `), `${label} in ${bad.reason}`);
  }
  for (const v of ["Cosmic", "Marines", "12abc", "javascript:alert(1)", "not-an-email"]) assert.ok(!bad.reason.includes(v), `reason echoes ${v}`);
  assert.equal(partnerByName(db, "Fictional Alpha LLC"), undefined, "preview saves nothing");

  const res = await c.Editor.send("POST", "/api/import/commit", { kind: "partners", csv, filename: "fictional.csv" });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().added, 3);
  assert.deepEqual(JSON.parse(partnerByName(db, "Fictional Alpha LLC").custom), {
    clearance_level: "top_secret", branches: ["army", "air_force"], capture_budget: 1250, review_date: "2026-12-01", preferred: true,
    teaming_page: "https://example.com/alpha", proposal_desk: "bids@example.com"
  });
  assert.deepEqual(JSON.parse(partnerByName(db, "Fictional Beta LLC").custom), { clearance_level: "secret", branches: ["navy"], capture_budget: 42.5, preferred: false });
  assert.deepEqual(JSON.parse(partnerByName(db, "Fictional Delta LLC").custom), {});
  assert.equal(partnerByName(db, "Fictional Gamma LLC"), undefined);
  const undo = await c.Editor.send("POST", `/api/import/batches/${res.json().batchId}/undo`);
  assert.equal(undo.json().removed, 3);
  assert.equal(partnerByName(db, "Fictional Alpha LLC"), undefined);
});

test("explicit mapping: a custom column can be mapped by index or skipped; unknown or archived keys are ignored", async () => {
  const { db, c } = await team();
  await field(c.Admin, { label: "Risk note" });
  const gone = await field(c.Admin, { label: "Old code" });
  await c.Admin.send("POST", `/api/custom-fields/${gone.id}/archive`);
  const csv = "Partner,Free text,Old code\nFictional Epsilon LLC,Watch the recompete,legacy\n";
  const mapped = (await c.Admin.send("POST", "/api/import/preview", { kind: "partners", csv, mapping: { name: 0, "custom.risk_note": 1, "custom.old_code": 2, "custom.nope": 2 } })).json();
  assert.deepEqual(mapped.rows[0].values.custom, { risk_note: "Watch the recompete" });
  assert.ok(!("custom.old_code" in mapped.mapping) && !("custom.nope" in mapped.mapping));
  const skipped = (await c.Admin.send("POST", "/api/import/preview", { kind: "partners", csv, mapping: { name: 0, "custom.risk_note": null } })).json();
  assert.deepEqual(skipped.rows[0].values.custom, {});
  // A header that a built-in field claims is not suggested for a custom field with the same label.
  await field(c.Admin, { label: "Notes" });
  const sug = (await c.Admin.send("POST", "/api/import/preview", { kind: "partners", csv: "name,notes\nFictional Zeta LLC,hello\n" })).json();
  assert.deepEqual([sug.mapping.notes, sug.mapping["custom.notes"]], [1, null]);
  assert.equal(partnerByName(db, "Fictional Epsilon LLC"), undefined, "preview saves nothing");
});

test("a required custom field: unmapped makes every row a problem, mapped rows import", async () => {
  const { c } = await team();
  await field(c.Admin, { entity: "contacts", label: "Badge number", required: true });
  const noCol = (await c.Editor.send("POST", "/api/import/preview", { kind: "contacts", csv: "name,org\nPat Example,Fictional Agency\n" })).json();
  assert.equal(noCol.counts.problem, 1);
  assert.match(noCol.rows[0].reason, /Badge number: Required\./);
  const ok = (await c.Editor.send("POST", "/api/import/preview", { kind: "contacts", csv: "name,org,Badge number\nPat Example,Fictional Agency,B-100\nSam Example,Fictional Agency,\n" })).json();
  assert.deepEqual(ok.counts, { new: 1, duplicate: 0, problem: 1 });
});

test("export then import keeps custom numbers and phones that start with - or +: the formula guard's leading ' is dropped", async () => {
  const { db, c } = await team();
  await field(c.Admin, { entity: "contacts", label: "Offset", type: "number" });
  await field(c.Admin, { entity: "contacts", label: "Desk phone", type: "phone" });
  await field(c.Admin, { entity: "contacts", label: "Quote", type: "text" });
  assert.equal((await c.Admin.send("PUT", "/api/contacts/k1", { custom: { offset: -5, desk_phone: "+44 20 7946 0000" } })).statusCode, 200);
  const exported = (await c.Admin.get("/api/export/contacts.csv")).body;
  assert.ok(exported.includes(",'-5,'+44 20 7946 0000,"), "the export guards both values");
  const round = (await c.Editor.send("POST", "/api/import/preview", { kind: "contacts", csv: exported })).json();
  const k1 = round.rows.find((r: any) => r.values.custom && r.values.custom.offset === -5);
  assert.ok(k1, JSON.stringify(round.rows.filter((r: any) => r.status === "problem")));
  assert.equal(k1.status, "duplicate", "it validates and is only skipped as already in the CRM");
  assert.equal(k1.values.custom.desk_phone, "+44 20 7946 0000");

  const csv = "name,org,Offset,Desk phone,Quote\nFictional Guarded,Fictional Agency,'-1250.5,'+1 555 010 2000,'kept\nFictional Twice,Fictional Agency,''-5,,\n";
  const pre = (await c.Editor.send("POST", "/api/import/preview", { kind: "contacts", csv })).json();
  assert.deepEqual(pre.rows.map((r: any) => r.status), ["new", "problem"], "only one leading ' is dropped");
  assert.match(pre.rows[1].reason, /Offset \(number\): Enter a number\./);
  assert.equal((await c.Editor.send("POST", "/api/import/commit", { kind: "contacts", csv, filename: "fictional.csv" })).statusCode, 201);
  const row = db.prepare("SELECT custom FROM contacts WHERE name = ?").get("Fictional Guarded") as any;
  assert.deepEqual(JSON.parse(row.custom), { offset: -1250.5, desk_phone: "+1 555 010 2000", quote: "'kept" }, "text values keep their '");
});

test("Viewer gets 403 on custom-field import writes and nothing is written; commit without the CSRF header is refused", async () => {
  const { app, db, c } = await team();
  await field(c.Admin, { label: "Risk note" });
  const csv = "name,Risk note\nFictional Eta LLC,fictional\n";
  const before = activity(db).length;
  assert.equal((await c.Viewer.send("POST", "/api/import/preview", { kind: "partners", csv })).statusCode, 403);
  assert.equal((await c.Viewer.send("POST", "/api/import/commit", { kind: "partners", csv })).statusCode, 403);
  const noCsrf = await app.inject({ method: "POST", url: "/api/import/commit", payload: { kind: "partners", csv }, cookies: { iqsig_sid: c.Editor.sid } });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(partnerByName(db, "Fictional Eta LLC"), undefined);
  assert.equal(activity(db).length, before);
});
