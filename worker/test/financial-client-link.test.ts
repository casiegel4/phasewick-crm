// "View in Financials" from a client page (FINANCIALS_BY_CLIENT_ENABLED): the link's route name, that ?clientId= really
// presets the existing per-client filter (st.clientId), and that the view renders exactly as before when no param is given.
// Mirrors app/test/financial-client-link.test.ts, also checking the files are bundled into the worker ASSETS.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const clientJs = read("client.js");
const clientsJs = read("clients.js");

test("Worker: client.js and clients.js are bundled, and the View in Financials link uses the real #/financial route (singular) with ?clientId=", () => {
  assert.ok(ASSETS["/client.js"] && ASSETS["/client.js"].text, "/client.js bundled in worker ASSETS");
  assert.ok(ASSETS["/clients.js"] && ASSETS["/clients.js"].text, "/clients.js bundled in worker ASSETS");
  assert.equal(ASSETS["/client.js"].text, clientJs);
  assert.equal(ASSETS["/clients.js"].text, clientsJs);
  assert.match(
    clientsJs,
    /href="#\/financial\?clientId=\$\{esc\(encodeURIComponent\(client\.id\)\)\}"/,
    "clients.js links to #/financial?clientId=<id>, not a plural or renamed route"
  );
  assert.match(clientJs, /^\s*A\.views\.financial = \{/m, "client.js registers the view under the 'financial' key");
  assert.match(clientsJs, /A\.db && A\.db\.financialsByClient \? `<a class="btn ghost" href="#\/financial\?clientId=/);
});

// Pure helpers extracted from the real "financial" block of client.js (same slice-and-eval pattern as the app test and
// app/test/record-pages.test.ts), run against a fake location/history so the hash <-> state round trip is exercised.
function loadFinHashHelpers(clients: Array<{ id: number | string; name: string }>) {
  const grab = (re: RegExp, what: string) => { const m = re.exec(clientJs); assert.ok(m, what); return m![0]; };
  const src = [
    grab(/^  const finClientLabel = [\s\S]*?\n  \};$/m, "finClientLabel"),
    grab(/^  const readFinHashClient = [\s\S]*?\n  \};$/m, "readFinHashClient"),
    grab(/^  const writeFinHashClient = [\s\S]*?\n  \};$/m, "writeFinHashClient"),
    "module.exports = { finClientLabel, readFinHashClient, writeFinHashClient };"
  ].join("\n");

  const location: any = { hash: "#/financial" };
  const history: any = { replaceState: (_s: unknown, _t: string, url: string) => { location.hash = url.replace(/^[^#]*/, ""); } };
  const A: any = { db: { financialsByClient: true, clients } };
  const moduleObj: any = { exports: {} };
  const ctx = vm.createContext({ module: moduleObj, A, location, history, URLSearchParams, String, Array });
  vm.runInContext(src, ctx, { filename: "financial-hash-helpers.js" });
  return { fns: moduleObj.exports as { finClientLabel: (cid: unknown) => string; readFinHashClient: () => string | null; writeFinHashClient: (cid: string) => void }, location };
}

test("Worker: readFinHashClient resolves ?clientId=<id>, 'unassigned', or clears an unknown id; null with no param leaves filter state unchanged", () => {
  const run = (hash: string) => {
    const h = loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]);
    h.location.hash = hash;
    return h.fns.readFinHashClient();
  };
  assert.equal(run("#/financial?clientId=7"), "7");
  assert.equal(loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]).fns.finClientLabel("7"), "Acme Defense");
  assert.equal(run("#/financial?clientId=unassigned"), "unassigned");
  assert.equal(run("#/financial?clientId=999"), "", "an id the caller cannot see (or that does not exist) clears, never leaks a stale filter");
  assert.equal(run("#/financial"), null, "no clientId param at all leaves the existing filter state untouched");

  const { fns, location } = loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]);
  fns.writeFinHashClient("7");
  assert.equal(location.hash, "#/financial?clientId=7");
  fns.writeFinHashClient("");
  assert.equal(location.hash, "#/financial", "clearing the client goes back to the bare route, not '#/financial?clientId='");
});

test("Worker: render() only overwrites the per-client filter when the hash carries ?clientId=, and the default heading is unchanged", () => {
  assert.match(clientJs, /if \(hc !== null\) st\.clientId = hc;/, "hc is applied only when a clientId param was present");
  assert.match(clientJs, /const headingText = selectedLabel \? `Financials · \$\{selectedLabel\}` : "Financials";/);
});
