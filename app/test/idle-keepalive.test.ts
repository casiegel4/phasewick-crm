// Idle keep-alive: runs the real idle sign-out block from public/core.js in a vm with fake timers,
// localStorage, window events and App.api/fetch. Covers active typing, a truly idle page, and idle off.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const PUBLIC = new URL("../public/", import.meta.url);
const coreJs = fs.readFileSync(new URL("core.js", PUBLIC), "utf8");
const grab = (re: RegExp, name: string) => { const m = re.exec(coreJs); assert.ok(m, `${name} found in core.js`); return m![0]; };
const idleSrc = grab(/^  \/\/ ---------- idle sign-out ----------[\s\S]*?\n  App\.startIdleWatch = minutes => \{[\s\S]*?\n  \};$/m, "idle sign-out block");
const apiSrc = grab(/^  App\.api = async \(method, url, body, extra\) => \{[\s\S]*?\n  \};$/m, "App.api");
const flush = () => new Promise<void>(r => setImmediate(r));

type Timer = { id: number; kind: "interval" | "timeout"; fn: () => void; ms: number; next: number };
function fakeTimers() {
  let now = 0, nid = 1;
  const q = new Map<number, Timer>();
  const api = {
    now: () => now,
    setInterval(fn: () => void, ms = 0) {
      const id = nid++;
      q.set(id, { id, kind: "interval", fn, ms: ms || 0, next: now + (ms || 0) });
      return id;
    },
    clearInterval(id: number) { q.delete(id); },
    setTimeout(fn: () => void, ms = 0) {
      const id = nid++;
      q.set(id, { id, kind: "timeout", fn, ms: ms || 0, next: now + (ms || 0) });
      return id;
    },
    clearTimeout(id: number) { q.delete(id); },
    tick(ms: number) {
      const end = now + ms;
      for (;;) {
        let due: Timer | undefined;
        for (const t of q.values()) if (t.next <= end && (!due || t.next < due.next || (t.next === due.next && t.id < due.id))) due = t;
        if (!due) break;
        now = due.next;
        if (due.kind === "timeout") q.delete(due.id);
        else due.next = now + due.ms;
        due.fn();
      }
      now = end;
    },
    count: () => q.size,
    reset() { now = 0; nid = 1; q.clear(); }
  };
  return api;
}

function loadIdle() {
  const timers = fakeTimers();
  const store: Record<string, string> = {};
  const localStorage = {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; }
  };
  const listeners: Record<string, Function[]> = {};
  const window: any = {
    addEventListener: (t: string, f: Function) => { (listeners[t] ||= []).push(f); },
    dispatchEvent: (t: string) => { (listeners[t] || []).forEach(f => f({ type: t })); }
  };
  const location: { href: string } = { href: "/" };
  const fetches: { url: string; headers: Record<string, string> }[] = [];
  const fetch = async (url: string, opts: any = {}) => {
    fetches.push({ url, headers: { ...(opts.headers || {}) } });
    return {
      ok: true, status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ idleMinutes: 2 }),
      text: async () => "{}"
    };
  };
  // Date.now must follow the fake clock so idleMs and the keep-alive gate stay in sync with tick().
  const FakeDate: any = function (this: any, ...args: any[]) {
    if (!(this instanceof FakeDate)) return new FakeDate(...args);
    const d = args.length ? new (Date as any)(...args) : new (Date as any)(timers.now());
    Object.setPrototypeOf(d, FakeDate.prototype);
    return d;
  };
  FakeDate.prototype = Date.prototype;
  FakeDate.now = () => timers.now();
  FakeDate.parse = Date.parse;
  FakeDate.UTC = Date.UTC;

  const ctx: any = {
    window, localStorage, location, fetch,
    setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    Date: FakeDate, Math, Number, String, Array, Object, Promise, JSON
  };
  vm.runInNewContext(`const App = (window.App = {});\nApp.toast = () => {};\nApp.csrf = "test";\n${idleSrc}\n${apiSrc};`, ctx);
  const App = window.App;
  const fireInput = () => { window.dispatchEvent("keydown"); };
  return { App, timers, fetches, location, fireInput, listeners };
}

test("active typing past the idle window sends keep-alives about once a minute with a small X-Idle-Ms", async () => {
  const x = loadIdle();
  x.App.startIdleWatch(2);
  // Keep typing every 10s for a little over 3 minutes (past the 2-minute idle window).
  for (let t = 0; t < 190_000; ) {
    x.fireInput();
    x.timers.tick(10_000);
    t += 10_000;
  }
  await flush();
  const keeps = x.fetches.filter(f => f.url === "/api/auth/me");
  assert.ok(keeps.length >= 2 && keeps.length <= 4, `expected ~3 keep-alives, got ${keeps.length}`);
  for (const f of keeps) {
    const idle = Number(f.headers["X-Idle-Ms"]);
    assert.ok(Number.isFinite(idle) && idle >= 0 && idle <= 60_000, `X-Idle-Ms should be small, got ${idle}`);
  }
  assert.equal(x.location.href, "/", "still signed in while actively typing");
});

test("a truly idle page sends no keep-alive after the person stops, and still reaches the idle sign-out redirect", async () => {
  const x = loadIdle();
  x.App.startIdleWatch(2);
  x.fireInput();
  // First minute: still within ACTIVE_WITHIN_MS when the keep-alive interval fires.
  x.timers.tick(60_000);
  await flush();
  const afterFirst = x.fetches.length;
  assert.equal(afterFirst, 1, "one keep-alive while still inside the active window");
  assert.ok(Number(x.fetches[0].headers["X-Idle-Ms"]) <= 60_000);
  // Stop interacting. Further keep-alive ticks must not send (idle > 60s).
  x.timers.tick(60_000);
  await flush();
  assert.equal(x.fetches.length, afterFirst, "no keep-alive after the person stops");
  assert.equal(x.location.href, "/login?reason=idle", "idle limit reached two minutes after last input");
  assert.equal(x.fetches.length, afterFirst, "still no keep-alive after stop");
});

test("when idleMinutes is 0 or missing, no timer starts and nothing fires", () => {
  for (const minutes of [0, undefined, null, ""] as unknown[]) {
    const x = loadIdle();
    const before = x.timers.count();
    x.App.startIdleWatch(minutes as any);
    assert.equal(x.timers.count(), before, `no timers for idleMinutes=${String(minutes)}`);
    x.timers.tick(10 * 60_000);
    assert.equal(x.fetches.length, 0);
    assert.equal(x.location.href, "/");
  }
});
