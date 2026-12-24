// Account menu keyboard: ArrowDown goes Account security -> Sign out, as on main.
// Runs the real bindMenu and renderUser from public/client.js in a vm against a tiny fake DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../../app/public/", import.meta.url);
const clientJs = fs.readFileSync(new URL("client.js", PUBLIC), "utf8");
const html = fs.readFileSync(new URL("index.html", PUBLIC), "utf8");
const grab = (re: RegExp, name: string) => { const m = re.exec(clientJs); assert.ok(m, `${name} found in client.js`); return m![0]; };
const bindMenuSrc = grab(/^  function bindMenu\(btn, menu\) \{[\s\S]*?\n    menus\.push\(\{ btn, menu, close \}\);\n  \}$/m, "bindMenu");
const renderUserSrc = grab(/^  function renderUser\(\) \{[\s\S]*?\n  \}$/m, "renderUser") + "\n" +
  grab(/^  function syncImportMenuItems\(\) \{[\s\S]*?\n  \}$/m, "syncImportMenuItems");
const afterRefreshSrc = grab(/^  A\.afterRefresh = .*$/m, "A.afterRefresh");
const bootSrc = grab(/^  async function boot\(\) \{[\s\S]*?\n  \}$/m, "boot");
const coreJs = fs.readFileSync(new URL("core.js", PUBLIC), "utf8");
const refreshSrc = (() => { const m = /^  App\.refresh = async \(\) => \{[\s\S]*?\n  \};$/m.exec(coreJs); assert.ok(m, "App.refresh found in core.js"); return m![0]; })();

type El = any;
function makeDom() {
  const doc: any = { activeElement: null };
  const mk = (attrs: Record<string, string> = {}, extra: Record<string, any> = {}): El => {
    const el: El = {
      attrs: { ...attrs }, hidden: false, disabled: false, isConnected: true, listeners: {} as Record<string, Function[]>, children: [] as El[], parent: null, dataset: {} as Record<string, string>, innerHTML: "", textContent: "",
      getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k: string, v: string) { this.attrs[k] = String(v); },
      hasAttribute(k: string) { return k in this.attrs; },
      addEventListener(t: string, f: Function) { (this.listeners[t] ||= []).push(f); },
      focus() { if (!this.hidden && !this.disabled) doc.activeElement = this; },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c: El) => c !== this); this.parent = null; this.isConnected = false; },
      closest() { return null; },
      ...extra
    };
    return el;
  };
  const menu = mk({ role: "menu", id: "user-menu" });
  menu.hidden = true;
  const add = (el: El) => { el.parent = menu; menu.children.push(el); return el; };
  const acct = add(mk({ role: "menuitem", "data-account-link": "" }));
  const logout = add(mk({ role: "menuitem", "data-action": "logout" }));
  menu.insertBefore = (el: El, ref: El) => { el.parent = menu; const i = menu.children.indexOf(ref); menu.children.splice(i < 0 ? menu.children.length : i, 0, el); };
  const btn = mk({ id: "user-btn" });
  const others: Record<string, El> = { "#who": mk(), "#user-name": mk(), "#user-role": mk(), "#user-btn": btn, "#user-menu": menu };
  const match = (el: El, sel: string) => {
    if (sel === '[role="menuitem"]') return el.getAttribute("role") === "menuitem";
    if (sel === '[data-action="logout"]') return el.getAttribute("data-action") === "logout";
    if (sel === "[data-account-link]") return el.hasAttribute("data-account-link");
    if (sel === "[data-customize-nav]") return el.hasAttribute("data-customize-nav");
    if (sel === "[data-import-link]") return el.hasAttribute("data-import-link");
    return false;
  };
  const $ = (sel: string, root?: El) => (root ? root.children.find((c: El) => match(c, sel)) ?? null : others[sel] ?? null);
  const $$ = (sel: string, root: El) => root.children.filter((c: El) => match(c, sel));
  doc.createElement = () => { const el = mk(); el.dataset = new Proxy({}, { set: (_t, k, v) => { el.attrs[`data-${String(k).replace(/[A-Z]/g, c => "-" + c.toLowerCase())}`] = v; return true; } }); Object.defineProperty(el, "className", { set() {} }); Object.defineProperty(el, "type", { set() {} }); Object.defineProperty(el, "href", { set() {}, get() { return el.attrs.href || ""; } }); Object.defineProperty(el, "tabIndex", { set() {} }); return el; };
  return { doc, menu, btn, acct, logout, $, $$ };
}

function load(navCustomizeEnabled: boolean, showImport = false) {
  const d = makeDom();
  const ctx: any = { $: d.$, $$: d.$$, document: d.doc, menus: [], esc: (s: unknown) => String(s), icon: () => "",
    A: { user: { name: "Fictional Admin", role: "Admin" }, db: { navCustomizeEnabled }, canSeeImportNav: () => showImport } };
  vm.runInNewContext(`const menus = [];\n${bindMenuSrc}\n${renderUserSrc}\nrenderUser();\nbindMenu($("#user-btn"), $("#user-menu"));`, ctx);
  const key = (el: El, k: string) => el.listeners.keydown.forEach((f: Function) => f({ key: k, preventDefault() {}, stopPropagation() {} }));
  return { ...d, key };
}

test("index.html no longer carries a hidden Customize menu item; the account menu is Account security, About and privacy, User manual, the theme switch, Sign out", () => {
  assert.doesNotMatch(html, /data-customize-nav/);
  const menu = /<div class="menu menu-end" id="user-menu"[\s\S]*?<\/div>\s*<\/div>/.exec(html)![0];
  // FOR-28 G2 adds "About and privacy" (opens the privacy text that used to fill the footer).
  assert.deepEqual([...menu.matchAll(/role="menuitem"/g)].length, 5);
  assert.match(menu, /<button type="button" class="menu-item" role="menuitem" tabindex="-1" id="theme-btn">/);
  assert.match(menu, /<button type="button" class="menu-item" role="menuitem" tabindex="-1" data-action="about-privacy" data-about-link>About and privacy<\/button>/);
  assert.match(menu, /<a class="menu-item" role="menuitem" tabindex="-1" href="\/manual">User manual<\/a>/);
});

test("flags off: ArrowDown goes Account security -> Sign out -> wraps to Account security, like main; no Customize item exists", () => {
  const u = load(false);
  assert.equal(u.menu.children.length, 2, "renderUser adds nothing with NAV_CUSTOMIZE_ENABLED off");
  u.key(u.btn, "ArrowDown");
  assert.equal(u.menu.hidden, false);
  assert.equal(u.doc.activeElement, u.acct);
  u.key(u.menu, "ArrowDown");
  assert.equal(u.doc.activeElement, u.logout);
  u.key(u.menu, "ArrowDown");
  assert.equal(u.doc.activeElement, u.acct);
  u.key(u.menu, "End");
  assert.equal(u.doc.activeElement, u.logout);
});

test("bindMenu skips hidden and disabled items, so a hidden item can never trap the arrow keys", () => {
  const u = load(false);
  const ghost = { ...u.acct, attrs: { role: "menuitem" }, hidden: true, focus() {}, listeners: {} };
  u.menu.children.splice(1, 0, ghost);
  const off = { ...u.acct, attrs: { role: "menuitem" }, disabled: true, focus() {}, listeners: {} };
  u.menu.children.splice(2, 0, off);
  u.key(u.btn, "ArrowDown");
  u.key(u.menu, "ArrowDown");
  assert.equal(u.doc.activeElement, u.logout);
  u.key(u.menu, "ArrowUp");
  assert.equal(u.doc.activeElement, u.acct);
});


// Real boot order (Gauge High at 2b29db6): boot() renders the user BEFORE the first A.refresh() sets A.db, so the
// Customize item must be (re)synced after refresh. Runs the real boot(), A.afterRefresh and core.js App.refresh.
async function bootWith(navCustomizeEnabled: boolean) {
  const d = makeDom();
  const view = { innerHTML: "" };
  const flags = { navCustomizeEnabled };
  const calls: string[] = [];
  const ctx: any = { $: (sel: string, root?: any) => (sel === "#view" ? view : d.$(sel, root)), $$: d.$$, document: d.doc, esc: (s: unknown) => String(s), icon: () => "",
    errorCard: (m: string) => `ERR ${m}`, renderQuickCreate() {}, showWhatsNew() {}, showMustChangePassword() {}, flags, calls };
  const A: any = { render() { calls.push("render"); }, canSeeImportNav: () => false,
    async api(_m: string, url: string) { calls.push(url); if (url === "/api/bootstrap") return { navCustomizeEnabled: flags.navCustomizeEnabled }; if (url === "/api/custom-fields") return { fields: [] }; if (url === "/api/nav-layout") return { instance: null, mine: null }; throw new Error("unexpected " + url); } };
  ctx.A = A; ctx.App = A;
  ctx.loadMe = async () => { A.user = { name: "Fictional Admin", role: "Admin" }; };
  vm.runInNewContext(`${renderUserSrc}\n${afterRefreshSrc}\n${refreshSrc}\n${bootSrc}\nthis.boot = boot; this.renderUser = renderUser;`, ctx);
  await ctx.boot();
  const count = () => d.menu.children.filter((c: any) => c.hasAttribute("data-customize-nav")).length;
  return { ...d, ctx, A, view, flags, calls, count };
}


test("boot order, flag off: no Customize menu after boot or later refreshes; menu stays Account security + Sign out", async () => {
  const b = await bootWith(false);
  assert.equal(b.count(), 0);
  await b.A.refresh(); b.ctx.renderUser(); await b.A.refresh();
  assert.equal(b.count(), 0);
  assert.deepEqual(b.menu.children, [b.acct, b.logout]);
});

test("Import data account entry appears when canSeeImportNav is true and sits in arrow order before Sign out", () => {
  const u = load(false, true);
  assert.equal(u.menu.children.length, 3);
  const imp = u.menu.children[0] === u.acct ? u.menu.children[1] : u.menu.children.find((c: El) => c.hasAttribute("data-import-link"));
  assert.ok(imp && imp.hasAttribute("data-import-link"));
  assert.equal(imp.getAttribute("role"), "menuitem");
  assert.equal(u.menu.children[0], imp, "Import data sits first, before Account security");
  u.key(u.btn, "ArrowDown");
  assert.equal(u.doc.activeElement, imp);
  u.key(u.menu, "ArrowDown");
  assert.equal(u.doc.activeElement, u.acct);
});
