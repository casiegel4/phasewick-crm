#!/usr/bin/env node
// Small local load test: about 15 people using the app at once, with made-up data. Run it with `npm run load-test`.
//
// It can only test your own computer. It takes no address: it starts its own `wrangler dev --local` on 127.0.0.1 with a
// throwaway database, checks that it is really talking to that copy, runs, then stops it and deletes the database.
// AI calls go to a stand-in server inside this script, and no mail sender is attached, so nothing is sent or paid for.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const WORKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "127.0.0.1";
const REQUEST_TIMEOUT_MS = 30000, START_TIMEOUT_MS = 120000;

// ---------- options ----------
const USAGE = `Usage: npm run load-test -- [options]
  --users N      people using the app at the same time (default 15, 1 to 100)
  --seconds N    how long to run (default 30, 1 to 600)
  --think N      average pause between one person's steps, in ms (default 500, 0 to 10000)
  --pursuits N   made-up pursuits added to the sample data (default 300, 0 to 5000)
There is no option for an address: this script only tests a copy it starts on this computer.`;
const quit = msg => { console.error(`${msg}\n\n${USAGE}`); process.exit(2); };

function options() {
  const opt = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({ options: { users: opt, seconds: opt, think: opt, pursuits: opt, help: { type: "boolean" } } }));
  } catch (err) { quit(err.message); }
  if (values.help) { console.log(USAGE); process.exit(0); }
  const int = (name, dflt, min, max) => {
    const n = values[name] === undefined ? dflt : /^\d+$/.test(values[name]) ? Number(values[name]) : NaN;
    if (!(n >= min && n <= max)) quit(`--${name} must be a whole number from ${min} to ${max}.`);
    return n;
  };
  return { users: int("users", 15, 1, 100), seconds: int("seconds", 30, 1, 600), think: int("think", 500, 0, 10000), pursuits: int("pursuits", 300, 0, 5000) };
}
const OPT = options();

// ---------- the local copy of the app ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "phasewick-load-test-"));
const marker = `Load test ${crypto.randomBytes(6).toString("hex")}`;
const password = `Aa1-${crypto.randomBytes(18).toString("hex")}`;
const ADMIN = "admin@example.com";
let child, childLog = "", ai, stopping = false;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const listen = server => new Promise((resolve, reject) => server.once("error", reject).listen(0, HOST, () => resolve(server.address().port)));
async function freePort() {
  const s = net.createServer();
  const port = await listen(s);
  await new Promise(r => s.close(r));
  return port;
}

/** Stands in for the AI provider: every request gets the same short answer. */
let aiCalls = 0;
const startFakeAi = () => {
  ai = http.createServer((req, res) => {
    req.resume().on("end", () => {
      aiCalls++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_load_test", type: "message", role: "assistant", content: [{ type: "text", text: "Load test answer." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
    });
  });
  return listen(ai);
};

function startWorker(port, aiPort) {
  // --env-file replaces worker/.dev.vars, so real keys a developer keeps there are not loaded.
  const vars = {
    APP_NAME: marker, PUBLIC_URL: `http://${HOST}:${port}`, COOKIE_SECURE: "false",
    SEED_ADMIN_EMAIL: ADMIN, SEED_ADMIN_PASSWORD: password, FORCE_PASSWORD_CHANGE_ON_CREATE: "0",
    // Everyone signs in from one address here, so the per-address limit would only measure itself.
    LOGIN_RATE_LIMIT: "1000000",
    AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "load-test-not-a-key", ANTHROPIC_BASE_URL: `http://${HOST}:${aiPort}`,
    WELCOME_EMAIL_ENABLED: "0", PASSWORD_RESET_ENABLED: "0", FOLLOWUP_EMAILS_ENABLED: "0"
  };
  const envFile = path.join(tmp, "load-test.env");
  fs.writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}="${v}"\n`).join(""), { mode: 0o600 });
  // The child gets no Cloudflare login, and no setting that would copy this shell's variables into the Worker.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLOUDFLARE|CF)_/i.test(k)));
  child = spawn(process.execPath, [path.join(WORKER, "node_modules", "wrangler", "bin", "wrangler.js"), "dev", "--local", "--ip", HOST, "--port", String(port),
    "--inspector-port", "0", "--persist-to", path.join(tmp, "state"), "--env-file", envFile, "--show-interactive-dev-session=false"],
  { cwd: WORKER, env: { ...env, WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  const keep = d => { childLog = (childLog + d).slice(-4000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  child.on("error", keep);
}

async function stop() {
  if (stopping) return;
  stopping = true;
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise(r => child.once("exit", r));
    // Wrangler runs helper processes, so stop the whole group.
    const kill = sig => {
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else try { process.kill(-child.pid, sig); } catch { /* already gone */ }
    };
    kill("SIGTERM");
    if (await Promise.race([gone.then(() => false), sleep(5000).then(() => true)])) { kill("SIGKILL"); await Promise.race([gone, sleep(2000)]); }
  }
  ai?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { console.error(`Could not delete ${tmp}`); }
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { void stop().then(() => process.exit(130)); });

// ---------- requests ----------
const samples = new Map(); // step name -> { ms: number[], errors: number }
const problems = new Map(); // what went wrong -> how often

class Person {
  constructor(base, email) { this.base = base; this.email = email; this.jar = new Map(); this.csrf = ""; }
  /** One request, not timed. Throws unless the status is one of `expect`. */
  async send(method, url, { body, expect = [200] } = {}) {
    const headers = { accept: "application/json" };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers["x-csrf-token"] = this.csrf;
    const res = await fetch(this.base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    for (const c of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c) || [];
      if (value) this.jar.set(name, value); else if (name) this.jar.delete(name);
    }
    const text = await res.text();
    if (!expect.includes(res.status)) throw new Error(`HTTP ${res.status} ${text.slice(0, 120)}`);
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }
  /** One timed step. `ok` checks the answer, so an empty or wrong 200 counts as an error too. */
  async step(name, run, ok) {
    const s = samples.get(name) || samples.set(name, { ms: [], errors: 0 }).get(name);
    const t = performance.now();
    try {
      const out = await run();
      const ms = performance.now() - t;
      if (!ok(out)) throw new Error("unexpected answer");
      s.ms.push(ms);
      return true;
    } catch (err) {
      s.errors++;
      const what = `${name}: ${err.name === "TimeoutError" ? `no answer in ${REQUEST_TIMEOUT_MS / 1000} s` : err.cause?.code || err.message}`;
      problems.set(what, (problems.get(what) || 0) + 1);
      return false;
    }
  }
  async signIn() {
    this.jar.clear();
    this.csrf = (await this.send("GET", "/api/auth/csrf")).data.csrfToken;
    const { data } = await this.send("POST", "/api/auth/login", { body: { email: this.email, password } });
    if (data.csrfToken) this.csrf = data.csrfToken;
    return data;
  }
}

// ---------- setup ----------
async function waitUntilReady(base) {
  const end = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < end) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("wrangler dev stopped before it was ready.");
    let info;
    try { info = await (await fetch(`${base}/api/app-info`, { signal: AbortSignal.timeout(5000), redirect: "manual" })).json(); } catch { await sleep(300); continue; }
    if (info.appName !== marker) throw new Error("The server that answered is not the copy this script started, so nothing was run against it.");
    return;
  }
  throw new Error(`wrangler dev was not ready after ${START_TIMEOUT_MS / 1000} seconds.`);
}

const pick = (list, i) => list[i % list.length];
const inDays = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const madeUpPursuit = i => ({
  title: `${pick(["Network", "Help Desk", "Cloud", "Security", "Training", "Data"], i)} ${pick(["Support", "Modernization", "Operations", "Migration"], i >> 1)} Sample ${i + 1}`,
  agency: `Department of Example ${pick(["Services", "Logistics", "Health", "Records", "Energy"], i)}`, solicitation: `LOAD-${String(i + 1).padStart(4, "0")}`,
  naics: pick(["541512", "541519", "541611", "611420"], i), role: pick(["Prime", "Sub"], i), owner: pick(["JM", "AP"], i),
  stage: pick(["Identified", "Qualifying", "Capture", "Proposal", "Submitted"], i), due: inDays((i % 120) + 1),
  totalValue: String(250000 * ((i % 40) + 1)), notes: "Made-up record for the load test. ".repeat(5).trim()
});

async function setUp(base) {
  const admin = new Person(base, ADMIN);
  await admin.signIn();
  for (let i = 0; i < OPT.pursuits; i++) await admin.send("POST", "/api/pursuits", { body: madeUpPursuit(i), expect: [201] });
  const roles = ["Member", "Editor", "Manager", "Viewer", "Admin"], people = [];
  for (let i = 0; i < OPT.users; i++) {
    const email = `load${i + 1}@example.com`;
    await admin.send("POST", "/api/users", { body: { email, name: `Load Tester ${i + 1}`, role: pick(roles, i), password }, expect: [201] });
    people.push(new Person(base, email));
  }
  // One Ask AI question, to prove AI goes to the stand-in and not to a real provider.
  await admin.send("POST", "/api/ai/ask", { body: { question: "What is due next?" } });
  if (aiCalls !== 1) throw new Error("AI did not go to the stand-in server, so the test was not run.");
  // Custom Home dashboards are newer than the rest of the app; without them Home makes one request.
  const custom = (await admin.send("GET", "/api/dashboards", { expect: [200, 404] })).status === 200;
  const pursuits = (await admin.send("GET", "/api/pursuits")).data.length;
  return { people, custom, pursuits };
}

// ---------- the test ----------
const SEARCHES = ["support", "cloud", "sample", "example", "security", "network migration", "zzz-no-match"];

async function use(person, index, custom, end) {
  const get = async url => (await person.send("GET", url)).data;
  const running = () => Date.now() < end && !stopping;
  const pause = () => sleep(OPT.think * (0.5 + Math.random()));
  await sleep(Math.random() * Math.min(1000, OPT.seconds * 200)); // people do not all click at the same instant
  for (let round = index; running(); round++) {
    const steps = [
      ["Bootstrap", () => get("/api/bootstrap"), d => d.pursuits.length > 0],
      // The page asks for these together, so the step is as slow as its slowest answer.
      ["Home dashboards", () => Promise.all(["/api/dashboard", ...(custom ? ["/api/dashboards", "/api/roadmap?scope=company", "/api/pipeline-history?days=90"] : [])].map(get)), d => d.every(Boolean)],
      ["Search", () => get(`/api/search?${new URLSearchParams({ q: pick(SEARCHES, round), limit: "8" })}`), d => Array.isArray(d.groups)],
      ["Pursuit list", () => get("/api/pursuits"), d => d.length > 0],
      ["Search", () => get(`/api/search?${new URLSearchParams({ q: pick(SEARCHES, round + 3), limit: "8" })}`), d => Array.isArray(d.groups)]
    ];
    // Not signed in: every later step would fail for the same reason, so try signing in again instead.
    if (!await person.step("Login", () => person.signIn(), d => d.user?.email === person.email)) { await sleep(500); continue; }
    for (const [name, run, ok] of steps) {
      await pause();
      if (!running()) return;
      await person.step(name, run, ok);
    }
    await pause();
    await person.send("POST", "/api/auth/logout").catch(() => { /* not part of the test */ });
  }
}

/** Nearest-rank percentile. */
const pct = (sorted, p) => (sorted.length ? sorted[Math.ceil((p / 100) * sorted.length) - 1] : NaN);

function report(custom, elapsedMs) {
  const row = (name, ms, errors) => {
    const s = [...ms].sort((a, b) => a - b), show = v => (Number.isNaN(v) ? "-" : v.toFixed(0));
    console.log(name.padEnd(18) + [ms.length + errors, show(pct(s, 50)), show(pct(s, 95)), show(s.at(-1) ?? NaN), errors].map(v => String(v).padStart(9)).join(""));
  };
  console.log(`\n${"Step".padEnd(18)}${["Count", "p50 ms", "p95 ms", "Max ms", "Errors"].map(h => h.padStart(9)).join("")}`);
  for (const [name, s] of samples) row(name, s.ms, s.errors);
  const all = [...samples.values()], errors = all.reduce((n, s) => n + s.errors, 0);
  row("All steps", all.flatMap(s => s.ms), errors);
  console.log(`\nRan for ${(elapsedMs / 1000).toFixed(1)} s. Home was tested ${custom ? "with" : "without"} custom dashboards${custom ? "" : " (this version of the app does not have them)"}.`);
  if (errors) {
    console.log("\nErrors:");
    for (const [what, n] of [...problems].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${n} x ${what}`);
  }
  return errors;
}

async function main() {
  console.log("Starting a local copy of the app with a throwaway database...");
  const aiPort = await startFakeAi(), port = await freePort(), base = `http://${HOST}:${port}`;
  startWorker(port, aiPort);
  await waitUntilReady(base);
  console.log(`Adding made-up data: ${OPT.pursuits} pursuits and ${OPT.users} users...`);
  const { people, custom, pursuits } = await setUp(base);
  console.log(`Running ${OPT.users} people at once for ${OPT.seconds} seconds against ${base} (${pursuits} pursuits)...`);
  const t = Date.now();
  await Promise.all(people.map((p, i) => use(p, i, custom, t + OPT.seconds * 1000)));
  return report(custom, Date.now() - t);
}

let code = 0;
try { code = (await main()) ? 1 : 0; } catch (err) {
  if (!stopping) {
    code = 1;
    console.error(`\nThe load test could not run: ${err.message}`);
    if (childLog.trim()) console.error(`\nLast output from wrangler dev:\n${childLog.split(password).join("[redacted]").trim()}`);
  }
}
if (!stopping) { await stop(); process.exit(code); }
