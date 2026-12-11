import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Runs the real public/integrations.js and public/contracts.js in a node vm against a tiny fake App. The path resolves from
// app/test and worker/test alike.
const PUBLIC = new URL("../../app/public/", import.meta.url);
const read = (f: string) => fs.readFileSync(new URL(f, PUBLIC), "utf8");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SET_ASIDES = [{ code: "SBA", label: "Total Small Business Set-Aside (FAR 19.5)" }];
const status = (configured: boolean, govwin: Record<string, unknown> = {}) => ({
  sam: { configured, reason: configured ? "" : "SAM.gov is not connected.", searches: configured ? 1 : 0, activeSearches: configured ? 1 : 0, importedNotices: 0, maxRequests: 5, pageSize: 100, maxSearches: 20,
    schedule: "Once a day at 11:00 UTC", lastSync: configured ? { at: "2026-11-09T11:00:00Z", summary: "SAM.gov sync (scheduled): 2 new pursuits, 0 already imported" } : null, setAsides: SET_ASIDES },
  govwin: { configured: false, connected: false, enabled: false, missing: ["GOVWIN_CLIENT_ID", "GOVWIN_CLIENT_SECRET", "GOVWIN_USERNAME", "GOVWIN_PASSWORD"], ...govwin }
});

function fakeApp(o: { api?: (m: string, u: string) => unknown; caps?: Record<string, unknown>; userId?: number; db?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const A: any = {
    esc, icon: (n: string) => `<svg data-i="${n}"></svg>`, actions: {}, user: { id: o.userId ?? 1 }, toasts: [] as string[],
    db: { contracts: [], pursuits: [], partners: [], ...o.db },
    api: async (m: string, u: string) => { calls.push(`${m} ${u}`); return o.api ? o.api(m, u) : {}; },
    get: (kind: string, id: string) => (({ contract: A.db.contracts, pursuit: A.db.pursuits, partner: A.db.partners } as any)[kind] || []).find((r: any) => r.id === id),
    can: (perm: string, rec?: any) => { const v = (o.caps || {})[perm]; return v === "own" ? !!rec && rec.createdBy === (o.userId ?? 1) : v === true; },
    isISO: (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s || ""), fmtDate: (s: string) => `D:${s}`, plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`,
    byDate: (k: string) => (a: any, b: any) => String(a[k]).localeCompare(String(b[k])), unique: (a: string[]) => Array.from(new Set(a.filter(Boolean))),
    toast: (m: string) => A.toasts.push(m), announce() {},
    ui: { save: async (p: Promise<unknown>) => p, tag: (t: string, x: any = {}) => `<span class="tag ${x.tone || ""}">${esc(t)}</span>`,
      card: (c: any) => `<section id="${c.id}"><h2>${esc(c.title)}</h2><span class="sub">${esc(c.sub)}</span>${c.bodyHtml}</section>` },
    // Per-site SET_ASIDES_ENABLED: stubbed on (today's default) so these integrations tests exercise the
    // unchanged default, as before the flag existed.
    setAsidesOn: () => true,
    // core.js helpers the shared formatters and demo-mode wording use (FOR-28 G3, G13).
    demoMode: () => false, fmtDay: (s: string) => `D:${s}`, fmtMoney: (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n),
    fmtStamp: (v: string) => { const d = v ? new Date(v) : null; return d && !isNaN(+d) ? d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : ""; }
  };
  const box: any = { innerHTML: "", isConnected: true };
  A.$ = (sel: string) => (sel === "#int-results" ? box : null);
  const ctx = vm.createContext({ window: { App: A }, Object, Array, String, Number, Date, Math, encodeURIComponent, isFinite });
  vm.runInContext(read("integrations.js"), ctx, { filename: "integrations.js" });
  vm.runInContext(read("contracts.js"), ctx, { filename: "contracts.js" });
  return { A, box, calls };
}

test("Integrations with no keys: both cards say not connected, every control is disabled, and the SAM.gov routes are not asked", async () => {
  const { A, box, calls } = fakeApp({ api: () => status(false) });
  await A.integrationsSettings({});
  const html = box.innerHTML as string;
  assert.deepEqual(calls, ["GET /api/integrations"]);
  assert.match(html, /<h3>SAM\.gov opportunities<\/h3>\s*<div class="ai-status int-status"><span class="lbl">Status<\/span><span class="tag neutral">Not connected – add key<\/span>/);
  // FOR-28 G3: no secret names or doc paths on screen.
  assert.match(html, /SAM\.gov is not connected yet\. Ask whoever runs the server to add the SAM\.gov key\./);
  assert.doesNotMatch(html, /SAM_GOV_API_KEY|GOVWIN_|docs\//);
  for (const action of ["sam-search-new", "sam-sync"]) assert.match(html, new RegExp(`data-action="${action}" disabled aria-disabled="true" title="Not connected – add key"`), action);
  assert.match(html, /<h3>GovWin IQ<\/h3>\s*<div class="ai-status int-status"><span class="lbl">Status<\/span><span class="tag neutral">Not connected<\/span>/);
  assert.match(html, /data-action="govwin-test" disabled aria-disabled="true"/);
  assert.match(html, /4 settings still missing on the server\. Ask whoever runs the server to finish the setup\./, "a count, never the secret names (FOR-28 G3)");
  await A.actions["sam-sync"]("", { parentNode: null });
  A.actions["sam-search-new"]();
  assert.deepEqual(calls, ["GET /api/integrations"], "a disabled control never calls the server");
});

test("Integrations with a SAM.gov key: connected, saved searches listed and escaped, controls on, sync message readable", async () => {
  const searches = [{ id: "s1", name: "IT <img src=x onerror=alert(1)>", naics: ["541512"], setAside: "SBA", keywords: "help <b>desk</b>", postedWithinDays: 7, active: true },
    { id: "s2", name: "Paused one", naics: [], setAside: "", keywords: "", postedWithinDays: 30, active: false }];
  const { A, box, calls } = fakeApp({ api: (_m, u) => (u === "/api/integrations" ? status(true, { configured: true, missing: [] }) : searches) });
  await A.integrationsSettings({});
  const html = box.innerHTML as string;
  assert.deepEqual(calls, ["GET /api/integrations", "GET /api/integrations/sam/searches"]);
  assert.match(html, /<span class="tag ok">Connected<\/span>/);
  assert.match(html, /<span class="tag warn">Keys found – not built yet<\/span>/);
  assert.ok(!html.includes("<img src=x") && html.includes("IT &lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("Title contains: help &lt;b&gt;desk&lt;/b&gt;"));
  assert.match(html, /Total Small Business Set-Aside \(FAR 19\.5\)/);
  assert.match(html, /<tr class="closed"><td><strong>Paused one<\/strong> <span class="tag neutral">Paused<\/span>/);
  assert.match(html, /data-action="sam-sync">/);
  assert.match(html, /data-action="sam-search-edit" data-id="s1">Edit/);
  assert.doesNotMatch(html, /aria-disabled/);
  assert.match(html, /SAM\.gov sync \(scheduled\): 2 new pursuits/);
  assert.equal(A.samSyncMessage({ searches: 1, imported: 1, duplicates: 2, errors: [{ code: "rate_limited", message: "SAM.gov's request limit for this key was reached. Try again tomorrow." }], skippedRequests: 1 }),
    "1 new pursuit imported; 2 already imported; 1 request failed: SAM.gov's request limit for this key was reached. Try again tomorrow.; 1 request left for the next sync.");
  assert.equal(A.samSyncMessage({ searches: 0, imported: 0, duplicates: 0, errors: [] }), "No active saved searches, so nothing was requested from SAM.gov.");
});

const CONTRACTS = [
  { id: "c1", number: "SAMPLE-<K>-1", vehicle: "Sample IDIQ", value: 1250000.5, popStart: "2026-01-01", popEnd: "2027-12-31", status: "Active", pursuit: "o1", partner: "p1", notes: "Note <script>x</script>", createdBy: 2,
    taskOrders: [{ id: "t1", contractId: "c1", number: "TO-<1>", title: "Surge <i>help</i>", value: 250000, startDate: "2026-02-01", endDate: "2026-12-31" }] },
  { id: "c2", number: "SAMPLE-K-2", vehicle: "", value: null, popStart: "", popEnd: "", status: "Completed", pursuit: "o1", partner: "", notes: "", createdBy: 1, taskOrders: [] },
  { id: "c3", number: "OTHER", vehicle: "", value: null, popStart: "", popEnd: "", status: "Active", pursuit: "o9", partner: "", notes: "", createdBy: 1, taskOrders: [] }
];
const DB = { contracts: CONTRACTS, pursuits: [{ id: "o1", title: "Pursuit <One>" }], partners: [{ id: "p1", name: "Partner <A>" }] };

test("contracts card on a pursuit: only its contracts, values and dates shown, every value escaped, links to the partner", () => {
  const { A } = fakeApp({ db: DB, caps: { create: true, edit: true, delete: true } });
  const html = A.contractsCard("pursuit", { id: "o1" }) as string;
  assert.match(html, /<section id="rec-contracts"><h2>Contracts and task orders<\/h2><span class="sub">2 contracts<\/span>/);
  assert.ok(!html.includes("OTHER"), "contracts of other pursuits are left out");
  assert.ok(!/<script>|<i>help|<K>|<1>/.test(html), "nothing unescaped");
  assert.ok(html.includes("SAMPLE-&lt;K&gt;-1") && html.includes("TO-&lt;1&gt;") && html.includes("Surge &lt;i&gt;help&lt;/i&gt;") && html.includes("Note &lt;script&gt;x&lt;/script&gt;"));
  assert.ok(html.includes("$1,250,000.50") && html.includes("$250,000") && html.includes("PoP D:2026-01-01 to D:2027-12-31"));
  assert.match(html, /Partner: <a href="#\/partner\/p1">Partner &lt;A&gt;<\/a>/);
  assert.ok(html.indexOf("SAMPLE-&lt;K&gt;-1") < html.indexOf("SAMPLE-K-2"), "latest end date first");
  for (const a of ["contract-new\" data-pursuit=\"o1\"", "contract-edit\" data-id=\"c1\"", "contract-delete\" data-id=\"c1\"", "to-new\" data-id=\"c1\"", "to-edit\" data-id=\"t1\" data-contract=\"c1\"", "to-delete\" data-id=\"t1\" data-contract=\"c1\""]) {
    assert.ok(html.includes(`data-action="${a}`), a);
  }
  assert.match(html, /No task orders yet\./);
  const onPartner = A.contractsCard("partner", { id: "p1" }) as string;
  assert.match(onPartner, /Pursuit: <a href="#\/pursuit\/o1">Pursuit &lt;One&gt;<\/a>/);
  assert.match(onPartner, /data-action="contract-new" data-partner="p1"/);
});

test("contracts card: Viewer sees no write buttons; a Member edits only the contracts they added", () => {
  const viewer = fakeApp({ db: DB, caps: { create: false, edit: false, delete: false } }).A.contractsCard("pursuit", { id: "o1" }) as string;
  assert.doesNotMatch(viewer, /data-action="(contract-new|contract-edit|contract-delete|to-new|to-edit|to-delete)"/);
  assert.ok(viewer.includes("TO-&lt;1&gt;"), "Viewers still see task orders");
  const member = fakeApp({ db: DB, caps: { create: true, edit: "own", delete: "own" }, userId: 1 }).A.contractsCard("pursuit", { id: "o1" }) as string;
  assert.match(member, /data-action="contract-new"/);
  assert.match(member, /data-action="contract-edit" data-id="c2"/);
  assert.doesNotMatch(member, /data-action="contract-edit" data-id="c1"|data-action="to-new" data-id="c1"|data-action="to-edit"/, "c1 was added by someone else");
});

test("shell wiring: scripts after client.js, the Integrations section, the contracts card on both record pages, and the SAM.gov source link", () => {
  const index = read("index.html"), client = read("client.js");
  for (const f of ["contracts.js", "integrations.js"]) assert.ok(index.indexOf('<script src="/client.js"></script>') < index.indexOf(`<script src="/${f}"></script>`), f);
  assert.match(client, /\["integrations", "Integrations", intIcon, "set-int"\]/);
  assert.match(client, /intIcon = A\.legacy && A\.legacy\("settings-tabs"\) \? "external" : "sliders"/);
  assert.match(client, /integrations: \(\) => \(A\.integrationsSettings \? A\.integrationsSettings\(el\) : null\)/);
  assert.match(client, /\["Connections", "list", \["integrations"\]\]/, "Connections tab holds Integrations (S1)");
  assert.match(client, /A\.contractsCard \? A\.contractsCard\("pursuit", p\) : ""/);
  assert.match(client, /A\.contractsCard \? A\.contractsCard\("partner", p\) : ""/);
  assert.match(client, /rel="noopener noreferrer"/);
  assert.match(client, /const url = \/\^https:\\\/\\\/sam\\\.gov\\\//, "the source link is checked before it is drawn");
  assert.match(client, /sam_sync: \["SAM\.gov sync", "b-accent"\]/);
});
