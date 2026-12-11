import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { ADMIN, activity, addUser, login, setup } from "./helpers.js";
import { APP_ROOT } from "../src/config.js";
import { cleanQuery } from "../src/search.js";

// Global search (top bar + #/search page): GET /api/search, role-aware groups, literal matching, limits, and the client script.
const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

async function searchSetup() {
  const { app, db } = await setup();
  await addUser(db, "ray@example.com", "Viewer");
  await addUser(db, "mia@example.com", "Member");
  const a = await login(app, ADMIN);
  for (const name of ["Zephyrine Fictional Works", "100%_Zephyrine Labs", "Zephyrine Sample Group"]) assert.equal((await a.send("POST", "/api/partners", { name })).statusCode, 201);
  return { app, db, a, v: await login(app, "ray@example.com"), m: await login(app, "mia@example.com") };
}
const groupOf = (body: any, type: string) => body.groups.find((g: any) => g.type === type);

test("search returns grouped partners, contacts, pursuits and activity with totals, hrefs and a per-group limit", async () => {
  const { a } = await searchSetup();
  const res = await a.get("/api/search?q=zephyrine&limit=2");
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(body.groups.map((g: any) => g.type), ["pursuits", "partners", "contacts", "followups", "responses", "roadmap", "activity"]);
  assert.equal(body.groups.some((g: any) => g.type === "clients" || g.type === "files"), false, "clients/files omitted when flags are off");
  const partners = groupOf(body, "partners");
  assert.equal(partners.total, 3);
  assert.equal(partners.items.length, 2, "limit applies per group");
  assert.ok(partners.items.every((i: any) => /^#\/partner\/p[0-9a-f]+$/.test(i.href)));
  assert.equal(groupOf(body, "activity").scope, "team");
  assert.equal(groupOf(body, "activity").total, 3, "the admin sees the three create entries");
  assert.equal(body.groups.at(-1).type, "activity", "activity stays last");

  const seeded = (await a.get("/api/search?q=Enterprise%20Service%20Desk")).json();
  assert.equal(groupOf(seeded, "pursuits").items[0].href, "#/pursuit/o1");
  assert.match(groupOf(seeded, "pursuits").items[0].sub, /Department of Sample Services/);
  const contact = (await a.get("/api/search?q=pat%20donovan")).json();
  assert.equal(groupOf(contact, "contacts").items[0].title, "Pat Donovan", "terms are AND-ed and case-insensitive");
});

test("search: % _ and \\ are matched literally, queries are bound, limits are clamped and bad input is refused", async () => {
  const { app, a } = await searchSetup();
  assert.equal(cleanQuery("  a\u0000\n  b  "), "a b");
  assert.equal(cleanQuery("x".repeat(500)).length, 80);

  const pct = groupOf((await a.get("/api/search?q=" + encodeURIComponent("0%_z"))).json(), "partners");
  assert.deepEqual(pct.items.map((i: any) => i.title), ["100%_Zephyrine Labs"]);
  for (const q of ["%%", "__", "\\%"]) assert.equal(groupOf((await a.get("/api/search?q=" + encodeURIComponent(q))).json(), "partners").total, 0, q);
  const inj = await a.get("/api/search?q=" + encodeURIComponent("'); DROP TABLE partners; --"));
  assert.equal(inj.statusCode, 200);
  assert.equal(groupOf((await a.get("/api/search?q=zephyrine")).json(), "partners").total, 3, "table still there");

  assert.deepEqual((await a.get("/api/search?q=z")).json().groups, [], "one character returns nothing");
  assert.equal((await a.get("/api/search?q=sample&limit=999")).json().limit, 25);
  assert.equal((await a.get("/api/search?q=sample&limit=-4")).json().limit, 1);
  assert.equal((await a.get("/api/search?q=sample")).json().limit, 5);
  assert.equal((await a.get("/api/search?q=sample&type=users")).statusCode, 400);
  const only = (await a.get("/api/search?q=zephyrine&type=partners")).json();
  assert.deepEqual(only.groups.map((g: any) => g.type), ["partners"]);
  assert.equal((await app.inject({ method: "GET", url: "/api/search?q=zephyrine" })).statusCode, 401);
});

// Durable Object SQLite (the Worker) refuses LIKE patterns over 50 bytes; enforce the same on this better-sqlite3 db.
function capLikePatterns(db: any) {
  const ref = new Database(":memory:");
  const like2 = ref.prepare("SELECT ? LIKE ?").pluck(), like3 = ref.prepare("SELECT ? LIKE ? ESCAPE ?").pluck();
  const check = (pat: unknown) => { if (Buffer.byteLength(String(pat ?? "")) > 50) throw new Error("LIKE or GLOB pattern too complex"); };
  db.function("like", (pat: unknown, val: unknown) => { check(pat); return pat == null || val == null ? null : like2.get(val, pat); });
  db.function("like", (pat: unknown, val: unknown, e: unknown) => { check(pat); return pat == null || val == null ? null : like3.get(val, pat, e); });
}

test("search: long queries and runs of % or _ never hit the 50-byte LIKE pattern limit and still match literally", async () => {
  const { a, db } = await searchSetup();
  capLikePatterns(db);
  assert.throws(() => db.prepare("SELECT ? LIKE ?").get("x", "%" + "x".repeat(49) + "%"), /pattern too complex/, "the 50-byte limit is enforced");
  const title = "Fictional Agency cloud migration and help desk support services";
  assert.equal((await a.send("POST", "/api/pursuits", { title, agency: "Fictional Agency" })).statusCode, 201);
  const token = "sam.example.gov/opp/0123456789abcdef0123456789abcdef-zephyrine";
  const wild = "%_".repeat(14);
  for (const name of [`Zephyrine ${token}`, `Zephyrine ${wild} Labs`]) assert.equal((await a.send("POST", "/api/partners", { name })).statusCode, 201);
  const get = async (q: string) => { const res = await a.get("/api/search?limit=25&q=" + encodeURIComponent(q)); assert.equal(res.statusCode, 200, q); return res.json(); };

  const long = await get("Fictional Agency cloud migration and help desk support");
  assert.deepEqual(groupOf(long, "pursuits").items.map((i: any) => i.title), [title], "a 54-character title query matches and ranks");
  assert.equal(groupOf(await get(title), "pursuits").total, 1, "the full 63-character title");
  assert.deepEqual(groupOf(await get(token), "partners").items.map((i: any) => i.title), [`Zephyrine ${token}`], "one 62-character term");
  assert.deepEqual(groupOf(await get(wild), "partners").items.map((i: any) => i.title), [`Zephyrine ${wild} Labs`], "28 wildcard characters match literally");
  for (const q of ["%".repeat(30), "_".repeat(26), "\\".repeat(25), "x".repeat(80)]) assert.equal(groupOf(await get(q), "partners").total, 0, q);
});

test("search is role-aware: every role sees only its own activity, a granted viewActivity does not widen it, only the account owner sees the team; sign-ins never match", async () => {
  const { app, db, a, v, m } = await searchSetup();
  await addUser(db, "mgr@example.com", "Manager");
  const mgr = await login(app, "mgr@example.com");
  const manager = (await mgr.get("/api/search?q=zephyrine")).json();
  assert.equal(groupOf(manager, "partners").total, 3, "Managers can read records");
  assert.equal(groupOf(manager, "activity").scope, "mine", "Managers see only their own activity");
  assert.equal(groupOf(manager, "activity").total, 0);
  assert.equal((await mgr.send("POST", "/api/search", { q: "zephyrine" })).statusCode, 404, "search has no write route");

  const viewer = (await v.get("/api/search?q=zephyrine")).json();
  assert.equal(groupOf(viewer, "partners").total, 3, "every role can read records");
  assert.equal(groupOf(viewer, "activity").scope, "mine");
  assert.equal(groupOf(viewer, "activity").total, 0, "the admin's entries are hidden from a Viewer");
  assert.equal((await v.get("/api/search?q=admin%40example.com")).json().groups.find((g: any) => g.type === "activity").total, 0);

  assert.equal((await m.send("POST", "/api/partners", { name: "Zephyrine Member Co" })).statusCode, 201);
  const member = groupOf((await m.get("/api/search?q=zephyrine")).json(), "activity");
  assert.equal(member.scope, "mine");
  assert.deepEqual(member.items.map((i: any) => i.title), ['Created partner "Zephyrine Member Co"']);
  assert.ok(member.items.every((i: any) => !i.sub.includes("@")), "own scope does not echo emails");

  assert.equal((await a.send("PUT", "/api/permissions", { overrides: { Member: { viewActivity: true } } })).statusCode, 200);
  const widened = groupOf((await m.get("/api/search?q=zephyrine")).json(), "activity");
  assert.equal(widened.scope, "mine");
  assert.equal(widened.total, 1);
  const owner = groupOf((await a.get("/api/search?q=zephyrine")).json(), "activity");
  assert.equal(owner.scope, "team", "the account owner sees the team's activity");
  assert.equal(owner.total, 4);

  const signIns = groupOf((await a.get("/api/search?q=signed")).json(), "activity");
  assert.equal(signIns.total, 0, "login and logout entries are not searchable");
});

test("search respects Include in search: active text and option labels match, hidden, checkbox and archived fields do not", async () => {
  const { app, db } = await setup();
  await addUser(db, "view@example.com", "Viewer");
  await addUser(db, "mgr@example.com", "Manager");
  const a = await login(app, ADMIN);
  const v = await login(app, "view@example.com");
  const g = await login(app, "mgr@example.com");
  const field = async (body: Record<string, unknown>) => {
    const res = await a.send("POST", "/api/custom-fields", { entity: "partners", ...body });
    assert.equal(res.statusCode, 201, res.body);
    return res.json();
  };
  const badge = await field({ type: "text", label: "Badge code", key: "badge_code", searchable: true });
  await field({ type: "text", label: "Hidden note", key: "hidden_note", searchable: false });
  await field({ type: "select", label: "Tier", key: "tier", searchable: true, options: [{ value: "gold", label: "Aurum Label" }] });
  await field({ type: "checkbox", label: "Flagged", key: "flagged", searchable: true });
  const made = await a.send("POST", "/api/partners", { name: "Fictional Search Co", custom: { badge_code: "zephyr-token", hidden_note: "xylophone-secret", tier: "gold", flagged: true } });
  assert.equal(made.statusCode, 201, made.body);
  const titles = async (c: { get: (url: string) => Promise<{ json: () => any }> }, q: string) =>
    groupOf((await c.get("/api/search?q=" + encodeURIComponent(q))).json(), "partners").items.map((i: { title: string }) => i.title);

  assert.deepEqual(await titles(a, "zephyr-token"), ["Fictional Search Co"]);
  assert.deepEqual(await titles(a, "fictional zephyr-token"), ["Fictional Search Co"], "a built-in term and a custom term are AND-ed");
  assert.deepEqual(await titles(a, "aurum label"), ["Fictional Search Co"], "select fields match the option label");
  assert.deepEqual(await titles(a, "gold"), ["Fictional Search Co"], "select fields also match the stored value");
  assert.deepEqual(await titles(a, "xylophone-secret"), [], "a field that is not Include in search is ignored");
  assert.deepEqual(await titles(a, "flagged"), [], "checkboxes are not searched");
  assert.deepEqual(await titles(v, "zephyr-token"), ["Fictional Search Co"], "a Viewer can read records");
  assert.deepEqual(await titles(g, "zephyr-token"), ["Fictional Search Co"], "a Manager can read records");
  assert.equal((await v.send("POST", "/api/search", { q: "zephyr-token" })).statusCode, 404);
  const listed = (await a.get("/api/search?q=" + encodeURIComponent("aurum label"))).json();
  assert.equal(JSON.stringify(listed).includes("zephyr-token"), false, "the result does not echo other custom values");
  assert.equal(JSON.stringify(listed).includes("xylophone"), false);

  assert.equal((await a.send("POST", `/api/custom-fields/${badge.id}/archive`)).statusCode, 200);
  assert.deepEqual(await titles(a, "zephyr-token"), [], "archiving a field removes it from search");
  assert.deepEqual(await titles(a, "aurum label"), ["Fictional Search Co"], "other searchable fields stay");
});

test("search is read-only: Viewer writes to it get 403, a missing CSRF token gets 403, and searching logs nothing", async () => {
  const { app, db, v, a } = await searchSetup();
  const before = activity(db).length;
  assert.equal((await v.send("POST", "/api/search", { q: "zephyrine" })).statusCode, 404);
  assert.equal((await a.send("POST", "/api/search", { q: "zephyrine" })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: "/api/search", payload: { q: "x" }, cookies: { iqsig_sid: a.sid } })).statusCode, 403);
  await a.get("/api/search?q=zephyrine");
  assert.equal(activity(db).length, before);
});

// ---------- client ----------
const index = read("index.html"), js = read("search.js"), css = read("styles.css");

test("index.html: the top-bar search is a labelled combobox with a listbox, and search.js loads after respond.js", () => {
  assert.match(index, /<form class="gsearch top-search" id="top-search" role="search"/);
  assert.match(index, /<input id="top-search-q" type="search" maxlength="80"[^>]*aria-label="Search records and activity"[^>]*role="combobox"[^>]*aria-controls="top-search-list"[^>]*aria-keyshortcuts="\/"/);
  assert.match(index, /<div id="top-search-list" class="gresults" role="listbox" aria-label="Search results" hidden><\/div>/);
  assert.ok(index.indexOf('<script src="/respond.js"></script>') < index.indexOf('<script src="/search.js"></script>'));
  assert.ok(!/eval\(|new Function|document\.write/.test(js));
  for (const sel of [".top-search", ".gs-key", ".gs-group", ".gs-head", ".gs-all", ".search-results"]) assert.ok(css.includes(sel), sel);
  assert.match(css, /\.gresults button:hover, \.gresults button\.active \{ background: var\(--primary-soft\); \}/);
  assert.match(css, /\.gs-title \{[^}]*line-clamp:\s*2/, "dropdown titles wrap to two lines instead of a hard mid-word cut");
  assert.match(css, /\.gresults button:not\(\.gs-all\) > \.i \{ display: none; \}/, "search glyph stays off record rows");
  assert.match(css, /\.page-head > div:not\(\.actions\) \{ min-width: 0; \}/, "the page title column can shrink at 360px");
  assert.match(css, /\.page-head h1, \.page-head p \{ overflow-wrap: anywhere; \}/, "a long unbroken query in 'Results for' wraps");
  assert.match(css, /\.empty strong \{[^}]*overflow-wrap: anywhere;/, "the 'No matches for' title wraps too");
});

type Rec = Record<string, any>;
function fakeEl(extra: Rec = {}): Rec {
  const handlers: Rec = {};
  const attrs: Rec = {};
  return { innerHTML: "", value: "", hidden: true, handlers, attrs, classList: { toggle() {} }, isConnected: true,
    addEventListener: (t: string, f: any) => { handlers[t] = f; }, setAttribute: (k: string, v: string) => { attrs[k] = v; }, removeAttribute: (k: string) => { delete attrs[k]; },
    focus() { doc.activeElement = this; }, select() {}, blur() { doc.activeElement = null; }, ...extra };
}
let doc: Rec;
function runClient(hash: string, data: Rec | Error) {
  const input = fakeEl(), box = fakeEl(), form = fakeEl(), ic = fakeEl(), view = fakeEl();
  const docHandlers: Rec = {};
  doc = { activeElement: null, addEventListener: (t: string, f: any) => { docHandlers[t] = f; } };
  const calls: string[] = [], announced: string[] = [];
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const els: Rec = { "#top-search-q": input, "#top-search-list": box, "#top-search": form, "#top-search .gs-icon": ic };
  const App: Rec = { esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, fmtNum: (n: unknown) => String(n), $: (s: string) => els[s] || null, $$: () => [], views: {}, plural: (n: number, w: string, pl?: string) => `${n} ${n === 1 ? w : pl || w + "s"}`,
    api: async (_m: string, url: string) => { calls.push(url); if (data instanceof Error) throw data; return data; }, announce: (s: string) => announced.push(s), route: () => "search", render() {},
    ui: {
      empty: (_i: string, t: string, p: string) => `<div class="empty"><strong>${esc(t)}</strong><p>${esc(p)}</p></div>`,
      errorText: (err: any) => String(err?.message || err || "Something went wrong"),
      errorCard: (msg: string) => `<div class="card"><strong>Something went wrong</strong><p>${esc(msg)}</p><button type="button" class="btn" data-action="retry">Try again</button></div>`
    } };
  const location = { hash };
  vm.runInContext(js, vm.createContext({ window: { App }, document: doc, location, URLSearchParams, setTimeout, clearTimeout, String, Number, Object }), { filename: "search.js" });
  return { App, input, box, view, calls, announced, docHandlers, location };
}
const HOSTILE = '<img src=x onerror="alert(1)">';
const DATA = { q: "z", limit: 25, groups: [
  { type: "pursuits", label: "Pursuits", total: 0, items: [] },
  { type: "partners", label: "Partners", total: 30, items: [{ id: "p1", title: HOSTILE, sub: "Sub · <b>x</b>", href: "#/partner/p1" }] },
  { type: "activity", label: "Activity", total: 1, scope: "mine", items: [{ id: "9", title: "Created partner \"<script>\"", sub: "2026-10-01", href: null }] }
] };

test("results page: groups are rendered through esc(), empty groups are skipped, own-activity is labelled and 'See all' narrows by type", async () => {
  const { App, view, calls, announced } = runClient("#/search?q=zeph%22%3E", DATA);
  await App.views.search.render(view);
  assert.deepEqual(calls, ["/api/search?q=zeph%22%3E&limit=25"]);
  const html = view.innerHTML;
  assert.ok(!html.includes("<img") && !html.includes("<script") && !html.includes("<b>"), html);
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.ok(html.includes('Results for “zeph&quot;&gt;”'));
  assert.ok(!html.includes('id="sg-pursuits"'), "empty groups are left out");
  assert.ok(html.includes('href="#/search?q=zeph%22%3E&amp;type=partners">See all 30</a>'));
  assert.ok(html.includes("Your own entries"));
  assert.ok(html.includes('<span class="strong">Created partner &quot;&lt;script&gt;&quot;</span>'), "activity without a link is plain text");
  assert.equal(announced.at(-1), "31 results for zeph\">.");

  const short = runClient("#/search?q=z", DATA);
  await short.App.views.search.render(short.view);
  assert.deepEqual(short.calls, []);
  assert.ok(short.view.innerHTML.includes("Type at least two characters"));
});

test("top bar: '/' focuses the box unless typing in a field; the dropdown is grouped, escaped and ends with See all", async () => {
  const { input, box, docHandlers, calls, location } = runClient("#/dashboard", DATA);
  const press = (target: Rec, mods: Rec = {}) => { let prevented = false; docHandlers.keydown({ key: "/", target, preventDefault: () => { prevented = true; }, ...mods }); return prevented; };
  const inField = { closest: (s: string) => (s.includes("input") ? {} : null) };
  const onPage = { closest: () => null };
  assert.equal(press(inField), false, "typing '/' in a field is left alone");
  assert.equal(doc.activeElement, null);
  assert.equal(press(onPage, { ctrlKey: true }), false, "modified keys are ignored");
  assert.equal(press(onPage), true);
  assert.equal(doc.activeElement, input);

  input.value = "zeph";
  input.handlers.input();
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(calls, ["/api/search?q=zeph&limit=5"]);
  assert.equal(box.hidden, false);
  assert.equal(input.attrs["aria-expanded"], "true");
  assert.ok(!box.innerHTML.includes("<img") && !box.innerHTML.includes("<b>"));
  assert.match(box.innerHTML, /role="group" aria-label="Partners"/);
  assert.match(box.innerHTML, /<span class="gs-count">30<\/span>/);
  assert.match(box.innerHTML, /id="gs-opt-2" class="gs-all"[^>]*>[\s\S]*See all results for “zeph”/);
  assert.equal((box.innerHTML.match(/data-i="search"/g) || []).length, 1, "search glyph only on the See all row");
  assert.match(box.innerHTML, /gs-all-ic[\s\S]*data-i="search"/);

  input.handlers.keydown({ key: "ArrowDown", preventDefault() {} });
  assert.equal(input.attrs["aria-activedescendant"], "gs-opt-0");
  input.handlers.keydown({ key: "Enter", preventDefault() {} });
  assert.equal(location.hash, "#/partner/p1");
  assert.equal(box.hidden, true);
  assert.equal(input.value, "", "opening a record clears the box");

  input.focus(); input.value = "zeph";
  input.handlers.keydown({ key: "Enter", preventDefault() {} });
  assert.equal(location.hash, "#/search?q=zeph", "Enter with nothing highlighted opens the results page");
});

test("results page: a failed search shows an error card with Retry instead of staying on Searching…", async () => {
  const { App, view, calls, announced } = runClient("#/search?q=zeph", new Error("Network down"));
  await App.views.search.render(view);
  assert.deepEqual(calls, ["/api/search?q=zeph&limit=25"]);
  assert.ok(!view.innerHTML.includes("Searching…"), view.innerHTML);
  assert.match(view.innerHTML, /Something went wrong/);
  assert.match(view.innerHTML, /Network down/);
  assert.match(view.innerHTML, /data-action="retry"/);
  assert.equal(announced.at(-1), "Search failed.");
});

test("search finds clients, follow-ups, Respond-by, roadmap and file names; activity shows client names; flags gate clients/files", async () => {
  const { app, db } = await setup({ clientsEnabled: true, clientFilesEnabled: true });
  await addUser(db, "mia@example.com", "Member");
  const a = await login(app, ADMIN);
  const m = await login(app, "mia@example.com");
  const pad = (n: number) => String(n).padStart(2, "0");
  const inDays = (d: number) => { const t = new Date(Date.now() + d * 864e5); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
  const inHours = (h: number) => { const t = new Date(Date.now() + h * 3600e3); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`; };

  const client = (await a.send("POST", "/api/clients", { name: "Harborline Defense Systems", description: "Fictional coastal client" })).json();
  assert.equal(client.id != null, true);
  assert.equal((await a.send("POST", "/api/followups", { text: "Harborline check-in call", type: "Call", due: inDays(2), pursuit: "o1" })).statusCode, 201);
  assert.equal((await a.send("POST", "/api/responses", { title: "Harborline RFI packet", kind: "RFI", due: inHours(30), owner: "JM", org: "Harborline" })).statusCode, 201);
  assert.equal((await a.send("POST", "/api/roadmap", { scope: "company", platform: "Harborline Radar Pod", cocom: "NORTHCOM", startDate: "2026-10-01", endDate: "2027-01-01" })).statusCode, 201);

  const bytes = Buffer.from("Harborline statement of work notes");
  const start = await a.send("POST", `/api/clients/${client.id}/files`, { filename: "Harborline-SOW.txt", size: bytes.length });
  assert.equal(start.statusCode, 200, start.body);
  const { fileId, chunkSize, chunkCount } = start.json();
  for (let seq = 0; seq < chunkCount; seq++) {
    const slice = bytes.subarray(seq * chunkSize, Math.min(bytes.length, (seq + 1) * chunkSize));
    assert.equal((await a.send("PUT", `/api/client-files/${fileId}/chunks/${seq}`, { data: slice.toString("base64") })).statusCode, 200);
  }
  const sha = createHash("sha256").update(bytes).digest("hex");
  assert.equal((await a.send("POST", `/api/client-files/${fileId}/complete`, { sha256: sha })).statusCode, 200);

  assert.equal((await a.send("PUT", `/api/pursuits/o1/client`, { client_id: client.id })).statusCode, 200);

  const body = (await a.get("/api/search?q=harborline&limit=25")).json();
  assert.deepEqual(body.groups.map((g: any) => g.type), ["pursuits", "partners", "contacts", "clients", "followups", "responses", "roadmap", "files", "activity"]);
  assert.equal(groupOf(body, "clients").items[0].title, "Harborline Defense Systems");
  assert.equal(groupOf(body, "clients").items[0].href, `#/clients/${client.id}`);
  assert.equal(groupOf(body, "followups").items[0].title, "Harborline check-in call");
  assert.equal(groupOf(body, "responses").items[0].title, "Harborline RFI packet");
  assert.equal(groupOf(body, "roadmap").items[0].title, "Harborline Radar Pod");
  assert.equal(groupOf(body, "files").items[0].title, "Harborline-SOW.txt");
  assert.equal(groupOf(body, "files").items[0].sub, "Harborline Defense Systems");
  assert.equal(body.groups.at(-1).type, "activity");

  // Activity is matched on the stored summary ("client #N"); the display title resolves the name.
  const act = groupOf((await a.get("/api/search?q=Assigned%20pursuit&type=activity&limit=25")).json(), "activity")
    .items.find((i: any) => /client/.test(i.title));
  assert.ok(act, "an activity line mentioning the client is present");
  assert.match(act.title, /client "Harborline Defense Systems"/);
  assert.equal(act.title.includes("client #"), false, "raw client ids are resolved for display");

  const memberClient = (await m.send("POST", "/api/clients", { name: "Zephyrine Member Client" })).json();
  const hidden = groupOf((await m.get("/api/search?q=harborline")).json(), "clients");
  assert.equal(hidden.total, 0, "Member does not see Admin's client");
  assert.equal(groupOf((await m.get("/api/search?q=zephyrine%20member")).json(), "clients").items[0].id, String(memberClient.id));
  assert.equal(groupOf((await m.get("/api/search?q=Harborline-SOW")).json(), "files").total, 0, "Member does not see files on a hidden client");

  const off = await setup({ clientsEnabled: false, clientFilesEnabled: false });
  const offA = await login(off.app, ADMIN);
  const offBody = (await offA.get("/api/search?q=sample")).json();
  assert.equal(offBody.groups.some((g: any) => g.type === "clients" || g.type === "files"), false);
});

test("search silos contacts by client visibility when clientsEnabled; unsiloed when off", async () => {
  const { app, db } = await setup({ clientsEnabled: true });
  await addUser(db, "mia@example.com", "Member");
  const a = await login(app, ADMIN);
  const m = await login(app, "mia@example.com");

  const client = (await a.send("POST", "/api/clients", { name: "Nimbus Silo Client" })).json();
  const hidden = await a.send("POST", "/api/contacts", { name: "Quillan Hidden Contact", client_id: client.id });
  assert.equal(hidden.statusCode, 201, hidden.body);
  const bare = await a.send("POST", "/api/contacts", { name: "Quillan Open Contact" });
  assert.equal(bare.statusCode, 201, bare.body);

  const adminHit = groupOf((await a.get("/api/search?q=quillan%20hidden")).json(), "contacts");
  assert.equal(adminHit.total, 1);
  assert.equal(adminHit.items[0].title, "Quillan Hidden Contact");

  const memberHidden = groupOf((await m.get("/api/search?q=quillan%20hidden")).json(), "contacts");
  assert.equal(memberHidden.total, 0, "Member does not see contact on Admin's client");
  assert.equal(memberHidden.items.length, 0);

  const memberBare = groupOf((await m.get("/api/search?q=quillan%20open")).json(), "contacts");
  assert.equal(memberBare.total, 1, "contact with no client stays visible");
  assert.equal(memberBare.items[0].title, "Quillan Open Contact");

  const off = await setup({ clientsEnabled: false });
  await addUser(off.db, "mia@example.com", "Member");
  const offA = await login(off.app, ADMIN);
  const offM = await login(off.app, "mia@example.com");
  // With clients off, create a contact (client_id ignored) and confirm Member search is unsiloed.
  const offContact = await offA.send("POST", "/api/contacts", { name: "Quillan Flagsoff Contact", client_id: 1 });
  assert.equal(offContact.statusCode, 201);
  const offHit = groupOf((await offM.get("/api/search?q=quillan%20flagsoff")).json(), "contacts");
  assert.equal(offHit.total, 1, "clientsEnabled false leaves contacts unsiloed");
  assert.equal(offHit.items[0].title, "Quillan Flagsoff Contact");
});
