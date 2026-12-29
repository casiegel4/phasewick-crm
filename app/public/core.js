// Adapted from demo/core.js: same helpers, dialogs and form engine; storage replaced by the server API.
(function () {
  "use strict";
  const App = (window.App = {});

  // ---------- constants ----------
  // Stage order lives in one place, STAGES in src/pipeline.ts. /api/bootstrap sends it and App.refresh fills these in.
  App.STAGES = [];
  App.OPEN = [];
  App.CLOSED = [];
  /** Open stages where the response is already in, so the due date no longer counts down. */
  App.RESPONDED = [];
  App.CONTRACT_TYPES = [];
  App.PLACEHOLDER_TYPES = [];
  App.SOL_TYPES = ["Sources Sought", "RFI", "Draft RFP", "RFP", "Task order", "OTA call"];
  App.SET_ASIDES = ["Small Business", "SDVOSB", "VOSB", "8(a)", "WOSB", "HUBZone", "Full and Open", "Not applicable"];
  App.ROLES = ["Prime", "Sub"];
  App.ROUTES = ["Own bid", "Partner vehicle", "OTA consortium", "Open market"];
  App.PRIORITIES = ["High", "Medium", "Low"];
  App.BIDS = ["Pending", "Bid", "No-bid"];
  App.PARTNER_TYPES = ["Prime", "Sub", "Mentor", "Consortium"];
  App.TA = ["Not started", "In draft", "Signed", "Expired"];
  App.NDA = ["Not started", "Requested", "On file"];
  App.CONTACT_KINDS = ["Government", "Partner"];
  App.CONTACT_ROLES = ["Contracting officer", "Contract specialist", "COR", "Program manager", "Small business specialist", "Technical lead", "Partner BD", "Partner executive", "Other"];
  App.FU_TYPES = ["Call", "Email", "Meeting", "Task"];
  App.ACT_TYPES = ["Call", "Email", "Meeting", "Event", "Note"];
  App.COLL = { __proto__: null, pursuit: "pursuits", partner: "partners", contact: "contacts", followup: "followups", contract: "contracts", response: "responses" };
  App.RB_KINDS = ["RFI", "Market Survey", "Sources sought", "Solicitation", "Partner request"];
  App.RB_STATUSES = ["New", "Drafting", "Ready for review", "Sent", "Skipped"];
  // Same groups as RB_GROUPS in src/features.ts: each has its own due and overdue view.
  App.RB_GROUPS = [
    { key: "rfi", label: "RFI / Market Survey / Sources Sought", kinds: ["RFI", "Market Survey", "Sources sought"] },
    { key: "solicitation", label: "Solicitation", kinds: ["Solicitation"] },
    { key: "partner", label: "Partner request", kinds: ["Partner request"] }
  ];
  App.TP_METHODS = ["Call", "Email", "Meeting", "Event", "Note"];

  // ---------- dates ----------
  const pad = n => String(n).padStart(2, "0");
  const now = new Date();
  const TODAY = (App.TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
  const utc = s => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  App.utc = utc;
  App.isISO = s => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !isNaN(utc(s));
  App.addDays = (iso, n) => new Date(utc(iso) + n * 864e5).toISOString().slice(0, 10);
  App.dayOffset = n => App.addDays(TODAY, n);
  App.daysFrom = iso => Math.round((utc(iso) - utc(TODAY)) / 864e5);
  App.fmtDate = (iso, opts) => {
    if (!App.isISO(iso)) return "";
    const sameYear = iso.slice(0, 4) === TODAY.slice(0, 4);
    return new Date(utc(iso)).toLocaleDateString("en-US", Object.assign({ month: "short", day: "numeric", timeZone: "UTC" }, sameYear ? {} : { year: "numeric" }, opts));
  };
  // FOR-28 G13: the one short date ("Dec 5, 2026", always with the year) and date-and-time stamp ("Dec 5, 2026, 3:04 PM")
  // every page uses. A plain YYYY-MM-DD is a calendar day (read in UTC, so it never shifts); anything else is a moment.
  App.fmtDay = v => {
    if (App.isISO(v)) return new Date(utc(v)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
    const d = v ? new Date(v) : null;
    return d && !isNaN(d) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
  };
  App.fmtStamp = v => {
    const d = v ? new Date(v) : null;
    return d && !isNaN(d) ? d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  };
  App.fmtLong = iso => App.isISO(iso) ? new Date(utc(iso)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
  App.byDate = key => (a, b) => (App.isISO(a[key]) ? utc(a[key]) : Infinity) - (App.isISO(b[key]) ? utc(b[key]) : Infinity);
  // Respond-by times are local "YYYY-MM-DDTHH:MM" strings (the datetime-local input format).
  const DT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
  App.dtTime = s => { const m = DT.exec(s || ""); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime() : NaN; };
  App.isDT = s => !isNaN(App.dtTime(s));
  App.hourOffset = n => {
    const t = new Date(Date.now() + n * 36e5);
    t.setMinutes(Math.round(t.getMinutes() / 5) * 5, 0, 0);
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
  };
  App.fmtDT = s => App.isDT(s) ? new Date(App.dtTime(s)).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  App.fiscalQuarter = iso => {
    const dt = new Date(utc(iso)), m = dt.getUTCMonth(), y = dt.getUTCFullYear();
    const fy = m >= 9 ? y + 1 : y;
    return { fy, q: Math.floor(((m + 3) % 12) / 3) + 1, label: `FY${String(fy).slice(2)} Q${Math.floor(((m + 3) % 12) / 3) + 1}` };
  };

  // ---------- numbers ----------
  // Every number on screen goes through this one en-US Intl.NumberFormat helper: thousands separators, and only the decimals a
  // value really has (counts stay plain integers). Money is $1,234, with cents only when the amount has them after rounding.
  // Anything that is not a finite number ("–", "") comes back as text.
  const NUM_FMT = { __proto__: null };
  const fmtNumber = (n, money) => {
    const v = typeof n === "number" ? n : typeof n === "string" && n.trim() ? Number(n) : NaN;
    if (!Number.isFinite(v)) return n == null ? "" : String(n);
    const x = (money ? Math.round(v * 100) / 100 : v) || 0;
    const key = !money ? "num" : Number.isInteger(x) ? "usd" : "usd.cents";
    const f = NUM_FMT[key] || (NUM_FMT[key] = new Intl.NumberFormat("en-US", !money ? { maximumFractionDigits: 20 }
      : { style: "currency", currency: "USD", minimumFractionDigits: key === "usd" ? 0 : 2, maximumFractionDigits: key === "usd" ? 0 : 2 }));
    return f.format(x);
  };
  App.fmtNum = n => fmtNumber(n, false);
  App.fmtMoney = n => fmtNumber(n, true);

  // ---------- small helpers ----------
  App.$ = (s, r = document) => r.querySelector(s);
  App.$$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (App.esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  App.plural = (n, w, pl) => `${App.fmtNum(n)} ${n === 1 ? w : pl || w + "s"}`;
  App.initials = name => String(name || "?").replace(/[^A-Za-z ]/g, " ").split(" ").filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "?";
  App.matches = (q, ...fields) => {
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = fields.flat().join(" ").toLowerCase();
    return words.every(w => hay.includes(w));
  };
  // FOR-28 G13: one money format everywhere ("$1,200", or "$1,200.50" when there are cents), same as App.fmtMoney.
  App.money = n => App.fmtMoney(Number(n || 0));
  /** Only absolute http(s) links become clickable; the server refuses anything else, this is a second guard. */
  App.isHttpUrl = s => /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(String(s || ""));
  App.uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  App.unique = arr => Array.from(new Set(arr.filter(Boolean))).sort((a, b) => a.localeCompare(b));

  // ---------- server API ----------
  // Records live on the server. App.db is a read cache refreshed from /api/bootstrap after each change.
  const PREFS_KEY = "iqsig-crm-prefs";
  App.prefs = (() => {
    const base = { theme: "", pipeMode: "board", navPinned: false };
    try { return Object.assign(base, JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")); } catch (e) { return base; }
  })();
  App.savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(App.prefs)); } catch (e) { /* private mode */ } };
  App.csrf = "";
  // G11: deletes held for the Undo window, keyed "<kind>:<id>". See App.undoableDelete below.
  // Confirmed deletes that fail during a pagehide keepalive are stored in localStorage (per user) and retried on the next boot.
  App.pendingDeletes = new Map();
  const PENDING_DEL_RE = /^\/api\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._~%-]+)+$/;
  App.pendingDeleteStoreKey = () => (App.user && App.user.id != null ? `bd-pending-deletes:${App.user.id}` : "");
  App.readPersistedDeletes = () => {
    const k = App.pendingDeleteStoreKey();
    if (!k || typeof localStorage === "undefined") return [];
    try {
      const raw = JSON.parse(localStorage.getItem(k) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw.filter(x => x && typeof x.kind === "string" && x.id != null && typeof x.url === "string" && PENDING_DEL_RE.test(x.url) && !x.url.includes("//"));
    } catch (e) { return []; }
  };
  App.writePersistedDeletes = list => {
    const k = App.pendingDeleteStoreKey();
    if (!k || typeof localStorage === "undefined") return;
    try {
      if (!list.length) localStorage.removeItem(k);
      else localStorage.setItem(k, JSON.stringify(list.map(x => ({ kind: x.kind, id: x.id, url: x.url }))));
    } catch (e) { /* private mode */ }
  };
  App.rememberHeldDelete = entry => {
    if (!entry || !entry.url) return;
    const key = `${entry.kind}:${entry.id}`;
    App.writePersistedDeletes(App.readPersistedDeletes().filter(x => `${x.kind}:${x.id}` !== key).concat([{ kind: entry.kind, id: entry.id, url: entry.url }]));
  };
  App.forgetHeldDelete = (kind, id) => {
    App.writePersistedDeletes(App.readPersistedDeletes().filter(x => `${x.kind}:${x.id}` !== `${kind}:${id}`));
  };
  // ---------- idle sign-out ----------
  // The server signs a session out after SESSION_IDLE_MINUTES without real input. Every request says how long ago the
  // person last typed, clicked, scrolled or touched (X-Idle-Ms), so background refreshes never count as activity.
  // The time is shared across tabs, so working in one tab keeps the others signed in too.
  const IDLE_KEY = "phasewick-last-input";
  let lastInput = Date.now(), lastShared = 0;
  const readSharedInput = () => {
    try { const v = Number(localStorage.getItem(IDLE_KEY)); if (v > lastInput && v <= Date.now()) lastInput = v; } catch (e) { /* private mode */ }
    return lastInput;
  };
  App.noteInput = () => {
    lastInput = Date.now();
    if (lastInput - lastShared < 5000) return;
    lastShared = lastInput;
    try { localStorage.setItem(IDLE_KEY, String(lastInput)); } catch (e) { /* private mode */ }
  };
  if (typeof window !== "undefined" && window.addEventListener) {
    ["pointerdown", "keydown", "wheel", "touchstart"].forEach(ev => window.addEventListener(ev, App.noteInput, { passive: true, capture: true }));
  }
  App.idleMs = () => Math.max(0, Date.now() - readSharedInput());
  App.signedOutForIdle = () => { location.href = "/login?reason=idle"; };
  // Watches the idle limit the server reported (/api/auth/me idleMinutes). Two minutes before it, a toast offers to stay
  // signed in; at the limit the page goes to the sign-in screen, which explains why. 0 or missing turns the watch off.
  App.startIdleWatch = minutes => {
    clearInterval(App.startIdleWatch.timer);
    clearInterval(App.startIdleWatch.keepAlive);
    const limit = Number(minutes) * 60000;
    if (!(limit > 0)) return;
    const warnAt = Math.max(limit - 120000, limit / 2);
    let warned = false;
    const stopWatch = () => { clearInterval(App.startIdleWatch.timer); clearInterval(App.startIdleWatch.keepAlive); };
    App.startIdleWatch.timer = setInterval(() => {
      const idle = App.idleMs();
      if (idle >= limit) { stopWatch(); App.signedOutForIdle(); return; }
      if (idle >= warnAt && !warned) {
        warned = true;
        const left = Math.max(1, Math.round((limit - idle) / 60000));
        App.toast(`You'll be signed out in about ${left} minute${left === 1 ? "" : "s"} without activity.`, [{
          label: "Stay signed in",
          run: () => { App.noteInput(); App.api("GET", "/api/auth/me").catch(() => { /* a 401 already redirects */ }); }
        }]);
      } else if (idle < warnAt) warned = false;
    }, 15000);
    // While the person is actively using the page, nudge the server about once a minute so last_seen_at
    // advances without a save. Only requests within 60s of real input count (same rule as the server).
    App.startIdleWatch.keepAlive = setInterval(() => {
      if (App.idleMs() > 60_000) return;
      App.api("GET", "/api/auth/me").catch(() => { /* a 401 already redirects */ });
    }, 60_000);
  };
  App.api = async (method, url, body, extra) => {
    const opts = { method, headers: { Accept: "application/json", "X-Idle-Ms": String(App.idleMs()) }, credentials: "same-origin" };
    // keepalive lets a held delete (G11) still reach the server while the page is being left.
    if (extra && extra.keepalive) opts.keepalive = true;
    if (method !== "GET") opts.headers["X-CSRF-Token"] = App.csrf;
    if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opts); }
    catch (e) { const err = new Error("Could not reach the server. Check that it is running and try again."); err.status = 0; throw err; }
    const type = res.headers.get("content-type") || "";
    if (res.status === 401 && !url.startsWith("/api/auth/login")) {
      let idle = false;
      if (type.includes("application/json")) { try { idle = (await res.json()).code === "idle"; } catch (e) { /* plain sign-in */ } }
      if (idle) App.signedOutForIdle(); else location.href = "/login";
      throw new Error("Please sign in.");
    }
    const data = type.includes("application/json") ? await res.json() : await res.text();
    // A sensitive action needs a fresh password or MFA code: ask once, then send the same request again (account.js).
    if (res.status === 403 && data && data.code === "step_up_required" && App.confirmIdentity && !(extra && extra.steppedUp)) {
      if (await App.confirmIdentity(data.method)) return rawApi(method, url, body, { ...extra, steppedUp: true });
      data.error = "Not confirmed, so nothing was changed.";
    }
    if (!res.ok) { const err = new Error((data && data.error) || `Request failed (${res.status}).`); err.status = res.status; err.data = data; throw err; }
    return data;
  };
  const rawApi = App.api; // the repeat skips wrappers added later, which still see the one final result
  App.refresh = async () => {
    const data = await App.api("GET", "/api/bootstrap");
    App.db = Object.assign({ followups: [], contracts: [], responses: [] }, data);
    // G11: a delete still inside its Undo window stays hidden even though the server still has the record.
    if (App.pendingDeletes) App.pendingDeletes.forEach(p => { if (p.coll && Array.isArray(App.db[p.coll])) App.db[p.coll] = App.db[p.coll].filter(x => String(x.id) !== String(p.id)); });
    if (data.stages) { App.STAGES = data.stages.all; App.OPEN = data.stages.open; App.CLOSED = data.stages.closed; App.RESPONDED = data.stages.responded; }
    if (data.financial) { App.CONTRACT_TYPES = data.financial.contractTypes; App.PLACEHOLDER_TYPES = data.financial.placeholderTypes; }
    // Custom field definitions come once per refresh, not per record. Without them forms simply show no custom section.
    try { App.db.customFields = (await App.api("GET", "/api/custom-fields")).fields || []; } catch (e) { App.db.customFields = []; }
    // Shell bits that depend on bootstrap flags (e.g. the account menu's "Customize menu") re-sync here, so they
    // follow every refresh, including the first one at boot. The hook must be idempotent.
    if (typeof App.afterRefresh === "function") { try { App.afterRefresh(App.db); } catch (e) { /* never break a refresh */ } }
    // Retry confirmed deletes whose pagehide keepalive failed (or the tab crashed mid-commit). Skip in-memory Undo-window entries.
    if (typeof App.retryPersistedDeletes === "function") { try { await App.retryPersistedDeletes(); } catch (e) { /* never break a refresh */ } }
    return App.db;
  };

  // valueLabel() is the label for total contract value; setAsidesOn() gates every set-aside UI control.
  App.valueLabel = () => "TCV";
  // Demo / fictional-data / "Phase 1" wording shows only in demo mode (DEMO_MODE=1 sends bootstrap.demoMode). FOR-28 G3.
  App.demoMode = () => !!(App.db && App.db.demoMode === true);
  App.setAsidesOn = () => !App.db || App.db.setAsidesEnabled !== false;
  App.get = (kind, id) => { const coll = id && App.COLL[kind]; return coll && App.db[coll] ? App.db[coll].find(x => x.id === id) : undefined; };
  // Team roster first; then bootstrap assignees (real users) so Respond-by can store a user id as owner.
  App.member = id => {
    const key = id == null ? "" : String(id);
    const t = (App.db.team || []).find(m => m.id === key || m.id === id);
    if (t) return t;
    const u = ((App.db && App.db.assignees) || []).find(a => String(a.id) === key);
    if (u) return { id: String(u.id), name: u.name, role: "" };
    const past = ((App.db && App.db.pastOwners) || []).find(a => String(a.id) === key);
    if (past) return { id: key, name: past.name, role: "" };
    return { id, name: key || "Unassigned", role: "" };
  };
  // A pursuit's owner is an account id or an older team list id. Both can mean one person, so filters, tabs and groups compare
  // ownerKey(): the account id when exactly one account has the team entry's name, else the id as it is.
  const nameKey = s => String(s || "").trim().toLowerCase();
  const ownerAccounts = () => {
    const list = ((App.db && App.db.assignees) || []).map(u => ({ id: String(u.id), name: u.name }));
    if (App.user && App.user.id != null && !list.some(u => u.id === String(App.user.id))) list.push({ id: String(App.user.id), name: App.user.name });
    return list;
  };
  App.ownerKey = id => {
    const key = id == null ? "" : String(id), t = ((App.db && App.db.team) || []).find(m => String(m.id) === key);
    if (!t) return key;
    const same = ownerAccounts().filter(u => nameKey(u.name) === nameKey(t.name));
    return same.length === 1 ? same[0].id : key;
  };
  /** Owner choices: accounts that can edit, team entries that are not one of them, and `current` as it is stored. */
  App.ownerOpts = current => {
    const cur = current == null ? "" : String(current), curKey = App.ownerKey(cur);
    const opts = ((App.db && App.db.assignees) || []).map(u => ({ value: String(u.id), label: u.name }));
    for (const m of (App.db && App.db.team) || []) if (!opts.some(o => o.value === App.ownerKey(m.id))) opts.push({ value: String(m.id), label: m.name });
    if (cur && !opts.some(o => o.value === cur)) {
      const i = opts.findIndex(o => o.value === curKey);
      opts.splice(i < 0 ? opts.length : i, i < 0 ? 0 : 1, { value: cur, label: App.member(cur).name });
    }
    return opts.sort((a, b) => a.label.localeCompare(b.label));
  };
  App.firstName = id => App.member(id).name.split(" ")[0];
  App.isOpen = p => App.OPEN.includes(p.stage) || (!!p.stage && !App.CLOSED.includes(p.stage));
  // Server-computed capabilities (/api/auth/me). true, false, or "own" (own records only).
  const CAP_KEYS = ["read", "create", "edit", "delete", "import", "importPursuits", "export", "viewActivity", "editProfile", "manageUsers", "resetPasswords", "backup", "manageSchema", "editRoadmap", "viewTeam"];
  App.can = (perm, rec) => {
    const u = App.user;
    if (!u) return false;
    const key = perm === "modify" ? "edit" : perm;
    if (CAP_KEYS.includes(key)) {
      const v = (App.caps || {})[key];
      return v === "own" ? !!rec && rec.createdBy === u.id : v === true;
    }
    return !!(App.perms || {})[perm];
  };

  // ---------- match score (sample scoring model, not advice) ----------
  // Scores are computed on the server (src/scoring.ts) and arrive on each pursuit as p.score.
  App.SCORE_BANDS = [{ min: 80, label: "Strong", cls: "b-green" }, { min: 60, label: "Fair", cls: "b-amber" }, { min: 0, label: "Weak", cls: "b-red" }];
  App.scoreBand = n => App.SCORE_BANDS.find(b => n >= b.min);
  App.score = p => (p && p.score) || { total: 0, band: App.scoreBand(0), factors: [] };

  // ---------- theme ----------
  App.applyTheme = () => {
    const t = App.prefs.theme || (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.dataset.theme = t;
    const b = document.getElementById("theme-btn");
    if (b) {
      const next = t === "dark" ? "light" : "dark";
      b.setAttribute("aria-label", `Switch to ${next} mode`);
      b.title = `Switch to ${next} mode`;
      b.innerHTML = `${App.icon(t === "dark" ? "sun" : "moon")}<span>${next === "dark" ? "Dark" : "Light"} mode</span>`;
    }
  };

  // ---------- icons ----------
  const ICONS = { __proto__: null,
    home: '<path d="M3.5 10.5L12 4l8.5 6.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
    board: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16M15 4v16"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    checkCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M8.2 12.3l2.6 2.6 5-5.2"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    partners: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M15.5 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    chart: '<path d="M5 20V11M11 20V5M17 20v-6M3 20h18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    move: '<path d="M5 12h14M15 8l4 4-4 4M9 8l-4 4 4 4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    apps: '<path d="M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01" stroke-width="3.8" stroke-linecap="round"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    more: '<circle cx="12" cy="5.5" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="12" cy="18.5" r="1.2"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5L12 13l8.5-6.5"/>',
    phone: '<path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    pin: '<path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 14v7"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M8 3.5v3M16 3.5v3M3.5 10h17"/>',
    filter: '<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>',
    print: '<path d="M7 9V3.5h10V9"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v6.5H7z"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    log: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
    folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    upload: '<path d="M12 15V4M7 8.5l5-5 5 5M5 20h14"/>',
    minus: '<path d="M6 12h12"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    star: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
    timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.5M9.5 2.5h5M12 2.5V6"/>',
    ai: '<path d="M10.5 4l1.7 4.8L17 10.5l-4.8 1.7L10.5 17l-1.7-4.8L4 10.5l4.8-1.7z"/><path d="M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
    panelRight: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M14.5 4v16"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.5 3.5 5.3 3.5 8.5s-1.1 6-3.5 8.5c-2.4-2.5-3.5-5.3-3.5-8.5s1.1-6 3.5-8.5z"/>',
    roadmap: '<path d="M3 6h10M3 12h18M8 18h13"/><circle cx="15" cy="6" r="2"/><circle cx="7" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>',
    copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6A2 2 0 0 0 13.5 4H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 10.5V17M12 7.5h.01"/>'
  };
  App.icon = (n, cls = "i") => `<svg class="${esc(cls)}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[n] || ""}</svg>`;

  // ---------- toast & announcer ----------
  // Content outside an open modal <dialog> is inert, so live regions follow the top-most dialog.
  App.placeLive = () => {
    const live = document.getElementById("live");
    if (!live) return;
    const open = App.$$("dialog[open]");
    const host = open.length ? open[open.length - 1] : document.body;
    if (live.parentNode !== host) host.appendChild(live);
  };
  App.announce = msg => {
    App.placeLive();
    const a = document.getElementById("announcer");
    if (!a) return;
    a.textContent = "";
    setTimeout(() => { a.textContent = msg; }, 30);
  };
  // opts.onClose(reason) runs once when this toast goes away: "action" (a toast button), "dismiss" (the X), "timeout",
  // or "replaced" (another toast took its place). G11's held deletes commit on anything but "action".
  App.toast = (msg, actions = [], opts = {}) => {
    App.placeLive();
    const prev = App.toast.current;
    App.toast.current = null;
    if (prev) prev.settle("replaced");
    const host = document.getElementById("toasts");
    host.innerHTML = "";
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.innerHTML = `<span class="toast-msg">${esc(msg)}</span>${actions.map((a, i) => `<button type="button" class="toast-btn" data-i="${esc(i)}">${esc(a.label)}</button>`).join("")}<button type="button" class="toast-x" aria-label="Dismiss">${App.icon("x")}</button>`;
    host.appendChild(t);
    requestAnimationFrame(() => t.classList.add("show"));
    if (opts.focusAction && actions.length) {
      const undoBtn = t.querySelector(".toast-btn");
      if (undoBtn) undoBtn.focus();
    }
    let settled = false;
    const rec = {
      settle: reason => {
        if (settled) return;
        settled = true;
        if (App.toast.current === rec) App.toast.current = null;
        if (opts.onClose) { try { opts.onClose(reason); } catch (e) { /* never break the toast */ } }
      }
    };
    App.toast.current = rec;
    const close = () => { t.classList.remove("show"); setTimeout(() => t.remove(), 200); };
    t.addEventListener("click", e => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.classList.contains("toast-btn")) { rec.settle("action"); actions[+b.dataset.i].run(); }
      else rec.settle("dismiss");
      close();
    });
    clearTimeout(App.toast.timer);
    App.toast.timer = setTimeout(() => { rec.settle("timeout"); close(); }, actions.length ? 7000 : 3500);
  };

  // ---------- held deletes with Undo (G11) ----------
  // After the person confirms a delete, the record disappears at once and a toast offers Undo for ~7s (same window as
  // FU3). Nothing is sent to the server until the toast times out, is dismissed, is replaced by another toast, or the
  // page is left; Undo cancels the request and puts the record back. A refused delete (403/404/409) puts it back too.
  // { kind, id, url, coll?, message, restoredMessage?, hide?, restore?, after?, onError? }
  App.isPendingDelete = (kind, id) => App.pendingDeletes.has(`${kind}:${id}`);
  App.undoableDelete = ({ kind, id, url, coll, message, restoredMessage, hide, restore, after, onError }) => {
    const key = `${kind}:${id}`;
    if (App.pendingDeletes.has(key)) return App.pendingDeletes.get(key);
    let snap = null;
    const list = coll && App.db && Array.isArray(App.db[coll]) ? App.db[coll] : null;
    if (list) {
      const idx = list.findIndex(x => String(x.id) === String(id));
      if (idx >= 0) { snap = { idx, rec: list[idx] }; list.splice(idx, 1); }
    }
    const entry = { kind, id, coll, url, state: "pending" };
    const putBack = () => {
      const cur = coll && App.db && Array.isArray(App.db[coll]) ? App.db[coll] : null;
      if (snap && cur && !cur.some(x => String(x.id) === String(id))) cur.splice(Math.min(snap.idx, cur.length), 0, snap.rec);
      if (restore) restore(); else if (App.render) App.render();
    };
    entry.undo = () => {
      if (entry.state !== "pending") return false;
      entry.state = "undone";
      App.pendingDeletes.delete(key);
      App.forgetHeldDelete(kind, id);
      putBack();
      const msg = restoredMessage || "Restored";
      App.toast(msg);
      App.announce(msg);
      return true;
    };
    entry.commit = ({ keepalive = false } = {}) => {
      if (entry.state !== "pending") return entry.promise || Promise.resolve();
      entry.state = "committing";
      // Persist before the request so a pagehide keepalive that never reports back is still retried on the next boot.
      App.rememberHeldDelete(entry);
      entry.promise = App.api("DELETE", url, undefined, keepalive ? { keepalive: true } : undefined)
        .then(() => { entry.state = "done"; App.pendingDeletes.delete(key); App.forgetHeldDelete(kind, id); if (after && !keepalive) return after(); })
        .catch(err => {
          entry.state = "failed";
          App.pendingDeletes.delete(key);
          if (keepalive) { App.rememberHeldDelete(entry); return; }
          App.forgetHeldDelete(kind, id);
          putBack();
          if (onError) onError(err); else App.toast((err && err.message) || "Could not delete.");
        });
      return entry.promise;
    };
    App.pendingDeletes.set(key, entry);
    if (hide) hide();
    App.toast(message, [{ label: "Undo", run: entry.undo }], { focusAction: true, onClose: reason => { if (reason !== "action") entry.commit(); } });
    App.announce(`${message}. Undo available.`);
    // The confirm dialog hands focus back on its (async) close event; the removed row is gone, so land on Undo instead.
    setTimeout(() => {
      const b = entry.state === "pending" && document.querySelector ? document.querySelector("#toasts .toast-btn") : null;
      if (b && b.isConnected && !App.$$("dialog[open]").length) b.focus();
    }, 0);
    return entry;
  };
  // Leaving or reloading the page never drops a held delete: send them all now.
  App.flushPendingDeletes = opts => {
    // Snapshot first: if the page dies before the keepalive response, the next boot can still finish the delete.
    if (App.pendingDeletes) App.pendingDeletes.forEach(p => { if (p.state === "pending" || p.state === "committing") App.rememberHeldDelete(p); });
    return Promise.all(Array.from(App.pendingDeletes.values()).map(p => p.commit(opts)));
  };
  App.retryPersistedDeletes = async () => {
    const list = App.readPersistedDeletes();
    if (!list.length) return;
    const left = [];
    for (const item of list) {
      const itemKey = `${item.kind}:${item.id}`;
      if (App.pendingDeletes && App.pendingDeletes.has(itemKey)) { left.push(item); continue; }
      try { await App.api("DELETE", item.url); }
      catch (err) {
        const st = err && err.status;
        if (st === 0 || st == null) {
          left.push(item);
          if (App.toast) App.toast((err && err.message) || "Could not delete.");
        } else if (st !== 404 && App.toast) App.toast((err && err.message) || "Could not delete.");
      }
    }
    if (App.pendingDeletes) App.pendingDeletes.forEach(p => {
      if ((p.state === "pending" || p.state === "committing") && !left.some(x => x.kind === p.kind && String(x.id) === String(p.id))) left.push({ kind: p.kind, id: p.id, url: p.url });
    });
    App.writePersistedDeletes(left);
  };
  if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("pagehide", () => { App.flushPendingDeletes({ keepalive: true }); });

  // ---------- dialogs ----------
  // Native <dialog> gives focus containment, Escape handling and an inert page behind it.
  // ---------- unsaved-changes guard (FOR-28 G4) ----------
  // Every dialog with form controls gets it through openDialog: Esc, a backdrop click, Cancel ([data-close]) or the X
  // ask "Discard changes?" only when the person actually changed something (a real input/change event AND the controls
  // now differ from how the dialog opened). Saving closes through api.close() / dialog.close(), which never asks.
  const DIRTY_SKIP = ".checks-filter, [data-no-dirty], [type=hidden], [type=button], [type=submit], [type=reset]";
  App.formState = root => App.$$("input, select, textarea", root).filter(el => !el.matches(DIRTY_SKIP)).map((el, i) => {
    const key = el.name || el.id || `#${i}`;
    if (el.type === "checkbox" || el.type === "radio") return `${key}=${el.value}:${el.checked ? 1 : 0}`;
    if (el.type === "file") return `${key}:files=${el.files ? el.files.length : 0}`;
    if (el.multiple && el.options) return `${key}=${Array.from(el.options).filter(o => o.selected).map(o => o.value).join(",")}`;
    return `${key}=${el.value}`;
  }).join("\u0001");
  App.guardDirty = (root, { scope } = {}) => {
    const area = () => scope ? scope() : root;
    let start = App.formState(area()), touched = false;
    const mark = e => { if (e.isTrusted !== false && e.target && e.target.matches && e.target.matches("input, select, textarea") && !e.target.matches(DIRTY_SKIP)) touched = true; };
    root.addEventListener("input", mark);
    root.addEventListener("change", mark);
    return {
      isDirty: () => touched && App.formState(area()) !== start,
      reset: () => { start = App.formState(area()); touched = false; },
      // A restored draft (G4) counts as an edit, so Discard still asks.
      touch: () => { touched = true; }
    };
  };
  App.confirmDiscard = onDiscard => App.openDialog({
    title: "Discard changes?", className: "modal-sm discard-confirm", dirtyGuard: false,
    body: `<p class="confirm-msg">You have changes that are not saved. Discard them?</p>`,
    footer: `<button type="button" class="btn ghost" data-close autofocus>Keep editing</button><button type="button" class="btn danger" data-discard>Discard</button>`,
    onMount: (dlg, api) => {
      dlg.querySelector("[data-discard]").addEventListener("click", () => { api.close(); onDiscard(); });
    }
  });

  // afterGuard(dlg, api) runs once the unsaved-changes guard has its baseline (G4 drafts restore there).
  App.openDialog = ({ title, body, footer = "", className = "", label, onMount, onClose, afterGuard, dirtyGuard = true }) => {
    const opener = document.activeElement;
    const dlg = document.createElement("dialog");
    dlg.className = "modal " + className;
    const tid = App.uid("dlg");
    dlg.setAttribute("aria-labelledby", tid);
    dlg.innerHTML = `
      <div class="modal-card">
        <header class="modal-head"><h2 id="${esc(tid)}">${esc(title)}</h2>
          <button type="button" class="icon-btn" data-close aria-label="Close">${App.icon("x")}</button></header>
        <div class="modal-body">${body}</div>
        ${footer ? `<footer class="modal-foot">${footer}</footer>` : ""}
      </div>`;
    if (label) dlg.setAttribute("aria-label", label);
    document.body.appendChild(dlg);
    let guard = null;
    const api = {
      el: dlg,
      close: () => { if (dlg.open) dlg.close(); },
      isDirty: () => !!(guard && guard.isDirty()),
      markClean: () => { if (guard) guard.reset(); },
      markDirty: () => { if (guard) guard.touch(); },
      discarded: false,
      // A person closing the dialog (Esc, backdrop, Cancel, X): asks first when there are unsaved edits.
      requestClose: () => {
        if (!dlg.open) return;
        if (api.isDirty()) App.confirmDiscard(() => { api.discarded = true; api.close(); });
        else api.close();
      }
    };
    dlg.addEventListener("click", e => {
      if (e.target === dlg || e.target.closest("[data-close]")) api.requestClose();
    });
    // Esc on a native modal dialog fires "cancel" first; keep the dialog open and ask when there are edits.
    dlg.addEventListener("cancel", e => {
      if (!api.isDirty()) return;
      e.preventDefault();
      api.requestClose();
    });
    dlg.addEventListener("close", () => {
      const live = document.getElementById("live");
      if (live && dlg.contains(live)) document.body.appendChild(live);
      dlg.remove();
      App.placeLive();
      if (onClose) onClose();
      App.restoreFocus(opener);
    });
    dlg.showModal();
    if (onMount) onMount(dlg, api);
    // Baseline after onMount, so values a caller fills in while mounting never count as edits.
    if (dirtyGuard) guard = App.guardDirty(dlg, { scope: () => dlg.querySelector(".modal-body") || dlg });
    if (afterGuard) afterGuard(dlg, api);
    const first = dlg.querySelector("[autofocus]") || dlg.querySelector(".modal-body input:not([type=hidden]), .modal-body select, .modal-body textarea, .modal-body button");
    if (first) first.focus();
    return api;
  };

  App.restoreFocus = el => {
    if (el && el.isConnected && el.focus) { el.focus(); return; }
    if (el && el.dataset) {
      // data-focus-after names where focus goes when the opener is gone after the action (e.g. a removed row).
      const sel = el.dataset.focusAfter ? el.dataset.focusAfter : el.dataset.action ? `[data-action="${el.dataset.action}"]${el.dataset.id ? `[data-id="${el.dataset.id}"]` : ""}`
        : el.dataset.open ? `[data-open="${el.dataset.open}"]` : null;
      const open = App.$$("dialog[open]");
      const root = open.length ? open[open.length - 1] : document;
      const again = sel && root.querySelector(sel);
      if (again) { again.focus(); return; }
    }
    const main = document.getElementById("view");
    if (main) main.focus();
  };

  App.confirm = ({ title, message, confirmLabel = "Delete", danger = true, onConfirm }) => {
    App.openDialog({
      title, className: "modal-sm",
      body: `<p class="confirm-msg">${message}</p>`,
      footer: `<button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn ${danger ? "danger" : ""}" data-ok autofocus>${esc(confirmLabel)}</button>`,
      onMount: (dlg, api) => {
        const ok = dlg.querySelector("[data-ok]");
        ok.focus();
        ok.addEventListener("click", () => { api.close(); onConfirm(); });
      }
    });
  };

  // FOR-28 C4: same modal chrome as Move / confirm, instead of window.prompt (awkward on phones).
  // Resolves to the typed string on OK (may be empty), or null on Cancel / Esc / backdrop / X.
  App.prompt = ({ title = "Enter a value", label = "Name", value = "", confirmLabel = "OK", placeholder = "", max, message = "" } = {}) => new Promise(resolve => {
    let settled = false;
    const done = v => { if (settled) return; settled = true; resolve(v); };
    App.openDialog({
      title, className: "modal-sm prompt-dialog", dirtyGuard: false,
      body: `${message ? `<p class="dlg-lead small muted">${esc(message)}</p>` : ""}
        <label class="field"><span class="lbl">${esc(label)}</span>
          <input type="text" data-prompt-input value="${esc(value)}" placeholder="${esc(placeholder)}"${max ? ` maxlength="${esc(max)}"` : ""} autocomplete="off">
        </label>`,
      footer: `<button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn" data-prompt-ok>${esc(confirmLabel)}</button>`,
      onMount: (dlg, api) => {
        const input = dlg.querySelector("[data-prompt-input]");
        const ok = dlg.querySelector("[data-prompt-ok]");
        const accept = () => { const v = input ? String(input.value) : ""; done(v); api.close(); };
        ok.addEventListener("click", accept);
        if (input) {
          input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); accept(); } });
          try { input.focus(); input.select(); } catch (_) { /* ignore */ }
        }
        dlg.addEventListener("close", () => done(null));
      }
    });
  });

  // ---------- form engine ----------
  // fields: { name, label, type, required, options, placeholder, help, full, showIf(values), list, rows, max, min }
  // afterMount(dlg, form, api) runs once the form is wired, for callers that add their own controls to it.
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const optList = (opts, values) => (typeof opts === "function" ? opts(values) : opts || []).map(o => (typeof o === "object" ? o : { value: o, label: o }));

  function fieldHTML(f, values, fid) {
    const v = values[f.name];
    const req = f.required ? ' <span class="req" aria-hidden="true">*</span>' : "";
    const help = f.help ? `<p class="help" id="${esc(fid)}-help">${esc(f.help)}</p>` : "";
    const describedBy = `${f.help ? fid + "-help " : ""}${fid}-err`;
    const common = `id="${esc(fid)}" name="${esc(f.name)}" aria-describedby="${esc(describedBy)}"${f.required ? ' aria-required="true"' : ""}`;
    let control;
    if (f.type === "select") {
      const opts = optList(f.options, values);
      control = `<select ${common}>${f.empty !== undefined ? `<option value="">${esc(f.empty)}</option>` : ""}${opts.map(o => `<option value="${esc(o.value)}"${String(o.value) === String(v ?? "") ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
    } else if (f.type === "textarea") {
      control = `<textarea ${common} rows="${esc(f.rows || 3)}"${f.max ? ` maxlength="${esc(f.max)}"` : ""} placeholder="${esc(f.placeholder || "")}">${esc(v || "")}</textarea>`;
    } else if (f.type === "checks") {
      const opts = optList(f.options, values);
      const sel = new Set(v || []);
      const filter = opts.length > 7 ? `<input type="search" class="checks-filter" placeholder="Filter ${esc(f.label.toLowerCase())}" aria-label="Filter ${esc(f.label)}">` : "";
      control = `${filter}<div class="checks" role="group" aria-labelledby="${esc(fid)}-lbl" aria-describedby="${esc(describedBy)}">${opts.length ? opts.map((o, i) => `<label class="check"><input type="checkbox" name="${esc(f.name)}" value="${esc(o.value)}"${sel.has(o.value) ? " checked" : ""} id="${esc(fid)}-${esc(i)}"><span>${esc(o.label)}${o.sub ? ` <small>${esc(o.sub)}</small>` : ""}</span></label>`).join("") : `<p class="muted small">${esc(f.emptyText || "Nothing to choose yet.")}</p>`}</div>`;
      return `<div class="field ${f.full ? "full" : ""}" data-field="${esc(f.name)}"><span class="lbl" id="${esc(fid)}-lbl">${esc(f.label)}${req}</span>${control}${help}<p class="err" id="${esc(fid)}-err" hidden></p></div>`;
    } else {
      const type = f.type || "text";
      control = `<input type="${esc(type)}" ${common} value="${esc(v || "")}"${f.max ? ` maxlength="${esc(f.max)}"` : ""}${f.list ? ` list="${esc(fid)}-list"` : ""} placeholder="${esc(f.placeholder || "")}"${f.autocomplete ? ` autocomplete="${esc(f.autocomplete)}"` : ' autocomplete="off"'}${f.inputmode ? ` inputmode="${esc(f.inputmode)}"` : ""}>`;
      if (f.list) control += `<datalist id="${esc(fid)}-list">${optList(f.list, values).map(o => `<option value="${esc(o.value)}"></option>`).join("")}</datalist>`;
    }
    return `<div class="field ${f.full ? "full" : ""}" data-field="${esc(f.name)}"><label for="${esc(fid)}" class="lbl">${esc(f.label)}${req}</label>${control}${help}<p class="err" id="${esc(fid)}-err" hidden></p></div>`;
  }
  App.fieldHTML = fieldHTML;

  // ---------- per-form drafts (G4) ----------
  // What someone typed in a New/Edit form is kept in localStorage per user and per form (record id for edits), so
  // reopening the same form brings it back. Saved while typing; cleared by a successful save or by Discard. Password
  // and file inputs are never stored. Bad JSON is ignored.
  App.formDraftKey = formKey => (App.user && App.user.id != null && formKey ? `bd-form-draft:${App.user.id}:${formKey}` : "");
  App.formDrafts = {
    read: key => {
      if (!key) return null;
      try {
        const v = JSON.parse(localStorage.getItem(key) || "null");
        return v && typeof v === "object" && v.values && typeof v.values === "object" && !Array.isArray(v.values) ? v.values : null;
      } catch (e) { return null; }
    },
    // meta: extra fields kept beside the values, e.g. { step: "money" } for a stepped form (Batch 3).
    write: (key, values, meta) => { if (key) { try { localStorage.setItem(key, JSON.stringify(Object.assign({}, meta || {}, { v: 1, savedAt: Date.now(), values }))); } catch (e) { /* full or private mode */ } } },
    /** The step key a stepped form was on when its draft was kept, or "" (none, bad JSON, or not a stepped draft). */
    readStep: key => {
      if (!key) return "";
      try { const v = JSON.parse(localStorage.getItem(key) || "null"); return v && typeof v.step === "string" ? v.step : ""; } catch (e) { return ""; }
    },
    clear: key => { if (key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } } }
  };
  const DRAFT_SKIP_TYPES = ["password", "file"];
  App.formDraftValues = (form, flat) => {
    const out = {};
    flat.forEach(f => {
      if (DRAFT_SKIP_TYPES.includes(f.type)) return;
      if (f.type === "checks") { out[f.name] = App.$$(`input[name="${f.name}"]`, form).filter(i => i.checked).map(i => i.value); return; }
      const el = form.elements[f.name];
      if (el && typeof el.value === "string") out[f.name] = el.value;
    });
    return out;
  };
  App.applyFormDraft = (form, flat, saved) => {
    flat.forEach(f => {
      if (DRAFT_SKIP_TYPES.includes(f.type) || !Object.prototype.hasOwnProperty.call(saved, f.name)) return;
      const v = saved[f.name];
      if (f.type === "checks") {
        if (!Array.isArray(v)) return;
        const want = new Set(v.map(String));
        App.$$(`input[name="${f.name}"]`, form).forEach(i => { i.checked = want.has(i.value); });
        return;
      }
      const el = form.elements[f.name];
      if (!el || typeof v !== "string") return;
      // a select only takes a value it still offers (an option may have been removed since the draft was kept)
      if (el.options && !Array.from(el.options).some(o => o.value === v)) return;
      el.value = v;
    });
  };

  // draftKey names the form when the title and values.id are not enough; draft: false opts a dialog out.
  // steps (Batch 3): [{ key, label }] shows the sections as a short stepped flow instead of one long form. Each section
  // names its step with `step: key`; a section without one (or with an unknown key) goes on the last step, so no field
  // is ever dropped. A step whose fields are all hidden (showIf) is skipped. Back / Next / the step list move between
  // steps; Save works from any step; a failed save opens the step that holds the first invalid field. The step someone
  // was on is kept with the draft and restored with it.
  App.formDialog = ({ title, fields, values = {}, submitLabel = "Save", validate, onSubmit, intro = "", afterMount, draftKey, draft = true, steps }) => {
    const fidBase = App.uid("f");
    const dkey = draft ? App.formDraftKey(draftKey || `${title}:${values.id != null && values.id !== "" ? values.id : "new"}`) : "";
    let draftForm = null, draftSync = null, submitted = false, stepper = null;
    const sections = [];
    let current = null;
    fields.forEach(f => {
      if (f.section) { current = { title: f.section, collapsible: !!f.collapsible, collapsed: !!f.collapsed, step: f.step || "", fields: [] }; sections.push(current); return; }
      if (!current) { current = { title: "", collapsible: false, collapsed: false, step: "", fields: [] }; sections.push(current); }
      current.fields.push(f);
    });
    const flat = fields.filter(f => !f.section);
    const stepDefs = Array.isArray(steps) ? steps.filter(s => s && s.key) : [];
    const lastStep = stepDefs.length ? stepDefs[stepDefs.length - 1].key : "";
    const stepOf = s => (stepDefs.some(d => d.key === s.step) ? s.step : lastStep);
    const stepList = stepDefs.map(d => ({ key: d.key, label: d.label || d.key, sections: sections.filter(s => stepOf(s) === d.key) })).filter(d => d.sections.length);
    const stepped = stepList.length > 1;
    const fieldsetHTML = s => `<fieldset class="form-sec">${s.title ? `<legend>${esc(s.title)}</legend>` : ""}<div class="form-grid">${s.fields.map(f => fieldHTML(f, values, `${fidBase}-${f.name}`)).join("")}</div></fieldset>`;
    const sectionHTML = s => s.collapsible
      ? `<details class="form-sec form-sec-details"${s.collapsed ? "" : " open"}><summary class="form-sec-sum">${esc(s.title)}</summary><div class="form-grid">${s.fields.map(f => fieldHTML(f, values, `${fidBase}-${f.name}`)).join("")}</div></details>`
      : fieldsetHTML(s);
    // Inside a step every section is open: the step itself is what keeps the form short.
    const stepsHTML = () => `<ol class="form-steps" aria-label="Steps">${stepList.map((s, i) => `<li class="form-step-li"><button type="button" class="form-step-tab" data-step-go="${esc(i)}" id="${esc(fidBase)}-st-${esc(i)}"${i === 0 ? ' aria-current="step"' : ""}><span class="form-step-n" aria-hidden="true">${esc(i + 1)}</span><span class="form-step-lbl">${esc(s.label)}</span></button></li>`).join("")}</ol>
        ${stepList.map((s, i) => `<div class="form-step" data-step="${esc(i)}" data-step-key="${esc(s.key)}" role="group" aria-labelledby="${esc(fidBase)}-st-${esc(i)}"${i === 0 ? "" : " hidden"}>${s.sections.map(fieldsetHTML).join("")}</div>`).join("")}
        <p class="form-step-status sr-only" role="status" aria-live="polite"></p>`;
    const body = `
      <form novalidate class="form${stepped ? " form-stepped" : ""}" id="${esc(fidBase)}">
        ${intro ? `<p class="form-intro">${intro}</p>` : ""}
        <div class="form-summary" role="alert" hidden></div>
        ${stepped ? stepsHTML() : sections.map(sectionHTML).join("")}
      </form>`;
    const stepButtons = stepped ? `<button type="button" class="btn ghost" data-step-back hidden>Back</button><button type="button" class="btn ghost" data-step-next>Next</button>` : "";
    const footer = `<p class="req-note"><span class="req" aria-hidden="true">*</span> Required</p><button type="button" class="btn ghost" data-close>Cancel</button>${stepButtons}<button type="submit" class="btn" form="${esc(fidBase)}">${esc(submitLabel)}</button>`;

    const restoreDraft = api => {
      const saved = draftForm && App.formDrafts.read(dkey);
      if (!saved) return;
      App.applyFormDraft(draftForm, flat, saved);
      if (draftSync) draftSync();
      api.markDirty();
      if (!api.isDirty()) { App.formDrafts.clear(dkey); return; }
      // Stepped: back on the step they left.
      if (stepper) {
        const i = stepList.findIndex(s => s.key === App.formDrafts.readStep(dkey));
        if (i > 0) stepper.go(i, false);
      }
      const note = document.createElement("p");
      note.className = "form-draft-note small muted";
      note.setAttribute("role", "status");
      note.textContent = "Restored your unsaved changes. Cancel and Discard to drop them.";
      draftForm.insertBefore(note, draftForm.firstChild);
    };

    return App.openDialog({
      title, body, footer, className: "modal-form",
      onMount: (dlg, api) => {
        const form = dlg.querySelector("form");
        const read = () => {
          const out = {};
          flat.forEach(f => {
            if (f.type === "checks") out[f.name] = App.$$(`input[name="${f.name}"]:checked`, form).map(i => i.value);
            else { const el = form.elements[f.name]; out[f.name] = el ? String(el.value).trim() : ""; }
          });
          return out;
        };
        const visible = (f, vals) => !f.showIf || f.showIf(vals);
        const sync = () => {
          const vals = read();
          flat.forEach(f => {
            const wrap = form.querySelector(`[data-field="${f.name}"]`);
            if (wrap) wrap.hidden = !visible(f, vals);
          });
          // A section whose fields are all hidden is hidden too, legend and all.
          App.$$(".form-sec", form).forEach(sec => { const ws = App.$$("[data-field]", sec); sec.hidden = ws.length > 0 && ws.every(w => w.hidden); });
          if (stepper) stepper.refresh();
        };
        if (stepped) {
          const panes = App.$$(".form-step", form), tabs = App.$$("[data-step-go]", form);
          const back = dlg.querySelector("[data-step-back]"), next = dlg.querySelector("[data-step-next]");
          const status = form.querySelector(".form-step-status");
          let at = 0;
          // A step counts only while it has a visible section (an all-showIf-hidden step is skipped, never a dead end).
          const usable = i => i >= 0 && i < panes.length && App.$$(".form-sec", panes[i]).some(s => !s.hidden);
          const near = (from, dir) => { for (let i = from; i >= 0 && i < panes.length; i += dir) if (usable(i)) return i; return -1; };
          const shown = () => panes.map((_, i) => i).filter(usable);
          const paint = () => {
            panes.forEach((p, i) => { p.hidden = i !== at; });
            tabs.forEach((t, i) => {
              if (i === at) t.setAttribute("aria-current", "step"); else t.removeAttribute("aria-current");
              if (t.parentElement) t.parentElement.hidden = !usable(i);
            });
            back.hidden = near(at - 1, -1) < 0;
            next.hidden = near(at + 1, 1) < 0;
          };
          stepper = {
            key: () => stepList[at].key,
            index: () => at,
            refresh: () => { if (!usable(at)) at = Math.max(near(at, -1), near(at, 1), 0); paint(); },
            // Moves to step i (skipping to the nearest usable one); focus: put focus on that step's first field.
            go: (i, focus) => {
              const target = usable(i) ? i : Math.max(near(i, 1), near(i, -1), 0);
              const moved = target !== at;
              at = target;
              paint();
              const list = shown();
              if (status) status.textContent = `Step ${list.indexOf(at) + 1} of ${list.length}: ${stepList[at].label}`;
              if (focus) {
                const first = panes[at].querySelector(".field:not([hidden]) input:not(.checks-filter), .field:not([hidden]) select, .field:not([hidden]) textarea");
                if (first) first.focus();
              }
              if (moved && stepper.onMove) stepper.onMove();
            },
            // The first control someone would tab to on the current step (a button such as the AI panel's toggle counts,
            // as it did on the one-page form); nothing inside a hidden region of the step.
            firstControl: () => App.$$("input:not([type=hidden]):not(.checks-filter), select, textarea, button", panes[at])
              .find(e => { const h = e.closest("[hidden]"); return !h || !panes[at].contains(h); }) || null
          };
          back.addEventListener("click", () => { const i = near(at - 1, -1); if (i >= 0) stepper.go(i, true); });
          next.addEventListener("click", () => { const i = near(at + 1, 1); if (i >= 0) stepper.go(i, true); });
          tabs.forEach((t, i) => t.addEventListener("click", () => stepper.go(i, true)));
        }
        const setErr = (name, msg) => {
          const wrap = form.querySelector(`[data-field="${name}"]`);
          if (!wrap) return;
          const err = wrap.querySelector(".err");
          err.textContent = msg || "";
          err.hidden = !msg;
          wrap.classList.toggle("invalid", !!msg);
          App.$$("input, select, textarea", wrap).forEach(el => { if (!el.classList.contains("checks-filter")) el.setAttribute("aria-invalid", msg ? "true" : "false"); });
        };
        form.addEventListener("input", e => {
          const wrap = e.target.closest("[data-field]");
          if (wrap && wrap.classList.contains("invalid")) setErr(wrap.dataset.field, "");
          if (e.target.classList.contains("checks-filter")) {
            const q = e.target.value.toLowerCase();
            App.$$(".check", wrap).forEach(l => { l.hidden = !l.textContent.toLowerCase().includes(q); });
          }
          sync();
        });
        form.addEventListener("change", sync);
        sync();
        form.addEventListener("submit", e => {
          e.preventDefault();
          const vals = read();
          const errors = {};
          flat.forEach(f => {
            if (!visible(f, vals)) { vals[f.name] = f.type === "checks" ? [] : ""; return; }
            const v = vals[f.name];
            const emptyVal = Array.isArray(v) ? !v.length : !v;
            if (f.required && emptyVal) errors[f.name] = f.requiredMsg || `${f.label} is required.`;
            else if (!emptyVal && f.type === "email" && !EMAIL.test(v)) errors[f.name] = "Enter an email like name@example.gov.";
            else if (!emptyVal && f.type === "date" && !App.isISO(v)) errors[f.name] = "Enter a valid date.";
            else if (!emptyVal && f.max && v.length > f.max) errors[f.name] = `Keep it under ${f.max} characters.`;
          });
          Object.assign(errors, Object.fromEntries(Object.entries(validate ? validate(vals) || {} : {}).filter(([k, m]) => m && !errors[k])));
          flat.forEach(f => setErr(f.name, errors[f.name]));
          const bad = Object.keys(errors);
          const summary = form.querySelector(".form-summary");
          if (bad.length) {
            // Open any collapsed section that holds an invalid field so the error is visible and focusable.
            bad.forEach(name => {
              const wrap = form.querySelector(`[data-field="${name}"]`);
              const details = wrap && wrap.closest("details.form-sec-details");
              if (details) {
                details.open = true;
                details.classList.add("has-errors");
                const sum = details.querySelector("summary");
                if (sum && !sum.querySelector(".form-sec-err")) {
                  const flag = document.createElement("span");
                  flag.className = "form-sec-err";
                  flag.textContent = " Needs attention";
                  sum.appendChild(flag);
                }
              }
            });
            summary.hidden = false;
            summary.textContent = bad.length === 1 ? "Please fix the highlighted field." : `Please fix the ${bad.length} highlighted fields.`;
            if (stepper) {
              // Flag every step that holds an error, then open the first one (the same idea as opening a collapsed section).
              App.$$(".form-step", form).forEach((pane, i) => {
                const tab = form.querySelector(`[data-step-go="${i}"]`);
                const has = !!pane.querySelector(".field.invalid");
                if (!tab) return;
                tab.classList.toggle("has-errors", has);
                const flag = tab.querySelector(".form-step-err");
                if (has && !flag) { const s = document.createElement("span"); s.className = "form-step-err sr-only"; s.textContent = ", needs attention"; tab.appendChild(s); }
                else if (!has && flag) flag.remove();
              });
              const wrap = form.querySelector(".field.invalid");
              const pane = wrap && wrap.closest(".form-step");
              if (pane) stepper.go(Number(pane.dataset.step), false);
            }
            const first = form.querySelector(".field.invalid input:not(.checks-filter), .field.invalid select, .field.invalid textarea");
            if (first) first.focus();
            return;
          }
          if (stepper) App.$$(".form-step-tab.has-errors", form).forEach(t => { t.classList.remove("has-errors"); const f = t.querySelector(".form-step-err"); if (f) f.remove(); });
          summary.hidden = true;
          submitted = true;
          if (onSubmit(vals) !== false) api.close();
        });
        if (afterMount) afterMount(dlg, form, api);
        if (!dkey) return;
        draftForm = form; draftSync = sync;
        let timer = null;
        const meta = () => (stepper ? { step: stepper.key() } : undefined);
        const persist = () => {
          clearTimeout(timer);
          if (api.isDirty()) App.formDrafts.write(dkey, App.formDraftValues(form, flat), meta());
          else App.formDrafts.clear(dkey);
        };
        const later = () => { clearTimeout(timer); timer = setTimeout(persist, 400); };
        form.addEventListener("input", later);
        form.addEventListener("change", later);
        // Moving between steps keeps the step with a draft that already exists (never starts one by itself).
        if (stepper) stepper.onMove = () => { if (api.isDirty()) persist(); };
        // Saved (a valid submit, then the dialog closed) or Discard: the draft goes. Any other way out keeps what was typed.
        dlg.addEventListener("close", () => {
          clearTimeout(timer);
          if (submitted || api.discarded || !api.isDirty()) App.formDrafts.clear(dkey);
          else App.formDrafts.write(dkey, App.formDraftValues(form, flat), meta());
        });
      },
      afterGuard: (dlg, api) => {
        restoreDraft(api);
        // Stepped: the dialog's first focus goes to the current step's first control (never the step list above it).
        if (stepper) {
          App.$$("[autofocus]", dlg).forEach(e => e.removeAttribute("autofocus"));
          const first = stepper.firstControl();
          if (first) first.setAttribute("autofocus", "");
        }
      }
    });
  };
})();
