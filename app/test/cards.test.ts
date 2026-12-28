import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../src/config.js";

const read = (f: string) => fs.readFileSync(path.join(APP_ROOT, "public", f), "utf8");
const client = read("client.js");
const respond = read("respond.js");
const css = read("styles.css");

// Every card type opens its record from a click anywhere on it. The title button carries .card-open
// (an overlay stretched over the card by CSS) and the card carries .clickable-card.
const CARDS: Array<[string, string, string]> = [
  ["pipeline card", client, '<article class="pcard bcard clickable-card'],
  ["dashboard pursuit row (best matches, upcoming deadlines)", client, '<li class="clickable-card"><div class="grow"><button type="button" class="title-btn card-open line1" data-action="open-pursuit"'],
  ["dashboard respond-next card", respond, '<li class="rb-mini clickable-card tone-'],
];

for (const [name, src, marker] of CARDS) {
  test(`${name} is wired as a whole-card click target`, () => {
    assert.ok(src.includes(marker), `${name} markup`);
  });
}

test("every card title button is a real button with .card-open", () => {
  for (const [src, action] of [[client, "open-pursuit"]] as const) {
    const re = new RegExp(`<button type="button" class="title-btn card-open[^"]*" data-action="${action}"`, "g");
    assert.ok((src.match(re) || []).length >= 1, `${action} title button`);
  }
  assert.equal((respond.match(/class="title-btn card-open line1" data-action="rb-draft"/g) || []).length, 1, "dashboard respond card (the queue is a table now)");
});

test("index tables (pursuits list, partners, respond-by) open the record from the row; the title is a real button", () => {
  for (const [src, action] of [[client, "open-pursuit"], [client, "open-partner"], [respond, "rb-draft"]] as const) {
    assert.ok(src.includes(`<button type="button" class="title-btn" data-action="${action}"`), `${action} title button`);
    assert.ok(src.includes(`bindRowOpen(`) && src.includes(`"${action}")`), `${action} row click`);
  }
  assert.equal((client.match(/<tr class="row-link" data-id="\$\{esc\(/g) || []).length, 3, "pursuits, partners, contacts rows");
  assert.ok(respond.includes('<tr class="row-link" data-id="${esc(r.id)}">'));
});

test("overlay CSS keeps inner controls clickable and shows hover and focus states", () => {
  assert.match(css, /\.card-open::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/);
  assert.match(css, /\.clickable-card\s*\{[^}]*cursor:\s*pointer/);
  assert.match(css, /\.clickable-card :is\(button, a, summary, input, select, textarea, label, details[^)]*\):not\(\.card-open\)\s*\{[^}]*z-index:\s*1/);
  assert.match(css, /\.card-open:focus-visible::after\s*\{[^}]*box-shadow:\s*var\(--focus\)/);
  assert.match(css, /\.clickable-card:hover \.card-open/);
});

test("contacts table rows open the record; the name is a real button and row controls keep their own clicks", () => {
  assert.ok(client.includes('<tr class="row-link" data-id="${esc(c.id)}"><td><div class="cell-main">${tintedAvatar(c.name)}<div><button type="button" class="title-btn" data-action="open-contact" data-id="${esc(c.id)}">'));
  assert.ok(client.includes('const ROW_SKIP = "a, button, input, select, textarea, label, summary, [data-stop-card]"'));
  assert.ok(client.includes('actions["open-contact"]') && client.includes('data-action="new-contact"'));
  assert.ok(client.includes("/api/activity?entity=contact&entityId="), "record dialog loads its own activity");
  assert.match(css, /tr\.row-link\s*\{[^}]*cursor:\s*pointer/);
  assert.match(css, /tr\.row-link:focus-within\s*\{[^}]*outline/);
});

test("Users in the rail opens the Settings Users section, and #/users redirects to Settings", () => {
  assert.ok(client.includes('["settings", "Settings", "sliders", "manageUsers", "#/settings/profile"]'));
  assert.ok(client.slice(client.indexOf("const NAV_GROUPS"), client.indexOf("const ROUTE_ALIASES")).includes('["users", "Users", "user", "manageUsers", "#/settings/users", "settings"]'), "the Users item links into Settings, not a separate page");
  assert.ok(client.includes('const ROUTE_ALIASES = { users: "settings", chat: "home", dashboard: "home", pursuits: "pipeline" }'));
  assert.ok(client.includes('A.api("GET", "/api/permissions")'), "matrix comes from the server");
});

test("the temporary password is shown in its dialog only", () => {
  const fn = client.slice(client.indexOf("function showTempPassword"), client.indexOf('actions["new-user"]'));
  assert.ok(fn.includes("Shown once. Share it directly, not by email."));
  assert.ok(fn.includes('input.value = "";'), "cleared when the dialog closes");
  assert.ok(!/localStorage|sessionStorage|console\.|A\.db|A\.announce\([^)]*tempPassword|A\.toast\([^)]*tempPassword/.test(fn));
});

test("branding line is kept on the outside only (link preview text); the sidebar tagline was removed on purpose", () => {
  assert.ok(read("index.html").includes("Your next follow-up, first."), "still in the og:image:alt text");
  assert.ok(read("login.html").includes("Your next follow-up, first."));
});
