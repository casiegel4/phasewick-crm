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


test("GET /manual CSP matches GET /", async () => {
  const { app } = await setup();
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

  const { app } = await setup({ appName: "Phasewick" });
  const html = (await (await login(app, ADMIN)).get("/manual")).body;
  assert.match(html, /<nav class="manual-nav-desktop"/);
  const page = renderManualPage(readManualFromDisk("phasewick"), { appName: "Phasewick" });
  assert.match(page, /\.manual-body \{ grid-column: 2; \}/);
});