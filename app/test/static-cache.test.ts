import { test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, login, setup } from "./helpers.js";

const LONG = "public, max-age=31536000, immutable";

test("static caching: every versioned file a page or stylesheet links is immutable, and nothing else is", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });
  const cc = (r: any) => String(r.headers["cache-control"] ?? "");

  const pages = [await a.get("/"), await get("/login"), await get("/logout")];
  const links = new Set<string>();
  for (const p of pages) {
    assert.equal(cc(p), "no-store");
    for (const m of p.body.matchAll(/(?:href|src)="(\/[^"]+\.(?:css|js|svg|png|ico)[^"]*)"/g)) links.add(m[1]);
  }
  for (const css of [...links].filter(l => l.includes(".css"))) {
    for (const m of (await get(css)).body.matchAll(/url\("?(\/[^")]+)"?\)/g)) links.add(m[1]);
  }
  for (const kind of [/\.css\?/, /\.js\?/, /^\/brand\/.+\.svg\?/, /^\/brand\/.+\.png\?/, /^\/fonts\/.+\.woff2\?/]) {
    assert.ok([...links].some(l => kind.test(l)), `a page links ${kind}`);
  }
  for (const l of links) {
    const r = await get(l);
    assert.equal(r.statusCode, 200, l);
    assert.equal(cc(r), LONG, `${l}: its ?v= must match the file (for a font or image in a stylesheet, update ?v=)`);
    assert.equal(r.headers["set-cookie"], undefined, l);
    const again = await get(l, { "if-none-match": String(r.headers.etag) });
    assert.equal(again.statusCode, 304);
    assert.equal(cc(again), LONG);
    // No version, or one from another deploy: revalidate.
    assert.equal(cc(await get(l.split("?")[0])), "no-cache", l);
    assert.equal(cc(await get(l.replace(/v=.+/, "v=000000000000"))), "no-cache", l);
  }

  const v = /v=(\w+)/.exec([...links][0])![1];
  for (const u of ["/api/bootstrap", "/api/auth/me", "/api/nope"]) {
    assert.equal(cc(await a.get(`${u}?v=${v}`)), "no-store", u);
    assert.equal(cc(await get(`${u}?v=${v}`)), "no-store", `${u} signed out`);
  }
  for (const u of ["/", "/login", "/logout", "/nope.js", "/index.html", "/brand/brand-sheet.html"]) {
    assert.doesNotMatch(cc(await get(`${u}?v=${v}`)), /immutable|max-age/, u);
  }
});
