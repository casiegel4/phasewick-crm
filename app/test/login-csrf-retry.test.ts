import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { APP_ROOT } from "../src/config.js";
import { capsFor, isLocked } from "../src/permissions.js";
import { setup, ADMIN, PW, addUser } from "./helpers.js";
const PUBLIC = path.join(APP_ROOT, "public") + path.sep;
const loginJs = fs.readFileSync(PUBLIC + "login.js", "utf8");

type Res = { ok: boolean; status: number; json(): Promise<any> };
type Call = { method: string; url: string; token?: string; status?: number };

/** Runs login.js in a vm with a stub login form. fetchImpl answers every request; calls records them in order. */
async function loginPage(fetchImpl: (url: string, init: any) => Promise<Res>) {
  const calls: Call[] = [];
  let onSubmit: ((e: { preventDefault(): void }) => Promise<void>) | undefined;
  const field = () => ({ value: "", focused: 0, focus() { this.focused++; } });
  const form = { hidden: false, email: field(), password: field(), addEventListener: (type: string, fn: any) => { if (type === "submit") onSubmit = fn; } };
  const errBox = { textContent: "", hidden: true };
  const btn = { disabled: false, textContent: "Sign in" };
  const button = () => ({ disabled: false, focused: 0, onClick: undefined as undefined | (() => Promise<void> | void), focus() { this.focused++; }, addEventListener(type: string, fn: any) { if (type === "click") this.onClick = fn; } });
  const session = { hidden: true }, sessionMsg = { textContent: "" }, continueBtn = button(), signOutBtn = button();
  const location = { href: "/login" };
  const els: Record<string, unknown> = { "login-form": form, "login-error": errBox, "login-btn": btn, "login-session": session, "login-session-msg": sessionMsg, "login-continue": continueBtn, "login-signout": signOutBtn };
  const fetch = async (url: string, init: any = {}) => {
    const call: Call = { method: init.method || "GET", url, token: init.headers?.["X-CSRF-Token"] };
    calls.push(call);
    const res = await fetchImpl(url, init);
    call.status = res.status;
    return res;
  };
  vm.runInContext(loginJs, vm.createContext({ document: { getElementById: (id: string) => els[id] }, fetch, location, JSON, Promise, Object }), { filename: "login.js" });
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  return {
    calls, errBox, btn, location, form, session, sessionMsg, continueBtn, signOutBtn,
    submit: async (email: string, password: string) => { form.email.value = email; form.password.value = password; await onSubmit!({ preventDefault() {} }); },
    click: async (b: ReturnType<typeof button>) => { await b.onClick!(); }
  };
}

const reply = (status: number, body: unknown): Res => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const csrf403 = () => reply(403, { error: "Your session form token is missing or expired. Reload the page and try again.", code: "csrf" });
const route = (calls: Call[]) => calls.map(c => `${c.method} ${c.url}${c.token ? ` [${c.token}]` : ""}${c.status ? ` ${c.status}` : ""}`);

/** Scripted server: GET /api/auth/csrf hands out t1, t2, ...; POST and /me answers come from the queues. */
function scripted(posts: Res[], me: Res = reply(401, { error: "Please sign in." }), logout: Res = reply(200, { ok: true })) {
  let n = 0;
  return async (url: string, init: any = {}) => {
    if (url === "/api/auth/csrf") return reply(200, { csrfToken: `t${++n}` });
    if (url === "/api/auth/login" && init.method === "POST") return posts.shift() ?? reply(500, {});
    if (url === "/api/auth/me") return me;
    if (url === "/api/auth/logout" && init.method === "POST") return logout;
    return reply(404, {});
  };
}
const signedIn = (name = "Sample Admin") => reply(200, { user: { id: 1, name, email: "admin@example.com" }, csrfToken: "sess" });

test("login.js: a 403 csrf refetches the token once and retries the POST once; success goes to /", async () => {
  const page = await loginPage(scripted([csrf403(), reply(200, { user: {}, csrfToken: "s" })]));
  await page.submit(ADMIN, "pw");
  assert.deepEqual(route(page.calls), ["GET /api/auth/csrf 200", "POST /api/auth/login [t1] 403", "GET /api/auth/csrf 200", "POST /api/auth/login [t2] 200"]);
  assert.equal(page.location.href, "/");
  assert.equal(page.errBox.hidden, true);
});

test("login.js: when the retry is refused too and /api/auth/me says this browser is signed in, it stays put and offers Continue or Sign out", async () => {
  const page = await loginPage(scripted([csrf403(), csrf403()], signedIn()));
  await page.submit("someone-else@example.com", "pw");
  assert.deepEqual(route(page.calls), ["GET /api/auth/csrf 200", "POST /api/auth/login [t1] 403", "GET /api/auth/csrf 200", "POST /api/auth/login [t2] 403", "GET /api/auth/me 200"]);
  assert.equal(page.location.href, "/login", "a refused sign-in is never treated as success");
  assert.equal(page.session.hidden, false);
  assert.equal(page.form.hidden, true);
  assert.equal(page.sessionMsg.textContent, "You're already signed in as Sample Admin. Continue, or sign out to switch accounts.");
  assert.equal(page.continueBtn.focused, 1);
  assert.equal(page.errBox.hidden, true);
  assert.equal(page.form.password.value, "", "the unchecked password is not kept");
});

test("login.js: the signed-in name is set as text, never as HTML", async () => {
  const page = await loginPage(scripted([csrf403(), csrf403()], signedIn(`<img src=x onerror=alert(1)> & "Ada"`)));
  await page.submit(ADMIN, "pw");
  assert.equal(page.sessionMsg.textContent, `You're already signed in as <img src=x onerror=alert(1)> & "Ada". Continue, or sign out to switch accounts.`);
  assert.doesNotMatch(loginJs, /innerHTML|insertAdjacentHTML|outerHTML/);
});

test("login.js: Continue goes to /", async () => {
  const page = await loginPage(scripted([csrf403(), csrf403()], signedIn()));
  await page.submit(ADMIN, "pw");
  await page.click(page.continueBtn);
  assert.equal(page.location.href, "/");
});

test("login.js: Sign out posts logout with the session's token, then reloads a fresh /login", async () => {
  const page = await loginPage(scripted([csrf403(), csrf403()], signedIn()));
  await page.submit(ADMIN, "pw");
  await page.click(page.signOutBtn);
  assert.deepEqual(route(page.calls).slice(-1), ["POST /api/auth/logout [sess] 200"]);
  assert.equal(page.location.href, "/login");
});

test("login.js: a refused sign-out says so and keeps both buttons usable", async () => {
  const page = await loginPage(scripted([csrf403(), csrf403()], signedIn(), csrf403()));
  await page.submit(ADMIN, "pw");
  page.location.href = "unchanged";
  await page.click(page.signOutBtn);
  assert.equal(page.location.href, "unchanged");
  assert.match(page.sessionMsg.textContent, /Could not sign out/);
  assert.equal(page.signOutBtn.disabled, false);
  assert.equal(page.continueBtn.disabled, false);
});

test("login.js: only a 2xx login response navigates", async () => {
  for (const res of [reply(500, {}), reply(429, { error: "Too many sign-in attempts." }), reply(302, {}), reply(200, {})]) {
    const page = await loginPage(scripted([res]));
    await page.submit(ADMIN, "pw");
    assert.equal(page.location.href, res.ok ? "/" : "/login", `status ${res.status}`);
  }
});

test("login.js: never more than one retry; if not signed in it shows the server's message and re-enables the button", async () => {
  const page = await loginPage(scripted([csrf403(), csrf403(), reply(200, {})]));
  await page.submit(ADMIN, "pw");
  assert.equal(page.calls.filter(c => c.url === "/api/auth/login").length, 2);
  assert.equal(page.location.href, "/login");
  assert.equal(page.errBox.hidden, false);
  assert.match(page.errBox.textContent, /form token is missing or expired/);
  assert.equal(page.btn.disabled, false);
  assert.equal(page.form.password.value, "", "the password is cleared for the next try");
  // the next attempt starts with the token fetched for the retry
  await page.submit(ADMIN, "pw");
  assert.equal(page.calls.filter(c => c.url === "/api/auth/login").slice(-1)[0].token, "t2");
  assert.equal(page.location.href, "/");
});

test("login.js: a wrong password (401), a lockout (423) or a 403 without code csrf is not retried", async () => {
  for (const res of [reply(401, { error: "Email or password is incorrect." }), reply(423, { error: "This account is locked." }), reply(403, { error: "Your role is read-only.", code: "forbidden" })]) {
    const page = await loginPage(scripted([res]));
    await page.submit(ADMIN, "pw");
    assert.deepEqual(route(page.calls).slice(1), [`POST /api/auth/login [t1] ${res.status}`], `status ${res.status}`);
    assert.equal(page.errBox.hidden, false);
    assert.equal(page.location.href, "/login");
  }
});

// ---- the same script against the real server: two tabs in one browser share one cookie jar ----
async function browser() {
  const { app, db } = await setup();
  const jar: Record<string, string> = {};
  const fetchImpl = async (url: string, init: any = {}): Promise<Res> => {
    const res = await app.inject({ method: init.method || "GET", url, payload: init.body, headers: { ...(init.headers ? { "content-type": "application/json", "x-csrf-token": init.headers["X-CSRF-Token"] } : {}) }, cookies: { ...jar } });
    const raw = res.headers["set-cookie"] as string | string[] | undefined;
    for (const c of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair, ...attrs] = c.split(";");
      const [k, ...v] = pair.split("="); const val = v.join("=");
      if (!val || attrs.some(a => /^\s*expires=.*1970/i.test(a) || /^\s*max-age=0\s*$/i.test(a))) delete jar[k.trim()]; else jar[k.trim()] = val;
    }
    let body: unknown = null;
    try { body = res.json(); } catch { /* an HTML page */ }
    return reply(res.statusCode, body);
  };
  const tab = async () => { await fetchImpl("/login"); return loginPage(fetchImpl); };
  return { app, db, jar, fetchImpl, tab };
}

test("two tabs, real server: after tab one signs in, tab two's sign-in as someone else is not treated as success; Sign out then lets them switch", async () => {
  const b = await browser();
  await addUser(b.db, "second@example.com", "Editor");
  const sessions = () => (b.db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n;
  const tab1 = await b.tab(), tab2 = await b.tab();
  await tab1.submit(ADMIN, PW);
  assert.equal(tab1.location.href, "/");
  const sid = b.jar.iqsig_sid;
  assert.ok(sid, "tab one holds the session");
  assert.equal(b.jar.iqsig_csrf, undefined, "signing in cleared the pre-login cookie both tabs used");
  await tab2.submit("second@example.com", PW);
  assert.deepEqual(route(tab2.calls).map(r => r.replace(/ \[[^\]]+\]/, "")), ["GET /api/auth/csrf 200", "POST /api/auth/login 403", "GET /api/auth/csrf 200", "POST /api/auth/login 403", "GET /api/auth/me 200"], "the server still refuses both stale posts");
  assert.equal(tab2.location.href, "/login", "tab two does not go to / as if its credentials had been accepted");
  assert.equal(tab2.sessionMsg.textContent, "You're already signed in as Sample Admin. Continue, or sign out to switch accounts.");
  assert.equal(b.jar.iqsig_sid, sid, "no new session cookie");
  assert.equal(sessions(), 1, "no new session row");
  assert.equal((await (await b.fetchImpl("/api/auth/me")).json()).user.email, ADMIN);

  await tab2.click(tab2.signOutBtn);
  assert.deepEqual(route(tab2.calls).slice(-1).map(r => r.replace(/ \[[^\]]+\]/, "")), ["POST /api/auth/logout 200"]);
  assert.equal(b.jar.iqsig_sid, undefined, "the old session is gone");
  assert.equal(sessions(), 0);
  assert.equal(tab2.location.href, "/login");
  const reloaded = await b.tab();
  await reloaded.submit("second@example.com", PW);
  assert.deepEqual(route(reloaded.calls).map(r => r.replace(/ \[[^\]]+\]/, "")), ["GET /api/auth/csrf 200", "POST /api/auth/login 200"]);
  assert.equal(reloaded.location.href, "/");
  assert.equal((await (await b.fetchImpl("/api/auth/me")).json()).user.email, "second@example.com");
});

test("two tabs, real server: if tab one signed in and back out, tab two's one retry with a fresh token signs in", async () => {
  const b = await browser();
  await addUser(b.db, "second@example.com", "Editor");
  const tab1 = await b.tab(), tab2 = await b.tab();
  await tab1.submit(ADMIN, PW);
  const me = await (await b.fetchImpl("/api/auth/me")).json();
  assert.equal((await b.fetchImpl("/api/auth/logout", { method: "POST", headers: { "X-CSRF-Token": me.csrfToken }, body: "{}" })).status, 200);
  assert.equal(b.jar.iqsig_sid, undefined);
  await tab2.submit("second@example.com", PW);
  assert.deepEqual(route(tab2.calls).map(r => r.replace(/ \[[^\]]+\]/, "")), ["GET /api/auth/csrf 200", "POST /api/auth/login 403", "GET /api/auth/csrf 200", "POST /api/auth/login 200"]);
  assert.equal(tab2.location.href, "/");
  const who = await (await b.fetchImpl("/api/auth/me")).json();
  assert.equal(who.user.email, "second@example.com");
});

test("server CSRF is unchanged: the stale pre-login token and a missing token are still refused once a session exists, and no new session is made", async () => {
  const b = await browser();
  await addUser(b.db, "second@example.com", "Editor");
  const stale = (await (await b.fetchImpl("/api/auth/csrf")).json()).csrfToken;
  const tab = await b.tab();
  await tab.submit(ADMIN, PW);
  assert.equal(tab.location.href, "/");
  const before = b.db.prepare("SELECT token_hash, user_id FROM sessions").all();
  for (const token of [stale, undefined]) {
    for (const email of [ADMIN, "second@example.com"]) {
      const res = await b.app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PW }, headers: token ? { "x-csrf-token": token } : {}, cookies: { ...b.jar, iqsig_csrf: stale } });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().code, "csrf");
      const set = res.headers["set-cookie"] as string | string[] | undefined;
      assert.ok(![set ?? []].flat().some(c => c.startsWith("iqsig_sid=")), "no session cookie is set");
    }
  }
  assert.deepEqual(b.db.prepare("SELECT token_hash, user_id FROM sessions").all(), before, "no session row is added or replaced");
});

test("the served login page and script carry the signed-in notice", async () => {
  const { app } = await setup();
  const js = await app.inject({ method: "GET", url: "/login.js" });
  assert.equal(js.statusCode, 200);
  assert.equal(js.body, loginJs, "the served login.js is the current app/public copy");
  assert.match(js.body, /You're already signed in as \$\{who\}\. Continue, or sign out to switch accounts\./);
  const html = (await app.inject({ method: "GET", url: "/login" })).body;
  for (const id of ["login-session", "login-session-msg", "login-continue", "login-signout"]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /<div class="auth-session" id="login-session" role="status" hidden>/);
});

test("Activity log empty state names every role that can view it by default", () => {
  assert.deepEqual((["Admin", "Manager", "Editor", "Member", "Viewer"] as const).map(r => capsFor(r).viewActivity), [true, true, true, false, false]);
  assert.equal(isLocked("Manager", "viewActivity"), false, "every cell is editable");
  assert.equal(isLocked("Editor", "viewActivity"), false, "an Admin can turn it off for Editors");
  const client = fs.readFileSync(PUBLIC + "client.js", "utf8");
  assert.doesNotMatch(client, /Only Admins and Editors can view the activity log/);
  assert.match(client, /Your role cannot view the activity log", "Admins and Managers always can, and Editors can by default\./);
});
