// The Owner menu, filters and names in the browser (public/core.js): accounts and older team list entries are one list, and
// both values that mean one person count as that person.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const core = fs.readFileSync(new URL("../public/core.js", import.meta.url), "utf8");
const from = core.indexOf("  App.member = "), to = core.indexOf("  App.ownerOpts = ");
const src = core.slice(from, core.indexOf("\n  };\n", to) + 6);
const app = (db: any, user = { id: 3, name: "Pat Example" }) => { const App: any = { db, user }; vm.runInNewContext(src, { App }); return App; };
const plain = (x: unknown) => JSON.parse(JSON.stringify(x));
const db = { team: [{ id: "PE", name: " pat example", role: "Lead" }, { id: "SL", name: "Sample Lead" }], assignees: [{ id: 3, name: "Pat Example" }, { id: 4, name: "Avery Sample" }], pastOwners: [{ id: "9", name: "Former Person" }] };

test("one entry per person, by name, with the stored value kept when editing", () => {
  const A = app(db);
  assert.deepEqual(plain(A.ownerOpts()), [{ value: "4", label: "Avery Sample" }, { value: "3", label: "Pat Example" }, { value: "SL", label: "Sample Lead" }]);
  assert.deepEqual(plain(A.ownerOpts("PE")).map((o: any) => o.value).sort(), ["4", "PE", "SL"]);
  assert.deepEqual(plain(A.ownerOpts("9")).find((o: any) => o.value === "9"), { value: "9", label: "Former Person" });
  assert.equal(A.ownerOpts("").length, 3);
});

test("a team entry counts as the account with its name, unless two accounts share that name", () => {
  const A = app(db);
  assert.deepEqual(["PE", "3", "SL", "9", "", null].map(x => A.ownerKey(x)), ["3", "3", "SL", "9", "", ""]);
  const twins = app({ ...db, assignees: [...db.assignees, { id: 5, name: "Pat Example" }] });
  assert.equal(twins.ownerKey("PE"), "PE");
});

test("names: an account, a team entry and a past owner all read as people", () => {
  const A = app(db);
  assert.deepEqual(["4", "SL", "9", ""].map(x => A.member(x).name), ["Avery Sample", "Sample Lead", "Former Person", "Unassigned"]);
});
