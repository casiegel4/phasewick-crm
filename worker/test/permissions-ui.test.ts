import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN, addUser, login, setup, type Client } from "./helpers.js";
import { COLLECTIONS, ROLES, cleanInput, insert, type Role } from "../../app/src/records.js";

type DB = Awaited<ReturnType<typeof setup>>["db"];
const KEYS = ["read", "create", "edit", "delete", "import", "importPursuits", "export", "viewActivity", "editProfile", "manageUsers", "resetPasswords", "backup", "manageSchema", "editRoadmap", "viewTeam"];
const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

async function team() {
  const { app, db } = await setup();
  const ids = { Admin: (db.prepare("SELECT id FROM users WHERE email = ?").get(ADMIN) as any).id } as Record<Role, number>;
  for (const role of ["Manager", "Editor", "Member", "Viewer"] as const) ids[role] = await addUser(db, `${role.toLowerCase()}@example.com`, role);
  const target = await addUser(db, "target@example.com", "Member");
  const c = {} as Record<Role, Client>;
  for (const role of ROLES) c[role] = await login(app, role === "Admin" ? ADMIN : `${role.toLowerCase()}@example.com`);
  return { app, db, ids, target, c };
}

/** What a session can actually do: one real request per capability (own = only a record the user created). */
async function probe(db: DB, c: Client, uid: number, target: number) {
  const rec = (createdBy: number | null) => insert(db, COLLECTIONS.partners, cleanInput(COLLECTIONS.partners, { name: "Fictional Probe Co" }).values, { createdBy });
  const ok = async (p: ReturnType<Client["get"]>) => {
    const s = (await p).statusCode;
    assert.ok(s < 300 || s === 403 || s === 404, `unexpected ${s}`);
    return s < 300;
  };
  const forRecord = async (call: (id: string) => ReturnType<Client["get"]>) => ((await ok(call(rec(null)))) ? true : (await ok(call(rec(uid)))) ? "own" : false);
  const profile = (await c.get("/api/profile")).json().profile;
  return {
    read: await ok(c.get("/api/partners")),
    create: await ok(c.send("POST", "/api/partners", { name: "Fictional Probe Add" })),
    edit: await forRecord(id => c.send("PUT", `/api/partners/${id}`, { notes: "Probe note." })),
    delete: await forRecord(id => c.send("DELETE", `/api/partners/${id}`)),
    import: await ok(c.get("/api/import/targets")),
    importPursuits: await ok(c.send("POST", "/api/import/preview", { kind: "pursuits", csv: "Title,Agency\nProbe Opp,VA\n" })),
    export: await ok(c.get("/api/export/partners.csv")),
    viewActivity: await ok(c.get("/api/activity")),
    editProfile: await ok(c.send("PUT", "/api/profile", profile)),
    manageUsers: await ok(c.get("/api/users")),
    resetPasswords: await ok(c.send("POST", `/api/users/${target}/reset-password`)),
    backup: await ok(c.get("/api/backup/export")),
    manageSchema: await ok(c.send("POST", "/api/custom-fields", { entity: "partners", type: "text", label: `Probe field ${Math.random().toString(36).slice(2, 8)}` })),
    editRoadmap: await ok(c.send("POST", "/api/roadmap", { scope: "company", platform: "Probe Platform", cocom: "INDOPACOM", startDate: "2026-10-01", endDate: "2026-12-31" })),
    viewTeam: (await c.get("/api/bootstrap")).json().pursuits.length > 0
  };
}

const caps = async (c: Client) => (await c.get("/api/auth/me")).json().capabilities;

async function assertMatches(db: DB, c: Record<Role, Client>, ids: Record<Role, number>, target: number, label: string) {
  for (const role of ROLES) {
    const me = await caps(c[role]);
    assert.deepEqual(Object.keys(me).sort(), [...KEYS].sort(), `${role} capability keys`);
    assert.deepEqual(me, await probe(db, c[role], ids[role], target), `${label}: /me capabilities match enforcement for ${role}`);
  }
}

test("/api/auth/me capabilities match enforcement for every role, at defaults and after a grant and a revoke", async () => {
  const { db, ids, target, c } = await team();
  await assertMatches(db, c, ids, target, "defaults");
  const at = await caps(c.Member);
  assert.equal(at.edit, "own");
  assert.equal(at.delete, "own");
  assert.equal(at.export, false);

  // grant Member export and activity, revoke Editor delete and activity, revoke Member delete
  const put1 = await c.Admin.send("PUT", "/api/permissions", { overrides: { Editor: { delete: false, viewActivity: false }, Member: { export: true, viewActivity: true, delete: false } } });
  assert.equal(put1.statusCode, 200);
  await assertMatches(db, c, ids, target, "after grant and revoke");
  const m1 = await caps(c.Member), e1 = await caps(c.Editor);
  assert.equal(m1.export, true);
  assert.equal(m1.viewActivity, true);
  assert.equal(m1.delete, false);
  assert.equal(m1.edit, "own");
  assert.equal(e1.delete, false);
  assert.equal(e1.viewActivity, false);

  // a second change replaces the first: Member loses edit and create, Editor gets delete back, export revoked
  const put2 = await c.Admin.send("PUT", "/api/permissions", { overrides: { Member: { edit: false, create: false }, Editor: { export: false } } });
  assert.equal(put2.statusCode, 200);
  await assertMatches(db, c, ids, target, "second change");
  assert.deepEqual([(await caps(c.Member)).edit, (await caps(c.Member)).create, (await caps(c.Editor)).delete, (await caps(c.Editor)).export], [false, false, true, false]);

  assert.equal((await c.Admin.send("POST", "/api/permissions/reset")).statusCode, 200);
  await assertMatches(db, c, ids, target, "after reset");
  assert.equal((await caps(c.Member)).edit, "own");
});

test("Member own-records-only: edit and delete own records pass, another user's are refused, and /me says own", async () => {
  const { db, ids, c } = await team();
  const mk = (createdBy: number) => insert(db, COLLECTIONS.partners, cleanInput(COLLECTIONS.partners, { name: "Fictional Own Co" }).values, { createdBy });
  const mine = mk(ids.Member), theirs = mk(ids.Editor);
  assert.equal((await caps(c.Member)).edit, "own");
  assert.equal((await c.Member.send("PUT", `/api/partners/${theirs}`, { notes: "No." })).statusCode, 404);
  assert.equal((await c.Member.send("DELETE", `/api/partners/${theirs}`)).statusCode, 404);
  assert.ok((await c.Member.send("PUT", `/api/partners/${mine}`, { notes: "Mine." })).statusCode < 300);
  assert.ok((await c.Member.send("DELETE", `/api/partners/${mine}`)).statusCode < 300);
  // a grant keeps Member edit and delete own-only: the capability stays "own", never a bare true
  assert.equal((await c.Admin.send("PUT", "/api/permissions", { overrides: { Member: { export: true } } })).statusCode, 200);
  const after = await caps(c.Member);
  assert.equal(after.edit, "own");
  assert.equal(after.delete, "own");
  assert.equal((await c.Member.send("PUT", `/api/partners/${theirs}`, { notes: "Still no." })).statusCode, 404);
});

test("renderPage keeps $ sequences in the app name literal", async () => {
  const cases: [string, string][] = [["$`wick", "$`wick"], ["$&", "$&amp;"], ["$'x", "$&#39;x"], ["$1$$", "$1$$"]];
  for (const [appName, shown] of cases) {
    const { app } = await setup({ appName });
    const page = (await app.inject({ method: "GET", url: "/login" })).body;
    assert.ok(page.includes(`<title>Sign in · ${shown}</title>`), `title for ${appName}`);
    assert.ok(page.includes(`<meta name="application-name" content="${shown}">`), `meta for ${appName}`);
    assert.ok(!page.includes("{{"), `no placeholder left for ${appName}`);
    assert.doesNotMatch(page, /<title>Sign in · [^<]*(?:<!DOCTYPE|<html)/i);
  }
  const { app } = await setup({ appName: "$`wick" });
  const page = (await app.inject({ method: "GET", url: "/login" })).body;
  assert.ok(page.includes('<div class="brand-name"><span class="wm-a">$`</span><span class="wm-b">wick</span></div>'));
});

const core = read("core.js"), client = read("client.js"), respond = read("respond.js"), styles = read("styles.css");

test("client can() reads the server capabilities and checks no role", () => {
  const can = /App\.can = \(perm, rec\) => \{([\s\S]*?)\n  \};/.exec(core)?.[1] ?? "";
  assert.ok(can.length > 50);
  assert.doesNotMatch(can, /\.role\b/);
  assert.match(can, /App\.caps/);
  assert.match(can, /v === "own"/);
  assert.match(can, /createdBy === u\.id/);
  assert.match(can, /"modify" \? "edit"/);
  assert.match(client, /A\.caps = me\.capabilities \|\| \{\}/);
  for (const src of [client, respond]) assert.doesNotMatch(src, /can\("modify"/);
  assert.match(client, /A\.can\("delete", p\)/);
  assert.match(client, /A\.can\("delete", c\)/);
  assert.match(respond, /A\.can\("delete", r\)/);
});

test("Settings permissions grid saves through the Admin endpoints and resets with a confirm step", () => {
  const perms = client.slice(client.search(/async perms\(el\) \{/), client.search(/\n    profile\(el\) \{/));
  assert.ok(perms.length > 500);
  assert.match(perms, /A\.api\("GET", "\/api\/permissions"\)/);
  assert.match(perms, /run\("PUT", "\/api\/permissions", \{ overrides: gather\(\) \}\)/);
  assert.match(perms, /run\("POST", "\/api\/permissions\/reset"\)/);
  assert.match(perms, /A\.confirm\(\{\s*title: "Reset permissions\?"/);
  assert.match(perms, /confirmLabel: "Reset", danger: false/);
  assert.match(perms, /aria-busy/);
  assert.match(perms, /role="status"/);
  assert.match(perms, /s\.textContent = text/);
  assert.match(client, /Only Admins can change permissions\./);
  assert.match(perms, /A\.toast\(/);
  assert.match(perms, /A\.announce\(/);
  assert.match(perms, /Customized/);
  assert.match(perms, /Reset to defaults/);
  assert.match(perms, /Admins can change any role's permissions/);
  assert.match(perms, /account owner always keeps full access/);
  assert.doesNotMatch(perms, /Admins always have every permission\./);
  assert.doesNotMatch(perms, /Viewers are read-only\./);
  assert.doesNotMatch(perms, /perm-locked/);
  assert.doesNotMatch(perms, /icon\("lock"\)/);
  // checkboxes are named, and values are escaped
  assert.match(perms, /<label class="perm-toggle"><input type="checkbox" data-role="\$\{esc\(role\)\}" data-cap="\$\{esc\(r\.key\)\}"/);
  assert.match(perms, /<span class="sr-only">\$\{esc\(what\)\}/);
  assert.doesNotMatch(perms, /Read-only\. This table/);
  assert.doesNotMatch(client, /read from the server's permission rules/);
});

test("permission styles reuse the focus ring and brand variables", () => {
  assert.match(styles, /\.perm-toggle input:focus-visible \{[^}]*var\(--focus\)/);
  assert.match(styles, /accent-color: var\(--wm-a/);
  assert.match(styles, /\.perm-table\[aria-busy="true"\]/);
});

test("permissions.ts keeps its tables private", () => {
  const src = fs.readFileSync(fileURLToPath(new URL("../../app/src/permissions.ts", import.meta.url)), "utf8");
  for (const name of ["CAPABILITIES", "DEFAULTS", "OWNER_CAPS"]) assert.doesNotMatch(src, new RegExp(`export (const|function|let) ${name}\\b`), name);
  assert.doesNotMatch(src, /export \{[^}]*\b(CAPABILITIES|DEFAULTS|OWNER_CAPS)\b/);
});
