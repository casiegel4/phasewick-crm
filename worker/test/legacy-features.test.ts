// LEGACY_FEATURES infra + R1/R2/R3 tokens through the Worker HTTP layer. Twin of app/test/legacy-features.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig, legacyList, legacyOn, LEGACY_TOKENS } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import { ASSETS } from "../src/generated/assets.js";
import { ADMIN, login, setup } from "./helpers.js";

const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(PUBLIC + f, "utf8");
const asset = (f: string) => ASSETS["/" + f]?.text || "";


test("Worker legacyList / legacyOn / loadConfig", () => {
  assert.deepEqual(legacyList(""), []);
  assert.deepEqual(legacyList("Nav-Pin, value-label"), ["nav-pin", "value-label"]);
  assert.deepEqual(legacyList("all"), [...LEGACY_TOKENS]);
  assert.ok(legacyOn("all", "settings-tabs"));
  assert.ok(legacyOn("all", "list-inline"));
  assert.ok(legacyOn("all", "client-tabs"));
  assert.deepEqual(legacyList("nav-pin,future-token"), ["nav-pin"]);
  assert.deepEqual(legacyList("future-token,foo"), []);
  assert.deepEqual(legacyList("x legacy-nav-pin"), []);
  assert.deepEqual(legacyList('"><img onerror>'), []);
  assert.deepEqual(loadConfig({}).legacyFeatures, []);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: "nav-pin" }).legacyFeatures, ["nav-pin"]);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: "chat-topbar,chat-copy" }).legacyFeatures, ["chat-copy"]);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: "list-inline,fu-tiles" }).legacyFeatures, ["list-inline", "fu-tiles"]);
  assert.deepEqual(loadConfig({ LEGACY_FEATURES: '"><img onerror>,foo' }).legacyFeatures, []);
});

test("Worker (a) unset: bootstrap has no legacy; page has no legacy markers; main strings", async () => {
  const { app } = await setup();
  const boot = (await (await login(app, ADMIN)).get("/api/bootstrap")).json();
  assert.equal("legacy" in boot, false);
  const page = renderPage("index.html", { appName: "Phasewick", demoMode: false, publicUrl: "" });
  assert.doesNotMatch(page, /data-legacy=/);
  assert.doesNotMatch(page, /legacy-nav-pin/);
  assert.doesNotMatch(page, /legacy-list-inline/);
  assert.match(page, /About and privacy/);
  assert.doesNotMatch(page, /cobrand-chip|cobrand-dash-chip/);
  assert.doesNotMatch(page, /Save search/);
  assert.doesNotMatch(page, /\$1 placeholder/);
  assert.doesNotMatch(page, /Fictional data only in Phase 1\./);
  assert.match(asset("core.js") || read("core.js"), /App\.legacy\s*=/);
  assert.match(read("client.js"), /PURSUIT_STEPS/);
  assert.match(read("followups.js"), /fu-preset/);
  assert.match(read("clients.js"), /CLIENT_TABS_MAIN/);
  assert.match(read("search.js"), /Records and activity you can see/);
});

test("Worker (b) all tokens: bootstrap.legacy + body markers + source gates", async () => {
  const { app } = await setup({ legacyFeatures: [...LEGACY_TOKENS] });
  const boot = (await (await login(app, ADMIN)).get("/api/bootstrap")).json();
  for (const t of LEGACY_TOKENS) assert.ok(boot.legacy.includes(t), t);
  const page = renderPage("index.html", {
    appName: "Phasewick", demoMode: false, publicUrl: "",
    legacyFeatures: [...LEGACY_TOKENS]
  });
  assert.match(page, /data-legacy="/);
  assert.match(page, /legacy-inline-privacy/);
  assert.match(page, /legacy-chat-copy/);
  assert.match(page, /legacy-list-inline/);
  assert.match(page, /legacy-client-tabs/);
  assert.match(page, /legacy-fu-tiles/);
  assert.match(page, /legacy-pursuit-single-form/);
  assert.match(page, /legacy-search-blurb/);
  assert.match(page, /Makes no outside calls unless an Admin enables AI help/);
  assert.match(read("client.js"), /A\.legacy\("nav-pin"\)/);
  assert.match(read("client.js"), /A\.legacy\("list-inline"\)/);
  assert.match(read("client.js"), /A\.legacy\("pursuit-single-form"\)/);
  assert.match(read("respond.js"), /A\.legacy\("respond-legacy"\)/);
  assert.match(read("respond.js"), /A\.legacy\("list-inline"\)/);
  assert.match(read("followups.js"), /A\.legacy\("fu-tiles"\)/);
  assert.match(read("clients.js"), /A\.legacy\("client-tabs"\)/);
  assert.match(read("search.js"), /A\.legacy\("search-blurb"\)/);
  assert.match(read("saved-searches.js"), /A\.legacy\("saved-search-label"\)/);
  assert.match(read("styles.css"), /legacy-list-inline/);
});


test("Worker all 15 tokens: each flips only its own markers", () => {
  assert.equal(LEGACY_TOKENS.length, 15);
  for (const tok of LEGACY_TOKENS) {
    const page = renderPage("index.html", {
      appName: "Phasewick", demoMode: true, publicUrl: "",
      legacyFeatures: [tok]
    });
    assert.match(page, new RegExp(`data-legacy="${tok}"`));
    assert.match(page, new RegExp(`\\blegacy-${tok}\\b`));
    for (const other of LEGACY_TOKENS) {
      if (other === tok) continue;
      assert.doesNotMatch(page, new RegExp(`\\blegacy-${other}\\b`));
    }
  }
});

test("Worker dirty LEGACY_FEATURES: injection / space / spoof / unknowns dropped", async () => {
  assert.deepEqual(legacyList("x legacy-nav-pin,nav-pin"), ["nav-pin"]);
  assert.deepEqual(legacyList("legacy-nav-pin"), []);
  const { app } = await setup({
    legacyFeatures: loadConfig({ LEGACY_FEATURES: '"><img onerror>,x legacy-nav-pin,legacy-nav-pin,foo' }).legacyFeatures
  });
  const a = await login(app, ADMIN);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal("legacy" in boot, false);
  const page = renderPage("index.html", {
    appName: "Phasewick", demoMode: false, publicUrl: "",
    legacyFeatures: ['"><img onerror>', "x legacy-nav-pin", "legacy-nav-pin", "foo"]
  });
  assert.doesNotMatch(page, /data-legacy=/);
  assert.doesNotMatch(page, /\blegacy-nav-pin\b/);
  assert.doesNotMatch(page, /onerror/i);
  assert.doesNotMatch(page, /"><img/);
  const served = await a.get("/");
  assert.doesNotMatch(served.body, /data-legacy=/);
  assert.doesNotMatch(served.body, /onerror/i);
  assert.doesNotMatch(served.body, /"><img/);
  assert.doesNotMatch(served.body, /\blegacy-nav-pin\b/);
});
