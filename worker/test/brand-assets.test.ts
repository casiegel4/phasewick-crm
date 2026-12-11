// Phasewick brand assets served by the Worker: favicon, app-info, IBM Plex Sans fonts and the brand sheet.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setup } from "./helpers.js";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
const BRAND_DIR = path.join(APP_ROOT, "public", "brand");

test("/favicon.ico serves the Phasewick ICO file", async () => {
  const pwBytes = fs.readFileSync(path.join(BRAND_DIR, "favicon.ico"));
  const { app } = await setup();
  const res = await app.inject({ method: "GET", url: "/favicon.ico" });
  assert.equal(res.statusCode, 200);
  assert.equal(Buffer.compare(Buffer.from(res.rawPayload), pwBytes), 0);
});

test("GET /api/app-info returns appName and demoMode", async () => {
  const { app } = await setup();
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/app-info" })).json(), { appName: "Phasewick", demoMode: false });
});

test("IBM Plex Sans font files and the IQ Sig look sheet are served 200 unauthenticated with the right content-type", async () => {
  const { app } = await setup();
  for (const url of ["regular", "medium", "semibold", "bold", "italic"].map(w => `/fonts/ibm-plex-sans-${w}.woff2`)) {
    const res = await app.inject({ method: "GET", url });
    assert.equal(res.statusCode, 200, `GET ${url}`);
    assert.match(String(res.headers["content-type"]), /^font\/woff2/, `content-type of ${url}`);
    assert.equal(Buffer.from(res.rawPayload).subarray(0, 4).toString("latin1"), "wOF2", `${url} body is the font`);
  }
  const css = await app.inject({ method: "GET", url: "/iq-tokens.css" });
  assert.equal(css.statusCode, 200);
  assert.match(String(css.headers["content-type"]), /^text\/css/);
});
