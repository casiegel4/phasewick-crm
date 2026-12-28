/** Redesigned import steps, menus, Ask AI panel and sign-in steps, plus two fixes: the MFA setup button after its request,
 *  and the toasts after the search dialog closes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";

const read = (...p: string[]) => fs.readFileSync(path.join(APP_ROOT, "public", ...p), "utf8").replace(/\r\n/g, "\n");
const client = read("client.js"), account = read("account.js"), bar = read("command-bar.js"), login = read("login.html");

function step(imp: Record<string, unknown>) {
  const src = /^  const impStep = \(\) => \{[\s\S]*?^  \};$/m.exec(client);
  assert.ok(src, "impStep");
  return vm.runInNewContext(`(() => { ${src![0]} return impStep(); })()`, { imp }) as number;
}
test("an import never skips ahead of what is loaded", () => {
  const ready = { counts: { new: 2 } }, none = { counts: { new: 0 } };
  assert.equal(step({ at: 0 }), 1);
  assert.equal(step({ at: 4 }), 1, "no file");
  assert.equal(step({ at: 4, csv: "x" }), 2, "no preview");
  assert.equal(step({ at: 3, csv: "x" }), 2);
  assert.equal(step({ at: 1, csv: "x" }), 1, "back to the file");
  assert.equal(step({ at: 0, csv: "x", preview: ready }), 3);
  assert.equal(step({ at: 2, csv: "x", preview: ready }), 2);
  assert.equal(step({ at: 4, csv: "x", preview: ready }), 4);
  assert.equal(step({ at: 4, csv: "x", preview: none }), 3, "nothing to add");
});

test("the Create menu groups every item and names each group", () => {
  const src = /^  function renderQuickCreate\(\) \{[\s\S]*?\n  \}$/m.exec(client)![0];
  const els: Record<string, { hidden?: boolean; innerHTML: string }> = { "#qc-wrap": { innerHTML: "" }, "#qc-btn": { innerHTML: "" }, "#qc-menu": { innerHTML: "" } };
  const items = [["new-pursuit", "New pursuit", "a"], ["new-client", "New client", "b"], ["new-later", "New <later>", "c"]];
  const esc = (s: unknown) => String(s).replace(/</g, "&lt;").replace(/>/g, "&gt;");
  vm.runInNewContext(`${src}\nrenderQuickCreate();`, { A: { can: () => true }, $: (s: string) => els[s], icon: () => "", esc, quickCreateItems: () => items, canSeeImportNav: () => false });
  const html = els["#qc-menu"].innerHTML;
  assert.equal((html.match(/role="menuitem"/g) || []).length, 3, "an item outside the known names still shows");
  assert.match(html, /aria-labelledby="qc-g-work"[\s\S]*New pursuit[\s\S]*New &lt;later&gt;[\s\S]*aria-labelledby="qc-g-people"[\s\S]*New client/);
});

test("the MFA setup button is kept before the request, since the event forgets it afterwards", () => {
  const setup = /on\("setup", async e => \{[\s\S]*?flow\.innerHTML/.exec(account)![0];
  assert.match(setup, /const start = e\.currentTarget;/);
  assert.doesNotMatch(setup.slice(setup.indexOf("await")), /e\.currentTarget/);
});

test("closing the search dialog takes the toasts out before the dialog is removed", () => {
  const close = /function close\(restore = true\) \{[\s\S]*?\n  \}/.exec(bar)![0];
  assert.ok(close.indexOf("A.placeLive()") > 0 && close.indexOf("A.placeLive()") < close.indexOf("dlg.remove()"));
});

test("the sign-in steps keep one labelled code field each, with autofill and paste", () => {
  for (const id of ["mfa-code", "enroll-code"]) {
    assert.equal((login.match(new RegExp(`for="${id}"`, "g")) || []).length, 1);
    const input = new RegExp(`<input id="${id}"[^>]*>`).exec(login)![0];
    assert.match(input, /autocomplete="one-time-code"/);
  }
  assert.match(login, /<input id="mfa-code"[^>]*maxlength="20"/, "long enough for a recovery code");
});
