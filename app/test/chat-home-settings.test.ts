// Chat Home (CHAT_HOME_ENABLED) R1 hardening: Settings stays a working route (server + client) while only its rail
// item is hidden; the account popover reaches Settings / Account security / Sign out; theme guard
// against core.js applyTheme; "/" search, Escape layering and Ask AI entry points still wired.
// Mirrored (server part) in worker/test/chat-home-settings.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { ADMIN, addUser, login, setup } from "./helpers.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

// ---------- server: the routes behind the Settings page behave exactly the same with the flag on ----------

test("Settings data routes (/api/users, /api/settings/agreements) work for Admins and stay denied for Editors, flag on and off alike", async () => {
  const seen: Record<string, unknown> = {};
  for (const chatHomeEnabled of [false, true]) {
    const { app, db } = await setup({ chatHomeEnabled });
    const admin = await login(app, ADMIN);
    const me = (await admin.get("/api/auth/me")).json();
    assert.equal(me.capabilities.manageUsers, true, "A.can('manageUsers') source is unchanged");

    const users = await admin.get("/api/users");
    assert.equal(users.statusCode, 200, `flag ${chatHomeEnabled}`);
    const list = users.json();
    assert.ok(Array.isArray(list) && list.some((u: { email: string }) => u.email === ADMIN));

    const agr = await admin.get("/api/settings/agreements");
    assert.equal(agr.statusCode, 200, `flag ${chatHomeEnabled}`);

    await addUser(db, "settings-editor@example.com", "Editor");
    const editor = await login(app, "settings-editor@example.com");
    assert.equal((await editor.get("/api/users")).statusCode, 403, `flag ${chatHomeEnabled}`);

    seen[String(chatHomeEnabled)] = { emails: list.map((u: { email: string }) => u.email).sort(), agreements: agr.json() };
  }
  assert.deepEqual(seen.true, seen.false, "same Settings data with Chat Home on");
});

test("the SPA still serves #/settings: index.html is the same page for every hash route, flag on", async () => {
  const { app } = await setup({ chatHomeEnabled: true });
  const admin = await login(app, ADMIN);
  const home = await admin.get("/");
  assert.equal(home.statusCode, 200);
  assert.match(home.body as string, /<script src="\/client\.js\?v=[0-9a-f]+"><\/script>/);
});

// ---------- client: Settings route kept, only the rail item hidden, reachable from the account menu ----------

test("client.js keeps A.views.settings, the Admin > Settings nav entry and the users→settings alias (untouched by Chat Home)", () => {
  const client = read("client.js");
  assert.match(client, /A\.views\.settings = \{/);
  assert.match(client, /\["Admin", \[\["settings", "Settings", "sliders", "manageUsers"\]\]\]/);
  assert.match(client, /ROUTE_ALIASES = \{ users: "settings" \}/);
  const ch = read("chat-home.js");
  assert.doesNotMatch(ch, /A\.views\.settings\s*=/, "chat-home.js never replaces the Settings view");
  assert.doesNotMatch(ch, /ROUTE_ALIASES/);
});

test("account popover links #/settings with the same visibility rule as the rail (manageUsers capability), plus Account security, Theme, Sign out", () => {
  const ch = read("chat-home.js");
  assert.match(ch, /<a class="ch-menu-item" href="#\/settings" id="ch-settings-link" hidden>Settings<\/a>/);
  assert.match(ch, /canOpenSettings = \(\) => !!\(A\.can && A\.can\("manageUsers"\)\)/);
  assert.match(ch, /els\.settingsLink\.hidden = !canOpenSettings\(\)/);
  assert.doesNotMatch(ch, /A\.perms && A\.perms\.manageUsers/, "manageUsers is a capability (A.caps), not A.perms");
  assert.match(ch, /href="#\/account">Account security</);
  assert.doesNotMatch(ch, /customize-nav/);
  assert.match(ch, /data-action="logout"/);
  assert.match(ch, /data-theme-pref="light"[\s\S]*data-theme-pref="dark"[\s\S]*data-theme-pref="system"/);
  // The "Customize menu" action is gone from this copy.
  assert.doesNotMatch(read("client.js"), /actions\["customize-nav"\]/);
  // ARIA: the popover is a dialog (it holds a progressbar and a radiogroup), so its items are not role="menuitem".
  const menuMarkup = ch.slice(ch.indexOf('id="ch-account-menu"'), ch.indexOf("const railFoot"));
  assert.ok(menuMarkup.length > 100);
  assert.doesNotMatch(menuMarkup, /role="menuitem"/);
  assert.match(menuMarkup, /role="dialog"/);
});

test("CSS hides only the Settings rail link (and an emptied Admin group); no Chat Home stylesheet hides the Settings page, Ask AI drawer or record Ask AI buttons", () => {
  const css = read("chat-home.css");
  assert.match(css, /body\.chat-shell:not\(\.legacy-settings-nav\) #nav a\[href="#\/settings"\] \{ display: none !important; \}/);
  for (const f of ["chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css"]) {
    const sheet = read(f);
    assert.doesNotMatch(sheet, /(?:\.set-tabs|\.set-panel|#ch-settings-link|\.ai-drawer|ask-ai-record|\.rec-act)[^{}]*\{[^}]*display:\s*none/, f);
  }
  // Record pages still render the Ask AI action that opens the drawer.
  const ai = read("ai-assistant.js");
  assert.match(ai, /data-action="ask-ai-record"/);
  assert.match(ai, /closest\('\[data-action="ask-ai"\], \[data-action="ask-ai-record"\]'\)/);
});

test("keyboard + layering: Escape closes the account popover first (capture phase), arrow keys move inside it, '/' reveals hidden search, navigation closes popover/drawer", () => {
  const ch = read("chat-home.js");
  assert.match(ch, /e\.key === "Escape" && els\.accountMenu && !els\.accountMenu\.hidden\) \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*closeAccountMenu\(true\);\s*\}\s*\}, true\);/);
  assert.match(ch, /e\.key === "ArrowDown" \|\| e\.key === "ArrowUp"/);
  assert.match(ch, /if \(!searchVisible\(\)\) revealSearch\(\);/);
  assert.match(ch, /window\.addEventListener\("hashchange", \(\) => \{ closeAccountMenu\(false\); closeMobileDrawer\(\); \}\)/);
  // search.js's own "/" listener and results dropdown are untouched; Chat Home only reparents #top-search.
  const search = read("search.js");
  assert.match(search, /if \(e\.key !== "\/" \|\| e\.metaKey/);
  assert.match(ch, /searchRow\.appendChild\(topSearch\)/);
  // Collapsed rail gets an icon-only Search, shown only there (never on mobile).
  const css = read("chat-home.css");
  assert.match(ch, /id = "ch-search-btn"/);
  assert.match(css, /body\.chat-shell \.ch-search-btn \{\s*display: none;/);
  assert.match(css, /body\.chat-shell #shell\.ch-collapsed \.ch-search-btn \{ display: flex; \}/);
});

test("chat UX: first answer from the home composer shows typing dots and is revealed once; re-opening a chat never re-animates; source URLs are restricted", () => {
  const ch = read("chat-home.js");
  assert.match(ch, /function pendingThreadView\(el, question\)/);
  assert.match(ch, /thread\.appendChild\(typingBubble\(\)\)/);
  assert.match(ch, /pendingReveal\.add\(res\.chat\.id\)/);
  // Reveal once on first open; skipped when a draft job is about to drive progress text in the same bubble.
  assert.match(ch, /pendingReveal\.delete\(id\)/);
  assert.match(ch, /renderThreadRevealLast\(thread, cached\.messages, threadOpts\)/);
  assert.match(ch, /pendingDraftPoll && pendingDraftPoll\.chatId === id/);
  // A late answer never yanks the user off a page they opened meanwhile.
  assert.match(ch, /if \(!pending \|\| pending\.isConnected\)/);
  assert.match(ch, /if \(!bodyEl\.isConnected\) return;/);
  assert.match(ch, /role", "status"/);
  // Source chip allowlist: #/ routes, absolute http(s), and only the strict same-origin client file download route.
  assert.match(ch, /const url = \/\^#\\\/\/\.test\(raw\) \? raw\s*: \/\^https\?:/);
  assert.match(ch, /: \/\^\\\/api\\\/client-files\\\/\[A-Za-z0-9_-\]\+\\\/download\(\\\?\[A-Za-z0-9_=&\.%-\]\*\)\?\$\/\.test\(raw\) \? raw\s*: "#";/);
});

// ---------- theme: early, default dark, and core.js applyTheme can no longer flip it ----------

function runTheme(store: Record<string, string>, osDark: boolean) {
  const observers: Array<() => void> = [];
  const dataset: Record<string, string> = { theme: "light" }; // what theme.js might have set from iqsig-crm-prefs
  const listeners: Record<string, (e: { key: string }) => void> = {};
  const ctx: Record<string, unknown> = {
    window: { addEventListener: (t: string, fn: (e: { key: string }) => void) => { listeners[t] = fn; } },
    document: { documentElement: { dataset } },
    localStorage: { getItem: (k: string) => (k in store ? store[k] : null), setItem: (k: string, v: string) => { store[k] = v; } },
    matchMedia: () => ({ matches: osDark, addEventListener() {}, addListener() {} }),
    MutationObserver: class { cb: () => void; constructor(cb: () => void) { this.cb = cb; } observe() { observers.push(this.cb); } }
  };
  vm.runInNewContext(read("chat-home-theme.js"), ctx);
  const flush = () => observers.forEach(cb => cb()); // stands in for the microtask checkpoint before paint
  return { dataset, flush, listeners, BD: (ctx.window as { BDTheme: { set(p: string): string; get(): string } }).BDTheme };
}

test("chat-home-theme.js: default dark before paint, and any later data-theme write (core.js applyTheme) is reverted to the BDTheme pref", () => {
  const store: Record<string, string> = {};
  const t = runTheme(store, false);
  assert.equal(t.dataset.theme, "dark", "default is dark even when the OS is light");
  // client.js → core.js App.applyTheme() writes the legacy pref / OS theme:
  t.dataset.theme = "light";
  t.flush();
  assert.equal(t.dataset.theme, "dark");
  // A real user choice through BDTheme sticks.
  t.BD.set("light");
  t.flush();
  assert.equal(t.dataset.theme, "light");
  assert.equal(store["bd-theme-pref"], "light");
  t.dataset.theme = "dark";
  t.flush();
  assert.equal(t.dataset.theme, "light");
  // Another tab picks System (OS light here).
  store["bd-theme-pref"] = "system";
  t.listeners.storage({ key: "bd-theme-pref" });
  assert.equal(t.dataset.theme, "light");
});

test("chat-home-theme.js: invalid stored values fall back to dark; System follows the OS", () => {
  assert.equal(runTheme({ "bd-theme-pref": "neon" }, false).dataset.theme, "dark");
  assert.equal(runTheme({ "bd-theme-pref": "system" }, true).dataset.theme, "dark");
  assert.equal(runTheme({ "bd-theme-pref": "system" }, false).dataset.theme, "light");
  assert.equal(runTheme({ "bd-theme-pref": "light" }, true).dataset.theme, "light");
});

test("chat-home.js theme: server pref is reconciled once after bootstrap, only when it differs (no flicker for the common case)", () => {
  const ch = read("chat-home.js");
  // R5: synced only after a successful GET; an in-flight GET never clobbers a fresh local pick (vm race test in
  // chat-home-delete.test.ts); same-value server prefs are never re-applied.
  assert.match(ch, /if \(!window\.BDTheme \|\| themeSynced \|\| themeSyncing\) return;/);
  assert.match(ch, /return serverTheme === localNow \? null : serverTheme;/);
  assert.match(ch, /A\.applyTheme = function \(\)/, "core.js applyTheme is neutralized under Chat Home");
});
