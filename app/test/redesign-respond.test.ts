/** The redesigned Respond-by panes, follow-up groups and calendar kinds. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (f: string) => fs.readFileSync(path.join(APP_ROOT, "public", f), "utf8").replace(/\r\n/g, "\n");
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
type Rec = Record<string, any>;

/** respond.js at a given width, with a stand-in page: only the parts the two panes touch. */
function respond(wide: boolean, edit = true, kept: Rec = {}) {
  const items: Rec[] = [
    { id: "a", kind: "RFI", title: "First <b>", org: "Org", owner: "1", due: "2030-01-01T10:00", status: "New", draft: "saved text", pursuit: "" },
    { id: "b", kind: "RFI", title: "Second", org: "", owner: "1", due: "2030-01-02T10:00", status: "Drafting", draft: "", pursuit: "p" }
  ];
  const calls: any[] = [], drafts = new Map<string, any>(Object.entries(kept)), pane: Rec = { innerHTML: "", scrollTop: 0 }, box: Rec = { innerHTML: "" };
  const A: Rec = {
    esc, icon: () => "", actions: {}, views: {}, user: { id: 1, name: "Dana", role: "Admin" }, prefs: {},
    db: { responses: items, pursuits: [{ id: "p", title: "Linked", score: { total: 85 } }], profile: { naics: ["541511"] }, assignees: [], team: [] },
    RB_GROUPS: [{ key: "rfi", label: "RFIs", kinds: ["RFI"] }], RB_STATUSES: ["New", "Drafting", "Sent", "Skipped"],
    get: (k: string, id: string) => (k === "response" ? items : k === "pursuit" ? A.db.pursuits : []).find((x: Rec) => x.id === id),
    can: () => edit, isDT: (s: string) => !!s, dtTime: (s: string) => Date.parse(s), isISO: () => false, fmtDT: (s: string) => s, member: () => ({ name: "Dana" }),
    plural: (n: number, w: string) => `${n} ${w}s`, matches: () => true, $$: () => [], route: () => "respond", render() {}, setAsidesOn: () => true,
    score: () => ({ total: 85, band: { label: "Strong" }, factors: [{ key: "naics", label: "NAICS fit", points: 30, weight: 30, reason: "Match" }] }),
    api: async (m: string, u: string, body: unknown) => { calls.push([m, u, body]); return {}; },
    formDraftKey: (k: string) => k, formDrafts: { read: (k: string) => drafts.get(k) || null, write: (k: string, v: unknown) => drafts.set(k, v), clear: (k: string) => drafts.delete(k) },
    ui: { empty: () => "", bindFilters() {}, save: async (p: Promise<unknown>) => p, countLabel: () => "", tag: (t: string) => esc(t), matchCell: () => "<i>85</i>" }
  };
  const window = { App: A, matchMedia: (q: string) => { assert.equal(q, "(min-width: 1100px)"); return { matches: wide }; } };
  const document = { activeElement: null, getElementById: (id: string) => (id === "rb-pane" ? pane : null) };
  vm.runInNewContext(read("respond.js"), { window, document, setInterval() {}, setTimeout });
  const el = { querySelector: (s: string) => (s === "#rb-results" ? box : {}) };
  const draw = () => A.views.respond.results(el);
  draw();
  return { A, pane, box, calls, drafts, items, draw };
}

test("from 1100px Respond-by shows cards and the selected item; narrower screens keep the table", () => {
  const w = respond(true);
  assert.match(w.box.innerHTML, /class="rb-split"[\s\S]*data-action="rb-select" data-id="a" aria-current="true"/);
  assert.match(w.pane.innerHTML, /First &lt;b&gt;/);
  assert.doesNotMatch(w.pane.innerHTML, /Company profile match/, "no linked pursuit, so no score to show");
  w.A.actions["rb-select"]("b");
  assert.match(w.pane.innerHTML, /Company profile match[\s\S]*Strong fit[\s\S]*NAICS fit/);
  const n = respond(false);
  assert.match(n.box.innerHTML, /<table class="list-table">[\s\S]*data-action="rb-draft"/);
  assert.doesNotMatch(n.box.innerHTML, /rb-split/);
});

test("the selection survives a redraw and leaving the list, and unsaved typing comes back", async () => {
  const w = respond(true, true, { "response-reply:b": { text: "half a reply", from: "" } });
  w.A.actions["rb-select"]("b");
  w.draw();
  assert.match(w.pane.innerHTML, /Second[\s\S]*Changes not saved[\s\S]*>half a reply<\/textarea>/);
  w.items[1]!.status = "Skipped";
  w.draw();
  assert.match(w.pane.innerHTML, /Second/, "a new status does not switch to another item");
  await w.A.actions["rb-save"]("b");
  await new Promise(r => setTimeout(r, 0));
  assert.equal(JSON.stringify(w.calls), JSON.stringify([["PUT", "/api/responses/b", { draft: "half a reply" }]]));
  assert.equal(w.drafts.size, 0, "saving clears the kept copy");
});

test("without edit rights the pane is read-only and offers only Copy", () => {
  const { pane } = respond(true, false);
  assert.match(pane.innerHTML, /<textarea[^>]* readonly>/);
  assert.match(pane.innerHTML, /data-action="rb-copy"/);
  for (const a of ["rb-save", "rb-discard", "rb-sent", "rb-skip", "rb-edit", "rb-status"]) assert.ok(!pane.innerHTML.includes(`data-action="${a}"`), a);
});

test("follow-ups fall in one group each: Overdue, Today, Upcoming, Completed", () => {
  const src = read("followups.js"), m = /^  const groupKey = .*$/m.exec(src);
  assert.ok(m);
  const key = vm.runInNewContext(`${m![0]}; groupKey`, { isLate: (f: Rec) => !f.done && f.n < 0, A: { isISO: (d: string) => !!d, daysFrom: () => 0 } }) as (f: Rec) => string;
  assert.deepEqual([{ done: true, n: -1 }, { n: -1, due: "x" }, { n: 0, due: "x" }, { n: 0, due: "" }].map(key), ["done", "late", "today", "next"]);
  assert.match(src, /edit && !f\.done \? `<button[^`]*data-action="fu-reschedule"/, "Reschedule needs edit rights");
  assert.match(src, /`\/api\/followups\/\$\{encodeURIComponent\(id\)\}`, \{ due: v\.due \}/, "only the date is sent");
});

test("the calendar adds Respond-by items only when asked, so Home's Today list does not count them twice", () => {
  const A: Rec = { TODAY: "2026-11-19", esc, icon: () => "", views: {}, isDT: (s: string) => !!s, fmtDT: () => "Fri, Nov 20, 5:00 PM", respondCountdown: () => ({ level: "late" }) };
  vm.runInNewContext(read("calendar.js"), { window: { App: A } });
  const rb = [{ id: "r", title: "Reply", status: "New", due: "2026-11-20T17:00" }, { id: "s", title: "Skip", status: "Skipped", due: "2026-11-20T17:00" }];
  assert.equal(A.buildCalendarEvents([], []).length, 0);
  const out = A.buildCalendarEvents([], [], rb);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].kind, out[0].date, out[0].note, out[0].overdue], ["respond", "2026-11-20", "due 5:00 PM", true]);
});
