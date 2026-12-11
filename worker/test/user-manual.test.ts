import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, login, setup } from "./helpers.js";
import { readManualFromDisk } from "../../app/src/manual-disk.js";
import { MANUAL_STYLES, renderManualPage } from "../../app/src/manual.js";
import { MANUAL } from "../src/generated/manual.js";

const PHASEWICK_ONLY = "IQ Sig business development team";

test("signed-out GET /manual redirects to /login; signed-out GET /manual/assets does not return image bytes", async () => {
  const { app } = await setup();
  const manual = await app.inject({ method: "GET", url: "/manual" });
  assert.equal(manual.statusCode, 302);
  assert.match(String(manual.headers.location), /\/login$/);
  const img = await app.inject({ method: "GET", url: "/manual/assets/01-login.png" });
  assert.notEqual(img.statusCode, 200);
  assert.notEqual(img.headers["content-type"], "image/png");
});

test("signed-in GET /manual on Phasewick returns the Phasewick guide", async () => {
  const { app } = await setup({ appName: "Phasewick" });
  const c = await login(app, ADMIN);
  const res = await c.get("/manual");
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.body, new RegExp(PHASEWICK_ONLY));
});

test("a manual built for another brand returns 404", async () => {
  const { app } = await setup({}, undefined, { loadManual: () => ({ ...readManualFromDisk("phasewick"), brand: "other" as any }) });
  const c = await login(app, ADMIN);
  assert.equal((await c.get("/manual")).statusCode, 404);
  assert.equal((await c.get("/manual/assets/01-login.png")).statusCode, 404);
});

test("GET /manual/assets serves a known image with image/png; unknown image 404", async () => {
  const { app } = await setup();
  const c = await login(app, ADMIN);
  const ok = await c.get("/manual/assets/01-login.png");
  assert.equal(ok.statusCode, 200);
  assert.match(ok.headers["content-type"], /^image\/png/);
  assert.ok(ok.rawPayload.length > 100);
  assert.equal((await c.get("/manual/assets/not-a-real-file.png")).statusCode, 404);
});

test("default generated MANUAL is Phasewick", () => {
  assert.equal(MANUAL.brand, "phasewick");
  assert.match(MANUAL.bodyHtml, new RegExp(PHASEWICK_ONLY));
});

const CHAT_HOME_SHEETS = ["chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css"] as const;
const BRAND_CSS = "chat-home-phasewick.css";

test("GET /manual with Chat Home on loads chat-home-theme.js and Chat Home styles in index order", async () => {
  const { app } = await setup({ chatHomeEnabled: true, appName: "Phasewick" });
  const c = await login(app, ADMIN);
  const res = await c.get("/manual");
  assert.equal(res.statusCode, 200);
  const html = res.body;
  assert.match(html, /<body class="chat-shell manual-page">/);
  assert.match(html, /<script src="\/theme\.js\?v=[0-9a-f]+"><\/script>\n {2}<script src="\/chat-home-theme\.js\?v=[0-9a-f]+"><\/script>/);
  let pos = html.indexOf("/styles.css?");
  for (const f of CHAT_HOME_SHEETS) {
    const next = html.indexOf(`/${f}?`);
    assert.ok(pos < next, `${f} after prior sheets`);
    pos = next;
  }
  assert.match(html, /chat-home-pages\.css\?v=[0-9a-f]+">\n {2}<link rel="stylesheet" href="\/chat-home-phasewick\.css\?v=/);
  for (const f of [...CHAT_HOME_SHEETS, "chat-home-theme.js"]) assert.ok(html.includes(`/${f}?v=`), f);
  assert.ok(!html.includes("chat-home.js"), "manual does not load chat-home.js");
});

test("GET /manual CSP matches GET /", async () => {
  const { app } = await setup({ chatHomeEnabled: true });
  const c = await login(app, ADMIN);
  const home = await c.get("/");
  const manual = await c.get("/manual");
  assert.equal(manual.headers["content-security-policy"], home.headers["content-security-policy"]);
});

test("manual layout CSS: base nav hidden, desktop media query shows nav and pins body to wide grid track", async () => {
  const noneIdx = MANUAL_STYLES.indexOf(".manual-nav-desktop { display: none;");
  const mediaIdx = MANUAL_STYLES.indexOf("@media (min-width: 960px)");
  const blockIdx = MANUAL_STYLES.indexOf(".manual-nav-desktop { display: block; grid-column: 1;");
  const bodyTrackIdx = MANUAL_STYLES.indexOf(".manual-body { grid-column: 2; }");
  assert.ok(noneIdx >= 0 && mediaIdx > noneIdx, "display:none before desktop media query");
  assert.ok(blockIdx > mediaIdx, "display:block inside desktop media query, after display:none");
  assert.ok(bodyTrackIdx > mediaIdx, ".manual-body grid-column:2 in desktop media query");

  const { app } = await setup({ chatHomeEnabled: true, appName: "Phasewick" });
  const html = (await (await login(app, ADMIN)).get("/manual")).body;
  assert.match(html, /<nav class="manual-nav-desktop"/);
  const page = renderManualPage(readManualFromDisk("phasewick"), { appName: "Phasewick", chatHomeEnabled: true });
  assert.match(page, /\.manual-body \{ grid-column: 2; \}/);
});