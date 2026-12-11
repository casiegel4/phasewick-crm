// Chat Home R3 visual fixes (CHAT_HOME_ENABLED only): AI-off copy without secret names, rail active state on chat
// pages, Pipeline list column widths + sideways scroll, account popover usage layout + rail scroll, client KPI hint,
// Settings tab strip + de-duplicated Role permissions sentence. Pure helpers run in a vm (chat-home.js exposes them as
// window.BDChatHomeUtil before it needs window.App); the rest are static checks on the gated files.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { CHAT_HOME_OFF_MSG, CHAT_HOME_AI_UNAVAILABLE_MSG } from "../src/chat.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const CHAT_HOME_FILES = ["chat-home.js", "chat-home-md.js", "chat-home-theme.js", "chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css"];

interface Util {
  safeMsg(m: unknown, fallback: string): string;
  isChatRoute(r: string): boolean;
  stripRepeatedSentence(first: unknown, later: unknown, sentence?: string): string;
  AI_OFF_MSG: string;
  AI_UNAVAILABLE_MSG: string;
  OWNER_SENTENCE: string;
}
function loadUtil(legacyTokens: string[] = []): Util {
  // Load without App so the IIFE returns after freezing BDChatHomeUtil (no document).
  // chatCopyOn() reads window.App at call time, so set legacy after the script runs.
  const ctx = { window: {} as { BDChatHomeUtil?: Util; App?: { legacy: (t: string) => boolean } } };
  vm.runInNewContext(read("chat-home.js"), ctx);
  assert.ok(ctx.window.BDChatHomeUtil, "chat-home.js exposes BDChatHomeUtil even without window.App");
  if (legacyTokens.length) {
    ctx.window.App = { legacy: (tok: string) => legacyTokens.includes(tok) };
  }
  return ctx.window.BDChatHomeUtil!;
}

// ---------- 1. AI-off copy ----------

test("1: Chat Home AI-off message is the plain admin sentence, identical in chat.ts and chat-home.js", () => {
  const U = loadUtil();
  const want = "AI features are turned off. An Admin needs to add the AI key in the site settings.";
  assert.equal(U.AI_OFF_MSG, want);
  assert.equal(CHAT_HOME_OFF_MSG, want);
  assert.equal(U.AI_UNAVAILABLE_MSG, CHAT_HOME_AI_UNAVAILABLE_MSG);
  assert.equal(CHAT_HOME_AI_UNAVAILABLE_MSG, "The AI service is unavailable right now. An Admin should check the AI key in the site settings.");
});

test("1: Chat Home secret names only appear behind LEGACY_FEATURES=chat-copy", () => {
  for (const f of CHAT_HOME_FILES) {
    const src = read(f);
    if (f === "chat-home.js") {
      assert.match(src, /ANTHROPIC_API_KEY/);
      assert.match(src, /chat-copy|chatCopyOn/);
    } else {
      assert.doesNotMatch(src, /ANTHROPIC_API_KEY/, `${f} names the key variable`);
      assert.doesNotMatch(src, /set the \w+ secret/i, `${f} tells users to set a secret`);
    }
  }
  const chatTs = fs.readFileSync(path.join(APP_ROOT, "src", "chat.ts"), "utf8");
  assert.match(chatTs, /CHAT_HOME_OFF_MSG_LEGACY/);
  assert.match(chatTs, /chat-copy/);
});

test("1: client-side safeMsg never shows a secret name by default, even if a server string carried one", () => {
  const U = loadUtil();
  const leaky = "The AI service rejected the server's key. An Admin should check ANTHROPIC_API_KEY.";
  assert.equal(U.safeMsg(leaky, "x"), U.AI_UNAVAILABLE_MSG);
  assert.equal(U.safeMsg("AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret.", "x"), U.AI_OFF_MSG);
  assert.equal(U.safeMsg("Missing FOO_BAR_TOKEN", "x"), U.AI_UNAVAILABLE_MSG);
  assert.equal(U.safeMsg("", "fallback"), "fallback");
  assert.equal(U.safeMsg(undefined, "fallback"), "fallback");
  assert.equal(U.safeMsg("The AI service is busy. Try again in a minute.", "x"), "The AI service is busy. Try again in a minute.");
  const js = read("chat-home.js");
  assert.match(js, /if \(err\.status === 503\) return safeMsg\(err\.message, aiOffMsg\(\)\)/);
  assert.match(js, /return safeMsg\(err\.message, "Could not send\. Try again\."\)/);
});

test("1: safeMsg with chat-copy still filters secret-like text; turned-off keeps #49 D21 copy", () => {
  const U = loadUtil(["chat-copy"]);
  const repro = "The AI service rejected the server's key. An Admin should check ANTHROPIC_API_KEY.";
  assert.equal(U.safeMsg(repro, "x"), U.AI_UNAVAILABLE_MSG);
  assert.doesNotMatch(U.safeMsg(repro, "x"), /ANTHROPIC_API_KEY/);
  assert.equal(
    U.safeMsg("AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret.", "x"),
    "AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret."
  );
  assert.equal(U.safeMsg("The AI service is busy. Try again in a minute.", "x"), "The AI service is busy. Try again in a minute.");
});

// ---------- 2. rail active state on chat pages ----------

test("2: on #/ and #/chat/<id> no rail nav item is current; New is current on home", () => {
  const U = loadUtil();
  assert.equal(U.isChatRoute("home"), true);
  assert.equal(U.isChatRoute("chat"), true);
  for (const r of ["respond", "dashboard", "pipeline", "followups", "settings"]) assert.equal(U.isChatRoute(r), false, r);
  const js = read("chat-home.js");
  // render + renderNav hooks both re-apply the rule.
  assert.match(js, /A\.render = function \(\) \{[\s\S]*?syncNavActive\(\);[\s\S]*?\};/);
  assert.match(js, /A\.renderNav = function \(\) \{[\s\S]*?syncNavActive\(\);/);
  assert.match(js, /if \(onChat && nav\) \$\$\("a\[aria-current\]", nav\)\.forEach\(a => a\.removeAttribute\("aria-current"\)\)/);
  assert.match(js, /if \(r === "home"\) els\.newChat\.setAttribute\("aria-current", "page"\)/);
  assert.match(js, /document\.body\.classList\.toggle\("ch-on-chat", onChat\)/);
  const css = read("chat-home.css");
  assert.match(css, /body\.chat-shell\.ch-on-chat #nav a\[aria-current\] \{ background: transparent;/);
  assert.match(css, /body\.chat-shell \.ch-new-chat\[aria-current="page"\] \{[^}]*var\(--ch-accent-soft\)/);
  // the urgent count pill on Respond-by no longer carries a tinted fill that reads as selection
  assert.match(css, /body\.chat-shell #rail \.count \{ background: transparent;/);
});

// ---------- 3. Pipeline list columns ----------

test("3: Pipeline list headers never break mid-word; floors stay; page stays scroll container (reachable col threshold, no card scroller)", () => {
  const css = read("chat-home.css");
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const block = css.slice(css.indexOf("@container view (min-width: 721px)"));
  assert.doesNotMatch(stripped, /min-width:\s*980px/);
  assert.doesNotMatch(stripped, /#pipe-results\s*>\s*\.table-wrap(?:\.ch-x-scroll)?\s*\{[^}]*overflow\s*:\s*(auto|scroll)/);
  assert.match(block, /#pipe-results \.list-table \{ table-layout: fixed;/);
  assert.match(block, /#pipe-results \.list-table th \{ white-space: nowrap; overflow-wrap: normal; word-break: normal; \}/);
  assert.match(block, /#pipe-results \.list-table td \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; overflow-wrap: normal; word-break: normal; \}/);
  assert.match(block, /td\[data-label="Agency"\] \{ min-width: 140px; \}/);
  assert.match(block, /td\[data-label="Role and route"\] \{ min-width: 160px; \}/);
  // Old unreachable 1279px hide is gone; new threshold is below #view max inner width (1280 − 2×32 = 1216).
  assert.doesNotMatch(stripped, /@container view \(max-width: 1279px\)/);
  assert.match(stripped, /@container view \(max-width: 1099px\)[\s\S]*?#pipe-results:not\(\[data-cols\]\) \.list-table \[data-col="setAside"\]/);
  assert.match(stripped, /@container view \(max-width: 1099px\)[\s\S]*?#pipe-results:not\(\[data-cols\]\) \.list-table \[data-col="cf"\]/);
  assert.match(css, /1280\s*[−-]\s*2\s*[×x*]\s*32\s*=\s*1216/);
  assert.match(css, /1100px/);
  const pages = read("chat-home-pages.css");
  assert.match(pages, /--pg-max:\s*1280px/);
  assert.match(pages, /--pg-gutter:\s*32px/);
  const js = read("chat-home.js");
  assert.doesNotMatch(js, /syncTableScroll|ch-x-scroll/);
  const client = read("client.js");
  assert.match(client, /id="pipe-results"/);
  assert.match(client, /data-col="agency">Agency</);
  assert.match(client, /data-col="setAside">Set-aside</);
  assert.match(client, /class="hide-sm">Role and route</);
  assert.match(client, /data-label="Role and route"/);
  assert.match(client, /data-pipe-cols/);
  assert.match(client, /bd-pipe-cols:/);
  assert.doesNotMatch(read("chat-home-pages.css"), /pipe-results/);
  assert.doesNotMatch(read("styles.css").replace(/\/\*[\s\S]*?\*\//g, ""), /#pipe-results\s*>\s*\.table-wrap(?:\.ch-x-scroll)?\s*\{[^}]*overflow\s*:\s*(auto|scroll)/);
});

// ---------- 4. account popover ----------

test("4: usage reads bar, then 'N of M today', then muted 'Resets at midnight UTC'; opening never scrolls the rail", () => {
  const js = read("chat-home.js");
  assert.match(js, /ch-usage-bar[\s\S]*?<div class="ch-usage-meta"><span class="ch-usage-count" id="ch-usage-text">—<\/span><span class="ch-usage-reset">Resets at midnight UTC<\/span><\/div>/);
  const css = read("chat-home.css");
  assert.match(css, /\.ch-usage-meta \{ flex-direction: column;/);
  assert.match(css, /\.ch-usage-count \{ white-space: nowrap;/);
  assert.match(css, /\.ch-usage-reset \{ white-space: nowrap;[^}]*color: var\(--ch-muted\)/);
  assert.match(css, /#shell\.ch-collapsed \.ch-account-menu \{ width: 280px; \}/);
  assert.match(css, /\.ch-rail-head \{ position: sticky; top: 0;/);
  assert.match(css, /\.ch-account-foot \{ position: sticky; bottom: 0;/);
  // focus moves with preventScroll and the rail's scrollTop is restored; no scrollIntoView on rail content
  assert.match(js, /el\.focus\(\{ preventScroll: true \}\)/);
  assert.match(js, /function openAccountMenu\(byKeyboard\) \{[\s\S]*?const keep = rail \? rail\.scrollTop : 0;[\s\S]*?rail\.scrollTop = keep;/);
  const scrollIntoViews = js.match(/scrollIntoView/g) || [];
  assert.equal(scrollIntoViews.length, 2, "only the thread citation chip uses scrollIntoView (plus its fallback)");
});

// ---------- 5. client KPI hint ----------

test("5: client 'Target $' hint is one line with an ellipsis and the full text as a tooltip", () => {
  const clients = read("clients.js");
  assert.match(clients, /<div class="tiles kpi-strip client-kpis"(?: aria-label="Client summary")?>/);
  assert.match(clients, /<div class="label">Target \$<\/div>[\s\S]*?<div class="hint">\$\{esc\(A\.valueLabel\(\)\)\} × Target %<\/div>/);
  const ui = read("chat-home-ui.css");
  assert.match(ui, /body\.chat-shell \.client-kpis \.tile \.hint \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;[^}]*\}/);
  const js = read("chat-home.js");
  assert.match(js, /\$\$\("\.client-kpis \.tile \.hint", view\)/);
  assert.match(js, /h\.setAttribute\("title", t\)/);
});

// ---------- 6. Settings tabs + Role permissions ----------

test("6: Settings tabs stay on one scrollable row with an edge fade (phone grid unchanged)", () => {
  const css = read("chat-home.css");
  const m = /@media \(min-width: 561px\) \{([\s\S]*?)\n\}/.exec(css.slice(css.indexOf("Settings tabs: one row")));
  assert.ok(m, "tab strip rules live in a min-width: 561px block");
  assert.match(m![1]!, /\.set-tabs ul \{ flex-wrap: nowrap; overflow-x: auto;/);
  assert.match(m![1]!, /\.set-tabs li \{ flex: 0 0 auto; \}/);
  assert.match(m![1]!, /\.set-tabs ul\.ch-fade-end \{[^}]*mask-image/);
  const js = read("chat-home.js");
  assert.match(js, /ul\.classList\.toggle\("ch-fade-end"/);
  assert.match(js, /ul\.scrollLeft \+= over \+ 32/);
});

test("6: stripRepeatedSentence removes the repeated owner sentence from the intro only, idempotently", () => {
  const U = loadUtil();
  const client = read("client.js");
  // Use the real strings from client.js so a copy change there turns this into a visible no-op, not a wrong edit.
  const help = /permissions: "([^"]+)"/.exec(client)![1]!;
  const intro = /class="small muted perm-intro"[^>]*>([^<]+)<\/p>/.exec(client)![1]!;
  assert.ok(help.includes(U.OWNER_SENTENCE) && intro.includes(U.OWNER_SENTENCE), "both client.js texts carry the sentence today");
  const out = U.stripRepeatedSentence(help, intro);
  assert.ok(!out.includes(U.OWNER_SENTENCE), "intro no longer repeats it");
  assert.doesNotMatch(out, / {2}/, "no double spaces left behind");
  assert.equal(out, "Defaults keep Viewer read-only, Manager on records only, and Admin with every permission. Admins can change any role's permissions. Changes apply on each person's next request. Members can only edit or delete their own records when that right is granted.");
  assert.equal(U.stripRepeatedSentence(help, out), out, "idempotent");
  // no-op when the first text does not say it, or when the later text differs
  assert.equal(U.stripRepeatedSentence("Choose what each role can do.", intro), intro);
  assert.equal(U.stripRepeatedSentence(help, "Something else entirely."), "Something else entirely.");
  assert.equal(U.stripRepeatedSentence(undefined, intro), intro);
  // the DOM hook edits text nodes via textContent, never innerHTML, scoped to the section's own help line
  const js = read("chat-home.js");
  assert.match(js, /const help = sec && \$\("\.set-help", sec\);/);
  assert.match(js, /if \(next !== n\.textContent\) n\.textContent = next;/);
  const hook = js.slice(js.indexOf("function dedupePermIntro"), js.indexOf("function titleKpiHints"));
  assert.doesNotMatch(hook, /innerHTML/);
});

test("R3 stays gated: flag-off files untouched by these fixes; chat-home.js still passes node --check in a bare vm", () => {
  // Every R3 selector lives under body.chat-shell (chat-home.css guard in chat-home-ui.test.ts covers the file); the
  // existing flag-off copy for Ask AI and ai.ts keeps its own text.
  // FOR-28 G3: ai.ts's own copy no longer names the key variable either; it keeps its own (non-Chat-Home) text.
  assert.match(fs.readFileSync(path.join(APP_ROOT, "src", "ai.ts"), "utf8"), /Ask an Admin to check the AI setup\./);
  assert.doesNotMatch(read("styles.css"), /ch-on-chat|ch-x-scroll|ch-fade-end|ch-usage-count/);
  assert.doesNotMatch(read("client.js"), /BDChatHomeUtil|ch-on-chat/);
  loadUtil();
});
