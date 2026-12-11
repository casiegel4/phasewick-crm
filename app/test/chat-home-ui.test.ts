// Chat Home front end (CHAT_HOME_ENABLED): renderPage gating for chat-home*.css/js and body.chat-shell, plus static
// safety checks on the public files. Mirrors app/test/ai-assistant.test.ts / roadmap-flow-gate patterns, and is
// mirrored in worker/test/chat-home-ui.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { renderPage } from "../src/pages.js";
import { APP_ROOT } from "../src/config.js";
import { ADMIN, login, setup } from "./helpers.js";

const PUBLIC = path.join(APP_ROOT, "public");
const hashNorm = (s: string) => s.replace(/\?v=[0-9a-f]+/g, "?v=");

// Every stylesheet Chat Home injects, in the exact order pages.ts puts them right after styles.css.
const CHAT_HOME_CSS = ["chat-home.css", "chat-home-dark.css", "chat-home-ui.css", "chat-home-pages.css"] as const;
// Every public file the flag adds (CSS + JS); none may appear when the flag is off.
const CHAT_HOME_FILES = [...CHAT_HOME_CSS, "chat-home-theme.js", "chat-home-md.js", "chat-home.js"] as const;
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const countOf = (html: string, file: string) => (html.match(new RegExp(`/${reEsc(file)}\\?v=`, "g")) || []).length;

// Phasewick also gets its brand sheet last.
const BRAND_CSS = "chat-home-phasewick.css";
// The IQ Sig layer (app/src/brands/iqsig/ui.ts) adds its own design-system sheets and scripts with Chat Home on.
const IQSIG_UI_CSS = ["iq-tokens.css", "iq-shell.css", "iq-components.css", "iq-dashboard.css"] as const;
const IQSIG_UI_JS = ["iq-shell.js", "iq-dashboard.js"] as const;
const stripChatHome = (html: string) => [...CHAT_HOME_CSS, BRAND_CSS, ...IQSIG_UI_CSS]
  .reduce((h, f) => h.replace(new RegExp(`\\n {2}<link rel="stylesheet" href="/${reEsc(f)}\\?v=[0-9a-f]*">`), ""), html)
  .replace(new RegExp(IQSIG_UI_JS.map(f => `\\n {2}<script src="/${reEsc(f)}\\?v=[0-9a-f]*"></script>`).join("|"), "g"), "")
  .replace(/\n {2}<script src="\/chat-home-theme\.js\?v=[0-9a-f]*"><\/script>/, "")
  .replace('<body class="chat-shell">', "<body>")
  .replace(/\n {2}<script src="\/chat-home-md\.js\?v=[0-9a-f]*"><\/script>/, "")
  .replace(/\n {2}<script src="\/chat-home\.js\?v=[0-9a-f]*"><\/script>/, "");

// ---------- renderPage gating ----------

test("renderPage: flag off is byte-identical to unset (no chat-home*.css/js, no chat-shell class)", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const offExplicit = renderPage("index.html", { ...base, chatHomeEnabled: false });
  for (const f of CHAT_HOME_FILES) assert.ok(!off.includes(f), `${f} must not be served with the flag off`);
  assert.ok(!off.includes("chat-home"));
  assert.ok(!off.includes("chat-shell"));
  assert.ok(!off.includes('<body class='));
  assert.ok(off.includes("<body>"), "body tag is untouched when the flag is off");
  assert.equal(off, offExplicit, "explicit false is byte-identical to unset");
});

test("renderPage: flag on injects chat-home.css + chat-home-dark.css, chat-home-theme.js after theme.js, chat-home-md.js before chat-home.js, and body.chat-shell; stripping restores flag-off HTML", () => {
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "" };
  const off = renderPage("index.html", base);
  const on = renderPage("index.html", { ...base, chatHomeEnabled: true });

  // styles.css, then chat-home.css, chat-home-dark.css, chat-home-ui.css, chat-home-pages.css — contiguous, in that order.
  const cssChain = ["styles.css", ...CHAT_HOME_CSS].map(f => `<link rel="stylesheet" href="/${reEsc(f)}\\?v=[0-9a-f]+">`).join("\\n {2}");
  assert.match(on, new RegExp(cssChain));
  assert.match(on, /<script src="\/theme\.js\?v=[0-9a-f]+"><\/script>\n {2}<script src="\/chat-home-theme\.js\?v=[0-9a-f]+"><\/script>/);
  assert.match(on, /<script src="\/chat-home-md\.js\?v=[0-9a-f]+"><\/script>\n {2}<script src="\/chat-home\.js\?v=[0-9a-f]+"><\/script>\n<\/body>/);
  for (const f of CHAT_HOME_FILES) assert.equal(countOf(on, f), 1, `${f} injected exactly once`);
  // Every theme-dependent stylesheet sits in <head> before the early theme script finishes, so first paint is themed.
  const headEnd = on.indexOf("</head>");
  for (const f of [...CHAT_HOME_CSS, "chat-home-theme.js"]) assert.ok(on.indexOf(`/${f}?v=`) < headEnd, `${f} is in <head>`);
  assert.match(on, /<body class="chat-shell">/);
  // Phasewick: its brand sheet comes right after chat-home-pages.css, exactly once.
  assert.match(on, /<link rel="stylesheet" href="\/chat-home-pages\.css\?v=[0-9a-f]+">\n {2}<link rel="stylesheet" href="\/chat-home-phasewick\.css\?v=[0-9a-f]+">/);
  assert.equal(countOf(on, BRAND_CSS), 1);
  assert.equal(countOf(off, BRAND_CSS), 0, "flag off never loads the brand sheet");
  for (const page of ["login.html", "logout.html"] as const) {
    assert.equal(countOf(renderPage(page, { ...base, chatHomeEnabled: true }), BRAND_CSS), 1, `Phasewick ${page} gets the brand sheet`);
  }

  assert.equal(stripChatHome(on), off);
});

test("renderPage: with Chat Home on, login.html and logout.html get only the product look (tokens + components + theme), never the shell scripts", () => {
  // FOR-28 G9: sign-in matches the product (teal tokens, card style, saved theme). The chat shell's own layout CSS and
  // scripts (chat-home.css, chat-home-pages.css, chat-home.js, chat-home-md.js) never load there.
  const base = { appName: "Phasewick", demoMode: false, publicUrl: "", chatHomeEnabled: true };
  for (const page of ["login.html", "logout.html"] as const) {
    const html = renderPage(page, base);
    for (const f of ["/chat-home.css", "/chat-home-pages.css", "/chat-home.js", "/chat-home-md.js"]) assert.ok(!html.includes(`${f}?`) && !html.includes(`${f}"`), `${page}: ${f}`);
    for (const f of ["/chat-home-dark.css", "/chat-home-ui.css", "/chat-home-theme.js"]) assert.ok(html.includes(f), `${page}: ${f}`);
    assert.ok(html.includes('<body class="chat-shell auth-shell">'), page);
    const off = renderPage(page, { ...base, chatHomeEnabled: false });
    for (const f of CHAT_HOME_FILES) assert.ok(!off.includes(f), `${page} (off): ${f}`);
    assert.ok(!off.includes("chat-shell"), `${page} (off)`);
  }
});

test("public/index.html itself never names a Chat Home asset or the chat-shell class (injection is renderPage-only)", () => {
  for (const page of ["index.html", "login.html", "logout.html"]) {
    const raw = fs.readFileSync(path.join(PUBLIC, page), "utf8");
    assert.ok(!raw.includes("chat-home"), page);
    assert.ok(!raw.includes("chat-shell"), page);
  }
});

test("worker build:assets embeds every Chat Home public file byte-for-byte (run against a temp --out dir)", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "ch-assets-"));
  try {
    execFileSync(process.execPath, [path.join(APP_ROOT, "..", "worker", "scripts", "build-assets.mjs"), "--out", out], { stdio: "pipe" });
    const generated = fs.readFileSync(path.join(out, "assets.ts"), "utf8");
    for (const f of CHAT_HOME_FILES) {
      const type = f.endsWith(".css") ? "text/css; charset=UTF-8" : "application/javascript; charset=UTF-8";
      const bytes = fs.readFileSync(path.join(PUBLIC, f), "utf8");
      const line = generated.split("\n").find(l => l.startsWith(`  ${JSON.stringify("/" + f)}: `));
      assert.ok(line, `/${f} missing from the generated ASSETS map`);
      assert.ok(line.includes(`type: ${JSON.stringify(type)}`), `/${f} content type`);
      assert.ok(line.includes(`text: ${JSON.stringify(bytes)}`), `/${f} embedded bytes match app/public`);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("renderPage: chat-home.js is injected after every other conditional script (ai-assistant, roadmap-flow, welcome-email)", () => {
  const base = {
    appName: "Sample CRM", demoMode: false, publicUrl: "https://crm.example.test",
    aiAssistantEnabled: true, roadmapFlowEnabled: true, welcomeEmailEnabled: true, chatHomeEnabled: true
  };
  const html = renderPage("index.html", base);
  const others = ["ai-assistant.js", "roadmap-flow.js", "welcome-email-ui.js"].map(f => html.indexOf(f));
  const chatHome = html.indexOf("chat-home.js");
  const chatHomeMd = html.indexOf("chat-home-md.js");
  assert.ok(chatHome > -1 && others.every(i => i > -1), "every script present");
  assert.ok(chatHomeMd > -1 && chatHomeMd < chatHome, "chat-home-md.js must load before chat-home.js");
  assert.ok(others.every(i => i < chatHome), `chat-home.js must load last: ${others.join(",")} vs ${chatHome}`);
});

test("authenticated home and bootstrap: flag off has no chat-shell markup and no chatHome key; flag on has both, hash-normalized otherwise identical", async () => {
  const off = await setup();
  const a = await login(off.app, ADMIN);
  const homeOff = (await a.get("/")).body as string;
  assert.equal((await a.get("/")).statusCode, 200);
  assert.ok(!homeOff.includes("chat-home.css") && !homeOff.includes("chat-home.js") && !homeOff.includes("chat-shell"));
  for (const f of CHAT_HOME_FILES) assert.ok(!homeOff.includes(f), `${f} not served flag-off`);
  assert.equal((await a.get("/api/bootstrap")).json().chatHome, undefined);
  assert.ok(!("chatHome" in (await a.get("/api/bootstrap")).json()), "flag-off bootstrap has no chatHome key at all");

  const on = await setup({ chatHomeEnabled: true });
  const b = await login(on.app, ADMIN);
  const homeOn = (await b.get("/")).body as string;
  assert.match(homeOn, /<body class="chat-shell">/);
  for (const f of CHAT_HOME_FILES) assert.equal(countOf(homeOn, f), 1, `${f} served once flag-on`);
  assert.match(homeOn, /chat-home-theme\.js/);
  assert.match(homeOn, /chat-home-md\.js/);
  assert.match(homeOn, /<script src="\/chat-home\.js\?v=[0-9a-f]+"><\/script>\n<\/body>/);
  assert.equal((await b.get("/api/bootstrap")).json().chatHome, true);
  assert.equal(hashNorm(stripChatHome(homeOn)), hashNorm(homeOff));
});

// ---------- static safety checks on the new public files ----------

test("chat-home.js: valid syntax (node --check), no eval/Function/document.write/inline handlers, and renders server/user text via textContent/DOM nodes rather than innerHTML of that text", () => {
  const file = path.join(PUBLIC, "chat-home.js");
  execFileSync(process.execPath, ["--check", file]);
  const js = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(js, /\beval\(|new Function|document\.write|on(?:click|keydown|submit)=/i);
  assert.match(js, /\.textContent\s*=/, "uses textContent for user/server text");
  // The handful of innerHTML assignments in the file are our own static markup strings; none of them splice in
  // chat/message content, titles or question text (those always go through textContent / createTextNode above).
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^;]*\$\{\s*(?:content|text|question|title|m\.content|res\.message|c\.title)\b/);
  assert.match(js, /CHAT_ROLES/, "client gates on the same Admin/Editor/Manager roles as the server's assistantRoleOk");
  assert.match(js, /ch-typing/, "live wait state uses animated typing dots");
  assert.match(js, /BDMarkdown/, "assistant markdown goes through BDMarkdown");
  assert.match(js, /prefers-reduced-motion/, "reveal/typing honor reduced motion");
});

test("chat-home-md.js: valid syntax, no innerHTML, exposes parse for Node and render for DOM", () => {
  const file = path.join(PUBLIC, "chat-home-md.js");
  execFileSync(process.execPath, ["--check", file]);
  const js = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(js, /\.innerHTML\b/);
  assert.match(js, /BDMarkdown/);
  assert.match(js, /\bparse\b/);
  assert.match(js, /\brender\b/);
  assert.match(js, /module\.exports/);
  assert.match(js, /createTextNode|textContent/);
});

test("chat-home-theme.js: valid syntax and exposes BDTheme with dark default", () => {
  const file = path.join(PUBLIC, "chat-home-theme.js");
  execFileSync(process.execPath, ["--check", file]);
  const js = fs.readFileSync(file, "utf8");
  assert.match(js, /bd-theme-pref/);
  assert.match(js, /window\.BDTheme/);
  assert.match(js, /return "dark"/);
  assert.match(js, /prefers-color-scheme:\s*dark/);
});

test("chat-home.css: every rule is scoped under body.chat-shell (or an @-rule wrapping one), so loading it by mistake could never affect a flag-off page; respects prefers-reduced-motion", () => {
  const css = fs.readFileSync(path.join(PUBLIC, "chat-home.css"), "utf8");
  assert.ok(css.length > 500, "(sanity) file is non-trivial CSS");
  const offenders = css.split("\n").filter(line => line.includes("{") && !line.trim().startsWith("@") && !line.includes("chat-shell"));
  assert.deepEqual(offenders, [], "every selector line must mention chat-shell (directly, or via [data-theme] on the same line)");
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.ch-typing/);
  assert.match(css, /\.ch-source-chip/);
  assert.match(css, /\.ch-msg-avatar/);
});
