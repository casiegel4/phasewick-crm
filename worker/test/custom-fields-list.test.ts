// Port of app/test/custom-fields-list.test.ts: the same cases through the Worker HTTP layer and SQL shim.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { ADMIN, activity, addUser, login, setup, type Client } from "./helpers.js";

// Custom fields on list pages (columns and typed filter chips), in the record preview, and friendly permission entries in
// the activity log. Server rules run over HTTP; client helpers run from the real client.js and ui-kit.js in a node vm.
const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const URL_ = "/api/custom-fields";
const XSS = `<img src=x onerror=alert(1)>`;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

async function team() {
  const ctx = await setup();
  for (const role of ["Editor", "Viewer"] as const) await addUser(ctx.db, `${role.toLowerCase()}@example.com`, role);
  const c: Record<string, Client> = { Admin: await login(ctx.app, ADMIN) };
  for (const role of ["Editor", "Viewer"]) c[role] = await login(ctx.app, `${role.toLowerCase()}@example.com`);
  return { ...ctx, c };
}
const field = async (c: Client, body: Record<string, unknown>) => {
  const res = await c.send("POST", URL_, { entity: "partners", type: "text", ...body });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
};

test("show in list is capped at 5 active fields per record type on create, edit and restore; only Admins change it", async () => {
  const { c } = await team();
  const shown = [];
  for (let i = 0; i < 5; i++) shown.push(await field(c.Admin, { label: `Column ${i}`, showInList: true }));
  const sixth = await c.Admin.send("POST", URL_, { entity: "partners", type: "text", label: "Column 5", showInList: true });
  assert.equal(sixth.statusCode, 400);
  assert.match(sixth.json().fields.showInList, /At most 5 fields/);
  const hidden = await field(c.Admin, { label: "Not in list" });
  assert.equal((await c.Admin.send("PATCH", `${URL_}/${hidden.id}`, { showInList: true })).statusCode, 400);
  assert.equal((await c.Admin.send("PATCH", `${URL_}/${shown[0].id}`, { showInList: true, label: "Column zero" })).statusCode, 200, "a field already shown can be edited");
  await field(c.Admin, { entity: "contacts", label: "Other types have their own cap", showInList: true });

  assert.equal((await c.Admin.send("POST", `${URL_}/${shown[1].id}/archive`)).statusCode, 200);
  assert.equal((await c.Admin.send("PATCH", `${URL_}/${hidden.id}`, { showInList: true })).statusCode, 200, "archived fields free a slot");
  const restore = await c.Admin.send("POST", `${URL_}/${shown[1].id}/restore`);
  assert.equal(restore.statusCode, 400);
  assert.match(restore.json().error, /At most 5 fields/);

  for (const role of ["Editor", "Viewer"]) assert.equal((await c[role].send("PATCH", `${URL_}/${hidden.id}`, { showInList: false })).statusCode, 403, role);
  const viewerRead = await c.Viewer.get(`${URL_}?entity=partners`);
  assert.equal(viewerRead.statusCode, 200);
  assert.equal(viewerRead.json().fields.filter((f: any) => f.showInList).length, 5, "Viewers read the list columns");
});

// ---------- client ----------
const client = read("client.js");
const START = "// ---------- custom fields ----------", END = "// ---------- end custom fields ----------";
const helpers = client.split(START)[3].split(END)[0];

const defs = [
  { id: "a", entity: "partners", key: "tier", label: `Tier ${XSS}`, type: "select", options: [{ value: "gold", label: `Gold ${XSS}` }, { value: "old", label: "Old", archived: true }], showInList: true, showOnRecord: true, searchable: true, sortOrder: 0, archivedAt: null },
  { id: "b", entity: "partners", key: "cleared", label: "Cleared", type: "checkbox", options: [], showInList: true, showOnRecord: true, searchable: false, sortOrder: 1, archivedAt: null },
  { id: "c", entity: "partners", key: "budget", label: "Budget", type: "number", options: [], showInList: true, showOnRecord: false, searchable: false, sortOrder: 2, archivedAt: null },
  { id: "d", entity: "partners", key: "renewal", label: "Renewal", type: "date", options: [], showInList: true, showOnRecord: true, searchable: false, sortOrder: 3, archivedAt: null },
  { id: "e", entity: "partners", key: "note", label: "Note", type: "text", options: [], showInList: true, showOnRecord: true, searchable: true, sortOrder: 4, archivedAt: null },
  { id: "f", entity: "partners", key: "sixth", label: "Sixth", type: "text", options: [], showInList: true, showOnRecord: false, searchable: false, sortOrder: 5, archivedAt: null },
  { id: "g", entity: "partners", key: "gone", label: "Gone", type: "text", options: [], showInList: true, showOnRecord: true, searchable: true, sortOrder: 6, archivedAt: "2026-10-01T00:00:00Z" },
  { id: "h", entity: "contacts", key: "badge", label: "Badge", type: "text", options: [], showInList: true, showOnRecord: true, searchable: false, sortOrder: 0, archivedAt: null }
];

function load(list: unknown[] = defs) {
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtNum: (n: unknown) => String(n), views: {}, isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s), fmtLong: (s: string) => `long ${s}` };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  vm.runInContext(read("ui-kit.js"), vm.createContext({ window: win, document: { getElementById: () => null, addEventListener() {}, removeEventListener() {} }, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  App.db = { customFields: list };
  const row = (k: string, v: string) => `<div><dt>${k}</dt><dd>${v || '<span class="muted">Not set</span>'}</dd></div>`;
  const ctx = vm.createContext({ A: App, esc, row, pvTitle: (h: string) => `<h3 class="panel-h">${h}</h3>`, recCard: () => "", Object, Array, String, Number });
  return vm.runInContext(`(function () {\n${helpers}\nreturn { cfListDefs, cfChips, cfMatches, cfHeads, cfCells, cfPreview, cfSearchText, cfInitFilters, cfValues };\n})()`, ctx);
}

test("client: list columns use the first 5 active 'show in list' fields, escaped; archived fields never show", () => {
  const h = load();
  assert.deepEqual(h.cfListDefs("partners").map((d: any) => d.key), ["tier", "cleared", "budget", "renewal", "note"]);
  const head = h.cfHeads("partners");
  assert.equal((head.match(/<th scope="col" class="cf-col( num)?" data-col="cf">/g) || []).length, 5);
  assert.equal((head.match(/<th scope="col" class="cf-col num" data-col="cf">/g) || []).length, 1, "the number column's header is aligned like its cells");
  assert.ok(!head.includes(XSS) && head.includes(esc(XSS)));
  assert.ok(!head.includes("Sixth") && !head.includes("Gone"));
  const cells = h.cfCells("partners", { custom: { tier: "gold", cleared: true, budget: 1200, note: XSS, gone: "hidden" } });
  assert.equal((cells.match(/<td class="cf-col cf-cell( num)?" data-col="cf">/g) || []).length, 5);
  assert.equal((cells.match(/<td class="cf-col cf-cell num" data-col="cf">/g) || []).length, 1, "the number column is right-aligned");
  assert.ok(!cells.includes("<img") && cells.includes(esc(`Gold ${XSS}`)) && cells.includes(">Yes<") && cells.includes(">1200<"));
  assert.ok(!cells.includes("hidden"));
  assert.equal(h.cfHeads("pursuits"), "", "no columns without fields");
});

test("client: typed filter chips (select, yes/no, number and date ranges, text contains) and their matching", () => {
  const h = load();
  const st: Record<string, string> = {};
  h.cfInitFilters("partners", st);
  assert.deepEqual(Object.keys(st).sort(), ["cf_budget_max", "cf_budget_min", "cf_cleared", "cf_note", "cf_renewal_max", "cf_renewal_min", "cf_tier"]);
  const chips = h.cfChips("partners", st);
  assert.ok(!chips.includes("<img"), "chip labels and options are escaped");
  assert.match(chips, /<select data-filter="cf_tier"[^>]*><option value="">Any<\/option><option value="gold">Gold &lt;img[^<]*<\/option><option value="old">Old \(archived\)<\/option>/);
  assert.match(chips, /<select data-filter="cf_cleared" aria-label="Cleared"><option value="">Any<\/option><option value="yes">Yes<\/option><option value="no">No<\/option>/);
  assert.match(chips, /<input type="number" data-filter="cf_budget_min" aria-label="Budget from"[^>]*>.*<input type="number" data-filter="cf_budget_max" aria-label="Budget to"/);
  assert.match(chips, /<input type="date" data-filter="cf_renewal_min"/);
  assert.match(chips, /<input type="search" data-filter="cf_note" aria-label="Note contains"/);

  const a = { custom: { tier: "gold", cleared: true, budget: 500, renewal: "2026-12-01", note: "Fictional Alpha teaming" } };
  const b = { custom: { tier: "old", budget: 5000, renewal: "2027-03-01" } };
  const empty = { custom: {} };
  const pick = (s: Record<string, string>) => [a, b, empty].filter(r => h.cfMatches("partners", r, { ...st, ...s })).length;
  assert.equal(pick({}), 3);
  assert.equal(pick({ cf_tier: "gold" }), 1);
  assert.equal(pick({ cf_cleared: "yes" }), 1);
  assert.equal(pick({ cf_cleared: "no" }), 2, "unset counts as No");
  assert.equal(pick({ cf_budget_min: "1000" }), 1);
  assert.equal(pick({ cf_budget_min: "100", cf_budget_max: "600" }), 1);
  assert.equal(pick({ cf_budget_max: "0" }), 0, "records with no value never match a range");
  assert.equal(pick({ cf_renewal_min: "2027-01-01" }), 1);
  assert.equal(pick({ cf_renewal_max: "2026-12-31" }), 1);
  assert.equal(pick({ cf_note: "ALPHA" }), 1);
  assert.deepEqual(h.cfSearchText("partners", a), ["Gold " + XSS, "Fictional Alpha teaming"], "searchable fields give option labels and text");
});

test("client: a field keyed 'constructor' reads as unset in the form, list cell, preview, filter and search", () => {
  const ctor = { id: "k", entity: "partners", key: "constructor", label: "Constructor", type: "text", options: [], showInList: true, showOnRecord: true, searchable: true, sortOrder: 0, archivedAt: null };
  const h = load([ctor]);
  const rec = { custom: {} };
  assert.deepEqual({ ...h.cfValues("partners", rec) }, { "custom.constructor": "" }, "the edit form starts empty");
  assert.equal(h.cfCells("partners", rec), '<td class="cf-col cf-cell" data-col="cf"></td>');
  assert.match(h.cfPreview("partner", rec), /<dt>Constructor<\/dt><dd><span class="muted">Not set<\/span><\/dd>/);
  assert.deepEqual([...h.cfSearchText("partners", rec)], [""]);
  assert.equal(h.cfMatches("partners", rec, { cf_constructor: "function" }), false);
  const set = { custom: { constructor: "Fictional builder" } };
  assert.ok(h.cfCells("partners", set).includes(">Fictional builder<"));
  assert.equal(h.cfMatches("partners", set, { cf_constructor: "builder" }), true);
  assert.equal(h.cfValues("partners", set)["custom.constructor"], "Fictional builder");
});

test("layout: custom list columns show only from 1024px, headers wrap, and filter chips fit a 360px toolbar", () => {
  const css = read("styles.css");
  assert.match(css, /@media \(max-width: 1023px\) \{ \.cf-col \{ display: none !important; \} \}/);
  assert.match(css, /^th\.cf-col \{ white-space: normal; overflow-wrap: anywhere; \}/m);
  assert.match(css, /^\.fchip \{[^}]*max-width: 100%; min-width: 0; \}/m);
  assert.match(css, /^\.fchip-lbl \{[^}]*overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/m);
  assert.match(css, /@media \(max-width: 560px\) \{ \.toolbar \.fchip-range input\[type="date"\] \{ width: 112px; \} \}/);
  assert.ok(!/hide-sm/.test(client.split(START)[3].split(END)[0]), "custom columns no longer use .hide-sm");
});

test("client: list pages and the pipeline wire columns, chips, search and filters for their record type", () => {
  for (const kind of ["pursuits", "partners", "contacts"]) {
    for (const call of ["cfInitFilters", "cfChips", "cfHeads", "cfCells", "cfSearchText", "cfMatches"]) assert.ok(client.includes(`${call}("${kind}"`), `${call} ${kind}`);
  }
  const kit = read("ui-kit.js");
  assert.match(kit, /querySelectorAll\("select, input"\)/, "a range chip clears both inputs");
  assert.match(read("styles.css"), /\.toolbar \.fchip-input input/);
});

test("client: the preview panel has a Custom fields section for 'show on record' fields, escaped", () => {
  const h = load();
  const html = h.cfPreview("partner", { custom: { tier: "gold", cleared: false, note: XSS, renewal: "2026-12-01" } });
  assert.match(html, /<h3 class="panel-h">Custom fields<\/h3><dl class="detail-grid panel-dl pv-custom">/);
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes(`<dt>Tier ${esc(XSS)}</dt>`) && html.includes("<dd>No</dd>") && html.includes("long 2026-12-01"));
  assert.ok(!html.includes("Budget") && !html.includes("Gone"), "hidden and archived fields are left out");
  assert.equal(h.cfPreview("pursuit", { custom: {} }), "", "nothing when the record type has no fields");
  for (const kind of ["pursuit", "partner", "contact"]) assert.ok(client.includes(`cfPreview("${kind}"`), kind);
});

// ---------- activity log ----------
function activityHelpers() {
  const src = /  const ACTIONS = [\s\S]*?\n  const AREAS = [^\n]*\n  const changesHTML = [\s\S]*?\n  };\n/.exec(client)![0];
  return vm.runInNewContext(`(function () {\n${src}\nreturn { ACTIONS, AREAS, actSummary, changesHTML };\n})()`, { esc, Object, Array, String, JSON });
}

test("activity: permission changes read 'Permissions changed' with Settings names instead of capability keys", async () => {
  const { db, c } = await team();
  assert.equal((await c.Admin.send("PUT", "/api/permissions", { overrides: { Editor: { export: false }, Member: { viewActivity: true } } })).statusCode, 200);
  assert.equal((await c.Admin.send("POST", "/api/permissions/reset", {})).statusCode, 200);
  const rows = (await c.Admin.get("/api/activity?entity=role_permission")).json();
  assert.equal(rows.length, 3);
  assert.equal(activity(db).filter(r => r.action === "permission_edit").length, 3);
  const h = activityHelpers();
  assert.deepEqual([...h.ACTIONS.permission_edit], ["Permissions changed", "b-purple"]);
  assert.ok(h.AREAS.some((a: any) => a.value === "role_permission"));
  const one = rows.find((r: any) => r.changes && r.changes.capability === "export");
  assert.equal(h.actSummary(one), "Editor: Export CSV turned off");
  assert.match(h.changesHTML(one.changes, one), /<strong>Editor: Export CSV<\/strong>: Allowed → Not allowed/);
  const member = rows.find((r: any) => r.changes && r.changes.capability === "viewActivity");
  assert.equal(h.actSummary(member), "Member: View activity log turned on");
  const reset = rows.find((r: any) => r.changes && Array.isArray(r.changes.cells));
  assert.equal(h.actSummary(reset), "Reset role permissions to defaults");
  const html = h.changesHTML(reset.changes, reset);
  assert.match(html, /Editor: Export CSV<\/strong>: Not allowed → Allowed/);
  assert.match(html, /Member: View activity log<\/strong>: Allowed → Not allowed/);
  const evil = { action: "permission_edit", summary: "x", changes: { role: XSS, capability: XSS, from: true, to: "own" } };
  assert.ok(!h.changesHTML(evil.changes, evil).includes("<img"), "unknown keys are escaped");
  assert.equal(h.actSummary(evil), `${XSS}: ${XSS} turned on (own records only)`, "plain text; the views escape it");
  assert.match(client, /esc\(actSummary\(r\)\)/);
  assert.match(client, /text: actSummary\(r\)/);
});
