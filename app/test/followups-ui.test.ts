import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Runs the real public/followups.js in a node vm against a tiny fake App. The path resolves from app/test and worker/test alike.
const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const src = read("followups.js");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const TODAY = "2026-10-28";
const days = (iso: string) => Math.round((Date.parse(iso) - Date.parse(TODAY)) / 864e5);
const FOLLOWUPS = [
  { id: "f1", text: "Call <script>x</script>", type: "Call", due: "2026-10-20", ownerUser: 2, ownerName: "Dana <i>Fictional</i>", partner: "pa1", contact: "", pursuit: "", notes: "Note <b>one</b>", done: false, createdBy: 1 },
  { id: "f2", text: "Email recap", type: "Email", due: "2026-11-02", ownerUser: 1, ownerName: "Admin", partner: "", contact: "k1", pursuit: "", notes: "", done: false, createdBy: 1 },
  { id: "f3", text: "Done task", type: "Task", due: "2026-10-01", ownerUser: 2, ownerName: "Dana", partner: "", contact: "", pursuit: "o1", notes: "", done: true, doneOn: "2026-10-02", createdBy: 2 },
];

function load(role: string, caps: Record<string, unknown>, userId = 2) {
  let tabs: any = null;
  const A: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, user: { id: userId, name: "Dana Fictional", role }, actions: {} as Record<string, unknown>, views: {} as Record<string, any>,
    db: { followups: FOLLOWUPS, partners: [{ id: "pa1", name: "Partner <u>A</u>" }], contacts: [{ id: "k1", name: "Kim Contact" }], pursuits: [{ id: "o1", title: "Pursuit One" }], assignees: [] },
    get: (kind: string, id: string) => (({ partner: A.db.partners, contact: A.db.contacts, pursuit: A.db.pursuits, followup: A.db.followups } as any)[kind] || []).find((r: any) => r.id === id),
    can: (perm: string, rec?: any) => { const v = caps[perm]; return v === "own" ? !!rec && rec.createdBy === userId : v === true; },
    fuCompleteRec: (f: any) => (f.ownerUser === userId ? { createdBy: userId } : f), fuOwnerName: (f: any) => f.ownerName,
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s), daysFrom: days, fmtDate: (s: string) => `D:${s}`, fmtLong: (s: string) => `L:${s}`, initials: (n: string) => n.slice(0, 1), fmtNum: (n: unknown) => String(n), plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`,
    byDate: (k: string) => (a: any, b: any) => String(a[k]).localeCompare(String(b[k])),
    ui: {
      empty: (_ic: string, t: string) => `<div class="empty">${esc(t)}</div>`, bindFilters() {}, save() {}, bindChips() {}, myTeamId: () => "",
      countLabel: (n: number, t: number) => `${n}/${t}`, readOnlyNote: () => (role === "Viewer" ? "<p class=\"callout\">read-only</p>" : ""),
      indexTabs: (o: any) => { tabs = o; return `<div class="tabs-row"></div>`; }, bindIndexTabs: () => () => {},
      filterChip: (k: string) => `<span data-chip="${k}"></span>`, toggleChip: (k: string) => `<span data-chip="${k}"></span>`,
      when: (d: string) => `<span class="when">${esc(d)}</span>`, tag: (t: string) => `<span class="tag">${esc(t)}</span>`,
    },
  };
  vm.runInContext(src, vm.createContext({ window: { App: A }, Object, Array, String, Number, encodeURIComponent }), { filename: "followups.js" });
  const toolbar: any = {
    querySelector: (s: string) => {
      if (s === "#fu-filters-panel") return { querySelector: () => null, hidden: true, classList: { toggle() {} } };
      if (s === "[data-fu-filters]") return { getAttribute: () => "false", setAttribute() {}, addEventListener() {}, querySelector: () => null };
      return null;
    },
    addEventListener() {},
    querySelectorAll: () => []
  };
  const parts: Record<string, any> = { ".toolbar": toolbar, "#fu-count": { textContent: "" }, "#fu-results": { innerHTML: "" } };
  const el: any = { innerHTML: "", querySelector: (s: string) => parts[s] };
  A.views.followups.render(el);
  return { A, el, results: parts["#fu-results"].innerHTML as string, count: parts["#fu-count"].textContent as string, tabs };
}

const EDITOR = { read: true, create: true, edit: true, delete: true };
const VIEWER = { read: true, create: false, edit: false, delete: false };

test("Follow-ups page: open items by default, every user value escaped, links to the record pages", () => {
  const { el, results, count } = load("Editor", EDITOR);
  assert.match(el.innerHTML, /<h1>Follow-ups<\/h1>/);
  assert.match(el.innerHTML, /data-action="fu-new"/);
  assert.equal(count, "2/3");
  assert.ok(!results.includes("<script>") && results.includes("Call &lt;script&gt;x&lt;/script&gt;"));
  assert.ok(results.includes("Note &lt;b&gt;one&lt;/b&gt;") && results.includes("Dana &lt;i&gt;Fictional&lt;/i&gt;") && results.includes("Partner &lt;u&gt;A&lt;/u&gt;"));
  assert.match(results, /href="#\/partner\/pa1"/);
  assert.match(results, /href="#\/contact\/k1"/);
  assert.ok(!results.includes("Done task"), "done items hidden on the Open view");
  assert.ok(results.indexOf("Call &lt;script") < results.indexOf("Email recap"), "soonest due first");
  assert.match(results, /data-action="fu-edit" data-id="f1"/);
  assert.match(results, /data-action="fu-delete" data-id="f1"/);
  for (const k of ["scope", "status", "overdue"]) assert.match(el.innerHTML, new RegExp(`data-chip="${k}"`));
});

test("view tabs count Open, Mine, Overdue and Done from the same filter rule", () => {
  const { tabs } = load("Editor", EDITOR);
  const n = (key: string) => tabs.count(Object.assign({}, tabs.base, tabs.presets.find((p: any) => p.key === key).set));
  assert.equal(tabs.presets.map((p: any) => p.key).join(), "open,mine,overdue,done");
  assert.equal(n("open"), 2);
  assert.equal(n("mine"), 1, "f1 is owned by user 2; f3 is done");
  assert.equal(n("overdue"), 1);
  assert.equal(n("done"), 1);
});

test("Viewer: no New, Edit or Delete, disabled check buttons and the read-only note", () => {
  const { el, results } = load("Viewer", VIEWER);
  assert.ok(!el.innerHTML.includes('data-action="fu-new"'));
  assert.match(el.innerHTML, /read-only/);
  assert.ok(!results.includes("fu-edit") && !results.includes("fu-delete"));
  assert.match(results, /data-action="toggle-followup" data-id="f1"[^>]*disabled title="Read-only for your role"/);
});

test("Member: completes a follow-up they own, but edits and deletes only the ones they added", () => {
  const { results } = load("Member", { read: true, create: true, edit: "own", delete: "own" });
  assert.match(results, /data-action="toggle-followup" data-id="f1" aria-pressed="false" aria-label="Mark done: [^"]*">/, "owner can complete");
  assert.ok(!results.includes('data-action="fu-edit" data-id="f1"'), "created by someone else");
  assert.match(results, /data-action="toggle-followup" data-id="f2"[^>]*disabled/);
});

test("shell wiring: script after respond.js, nav item, Quick Create entry, record cards and the dashboard link", () => {
  const index = read("index.html"), client = read("client.js");
  assert.ok(index.indexOf('<script src="/respond.js"></script>') < index.indexOf('<script src="/followups.js"></script>'));
  assert.match(client, /\["followups", "Follow-ups", "checkCircle"\]/);
  assert.match(client, /\["fu-new", "New follow-up", "checkCircle"\]/);
  for (const k of ["pursuit", "partner", "contact"]) assert.match(client, new RegExp(`fuCard\\("${k}", [a-z]\\.id, "${k}"`));
  assert.match(client, /href="#\/followups">Follow-ups<\/a>/);
});

test("layout: under 901px each row is a card with a grid area for every cell, so the page never scrolls sideways and delete stays on screen", () => {
  const css = read("styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const start = css.indexOf("@media (max-width: 900px) {\n  .fu-table");
  assert.ok(start > 0, "a 900px follow-ups card block exists");
  let depth = 0, i = css.indexOf("{", start);
  const open = i;
  do { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; i++; } while (depth > 0 && i < css.length);
  const block = css.slice(open + 1, i - 1);
  assert.match(block, /\.fu-table, \.fu-table tbody \{ display: block; \}/);
  assert.match(block, /\.fu-table tr \{ display: grid; grid-template-columns: auto minmax\(0, 1fr\) auto auto;/);
  const areas = new Set(block.match(/grid-template-areas: ([^;]+);/)![1].match(/[a-z]+/g));
  assert.ok(areas.has("act") && areas.has("due"), "actions share the due line");
  assert.doesNotMatch(block, /overflow(-x)?:\s*(auto|scroll)/, "no sideways scroller");
  assert.match(block, /\.table-wrap\.table-card \.fu-table td \{ display: block; height: auto; padding: 0; border: 0; min-width: 0; width: auto; \}/, "beats the .table-card height and width rules");
  const { results } = load("Editor", EDITOR);
  const row = results.match(/<tr class="[^"]*" data-id="f1">([\s\S]*?)<\/tr>/)![1];
  const cells = [...row.matchAll(/<td class="([^"]+)"/g)].map(m => m[1].split(" ").find(c => c.startsWith("fu-"))!);
  assert.equal((row.match(/<td/g) || []).length, cells.length, "every cell has a class");
  assert.deepEqual(cells, ["fu-chk", "fu-main", "fu-due", "fu-owner", "fu-act"]);
  for (const c of cells) {
    const m = block.match(new RegExp(`\\.fu-table td\\.${c} \\{ grid-area: ([a-z]+);`));
    assert.ok(m && areas.has(m[1]), `${c} has a grid area`);
  }
  assert.match(row, /<td class="hide-sm fu-owner">/, "owner drops out on phones");
  assert.match(css, /\.fu-table :is\(\.fu-main, \.fu-links\) \{ overflow-wrap: anywhere; \}/, "long words wrap at every width");
});
