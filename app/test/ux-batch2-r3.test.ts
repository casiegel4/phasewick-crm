// UX Batch 2, run 3: C1 Files tab, C2 Pursuits Board/List, RB2 Respond-by chrome, FU1 follow-up filters, CA1 calendar.
// Static source pins + a few vm renders against fake App/DOM. All data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const clients = read("clients.js");
const respond = read("respond.js");
const followups = read("followups.js");
const calendar = read("calendar.js");
const css = read("styles.css");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

test("C1: client page has one Files tab (not Documents+Files); uploads live there; old #documents hash maps", () => {
  assert.match(clients, /\{ key: "files", label: "Files"/);
  assert.match(clients, /CLIENT_TABS_MAIN/);
  assert.doesNotMatch(clients, /A\.legacy\(/);
  assert.match(clients, /documents: \["files"\]/);
  assert.match(clients, /function renderClientFilesTab/);
  assert.match(clients, /data-client-files-host/);
  assert.doesNotMatch(clients, /gcDocumentsHtml|data-client-onedrive-host/);
  // Bare .../documents and ?tab=documents land on Files (main alias map)
  assert.match(clients, /TAB_ALIAS_MAIN[\s\S]*documents: \["files"\]/);
  assert.ok(clients.includes('if (t === "pursuits" && !q.get("view"))') || clients.includes('raw === "pursuits" && !parts[3]'));
});

test("C2: one Pursuits tab with Board/List toggle, remembered preference, old pipeline/pursuits hashes", () => {
  assert.match(clients, /\{ key: "pursuits", label: "Pursuits"/);
  // Main tabDefs has one pursuits entry; client-tabs adds a second for the #49 list tab.
  assert.ok((clients.match(/\{ key: "pursuits", label: "Pursuits"/g) || []).length >= 1);
  assert.match(clients, /function renderClientPursuitsTab/);
  assert.match(clients, /data-cpmode="board"/);
  assert.match(clients, /data-cpmode="list"/);
  assert.match(clients, /clientPursuitsMode/);
  assert.match(clients, /CP_MODE_KEY = "clientPursuitsMode"/);
  assert.match(clients, /pipeline: \["pursuits", "board"\]/);
  // Bare #/.../pursuits (old table tab) opens list; clicking the live tab does not force list
  assert.match(clients, /raw === "pursuits" && !parts\[3\]\) return \{ tab: "pursuits", view: "list" \}/);
  assert.match(clients, /Do not re-apply alias views here/);
});

test("RB2: urgency tiles; no rb-note; hide chip when tabs; … menu; same counts", () => {
  assert.match(respond, /rb-tiles rb-summary/);
  assert.doesNotMatch(respond, /A\.legacy\(|rb-note/);
  assert.match(respond, /class="icon-btn sm bare rb-info"/);
  assert.match(respond, /Drafts are placeholder templates/);
  assert.match(respond, /class="rb-hide-sent"/);
  assert.match(respond, /toggleChip\("hide", "Hide sent and skipped"/);
  assert.match(respond, /data-action="rb-more"/);
  assert.match(respond, /actions\["rb-more"\]/);
  assert.match(respond, /A\.ui\.menu\(el, items\)/);
  assert.match(respond, /Edit draft/);
  assert.match(respond, /Edit item/);
  // The three urgency tiles replaced the due and overdue counts per type; the type and "Overdue only" filters remain.
  assert.match(respond, /\["late", "Overdue"\], \["week", "Due this week"\], \["later", "Upcoming"\]/);
  assert.match(respond, /filterChip\("group", "Type"/);
  assert.match(respond, /toggleChip\("late", "Overdue only"/);
  assert.match(respond, /Ready for review/);
  assert.match(css, /\.rb-tiles\.rb-summary|\.rb-summary \{/);
  assert.match(css, /\.rb-hide-sent\[hidden\]/);
});

test("FU1: KPI tiles are presets; covered chips hidden; remaining filters under Filters; Saved views stay", () => {
  assert.match(followups, /data-action="fu-preset"/);
  assert.match(followups, /mineLate:/);
  assert.match(followups, /teamLate:/);
  assert.match(followups, /due7:/);
  assert.match(followups, /data-preset="\$\{esc\(preset\)\}"/);
  assert.match(followups, /data-fu-filters/);
  assert.match(followups, /id="fu-filters-panel"/);
  assert.match(followups, /toggleChip\("overdue", "Overdue only"/);
  assert.match(followups, /toggleChip\("dueSoon", "Due in 7 days"/);
  assert.match(followups, /syncCoveredChips/);
  assert.match(followups, /key === "overdue"/);
  assert.match(followups, /A\.savedSearchBar \? A\.savedSearchBar\("followups"\)/);
  assert.match(followups, /dueSoon/);
  assert.match(css, /\.fu-filters-panel/);
  assert.match(css, /\.fu-tiles \.tile\.fu-preset/);
});

test("CA1: month titles +more, legend with icon+color, wider week cards, titles escaped", () => {
  assert.match(calendar, /cal-day-titles/);
  assert.match(calendar, /cal-day-title-text/);
  assert.match(calendar, /\+\$\{esc\(String\(more\)\)\} more/);
  assert.match(calendar, /cal-legend/);
  assert.match(calendar, /kindIcon/);
  assert.match(calendar, /proposal_due: "doc"/);
  assert.match(calendar, /qa_cutoff: "timer"/);
  assert.match(calendar, /followup: "checkCircle"/);
  assert.match(calendar, /Overdue day/);
  assert.doesNotMatch(calendar, /cal-day-dots/);
  // Titles always go through esc()
  assert.match(calendar, /\$\{esc\(e\.title\)\}/);
  assert.match(css, /\.cal-week-col[^}]*min-width:\s*9\.5rem/);
  assert.match(css, /\.cal-legend/);
  assert.match(css, /\.cal-day-title/);
  // Still exactly one prefers-reduced-motion: reduce block
  assert.equal((css.match(/@media \(prefers-reduced-motion: reduce\)/g) || []).length, 1);
});

test("CA1 render: month cell shows escaped titles and +more; week has min-width cards; legend present", () => {
  const TODAY = "2026-11-19";
  let rendered = "";
  let modeClick: Function | null = null;
  const A: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`,
    TODAY, views: {}, db: {
      pursuits: [
        { id: "o1", title: "Late <b>Prop</b>", stage: "Proposal", due: "2026-11-10", qaCutoff: "2026-11-10" },
        { id: "o2", title: "Future", stage: "Capture", due: "2026-11-10", qaCutoff: "" },
        { id: "o3", title: "Third", stage: "Capture", due: "2026-11-10", qaCutoff: "" }
      ],
      followups: [{ id: "f1", text: "Late FU", due: "2026-11-10", done: false, pursuit: "o1" }]
    },
    isOpen: (p: any) => !["Won", "Lost", "No-bid"].includes(p.stage),
    RESPONDED: ["Submitted", "Pending Award"],
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s),
    addDays: (iso: string, n: number) => {
      const [y, m, d] = iso.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d + n));
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
    },
    fmtDate: (s: string) => s, fmtLong: (s: string) => `Long ${s}`, fmtNum: (n: unknown) => String(n),
    render() { A.views.calendar.render(el); }
  };
  const makeNode = (key: string) => ({
    addEventListener(_type: string, fn: Function) { if (key === ".seg") modeClick = fn; },
    innerHTML: ""
  });
  const parts: Record<string, any> = {};
  const el: any = {
    querySelector(s: string) { return parts[s] || (parts[s] = makeNode(s)); },
    addEventListener() {}
  };
  Object.defineProperty(el, "innerHTML", {
    get() { return rendered; },
    set(v) { rendered = v; }
  });
  vm.runInContext(calendar, vm.createContext({ window: { App: A }, Object, Array, String, Number, encodeURIComponent, Date }), { filename: "calendar.js" });
  A.views.calendar.render(el);
  assert.match(rendered, /cal-legend/);
  assert.match(rendered, /data-i="doc"/);
  assert.match(rendered, /data-i="timer"/);
  assert.match(rendered, /data-i="checkCircle"/);
  assert.match(rendered, /Overdue day/);
  assert.match(rendered, /cal-day-title/);
  assert.match(rendered, /Late &lt;b&gt;Prop&lt;\/b&gt;/);
  assert.doesNotMatch(rendered, /Late <b>Prop<\/b>/);
  assert.match(rendered, /\+2 more|\+3 more|\+[0-9]+ more/);
  assert.ok(modeClick);
  modeClick!({ target: { closest: (sel: string) => sel === "[data-cal-mode]" ? { dataset: { calMode: "week" } } : null } });
  assert.match(rendered, /cal-week/);
  assert.match(css, /min-width:\s*9\.5rem/);
});

test("C1/C2: old documents and pipeline hash aliases are in TAB_ALIAS; writeClientTabHash keeps board/list", () => {
  assert.match(clients, /pipeline: \["pursuits", "board"\]/);
  assert.match(clients, /documents: \["files"\]/);
  assert.match(clients, /docs: \["files"\]/);
  // Batch 3 also aliases contacts/followups/partners → people and settings → overview
  assert.match(clients, /contacts: \["people"\]/);
  assert.match(clients, /settings: \["overview"\]/);
  assert.match(clients, /writeClientTabHash/);
  assert.match(clients, /`#\/clients\/\$\{encodeURIComponent\(clientId\)\}\/\$\{tab\}/);
});
