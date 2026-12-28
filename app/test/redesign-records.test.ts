/** Record pages, clients and files in the new look: key numbers once, the clients table and its totals, a client's side
 *  cards, and the file drop area. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (...p: string[]) => fs.readFileSync(path.join(APP_ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const client = read("public", "client.js"), clients = read("public", "clients.js"), files = read("public", "client-files.js");
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const grab = (src: string, re: RegExp, what: string) => { const m = re.exec(src); assert.ok(m, what); return m![0]; };
const plural = (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`;
const isISO = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");

test("a pursuit's key numbers: late and soon due dates are marked, an uncounted value says so, and only editors get Add a date", () => {
  let days = 5;
  const A = { isISO, plural, daysFrom: () => days, fmtDay: (s: string) => s, fmtMoney: (n: number) => `$${n}`, money: (n: number) => `$${n}`, isOpen: () => true };
  const nums = vm.runInNewContext(`(() => { ${grab(client, /^  const recNumbers = [\s\S]*?^  \};$/m, "recNumbers")} return recNumbers; })()`, {
    A, esc, VL: () => "TCV", countsDown: () => true, valueText: (v: any) => (v.placeholder ? "Not valued" : `$${v.value}`), pwinText: () => "40% (stage default)", pgoText: () => "90%"
  }) as (p: any, canEdit: boolean) => string;
  const p = { id: "p<1>", due: "2027-01-08", qaCutoff: "", valuation: { placeholder: false, value: 900 }, weightedValue: 360, probability: { pwinSource: "stage" } };
  const html = nums(p, true);
  assert.match(html, /<dt>Value<\/dt><dd>\$900<\/dd><dd class="rec-num-hint">\$360 weighted<\/dd>/);
  assert.match(html, /<dt>Pwin<\/dt><dd>40%<\/dd><dd class="rec-num-hint">Stage default<\/dd>/);
  assert.match(html, /<div class="is-soon"><dt>Due date<\/dt><dd>2027-01-08<\/dd><dd class="rec-num-hint">In 5 days<\/dd>/);
  assert.match(html, /data-action="edit-pursuit" data-id="p&lt;1&gt;">Add a date/);
  assert.doesNotMatch(nums(p, false), /Add a date/);
  days = -2;
  assert.match(nums(p, false), /<div class="is-late"><dt>Due date<\/dt>[\s\S]*?2 days late/);
  assert.match(nums({ ...p, valuation: { placeholder: true }, totalValue: 500 }, false), /<dd>Not valued<\/dd><dd class="rec-num-hint">TCV \$500, not counted<\/dd>/);
  assert.equal((client.match(/\$\{recNumbers\(/g) || []).length, 1, "shown once on the page");
});

test("clients list: a table with a total row that follows the filter, and people from Contacts without a made-up main contact", () => {
  assert.match(clients, /<tfoot><tr><th scope="row">Total<\/th>[\s\S]*?sum\(filtered, "openCount"\)[\s\S]*?sum\(filtered, "tcvSum"\)[\s\S]*?sum\(filtered, "targetSum"\)/);
  assert.match(clients, /<th scope="col">Contacts<\/th>/);
  assert.doesNotMatch(clients, /Primary contact/);
});

test("a client's Next dates: open responses and open follow-ups, soonest first, five at most, escaped", () => {
  const A = { isOpen: (p: any) => p.stage !== "Won", RESPONDED: ["Submitted"], fmtDate: (s: string) => s };
  const card = vm.runInNewContext(`(() => { ${grab(clients, /^  function clientDatesCard[\s\S]*?^  \}$/m, "clientDatesCard")} return clientDatesCard; })()`, { A, esc, ui: {}, encodeURIComponent }) as (c: any) => string;
  const html = card({
    pursuits: [{ id: "p1", title: "Late <b>one</b>", stage: "Capture", due: "2027-02-01" }, { id: "p2", title: "Sent already", stage: "Submitted", due: "2027-01-01" }, { id: "p3", title: "Closed", stage: "Won", due: "2027-01-01" }, { id: "p4", title: "No date", stage: "Capture", due: "" }],
    followups: [{ id: "f1", text: "Call first", due: "2027-01-05", contact: "c/1", done: false }, { id: "f2", text: "Finished", due: "2027-01-02", done: true }]
  });
  assert.ok(html.indexOf("Call first") > 0 && html.indexOf("Call first") < html.indexOf("Late &lt;b&gt;one&lt;/b&gt;"));
  assert.doesNotMatch(html, /Sent already|Closed|No date|Finished|<b>/);
  assert.match(html, /href="#\/contact\/c%2F1"/);
  assert.match(card({ pursuits: [], followups: [] }), /Nothing due\./);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `f${i}`, text: `T${i}`, due: `2027-01-0${i + 1}`, done: false }));
  assert.equal((card({ followups: many }).match(/<li>/g) || []).length, 5);
});

test("files: only editors get the drop area; it names the open folder; folders carry their counts; a type tile per file", () => {
  const App: any = { esc, icon: (n: string) => `[${n}]`, can: () => true, initials: () => "DF", fmtDate: (s: string) => s, ui: {}, api: () => Promise.resolve({}) };
  vm.runInContext(files, vm.createContext({ window: { App }, Object, Array, String, Number, Promise, document: {}, encodeURIComponent }));
  const data = { folders: [{ id: "a", name: "Bids <1>", fileCount: 1 }], files: [{ id: "x", filename: "Plan.pdf", size: 5, folderId: "a", uploadedByName: "Dana Fictional" }], limits: {} };
  const html = App.clientFiles.filesSectionHtml(data, { id: 1 }, { folderId: "a" });
  assert.match(html, /data-cf-drop>[\s\S]*?<button type="button" class="link-btn" data-cf-upload>choose from your computer<\/button>[\s\S]*?They go into Bids &lt;1&gt;\./);
  assert.match(html, /<span class="cf-folder-name">Root<\/span> <span class="muted">0 files<\/span>/);
  assert.match(html, /<span class="cf-folder-name">Bids &lt;1&gt;<\/span> <span class="muted">1 file<\/span>/);
  assert.match(html, /class="cf-ext is-pdf" aria-hidden="true"><span class="cf-ext-lbl">PDF/);
  App.can = () => false;
  assert.doesNotMatch(App.clientFiles.filesSectionHtml(data, { id: 1 }, {}), /data-cf-drop|data-cf-upload/);
});
