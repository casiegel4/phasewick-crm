(function () {
  "use strict";
  const App = (window.App = {});

  // ---------- constants ----------
  App.STAGES = ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Won", "Lost", "No-bid"];
  App.OPEN = App.STAGES.slice(0, 5);
  App.CLOSED = ["Won", "Lost", "No-bid"];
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
  App.COLL = { pursuit: "pursuits", partner: "partners", contact: "contacts", followup: "followups", contract: "contracts", response: "responses" };
  App.RB_KINDS = ["RFI", "Sources sought", "Solicitation", "Partner request"];
  App.RB_STATUSES = ["New", "Drafting", "Ready for review", "Sent", "Skipped"];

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

  // ---------- small helpers ----------
  App.$ = (s, r = document) => r.querySelector(s);
  App.$$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (App.esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  App.plural = (n, w, pl) => `${n} ${n === 1 ? w : pl || w + "s"}`;
  App.initials = name => String(name || "?").replace(/[^A-Za-z ]/g, " ").split(" ").filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "?";
  App.matches = (q, ...fields) => {
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = fields.flat().join(" ").toLowerCase();
    return words.every(w => hay.includes(w));
  };
  App.uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  App.unique = arr => Array.from(new Set(arr.filter(Boolean))).sort((a, b) => a.localeCompare(b));

  // ---------- store ----------
  const KEY = "iqsig-sample-crm-v4";
  const OLD_KEY = "iqsig-sample-crm-v3";
  const PREFS_KEY = "iqsig-sample-crm-prefs";
  App.persistOK = true;
  App.seed = () => window.IQ_SEED(App.dayOffset, App.hourOffset);

  // Fills in fields that older saved data (v3) or hand-edited storage may be missing.
  const arr = v => (Array.isArray(v) ? v : []);
  const str = (v, dflt = "") => (typeof v === "string" ? v : v == null ? dflt : String(v));
  App.normalize = data => {
    const seed = App.seed();
    const out = Object.assign({}, data, { version: 4 });
    out.team = arr(data.team).length ? data.team : seed.team;
    ["pursuits", "partners", "contacts", "followups", "contracts"].forEach(k => { out[k] = arr(data[k]).filter(x => x && typeof x === "object" && x.id); });
    out.pursuits.forEach(p => {
      ["title", "agency", "solicitation", "naics", "type", "setAside", "role", "route", "vehicle", "prime", "stage", "owner", "priority", "due", "bid", "bidReason", "incumbent", "notes", "created", "closed"]
        .forEach(f => { p[f] = str(p[f]); });
      if (!App.STAGES.includes(p.stage)) p.stage = "Identified";
      p.partners = arr(p.partners); p.contacts = arr(p.contacts); p.history = arr(p.history);
    });
    out.partners.forEach(p => {
      p.name = str(p.name, "Unnamed partner"); p.type = str(p.type, "Sub"); p.uei = str(p.uei); p.contact = str(p.contact); p.notes = str(p.notes);
      p.ta = App.TA.includes(p.ta) ? p.ta : "Not started"; p.nda = App.NDA.includes(p.nda) ? p.nda : "Not started";
      p.vehicles = arr(p.vehicles); p.caps = arr(p.caps); p.history = arr(p.history);
    });
    out.contacts.forEach(c => { ["name", "role", "org", "kind", "owner", "email", "phone", "notes"].forEach(f => { c[f] = str(c[f]); }); c.log = arr(c.log); });
    out.followups.forEach(f => { ["text", "type", "due", "owner", "contact", "pursuit", "doneOn"].forEach(k => { f[k] = str(f[k]); }); f.done = !!f.done; });
    out.contracts.forEach(c => { ["title", "number", "vehicle", "agency", "role", "prime", "start", "end", "owner", "recompete", "notes"].forEach(f => { c[f] = str(c[f]); }); });
    // Saved data from before the Respond-by queue gets the sample items.
    out.responses = Array.isArray(data.responses) ? data.responses.filter(x => x && typeof x === "object" && x.id) : seed.responses;
    out.responses.forEach(r => {
      ["title", "kind", "org", "pursuit", "owner", "due", "status", "draft", "sentBy", "sentOn"].forEach(f => { r[f] = str(r[f]); });
      if (!App.RB_KINDS.includes(r.kind)) r.kind = "RFI";
      if (!App.RB_STATUSES.includes(r.status)) r.status = "New";
    });
    const pr = data.profile && typeof data.profile === "object" ? data.profile : seed.profile;
    out.profile = {
      naics: arr(pr.naics).map(String).filter(n => /^\d{6}$/.test(n)),
      setAsides: arr(pr.setAsides).filter(s => App.SET_ASIDES.includes(s)),
      vehicles: arr(pr.vehicles).map(String).filter(Boolean)
    };
    return out;
  };
  App.load = () => {
    for (const k of [KEY, OLD_KEY]) {
      let raw;
      try { raw = localStorage.getItem(k); } catch (e) { App.persistOK = false; break; }
      if (!raw) continue;
      try {
        const data = JSON.parse(raw);
        if (data && (data.version === 4 || data.version === 3) && Array.isArray(data.pursuits)) return App.normalize(data);
      } catch (e) { /* unreadable saved data falls back to the seed */ }
    }
    return App.seed();
  };
  App.save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(App.db)); App.persistOK = true; }
    catch (e) { App.persistOK = false; }
  };
  App.prefs = (() => {
    const base = { theme: "", viewer: "JM", pipeMode: "board" };
    try { return Object.assign(base, JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")); } catch (e) { return base; }
  })();
  App.savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(App.prefs)); } catch (e) { /* private mode */ } };

  App.get = (kind, id) => (id ? App.db[App.COLL[kind]].find(x => x.id === id) : undefined);
  App.member = id => App.db.team.find(m => m.id === id) || { id, name: id || "Unassigned", role: "" };
  App.firstName = id => App.member(id).name.split(" ")[0];
  App.actor = rec => (App.prefs.viewer && App.prefs.viewer !== "ALL" ? App.prefs.viewer : (rec && rec.owner) || "JM");
  App.isOpen = p => App.OPEN.includes(p.stage);
  App.isLate = f => !f.done && App.isISO(f.due) && App.daysFrom(f.due) < 0;
  App.addHistory = (rec, text) => { (rec.history = rec.history || []).unshift({ d: TODAY, by: App.actor(rec), text }); };

  // Every data change goes through commit so it is saved, re-rendered and (optionally) undoable.
  App.commit = (message, fn, opts = {}) => {
    const snapshot = JSON.stringify(App.db);
    const result = fn();
    App.save();
    App.render();
    if (message) {
      const actions = (opts.actions || []).slice();
      if (opts.undo !== false) actions.unshift({ label: "Undo", run: () => { App.db = JSON.parse(snapshot); App.save(); App.render(); App.toast("Change undone"); } });
      App.toast(message, actions);
    }
    return result;
  };

  // ---------- match score (sample scoring model, not advice) ----------
  // Each rule returns a share of its weight (0 to 1) and a plain-English reason. Weights add up to 100.
  // Works on saved pursuits and on unsaved candidates (the sample import list) alike.
  const VEHICLE_ROUTES = ["Partner vehicle", "OTA consortium"];
  App.SCORE_RULES = [
    { key: "naics", label: "NAICS fit", weight: 30, rule: (p, pr) => {
      const code = str(p.naics);
      if (!/^\d{6}$/.test(code)) return [0, "No NAICS code recorded yet."];
      if (pr.naics.includes(code)) return [1, `${code} is on our capabilities list.`];
      const near = pr.naics.find(n => n.slice(0, 4) === code.slice(0, 4));
      if (near) return [0.5, `${code} is not on our list, but shares industry group ${code.slice(0, 4)} with ${near}.`];
      return [0, `${code} is outside our capabilities list.`];
    } },
    { key: "setAside", label: "Set-aside fit", weight: 25, rule: (p, pr) => {
      const s = str(p.setAside);
      if (!s) return [0, "No set-aside recorded yet."];
      if (pr.setAsides.includes(s)) return [1, `We are listed as eligible for ${s} set-asides.`];
      if (s === "Full and Open") return [0.5, "Open to all bidders, so there is no set-aside advantage."];
      if (s === "Not applicable") return [0.5, "No set-aside applies, so this factor is scored as neutral."];
      return [0, `Our profile does not list ${s} eligibility.`];
    } },
    { key: "route", label: "Route and vehicle fit", weight: 20, rule: (p, pr, db) => {
      const v = str(p.vehicle).trim();
      if (!v) return VEHICLE_ROUTES.includes(p.route) ? [0.25, `${p.route} route, but no vehicle is recorded.`] : [1, `${p.route || "Open competition"}, so no contract vehicle is needed.`];
      if (pr.vehicles.some(x => x.toLowerCase() === v.toLowerCase())) return [1, `We hold ${v}.`];
      const holders = db.partners.filter(x => (x.vehicles || []).some(y => y.toLowerCase() === v.toLowerCase()));
      const team = [p.prime].concat(p.partners || []);
      const onTeam = holders.find(x => team.includes(x.id));
      if (onTeam) return [1, `${onTeam.name} holds ${v} and is on this pursuit.`];
      if (holders.length) return [0.5, `${holders[0].name} holds ${v} but is not on this pursuit yet.`];
      return [0, `Neither we nor a partner hold ${v}.`];
    } },
    { key: "partner", label: "Partner coverage", weight: 15, rule: (p, pr, db) => {
      const ids = Array.from(new Set([p.prime].concat(p.partners || []).filter(Boolean)));
      const team = ids.map(id => db.partners.find(x => x.id === id)).filter(Boolean);
      if (!team.length) return [0, "No teaming partner on this pursuit yet."];
      const ready = team.find(x => x.ta === "Signed" && x.nda === "On file");
      if (ready) return [1, `${ready.name} has a signed teaming agreement and an NDA on file.`];
      const x = team[0];
      return [0.4, `${x.name} is on the team, but the agreement is ${x.ta.toLowerCase()} and the NDA is ${x.nda.toLowerCase()}.`];
    } },
    { key: "time", label: "Time to due date", weight: 10, rule: p => {
      if (p.stage === "Submitted" || App.CLOSED.includes(p.stage)) return [1, "Response is already in or the pursuit is closed, so timing is not penalized."];
      if (!App.isISO(p.due)) return [0, "No response due date recorded."];
      const n = App.daysFrom(p.due);
      if (n < 0) return [0, `The due date passed ${App.plural(-n, "day")} ago.`];
      if (n < 7) return [0.2, `${n === 0 ? "Due today" : `Only ${App.plural(n, "day")} left`}, which is too short for a strong response.`];
      if (n < 14) return [0.6, `${App.plural(n, "day")} left, which is tight.`];
      return [1, `${App.plural(n, "day")} left, enough time to respond.`];
    } }
  ];
  App.SCORE_BANDS = [{ min: 80, label: "Strong", cls: "b-green" }, { min: 60, label: "Fair", cls: "b-amber" }, { min: 0, label: "Weak", cls: "b-red" }];
  App.scoreBand = n => App.SCORE_BANDS.find(b => n >= b.min);
  App.score = p => {
    const db = App.db || { partners: [], profile: { naics: [], setAsides: [], vehicles: [] } };
    const pr = db.profile || { naics: [], setAsides: [], vehicles: [] };
    const factors = App.SCORE_RULES.map(r => {
      const [share, reason] = r.rule(p, pr, db);
      return { key: r.key, label: r.label, weight: r.weight, points: Math.round(r.weight * share), reason };
    });
    const total = factors.reduce((s, f) => s + f.points, 0);
    return { total, band: App.scoreBand(total), factors };
  };

  // ---------- theme ----------
  App.applyTheme = () => {
    const t = App.prefs.theme || (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.dataset.theme = t;
    const b = document.getElementById("theme-btn");
    if (b) {
      const next = t === "dark" ? "light" : "dark";
      b.setAttribute("aria-label", `Switch to ${next} mode`);
      b.title = `Switch to ${next} mode`;
      b.innerHTML = App.icon(t === "dark" ? "sun" : "moon");
    }
  };

  // ---------- icons ----------
  const ICONS = {
    home: '<path d="M3.5 10.5L12 4l8.5 6.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
    board: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16M15 4v16"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    checkCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M8.2 12.3l2.6 2.6 5-5.2"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    partners: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M15.5 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    chart: '<path d="M5 20V11M11 20V5M17 20v-6M3 20h18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    move: '<path d="M5 12h14M15 8l4 4-4 4M9 8l-4 4 4 4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    filter: '<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>',
    print: '<path d="M7 9V3.5h10V9"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v6.5H7z"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    log: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    star: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
    timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.5M9.5 2.5h5M12 2.5V6"/>',
    copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6A2 2 0 0 0 13.5 4H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>'
  };
  App.icon = (n, cls = "i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[n] || ""}</svg>`;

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
  App.toast = (msg, actions = []) => {
    App.placeLive();
    const host = document.getElementById("toasts");
    host.innerHTML = "";
    const t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = `<span class="toast-msg">${esc(msg)}</span>${actions.map((a, i) => `<button type="button" class="toast-btn" data-i="${i}">${esc(a.label)}</button>`).join("")}<button type="button" class="toast-x" aria-label="Dismiss">${App.icon("x")}</button>`;
    host.appendChild(t);
    requestAnimationFrame(() => t.classList.add("show"));
    const close = () => { t.classList.remove("show"); setTimeout(() => t.remove(), 200); };
    t.addEventListener("click", e => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.classList.contains("toast-btn")) actions[+b.dataset.i].run();
      close();
    });
    clearTimeout(App.toast.timer);
    App.toast.timer = setTimeout(close, actions.length ? 7000 : 3500);
  };

  // ---------- dialogs ----------
  // Native <dialog> gives focus containment, Escape handling and an inert page behind it.
  App.openDialog = ({ title, body, footer = "", className = "", label, onMount, onClose }) => {
    const opener = document.activeElement;
    const dlg = document.createElement("dialog");
    dlg.className = "modal " + className;
    const tid = App.uid("dlg");
    dlg.setAttribute("aria-labelledby", tid);
    dlg.innerHTML = `
      <div class="modal-card">
        <header class="modal-head"><h2 id="${tid}">${esc(title)}</h2>
          <button type="button" class="icon-btn" data-close aria-label="Close">${App.icon("x")}</button></header>
        <div class="modal-body">${body}</div>
        ${footer ? `<footer class="modal-foot">${footer}</footer>` : ""}
      </div>`;
    if (label) dlg.setAttribute("aria-label", label);
    document.body.appendChild(dlg);
    const api = {
      el: dlg,
      close: () => { if (dlg.open) dlg.close(); }
    };
    dlg.addEventListener("click", e => {
      if (e.target === dlg || e.target.closest("[data-close]")) api.close();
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

  // ---------- form engine ----------
  // fields: { name, label, type, required, options, placeholder, help, full, showIf(values), list, rows, max, min }
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const optList = (opts, values) => (typeof opts === "function" ? opts(values) : opts || []).map(o => (typeof o === "object" ? o : { value: o, label: o }));

  function fieldHTML(f, values, fid) {
    const v = values[f.name];
    const req = f.required ? ' <span class="req" aria-hidden="true">*</span>' : "";
    const help = f.help ? `<p class="help" id="${fid}-help">${esc(f.help)}</p>` : "";
    const describedBy = `${f.help ? fid + "-help " : ""}${fid}-err`;
    const common = `id="${fid}" name="${f.name}" aria-describedby="${describedBy}"${f.required ? ' aria-required="true"' : ""}`;
    let control;
    if (f.type === "select") {
      const opts = optList(f.options, values);
      control = `<select ${common}>${f.empty !== undefined ? `<option value="">${esc(f.empty)}</option>` : ""}${opts.map(o => `<option value="${esc(o.value)}"${String(o.value) === String(v ?? "") ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
    } else if (f.type === "textarea") {
      control = `<textarea ${common} rows="${f.rows || 3}"${f.max ? ` maxlength="${f.max}"` : ""} placeholder="${esc(f.placeholder || "")}">${esc(v || "")}</textarea>`;
    } else if (f.type === "checks") {
      const opts = optList(f.options, values);
      const sel = new Set(v || []);
      const filter = opts.length > 7 ? `<input type="search" class="checks-filter" placeholder="Filter ${esc(f.label.toLowerCase())}" aria-label="Filter ${esc(f.label)}">` : "";
      control = `${filter}<div class="checks" role="group" aria-labelledby="${fid}-lbl" aria-describedby="${describedBy}">${opts.length ? opts.map((o, i) => `<label class="check"><input type="checkbox" name="${f.name}" value="${esc(o.value)}"${sel.has(o.value) ? " checked" : ""} id="${fid}-${i}"><span>${esc(o.label)}${o.sub ? ` <small>${esc(o.sub)}</small>` : ""}</span></label>`).join("") : `<p class="muted small">${esc(f.emptyText || "Nothing to choose yet.")}</p>`}</div>`;
      return `<div class="field ${f.full ? "full" : ""}" data-field="${f.name}"><span class="lbl" id="${fid}-lbl">${esc(f.label)}${req}</span>${control}${help}<p class="err" id="${fid}-err" hidden></p></div>`;
    } else {
      const type = f.type || "text";
      control = `<input type="${type}" ${common} value="${esc(v || "")}"${f.max ? ` maxlength="${f.max}"` : ""}${f.list ? ` list="${fid}-list"` : ""} placeholder="${esc(f.placeholder || "")}"${f.autocomplete ? ` autocomplete="${f.autocomplete}"` : ' autocomplete="off"'}${f.inputmode ? ` inputmode="${f.inputmode}"` : ""}>`;
      if (f.list) control += `<datalist id="${fid}-list">${optList(f.list, values).map(o => `<option value="${esc(o.value)}"></option>`).join("")}</datalist>`;
    }
    return `<div class="field ${f.full ? "full" : ""}" data-field="${f.name}"><label for="${fid}" class="lbl">${esc(f.label)}${req}</label>${control}${help}<p class="err" id="${fid}-err" hidden></p></div>`;
  }

  App.formDialog = ({ title, fields, values = {}, submitLabel = "Save", validate, onSubmit, intro = "" }) => {
    const fidBase = App.uid("f");
    const sections = [];
    let current = null;
    fields.forEach(f => {
      if (f.section) { current = { title: f.section, fields: [] }; sections.push(current); return; }
      if (!current) { current = { title: "", fields: [] }; sections.push(current); }
      current.fields.push(f);
    });
    const flat = fields.filter(f => !f.section);
    const body = `
      <form novalidate class="form" id="${fidBase}">
        ${intro ? `<p class="form-intro">${intro}</p>` : ""}
        <div class="form-summary" role="alert" hidden></div>
        ${sections.map(s => `<fieldset class="form-sec">${s.title ? `<legend>${esc(s.title)}</legend>` : ""}<div class="form-grid">${s.fields.map(f => fieldHTML(f, values, `${fidBase}-${f.name}`)).join("")}</div></fieldset>`).join("")}
      </form>`;
    const footer = `<p class="req-note"><span class="req" aria-hidden="true">*</span> Required</p><button type="button" class="btn ghost" data-close>Cancel</button><button type="submit" class="btn" form="${fidBase}">${esc(submitLabel)}</button>`;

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
        };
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
            summary.hidden = false;
            summary.textContent = bad.length === 1 ? "Please fix the highlighted field." : `Please fix the ${bad.length} highlighted fields.`;
            const first = form.querySelector(".field.invalid input:not(.checks-filter), .field.invalid select, .field.invalid textarea");
            if (first) first.focus();
            return;
          }
          summary.hidden = true;
          if (onSubmit(vals) !== false) api.close();
        });
      }
    });
  };
})();
