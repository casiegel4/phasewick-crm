import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Redesign step 12: AI polish. Reads the public files (no jsdom).
const PUBLIC = fileURLToPath(new URL("../../app/public/", import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const client = read("client.js");
const css = read("styles.css");
const at = client.indexOf("const aiNoticePanel");
const PANEL = client.slice(at, client.indexOf("\n  };\n", at));

test("New pursuit: the AI assist row has a sparkle, title, one-line help and the existing toggle with aria-expanded", () => {
  assert.ok(at > 0);
  assert.match(PANEL, /class="ai-row"/);
  assert.match(PANEL, /class="ai-spark" aria-hidden="true">\$\{icon\("ai"\)\}/);
  assert.match(PANEL, /<strong class="ai-title">Fill from a notice<\/strong>/);
  assert.match(PANEL, /class="small muted">Paste a notice and AI proposes values for this form\./);
  assert.match(PANEL, /class="btn ghost sm ai-toggle" aria-expanded="false" aria-controls=/);
  assert.match(PANEL, /toggle\.setAttribute\("aria-expanded", String\(open\)\)/);
});

test("expanded region: textarea, Fill form button, the Anthropic data note and the review-then-save helper", () => {
  assert.match(PANEL, /<textarea id=/);
  assert.match(PANEL, />Fill form<\/button>/);
  assert.match(PANEL, /The pasted text is sent to Anthropic or OpenRouter to read it\./);
  assert.match(PANEL, /Nothing is saved until you review and save\./);
  assert.match(PANEL, /\/api\/ai\/fill-notice/);
});

test("AI off: the same row shows 'AI help is off (no API key set)' as a neutral tag and no controls", () => {
  // Batch 3: the panel goes before the first fieldset's parent (the form, or the first step of New pursuit).
  const off = PANEL.slice(0, PANEL.indexOf("(anchor && anchor.parentNode ? anchor.parentNode : form).insertBefore(panel, anchor);"));
  assert.ok(off.length > 0);
  assert.match(off, /<span class="tag neutral plain" title="AI help is off \(no API key set\)">AI help is off \(no API key set\)<\/span>/);
  assert.doesNotMatch(off, /<button|<textarea/);
});

test("loading: a spinner goes into the button with aria-busy, errors show in an inline bad alert", () => {
  assert.match(PANEL, /run\.setAttribute\("aria-busy", "true"\)/);
  assert.match(PANEL, /run\.removeAttribute\("aria-busy"\)/);
  assert.match(PANEL, /s\.className = "spinner"; s\.setAttribute\("aria-hidden", "true"\)/);
  assert.match(PANEL, /class="alert bad ai-error" role="alert" hidden/);
  assert.match(PANEL, /errText\.textContent = msg/);
  assert.match(css, /^\.alert\.bad \{/m);
  assert.match(css, /^\.spinner \{/m);
});

test("filled fields get an AI tag beside the label and the pale orange background until edited", () => {
  assert.match(PANEL, /tag\.className = "ai-tag"; tag\.title = [^;]*; tag\.textContent = "AI"/);
  assert.match(PANEL, /wrap\.classList\.add\("ai-filled"\)/);
  assert.match(PANEL, /t\.classList\.remove\("ai-filled"\)/);
  assert.match(PANEL, /form\.addEventListener\("input", clearAi\)/);
  assert.match(PANEL, /form\.addEventListener\("change", clearAi\)/);
  assert.match(css, /\.field\.ai-filled input:not\(\[type="checkbox"\]\), \.field\.ai-filled select, \.field\.ai-filled textarea \{ background: var\(--orange-soft\); \}/);
});

test("orange text always uses --orange-ink; --orange is only a dot, fill, border or icon-on-fill color", () => {
  for (const line of css.split("\n")) {
    if (/(^|[;{\s])color:\s*var\(--orange\)/.test(line)) assert.fail(`orange text color: ${line.trim()}`);
  }
  assert.match(css, /\.ai-tag \{[^}]*color: var\(--orange-ink\)/);
  assert.match(css, /\.ai-spark \{[^}]*color: var\(--orange-ink\)/);
  assert.match(css, /^\.tag\.ai \{[^}]*color: var\(--orange-ink\)/m);
});

test("AI numbers appear only on the record page, the preview panel and Best matches; tables and boards show the official score alone", () => {
  assert.equal((client.match(/ai: true/g) || []).length, 3, "record header tag, Best matches aiTag, preview pvAiTag");
  assert.match(client, /const pvAiTag = p => /);
  assert.match(client, /tagsHtml: `\$\{stageBadge\(p\.stage\)\}\$\{scoreBadge\(p\)\}\$\{pvAiTag\(p\)\}/);
  const scoreBadgeAt = client.indexOf("const scoreBadge");
  const scoreBadgeDef = client.slice(scoreBadgeAt, client.indexOf("\n", scoreBadgeAt));
  assert.doesNotMatch(scoreBadgeDef, /aiSuggestion/);
  const board = client.slice(client.indexOf("// Compact board card"), client.indexOf("// The board hint"));
  assert.doesNotMatch(board, /aiSuggestion|pvAiTag|ai: true/);
});

test("the AI suggestion card title and the disclosure stay exactly as they were", () => {
  assert.match(client, /"AI suggestion \(not the official score\)"/);
  assert.match(client, /Suggest sends this pursuit's details, its notes and its match score to Anthropic or OpenRouter\./);
  assert.match(client, /A second opinion from AI\. The official match score above is not changed\./);
});
