// Audit Dec 22 bugs 1 and 2: in the IQ Sig look, destructive buttons were drawn as normal indigo buttons and fields with
// an error lost their red border, because the IQ Sig rules (body.iq-app .btn, body.iq-app .field input) outranked the
// shared .btn.danger and .field.invalid rules. Static checks on the sheets (no browser): the red rules exist, read the
// --iq-danger tokens, outrank the indigo and focus rules they compete with, and the pages still use these classes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const APP = path.join(import.meta.dirname, "..");
const IQ = path.join(APP, "src", "brands", "iqsig", "public");
const comps = fs.readFileSync(path.join(IQ, "iq-components.css"), "utf8");
const pub = (f: string) => fs.readFileSync(path.join(APP, "public", f), "utf8");

/** Each top-level rule in source order: its selectors (split on top-level commas) and its declarations. */
function rules(css: string) {
  const out: { selectors: string[]; body: string; at: number }[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, m => " ".repeat(m.length));
  const re = /([^{}@]+)\{([^{}]*)\}/g;
  for (const m of clean.matchAll(re)) {
    const sel = m[1].trim();
    const parts: string[] = [];
    let depth = 0, cur = "";
    for (const ch of sel) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
    }
    parts.push(cur.trim());
    out.push({ selectors: parts, body: m[2], at: m.index! });
  }
  return out;
}

/** CSS specificity [ids, classes/attributes/pseudo-classes, elements]; :is() and :not() count their most specific argument. */
function spec(sel: string): [number, number, number] {
  let s = sel, a = 0, b = 0, c = 0;
  // Replace :is(...)/:not(...) with the specificity of their most specific argument.
  for (;;) {
    const m = /:(is|not)\(/.exec(s);
    if (!m) break;
    let i = m.index + m[0].length, depth = 1;
    while (depth && i < s.length) { if (s[i] === "(") depth++; if (s[i] === ")") depth--; i++; }
    const inner = s.slice(m.index + m[0].length, i - 1);
    const args: string[] = []; let d = 0, cur = "";
    for (const ch of inner) { if (ch === "(") d++; if (ch === ")") d--; if (ch === "," && d === 0) { args.push(cur); cur = ""; } else cur += ch; }
    args.push(cur);
    const best = args.map(x => spec(x.trim())).sort((x, y) => cmp(y, x))[0];
    a += best[0]; b += best[1]; c += best[2];
    s = s.slice(0, m.index) + " " + s.slice(i);
  }
  s = s.replace(/\[[^\]]*\]/g, () => { b++; return " "; });
  s = s.replace(/#[\w-]+/g, () => { a++; return " "; });
  s = s.replace(/\.[\w-]+/g, () => { b++; return " "; });
  s = s.replace(/::[\w-]+/g, () => { c++; return " "; });
  s = s.replace(/:[\w-]+/g, () => { b++; return " "; });
  for (const t of s.split(/[\s>+~]+/)) if (/^[a-z][\w-]*$/i.test(t)) c++;
  return [a, b, c];
}
const cmp = (x: number[], y: number[]) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];

const all = rules(comps);
/** The first rule whose selector list contains exactly `sel`. */
const find = (sel: string) => {
  const r = all.find(x => x.selectors.includes(sel));
  assert.ok(r, `rule for ${sel} in iq-components.css`);
  return r!;
};
/** `winner` beats `loser` in the cascade: higher specificity, or equal and later in the sheet. */
const beats = (winner: string, loser: string) => {
  const w = find(winner), l = find(loser), d = cmp(spec(winner), spec(loser));
  assert.ok(d > 0 || (d === 0 && w.at > l.at), `${winner} ${spec(winner)} should beat ${loser} ${spec(loser)}`);
};

test("specificity helper sanity", () => {
  assert.deepEqual(spec("body.iq-app .btn"), [0, 2, 1]);
  assert.deepEqual(spec('body.iq-app input:not([type="checkbox"]):not([type="radio"]):focus-visible'), [0, 4, 2]);
  assert.deepEqual(spec("body.iq-app :is(select, .checks)"), [0, 2, 1]);
});

test("danger buttons are red in the IQ Sig look and outrank the indigo button rules", () => {
  assert.match(find("body.iq-app .btn.danger").body, /background: var\(--iq-danger\);[^}]*color: var\(--iq-on-danger\);/);
  assert.match(find("body.iq-app .btn.danger:hover").body, /background: var\(--iq-danger-hover\);/);
  assert.match(find("body.iq-app .btn.danger-ghost").body, /background: transparent;[^}]*color: var\(--iq-danger-ink\);/);
  assert.match(find("body.iq-app .btn.ghost.danger").body, /border-color: var\(--iq-danger-ink\);[^}]*color: var\(--iq-danger-ink\);/);
  assert.match(find("body.iq-app .icon-btn.danger").body, /color: var\(--iq-danger-ink\);/);
  beats("body.iq-app .btn.danger", "body.iq-app .btn");
  beats("body.iq-app .btn.danger:hover", "body.iq-app .btn:hover");
  beats("body.iq-app .btn.danger-ghost", "body.iq-app .btn");
  beats("body.iq-app .btn.ghost.danger", "body.iq-app .btn.ghost");
  beats("body.iq-app .btn.ghost.danger:hover", "body.iq-app .btn.ghost:hover");
  // A disabled red button stays red on hover instead of turning darker.
  beats("body.iq-app .btn.danger:disabled:hover", "body.iq-app .btn.danger:hover");
});

test("fields with an error keep a red border, also when focused", () => {
  const field = 'body.iq-app .field.invalid :is(input:not([type="checkbox"]):not([type="radio"]), select, textarea, .checks)';
  const aria = 'body.iq-app :is(input:not([type="checkbox"]):not([type="radio"]), select, textarea)[aria-invalid="true"]';
  assert.match(find(field).body, /border-color: var\(--iq-danger\);/);
  assert.equal(find(aria), find(field), "one rule covers both");
  for (const sel of [field, aria]) {
    beats(sel, 'body.iq-app .field input:not([type="checkbox"]):not([type="radio"])');
    beats(sel, "body.iq-app .field select");
    beats(sel, "body.iq-app .field textarea");
    beats(sel, 'body.iq-app input:not([type="checkbox"]):not([type="radio"]):focus-visible');
    beats(sel, "body.iq-app select:focus-visible");
    beats(sel, "body.iq-app textarea:focus-visible");
  }
});

test("the destructive actions and error fields still use the classes these rules style", () => {
  assert.match(pub("core.js"), /class="btn danger" data-discard>Discard</);
  assert.match(pub("core.js"), /class="btn \$\{danger \? "danger" : ""\}" data-ok/, "confirm dialogs (Delete, Reset MFA)");
  assert.match(pub("client.js"), /class="btn danger" data-backup-restore/);
  assert.match(pub("ui-kit.js"), /btn\("danger-ghost", o\.deleteAction/);
  assert.match(pub("account.js"), /class="btn danger-ghost sm" data-acct="disable"/);
  assert.match(pub("account.js"), /title: "Reset MFA\?", confirmLabel: "Reset MFA", danger: true/);
  assert.match(pub("core.js"), /wrap\.classList\.toggle\("invalid", !!msg\);/);
  assert.match(pub("core.js"), /setAttribute\("aria-invalid", msg \? "true" : "false"\)/);
});
