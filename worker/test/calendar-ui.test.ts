import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const TODAY = "2026-11-19";

test("shell: Calendar nav entry after Follow-ups, script after followups.js", () => {
  const index = read("index.html"), client = read("client.js");
  assert.ok(index.indexOf('<script src="/followups.js"></script>') < index.indexOf('<script src="/calendar.js"></script>'));
  assert.match(client, /\["followups", "Follow-ups", "checkCircle"\], \["calendar", "Calendar", "calendar"\]/);
});

test("Calendar page: month and week views, overdue class, today highlight", () => {
  const src = read("calendar.js");
  let rendered = "";
  let modeClick: Function | null = null;
  const A: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`,
    TODAY, views: {}, db: {
      pursuits: [
        { id: "o1", title: "Late Prop", stage: "Proposal", due: "2026-11-10", qaCutoff: "2026-11-01" },
        { id: "o2", title: "Future", stage: "Capture", due: "2026-11-25", qaCutoff: "" }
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
  vm.runInContext(src, vm.createContext({ window: { App: A }, Object, Array, String, Number, encodeURIComponent, Date }), { filename: "calendar.js" });
  A.views.calendar.render(el);
  assert.match(rendered, /<h1>Calendar<\/h1>/);
  assert.match(rendered, /data-cal-mode="month"/);
  assert.match(rendered, /data-cal-mode="week"/);
  assert.match(rendered, /cal-month/);
  assert.match(rendered, /class="[^"]*\btoday\b/);
  assert.match(rendered, /\boverdue\b/);
  assert.match(rendered, /data-day="2026-11-10" aria-haspopup="dialog" aria-label="Long 2026-11-10, 2 items, 2 overdue"/, "each day opens its list");
  assert.ok(A.buildCalendarEvents(A.db.pursuits, A.db.followups).some((e: any) => e.overdue));
  assert.ok(modeClick, "month/week seg has a click handler");
  modeClick!({ target: { closest: (sel: string) => sel === "[data-cal-mode]" ? { dataset: { calMode: "week" } } : null } });
  assert.match(rendered, /cal-week/, "week view markup after mode toggle");
  assert.match(src, /data-cal-nav/);
});
