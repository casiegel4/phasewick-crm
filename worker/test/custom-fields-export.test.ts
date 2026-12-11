// Port of app/test/custom-fields-export.test.ts: the same cases through the Worker HTTP layer and SQL shim.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { ADMIN, activity, addUser, login, setup, type Client } from "./helpers.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);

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

test("export ?archived=1 adds archived custom fields as '<label> (archived)' columns after the active ones, with the formula guard", async () => {
  const { db, c } = await team();
  await field(c.Admin, { label: "Risk note" });
  const old = await field(c.Admin, { label: "Legacy rating" });
  const flag = await field(c.Admin, { label: "Old preferred", type: "checkbox" });
  await c.Admin.send("PUT", "/api/partners/p1", { custom: { risk_note: "fine", legacy_rating: "=1+2", old_preferred: true } });
  for (const f of [old, flag]) assert.equal((await c.Admin.send("POST", `/api/custom-fields/${f.id}/archive`)).statusCode, 200);

  const plain = (await c.Admin.get("/api/export/partners.csv")).body;
  assert.ok(plain.split("\r\n")[0].endsWith(",notes,Risk note"), "archived fields stay out by default");
  const res = await c.Admin.get("/api/export/partners.csv?archived=1");
  assert.equal(res.statusCode, 200);
  const [head, ...lines] = res.body.trim().split("\r\n");
  assert.ok(head.endsWith(",notes,Risk note,Legacy rating (archived),Old preferred (archived)"), head);
  assert.ok(lines.find(l => l.startsWith("p1,"))!.endsWith(",fine,'=1+2,Yes"));
  assert.equal(lines.length, (db.prepare("SELECT COUNT(*) n FROM partners").get() as any).n);
  const log = activity(db).filter(r => r.action === "export");
  assert.equal(log.at(-1).summary, `Exported ${lines.length} partners to CSV (with archived custom fields)`);
  assert.deepEqual(JSON.parse(log.at(-1).changes), { count: lines.length, includeArchived: true });
  assert.ok(!log.at(-2).summary.includes("archived"));
});

test("only Admins may include archived fields: Editor gets 403 (plain export still works), Viewer gets 403 on both", async () => {
  const { db, c } = await team();
  const old = await field(c.Admin, { label: "Legacy rating" });
  await c.Admin.send("POST", `/api/custom-fields/${old.id}/archive`);
  const before = activity(db).length;
  const ed = await c.Editor.get("/api/export/partners.csv?archived=1");
  assert.equal(ed.statusCode, 403);
  assert.ok(!ed.body.includes("Legacy rating"));
  assert.equal((await c.Viewer.get("/api/export/partners.csv?archived=1")).statusCode, 403);
  assert.equal((await c.Viewer.get("/api/export/partners.csv")).statusCode, 403);
  assert.equal(activity(db).length, before, "refused exports are not logged as exports");
  const plain = await c.Editor.get("/api/export/partners.csv");
  assert.equal(plain.statusCode, 200);
  assert.ok(!plain.body.includes("Legacy rating"));
  assert.ok(!(await c.Admin.get("/api/export/partners.csv?archived=yes")).body.includes("Legacy rating"), "only archived=1 turns it on");
});

test("client: the 'with archived fields' link shows only for Admins on a record type that has archived fields, and is escaped", () => {
  const client = fs.readFileSync(new URL("client.js", PUBLIC), "utf8");
  const src = /  const exportBtn = [\s\S]*?: "";\n/.exec(client)![0];
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
  const make = (perms: string[], fields: unknown[]) => vm.runInNewContext(`(function () {\n${src}\nreturn exportBtn;\n})()`, {
    A: { can: (p: string) => perms.includes(p), db: { customFields: fields } }, esc, icon: (n: string) => `<svg data-i="${n}"></svg>`
  });
  const archived = [{ entity: "partners", archivedAt: "2026-10-28T00:00:00Z" }, { entity: "contacts", archivedAt: null }];
  const admin = make(["export", "manageSchema"], archived);
  assert.match(admin("partners"), /href="\/api\/export\/partners\.csv\?archived=1" download title="Adds a column for each archived custom field">[\s\S]*Export with archived fields<\/a>/);
  assert.equal((admin("partners").match(/class="btn ghost"/g) || []).length, 2);
  assert.doesNotMatch(admin("contacts"), /archived=1/, "no archived fields on contacts");
  assert.doesNotMatch(make(["export"], archived)("partners"), /archived=1/, "Editors get the plain export only");
  assert.equal(make([], archived)("partners"), "", "Viewers get no export");
  assert.doesNotMatch(admin("<x>"), /<x>/);
});
