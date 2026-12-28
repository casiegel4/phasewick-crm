/** The redesigned Pursuits board and timeline, and the Partners and Contacts lists. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (...p: string[]) => fs.readFileSync(path.join(APP_ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const client = read("public", "client.js"), kit = read("public", "ui-kit.js");
const css = read("src", "brands", "iqsig", "public", "iq-components.css");
const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const grab = (src: string, re: RegExp, what: string) => { const m = re.exec(src); assert.ok(m, what); return m![0]; };
const run = (code: string, deps: Record<string, unknown>) => vm.runInNewContext(`(() => { ${code} })()`, { Math, Number, String, Array, Object, ...deps });

const cardFor = (canEdit: boolean) => {
  const A = {
    db: { clientsEnabled: true }, can: () => canEdit, isOpen: () => true, score: () => ({ total: 85, band: { label: "Strong" } }),
    member: () => ({ name: "Avery <Patel>" }), money: (n: number) => `$${n}`, plural: (n: number, w: string) => `${n} ${w}s`
  };
  return run(`${grab(client, /^  const pcardTip = [\s\S]*?^  \};\n  const pcard = [\s\S]*?^  \};$/m, "pcard")} return pcard;`, {
    A, esc, icon: () => "", matchCell: () => "[ring]", dueCell: () => "[due]", tintedAvatar: () => "[owner]", partnerName: (id: string) => (id ? "Prime & Co" : ""),
    SA: () => true, hasPhase: () => true, phaseTitle: () => "In Capture since Dec 1", scoreTip: () => "Match score 85"
  }) as (p: Record<string, unknown>) => string;
};
const P = { id: "p1", title: "<b>Radio</b>", agency: "Agency & Sons", solicitation: "S-1", stage: "Capture", role: "Sub", prime: "x", setAside: "SDVOSB", priority: "High", bid: "Pending",
  owner: "o", client_name: "<i>C</i>", phase: { days: 6 }, valuation: { value: 5, placeholder: false }, probability: { pwin: 60, pwinSource: "own" } };

test("a board card shows the ring, value, owner, facts and due date, escaped", () => {
  const html = cardFor(true)(P);
  for (const part of ["[ring]", "[due]", "[owner]", "$5", "Sub to Prime &amp; Co · SDVOSB", "Pwin 60%", ">High<", "Bid decision pending", "&lt;i&gt;C&lt;/i&gt;", "Agency &amp; Sons"]) assert.ok(html.includes(part), part);
  assert.match(html, /title="&lt;b&gt;Radio&lt;\/b&gt;\nSolicitation S-1\nIn Capture since Dec 1 \(6 days\)\nMatch score 85"/, "the tooltip keeps what the card leaves out");
  assert.match(html, /Owner Avery &lt;Patel&gt;<\/span>/, "the owner is named for screen readers");
  assert.doesNotMatch(html, /<b>Radio|<i>C/);
});

test("a board card without a value says so, and only shows a win chance someone set", () => {
  const html = cardFor(true)({ ...P, valuation: { value: 1, placeholder: true }, probability: { pwin: 25, pwinSource: "stage" } });
  assert.ok(html.includes("Not valued") && !html.includes("$1") && !html.includes("Pwin"));
});

test("without edit rights a card cannot be dragged or moved", () => {
  const html = cardFor(false)(P);
  assert.ok(!html.includes("draggable") && !html.includes("move-pursuit") && html.includes('aria-label="Preview '));
});

test("a lane header can carry its value and a New pursuit button; only people who can create get the button", () => {
  const head = run(`const ui = {}; const num = String; ${grab(kit, /^  ui\.laneSummary = .*$/m, "laneSummary")} ${grab(kit, /^  ui\.laneHead = [\s\S]*?<\/header>`;$/m, "laneHead")} return ui.laneHead;`, { esc }) as (o: Record<string, unknown>) => string;
  assert.match(head({ name: "Capture", count: 2, due: 1, value: "$13M", actionHtml: "<button></button>" }), /<button><\/button><\/div><p class="col-sum">\$13M · 1 due in 7 days<\/p>/);
  assert.match(head({ name: "Won", count: 2, due: null, value: "$2M" }), /<p class="col-sum">\$2M<\/p>/);
  assert.match(client, /actionHtml: A\.can\("create"\) && A\.OPEN\.includes\(s\) \? `<button type="button" class="icon-btn sm bare" data-action="new-pursuit" data-stage=/);
  assert.match(client, /el\.dataset\.stage \? \{ stage: el\.dataset\.stage \} : null/);
});

test("initials keep one tint per name, and every tint has a style", () => {
  const av = run(`${grab(client, /^  const tintedAvatar = [\s\S]*?^  \};$/m, "tintedAvatar")} return tintedAvatar;`, { esc, A: { initials: () => "AP" } }) as (n: string, c?: string) => string;
  assert.equal(av("Avery Patel"), av("Avery Patel"));
  for (const n of ["", "A", "B", "C", "D", "E", "<x>"]) assert.match(av(n, "sq"), /class="avatar tint-[1-5] sq" title="(?!<)/);
  for (const i of [1, 2, 3, 4, 5]) assert.ok(css.includes(`.avatar.tint-${i} {`), String(i));
});

test("the phone board has a button for each stage, hidden on wider screens", () => {
  assert.match(client, /class="board-jump" role="group" aria-label="Go to a stage"/);
  assert.match(css, /^\.board-jump \{ display: none; \}\n@media \(max-width: 720px\) \{\n  \.board-jump \{[^}]*display: flex/m);
});

test("email and phone in the contacts list have named copy buttons that use the existing copy action", () => {
  const btn = run(`${grab(client, /^  const listCopy = .*$/m, "listCopy")} return listCopy;`, { esc, icon: () => "" }) as (v: string, w: string, n: string) => string;
  assert.equal(btn('a"b@example.com', "Email", "Dana"), '<button type="button" class="icon-btn sm bare cell-copy" data-action="copy-value" data-copy="a&quot;b@example.com" data-what="Email" aria-label="Copy email for Dana" title="Copy"></button>');
});
