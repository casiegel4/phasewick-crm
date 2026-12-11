// Chat Home shell (AGENT-B): static assertions on chat-home.js / chat-home-theme.js for the Claude-like shell —
// topbar reparenting, New/Search rows, account menu, theme default, composer, and no disclaimer / mic / voice.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");

test("chat-home.js + chat-home-theme.js + chat-home-md.js pass node --check", () => {
  execFileSync(process.execPath, ["--check", path.join(PUBLIC, "chat-home.js")]);
  execFileSync(process.execPath, ["--check", path.join(PUBLIC, "chat-home-theme.js")]);
  execFileSync(process.execPath, ["--check", path.join(PUBLIC, "chat-home-md.js")]);
});

test("disclaimer / #49 placeholders gated on chat-copy; main placeholder present; no mic/voice/speech UI", () => {
  const js = read("chat-home.js");
  const css = read("chat-home.css");
  assert.match(js, /How can I help you today\?/);
  assert.match(js, /chatCopyOn|A\.legacy\("chat-copy"\)|legacy\("chat-copy"\)/);
  assert.match(js, /Chat Home answers from CRM data you can see, and can be wrong/);
  assert.match(js, /ch-composer-disclaimer/);
  assert.match(css, /ch-composer-disclaimer/);
  assert.doesNotMatch(js, /\bmic(?:rophone)?\b/i);
  assert.doesNotMatch(js, /\bvoice\b/i);
  assert.doesNotMatch(js, /\bspeech\b/i);
  assert.doesNotMatch(css, /\bmic(?:rophone)?\b/i);
  assert.doesNotMatch(css, /\bvoice\b/i);
});

test("New chat sidebar label defaults to New; chat-copy restores New chat; Attach picker preserved", () => {
  const js = read("chat-home.js");
  assert.match(js, /newChatLabel\(\)/);
  assert.match(js, /"New chat"/);
  assert.match(js, /"New"/);
  assert.match(js, /aria-label", ATTACH_LABEL/);
  assert.match(js, /Attach a pursuit or client/);
  assert.doesNotMatch(js, /Attachments are coming soon/);
  assert.doesNotMatch(js, /Attachments are not available yet/);
  assert.doesNotMatch(js, /aria-disabled", "true"/);
  assert.match(js, /\/api\/search\?q=/);
  assert.match(js, /attachments/);
  assert.match(js, /Enter.*Shift|!e\.shiftKey/);
});

test("Settings is hidden from the sidebar nav by default; settings-nav keeps it; #/settings stays in the account menu", () => {
  const js = read("chat-home.js");
  const css = read("chat-home.css");
  assert.match(js, /href="#\/settings"/);
  assert.match(js, /id="ch-settings-link"/);
  assert.match(css, /:not\(\.legacy-settings-nav\) #nav a\[href="#\/settings"\]/);
  assert.match(css, /display:\s*none/);
});

test("theme default is dark with Light/Dark/System options; PUT /api/me/prefs is used", () => {
  const themeJs = read("chat-home-theme.js");
  const js = read("chat-home.js");
  assert.match(themeJs, /bd-theme-pref/);
  assert.match(themeJs, /return "dark"/);
  assert.match(themeJs, /"light"|"dark"|"system"/);
  assert.match(js, /data-theme-pref="light"/);
  assert.match(js, /data-theme-pref="dark"/);
  assert.match(js, /data-theme-pref="system"/);
  assert.match(js, /PUT",\s*"\/api\/me\/prefs"/);
  assert.match(js, /GET",\s*"\/api\/me\/prefs"/);
  assert.match(js, /BDTheme/);
});

test("shell reparents top-search and qc-wrap; floating rail-toggle; logout action", () => {
  const js = read("chat-home.js");
  assert.match(js, /#top-search|top-search/);
  assert.match(js, /qc-wrap|ch-qc-float/);
  assert.match(js, /rail-toggle|ch-rail-float/);
  assert.doesNotMatch(js, /customize-nav/);
  assert.match(js, /data-action="logout"/);
  assert.match(js, /Daily usage/);
  assert.match(js, /Resets at midnight UTC/);
});

test("no unescaped server/user text into innerHTML (helper discipline)", () => {
  const js = read("chat-home.js");
  assert.doesNotMatch(js, /\beval\(|new Function|document\.write/);
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^;]*\$\{\s*(?:content|text|question|title|m\.content|res\.message|c\.title|name|role)\b/);
  assert.match(js, /\.textContent\s*=/);
  assert.match(js, /BDMarkdown/);
  assert.doesNotMatch(read("chat-home-md.js"), /\.innerHTML\b/);
});

test("typing dots use ch-typing; prefers-reduced-motion handled; reveal skips on reopen", () => {
  const js = read("chat-home.js");
  const css = read("chat-home.css");
  assert.match(js, /ch-typing/);
  assert.match(css, /\.ch-typing/);
  assert.match(css, /@keyframes\s+ch-typing-dot/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(js, /prefers-reduced-motion/);
  assert.match(js, /revealAssistantMessage/);
  assert.match(js, /ch-source-chip/);
  assert.match(js, /ch-msg-avatar/);
  // D50: no hardcoded product-name fallback; meta drives the name.
  assert.match(js, /application-name/);
  assert.doesNotMatch(js, /IQ Sig/);
});

test("BDTheme resolves default dark and system via matchMedia in a tiny vm", () => {
  const code = read("chat-home-theme.js");
  const store: Record<string, string> = {};
  const doc = { documentElement: { dataset: {} as Record<string, string> } };
  const darkMq = { matches: true, addEventListener() {}, addListener() {} };
  const ctx = {
    window: {} as { BDTheme?: { get(): string; set(p: string): string; resolve(p?: string): string } },
    document: doc,
    localStorage: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v; },
    },
    matchMedia: (q: string) => {
      assert.match(q, /prefers-color-scheme:\s*dark/);
      return darkMq;
    },
  };
  vm.runInNewContext(code, ctx);
  const BD = ctx.window.BDTheme!;
  assert.ok(BD);
  assert.equal(BD.get(), "dark");
  assert.equal(BD.resolve("dark"), "dark");
  assert.equal(BD.resolve("light"), "light");
  assert.equal(BD.resolve("system"), "dark");
  assert.equal(doc.documentElement.dataset.theme, "dark");
  BD.set("light");
  assert.equal(store["bd-theme-pref"], "light");
  assert.equal(doc.documentElement.dataset.theme, "light");
  BD.set("system");
  assert.equal(doc.documentElement.dataset.theme, "dark");
});
