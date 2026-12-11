// FOR-28 Batch 1, run 3b: C3–C5, F1–F3, FU2–FU3, GC1, PC1–PC2.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const PUBLIC = path.join(APP_ROOT, "public");
const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "");

test("C3: client board collapses empty stages; open wording and Unvalued tooltip", () => {
  const clients = read("clients.js");
  assert.match(clients, /visibleCols = cols\.filter/);
  assert.match(clients, /Empty stages stay hidden/);
  assert.doesNotMatch(clients, /No pursuits in this stage/);
  assert.doesNotMatch(clients, /Counts as:/);
  assert.match(clients, /plural\(r\.openCount, "open", "open"\)/);
  assert.match(clients, /title="Unvalued pursuits/);
  assert.match(clients, /valued only/);
  assert.match(clients, /A\.legacy\("value-label"\)/);
  assert.match(clients, /excluding \$1 placeholders/);
});

test("C4: App.prompt helper; client-files rename/new folder use it", () => {
  const core = read("core.js");
  assert.match(core, /App\.prompt =/);
  assert.match(core, /data-prompt-input/);
  assert.match(core, /prompt-dialog/);
  const files = read("client-files.js");
  assert.match(files, /A\.prompt\(\{ title: "Rename folder"/);
  assert.match(files, /A\.prompt\(\{ title: "Rename file"/);
  assert.match(files, /A\.prompt\(\{ title: "New folder"/);
  assert.doesNotMatch(files, /window\.prompt/);
});

test("C5: Delete inside Edit client; empty tabs show one button set", () => {
  const clients = read("clients.js");
  assert.match(clients, /FOR-28 C5: Delete lives inside Edit client/);
  assert.match(clients, /afterMount: \(dlg, form, api\) =>/);
  assert.match(clients, /data-client-delete/);
  assert.match(clients, /confirmDeleteClient/);
  // Header actions no longer include a standalone Delete button next to Edit
  assert.doesNotMatch(clients, /data-client-edit>[\s\S]*?data-client-delete/);
  assert.match(clients, /FOR-28 C5: empty state shows one set of buttons/);
  assert.match(clients, /FOR-28 C5: empty state shows one Add button/);
});

test("F1: financial tiles use compact money with full value on title/aria-label", () => {
  const client = read("client.js");
  assert.match(client, /finTileMoney/);
  assert.match(client, /A\.charts\.compactMoney/);
  assert.match(client, /aria-label="\$\{esc\(`\$\{t\.label\}: \$\{t\.money\.full\}`\)\}"/);
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.fin-tiles \.tile \.label \{ overflow-wrap: anywhere/);
  assert.match(css, /\.fin-tiles \.tile \.value \{[^}]*text-overflow: ellipsis/);
});

test("F2: chart legend swatches match bar series colors (including chat-shell)", () => {
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.chart-swatch\.chart-bar-a \{ background: var\(--c1\); \}/);
  assert.match(css, /\.chart-swatch\.chart-bar-b \{ background: var\(--orange\); \}/);
  const dark = stripComments(read("chat-home-dark.css"));
  assert.match(dark, /body\.chat-shell \.chart-swatch\.chart-bar-b \{\s*background: var\(--orange\);/);
  assert.match(dark, /html\[data-theme="dark"\] body\.chat-shell \.chart-swatch\.chart-bar-b \{\s*background: var\(--orange\);/);
  // Must not force every swatch to teal under chat-shell
  assert.doesNotMatch(dark, /body\.chat-shell \.chart-swatch \{\s*background: var\(--c1\);/);
});

test("F3: How these numbers work disclosure; Unvalued; no computed server-side", () => {
  const client = read("client.js");
  assert.match(client, /How these numbers work/);
  assert.match(client, /details class="fin-how"/);
  assert.match(client, /unvaluedWord|counts as \$\{unvaluedWord\(\)\}|Unvalued/);
  assert.doesNotMatch(client, /computed server-side/);
  assert.match(client, /A\.legacy\("value-label"\)/);
  assert.match(client, /unvaluedWord\(\)/);
  assert.match(client, /"Unvalued"/);
});

test("FU2: follow-up form Link to one of these section + helper + validation", () => {
  const fu = read("followups.js");
  assert.match(fu, /section: "Link to one of these"/);
  assert.match(fu, /Required: choose a partner, contact, or pursuit\./);
  assert.match(fu, /Link to a partner, contact, or pursuit\./);
  assert.match(fu, /leadKey/);
});

test("FU3: follow-up done toast offers Undo via the done API", () => {
  const client = read("client.js");
  const core = read("core.js");
  const css = stripComments(read("styles.css"));
  assert.match(client, /FOR-28 FU3/);
  assert.match(client, /label: "Undo"/);
  assert.match(client, /Follow-up done\. Undo available\./);
  assert.match(client, /focusAction: focusUndo/);
  assert.match(client, /done: false.*"Follow-up reopened"/);
  assert.match(core, /t\.setAttribute\("role", "status"\)/);
  assert.match(core, /opts\.focusAction/);
  assert.match(css, /\.toast-btn \{[^}]*min-height:\s*32px/);
});


test("PC1: Partners/Contacts type chips hidden; tabs remain", () => {
  const client = read("client.js");
  assert.match(client, /typeChip\.hidden = true/);
  assert.match(client, /kindChip\.hidden = true/);
  assert.match(client, /filterChip\("type", "Partner type"/);
  assert.match(client, /filterChip\("kind", "Contact type"/);
  assert.match(client, /presets: \[\{ key: "all", label: "All" \}, \.\.\.A\.PARTNER_TYPES/);
});

test("PC2: edit icons, … Export/Import menu, shorter search, hide empty columns", () => {
  const client = read("client.js");
  assert.match(client, /data-action="list-io-menu"/);
  assert.match(client, /listIoMenuBtn\("partners"\)/);
  assert.match(client, /listIoMenuBtn\("contacts"\)/);
  assert.match(client, /label: "Import CSV"/);
  assert.match(client, /placeholder="Search partners"/);
  assert.match(client, /placeholder="Search contacts"/);
  assert.match(client, /data-action="edit-contact"/);
  assert.match(client, /data-action="edit-partner"/);
  assert.match(client, /showOwner/);
  assert.match(client, /showClient/);
  assert.match(client, /showCaps/);
  const css = stripComments(read("styles.css"));
  assert.match(css, /\.toolbar \.search-in \{[^}]*max-width: 240px/);
});
