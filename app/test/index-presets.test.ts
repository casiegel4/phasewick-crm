import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const client = read("client.js");
const respond = read("respond.js");

// Pull `presets: [...]` out of a view's source by bracket matching, then evaluate it with stand-ins for the helpers it uses.
const bracket = (text: string, from: number) => {
  let depth = 0, i = from;
  for (; i < text.length; i++) { if (text[i] === "[") depth++; else if (text[i] === "]" && --depth === 0) break; }
  return text.slice(from, i + 1);
};
const fn = (text: string, name: string) => {
  const m = text.match(new RegExp(`const ${name} = .*`));
  assert.ok(m, `${name} defined`);
  return m[0];
};
const sandbox = (text: string, me: string) => {
  // mineOwner is closed over in respond.js presets (FOR-28 RB1); expose it for the vm eval.
  const ctx: any = { A: { PARTNER_TYPES: ["Prime", "Sub", "Mentor", "Consortium"], CONTACT_KINDS: ["Government", "Partner"] }, myTeamId: () => me, myOwnerId: () => me, mineOwner: me, out: {} };
  vm.createContext(ctx);
  vm.runInContext(`${fn(client, "presetState")}\n${fn(client, "activeTab")}`, ctx);
  return ctx;
};
const presetsOf = (text: string, page: string, me: string) => {
  const ctx = sandbox(text, me);
  const at = text.indexOf(`page: "${page}"`);
  assert.ok(at > 0, `${page} tabs defined`);
  const baseAt = text.indexOf("base:", at), presetAt = text.indexOf("presets:", at);
  const base = text.slice(baseAt + 5, text.indexOf("}", baseAt) + 1);
  ctx.src = `({ base: ${base}, presets: ${bracket(text, text.indexOf("[", presetAt))} })`;
  const o = vm.runInContext(src2(ctx), ctx);
  return { base: plain(o.base), presets: plain(o.presets), ctx };
};
const plain = (x: unknown) => JSON.parse(JSON.stringify(x));
const src2 = (ctx: any) => ctx.src;
const tabFor = (view: { base: any; presets: any[]; ctx: any }, st: Record<string, unknown>) => {
  view.ctx.o = { st, base: view.base, presets: view.presets };
  return vm.runInContext("activeTab(o)", view.ctx);
};

// Filter state each page already had before the tabs: tabs may only write these fields.
const stateFields: Record<string, string[]> = {
  pipeline: ["q", "owner", "agency", "role", "setAside", "closed"],
  partners: ["q", "type", "ta"],
  contacts: ["q", "kind", "owner"],
  respond: ["owner", "status", "hide"]
};
const sources: Record<string, string> = { pipeline: client, partners: client, contacts: client, respond: respond };

test("view tabs are presets over existing filter fields only, and never touch the search box", () => {
  for (const page of Object.keys(stateFields)) {
    const v = presetsOf(sources[page], page, "JM");
    assert.ok(v.presets.length >= 4, `${page} has tabs`);
    for (const k of Object.keys(v.base)) assert.ok(stateFields[page].includes(k), `${page} base field ${k} already existed`);
    for (const p of v.presets) for (const k of Object.keys(p.set || {})) {
      assert.ok(stateFields[page].includes(k), `${page}/${p.key} sets existing field ${k}`);
      assert.ok(k in v.base, `${page}/${p.key} field ${k} is reset by the base defaults`);
      assert.notEqual(k, "q");
    }
    assert.equal(new Set(v.presets.map((p: any) => p.key)).size, v.presets.length, `${page} tab keys are unique`);
  }
});

test("pipeline tabs: All open, Mine, Prime, Sub, Show closed", () => {
  const v = presetsOf(client, "pipeline", "JM");
  assert.deepEqual(v.presets.map((p: any) => p.key), ["all", "mine", "prime", "sub", "closed"]);
  assert.deepEqual(v.presets.map((p: any) => p.set), [{}, { owner: "JM" }, { role: "Prime" }, { role: "Sub" }, { closed: true }]);
  const open = { q: "", owner: "", agency: "", role: "", setAside: "", closed: false };
  assert.equal(tabFor(v, open), "all");
  assert.equal(tabFor(v, { ...open, q: "radar" }), "all", "search text does not change the tab");
  assert.equal(tabFor(v, { ...open, agency: "Fictional Agency" }), "all", "extra filters the tab does not own leave it selected");
  assert.equal(tabFor(v, { ...open, owner: "JM" }), "mine");
  assert.equal(tabFor(v, { ...open, role: "Sub" }), "sub");
  assert.equal(tabFor(v, { ...open, closed: true }), "closed");
  assert.equal(tabFor(v, { ...open, role: "Sub", owner: "JM" }), "", "a mix of presets selects no tab");
});

test("Mine is left out when the signed-in name matches no team member", () => {
  for (const page of ["pipeline", "contacts", "respond"]) {
    const without = presetsOf(sources[page], page, "");
    assert.ok(!without.presets.some((p: any) => p.key === "mine"), `${page} without a match`);
    assert.ok(presetsOf(sources[page], page, "AP").presets.some((p: any) => p.key === "mine"), `${page} with a match`);
  }
  assert.match(client, /const myTeamId = \(\) => .*lower\(t\.name\) === n/, "matched by name, like the rest of the app");
});

test("partners and contacts tabs follow their existing type filters", () => {
  const partners = presetsOf(client, "partners", "JM");
  assert.deepEqual(partners.presets.map((p: any) => p.key), ["all", "prime", "sub", "mentor", "consortium"]);
  assert.equal(tabFor(partners, { q: "", type: "Mentor", ta: "" }), "mentor");
  assert.equal(tabFor(partners, { q: "", type: "", ta: "Signed" }), "all", "the teaming filter stays independent");
  const contacts = presetsOf(client, "contacts", "JM");
  assert.deepEqual(contacts.presets.map((p: any) => p.key), ["all", "mine", "government", "partner"]);
  assert.equal(tabFor(contacts, { q: "", kind: "Government", owner: "" }), "government");
  assert.equal(tabFor(contacts, { q: "", kind: "", owner: "JM" }), "mine");
});

test("respond-by tabs: Open (the default), Mine, Ready for review, Sent, Skipped", () => {
  const v = presetsOf(respond, "respond", "JM");
  assert.deepEqual(v.presets.map((p: any) => p.key), ["open", "mine", "ready", "sent", "skipped"]);
  assert.equal(tabFor(v, { owner: "", status: "", hide: true }), "open", "the page default is the Open tab");
  assert.equal(tabFor(v, { owner: "", status: "Sent", hide: true }), "sent");
  assert.equal(tabFor(v, { owner: "", status: "Skipped", hide: true }), "skipped");
  assert.equal(tabFor(v, { owner: "", status: "", hide: false }), "", "showing everything is no preset");
  assert.match(respond, /const rowMatch = \(r, st\) => \(!st\.owner \|\| r\.owner === st\.owner\) && \(st\.status \? r\.status === st\.status : !\(st\.hide && isClosed\(r\)\)\) && \(!st\.group \|\| inGroup\(r, st\.group\)\) && \(!st\.late \|\| countdown\(r\)\.level === "late"\)/, "filter logic kept; Batch 3 adds search on the next line");
});

test("every index page uses the shared template: tabs, chips, tabpanel results, live result count", () => {
  for (const [text, id] of [[client, "pipe-results"], [client, "partner-results"], [client, "contact-results"], [respond, "rb-results"]] as const) {
    assert.ok(text.includes(`<div id="${id}" role="tabpanel"`), `${id} is a tabpanel`);
    assert.ok(text.includes(`panel: "${id}"`), `${id} tabs point at the panel`);
  }
  assert.equal((client.match(/\$\{indexTabs\(/g) || []).length, 3);
  assert.equal((respond.match(/\$\{indexTabs\(/g) || []).length, 1);
  for (const id of ["pipe-count", "partner-count", "contact-count"]) assert.ok(client.includes(`id="${id}" aria-live="polite"`), id);
  assert.ok(respond.includes('id="rb-count" aria-live="polite"'));
  assert.ok(client.includes('root.addEventListener("filters-reset", sync)'), "Clear button follows tab changes");
  assert.ok(/Object\.assign\(A\.ui, \{ dueCell, matchCell, indexTabs, bindIndexTabs, bindRowOpen, filterChip, toggleChip, myTeamId,/.test(client));
});

test("filters, search and the clear button stay data-filter driven; every control keeps an accessible name", () => {
  for (const [text, keys] of [[client, ["owner", "agency", "role", "setAside", "closed", "type", "ta", "kind"]], [respond, ["owner", "status", "hide"]]] as const) {
    for (const k of keys) assert.ok(new RegExp(`(filterChip|toggleChip)\\("${k}", "[^"]+"`).test(text), `${k} chip`);
  }
  for (const label of ["Search pursuits", "Search partners", "Search contacts"]) assert.ok(client.includes(`aria-label="${label}"`));
  assert.ok((client.match(/data-clear hidden>Clear filters/g) || []).length >= 3);
  assert.ok(respond.includes("data-clear hidden>Clear filters"));
});

test("tabs persist the last view per page, and the old pipeline layout switch and exports are kept", () => {
  assert.ok(client.includes("A.prefs.tab = Object.assign({}, A.prefs.tab, { [page]: key }); A.savePrefs();"));
  assert.ok(client.includes('data-pmode="board"') && client.includes('data-pmode="list"'));
  // FOR-28 P3: Pipeline uses an Export menu; PC2: partners/contacts use a shared … Export/Import menu (exportBtn helper remains for archived-fields tests).
  assert.ok(client.includes('data-action="pipe-export-menu"') && client.includes('data-action="list-io-menu"') && client.includes("listIoMenuBtn(\"partners\")") && client.includes("listIoMenuBtn(\"contacts\")"));
  assert.ok(client.includes("const exportBtn = kind =>"));
  assert.ok(client.includes('A.can("create")') && respond.includes('A.can("create")'));
});
