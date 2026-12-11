#!/usr/bin/env node
// Black-box HTTP checks against a running deployment (wrangler dev or production).
// Usage: ADMIN_EMAIL=... ADMIN_PASSWORD=... VIEWER_EMAIL=... VIEWER_PASSWORD=... node scripts/blackbox.mjs [BASE_URL]
// Optional: EXPECT_SECURE_COOKIE=true|false (default true, matching COOKIE_SECURE=true). Passwords are never printed.
// Note: it signs in 3 times; the per-IP limit is LOGIN_RATE_LIMIT (default 10) per minute, so avoid back-to-back reruns.

const BASE = (process.argv[2] || process.env.BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const { ADMIN_EMAIL, ADMIN_PASSWORD, VIEWER_EMAIL, VIEWER_PASSWORD } = process.env;
const EXPECT_SECURE = (process.env.EXPECT_SECURE_COOKIE ?? "true") === "true";
if (!ADMIN_EMAIL || !ADMIN_PASSWORD || !VIEWER_EMAIL || !VIEWER_PASSWORD) {
  console.error("Set ADMIN_EMAIL, ADMIN_PASSWORD, VIEWER_EMAIL and VIEWER_PASSWORD in the environment.");
  process.exit(2);
}
const SECRETS = [ADMIN_PASSWORD, VIEWER_PASSWORD];
const scrub = s => SECRETS.reduce((t, p) => t.split(p).join("[redacted]"), String(s));

let passed = 0, failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ` -- ${scrub(detail).slice(0, 300)}` : ""}`); }
  return ok;
};

class Session {
  constructor(label) { this.label = label; this.jar = new Map(); this.csrf = ""; }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  async req(method, path, { body, csrf = true, raw = false } = {}) {
    const headers = {};
    if (this.jar.size) headers.cookie = this.cookieHeader();
    if (body !== undefined) headers["content-type"] = "application/json";
    if (csrf && this.csrf && method !== "GET" && method !== "HEAD") headers["x-csrf-token"] = this.csrf;
    const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const setCookies = res.headers.getSetCookie();
    for (const c of setCookies) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      const name = nv.slice(0, i), value = nv.slice(i + 1);
      if (!value || /Expires=Thu, 01 Jan 1970/.test(c)) this.jar.delete(name); else this.jar.set(name, value);
    }
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, headers: res.headers, setCookies, text, json };
  }
  get(path) { return this.req("GET", path); }
  async login(email, password) {
    await this.get("/login");
    this.csrf = this.jar.get("iqsig_csrf") || "";
    const res = await this.req("POST", "/api/auth/login", { body: { email, password } });
    if (res.status === 200) this.csrf = res.json.csrfToken;
    return res;
  }
}

const cookieFlagsOk = (c, { maxAge } = {}) => /;\s*HttpOnly/i.test(c) && /;\s*SameSite=Strict/i.test(c) && /;\s*Path=\//.test(c)
  && (EXPECT_SECURE ? /;\s*Secure/i.test(c) : !/;\s*Secure/i.test(c)) && (!maxAge || /Max-Age=\d+/.test(c));

async function main() {
  console.log(`Black-box checks against ${BASE}`);
  const anon = new Session("anon");

  const health = await anon.get("/healthz");
  check("GET /healthz -> 200 {ok:true}", health.status === 200 && health.json?.ok === true, health.text);
  const info = await anon.get("/api/app-info");
  check("GET /api/app-info -> 200 with appName", info.status === 200 && typeof info.json?.appName === "string", info.text);
  check("API responses carry Cache-Control: no-store and security headers", info.headers.get("cache-control") === "no-store"
    && info.headers.get("x-frame-options") === "DENY" && info.headers.get("x-content-type-options") === "nosniff"
    && /frame-ancestors 'none'/.test(info.headers.get("content-security-policy") || ""));

  const loginPage = await anon.get("/login");
  const csrfCookie = loginPage.setCookies.find(c => c.startsWith("iqsig_csrf="));
  check("GET /login -> 200 HTML and sets iqsig_csrf", loginPage.status === 200 && /text\/html/.test(loginPage.headers.get("content-type")) && !!csrfCookie, String(loginPage.status));
  check("iqsig_csrf cookie flags", !!csrfCookie && cookieFlagsOk(csrfCookie), csrfCookie);
  check("raw /login.html is 404", (await anon.get("/login.html")).status === 404);
  const css = await anon.get("/styles.css");
  check("GET /styles.css -> 200 text/css", css.status === 200 && /^text\/css/.test(css.headers.get("content-type")));
  const ico = await anon.get("/favicon.ico");
  check("GET /favicon.ico -> 200 icon", ico.status === 200 && /icon/.test(ico.headers.get("content-type")));
  const home = await anon.get("/");
  check("GET / unauthenticated -> 302 /login", home.status === 302 && home.headers.get("location") === "/login", `${home.status} ${home.headers.get("location")}`);
  check("GET /api/bootstrap unauthenticated -> 401", (await anon.get("/api/bootstrap")).status === 401);

  const wrong = new Session("wrong");
  const bad = await wrong.login(ADMIN_EMAIL, ADMIN_PASSWORD + "-wrong");
  check("wrong password -> 401 generic message", bad.status === 401 && bad.json?.error === "Email or password is incorrect.", bad.text);

  const admin = new Session("admin");
  const al = await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD);
  check("admin login -> 200", al.status === 200 && al.json?.user?.role === "Admin", `${al.status} ${al.text}`);
  const sidCookie = al.setCookies.find(c => c.startsWith("iqsig_sid="));
  check("session cookie flags (HttpOnly, SameSite=Strict, Path=/, Secure, Max-Age)", !!sidCookie && cookieFlagsOk(sidCookie, { maxAge: true }), sidCookie ? sidCookie.replace(/=[^;]+/, "=...") : "missing");

  const viewer = new Session("viewer");
  const vl = await viewer.login(VIEWER_EMAIL, VIEWER_PASSWORD);
  check("viewer login -> 200 as Viewer", vl.status === 200 && vl.json?.user?.role === "Viewer", `${vl.status} ${vl.text}`);

  const reads = ["/api/auth/me", "/api/bootstrap", "/api/partners", "/api/partners/p1", "/api/contacts", "/api/contacts/k1", "/api/pursuits", "/api/pursuits/o1",
    "/api/dashboard", "/api/whats-new", "/api/responses", "/api/followups", "/api/profile"];
  for (const s of [admin, viewer]) {
    for (const url of reads) {
      const r = await s.get(url);
      check(`${s.label} GET ${url} -> 200`, r.status === 200, `${r.status} ${r.text}`);
    }
    const signedIn = await s.get("/");
    check(`${s.label} GET / -> 200 app page`, signedIn.status === 200 && /<header class="topbar">/.test(signedIn.text), String(signedIn.status));
  }
  const boot = (await admin.get("/api/bootstrap")).json;
  check("bootstrap has seeded data", boot?.partners?.length >= 8 && boot?.pursuits?.length >= 18 && boot?.contacts?.length >= 18 && boot?.responses?.length >= 1, JSON.stringify(boot && Object.keys(boot)));
  const me = (await viewer.get("/api/auth/me")).json;
  check("viewer permissions are all false", me && Object.values(me.permissions).every(v => v === false), JSON.stringify(me?.permissions));

  // ----- Viewer is refused (CSRF token present, so 403 comes from the role) -----
  const partnersBefore = (await admin.get("/api/partners")).json.length;
  for (const url of ["/api/users", "/api/activity", "/api/import/targets", "/api/import/batches", "/api/export/partners", "/api/export/partners.csv"]) {
    const r = await viewer.get(url);
    check(`viewer GET ${url} -> 403`, r.status === 403, `${r.status} ${r.text.slice(0, 100)}`);
  }
  const viewerWrites = [
    ["POST", "/api/import/preview", { kind: "partners", csv: "name\nX\n" }], ["POST", "/api/import/commit", { kind: "partners", csv: "name\nX\n" }],
    ["PUT", "/api/profile", { naics: [], setAsides: [], vehicles: [] }],
    ["POST", "/api/users", { email: "x@example.com", name: "X", role: "Admin", password: "long-enough-password" }], ["PATCH", "/api/users/1", { role: "Viewer" }],
    ["POST", "/api/partners", { name: "New Co" }], ["PUT", "/api/partners/p1", { name: "Renamed" }], ["DELETE", "/api/partners/p1"],
    ["POST", "/api/contacts", { name: "New Person" }], ["PUT", "/api/contacts/k1", { name: "Renamed" }], ["DELETE", "/api/contacts/k1"],
    ["POST", "/api/pursuits", { title: "New Pursuit" }], ["PUT", "/api/pursuits/o1", { stage: "Won" }], ["DELETE", "/api/pursuits/o1"],
    ["POST", "/api/responses", { title: "x", kind: "RFI", owner: "JM", due: "2030-01-01T10:00" }], ["PUT", "/api/responses/r1", { title: "Renamed" }],
    ["POST", "/api/responses/r1/status", { status: "Skipped" }], ["DELETE", "/api/responses/r1"],
    ["POST", "/api/followups/f1/done", { done: true }], ["POST", "/api/import/batches/b0/undo"]
  ];
  for (const [method, url, body] of viewerWrites) {
    const r = await viewer.req(method, url, { body });
    check(`viewer ${method} ${url} -> 403 (capability)`, r.status === 403 && r.json?.code === "forbidden", `${r.status} ${r.text}`);
  }
  check("viewer denials changed nothing", (await admin.get("/api/partners")).json.length === partnersBefore);

  // ----- CSRF -----
  const noCsrf = await admin.req("POST", "/api/partners", { body: { name: "No token Co" }, csrf: false });
  check("POST without CSRF token -> 403 CSRF message", noCsrf.status === 403 && /form token is missing or expired/.test(noCsrf.json?.error || ""), noCsrf.text);

  // ----- Admin writes -----
  const stamp = Date.now().toString(36);
  const created = await admin.req("POST", "/api/partners", { body: { name: `Blackbox Sample Co ${stamp}`, type: "Sub" } });
  check("admin create partner -> 201", created.status === 201 && created.json?.id, created.text);
  const pid = created.json?.id;
  const edited = await admin.req("PUT", `/api/partners/${pid}`, { body: { ta: "Signed" } });
  check("admin edit partner -> 200", edited.status === 200 && edited.json?.ta === "Signed", edited.text);
  const deleted = await admin.req("DELETE", `/api/partners/${pid}`);
  check("admin delete partner -> 200", deleted.status === 200 && deleted.json?.ok === true, deleted.text);
  check("deleted partner -> 404", (await admin.get(`/api/partners/${pid}`)).status === 404);

  const csv = `name,type\nBlackbox Import Co ${stamp},Sub\n`;
  const preview = await admin.req("POST", "/api/import/preview", { body: { kind: "partners", csv } });
  check("import preview -> 1 new row", preview.status === 200 && preview.json?.counts?.new === 1, preview.text.slice(0, 200));
  const commit = await admin.req("POST", "/api/import/commit", { body: { kind: "partners", csv, filename: "blackbox.csv" } });
  check("import commit -> 201 added 1", commit.status === 201 && commit.json?.added === 1, commit.text);
  const undo = await admin.req("POST", `/api/import/batches/${commit.json?.batchId}/undo`);
  check("import undo -> removed 1", undo.status === 200 && undo.json?.removed === 1, undo.text);
  const batches = await admin.get("/api/import/batches");
  check("import batches list -> 200", batches.status === 200 && Array.isArray(batches.json));

  const exp = await admin.get("/api/export/partners.csv");
  check("admin export CSV -> 200 text/csv attachment", exp.status === 200 && /text\/csv/.test(exp.headers.get("content-type")) && /attachment/.test(exp.headers.get("content-disposition") || "") && /^id,name/.test(exp.text), String(exp.status));
  const users = await admin.get("/api/users");
  check("admin list users -> includes admin and viewer, no hashes", users.status === 200 && users.json.some(u => u.email === ADMIN_EMAIL.toLowerCase()) && users.json.some(u => u.email === VIEWER_EMAIL.toLowerCase()) && !users.text.includes("password_hash") && !users.text.includes("pbkdf2"), users.text.slice(0, 200));
  const act = await admin.get("/api/activity?limit=50");
  check("admin activity log -> shows create/edit/delete/import/export", act.status === 200 && ["create", "edit", "delete", "import", "import_undo", "export"].every(a => act.json.some(e => e.action === a)), act.text.slice(0, 200));
  const appPage = await admin.get("/login");
  check("signed-in GET /login -> 302 /", appPage.status === 302 && appPage.headers.get("location") === "/");

  // ----- logout -----
  const oldSid = viewer.jar.get("iqsig_sid");
  const out = await viewer.req("POST", "/api/auth/logout");
  check("viewer logout -> 200 and clears cookie", out.status === 200 && out.setCookies.some(c => c.startsWith("iqsig_sid=;")), out.text);
  const replay = new Session("replay");
  replay.jar.set("iqsig_sid", oldSid);
  check("old session after logout -> 401", (await replay.get("/api/auth/me")).status === 401);
  const aout = await admin.req("POST", "/api/auth/logout");
  check("admin logout -> 200", aout.status === 200);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error(scrub(err?.stack || err)); process.exit(1); });
