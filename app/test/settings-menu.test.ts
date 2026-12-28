import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

// Redesign step 10: Settings as a left menu with one section at a time (spec 5.9). Runs the real settings block of client.js
// in a node vm against a tiny fake App and DOM (no jsdom), plus read-the-public-files checks for the CSS.
const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const client = read("client.js");
const kit = read("ui-kit.js");
const css = read("styles.css");

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const start = client.indexOf("  // Sections of the Settings page");
const end = client.indexOf("  const refreshUsers");
assert.ok(start > 0 && end > start, "settings block found");
// Data model uses the custom field type names, defined beside the activity log (which shows them too).
const block = /  const CF_TYPES = [^\n]*\n  const cfTypeLabel = [^\n]*\n/.exec(client)![0] + client.slice(start, end);

type Rec = Record<string, any>;
function run(hash: string, o: { admin?: boolean; usage?: Rec; users?: Rec[]; matrix?: Rec } = {}) {
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtNum: (n: unknown) => String(n), fmtMoney: (n: number) => `$${n}`, uid: (p: string) => `${p}-1`, views: {}, user: { id: 1 }, demoMode: () => false, initials: (n: string) => n.slice(0, 1) };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  vm.runInContext(kit, vm.createContext({ window: win, document: { getElementById: () => null, addEventListener() {}, removeEventListener() {} }, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  const calls: string[] = [];
  const boxes: Rec = { "#dm-results": { innerHTML: "", isConnected: true }, "#user-results": { innerHTML: "", isConnected: true }, "#perm-results": { innerHTML: "", isConnected: true }, "#ai-usage": { innerHTML: "", isConnected: true }, "#profile-editor": { innerHTML: "", isConnected: true }, "#agr-settings": { innerHTML: "", isConnected: true } };
  Object.assign(App, {
    can: (p: string) => (o.admin === false ? p === "read" : true),
    api: (_m: string, u: string) => {
      calls.push(u);
      if (u === "/api/custom-fields") return Promise.resolve({ max: 30, fields: [{ id: "cf1", entity: "partners", key: "risk", label: "<img src=x onerror=alert(1)>", type: "text", options: [], required: true, help: "", sortOrder: 0, showInList: false, showOnRecord: true, searchable: false, archivedAt: null }] });
      if (u === "/api/settings/agreements") return Promise.resolve({ reminderDays: 60, defaultDays: 60, maxDays: 365 });
      if (u === "/api/ai/usage") return Promise.resolve(o.usage || { enabled: true, model: "m", dailyCap: 100, today: { calls: 25, inputTokens: 10, outputTokens: 5 }, last30: { calls: 3, approxCostUsd: 0.5 } });
      if (u === "/api/users") return Promise.resolve(o.users || [{ id: 1, name: "Dana <b>Fictional</b>", email: "dana@example.test", role: "Admin", active: true }, { id: 2, name: "Lee", email: "lee@example.test", role: "Viewer", active: false }]);
      if (u === "/api/permissions") return Promise.resolve(o.matrix || { customized: false, roles: ["Admin", "Editor", "Member", "Viewer"], rows: [
        { key: "read", label: "View records", allowed: { Admin: true, Editor: true, Member: true, Viewer: true }, locked: { Admin: true, Viewer: true }, defaults: {} },
        { key: "delete", label: "Delete records", allowed: { Admin: true, Editor: true, Member: "own", Viewer: false }, locked: { Admin: true, Viewer: true }, defaults: { Editor: true, Member: true } }] });
      return Promise.reject(new Error("unexpected " + u));
    },
  });
  const fake: Rec = { addEventListener() {}, setAttribute() {}, querySelector: () => fake, classList: { toggle() {}, contains: () => false }, dataset: {} };
  App.db = { profile: {} };
  App.fieldHTML = (f: Rec) => `<div data-field="${f.name}"></div>`;
  const el: Rec = { innerHTML: "" };
  const ctx = vm.createContext({
    A: App, esc, icon: App.icon, empty: (_i: string, t: string) => `<div class="empty">${esc(t)}</div>`, location: { hash }, document: { activeElement: null },
    $: (sel: string) => boxes[sel] || (sel === ".perm-status" || sel === ".perm-table" ? null : fake), $$: () => [], profileStamp: () => "", profileValues: () => ({}), PROFILE_FIELDS: () => [], SETTINGS_PROFILE_ORDER: () => [], loadMe: async () => {}, renderQuickCreate() {}, permSaveError: () => "", patchUser() {}, Number, Date, Math, String, Object, Array,
  });
  vm.runInContext(block, ctx, { filename: "client.js" });
  return { view: App.views.settings, el, boxes, calls, App };
}

const tabsOf = (html: string) => /<nav class="set-tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? "";
const ALL_HEADINGS = ["set-users-h", "set-perms-h", "set-profile-h", "set-ai-h", "set-agr-h", "set-backup-h", "set-dm-h", "set-sec-h", "set-int-h"];

test("Settings opens on the People tab by default and shows only that tab's sections", async () => {
  for (const hash of ["#/settings", "#/settings/users", "#/settings/unknown", "#/users"]) {
    const { view, el, calls } = run(hash);
    await view.render(el);
    assert.match(el.innerHTML, /id="set-users-h"/, hash);
    assert.match(el.innerHTML, /id="set-perms-h"/, hash);
    assert.doesNotMatch(el.innerHTML, /set-profile-h|set-ai-h|set-agr-h|set-sec-h|set-dm-h|set-backup-h|set-int-h/, hash);
    assert.deepEqual(calls.slice().sort(), ["/api/permissions", "/api/users"], `${hash} loads only its own tab's data`);
  }
});

test("each hash opens the tab holding its section, keeps every existing heading id, and the tabs mark it with aria-current", async () => {
  const PEOPLE: [string, string[], string[]] = ["People", ["set-users-h", "set-perms-h"], ["/api/permissions", "/api/users"]];
  const GENERAL: [string, string[], string[]] = ["General", ["set-profile-h", "set-ai-h", "set-agr-h", "set-dm-h", "set-backup-h"], ["/api/ai/usage", "/api/custom-fields", "/api/settings/agreements"]];
  const cases: [string, [string, string[], string[]]][] = [["#/settings/users", PEOPLE], ["#/settings/permissions", PEOPLE], ["#/settings/profile", GENERAL], ["#/settings/ai", GENERAL],
    ["#/settings/agreements", GENERAL], ["#/settings/backup", GENERAL], ["#/settings/datamodel", GENERAL], ["#/settings/security", ["Security", ["set-sec-h"], []]],
    ["#/settings/integrations", ["Connections", ["set-int-h"], []]]];
  for (const [hash, [label, ids, apis]] of cases) {
    const { view, el, calls, boxes } = run(hash);
    await view.render(el);
    for (const id of ids) assert.match(el.innerHTML, new RegExp(`<h2 id="${id}" tabindex="-1">`), `${hash}: ${id}`);
    for (const id of ALL_HEADINGS.filter(x => !ids.includes(x))) assert.doesNotMatch(el.innerHTML, new RegExp(`id="${id}"`), `${hash}: no ${id}`);
    assert.equal((el.innerHTML.match(/<h2 id="set-/g) || []).length, ids.length, `${hash}: one card per section in the tab`);
    assert.equal((el.innerHTML.match(/<p class="set-help">/g) || []).length, ids.length, `${hash}: every section heading has help text`);
    const tabs = tabsOf(el.innerHTML);
    assert.equal((tabs.match(/aria-current="page"/g) || []).length, 1, hash);
    assert.match(tabs, new RegExp(`<a href="#/settings/[a-z]+" aria-current="page">(?:<svg[^>]*></svg>)?<span>${label}</span></a>`), hash);
    assert.deepEqual([...tabs.matchAll(/<a href="#\/settings\/([a-z]+)"/g)].map(m => m[1]), ["profile", "users", "security", "integrations"], "four tabs, each linking to an existing section");
    assert.doesNotMatch(tabs, /data-i="external"/, "Connections sections use in-app icons, not external-link");
    assert.deepEqual(calls.slice().sort(), apis, hash);
    if (ids.includes("set-dm-h")) {
      const dm = boxes["#dm-results"].innerHTML;
      assert.match(dm, /&lt;img src=x onerror=alert\(1\)&gt;/, "custom field labels are escaped");
      assert.doesNotMatch(dm, /<img src=x/);
      assert.match(dm, /1 of 30 active fields/);
    }
    if (ids.includes("set-agr-h")) {
      assert.match(el.innerHTML, /<h2 id="set-agr-h" tabindex="-1">Agreement reminders<\/h2><p class="set-help">How many days before a teaming agreement or NDA expires its renewal follow-up is added to Follow-ups due\.<\/p><\/div><\/div><div id="agr-settings">/);
      const agr = boxes["#agr-settings"].innerHTML;
      assert.match(agr, /<label for="agr-1-days" class="lbl">Days before expiration<\/label>/);
      assert.match(agr, /type="number"[^>]*min="1" max="365"[^>]*value="60"/);
    }
    if (ids.includes("set-int-h")) assert.match(el.innerHTML, /<p class="set-help">SAM\.gov and GovWin feeds\. Each stays off until its key is set on the server\.<\/p><\/div><\/div><div id="int-results">/);
  }
});

test("every Settings section sits in exactly one tab, and the Security help points to the user's own Account security page", () => {
  // General folds datamodel+backup; Connections holds integrations.
  const defaultTabs = /=> \[\["General", "sliders", \["profile", "ai", "agreements", "datamodel", "backup"\]\], \["People", "user", \["users", "permissions"\]\], \["Security", "lock", \["security"\]\], \["Connections", "list", \["integrations"\]\]\]/.exec(client);
  assert.ok(defaultTabs, "default SETTINGS_TABS_BASE path present");
  const sectionIds = ["users", "permissions", "profile", "ai", "agreements", "backup", "datamodel", "security", "integrations"];
  for (const id of sectionIds) assert.match(client, new RegExp(`\\["${id}", "`));
  assert.match(client, /security: `Sign-in rules for everyone[^`]*<a href="#\/account">Account security<\/a>/);
});

test("a non-Admin sees the Admin-only empty state and no tabs", async () => {
  const { view, el, calls } = run("#/settings/users", { admin: false });
  await view.render(el);
  assert.match(el.innerHTML, /Only Admins can manage users/);
  assert.doesNotMatch(el.innerHTML, /set-tabs/);
  assert.deepEqual(calls, []);
});

test("Users table-card shows role and status tags, escapes names, and keeps the row actions", async () => {
  const { view, el, boxes } = run("#/settings/users");
  await view.render(el);
  assert.match(el.innerHTML, /data-action="new-user"/);
  const html = boxes["#user-results"].innerHTML;
  assert.match(html, /table-wrap table-card/);
  assert.match(html, /Dana &lt;b&gt;Fictional&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>Fictional/);
  assert.match(html, /<span class="avatar" aria-hidden="true">D<\/span>/);
  assert.match(html, /<select class="role-select is-admin" data-role-for="1" aria-label="Role for Dana &lt;b&gt;Fictional&lt;\/b&gt;">[\s\S]*?<option selected>Admin<\/option>/, "the role is a pill that opens its list");
  assert.match(html, /<span class="tag ok">Active<\/span>/);
  assert.match(html, /<span class="tag neutral">Deactivated<\/span>/);
  assert.match(html, /data-role-for="1"/);
  assert.match(html, /data-action="reset-password"/);
  assert.match(html, /data-patch='\{"active":true\}'>Reactivate</);
  assert.doesNotMatch(html, /data-action="user-patch" data-id="1"/, "no self-deactivate");
});

test("Role permissions: role headers are tags, and every cell is an editable checkbox", async () => {
  const { view, el, boxes } = run("#/settings/permissions");
  await view.render(el);
  const html = boxes["#perm-results"].innerHTML;
  assert.match(html, /<th scope="col" class="c"><span class="tag info plain">Admin<\/span><\/th>/);
  assert.match(html, /<th scope="col" class="c"><span class="tag neutral plain">Editor<\/span><\/th>/);
  assert.doesNotMatch(html, /perm-locked|data-i="lock"/);
  assert.match(html, /<input type="checkbox" data-role="Admin" data-cap="read" checked>/);
  assert.match(html, /<input type="checkbox" data-role="Editor" data-cap="delete" checked>/);
  assert.match(html, /<input type="checkbox" data-role="Member" data-cap="delete" checked>/);
  assert.match(html, /<input type="checkbox" data-role="Viewer" data-cap="delete">/);
  assert.match(html, /own records only/);
  assert.doesNotMatch(html, /<input type="checkbox" disabled/);
  assert.match(html, /<th scope="row">Delete records<\/th>/);
});

test("Role permissions: the same controls also come as one card per role, for narrow screens", async () => {
  const { view, el, boxes } = run("#/settings/permissions");
  await view.render(el);
  const html = boxes["#perm-results"].innerHTML;
  const cards = /<div class="perm-roles">([\s\S]*)<\/div>\s*$/.exec(html)?.[1] ?? "";
  assert.equal((cards.match(/<section class="perm-role" aria-labelledby="perm-1-role-\d">/g) || []).length, 4, "one card per role");
  assert.match(cards, /<h3 class="perm-role-name" id="perm-1-role-1"><span class="tag neutral plain">Editor<\/span><\/h3>/);
  assert.doesNotMatch(cards, /Admins always have every permission/);
  assert.match(cards, /<span class="perm-cap">Delete records<\/span><span class="perm-val"><label class="perm-toggle"><input type="checkbox" data-role="Member" data-cap="delete" checked>/);
  // each cell has exactly one twin, so the save gathers the same value twice
  assert.equal((html.match(/<input type="checkbox" data-role="Editor" data-cap="delete" checked>/g) || []).length, 2);
  assert.equal((html.match(/data-cap="/g) || []).length, 16, "two rows × four roles, each in the table and in a card");
});

test("the permissions matrix fits its card on desktop and swaps to the role cards at 720px of content and under", () => {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(flat, /^\.perm-table \{ table-layout: fixed; \}/m);
  assert.match(flat, /^\.perm-table thead th \{ white-space: normal; overflow-wrap: anywhere; \}/m, "headers wrap");
  assert.match(flat, /^\.perm-roles \{ display: none; \}/m);
  assert.match(flat, /@container view \(max-width: 720px\) \{\s*\.table-wrap:has\(> table\.perm-table\) \{ display: none; \}\s*\.perm-roles \{ display: grid;/);
  assert.match(flat, /@media print \{[\s\S]*\.table-wrap:has\(> table\.perm-table\) \{ display: block; \}\s*\.perm-roles \{ display: none; \}/, "paper gets the table");
  assert.match(client, /if \(o !== inp && o\.dataset\.role === inp\.dataset\.role && o\.dataset\.cap === inp\.dataset\.cap\) o\.checked = inp\.checked;/, "a change is copied to its twin before saving");
});

test("AI assistance: status tag, usage meter, counts, and the Anthropic note", async () => {
  const { view, el, boxes } = run("#/settings/ai");
  await view.render(el);
  const html = boxes["#ai-usage"].innerHTML;
  assert.match(html, /<span class="tag ok">Enabled<\/span>/);
  assert.match(html, /role="progressbar" aria-labelledby="ai-meter-l" aria-valuemin="0" aria-valuemax="100" aria-valuenow="25" aria-valuetext="25 of 100 calls used today"/);
  assert.match(html, /style="width:25%"/);
  assert.match(html, /25 of 100 calls/);
  assert.match(html, /sends pasted notice text or pursuit details to Anthropic or OpenRouter\./);
  const off = run("#/settings/ai", { usage: { enabled: false, model: "m", dailyCap: 0, today: { calls: 0, inputTokens: 0, outputTokens: 0 }, last30: { calls: 0, approxCostUsd: 0 } } });
  await off.view.render(off.el);
  const h2 = off.boxes["#ai-usage"].innerHTML;
  assert.match(h2, /<span class="tag neutral">Off<\/span>/);
  assert.match(h2, /aria-valuemax="0" aria-valuenow="0"/);
  assert.match(h2, /style="width:0%"/);
  const full = run("#/settings/ai", { usage: { enabled: true, model: "m", dailyCap: 10, today: { calls: 14, inputTokens: 0, outputTokens: 0 }, last30: { calls: 0, approxCostUsd: 0 } } });
  await full.view.render(full.el);
  assert.match(full.boxes["#ai-usage"].innerHTML, /aria-valuenow="10"[\s\S]*style="width:100%"/);
});

test("the About and privacy text keeps the same Anthropic sentence the AI card shows", () => {
  // FOR-28 G2: the sentence moved from the footer into the About and privacy template ("{{APP_NAME}} makes no ...").
  const about = /<template id="about-privacy-tpl">([\s\S]*?)<\/template>/.exec(read("index.html"))?.[1] ?? "";
  const sentence = /const AI_NOTE = "([^"]+)"/.exec(client)?.[1] ?? "";
  assert.ok(sentence.length > 40);
  assert.ok(about.toLowerCase().includes(sentence.toLowerCase()), "same wording");
});

test("the old jump buttons and side menu are gone and the tab styles exist", () => {
  assert.doesNotMatch(client, /data-jump|class="subnav"|set-layout|set-menu/);
  assert.doesNotMatch(css, /\.set-layout|\.set-menu/);
  assert.match(css, /\.set-tabs ul \{[^}]*display: flex; flex-wrap: wrap/);
  assert.match(css, /\.set-tabs a\[aria-current="page"\]::after \{[^}]*var\(--orange\)/);
  assert.doesNotMatch(css, /\.set-tabs[^{]*\{[^}]*overflow/, "the tab row wraps, so it never clips a tab or its focus ring");
  assert.match(css, /@media \(max-width: 560px\) \{\s*\.set-tabs \{[^}]*\}\s*\.set-tabs ul \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.set-help \{[^}]*max-width: 68ch/);
  assert.match(css, /\.perm-table th\[scope="row"\] \{[^}]*position: sticky; left: 0/);
});

test("the profile section lays its fields out in two columns", () => {
  assert.match(client, /const SETTINGS_PROFILE_ORDER = \(\) => \["naicsText", "vehiclesText", "setAsides"\]/);
  assert.match(client, /class="form-grid set-profile-grid"/);
  assert.match(css, /\.form-grid \{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
});
