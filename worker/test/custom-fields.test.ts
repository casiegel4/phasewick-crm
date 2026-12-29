// Port of app/test/custom-fields.test.ts: the same cases through the Worker HTTP layer and SQL shim.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ADMIN, activity, addUser, login, setup, type Client } from "./helpers.js";
import { migrate } from "../src/migrate.js";
import { COLLECTIONS, cleanInput, insert } from "../../app/src/records.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);
type Ctx = Awaited<ReturnType<typeof setup>>;
const URL_ = "/api/custom-fields";

async function team() {
  const ctx = await setup();
  const ids: Record<string, number> = {};
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) ids[role] = await addUser(ctx.db, `${role.toLowerCase()}@example.com`, role);
  const c: Record<string, Client> = { Admin: await login(ctx.app, ADMIN) };
  for (const role of ["Manager", "Editor", "Member", "Viewer"]) c[role] = await login(ctx.app, `${role.toLowerCase()}@example.com`);
  return { ...ctx, ids, c };
}

const field = async (c: Client, body: Record<string, unknown>) => {
  const res = await c.send("POST", URL_, { entity: "partners", type: "text", ...body });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
};
const customOf = (db: Ctx["db"], table: string, id: string) => JSON.parse((db.prepare(`SELECT custom FROM ${table} WHERE id = ?`).get(id) as any).custom);

test("migration 007 is additive: populated records get an empty custom object, and running it again changes nothing", async () => {
  const { db } = await setup();
  const versions = (db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as any[]).map(r => r.version);
  assert.ok(versions.includes("005_manager_role.sql") && versions.includes("006_followups.sql") && versions.includes("007_custom_fields.sql"));
  assert.deepEqual(versions.filter(v => v >= "005"), ["005_manager_role.sql", "006_followups.sql", "007_custom_fields.sql", "008_mfa_sso.sql", "009_pipeline_phases.sql", "010_financial.sql", "011_contact_division.sql", "012_response_market_survey.sql", "013_activity_owner.sql", "014_contracts_integrations.sql", "015_partner_details.sql", "016_partner_contributions.sql", "017_qa_cutoff.sql", "018_saved_searches.sql", "019_require_pw_change.sql", "020_target_pct.sql", "021_roadmap.sql", "022_proposals.sql", "023_pursuit_import.sql", "026_clients.sql", "028_client_files.sql", "035_contact_client.sql", "036_contact_linkedin.sql", "037_chats.sql", "038_user_prefs.sql", "039_ai_memory.sql", "040_saved_views_responses.sql", "041_proposal_jobs.sql", "042_session_idle.sql", "043_ai_providers.sql", "044_notify_email.sql", "045_capture_fields.sql", "046_pwin_pgo.sql", "047_dashboards.sql", "048_step_up.sql"]);
  for (const t of ["partners", "contacts", "pursuits"]) {
    const rows = db.prepare(`SELECT custom FROM ${t}`).all() as any[];
    assert.ok(rows.length > 0, `${t} is seeded`);
    assert.ok(rows.every(r => r.custom === "{}"), t);
  }
  const before = (db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n;
  assert.deepEqual(migrate(db), []);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n, before);
  assert.throws(() => db.prepare("INSERT INTO custom_fields (id, entity, key, label, type) VALUES ('x', 'users', 'abc', 'X', 'text')").run());
  assert.throws(() => db.prepare("INSERT INTO custom_fields (id, entity, key, label, type) VALUES ('x', 'partners', 'abc', 'X', 'formula')").run());
});

test("only Admins write definitions: Manager, Editor, Member and Viewer get 403 on every write; everyone reads active fields", async () => {
  const { db, c } = await team();
  const f = await field(c.Admin, { label: "Clearance level" });
  const archived = await field(c.Admin, { label: "Old code" });
  assert.equal((await c.Admin.send("POST", `${URL_}/${archived.id}/archive`)).statusCode, 200);
  const before = activity(db).length;
  for (const role of ["Manager", "Editor", "Member", "Viewer"]) {
    for (const [method, url, body] of [["POST", URL_, { entity: "partners", type: "text", label: "Sneaky" }], ["PATCH", `${URL_}/${f.id}`, { label: "Renamed" }],
      ["POST", `${URL_}/${f.id}/archive`, {}], ["POST", `${URL_}/${archived.id}/restore`, {}]] as const) {
      const res = await c[role].send(method, url, body);
      assert.equal(res.statusCode, 403, `${role} ${method} ${url}`);
    }
    const list = (await c[role].get(URL_)).json();
    assert.deepEqual(list.fields.map((x: any) => x.key), ["clearance_level"], `${role} sees active fields only`);
  }
  assert.equal(activity(db).length, before);
  assert.equal((db.prepare("SELECT label FROM custom_fields WHERE id = ?").get(f.id) as any).label, "Clearance level");
  assert.deepEqual((await c.Admin.get(URL_)).json().fields.map((x: any) => x.key), ["clearance_level", "old_code"]);
  assert.equal((await c.Editor.get("/api/auth/me")).json().capabilities.manageSchema, false);
  assert.equal((await c.Manager.get("/api/auth/me")).json().capabilities.manageSchema, false);
  assert.equal((await c.Admin.get("/api/auth/me")).json().capabilities.manageSchema, true);
  const mgr = await c.Admin.send("PUT", "/api/permissions", { overrides: { Manager: { manageSchema: true } } });
  assert.equal(mgr.statusCode, 200);
  assert.equal((await c.Manager.get("/api/auth/me")).json().capabilities.manageSchema, true);
  const grant = await c.Admin.send("PUT", "/api/permissions", { overrides: { Editor: { manageSchema: true } } });
  assert.equal(grant.statusCode, 200);
  assert.equal((await c.Editor.get("/api/auth/me")).json().capabilities.manageSchema, true);
  assert.equal((await c.Admin.send("POST", "/api/permissions/reset")).statusCode, 200);
});

test("definition rules: generated key, type and key immutable, options for selects only, 30 active fields per record type", async () => {
  const { c } = await team();
  const f = await field(c.Admin, { label: "Clearance level", help: "Highest facility clearance." });
  assert.equal(f.key, "clearance_level");
  assert.equal((await field(c.Admin, { label: "Clearance level" })).key, "clearance_level_2");
  const bad = async (method: "POST" | "PATCH", url: string, body: unknown, key: string) => {
    const res = await c.Admin.send(method, url, body);
    assert.equal(res.statusCode, 400, `${JSON.stringify(body)}: ${res.body}`);
    assert.ok(res.json().fields[key], `${key} in ${res.body}`);
  };
  await bad("POST", URL_, { entity: "users", type: "text", label: "X" }, "entity");
  await bad("POST", URL_, { entity: "partners", type: "formula", label: "X" }, "type");
  await bad("POST", URL_, { entity: "partners", type: "text", label: "" }, "label");
  await bad("POST", URL_, { entity: "partners", type: "text", label: "x".repeat(61) }, "label");
  await bad("POST", URL_, { entity: "partners", type: "text", label: "Bad key", key: "Bad Key;DROP" }, "key");
  await bad("POST", URL_, { entity: "partners", type: "text", label: "Taken", key: "clearance_level" }, "key");
  await bad("POST", URL_, { entity: "partners", type: "select", label: "No options" }, "options");
  await bad("POST", URL_, { entity: "partners", type: "text", label: "Text with options", options: ["A"] }, "options");
  await bad("POST", URL_, { entity: "partners", type: "select", label: "Bad option", options: [{ value: "1x", label: "One" }] }, "options");
  await bad("POST", URL_, { entity: "partners", type: "text", label: "Long help", help: "h".repeat(201) }, "help");
  await bad("PATCH", `${URL_}/${f.id}`, { type: "number" }, "type");
  await bad("PATCH", `${URL_}/${f.id}`, { key: "renamed" }, "key");
  await bad("PATCH", `${URL_}/${f.id}`, { required: "yes" }, "required");
  const ok = await c.Admin.send("PATCH", `${URL_}/${f.id}`, { label: "Facility clearance", showInList: true, sortOrder: 5 });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual([ok.json().label, ok.json().key, ok.json().type, ok.json().showInList, ok.json().sortOrder], ["Facility clearance", "clearance_level", "text", true, 5]);

  for (let i = 0; i < 28; i++) await field(c.Admin, { entity: "contacts", label: `Contact field ${i}` });
  const last = await field(c.Admin, { entity: "contacts", label: "Contact field 28" });
  await field(c.Admin, { entity: "contacts", label: "Contact field 29" });
  await bad("POST", URL_, { entity: "contacts", type: "text", label: "One too many" }, "label");
  assert.equal((await c.Admin.send("POST", `${URL_}/${last.id}/archive`)).statusCode, 200);
  await field(c.Admin, { entity: "contacts", label: "Replacement" });
  const restore = await c.Admin.send("POST", `${URL_}/${last.id}/restore`);
  assert.equal(restore.statusCode, 400);
  assert.match(restore.json().error, /at most 30/);
  await field(c.Admin, { entity: "pursuits", label: "Other record types have their own cap" });
});

test("reserved keys: Object.prototype names are refused as keys and renamed when generated from the label", async () => {
  const { c } = await team();
  for (const key of ["constructor", "prototype", "tostring", "valueof", "hasownproperty", "isprototypeof"]) {
    const res = await c.Admin.send("POST", URL_, { entity: "partners", type: "text", label: `Explicit ${key}`, key });
    assert.equal(res.statusCode, 400, key);
    assert.equal(res.json().fields.key, "This key is reserved. Choose another.", key);
  }
  assert.equal((await field(c.Admin, { label: "Constructor" })).key, "constructor_field");
  assert.equal((await field(c.Admin, { label: "Constructor" })).key, "constructor_field_2");
  assert.equal((await field(c.Admin, { label: "Prototype" })).key, "prototype_field");
  assert.equal((await field(c.Admin, { label: "__proto__" })).key, "proto");
  assert.equal((await field(c.Admin, { label: "Constructor field", key: "constructor_type" })).key, "constructor_type", "a reserved word inside a key is fine");
});

test("a stored 'constructor' field (from before reserved keys) reads as unset: required enforced, export blank, saves add nothing", async () => {
  const { db, c } = await team();
  db.prepare("INSERT INTO custom_fields (id, entity, key, label, type, required) VALUES ('cfctor', 'pursuits', 'constructor', 'Constructor', 'text', 1)").run();
  const missing = await c.Admin.send("POST", "/api/pursuits", { title: "Fictional Ctor Pursuit" });
  assert.equal(missing.statusCode, 400, missing.body);
  assert.equal(missing.json().fields["custom.constructor"], "Required.");
  assert.equal((await c.Admin.send("PUT", "/api/pursuits/o1", { custom: { constructor: "" } })).json().fields["custom.constructor"], "Required.");

  db.prepare("UPDATE custom_fields SET required = 0 WHERE id = 'cfctor'").run();
  const before = activity(db).length;
  const save = await c.Admin.send("PUT", "/api/pursuits/o1", { custom: { constructor: "" } });
  assert.equal(save.statusCode, 200, save.body);
  assert.deepEqual(customOf(db, "pursuits", "o1"), {}, "nothing written for an unchanged save");
  assert.equal(activity(db).length, before, "and nothing logged");
  const csv = (await c.Admin.get("/api/export/pursuits.csv")).body;
  const [head, ...lines] = csv.trim().split("\r\n");
  assert.ok(head.endsWith(",Constructor"), head);
  assert.ok(!csv.includes("function"), "no inherited Object.prototype.constructor in the export");
  assert.ok(lines.every(l => l.endsWith(",")), "every Constructor cell is blank");

  assert.equal((await c.Admin.send("PUT", "/api/pursuits/o1", { custom: { constructor: "Fictional value" } })).statusCode, 200);
  assert.deepEqual(customOf(db, "pursuits", "o1"), { constructor: "Fictional value" });
  assert.deepEqual(JSON.parse(activity(db).at(-1).changes)["Constructor (custom)"], { from: "", to: "Fictional value" });
  assert.ok((await c.Admin.get("/api/export/pursuits.csv")).body.split("\r\n").find(l => l.startsWith("o1,"))!.endsWith(",Fictional value"));
});

test("values are validated by type, and errors never echo the submitted value", async () => {
  const { c } = await team();
  const defs: [string, Record<string, unknown>][] = [
    ["text", {}], ["longtext", {}], ["number", {}], ["date", {}], ["select", { options: [{ value: "secret", label: "Secret" }, { value: "top_secret", label: "Top secret" }] }],
    ["multiselect", { options: ["Army", "Navy", "Air Force"] }], ["checkbox", {}], ["url", {}], ["email", {}], ["phone", {}]
  ];
  for (const [type, extra] of defs) await field(c.Admin, { label: `F ${type}`, key: `f_${type}`, type, ...extra });
  const cases: [string, unknown, unknown][] = [
    ["f_text", "Fictional text", "Fictional text"], ["f_longtext", "y".repeat(4000), "y".repeat(4000)], ["f_number", "42.5", 42.5], ["f_number", -3, -3],
    ["f_date", "2026-11-30", "2026-11-30"], ["f_select", "secret", "secret"], ["f_multiselect", ["army", "navy", "army"], ["army", "navy"]],
    ["f_checkbox", true, true], ["f_checkbox", "no", false], ["f_url", "https://example.com/teaming", "https://example.com/teaming"],
    ["f_email", "pat@example.gov", "pat@example.gov"], ["f_phone", "+1 (555) 010-2000 ext 4", "+1 (555) 010-2000 ext 4"]
  ];
  for (const [key, input, stored] of cases) {
    const res = await c.Admin.send("POST", "/api/partners", { name: "Fictional Typed Co", custom: { [key]: input } });
    assert.equal(res.statusCode, 201, `${key}: ${res.body}`);
    assert.deepEqual(res.json().custom[key], stored, key);
  }
  const invalid: [string, unknown][] = [
    ["f_text", "z".repeat(201)], ["f_text", { nested: true }], ["f_longtext", "z".repeat(4001)], ["f_number", "12abc"], ["f_number", 1e13], ["f_number", "Infinity"],
    ["f_date", "2026-02-30"], ["f_date", "11/30/2026"], ["f_select", "cosmic"], ["f_multiselect", ["army", "marines"]], ["f_multiselect", [1, 2]],
    ["f_checkbox", "maybe"], ["f_url", "javascript:alert(1)"], ["f_url", "ftp://example.com/x"], ["f_url", "not a url"], ["f_email", "pat@"], ["f_phone", "555-0100; DROP"], ["f_phone", "1".repeat(41)]
  ];
  for (const [key, input] of invalid) {
    const res = await c.Admin.send("POST", "/api/partners", { name: "Fictional Bad Co", custom: { [key]: input } });
    assert.equal(res.statusCode, 400, `${key} ${JSON.stringify(input)}`);
    const msg = res.json().fields[`custom.${key}`];
    assert.ok(msg, `${key}: ${res.body}`);
    if (typeof input === "string" && input.length > 3) assert.ok(!res.body.includes(input), `${key} error echoes the value`);
  }
  assert.equal((await c.Admin.send("POST", "/api/partners", { name: "Fictional Bad Co", custom: "nope" })).statusCode, 400);
});

test("unknown keys are dropped, archived keys rejected, required enforced on create and edit; archived values survive", async () => {
  const { db, c } = await team();
  const req = await field(c.Admin, { label: "Cage code", required: true });
  const old = await field(c.Admin, { label: "Legacy id" });
  const noCustom = await c.Admin.send("POST", "/api/partners", { name: "Fictional Missing Co" });
  assert.equal(noCustom.statusCode, 400);
  assert.equal(noCustom.json().fields["custom.cage_code"], "Required.");
  const res = await c.Admin.send("POST", "/api/partners", { name: "Fictional Keys Co", custom: { cage_code: "1ABC2", legacy_id: "L-1", nope: "dropped", __proto__x: 1 } });
  assert.equal(res.statusCode, 201, res.body);
  const id = res.json().id;
  assert.deepEqual(customOf(db, "partners", id), { cage_code: "1ABC2", legacy_id: "L-1" });

  assert.equal((await c.Admin.send("PUT", `/api/partners/${id}`, { custom: { cage_code: "" } })).json().fields["custom.cage_code"], "Required.");
  assert.equal((await c.Admin.send("PUT", `/api/partners/${id}`, { notes: "Edits without custom still work." })).statusCode, 200);

  assert.equal((await c.Admin.send("POST", `${URL_}/${old.id}/archive`)).statusCode, 200);
  const write = await c.Admin.send("PUT", `/api/partners/${id}`, { custom: { legacy_id: "L-2" } });
  assert.equal(write.statusCode, 400);
  assert.ok(write.json().fields["custom.legacy_id"]);
  assert.equal((await c.Admin.send("PUT", `/api/partners/${id}`, { custom: { cage_code: "9XYZ8" } })).statusCode, 200);
  assert.deepEqual(customOf(db, "partners", id), { cage_code: "9XYZ8", legacy_id: "L-1" }, "archived value kept");
  assert.equal((await c.Admin.send("POST", `${URL_}/${old.id}/restore`)).statusCode, 200);
  assert.equal((await c.Admin.get(`/api/partners/${id}`)).json().custom.legacy_id, "L-1", "a restored field shows its old data");
  assert.equal(req.required, true);
});

test("options in use cannot be removed but can be archived; an archived option stays valid only where it is already set", async () => {
  const { c } = await team();
  const f = await field(c.Admin, { label: "Tier", type: "select", options: [{ value: "gold", label: "Gold" }, { value: "silver", label: "Silver" }, { value: "bronze", label: "Bronze" }] });
  const rec = (await c.Admin.send("POST", "/api/partners", { name: "Fictional Gold Co", custom: { tier: "gold" } })).json();
  const removeUsed = await c.Admin.send("PATCH", `${URL_}/${f.id}`, { options: [{ value: "silver", label: "Silver" }, { value: "bronze", label: "Bronze" }] });
  assert.equal(removeUsed.statusCode, 400);
  assert.match(removeUsed.json().fields.options, /"Gold" is in use\. Archive it instead/);
  const removeUnused = await c.Admin.send("PATCH", `${URL_}/${f.id}`, { options: [{ value: "gold", label: "Gold", archived: true }, { value: "silver", label: "Silver (renamed)" }] });
  assert.equal(removeUnused.statusCode, 200, removeUnused.body);
  assert.deepEqual(removeUnused.json().options, [{ value: "gold", label: "Gold", archived: true }, { value: "silver", label: "Silver (renamed)" }]);
  assert.equal((await c.Admin.send("POST", "/api/partners", { name: "Fictional New Co", custom: { tier: "gold" } })).statusCode, 400, "archived option refused for new data");
  assert.equal((await c.Admin.send("PUT", `/api/partners/${rec.id}`, { custom: { tier: "gold" }, notes: "Still gold." })).statusCode, 200, "existing value still valid");
  assert.equal((await c.Admin.send("PUT", `/api/partners/${rec.id}`, { custom: { tier: "silver" } })).statusCode, 200);
});

test("record gates apply to custom values: Viewer cannot set them, Members only on their own records", async () => {
  const { db, ids, c } = await team();
  await field(c.Admin, { entity: "contacts", label: "Badge number" });
  const viewer = await c.Viewer.send("PUT", "/api/contacts/k1", { custom: { badge_number: "B-1" } });
  assert.equal(viewer.statusCode, 403);
  assert.equal((await c.Viewer.send("POST", "/api/contacts", { name: "Fictional Viewer Add", custom: { badge_number: "B-2" } })).statusCode, 403);
  const others = await c.Member.send("PUT", "/api/contacts/k1", { custom: { badge_number: "B-3" } });
  assert.equal(others.statusCode, 404);
  assert.equal(others.json().error, "Not found.");
  assert.deepEqual(customOf(db, "contacts", "k1"), {});
  const own = insert(db, COLLECTIONS.contacts, cleanInput(COLLECTIONS.contacts, { name: "Fictional Member Contact" }).values, { createdBy: ids.Member });
  const mine = await c.Member.send("PUT", `/api/contacts/${own}`, { custom: { badge_number: "B-4" } });
  assert.equal(mine.statusCode, 200, mine.body);
  assert.equal(mine.json().custom.badge_number, "B-4");
  const created = await c.Member.send("POST", "/api/contacts", { name: "Fictional Member Add", custom: { badge_number: "B-5" } });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().custom.badge_number, "B-5");
});

test("activity: field_create, field_edit, field_archive and field_restore with before/after; record edits list custom labels", async () => {
  const { db, c } = await team();
  const f = await field(c.Admin, { entity: "pursuits", label: "Capture budget", type: "number" });
  await c.Admin.send("PATCH", `${URL_}/${f.id}`, { label: "Capture budget (USD)" });
  await c.Admin.send("PATCH", `${URL_}/${f.id}`, { label: "Capture budget (USD)" });
  await c.Admin.send("POST", `${URL_}/${f.id}/archive`);
  await c.Admin.send("POST", `${URL_}/${f.id}/restore`);
  const rows = activity(db).filter(r => r.entity === "custom_field");
  assert.deepEqual(rows.map(r => r.action), ["field_create", "field_edit", "field_archive", "field_restore"], "a no-op edit is not logged");
  const edit = JSON.parse(rows[1].changes);
  assert.equal(edit.before.label, "Capture budget");
  assert.equal(edit.after.label, "Capture budget (USD)");
  assert.equal(JSON.parse(rows[2].changes).after.archivedAt !== null, true);
  const filtered = (await c.Admin.get(`/api/activity?entity=custom_field&entityId=${f.id}`)).json();
  assert.equal(filtered.length, 4);

  const res = await c.Admin.send("PUT", "/api/pursuits/o1", { custom: { capture_budget: 125000 } });
  assert.equal(res.statusCode, 200, res.body);
  const last = activity(db).at(-1);
  assert.equal(last.action, "edit");
  assert.deepEqual(JSON.parse(last.changes)["Capture budget (USD) (custom)"], { from: "", to: 125000 });
  assert.match(res.json().history[0].text, /Capture budget \(USD\) \(custom\)/);
  assert.equal((await c.Admin.send("PUT", "/api/pursuits/o1", { custom: { capture_budget: 125000 } })).statusCode, 200);
  assert.equal(activity(db).at(-1).id, last.id, "unchanged custom values are not logged");
});

test("export appends one column per active field, with labels as headers and the formula guard", async () => {
  const { c } = await team();
  await field(c.Admin, { label: "Risk note" });
  await field(c.Admin, { label: "Preferred", type: "checkbox" });
  const gone = await field(c.Admin, { label: "Hidden later" });
  await c.Admin.send("PUT", "/api/partners/p1", { custom: { risk_note: "=HYPERLINK(\"http://example.com\")", preferred: true, hidden_later: "x" } });
  await c.Admin.send("POST", `${URL_}/${gone.id}/archive`);
  const csv = (await c.Admin.get("/api/export/partners.csv")).body;
  const [head, ...lines] = csv.trim().split("\r\n");
  assert.ok(head.endsWith(",notes,Risk note,Preferred"), head);
  const p1 = lines.find(l => l.startsWith("p1,"))!;
  assert.ok(p1.endsWith(`,"'=HYPERLINK(""http://example.com"")",Yes`), p1);
  assert.ok(!csv.includes("Hidden later"));
});

test("XSS: a script-like label and value are stored as data and every client render path escapes them", async () => {
  const { db, c } = await team();
  const payload = `<img src=x onerror=alert(1)>`;
  const f = await field(c.Admin, { label: payload, help: payload });
  assert.equal(f.label, payload);
  const res = await c.Admin.send("PUT", "/api/partners/p1", { custom: { [f.key]: payload } });
  assert.equal(res.statusCode, 200);
  assert.equal(customOf(db, "partners", "p1")[f.key], payload);
  const client = fs.readFileSync(new URL("client.js", PUBLIC), "utf8");
  const blocks = client.split("// ---------- custom fields ----------").slice(1).map(x => x.split("// ---------- end custom fields ----------")[0]);
  assert.equal(blocks.length, 3, "helpers, Settings > Data model view and its actions");
  const all = blocks.join("\n");
  // Every interpolation that touches a label, help text, key, option or value is escaped (or is built by an escaping helper).
  const risky = [...all.matchAll(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)].map(m => m[1]).filter(x => /\b(label|help|key|value|v|d\.options)\b/.test(x) && !/^\s*(esc|A\.ui\.|A\.plural|cfValueHtml|cfListValue|icon)\(/.test(x));
  for (const x of risky) assert.ok(/esc\(|A\.ui\.tag|A\.ui\.props|flag\(/.test(x), `unescaped interpolation: ${x}`);
  assert.match(all, /rel="noopener noreferrer"/);
  assert.match(all, /\^https\?/, "links only for http(s) values");
});
