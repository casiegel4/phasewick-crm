import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN, login, setup } from "./helpers.js";
import { DEFAULT_APP_NAME, loadConfig } from "../src/config.js";
import { serveOverHttp } from "./node-server.js";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app");
const BRAND = path.join(APP_ROOT, "public", "brand");
const pngSize = (file: string) => {
  const b = fs.readFileSync(path.join(BRAND, file));
  assert.equal(b.toString("latin1", 1, 4), "PNG", `${file} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

test("default product name is Phasewick and APP_NAME still overrides it", () => {
  assert.equal(DEFAULT_APP_NAME, "Phasewick");
  assert.equal(loadConfig({}).appName, "Phasewick");
  assert.equal(loadConfig({ APP_NAME: "  Acme Pipeline " }).appName, "Acme Pipeline");
});

test("PUBLIC_URL keeps only an http(s) origin", () => {
  assert.equal(loadConfig({}).publicUrl, "");
  assert.equal(loadConfig({ PUBLIC_URL: "https://crm.example.com/some/path/" }).publicUrl, "https://crm.example.com");
  assert.equal(loadConfig({ PUBLIC_URL: "javascript:alert(1)" }).publicUrl, "");
  assert.equal(loadConfig({ PUBLIC_URL: "not a url" }).publicUrl, "");
});

test("sign-in page and brand files load without a session, but raw page templates never do", async () => {
  const { app } = await setup();
  const get = (url: string) => app.inject({ method: "GET", url });

  const page = await get("/login");
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /<img class="auth-mark" src="\/brand\/phasewick-mark\.svg\?v=[0-9a-f]{12}" alt=""/);
  assert.match(page.body, /<link rel="icon" href="\/brand\/favicon\.svg\?v=[0-9a-f]{12}" type="image\/svg\+xml">/);
  assert.match(page.body, /<link rel="apple-touch-icon" href="\/brand\/apple-touch-icon\.png\?v=[0-9a-f]{12}">/);
  assert.match(page.body, /<meta property="og:image" content="\/brand\/og-card\.png">/);
  assert.match(page.body, /<meta property="og:title" content="Phasewick">/);
  assert.match(page.body, /Your next follow-up, first\./);
  assert.ok(!/>IQ</.test(page.body), "old IQ text tile is gone");
  assert.equal((await get("/logout")).statusCode, 200);

  const files: [string, RegExp][] = [
    ["/brand/phasewick-mark.svg", /^image\/svg\+xml/], ["/brand/phasewick-logo.svg", /^image\/svg\+xml/],
    ["/brand/phasewick-logo-dark.svg", /^image\/svg\+xml/], ["/brand/favicon.svg", /^image\/svg\+xml/],
    ["/brand/favicon-32.png", /^image\/png/], ["/brand/apple-touch-icon.png", /^image\/png/],
    ["/brand/icon-512.png", /^image\/png/], ["/brand/og-card.png", /^image\/png/],
    ["/brand/brand-sheet.html", /^text\/html/], ["/favicon.ico", /^image\/(x-icon|vnd\.microsoft\.icon)/],
    ["/styles.css", /^text\/css/], ["/login.js", /javascript/]
  ];
  for (const [url, type] of files) {
    const res = await get(url);
    assert.equal(res.statusCode, 200, `GET ${url}`);
    assert.match(String(res.headers["content-type"]), type, `content-type of ${url}`);
  }

  // Templated pages are only served rendered, never raw, including through /brand/. inject() resolves dot segments,
  // so the traversal paths go over a real socket, unnormalized, the way a client like curl --path-as-is sends them.
  // The test server hands the raw path to the app unchanged (workerd would normalize it first, which is stricter).
  for (const url of ["/login.html", "/index.html", "/logout.html"]) assert.equal((await get(url)).statusCode, 404, `GET ${url}`);
  const server = await serveOverHttp(app);
  const { port } = server.address() as AddressInfo;
  const rawStatus = (p: string) => new Promise<number>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: p }, res => { res.resume(); resolve(res.statusCode!); }).on("error", reject);
  });
  try {
    for (const p of ["/brand/../login.html", "/brand/%2E%2E/index.html", "/brand/..%2Flogout.html"]) assert.equal(await rawStatus(p), 404, `raw GET ${p}`);
    assert.equal(await rawStatus("/brand/brand-sheet.html"), 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

});

test("everything except the sign-in page and static files needs a session", async () => {
  const { app } = await setup();
  const home = await app.inject({ method: "GET", url: "/" });
  assert.equal(home.statusCode, 302);
  assert.equal(home.headers.location, "/login");
  for (const url of ["/api/bootstrap", "/api/partners", "/api/whats-new", "/api/auth/me"]) {
    assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, `GET ${url}`);
  }

  const signedIn = (await (await login(app, ADMIN)).get("/")).body;
  assert.equal((signedIn.match(/<img class="logo" src="\/brand\/phasewick-mark\.svg\?v=[0-9a-f]{12}" alt=""/g) || []).length, 1, "top bar logo");
  assert.match(signedIn, /<link rel="apple-touch-icon" href="\/brand\/apple-touch-icon\.png\?v=[0-9a-f]{12}">/);
});

test("og:image becomes absolute when PUBLIC_URL is set", async () => {
  const { app } = await setup({ publicUrl: "https://crm.example.com" });
  const page = (await app.inject({ method: "GET", url: "/login" })).body;
  assert.match(page, /<meta property="og:image" content="https:\/\/crm\.example\.com\/brand\/og-card\.png">/);
});

test("brand PNGs exist at their documented sizes", () => {
  assert.deepEqual(pngSize("favicon-32.png"), [32, 32]);
  assert.deepEqual(pngSize("apple-touch-icon.png"), [180, 180]);
  assert.deepEqual(pngSize("icon-512.png"), [512, 512]);
  assert.deepEqual(pngSize("og-card.png"), [1200, 630]);
});
