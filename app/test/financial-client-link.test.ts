// "View in Financials" from a client page (FINANCIALS_BY_CLIENT_ENABLED): the link's route name, that ?clientId= really
// presets the existing per-client filter (st.clientId), and that the view renders exactly as before when no param is given.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const clientJs = read("client.js");
const clientsJs = read("clients.js");

test("View in Financials link uses the real #/financial route (singular) with ?clientId=, matching A.views.financial", () => {
  assert.match(
    clientsJs,
    /href="#\/financial\?clientId=\$\{esc\(encodeURIComponent\(client\.id\)\)\}"/,
    "clients.js links to #/financial?clientId=<id>, not a plural or renamed route"
  );
  assert.match(clientJs, /^\s*A\.views\.financial = \{/m, "client.js registers the view under the 'financial' key");
  // Guarded behind the same flag the client page checks before showing the link.
  assert.match(clientsJs, /A\.db && A\.db\.financialsByClient \? `<a class="btn ghost" href="#\/financial\?clientId=/);
});

// Pure helpers extracted from the real "financial" block of client.js (same slice-and-eval pattern as record-pages.test.ts),
// run against a fake location/history so the hash <-> state round trip is exercised without loading the whole file.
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

test("readFinHashClient: #/financial?clientId=<id> resolves to that client's id when it is one the caller can see", () => {
  const run = (hash: string) => {
    const h = loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]);
    h.location.hash = hash;
    return h.fns.readFinHashClient();
  };
  assert.equal(run("#/financial?clientId=7"), "7");
  assert.equal(loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]).fns.finClientLabel("7"), "Acme Defense");
  assert.equal(run("#/financial?clientId=unassigned"), "unassigned");
  assert.equal(run("#/financial?clientId=999"), "", "an id the caller cannot see (or that does not exist) clears, never leaks a stale filter");
  assert.equal(run("#/financial?clientId="), "");
});

test("readFinHashClient: no ?clientId= param at all returns null, so the view keeps whatever filter state it already had (unchanged default)", () => {
  const { fns, location } = loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]);
  location.hash = "#/financial";
  assert.equal(fns.readFinHashClient(), null);
  location.hash = "#/financial?period=fy";
  assert.equal(fns.readFinHashClient(), null, "a query string without clientId also leaves the filter alone");
});

test("writeFinHashClient round-trips with readFinHashClient and clears the query string for no client (exact #/financial, no trailing '?')", () => {
  const { fns, location } = loadFinHashHelpers([{ id: 7, name: "Acme Defense" }]);
  fns.writeFinHashClient("7");
  assert.equal(location.hash, "#/financial?clientId=7");
  assert.equal(fns.readFinHashClient(), "7");
  fns.writeFinHashClient("");
  assert.equal(location.hash, "#/financial", "clearing the client goes back to the bare route, not '#/financial?clientId='");
});

test("render() only overwrites the per-client filter when the hash actually carries ?clientId=, and the default heading is unchanged", () => {
  // Regression guard on the exact wiring in A.views.financial.render: `hc` (from readFinHashClient) is applied only
  // when it is not null, so loading #/financial plain (no param) never resets or touches st.clientId.
  assert.match(clientJs, /if \(hc !== null\) st\.clientId = hc;/, "hc is applied only when a clientId param was present");
  // With no selected client the heading stays exactly "Financials" (not "Financials · ..."), same as before this feature existed.
  assert.match(clientJs, /const headingText = selectedLabel \? `Financials · \$\{selectedLabel\}` : "Financials";/);
});
