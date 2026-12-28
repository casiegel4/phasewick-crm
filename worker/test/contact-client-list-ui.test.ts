// Client hub UI gating (CLIENTS_ENABLED / A.db.clientsEnabled, no new env var): with the flag off, the Contacts list,
// the contact form and the contact record page must render exactly as before (no Client column/filter/field/row).
// Mirrors app/test/contact-client-list-ui.test.ts, also checking the files are bundled into the worker ASSETS.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { ASSETS } from "../src/generated/assets.js";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const client = read("client.js");
const kit = read("ui-kit.js");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]!);

test("Worker: client.js is bundled as the same source used in these UI slices", () => {
  assert.ok(ASSETS["/client.js"] && ASSETS["/client.js"].text, "/client.js bundled in worker ASSETS");
  assert.equal(ASSETS["/client.js"].text, client);
});

// ---------- A.views.contacts.results(): the list's Client column ----------

const start = client.indexOf('  // ================= contacts =================');
const end = client.indexOf('  actions["delete-contact"] = id => {');
assert.ok(start > 0 && end > start, "contacts block found");
const contactsBlock = client.slice(start, end);

type Rec = Record<string, any>;
function renderContactsList(contacts: Rec[], clientsEnabled: boolean) {
  const S = { contacts: { q: "", kind: "", owner: "", client: "" } };
  const A: any = {
    views: {} as Record<string, any>,
    db: { contacts, clientsEnabled },
    can: () => true,
    matches: () => true,
    member: (id: string) => ({ name: id }),
    ui: { tag: (v: string) => `<tag>${esc(v)}</tag>` }
  };
  const deps = {
    A, esc, icon: (n: string) => `<svg data-i="${n}"></svg>`,
    empty: (_ic: string, title: string, text: string, btn = "") => `<div class="empty"><strong>${esc(title)}</strong><p>${esc(text)}</p>${btn}</div>`,
    tintedAvatar: () => "", listCopy: () => "",
    countLabel: (n: number, tot: number, w: string) => `${n} of ${tot} ${w}s`,
    cfHeads: () => "", cfCells: () => "", cfSearchText: () => [] as string[], cfMatches: () => true,
    S
  };
  const names = Object.keys(deps);
  const fn = vm.runInContext(`(function ({ ${names.join(", ")} }) {\n${contactsBlock}\nreturn A.views.contacts;\n})`, vm.createContext({ Object, Array, String }));
  const views = fn(deps);

  const box: any = { innerHTML: "" };
  const countEl: any = { textContent: "" };
  const el: any = { querySelector: (sel: string) => (sel === "#contact-results" ? box : sel === "#contact-count" ? countEl : null) };
  views.results.call(views, el);
  return box.innerHTML as string;
}

test("Worker: Contacts list has no Client column when clientsEnabled is off, even though a contact carries client_id/client_name", () => {
  const html = renderContactsList([{ id: "k1", name: "Alice", role: "", org: "", email: "", phone: "", owner: "", kind: "Government", client_id: 7, client_name: "Acme Defense" }], false);
  assert.ok(!html.includes('<th scope="col" class="hide-sm">Client</th>'), "no Client header");
  assert.ok(!html.includes("Acme Defense") && !html.includes("#/clients/7"), "no client link or name leaks into the row");
});

test("Worker: Contacts list shows the Client column, escaped, only when clientsEnabled is on", () => {
  const html = renderContactsList([{ id: "k1", name: "Alice", role: "", org: "", email: "", phone: "", owner: "", kind: "Government", client_id: 7, client_name: "Acme <b>Defense</b>" }], true);
  assert.ok(html.includes('<th scope="col" class="hide-sm">Client</th>'), "Client header present");
  assert.ok(html.includes('<a class="rec-link" href="#/clients/7">Acme &lt;b&gt;Defense&lt;/b&gt;</a>'), "client link rendered and escaped");
  // FOR-28 PC2: hide empty Client column when every row is untied; mixed lists still show a blank cell for untied rows.
  const untied = renderContactsList([{ id: "k2", name: "Bob", role: "", org: "", email: "", phone: "", owner: "", kind: "Government", client_id: null, client_name: null }], true);
  assert.ok(!untied.includes('data-label="Client"'), "all-untied list hides the empty Client column");
  const mixed = renderContactsList([
    { id: "k1", name: "Alice", role: "", org: "", email: "", phone: "", owner: "", kind: "Government", client_id: 7, client_name: "Acme" },
    { id: "k2", name: "Bob", role: "", org: "", email: "", phone: "", owner: "", kind: "Government", client_id: null, client_name: null }
  ], true);
  assert.ok(mixed.includes('<td class="hide-sm" data-label="Client"></td>'), "an untied contact in a mixed list gets a blank Client cell, not a dash or error");
});

// ---------- contactForm(): the "Client" select field ----------

test("Worker: contactForm's client_id field is present only when A.db.clientsEnabled is on, inserted right after Owner", () => {
  const m = /^  const contactForm = rec => \{[\s\S]*?\n  \};$/m.exec(client);
  assert.ok(m, "contactForm found");
  const src = m![0];
  assert.match(src, /const clientsOnForm = !!\(A\.db && A\.db\.clientsEnabled\);/);
  assert.match(
    src,
    /\{ name: "owner", label: "Owner", type: "select", options: teamOpts, empty: "Unassigned" \}\s*\]\.concat\(clientsOnForm \? \[\{ name: "client_id", label: "Client"/,
    "the Client field is appended via .concat(clientsOnForm ? [...] : []) right after the fixed fields, so it is entirely absent from the fields array when the flag is off"
  );
});

// ---------- contact record page: the "Client" row in the about card ----------

const recStart = client.indexOf("  // ================= record pages");
const recEnd = client.indexOf("  // Shared with respond.js.");
assert.ok(recStart > 0 && recEnd > recStart, "record pages block found");
const recBlock = client.slice(recStart, recEnd);
const grab = (re: RegExp, what: string) => { const m = re.exec(client); assert.ok(m, what); return m![0]; };
const recPrelude = [
  grab(/^  const TA_TONE = .*$/m, "TA_TONE"), grab(/^  const partnerPursuits = .*$/m, "partnerPursuits"), grab(/^  const telHref = .*$/m, "telHref"),
  grab(/^  const partnerQuick = [\s\S]*?: ""\);$/m, "partnerQuick"), grab(/^  const lower = .*$/m, "lower"),
  grab(/^  const contactPartners = [\s\S]*?\.sort\(\(a, b\) => a\.name\.localeCompare\(b\.name\)\);$/m, "contactPartners"), grab(/^  const contactPursuits = .*$/m, "contactPursuits"),
  grab(/^  const when = iso => \{[\s\S]*?\n  \};$/m, "when"), grab(/^  const fuRows = [\s\S]*?\}\)\.join\(""\)\}<\/ul>` : "";$/m, "fuRows"),
  grab(/^  const spLink = .*$/m, "spLink"), grab(/^  \/\/ ---------- partner helpers[\s\S]*?\n  const mainContact = [\s\S]*?\n  \};$/m, "partner helpers"),
].join("\n");

class Doc { activeElement: any = null; byId: Record<string, any> = {}; title = ""; getElementById(id: string) { return this.byId[id] || null; } addEventListener() {} removeEventListener() {} querySelector() { return null; } }
class El {
  attrs: Record<string, string> = {}; listeners: Record<string, any> = {}; dataset: Record<string, string> = {}; q: Record<string, any> = {};
  classes = new Set<string>(); hidden = false; innerHTML = ""; textContent = ""; tabIndex = 0; id = ""; parent: El | null = null;
  isConnected = true;
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: any) { (this.listeners[t] ||= []).push(f); }
  matches(_sel: string) { return false; }
  closest(_sel: string) { return null; }
  contains() { return false; }
  get classList() { const s = this.classes; return { add: (c: string) => s.add(c), toggle: (c: string, on: boolean) => (on ? s.add(c) : s.delete(c)), contains: (c: string) => s.has(c) }; }
  querySelectorAll(sel: string) { return this.q[`*${sel}`] || []; }
  querySelector(sel: string) { return this.q[sel] || null; }
}

function loadKit() {
  const doc = new Doc();
  const App: any = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtDate: (s: string) => `D:${s}`, fmtNum: (n: unknown) => String(n) };
  const win: any = { App, Event: class {}, requestAnimationFrame: (f: () => void) => f() };
  vm.runInContext(kit, vm.createContext({ window: win, document: doc, Date, Intl, String, Array, Object, Number, Set }), { filename: "ui-kit.js" });
  return { doc, App };
}

function renderContactRecord(contact: Rec, clientsEnabled: boolean) {
  const { doc, App: A } = loadKit();
  Object.assign(A, {
    user: { id: "u1", role: "Admin", name: "Dana Fictional" },
    views: {} as Record<string, any>,
    can: () => true,
    get: (_kind: string, id: string) => (id === contact.id ? contact : undefined),
    member: (id: string) => ({ name: id }),
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || ""), fmtLong: (s: string) => `Long ${s}`, isOpen: () => true, RESPONDED: ["Submitted", "Pending Award"],
    daysFrom: () => 3, plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`, initials: (s: string) => String(s).slice(0, 2).toUpperCase(),
    toast: () => {}, db: { pursuits: [], partners: [], contacts: [contact], followups: [], clientsEnabled },
    byDate: () => () => 0, fmtDate: (s: string) => `D:${s}`, api: () => Promise.resolve([])
  });
  const location = { hash: `#/contact/${contact.id}` };
  const el = new El();
  const $ = (sel: string, root?: El) => (root ? root.querySelector(sel) : null);
  const $$ = (sel: string, root?: El) => (root ? root.querySelectorAll(sel) : []);
  const actions: Record<string, any> = {};
  const deps = {
    A, esc, $, $$, icon: (n: string) => `<svg data-i="${n}"></svg>`, actions, location, document: doc, APP_NAME: "Phasewick",
    empty: (ic: string, title: string, text: string, btn = "") => `<div class="empty" data-ic="${ic}"><strong>${esc(title)}</strong><p>${esc(text)}</p>${btn}</div>`,
    scoreBadge: () => "", roleBadge: () => "", dueHTML: () => "",
    whyScore: () => "", aiSuggestion: () => "",
    canAiScore: () => false,
    fmtStamp: (s: string) => (s ? `Stamp ${s}` : ""),
    recordHref: (kind: string, id: string) => `#/${kind}/${encodeURIComponent(id)}`,
    bindMenu: () => {},
    navigator: { clipboard: { writeText: () => Promise.resolve() } }, window: { isSecureContext: true },
    SA: () => true, VL: () => "TCV"
  };
  const names = Object.keys(deps);
  const fn = vm.runInContext(`(function ({ ${names.join(", ")} }) {\n${recPrelude}\n${recBlock}\nreturn {};\n})`, vm.createContext({ Object, Array, String, decodeURIComponent, encodeURIComponent, Promise }));
  fn(deps);
  el.innerHTML = "";
  A.views.contact.render(el);
  return el.innerHTML as string;
}

test("Worker: Contact record page has no Client row in the about card when clientsEnabled is off, even with client_id/client_name set", () => {
  const html = renderContactRecord({ id: "c1", name: "Riley", role: "PM", org: "AgencyCo", client_id: 7, client_name: "Acme Defense", createdAt: "", updatedAt: "" }, false);
  const about = html.slice(html.indexOf('id="rec-about"'));
  assert.deepEqual([...about.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]), ["Type", "Owner", "Added", "Updated"], "no Client row");
  assert.ok(!html.includes("Acme Defense") && !html.includes("#/clients/7"));
});

test("Worker: Contact record page shows the Client row, escaped, right after Owner, only when clientsEnabled is on and the contact is tied to one", () => {
  const html = renderContactRecord({ id: "c1", name: "Riley", role: "PM", org: "AgencyCo", client_id: 7, client_name: "Acme <b>Defense</b>", createdAt: "", updatedAt: "" }, true);
  const about = html.slice(html.indexOf('id="rec-about"'));
  assert.deepEqual([...about.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]), ["Type", "Owner", "Client", "Added", "Updated"]);
  assert.ok(about.includes('<a class="rec-link" href="#/clients/7">Acme &lt;b&gt;Defense&lt;/b&gt;</a>'));
  const untied = renderContactRecord({ id: "c1", name: "Riley", role: "PM", org: "AgencyCo", client_id: null, client_name: null, createdAt: "", updatedAt: "" }, true);
  const aboutU = untied.slice(untied.indexOf('id="rec-about"'));
  assert.deepEqual([...aboutU.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1]), ["Type", "Owner", "Added", "Updated"], "an untied contact gets no Client row even with the flag on");
});
