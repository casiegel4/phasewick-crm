// LEGACY_FEATURES infra + R1/R2/R3 tokens. Fictional fixtures only. Twin: worker/test/legacy-features.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, loadConfig, legacyList, legacyOn, LEGACY_TOKENS } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import { ADMIN, login, setup } from "./helpers.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

const R2_TOKENS = ["chat-topbar", "chat-send", "chat-sources", "chat-bubbles", "chat-account-menu"] as const;
const R3_TOKENS = ["list-inline", "pursuit-single-form", "client-tabs", "fu-tiles", "search-blurb"] as const;

test("legacyList / legacyOn: empty, trim, lower-case, all expands, unknown dropped", () => {
  assert.deepEqual(legacyList(undefined), []);
  assert.deepEqual(legacyList(""), []);
  assert.deepEqual(legacyList("  Nav-Pin , value-label "), ["nav-pin", "value-label"]);
  assert.deepEqual(legacyList("all"), [...LEGACY_TOKENS]);
  assert.deepEqual(legacyList("all,nav-pin"), [...LEGACY_TOKENS]);
  assert.ok(legacyOn("nav-pin", "nav-pin"));
  assert.ok(legacyOn(["nav-pin"], "nav-pin"));
  assert.ok(!legacyOn("", "nav-pin"));
  assert.ok(legacyOn("all", "settings-tabs"));
  assert.ok(legacyOn("all", "chat-topbar"));
  assert.ok(legacyOn("all", "list-inline"));
  assert.ok(legacyOn("all", "client-tabs"));
  assert.deepEqual(legacyList("nav-pin,future-token"), ["nav-pin"]);
  assert.deepEqual(legacyList("future-token,foo"), []);
});

test("loadConfig: LEGACY_FEATURES unset => []; comma list parsed; dirty tokens dropped", () => {
  assert.deepEqual(loadConfig({}).legacyFeatures, []);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: "nav-pin, chat-copy" }).legacyFeatures, ["nav-pin", "chat-copy"]);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: "all" }).legacyFeatures, [...LEGACY_TOKENS]);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: '"><img onerror>,foo' }).legacyFeatures, []);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: "x legacy-nav-pin,nav-pin" }).legacyFeatures, ["nav-pin"]);
});

test("(a) unset: bootstrap has no legacy key; page HTML has no legacy markers; main strings present", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("legacy" in boot, false);

  const page = renderPage("index.html", { appName: "Phasewick", demoMode: false, publicUrl: "", chatHomeEnabled: true });
  assert.doesNotMatch(page, /data-legacy=/);
  assert.doesNotMatch(page, /legacy-nav-pin|class="[^"]*legacy-/);
  assert.match(page, /About and privacy/);
  assert.doesNotMatch(page, /Makes no outside calls unless an Admin enables AI help/);
  // #49 strings absent from default rendered HTML (JS source may still gate them).
  assert.doesNotMatch(page, /cobrand-chip|cobrand-dash-chip/);
  assert.doesNotMatch(page, /Chat Home answers from CRM data you can see/);
  assert.doesNotMatch(page, /Save search/);
  assert.doesNotMatch(page, /\$1 placeholder/);
  assert.doesNotMatch(page, /Fictional data only in Phase 1\./);

  assert.match(read("core.js"), /App\.legacy\s*=/);
  assert.match(read("chat-home.js"), /How can I help you today\?/);
  assert.match(read("saved-searches.js"), /Save view/);
  assert.match(read("index.html"), /About and privacy/);
  assert.doesNotMatch(read("index.html"), /id="rail-pin"/);

  // Default-off Chat Home visual pack keeps main chrome (hidden topbar, Daily usage, send-ready gate, sources pill).
  const chJs = read("chat-home.js");
  const chCss = read("chat-home.css");
  assert.match(chJs, /Daily usage/);
  assert.match(chJs, /Daily AI usage/);
  assert.match(chJs, /chatAccountMenuOn\(\)/);
  assert.match(chJs, /ch-send-ready/);
  assert.match(chJs, /ch-sources-toggle/);
  assert.match(chJs, /pendingThreadView/);
  assert.match(chJs, /if\s*\(\s*chatBubblesOn\(\)\s*\)/);
  assert.match(chCss, /:not\(\.legacy-chat-topbar\) \.topbar/);
  assert.match(chCss, /display:\s*none\s*!important/);
});

test("(b) all / each token: bootstrap.legacy lists tokens; body markers appear; behaviors flip", async () => {
  const { app } = await setup({ legacyFeatures: [...LEGACY_TOKENS], chatHomeEnabled: true });
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.ok(Array.isArray(boot.legacy));
  for (const t of LEGACY_TOKENS) assert.ok(boot.legacy.includes(t), t);

  const page = renderPage("index.html", {
    appName: "Phasewick", demoMode: false, publicUrl: "",
    legacyFeatures: [...LEGACY_TOKENS], chatHomeEnabled: true
  });
  assert.match(page, /data-legacy="/);
  assert.match(page, /legacy-nav-pin/);
  assert.match(page, /legacy-inline-privacy/);
  assert.match(page, /legacy-chat-topbar/);
  assert.match(page, /legacy-chat-bubbles/);
  assert.match(page, /Makes no outside calls unless an Admin enables AI help/);
  assert.doesNotMatch(page, /footer-about/);
  assert.match(page, /class="[^"]*chat-shell[^"]*legacy-/);

  // Source gates for each R1 token
  assert.match(read("client.js"), /A\.legacy\("nav-pin"\)/);
  assert.match(read("client.js"), /A\.legacy\("import-help"\)/);
  assert.match(read("client.js"), /A\.legacy\("value-label"\)/);
  assert.match(read("client.js"), /A\.legacy\("activity-defaults"\)/);
  assert.match(read("client.js"), /A\.legacy\("settings-tabs"\)/);
  assert.match(read("client.js"), /A\.legacy\("dash-customize"\)/);
  assert.match(read("chat-home.js"), /chatCopyOn|legacy\("chat-copy"\)/);
  assert.match(read("chat-home.css"), /legacy-settings-nav/);
  assert.match(read("respond.js"), /A\.legacy\("respond-legacy"\)/);
  assert.match(read("saved-searches.js"), /A\.legacy\("saved-search-label"\)/);
  assert.match(read("layout-dnd.js"), /A\.legacy\("dash-customize"\)/);
  assert.match(read("clients.js"), /A\.legacy\("value-label"\)/);

  // R3 list / client / pursuit gates
  for (const t of R3_TOKENS) assert.ok(LEGACY_TOKENS.includes(t), t);
  assert.match(read("client.js"), /A\.legacy\("list-inline"\)/);
  assert.match(read("client.js"), /A\.legacy\("pursuit-single-form"\)/);
  assert.match(read("client.js"), /listIoInlineBtns|Export Excel/);
  assert.match(read("client.js"), /PURSUIT_STEPS/);
  assert.match(read("respond.js"), /A\.legacy\("list-inline"\)/);
  assert.match(read("followups.js"), /A\.legacy\("list-inline"\)/);
  assert.match(read("followups.js"), /A\.legacy\("fu-tiles"\)/);
  assert.match(read("clients.js"), /A\.legacy\("client-tabs"\)/);
  assert.match(read("clients.js"), /CLIENT_TABS_LEGACY/);
  assert.match(read("clients.js"), /function renderClientDocuments/);
  assert.match(read("search.js"), /A\.legacy\("search-blurb"\)/);
  assert.match(read("search.js"), /Partners, contacts, pursuits and activity/);
  assert.match(read("styles.css"), /legacy-list-inline/);

  // Default-off: stepped create + preset tiles + main client tabs still present
  assert.match(read("client.js"), /steps:\s*\(rec \|\| singleForm\) \? undefined : PURSUIT_STEPS/);
  assert.match(read("followups.js"), /fu-preset/);
  assert.match(read("clients.js"), /CLIENT_TABS_MAIN/);
  assert.match(read("search.js"), /Records and activity you can see/);

  // R2 Chat Home visual pack gates
  const chJs = read("chat-home.js");
  const chCss = read("chat-home.css");
  const darkCss = read("chat-home-dark.css");
  for (const t of R2_TOKENS) {
    assert.match(chJs, new RegExp(`legacy\\("${t}"\\)`));
    assert.ok(LEGACY_TOKENS.includes(t), t);
  }
  assert.match(chJs, /chatTopbarOn/);
  assert.match(chJs, /if\s*\(\s*chatTopbarOn\(\)\s*\)\s*return/);
  assert.match(read("index.html"), /Search partners, contacts, pursuits/);
  assert.match(chJs, /chatSendOn/);
  assert.match(chJs, /chatSourcesOn/);
  assert.match(chJs, /ch-source-card/);
  assert.match(chJs, /ch-sources-label/);
  assert.match(chJs, /chatBubblesOn/);
  assert.match(chJs, /Daily AI usage/);
  assert.match(chJs, /chatAccountMenuOn/);
  // #49 account order: Account security before Settings before Sign out when legacy
  const menuIdx = chJs.indexOf("const menuItemsHtml = chatAccountMenuOn()");
  assert.ok(menuIdx > 0);
  const legacyBranch = chJs.slice(menuIdx, chJs.indexOf(":", menuIdx + 40));
  const sec = legacyBranch.indexOf('href="#/account"');
  const set = legacyBranch.indexOf('href="#/settings"');
  const out = legacyBranch.indexOf('data-action="logout"');
  assert.ok(sec >= 0 && set > sec && out > set, "legacy account menu order");

  assert.match(chCss, /legacy-chat-topbar/);
  assert.match(chCss, /legacy-chat-send/);
  assert.match(chCss, /legacy-chat-sources/);
  assert.match(chCss, /legacy-chat-bubbles/);
  assert.match(chCss, /\.ch-source-cards/);
  assert.match(darkCss, /legacy-chat-bubbles/);
  assert.match(darkCss, /#6cc3cd/);
});

test("single-token bootstrap only lists that token", async () => {
  const { app } = await setup({ legacyFeatures: ["nav-pin"] });
  const boot = (await (await login(app, ADMIN)).get("/api/bootstrap")).json();
  assert.deepEqual(boot.legacy, ["nav-pin"]);
  const page = renderPage("index.html", { appName: "Acme CRM", demoMode: false, publicUrl: "", legacyFeatures: ["nav-pin"] });
  assert.match(page, /data-legacy="nav-pin"/);
  assert.match(page, /legacy-nav-pin/);
  assert.doesNotMatch(page, /legacy-chat-copy/);
  assert.doesNotMatch(page, /legacy-chat-topbar/);
});

test("all 21 tokens: each flips only its own data-legacy / legacy-* class", () => {
  assert.equal(LEGACY_TOKENS.length, 21);
  for (const tok of LEGACY_TOKENS) {
    const page = renderPage("index.html", {
      appName: "Phasewick", demoMode: true, publicUrl: "",
      legacyFeatures: [tok], chatHomeEnabled: true
    });
    assert.match(page, new RegExp(`data-legacy="${tok}"`));
    assert.match(page, new RegExp(`\\blegacy-${tok}\\b`));
    for (const other of LEGACY_TOKENS) {
      if (other === tok) continue;
      assert.doesNotMatch(page, new RegExp(`\\blegacy-${other}\\b`));
      assert.doesNotMatch(page, new RegExp(`data-legacy="[^"]*\\b${other}\\b`));
    }
  }
});

test("dirty LEGACY_FEATURES: injection / space / spoof / unknowns never reach HTML or bootstrap", async () => {
  const dirty = [
    '"><img onerror>',
    "x legacy-nav-pin",
    "legacy-nav-pin",
    "future-token",
    "foo",
    `'><svg onload="alert(1)">`,
  ];
  for (const raw of dirty) {
    assert.deepEqual(legacyList(raw), []);
    assert.deepEqual(loadConfig({ LEGACY_FEATURES: raw }).legacyFeatures, []);
  }
  // Space-inside token alone and mixed with a real token
  assert.deepEqual(legacyList("x legacy-nav-pin"), []);
  assert.deepEqual(legacyList("nav-pin,x legacy-nav-pin"), ["nav-pin"]);
  assert.ok(!legacyOn("x legacy-nav-pin", "nav-pin"));
  assert.ok(!legacyOn("legacy-nav-pin", "nav-pin"));

  const { app } = await setup({
    legacyFeatures: legacyList(`"><img onerror>,x legacy-nav-pin,legacy-nav-pin,future-token,foo`),
    chatHomeEnabled: true
  });
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("legacy" in boot, false);

  for (const dirtyList of [
    ['"><img onerror>'],
    ["x legacy-nav-pin"],
    ["legacy-nav-pin"],
    ["future-token", "foo"],
    ['"><img onerror>', "x legacy-nav-pin", "nav-pin"],
  ] as string[][]) {
    const page = renderPage("index.html", {
      appName: "Phasewick", demoMode: false, publicUrl: "",
      legacyFeatures: dirtyList, chatHomeEnabled: true
    });
    assert.doesNotMatch(page, /onerror/i);
    assert.doesNotMatch(page, /"><img/);
    assert.doesNotMatch(page, /&quot;&gt;&lt;img/);
    // Spoofed / spaced tokens must not enable nav-pin or emit legacy-nav-pin unless nav-pin itself is present
    if (!dirtyList.includes("nav-pin")) {
      assert.doesNotMatch(page, /data-legacy=/);
      assert.doesNotMatch(page, /\blegacy-nav-pin\b/);
      assert.doesNotMatch(page, /class="[^"]*legacy-/);
    } else {
      assert.match(page, /data-legacy="nav-pin"/);
      assert.match(page, /\blegacy-nav-pin\b/);
      assert.doesNotMatch(page, /legacy-x /);
      assert.doesNotMatch(page, /onerror/i);
    }
  }

  // HTTP path: env-style dirty value via loadConfig-equivalent setup
  const { app: app2 } = await setup({ legacyFeatures: loadConfig({ LEGACY_FEATURES: '"><img onerror>,x legacy-nav-pin,foo' }).legacyFeatures });
  const boot2 = (await (await login(app2, ADMIN)).get("/api/bootstrap")).json();
  assert.equal("legacy" in boot2, false);
  const served = await (await login(app2, ADMIN)).get("/");
  assert.doesNotMatch(served.body, /onerror/i);
  assert.doesNotMatch(served.body, /"><img/);
  assert.doesNotMatch(served.body, /data-legacy=/);
  assert.doesNotMatch(served.body, /\blegacy-nav-pin\b/);
});


test("docs/legacy-features.md lists tokens, recommended iqsig value, Not done, and no-change notes", () => {
  const doc = fs.readFileSync(path.join(APP_ROOT, "..", "docs", "legacy-features.md"), "utf8");
  for (const t of LEGACY_TOKENS) assert.match(doc, new RegExp("`" + t + "`"));
  assert.match(doc, /Not done/);
  assert.match(doc, /D34/);
  assert.match(doc, /[Mm]arkdown/);
  assert.match(doc, /Recommended iqsig value/);
  assert.match(doc, /LEGACY_FEATURES=nav-pin,/);
  assert.match(doc, /No change needed/);
  assert.match(doc, /D44|D45|D46|D48|D49/);
});
