// FOR-28 Batch 1 (UX audit G1-G13): the whole-app shell and shared pieces. Static checks on the public files where the
// change is markup or CSS, a tiny fake DOM (no jsdom) for the shared dialog guard and formatters in core.js, and
// server checks for demo mode, What's new and the AI-off wording. Mirrored in worker/test/ux-batch1.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { renderPage } from "../src/pages.js";
import { loadWhatsNew } from "../src/whats-new.js";
import { AI_KEY_REJECTED_MESSAGE, AI_OFF_MESSAGE } from "../src/ai.js";
import { SAM_NOT_CONFIGURED } from "../src/sam.js";
import { GOVWIN_NOT_CONFIGURED } from "../src/govwin.js";
import { OWNER_DEACTIVATE_MSG, OWNER_DEMOTE_MSG, OWNER_FLAG_MSG, OWNER_MUTATE_MSG } from "../src/owner.js";
import { CHAT_HOME_OFF_MSG } from "../src/chat.js";
import { ADMIN, login, setup } from "./helpers.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const PUBLIC_JS = fs.readdirSync(PUBLIC).filter(f => f.endsWith(".js"));

// ---------- a tiny fake DOM, enough for core.js's openDialog / guard / formatters ----------
type L = (e: any) => void;
class FakeEl {
  listeners: Record<string, L[]> = {};
  attrs: Record<string, string> = {};
  className = ""; innerHTML = ""; open = false; isConnected = true; inputs: FakeEl[] = []; buttons: Record<string, FakeEl> = {};
  name = ""; type = "text"; value = ""; checked = false; files: any = null; tag: string;
  constructor(tag: string) { this.tag = tag; }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t: string, f: L) { (this.listeners[t] ||= []).push(f); }
  dispatch(t: string, e: any = {}) { const ev = { type: t, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, ...e }; (this.listeners[t] || []).forEach(f => f(ev)); return ev; }
  matches(sel: string) { return this.tag !== "dialog" && sel === "input, select, textarea"; }
  closest(sel: string) { return sel === "[data-close]" && this.attrs["data-close"] !== undefined ? this : null; }
  querySelectorAll(sel: string) { return sel === "input, select, textarea" ? this.inputs : []; }
  querySelector(sel: string) { return this.buttons[sel] || null; }
  contains() { return false; }
  showModal() { this.open = true; }
  close() { if (!this.open) return; this.open = false; this.dispatch("close"); }
  remove() { this.isConnected = false; }
  focus() {}
}
function loadCore() {
  const dialogs: FakeEl[] = [];
  const document: any = {
    activeElement: null,
    body: { appendChild() {} },
    createElement: (tag: string) => {
      const el = new FakeEl(tag);
      if (tag === "dialog") {
        dialogs.push(el);
        // the confirm dialog's buttons; any dialog can answer for them
        const discard = new FakeEl("button"); discard.attrs["data-discard"] = "";
        const keep = new FakeEl("button"); keep.attrs["data-close"] = "";
        el.buttons["[data-discard]"] = discard;
        el.buttons["[data-close]"] = keep;
      }
      return el;
    },
    getElementById: () => null,
    querySelectorAll: () => []
  };
  const store: Record<string, string> = {};
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
  const window: any = {};
  const ctx = vm.createContext({ window, document, localStorage, setTimeout, clearTimeout, requestAnimationFrame: (f: any) => f(), Intl, Date });
  vm.runInContext(read("core.js"), ctx, { filename: "core.js" });
  return { A: window.App, dialogs, document };
}
const field = (name: string, value = "") => Object.assign(new FakeEl("input"), { name, value });

// ---------- G1: account chip pinned, only the middle of the rail scrolls ----------
test("G1: Chat Home wraps Recents and the nav in one scroller; the account chip sits after it", () => {
  const js = read("chat-home.js");
  const build = js.slice(js.indexOf("function buildSkeleton()"), js.indexOf("function reparentShellChrome()"));
  assert.match(build, /scroller\.className = "ch-rail-scroll";\s*scroller\.id = "ch-rail-scroll";/);
  assert.match(build, /rail\.insertBefore\(scroller, recents\);\s*scroller\.appendChild\(recents\);\s*scroller\.appendChild\(nav\);/);
  // Defensive: a leftover rail-foot node (if any) still moves into the scroller without throwing.
  assert.match(build, /if \(railFoot\) scroller\.appendChild\(railFoot\);\s*rail\.appendChild\(foot\);/);
  // nothing removed: the brand header, New, Search and the account popover are all still built
  for (const id of ["ch-brand-btn", "ch-new-chat-btn", "ch-search-row", "ch-search-btn", "ch-recents", "ch-account-btn", "ch-account-menu", "ch-settings-link"]) assert.ok(build.includes(id), id);
  // No co-brand chips in this site.
  assert.doesNotMatch(read("client.js"), /cobrand/);
  // the fixed popover follows the middle scroller too
  assert.match(js, /if \(els\.scroller\) els\.scroller\.addEventListener\("scroll", positionAccountMenu, \{ passive: true \}\);/);
});

test("G1: the rail is a non-scrolling column; only .ch-rail-scroll scrolls, and the account chip is no longer sticky inside a scroller", () => {
  const css = read("chat-home.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const tail = css.slice(css.lastIndexOf("body.chat-shell #rail { display: flex;"));
  assert.match(tail, /^body\.chat-shell #rail \{ display: flex; flex-direction: column; overflow: hidden; \}/);
  assert.match(tail, /body\.chat-shell \.ch-rail-scroll \{\s*flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;\s*overflow: hidden auto;/);
  assert.match(tail, /body\.chat-shell \.ch-account-foot \{ position: relative; bottom: auto; flex: 0 0 auto;/);
  // these come after the older sticky rules, so they win in the cascade (expanded, collapsed and mobile drawer alike)
  assert.ok(css.indexOf("body.chat-shell .ch-account-foot { position: sticky; bottom: 0;") < css.indexOf("body.chat-shell .ch-account-foot { position: relative; bottom: auto;"));
  assert.doesNotMatch(tail, /@media/, "one rule set for every rail state");
  // the popover is still fixed to the viewport, so the rail's overflow can never clip it
  assert.match(css, /body\.chat-shell \.ch-account-menu,\s*body\.chat-shell #shell\.ch-collapsed \.ch-account-menu \{\s*position: fixed;/);
});

// ---------- G2: About and privacy ----------
test("G2: the footer is one short line with an About and privacy link; the full text is kept in a template and opens in a dialog", () => {
  const html = read("index.html");
  const footer = /<footer class="footer">([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? "";
  assert.equal(footer, `{{APP_NAME}}{{FOOTER_DATA_NOTE}} <button type="button" class="link-btn footer-about" data-action="about-privacy" aria-haspopup="dialog">About and privacy</button>`);
  assert.match(html, /<template id="about-privacy-tpl"><p class="about-privacy-text">\{\{APP_NAME\}\} makes no outside calls unless an Admin enables AI help, which sends pasted notice text or pursuit details to Anthropic or OpenRouter\. With a SAM\.gov key set, it also pulls public notices from SAM\.gov\.<\/p><\/template>/);
  assert.match(html, /data-action="about-privacy" data-about-link>About and privacy<\/button>/, "classic account menu");
  assert.match(read("chat-home.js"), /<button type="button" class="ch-menu-item" id="ch-about-privacy" data-action="about-privacy" aria-haspopup="dialog">About and privacy<\/button>/, "Chat Home account popover");
  const client = read("client.js");
  assert.match(client, /A\.aboutPrivacyHtml = \(\) => \{\s*const tpl = document\.getElementById\("about-privacy-tpl"\);\s*return tpl \? tpl\.innerHTML\.trim\(\) : "";/);
  assert.match(client, /actions\["about-privacy"\] = \(\) => \{[\s\S]*?A\.openDialog\(\{ title: "About and privacy"/);
  // rendered: the app name is escaped once, nothing is left unfilled, and the footer never grows
  const page = renderPage("index.html", { appName: "Acme <CRM>", demoMode: false, publicUrl: "" });
  assert.ok(page.includes(`<footer class="footer">Acme &lt;CRM&gt; · <button`));
  assert.ok(page.includes(`<p class="about-privacy-text">Acme &lt;CRM&gt; makes no outside calls`));
  assert.ok(page.includes("public notices from SAM.gov.</p></template>"));
  assert.ok(!page.includes("OneDrive"));
  assert.ok(!page.includes("{{"));
});

// ---------- G3: demo and developer wording ----------
const SECRET_NAMES = /ANTHROPIC_API_KEY|MFA_ENCRYPTION_KEY|SAM_GOV_API_KEY|GOVWIN_[A-Z_]+|OIDC_[A-Z_*]+|OWNER_EMAIL|SEED_[A-Z_]+|ONEDRIVE_[A-Z_]+_KEY|docs\/[\w.-]+/;
// Files that may mention env-var names only behind LEGACY_FEATURES=chat-copy (#49 admin hints).
const LEGACY_CHAT_COPY_JS = new Set(["chat-home.js", "account.js", "integrations.js"]);
test("G3: no public script puts a secret / env-var name or a docs/ path on screen (except chat-copy-gated #49 hints)", () => {
  for (const f of PUBLIC_JS) {
    const src = stripComments(read(f));
    const m = SECRET_NAMES.exec(src);
    if (LEGACY_CHAT_COPY_JS.has(f) && m) {
      assert.match(src, /A\.legacy\("chat-copy"\)|chatCopyOn|legacy\("chat-copy"\)/, `${f} names ${m[0]} without chat-copy gate`);
      continue;
    }
    assert.equal(m, null, `${f} names ${m && m[0]}`);
  }
  for (const f of ["index.html", "login.html", "logout.html"]) assert.doesNotMatch(read(f), SECRET_NAMES, f);
});

test("G3: the AI-off, SAM.gov, GovWin, owner and Chat Home messages never name a secret", () => {
  for (const msg of [AI_OFF_MESSAGE, AI_KEY_REJECTED_MESSAGE, SAM_NOT_CONFIGURED, GOVWIN_NOT_CONFIGURED, OWNER_FLAG_MSG, OWNER_DEMOTE_MSG, OWNER_DEACTIVATE_MSG, OWNER_MUTATE_MSG, CHAT_HOME_OFF_MSG]) {
    assert.doesNotMatch(msg, SECRET_NAMES, msg);
    assert.doesNotMatch(msg, /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/, msg);
  }
  assert.equal(AI_OFF_MESSAGE, "AI features are turned off. Ask an Admin to turn on AI.");
  // owner.ts's own OWNER_EMAIL lines are startup log lines for whoever runs the server; its on-screen refusals are the
  // exported *_MSG constants checked above.
  for (const f of ["ai.ts", "ai-assistant.ts", "sam.ts", "govwin.ts"]) {
    const src = fs.readFileSync(path.join(APP_ROOT, "src", f), "utf8");
    const strings = (src.match(/"(?:[^"\\\n]|\\.)*"/g) || []).filter(s => / /.test(s)); // sentences only, not env lookups
    for (const s of strings) assert.doesNotMatch(s, /ANTHROPIC_API_KEY|SAM_GOV_API_KEY|GOVWIN_\*|OWNER_EMAIL|AI_ENABLED/, `${f}: ${s}`);
  }
});

test("G3: AI off keeps the same 503 with the plain wording; the status reason says the same", async () => {
  const { app } = await setup();
  const a = await login(app, ADMIN);
  const res = await a.send("POST", "/api/ai/fill-notice", { text: "A fictional notice with enough words to pass the length check." });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error, AI_OFF_MESSAGE);
  const boot = (await a.get("/api/bootstrap")).json();
  assert.equal(boot.ai.enabled, false);
});

test("G3: bootstrap carries demoMode only in demo mode, and core.js reads it through one helper", async () => {
  const { app: live } = await setup();
  assert.equal("demoMode" in (await (await login(live, ADMIN)).get("/api/bootstrap")).json(), false);
  const { app: demo } = await setup({ demoMode: true });
  assert.equal((await (await login(demo, ADMIN)).get("/api/bootstrap")).json().demoMode, true);
  const { A } = loadCore();
  assert.equal(A.demoMode(), false, "no bootstrap yet");
  A.db = { demoMode: true };
  assert.equal(A.demoMode(), true);
  A.db = { sampleNotices: true };
  assert.equal(A.demoMode(), false, "sample notices alone are not demo mode");
});

test("G3: every demo / fictional / Phase 1 / sample sentence in the UI is behind A.demoMode() (or A.legacy for import-help)", () => {
  const PHRASES = [/fictional/i, /Phase 1/, /sample records/, /sample scoring model/, /SAMPLE-(K|TO)-/];
  for (const f of PUBLIC_JS) {
    const lines = stripComments(read(f)).split("\n");
    lines.forEach((line, i) => {
      // only quoted text counts (code identifiers such as sampleNotices do not reach the screen)
      const quoted = (line.match(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'/g) || []).join(" ");
      if (!PHRASES.some(p => p.test(quoted))) return;
      assert.match(line, /A\.demoMode\(\)|A\.legacy\(/, `${f}:${i + 1} shows demo wording outside demo mode: ${line.trim().slice(0, 140)}`);
    });
  }
  const client = read("client.js");
  assert.match(client, /\$\{A\.demoMode\(\) \? "numbers below are computed by the server from the sample records\." : "numbers below come from your pursuits\."\}/);
  assert.match(client, /help: A\.demoMode\(\) \? "Fictional values only in Phase 1\." : ""/);
  assert.match(client, /`Share the starting password with the person directly, not by email\.\$\{A\.demoMode\(\) \? " Use fictional people only in Phase 1\." : ""\}`/);
  assert.match(client, /First row must contain column names/);
  assert.match(client, /A\.legacy\("import-help"\)/);
  assert.match(client, /Fictional data only in Phase 1/);
  // Generic placeholder (no customer or partner chrome)
  assert.match(read("roadmap.js"), /placeholder: "e\.g\. Platform name"/);
  assert.doesNotMatch(read("roadmap.js"), /SWATIS/);
});

test("G3: the What's new 'working demo on fictional data' note is demoOnly; the API leaves it out unless DEMO_MODE=1", async () => {
  const live = loadWhatsNew();
  const demo = loadWhatsNew(undefined, { demo: true });
  assert.equal(demo.length, live.length + 1);
  assert.ok(demo.some(i => /working demo on fictional data/.test(i.text)));
  assert.ok(!live.some(i => /working demo|fictional/i.test(i.text)));
  const tmp = path.join(fs.mkdtempSync(path.join(APP_ROOT, "test", ".tmp-wn-")), "wn.json");
  try {
    fs.writeFileSync(tmp, JSON.stringify({ items: [{ date: "2026-01-02", text: "Plain note." }, { date: "2026-01-03", text: "Demo note.", demoOnly: true }] }));
    assert.deepEqual(loadWhatsNew(tmp).map(i => i.text), ["Plain note."]);
    assert.deepEqual(loadWhatsNew(tmp, { demo: true }).map(i => i.text), ["Demo note.", "Plain note."]);
  } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
  const { app } = await setup();
  const items = (await (await login(app, ADMIN)).get("/api/whats-new")).json().items;
  assert.ok(!items.some((i: any) => /fictional|working demo/i.test(i.text)));
  const { app: d } = await setup({ demoMode: true });
  assert.ok((await (await login(d, ADMIN)).get("/api/whats-new")).json().items.some((i: any) => /working demo/.test(i.text)));
});

// ---------- G4: Discard changes? ----------
test("G4: closing a dialog with edits (Esc, backdrop, Cancel, X) asks Discard changes?; Keep editing keeps it open, Discard closes it", () => {
  const { A, dialogs } = loadCore();
  const title = field("title");
  const api = A.openDialog({ title: "New pursuit", body: "<form></form>", onMount: (dlg: FakeEl) => { dlg.inputs = [title]; } });
  const dlg = dialogs[0];
  assert.equal(dlg.open, true);
  title.value = "Typed title";
  dlg.dispatch("input", { target: title, isTrusted: true });
  assert.equal(api.isDirty(), true);

  // Esc: the native cancel is held back and the confirm opens on top
  const esc = dlg.dispatch("cancel");
  assert.equal(esc.defaultPrevented, true);
  assert.equal(dialogs.length, 2);
  const confirm = dialogs[1];
  assert.match(confirm.innerHTML, /<h2 id="[^"]+">Discard changes\?<\/h2>/);
  assert.match(confirm.innerHTML, /data-close autofocus>Keep editing<\/button><button type="button" class="btn danger" data-discard>Discard<\/button>/);
  // Keep editing ([data-close] in the confirm) closes only the confirm
  confirm.dispatch("click", { target: confirm.buttons["[data-close]"] });
  assert.equal(confirm.open, false);
  assert.equal(dlg.open, true);
  assert.equal(title.value, "Typed title", "nothing typed is lost");

  // Backdrop click and Cancel / X ([data-close]) ask too; Discard closes both
  dlg.dispatch("click", { target: dlg });
  assert.equal(dialogs.length, 3);
  dialogs[2].buttons["[data-discard]"].dispatch("click");
  assert.equal(dialogs[2].open, false);
  assert.equal(dlg.open, false);
});

test("G4: no prompt without edits, after typing back to the original, for programmatic fills, or on the save path", () => {
  const { A, dialogs } = loadCore();
  const open = () => {
    const f = field("name", "Start");
    const api = A.openDialog({ title: "Edit partner", body: "<form></form>", onMount: (dlg: FakeEl) => { dlg.inputs = [f]; f.value = "Filled on mount"; } });
    return { api, f, dlg: dialogs[dialogs.length - 1] };
  };
  // nothing edited: Esc closes natively, Cancel closes at once
  let x = open();
  assert.equal(x.dlg.dispatch("cancel").defaultPrevented, false);
  x.dlg.dispatch("click", { target: Object.assign(new FakeEl("button"), { attrs: { "data-close": "" } }) });
  assert.equal(x.dlg.open, false);
  const n = dialogs.length;
  // typed, then typed back: not dirty
  x = open();
  x.f.value = "changed"; x.dlg.dispatch("input", { target: x.f, isTrusted: true });
  x.f.value = "Filled on mount"; x.dlg.dispatch("input", { target: x.f, isTrusted: true });
  assert.equal(x.api.isDirty(), false);
  x.api.requestClose();
  assert.equal(x.dlg.open, false);
  assert.equal(dialogs.length, n + 1, "no confirm opened");
  // a script fill (untrusted event) is not an edit
  x = open();
  x.f.value = "set by code"; x.dlg.dispatch("input", { target: x.f, isTrusted: false });
  assert.equal(x.api.isDirty(), false);
  // the save path closes through api.close(): never asks, even with edits
  x = open();
  x.f.value = "saved"; x.dlg.dispatch("change", { target: x.f, isTrusted: true });
  assert.equal(x.api.isDirty(), true);
  const before = dialogs.length;
  x.api.close();
  assert.equal(x.dlg.open, false);
  assert.equal(dialogs.length, before, "saving never prompts");
  // dirtyGuard: false opts a dialog out (the confirm itself uses it)
  const plain = A.openDialog({ title: "Plain", body: "", dirtyGuard: false, onMount: (dlg: FakeEl) => { dlg.inputs = [field("q")]; } });
  assert.equal(plain.isDirty(), false);
});

test("G4: every form modal gets the guard through the shared helpers (formDialog, ui.dialog Cancel), and the save paths close directly", () => {
  const core = read("core.js");
  assert.match(core, /App\.formDialog = [\s\S]*?return App\.openDialog\(\{/, "formDialog builds on openDialog");
  assert.match(core, /if \(onSubmit\(vals\) !== false\) api\.close\(\);/, "a successful submit closes without asking");
  assert.match(core, /if \(dirtyGuard\) guard = App\.guardDirty\(dlg, \{ scope: \(\) => dlg\.querySelector\("\.modal-body"\) \|\| dlg \}\);/);
  assert.match(read("ui-kit.js"), /closest\("\[data-close-dialog\]"\)\) \(api\.requestClose \|\| api\.close\)\(\);/);
  assert.match(read("ui-kit.js"), /ui\.closeTopDialog = \(\) => \{ const d = A\.\$\$\("dialog\[open\]"\)\.pop\(\); if \(d\) d\.close\(\); \};/, "save paths still close directly");
  // filter boxes inside checks lists and hidden inputs never count as edits
  assert.match(core, /const DIRTY_SKIP = "\.checks-filter, \[data-no-dirty\], \[type=hidden\], \[type=button\], \[type=submit\], \[type=reset\]";/);
});

// ---------- G5: Create menu ----------
function quickCreate(o: { clients?: boolean; caps?: Record<string, boolean>; roadmap?: boolean; contracts?: boolean }) {
  const src = read("client.js");
  const qc = /^  const QUICK_CREATE = .*$/m.exec(src)![0];
  const items = /^  const quickCreateItems = \(\) => \{[\s\S]*?\n  \};$/m.exec(src)![0];
  const actions: Record<string, unknown> = {};
  if (o.roadmap !== false) actions["roadmap-new-item"] = () => {};
  if (o.contracts !== false) actions["contract-new"] = () => {};
  const A = { db: { clientsEnabled: !!o.clients }, can: (p: string) => !!(o.caps || {})[p] };
  return JSON.parse(vm.runInNewContext(`${qc}\n${items}\nJSON.stringify(quickCreateItems().map(x => x[0]))`, { A, actions, Object, JSON }));
}
test("G5: Create adds New client, New roadmap item and New contract with the same gates as their own pages; the five old items keep their order", () => {
  const base = ["new-pursuit", "new-partner", "new-contact", "rb-new", "fu-new"];
  assert.deepEqual(quickCreate({ clients: true, caps: { create: true, editRoadmap: true } }), ["new-pursuit", "new-client", ...base.slice(1), "roadmap-new-item", "contract-new"]);
  assert.deepEqual(quickCreate({ clients: false, caps: { create: true } }), [...base, "roadmap-new-item", "contract-new"], "clients off: no New client");
  assert.deepEqual(quickCreate({ clients: true, caps: {} }), base, "no create permission: nothing new");
  assert.deepEqual(quickCreate({ clients: true, caps: { create: true }, roadmap: false, contracts: false }), ["new-pursuit", "new-client", ...base.slice(1)], "only actions that exist");
  const client = read("client.js");
  assert.match(client, /let html = quickCreateItems\(\)\.map\(/);
  assert.match(client, /\$\("#qc-menu"\)\.innerHTML = html;/);
  assert.match(client, /A\.afterRefresh = \(\) => \{ try \{ syncNavPin\(\); \} catch \(e\) \{[^}]*\} if \(A\.user\) \{ syncImportMenuItems\(\); renderQuickCreate\(\); \}/, "flags from bootstrap apply after every refresh");
  assert.match(read("clients.js"), /actions\["new-client"\] = \(\) => \{\s*if \(!clientsOn\(\) \|\| !A\.can\("create"\)\) return;/);
  // New roadmap item: the company roadmap needs editRoadmap; otherwise a personal item, like the Roadmap page
  const rm = read("roadmap.js");
  assert.match(rm, /if \(A\.actions\) A\.actions\["roadmap-new-item"\] = \(\) => \{\s*if \(A\.can\("editRoadmap"\)\) openRoadmapForm\(null, \{ scope: "company" \}\);\s*else if \(A\.can\("create"\)\) openRoadmapForm\(null, \{ scope: "mine" \}\);/);
  assert.match(rm, /const scope = isEdit \? rec\.scope : opts\.scope \|\| st\.scope;/);
});

// ---------- G6: What's new ----------
function whatsNew() {
  const src = read("client.js");
  const grab = (re: RegExp) => re.exec(src)![0];
  const code = [grab(/^  const wnDate = .*$/m), grab(/^  const wnItem = .*$/m), grab(/^  A\.whatsNewHtml = \(items, unread\) => \{[\s\S]*?\n  \};$/m)].join("\n");
  const { A: core } = loadCore();
  const A: any = { fmtDay: core.fmtDay, plural: core.plural, fmtNum: core.fmtNum };
  vm.runInNewContext(code, { A, esc: core.esc, icon: (n: string, c = "i") => `<svg class="${c}" data-i="${n}"></svg>` });
  return A.whatsNewHtml;
}
const NOTES = Array.from({ length: 12 }, (_, i) => ({ date: `2026-11-${String(20 - i).padStart(2, "0")}`, text: `Note ${i} <b>&</b>` }));
test("G6: with every note read, What's new is one line, 'What's new, N notes', that expands the full list; unread shows the full box", () => {
  const html = whatsNew();
  const line = html(NOTES, false);
  assert.match(line, /^<div class="grow wn-collapsed"><button type="button" class="link-btn wn-line" data-action="toggle-whats-new-line" aria-expanded="false" aria-controls="wn-all">/);
  assert.match(line, /<span>What's new, 12 notes<\/span><\/button><ul id="wn-all" hidden>/);
  assert.equal((line.match(/<li>/g) || []).length, 12, "every note is still there, in the collapsed list");
  assert.ok(line.includes("Note 0 &lt;b&gt;&amp;&lt;/b&gt;"), "note text escaped");
  assert.ok(line.includes('<time datetime="2026-11-20">Nov 20, 2026</time>'), "shared short date");
  assert.doesNotMatch(line, /dismiss-whats-new/);
  const full = html(NOTES, true);
  assert.match(full, /^<div class="grow"><h2>What's new<\/h2>/);
  assert.equal((full.match(/<li>/g) || []).length, 3, "the latest 3 show");
  assert.equal((full.match(/<li hidden data-more>/g) || []).length, 9);
  assert.match(full, /data-action="toggle-whats-new" aria-expanded="false">Show all \(12\)/);
  assert.match(full, /data-action="dismiss-whats-new" aria-label="Dismiss what's new" title="Mark as read"/);
  assert.match(html(NOTES.slice(0, 1), false), /What's new, 1 note</);
});

test("G6: read state uses the existing per-user key; dismiss marks read and collapses (never hides the notes for good); the line toggles its list", () => {
  const client = read("client.js");
  assert.match(client, /const whatsNewKey = \(\) => `iqsig-whats-new-dismissed:\$\{A\.user\.id\}`;/);
  assert.match(client, /paintWhatsNew\(dismissed !== stamp\);\s*whatsNewReady = true;/, "loaded either way; unread decides the shape");
  assert.match(client, /actions\["toggle-whats-new-line"\] = \(\) => \{[\s\S]*?btn\.setAttribute\("aria-expanded", String\(open\)\);\s*list\.hidden = !open;/);
  assert.match(client, /actions\["dismiss-whats-new"\] = \(\) => \{\s*const box = \$\("#whats-new"\);\s*try \{ localStorage\.setItem\(whatsNewKey\(\), box\.dataset\.stamp \|\| ""\); \}/);
  const css = read("styles.css");
  assert.match(css, /\.whats-new\.wn-is-collapsed \{ padding-top: var\(--sp-2\); padding-bottom: var\(--sp-2\);/);
  // the caret's turn is covered by the one global reduced-motion block (no transitions at all)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ transition: none !important;/);
  assert.match(read("chat-home-pages.css"), /body\.chat-shell \.whats-new\.wn-is-collapsed \{ padding-top: 6px; padding-bottom: 6px; \}/);
});

// ---------- G9: sign-in look ----------
test("G9: with Chat Home on, sign-in and signed-out pages get the product tokens and theme but the same markup and script", () => {
  const base = { appName: "Sample CRM", demoMode: false, publicUrl: "" };
  for (const page of ["login.html", "logout.html"] as const) {
    const on = renderPage(page, { ...base, chatHomeEnabled: true });
    const off = renderPage(page, { ...base, chatHomeEnabled: false });
    const body = (h: string) => h.slice(h.indexOf("<main")).replace(/\?v=[0-9a-f]+/g, "");
    assert.equal(body(on), body(off), `${page}: same fields, links, MFA steps and script`);
    assert.match(on, /<body class="chat-shell auth-shell">/);
    assert.match(on, /<link rel="stylesheet" href="\/chat-home-dark\.css(\?v=[0-9a-f]+)?">/);
    assert.match(on, /<script src="\/chat-home-theme\.js(\?v=[0-9a-f]+)?"><\/script>/);
    assert.doesNotMatch(on, /\/chat-home\.js|\/chat-home-md\.js|\/chat-home\.css|\/chat-home-pages\.css/);
    assert.doesNotMatch(off, /chat-shell|chat-home/);
  }
  const login = renderPage("login.html", { ...base, chatHomeEnabled: true });
  for (const id of ["login-form", "email", "password", "login-btn", "login-sso", "login-sso-btn", "login-show-password", "mfa-form", "mfa-code", "enroll-form", "enroll-code", "recovery-box", "login-continue", "login-signout"]) assert.ok(login.includes(`id="${id}"`), id);
  assert.match(login, /<script src="\/login\.js(\?v=[0-9a-f]+)?"><\/script>/);
  // the auth card picks up the chat-shell tokens and card styling that already exist for the password gate
  assert.match(read("chat-home-dark.css"), /html\[data-theme="dark"\] body\.chat-shell \.auth-card \{/);
  assert.match(read("chat-home-dark.css"), /body\.chat-shell \{\s*accent-color: var\(--primary\);\s*--primary: #035d68;/);
});

// ---------- G10: tap targets and small text ----------
test("G10: coarse pointers get 40-44px targets (with an invisible hit area for text buttons) and small labels are at least 12px", () => {
  const css = read("styles.css");
  const tail = css.slice(css.indexOf("/* ---------- FOR-28 G10"));
  assert.match(tail, /\.kpi-cap, \.pl-head, \.pl-held, \.pl-sep, \.cols-labels, \.donut b small, \.why-total small, \.perm-note, \.ai-tag, \.col-maps-to,\s*\.gs-head, \.gresults \.kind, \.rm-tick, \.nav-eyebrow \{ font-size: 12px; \}/);
  // touch sizes join the one consolidated coarse-pointer block (dark-print-motion.test.ts keeps it to one)
  const coarse = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(coarse, /\.link-btn \{ position: relative; \}\s*\.link-btn::after \{ content: ""; position: absolute; inset: -12px -6px; \}/);
  assert.match(coarse, /\.dnd-handle \{ min-width: 44px; min-height: 44px; \}/);
  assert.match(coarse, /\.whats-new \.wn-line \{ min-height: 44px; \}/);
  // the existing 44px rules for buttons, check circles and chip x's stay
  assert.match(css, /@media \(pointer: coarse\) \{\s*\/\* every tap target is at least 44px \*\/[\s\S]*?\.icon-btn, \.check-btn, \.fchip-x, \.perm-toggle, \.toast-x, \.rec-act-ic \{ width: 44px; height: 44px; \}/);
  const ui = read("chat-home-ui.css");
  const chTail = ui.slice(ui.indexOf("FOR-28 G10"));
  assert.match(chTail, /body\.chat-shell :is\(\.kpi-cap, \.gs-head,[^)]*\) \{ font-size: 12px; \}/);
  assert.match(chTail, /@media \(pointer: coarse\) \{\s*body\.chat-shell :is\(\.ch-new-chat, \.ch-search-btn, \.ch-recent-item, \.ch-account-btn, \.ch-menu-item,[^)]*\) \{ min-height: 44px; \}\s*body\.chat-shell :is\(\.ch-chat-opts, \.ch-collapse-btn, \.ch-attach-btn, \.ch-send-btn\) \{ width: 40px; height: 40px; \}/);
  // only coarse pointers change size; nothing under 12px is introduced
  assert.doesNotMatch(tail + chTail, /font-size: (?:[0-9]|1[01])(?:\.\d+)?px/);
});

// ---------- G12: delete client (FOR-28 C5: Delete lives in Edit client via confirmDeleteClient) ----------
test("G12: a client with pursuits gets the reason and a way to its pursuits, with Delete disabled; a late 409 shows one clear message", () => {
  const js = read("clients.js");
  const start = js.indexOf("function confirmDeleteClient(");
  const end = js.indexOf("\n  function ", start + 1);
  const handler = js.slice(start, end > start ? end : undefined);
  assert.match(handler, /if \(pursuitCount > 0\) \{/);
  assert.match(handler, /You can't delete <strong>\$\{esc\(client\.name\)\}<\/strong> yet\. Unassign its \$\{esc\(n\)\} first, then delete the client\./);
  assert.match(handler, /<button type="button" class="btn danger" disabled aria-disabled="true" aria-describedby="client-del-why">Delete<\/button>/);
  assert.match(handler, /data-client-del-show autofocus>Show pursuits<\/button>/);
  assert.match(handler, /const tab = el\.querySelector\('#client-tabs \[data-tab="pursuits"\]'\);\s*if \(tab\) \{ tab\.click\(\); tab\.focus\(\); \}/);
  assert.match(handler, /return;\s*\}\s*A\.confirm\(\{/, "clients with no pursuits keep the old confirm");
  assert.match(handler, /err && err\.status === 409 \? `\$\{client\.name\} still has pursuits assigned\. Unassign them first, then delete the client\.`/);
  // G11 (Batch 2): the success toast ("… deleted" with Undo) now comes from A.undoableDelete; the handler keeps one toast for failure.
  assert.equal((handler.match(/A\.toast\(/g) || []).length, 1, "one toast on failure; no inline copy");
  assert.match(handler, /A\.undoableDelete\(\{/);
  assert.match(js, /data-client-delete/);
});

// ---------- G13: one date and money format ----------
test("G13: one short date, one date-and-time stamp and one money format, used by the pages that had their own", () => {
  const { A } = loadCore();
  assert.equal(A.fmtDay("2026-12-05"), "Dec 5, 2026");
  assert.equal(A.fmtDay("2025-01-31"), "Jan 31, 2025");
  assert.equal(A.fmtDay(""), "");
  assert.equal(A.fmtDay("not a date"), "");
  assert.match(A.fmtStamp("2026-12-05T15:04:00"), /^Dec 5, 2026, 3:04\s?PM$/);
  assert.equal(A.fmtStamp(""), "");
  assert.equal(A.money(1200), "$1,200");
  assert.equal(A.money(1200.5), "$1,200.50", "cents always two digits, same as fmtMoney");
  assert.equal(A.money(1250000), A.fmtMoney(1250000));
  assert.equal(A.money(undefined), "$0");
  assert.match(read("contracts.js"), /const money = v => \(v == null \|\| v === "" \|\| !isFinite\(Number\(v\)\) \? "" : A\.fmtMoney\(Number\(v\)\)\);\s*const day = iso => \(A\.isISO\(iso\) \? A\.fmtDay\(iso\) : ""\);/);
  assert.match(read("client.js"), /const fmtStamp = iso => A\.fmtStamp\(iso\);/);
  assert.match(read("integrations.js"), /const stamp = iso => A\.fmtStamp\(iso\);/);
  assert.match(read("account.js"), /const when = iso => A\.fmtDay\(iso\);/);
  assert.doesNotMatch(read("core.js"), /App\.money = n => "\$" \+/);
});
