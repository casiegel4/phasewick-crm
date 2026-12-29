// App shell and views. Markup and behavior follow demo/app.js and demo/views.js; data comes from the server API.
(function () {
  "use strict";
  const A = window.App;
  const { esc, $, $$, icon } = A;
  // Instance options: SET_ASIDES_ENABLED gates set-aside controls; VL() is the total contract value label.
  const SA = () => A.setAsidesOn();
  const VL = () => A.valueLabel();

  const S = {
    pipe: { q: "", owner: "", agency: "", role: "", setAside: "", closed: false, client: "", groupByClient: false },
    partners: { q: "", type: "", ta: "" },
    contacts: { q: "", kind: "", owner: "" },
    financial: { q: "", role: "", closed: false, period: "fy", clientId: "" },
    activity: { action: "", entity: "" }
  };
  A.views = {};
  const actions = {};

  A.STAGE_COLOR = { __proto__: null, Identified: "var(--c6)", Qualifying: "var(--c8)", Capture: "var(--c2)", Proposal: "var(--c4)", Submitted: "var(--c1)", "Pending Award": "var(--c3)", Won: "var(--c5)", Lost: "var(--c7)", "No-bid": "var(--c6)",
    Discovery: "var(--c6)", "White Paper": "var(--c8)", "Pitch/Demo": "var(--c2)", "Solution Brief/RFP": "var(--c4)", Negotiation: "var(--c3)", "Prototype Award": "var(--c5)", "Follow-on Production": "var(--c1)" };
  const STAGE_BADGE = { __proto__: null, Identified: "", Qualifying: "b-purple", Capture: "b-blue", Proposal: "b-accent", Submitted: "b-blue", "Pending Award": "b-amber", Won: "b-green", Lost: "b-red", "No-bid": "",
    Discovery: "", "White Paper": "b-purple", "Pitch/Demo": "b-blue", "Solution Brief/RFP": "b-accent", Negotiation: "b-amber", "Prototype Award": "b-green", "Follow-on Production": "b-green" };
  /** Open and not yet responded to, so the due date still counts down. */
  const countsDown = p => A.isOpen(p) && !A.RESPONDED.includes(p.stage);

  // ---------- shared render helpers (from demo/app.js) ----------
  const stageBadge = s => `<span class="badge ${esc(STAGE_BADGE[s] || "")}">${esc(s)}</span>`;
  const taBadge = t => `<span class="badge ${esc({ Signed: "b-green", "In draft": "b-amber", Expired: "b-red" }[t] || "")}">TA: ${esc(t)}</span>`;
  const TA_TONE = { __proto__: null, Signed: "ok", "In draft": "warn", Expired: "bad" }, NDA_TONE = { __proto__: null, "On file": "ok", Requested: "warn" };
  const ndaBadge = t => `<span class="badge ${esc({ "On file": "b-green", Requested: "b-amber" }[t] || "")}">NDA: ${esc(t)}</span>`;
  const partnerName = id => ((A.get("partner", id) || {}).name || "");
  const roleBadge = p => p.role === "Prime" ? `<span class="badge b-blue">Prime</span>`
    : `<span class="badge b-purple">Sub${p.prime && partnerName(p.prime) ? " to " + esc(partnerName(p.prime)) : ""}</span>`;
  const avatar = id => { const m = A.member(id); return `<span class="avatar" title="${esc(m.name)}" aria-hidden="true">${esc(A.initials(m.name))}</span><span class="sr-only">Owner ${esc(m.name)}</span>`; };
  // Initials for the lists and the board. The tint comes from the name, so one person or company keeps one color.
  const tintedAvatar = (name, cls = "") => {
    const tint = Array.from(String(name || "")).reduce((n, c) => n + c.charCodeAt(0), 0) % 5 + 1;
    return `<span class="${esc(`avatar tint-${tint}${cls ? ` ${cls}` : ""}`)}" title="${esc(name)}" aria-hidden="true">${esc(A.initials(name))}</span>`;
  };
  const listCopy = (value, what, who) => `<button type="button" class="icon-btn sm bare cell-copy" data-action="copy-value" data-copy="${esc(value)}" data-what="${esc(what)}" aria-label="${esc(`Copy ${what.toLowerCase()} for ${who}`)}" title="Copy">${icon("copy")}</button>`;
  // Color-tiered deadline urgency classifier (shared by dueHTML, when and key-dates countdown pills).
  const dueTier = n => (n < 0 ? "overdue" : n <= 1 ? "urgent" : n <= 7 ? "soon" : n <= 14 ? "upcoming" : "calm");
  A.dueTier = dueTier;
  const dueHTML = p => {
    if (!A.isISO(p.due)) return `<span class="when">No due date</span>`;
    if (!countsDown(p)) return `<span class="when due-pill due-closed" title="${esc(A.fmtLong(p.due))}">Due ${esc(A.fmtDate(p.due))}</span>`;
    const n = A.daysFrom(p.due);
    const tier = dueTier(n);
    const legacy = n < 0 ? "late" : n <= 1 ? "today" : tier === "soon" ? "soon" : "";
    const txt = n < 0 ? `Past due by ${A.plural(-n, "day")}` : n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : n < 7 ? `Due in ${n} days` : `Due ${A.fmtDate(p.due)}`;
    const dot = tier === "overdue" || tier === "urgent" || tier === "soon" ? `<span class="due-dot" aria-hidden="true"></span>` : "";
    return `<span class="${esc(`when ${legacy ? legacy + " " : ""}due-pill due-${tier}`)}" title="${esc(A.fmtLong(p.due))}">${dot}${esc(txt)}</span>`;
  };
  // How the match score is made (src/scoring.ts). Shown as the score's tooltip and under the score breakdown. The score
  // itself still weighs set-aside fit even when SET_ASIDES_ENABLED is off (scoring math is unchanged); only the text
  // that names the factor, and its row in the breakdown below, are hidden.
  const SCORE_HOW = () => SA()
    ? "Calculated automatically by the server from our company profile, this pursuit and its partners; nobody types it in. " +
      "Five factors add up to 100: NAICS fit 30, set-aside fit 25, route and vehicle fit 20, partner coverage 15, time to due date 10. Strong is 80 or more, Fair 60 to 79, Weak under 60."
    : "Calculated automatically by the server from our company profile, this pursuit and its partners; nobody types it in. " +
      "Several factors add up to 100, including NAICS fit, route and vehicle fit, partner coverage, and time to due date. Strong is 80 or more, Fair 60 to 79, Weak under 60.";
  // FOR-28 G3: no "sample" wording outside demo mode; the score is a guide in every mode.
  const SCORE_NOTE = "A guide only. It is not advice and does not predict an award.";
  // FOR-28 P5: empty company profile → muted match (not alarm red). Band color only once the profile has content;
  // Weak stays calm even then (red is reserved for due warnings).
  const profileSparse = () => {
    const pr = A.db && A.db.profile;
    if (!pr) return true;
    return !(pr.naics && pr.naics.length) && !(pr.setAsides && pr.setAsides.length) && !(pr.vehicles && pr.vehicles.length);
  };
  const scoreToneCls = s => {
    if (profileSparse()) return "score-muted";
    if (s.band.cls === "b-red") return "score-muted";
    return s.band.cls || "score-muted";
  };
  // Batch 3: with no NAICS / set-asides / vehicles yet, the score is only a rough start; say so calmly instead of a "weak fit".
  const PROFILE_UNSET = "Rough guide until your profile is set. Add your NAICS codes in Our profile to sharpen it.";
  const scoreInfoTip = (s, band) => `Match score ${s.total} of 100, ${band} fit. ${SCORE_HOW()} ${SCORE_NOTE}`;
  const scoreTip = (s, band) => profileSparse() ? `Match score ${s.total} of 100. ${PROFILE_UNSET} ${SCORE_HOW()} ${SCORE_NOTE}` : scoreInfoTip(s, band);
  const scoreRingTone = (s, sparse) => {
    if (sparse) return "muted";
    if (s.band.cls === "b-green") return "ok";
    if (s.band.cls === "b-amber") return "warn";
    return "muted";
  };
  const scoreBadge = p => {
    const s = A.score(p), band = s.band.label.toLowerCase();
    const tip = scoreTip(s, band);
    const sr = profileSparse() ? " out of 100, rough guide until your profile is set" : ` out of 100, ${band} fit`;
    const miniRing = A.charts && A.charts.scoreRing
      ? `<span class="score-badge-ring" aria-hidden="true">${A.charts.scoreRing({ score: s.total, max: 100, size: 14, stroke: 2.2, tone: scoreRingTone(s, profileSparse()) })}</span>`
      : "";
    return `<span class="badge score ${esc(scoreToneCls(s))}" title="${esc(tip)}">${miniRing}Match ${esc(s.total)}<span class="sr-only">${esc(sr)}</span><span class="score-info" aria-hidden="true">${icon("info")}</span></span>`;
  };
  // The same score as a ring, for table columns headed Match.
  const matchCell = p => {
    const s = A.score(p), band = s.band.label.toLowerCase();
    const sr = `<span class="sr-only">${profileSparse() ? " out of 100, rough guide until your profile is set" : esc(` out of 100, ${band} fit`)}</span>`;
    return `<span class="match-n${s.total < 60 ? " is-low" : ""}" title="${esc(scoreTip(s, band))}">${A.ui.scoreRing(s.total, sr)}</span>`;
  };
  // The due date as words, for table columns headed Due: the date, then how long is left. Red only when it is late.
  const dueCell = p => {
    if (!A.isISO(p.due)) return `<span class="muted">No date</span>`;
    // The year only when the date is far enough off to need it.
    const date = esc(A.fmtDate(p.due, Math.abs(A.daysFrom(p.due)) < 300 ? { year: undefined } : {}));
    if (!countsDown(p)) return `<span class="due-cell" title="${esc(A.fmtLong(p.due))}">${date}</span>`;
    const n = A.daysFrom(p.due);
    const rel = n < 0 ? `${A.plural(-n, "day")} late` : n === 0 ? "today" : n === 1 ? "tomorrow" : n <= 45 ? `in ${n} days` : "";
    return `<span class="due-cell${n < 0 ? " is-late" : n <= 7 ? " is-soon" : ""}" title="${esc(A.fmtLong(p.due))}">${date}${rel ? `, <span class="due-rel">${esc(rel)}</span>` : ""}</span>`;
  };
  // Time in the current stage, counted by the server from the stage's entry date ("Capture: 12 days").
  const hasPhase = p => !!(p.phase && p.phase.days != null);
  const phaseTitle = p => `In ${p.phase.stage} since ${A.fmtLong(p.phase.since)}`;
  // SharePoint folder links are http(s) only (checked by the server); they open in a new tab.
  const spLink = (url, label = "SharePoint folder") => (A.isHttpUrl(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon("external")}${esc(label)}</a>` : "");
  // The server's valuation (src/pipeline.ts): a $1 placeholder reads "Not valued", never as money.
  const valueText = v => (v.placeholder ? "Not valued" : A.money(v.value));
  // Match score on a record: the score as a large ring, then each factor that adds up to it with its points, a bar and the reason.
  const whyScore = p => {
    const s = A.score(p);
    const tip = scoreTip(s, s.band.label.toLowerCase());
    const sparse = profileSparse();
    const factors = (s.factors || []).filter(f => SA() || f.key !== "setAside");
    const total = Math.max(0, Math.min(100, Number(s.total) || 0));
    const rows = factors.map(f => {
      const share = f.weight ? Math.max(0, Math.min(1, f.points / f.weight)) : 0;
      return `<li class="${share >= 1 ? "is-full" : share > 0 ? "is-part" : "is-none"}"><div class="why-f-top"><span class="why-f-name">${esc(f.label)}</span><span class="why-pts">${esc(f.points)} / ${esc(f.weight)}<span class="sr-only"> points</span></span></div>
          <span class="why-f-bar" aria-hidden="true"><span style="width:${esc(Math.round(share * 100))}%"></span></span>
          <p class="why-reason">${esc(f.reason)}</p></li>`;
    }).join("");
    return `<div class="why">
      <div class="why-top">${A.ui.scoreRing(total)}
        <div class="grow"><span class="why-band">${sparse ? "Rough guide" : `${esc(s.band.label)} fit`}</span><p class="small muted">${esc(total)} of 100 points</p></div>
        <button type="button" class="icon-btn sm bare score-info-btn" title="${esc(tip)}" aria-label="${esc(tip)}">${icon("info")}</button></div>
      ${sparse ? `<p class="small muted why-unset">${esc(PROFILE_UNSET)}</p>` : ""}
      ${factors.length ? `<ul class="why-factors" aria-label="How the match score adds up">${rows}</ul>` : ""}
      <div class="why-foot"><button type="button" class="btn ghost sm" data-action="edit-profile">${icon("sliders")}Our profile</button></div></div>`;
  };
  const empty = (ic, title, text, btn = "", sm) => `<div class="empty ${sm ? "sm" : ""}">${sm ? "" : `<div class="empty-icon">${icon(ic)}</div>`}<strong>${esc(title)}</strong><p>${esc(text)}</p>${btn}</div>`;
  const when = iso => {
    if (!A.isISO(iso)) return `<span class="when">No date</span>`;
    const n = A.daysFrom(iso);
    let txt, cls = "";
    if (n < 0) { txt = n === -1 ? "1 day overdue" : `${A.fmtNum(-n)} days overdue`; cls = "late due-pill due-overdue"; }
    else if (n === 0) { txt = "Today"; cls = "today due-pill due-urgent"; }
    else if (n === 1) { txt = "Tomorrow"; cls = "today due-pill due-urgent"; }
    else if (n < 7) { txt = `In ${n} days`; cls = "soon due-pill due-soon"; }
    else if (n <= 14) { txt = A.fmtDate(iso); cls = "upcoming due-pill due-upcoming"; }
    else { txt = A.fmtDate(iso); cls = "calm due-pill due-calm"; }
    const dot = n < 7 ? `<span class="due-dot" aria-hidden="true"></span>` : "";
    return `<span class="when ${esc(cls)}" title="${esc(A.fmtLong(iso))}">${dot}${esc(txt)}</span>`;
  };
  const errorCard = (msg, retry = true) => `<div class="card">${empty("x", "Something went wrong", msg, retry ? `<button type="button" class="btn" data-action="retry">${icon("reset")}Try again</button>` : "")}</div>`;
  const row = (k, v) => `<div><dt>${k}</dt><dd>${v || '<span class="muted">Not set</span>'}</dd></div>`;
  const teamOpts = () => A.db.team.map(m => ({ value: m.id, label: m.name }));
  const partnerOpts = () => A.db.partners.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => ({ value: p.id, label: p.name, sub: p.type }));
  const contactOpts = () => A.db.contacts.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => ({ value: c.id, label: c.name, sub: c.org }));
  const countLabel = (n, total, word) => n === total ? A.plural(total, word) : `${A.fmtNum(n)} of ${A.plural(total, word)}`;
  const fmtStamp = iso => A.fmtStamp(iso); // shared date-and-time format (core.js, FOR-28 G13)
  // Admins also get "with archived fields" when this record type has any (archived definitions reach Admins only).
  // Filter state shared with saved-searches.js.
  A.listFilters = S;
  const exportBtn = kind => A.can("export") ? `<a class="btn ghost" href="/api/export/${esc(kind)}.csv" download>${icon("download")}Export CSV</a>${A.can("manageSchema") && (A.db.customFields || []).some(d => d.entity === kind && d.archivedAt)
    ? `<a class="btn ghost" href="/api/export/${esc(kind)}.csv?archived=1" download title="Adds a column for each archived custom field">${icon("download")}Export with archived fields</a>` : ""}` : "";
  // FOR-28 PC2: Export / Import share a … menu so New stays the primary header action. Links stay reachable.
  const listIoMenuBtn = kind => (A.can("export") || A.can("import"))
    ? `<button type="button" class="btn ghost" data-action="list-io-menu" data-kind="${esc(kind)}" aria-haspopup="menu" aria-expanded="false" aria-label="Export and import">${icon("more")}</button>`
    : "";
  actions["list-io-menu"] = (_id, el) => {
    const kind = el && el.dataset && el.dataset.kind;
    if (!kind || !A.ui.menu) return;
    const items = [];
    if (A.can("export")) {
      items.push({ label: "Export CSV", icon: "download", onSelect: () => { const a = document.createElement("a"); a.href = `/api/export/${encodeURIComponent(kind)}.csv`; a.download = ""; a.click(); } });
      if (A.can("manageSchema") && (A.db.customFields || []).some(d => d.entity === kind && d.archivedAt)) {
        items.push({ label: "Export with archived fields", icon: "download", onSelect: () => { const a = document.createElement("a"); a.href = `/api/export/${encodeURIComponent(kind)}.csv?archived=1`; a.download = ""; a.click(); } });
      }
    }
    if (A.can("import")) items.push({ label: "Import CSV", icon: "download", onSelect: () => { location.hash = "#/import"; } });
    if (items.length) A.ui.menu(el, items);
  };
  const readOnlyNote = () => A.user.role === "Viewer" ? `<p class="callout small">${icon("user")}<span>You are signed in as a Viewer, so records are read-only.</span></p>` : "";

  const ROW_SKIP = "a, button, input, select, textarea, label, summary, [data-stop-card]";
  const filterSelect = (key, label, opts, value, allLabel) => {
    const list = (typeof opts === "function" ? opts() : opts).map(o => (typeof o === "object" ? o : { value: o, label: o }));
    return `<select data-filter="${esc(key)}" aria-label="${esc(label)}"><option value="">${esc(allLabel)}</option>${list.map(o => `<option value="${esc(o.value)}"${String(o.value) === String(value) ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
  };
  const bindFilters = (root, state, update, defaults = {}) => {
    const clear = root.querySelector("[data-clear]");
    const base = k => (k in defaults ? defaults[k] : typeof state[k] === "boolean" ? false : "");
    const sync = () => { if (clear) clear.hidden = !Object.keys(state).some(k => state[k] !== base(k)); };
    root.addEventListener("input", e => {
      const f = e.target.dataset && e.target.dataset.filter;
      if (!f) return;
      state[f] = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      sync(); update();
    });
    if (clear) clear.addEventListener("click", () => {
      Object.keys(state).forEach(k => { state[k] = base(k); });
      $$("[data-filter]", root).forEach(el => { if (el.type === "checkbox") el.checked = !!state[el.dataset.filter]; else el.value = state[el.dataset.filter] || ""; });
      sync(); update();
    });
    root.addEventListener("filters-reset", sync);
    sync();
  };

  // ---------- shared index-page template (spec 4.2): title row, view tabs, filter chips, table card, result count ----------
  // A view tab is a fixed preset over filters that already exist: it sets the fields it owns (its `set`, on top of the page's
  // `base` defaults) and leaves the search box and every other filter alone. When the filters match no preset, no tab is selected.
  /** Pursuits: this account's own id, which also covers the team entry with the same name (A.ownerKey). */
  const myOwnerId = () => (A.user && A.user.id != null ? String(A.user.id) : "");
  const myTeamId = () => { const n = lower(A.user && A.user.name), m = A.db.team.find(t => lower(t.name) === n); return m ? m.id : ""; };
  const filterChip = (key, label, opts, value, allLabel) =>
    A.ui.chips([{ key, label, value, allLabel, options: (typeof opts === "function" ? opts() : opts).map(o => (typeof o === "object" ? o : { value: o, label: o })) }]);
  const toggleChip = (key, label, checked, hint) => A.ui.chips([{ key, label, type: "toggle", checked, hint }]);
  const presetState = (o, p) => Object.assign({}, o.st, o.base, p.set);
  const activeTab = o => { const p = o.presets.find(x => Object.entries(Object.assign({}, o.base, x.set)).every(([k, v]) => o.st[k] === v)); return p ? p.key : ""; };
  const tabsSeen = new Set();
  const rememberTab = (page, key) => { A.prefs.tab = Object.assign({}, A.prefs.tab, { [page]: key }); A.savePrefs(); };
  // The first render of a page in a session starts on the tab the person last used there.
  const indexTabs = o => {
    if (!tabsSeen.has(o.page)) {
      tabsSeen.add(o.page);
      const p = o.presets.find(x => x.key === (A.prefs.tab || {})[o.page]);
      if (p) Object.assign(o.st, o.base, p.set);
    }
    return `<div class="tabs-row">${A.ui.tabs({ id: `${o.page}-tabs`, label: o.label, selected: activeTab(o), panel: o.panel,
      tabs: o.presets.map(p => ({ key: p.key, label: p.label, count: o.count(presetState(o, p)) })) })}${o.extra || ""}</div>`;
  };
  // Returns refresh(): call it after every results update so the selected tab and the counts follow the filters.
  const bindIndexTabs = (root, toolbar, o, update) => {
    const api = A.ui.bindTabs(root.querySelector('[role="tablist"]'), key => {
      const p = o.presets.find(x => x.key === key);
      if (!p) return;
      Object.assign(o.st, o.base, p.set);
      Object.keys(o.base).forEach(k => {
        const ctl = toolbar.querySelector(`[data-filter="${k}"]`);
        if (!ctl) return;
        if (ctl.type === "checkbox") ctl.checked = !!o.st[k]; else ctl.value = o.st[k] || "";
      });
      toolbar.dispatchEvent(new window.Event("filters-reset"));
      rememberTab(o.page, key);
      update();
    });
    return () => {
      api.setSelected(activeTab(o));
      api.setCounts(Object.fromEntries(o.presets.map(p => [p.key, o.count(presetState(o, p))])));
    };
  };
  // A click anywhere on a row opens the record, except on the row's own links, buttons and controls.
  const bindRowOpen = (box, action) => {
    box.addEventListener("click", e => {
      const tr = e.target.closest("tr[data-id]");
      if (!tr || e.target.closest(ROW_SKIP) || String(window.getSelection() || "")) return;
      const btn = tr.querySelector(`[data-action="${action}"]`);
      if (!btn) return;
      btn.focus({ preventScroll: true });
      actions[action](tr.dataset.id, btn);
    });
    // Up and Down move between the rows' title buttons, so a long table can be walked from the keyboard.
    box.addEventListener("keydown", e => rowArrowKeys(e, box, `tr[data-id] [data-action="${action}"]`));
  };

  // Arrow-key walk through a list of controls (table rows, sidebar links): Up and Down move one, Home and End jump to the
  // ends. Tab still moves through every control as usual.
  function rowArrowKeys(e, box, sel, withEnds) {
    const keys = withEnds ? ["ArrowDown", "ArrowUp", "Home", "End"] : ["ArrowDown", "ArrowUp"];
    if (!keys.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = $$(sel, box).filter(el => !el.hidden && !el.disabled);
    const i = all.indexOf(e.target);
    if (i < 0) return;
    const next = e.key === "Home" ? all[0] : e.key === "End" ? all[all.length - 1] : all[i + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  }
  A.rowArrowKeys = rowArrowKeys;
  // Server field errors come back as { fields: { name: "Required." } }.
  const errorText = err => {
    const fields = err && err.data && err.data.fields;
    return fields ? `${err.message} ${Object.entries(fields).map(([k, m]) => `${k}: ${m}`).join(" ")}` : (err && err.message) || "Something went wrong.";
  };
  const closeTopDialog = () => { const d = $$("dialog[open]").pop(); if (d) d.close(); };
  // After a delete from a record page, return to that record's list instead of leaving the not-found state up.
  const leaveRecord = (kind, id, route) => {
    const p = String(location.hash || "").split("/");
    if (!A.get(kind, id) && p[1] === kind && p[2] === String(id)) location.hash = `#/${route}`;
  };
  // G11: a confirmed delete hides the record at once and is held ~7s behind an Undo toast (App.undoableDelete in core.js);
  // the DELETE is sent only when the toast times out or is dismissed. The server's own gates still decide on commit.
  const deleteLater = ({ kind, id, url, label, then }) => A.undoableDelete({
    kind, id, url, coll: A.COLL[kind], message: `${label} deleted`, restoredMessage: `${label} restored`,
    hide: () => { closeTopDialog(); A.render(); refreshPreview(); if (then) then(); },
    restore: () => { A.render(); refreshPreview(); },
    after: async () => { await A.refresh(); A.render(); refreshPreview(); },
    onError: err => A.toast(errorText(err))
  });
  async function save(promise, msg) {
    try {
      const out = await promise;
      await A.refresh();
      closeTopDialog();
      A.render();
      refreshPreview();
      if (msg) { A.toast(msg); A.announce(msg); }
      return out;
    } catch (err) {
      A.toast(errorText(err));
      return null;
    }
  }

  // ================= pipeline =================
  const pursuitMatches = (p, st) =>
    (st.closed || A.isOpen(p)) && (!st.owner || A.ownerKey(p.owner) === A.ownerKey(st.owner)) && (!st.agency || p.agency === st.agency) &&
    (!st.role || p.role === st.role) && (!st.setAside || p.setAside === st.setAside) &&
    (!A.db || !A.db.clientsEnabled || !st.client || (st.client === "__unassigned__" ? p.client_id == null : String(p.client_id) === String(st.client))) &&
    A.matches(st.q, p.title, p.agency, p.solicitation, p.vehicle, p.naics, partnerName(p.prime), p.incumbent, p.office, p.psc, p.incumbentContract, ...(p.competitors || []), ...cfSearchText("pursuits", p)) && cfMatches("pursuits", p, st);
  A.listMatch = A.listMatch || {};
  A.listMatch.pursuits = pursuitMatches;

  // Board card: match ring, title and agency, then value and owner, a few chips and the due date. The whole card opens the
  // preview through the title button's overlay, whose tooltip holds the details that do not fit. Preview and Move show on hover
  // or focus. Move and dragging need edit rights.
  const pcardTip = p => {
    const s = A.score(p);
    return [p.title, p.solicitation ? `Solicitation ${p.solicitation}` : "", hasPhase(p) ? `${phaseTitle(p)} (${A.plural(p.phase.days, "day")})` : "", scoreTip(s, s.band.label.toLowerCase())].filter(Boolean).join("\n");
  };
  const pcard = p => {
    const facts = [p.role === "Sub" && partnerName(p.prime) ? `Sub to ${partnerName(p.prime)}` : p.role, SA() && p.setAside !== "Not applicable" ? p.setAside : ""].filter(Boolean);
    const valued = p.valuation && !p.valuation.placeholder, owner = A.member(p.owner).name;
    const chips = `${p.priority === "High" && A.isOpen(p) ? '<span class="badge b-red">High</span>' : ""}${A.db && A.db.clientsEnabled && p.client_name ? `<span class="badge client-chip">${esc(p.client_name)}</span>` : ""}${p.probability && p.probability.pwinSource !== "stage" ? `<span class="badge">${esc(`Pwin ${p.probability.pwin}%`)}</span>` : ""}${p.bid === "Pending" && A.isOpen(p) ? '<span class="badge">Bid decision pending</span>' : ""}`;
    return `<article class="pcard bcard clickable-card${p.priority === "High" && A.isOpen(p) ? " prio-high" : ""}"${A.can("edit", p) ? ' draggable="true"' : ""} data-id="${esc(p.id)}">
      <div class="pcard-top">${matchCell(p)}<div class="pcard-id"><button type="button" class="title-btn card-open t" data-action="open-pursuit" data-id="${esc(p.id)}" title="${esc(pcardTip(p))}">${esc(p.title)}</button>
        <div class="agency">${esc(p.agency)}</div></div></div>
      <div class="pcard-money"><span class="${valued ? "pcard-value" : "muted"}">${valued ? esc(A.money(p.valuation.value)) : "Not valued"}</span>${tintedAvatar(owner)}<span class="sr-only">Owner ${esc(owner)}</span></div>
      ${facts.length ? `<div class="pcard-facts">${esc(facts.join(" · "))}</div>` : ""}
      ${chips ? `<div class="badges">${chips}</div>` : ""}
      <div class="foot">${dueCell(p)}
        <div class="bcard-actions" data-stop-card><button type="button" class="icon-btn sm bare" data-action="open-pursuit" data-id="${esc(p.id)}" aria-label="Preview ${esc(p.title)}" title="Preview">${icon("panelRight")}</button>
        ${A.can("edit", p) ? `<button type="button" class="icon-btn sm bare" data-action="move-pursuit" data-id="${esc(p.id)}" aria-label="Move ${esc(p.title)} to another stage" title="Move to stage">${icon("move")}</button>` : ""}</div></div>
    </article>`;
  };
  // The money a lane adds up to; pursuits without a value do not count.
  const laneValue = cards => cards.reduce((n, p) => n + (p.valuation && !p.valuation.placeholder ? Number(p.valuation.value) || 0 : 0), 0);
  // Cards that count as "due in 7 days" in a lane: open, not yet submitted or pending award, with a real due date.
  const laneDaysLeft = p => (A.isISO(p.due) && countsDown(p) ? A.daysFrom(p.due) : null);

  // FOR-28 P1/P2: secondary filters live behind "More filters"; tab presets hide the duplicate chip they already set.
  const pipeTabPresets = () => ({ base: { owner: "", role: "", closed: false },
    presets: [{ key: "all", set: {} }, { key: "mine", set: { owner: myOwnerId() } }, { key: "prime", set: { role: "Prime" } }, { key: "sub", set: { role: "Sub" } }, { key: "closed", set: { closed: true } }] });
  const pipeMoreActiveCount = st => {
    const tab = activeTab(Object.assign({ st }, pipeTabPresets()));
    let n = 0;
    if (st.agency) n++;
    if (st.role && tab !== "prime" && tab !== "sub") n++;
    if (st.setAside) n++;
    if (st.closed && tab !== "closed") n++;
    if (st.groupByClient) n++;
    Object.keys(st).forEach(k => { if (k.startsWith("cf_") && st[k]) n++; });
    return n;
  };
  const syncPipeMore = (toolbar, st) => {
    if (!toolbar) return;
    const panel = toolbar.querySelector(".pipe-more-panel");
    const btn = toolbar.querySelector("[data-pipe-more]");
    const badge = toolbar.querySelector(".pipe-more-n");
    if (!panel || !btn) return;
    const open = btn.getAttribute("aria-expanded") === "true";
    panel.classList.toggle("is-collapsed", !open);
    const n = pipeMoreActiveCount(st);
    if (badge) { badge.textContent = String(n); badge.hidden = n === 0; }
    btn.setAttribute("aria-label", n ? `More filters, ${n} active` : "More filters");
    // P2: hide chips the active tab already expresses.
    const tab = activeTab(Object.assign({ st }, pipeTabPresets()));
    const roleChip = toolbar.querySelector('[data-chip="role"]');
    const closedInput = toolbar.querySelector('[data-filter="closed"]');
    const closedChip = closedInput && (closedInput.closest(".fchip") || closedInput.closest("label"));
    if (roleChip) roleChip.hidden = tab === "prime" || tab === "sub";
    if (closedChip) closedChip.hidden = tab === "closed";
  };

  // UX batch 2 P8: on a phone (styles.css, max-width 720px) the view tabs, Board/List, search, every chip, More filters, Columns
  // and saved searches sit behind one "Filters" button, and the board or list comes first. On wider screens the button is
  // hidden and that chrome shows as before. Open or closed is kept for the session, so switching Board/List keeps it.
  let pipeFiltersOpen = false;
  const pipeFiltersActiveCount = st => {
    const tab = activeTab(Object.assign({ st }, pipeTabPresets()));
    let n = pipeMoreActiveCount(st);
    if (st.q) n++;
    if (A.db && A.db.clientsEnabled && st.client) n++;
    if (st.owner) n++;
    if (tab === "prime" || tab === "sub" || tab === "closed") n++;
    return n;
  };
  const syncPipeFilters = (el, st) => {
    const btn = el.querySelector("[data-pipe-filters]");
    if (!btn) return;
    const n = pipeFiltersActiveCount(st), badge = btn.querySelector(".pipe-filters-n");
    if (badge) { badge.textContent = String(n); badge.hidden = n === 0; }
    btn.setAttribute("aria-label", n ? `Filters, ${n} active` : "Filters");
    const mirror = el.querySelector("[data-pipe-count-sm]"), count = el.querySelector("#pipe-count");
    if (mirror && count) mirror.textContent = count.textContent;
  };

  // Pipeline list optional columns: per-user localStorage (`bd-pipe-cols:<userId>`). data-col keys on th/td;
  // #pipe-results[data-cols] holds an explicit choice (space-separated). No attribute → CSS width defaults
  // (Agency always on; other optional cols show only when #view is wide enough).
  const PIPE_COL_KEYS = ["agency", "setAside", "cf"];
  const pipeColsStorageKey = () => "bd-pipe-cols:" + String((A.user && A.user.id) != null ? A.user.id : "anon");
  const parsePipeCols = raw => {
    if (raw == null || raw === "") return null;
    try {
      const v = JSON.parse(raw);
      if (!Array.isArray(v)) return null;
      const on = [];
      v.forEach(k => { if (typeof k === "string" && PIPE_COL_KEYS.includes(k) && !on.includes(k)) on.push(k); });
      return on;
    } catch (e) { return null; }
  };
  const loadPipeCols = () => {
    try { return parsePipeCols(localStorage.getItem(pipeColsStorageKey())); }
    catch (e) { return null; }
  };
  const savePipeCols = cols => {
    try { localStorage.setItem(pipeColsStorageKey(), JSON.stringify(cols)); } catch (e) { /* ignore quota / private mode */ }
  };
  const clearPipeCols = () => {
    try { localStorage.removeItem(pipeColsStorageKey()); } catch (e) { /* ignore */ }
  };
  const applyPipeColsAttr = (box, cols) => {
    if (!box) return;
    if (!cols) box.removeAttribute("data-cols");
    else box.setAttribute("data-cols", cols.join(" "));
  };
  const pipeColOptions = () => {
    const opts = [{ key: "agency", label: "Agency" }];
    if (SA()) opts.push({ key: "setAside", label: "Set-aside" });
    if (cfListDefs("pursuits").length) opts.push({ key: "cf", label: "Custom fields" });
    return opts;
  };
  // Default intent (no saved choice): every available optional column is "on"; CSS still hides non-Agency
  // below the reachable #view threshold until the user pins an explicit data-cols set.
  const pipeColsDefaultOn = opts => opts.map(o => o.key);
  const pipeColsControlHtml = () => {
    const opts = pipeColOptions();
    if (!opts.length) return "";
    const saved = loadPipeCols();
    const on = new Set(saved || pipeColsDefaultOn(opts));
    const items = opts.map(o => {
      const id = `pipe-col-${o.key}`;
      return `<label class="pipe-cols-item" for="${esc(id)}"><input type="checkbox" id="${esc(id)}" data-pipe-col="${esc(o.key)}"${on.has(o.key) ? " checked" : ""}> <span>${esc(o.label)}</span></label>`;
    }).join("");
    return `<div class="menu-wrap pipe-cols-wrap">
      <button type="button" class="btn ghost sm pipe-cols-btn" data-pipe-cols aria-haspopup="true" aria-expanded="false" aria-controls="pipe-cols-panel">${icon("list")}Columns</button>
      <div class="menu pipe-cols-panel" id="pipe-cols-panel" hidden role="group" aria-label="Pipeline columns">
        ${items}
        <button type="button" class="btn ghost sm pipe-cols-reset" data-pipe-cols-reset>Reset to default</button>
      </div>
    </div>`;
  };
  const syncPipeColsPanel = toolbar => {
    const box = toolbar && toolbar.closest("#view") ? toolbar.closest("#view").querySelector("#pipe-results") : document.querySelector("#pipe-results");
    const panel = toolbar && toolbar.querySelector(".pipe-cols-panel");
    if (!panel) return;
    const opts = pipeColOptions();
    const saved = loadPipeCols();
    const on = new Set(saved || pipeColsDefaultOn(opts));
    panel.querySelectorAll("[data-pipe-col]").forEach(input => {
      const key = input.getAttribute("data-pipe-col");
      const avail = opts.some(o => o.key === key);
      const lab = input.closest("label");
      if (lab) lab.hidden = !avail;
      input.disabled = !avail;
      if (avail) input.checked = on.has(key);
    });
    applyPipeColsAttr(box, saved);
  };
  const bindPipeCols = toolbar => {
    const btn = toolbar.querySelector("[data-pipe-cols]");
    const panel = toolbar.querySelector(".pipe-cols-panel");
    if (!btn || !panel) return;
    const close = focusBtn => {
      if (panel.hidden) return;
      panel.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      if (focusBtn) btn.focus();
    };
    const open = () => {
      syncPipeColsPanel(toolbar);
      panel.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      const first = panel.querySelector("[data-pipe-col]:not([disabled])");
      if (first) first.focus();
    };
    btn.addEventListener("click", e => {
      e.stopPropagation();
      if (panel.hidden) open(); else close(true);
    });
    btn.addEventListener("keydown", e => {
      if (e.key === "ArrowDown" && panel.hidden) { e.preventDefault(); open(); }
    });
    panel.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    });
    panel.addEventListener("click", e => e.stopPropagation());
    if (!A._pipeColsDocBound) {
      A._pipeColsDocBound = true;
      document.addEventListener("click", () => {
        $$("[data-pipe-cols][aria-expanded='true']").forEach(b => {
          const wrap = b.closest(".pipe-cols-wrap");
          const p = wrap && wrap.querySelector(".pipe-cols-panel");
          if (p) { p.hidden = true; b.setAttribute("aria-expanded", "false"); }
        });
      });
    }
    panel.addEventListener("change", e => {
      const input = e.target.closest && e.target.closest("[data-pipe-col]");
      if (!input || input.disabled) return;
      const opts = pipeColOptions();
      const cols = opts.filter(o => {
        const el = panel.querySelector(`[data-pipe-col="${o.key}"]`);
        return el && el.checked;
      }).map(o => o.key);
      savePipeCols(cols);
      applyPipeColsAttr(document.querySelector("#pipe-results"), cols);
    });
    const resetBtn = panel.querySelector("[data-pipe-cols-reset]");
    if (resetBtn) resetBtn.addEventListener("click", () => {
      clearPipeCols();
      syncPipeColsPanel(toolbar);
    });
  };

  // Timeline layout: one row per pursuit, soonest due first. The bar runs from the final RFP (or today) to the response
  // date, then a thin line to the expected award.
  const pursuitTimeline = list => {
    const today = A.utc(A.TODAY), DAY = 864e5;
    const dated = list.filter(p => A.isISO(p.due)).sort(A.byDate("due")), undated = list.length - dated.length;
    if (!dated.length) return `<div class="card">${empty("clock", "No due dates to draw", "Add a response due date to a pursuit and it shows up here.")}</div>`;
    const starts = dated.map(p => (A.isISO(p.rfpDate) ? Math.min(A.utc(p.rfpDate), A.utc(p.due)) : Math.min(today, A.utc(p.due))));
    const ends = dated.map(p => Math.max(A.utc(p.due), A.isISO(p.awardDate) ? A.utc(p.awardDate) : 0));
    const min = Math.max(Math.min(today - 14 * DAY, ...starts), today - 60 * DAY), max = Math.max(today + 90 * DAY, ...ends) + 21 * DAY;
    const scale = A.charts.timeScale(min, max);
    const rows = dated.map((p, i) => {
      const due = A.utc(p.due), a = scale.pct(starts[i]), b = scale.pct(due), late = countsDown(p) && due < today;
      const award = A.isISO(p.awardDate) && A.utc(p.awardDate) > due ? scale.pct(A.utc(p.awardDate)) : null;
      const mark = late ? "gt-late" : countsDown(p) ? "is-due" : A.isOpen(p) ? "is-in" : "gt-quiet";
      return {
        labelHtml: `${matchCell(p)}<span class="gt-text"><button type="button" class="gt-link" data-action="open-pursuit" data-id="${esc(p.id)}" title="${esc(p.title)}">${esc(p.title)}</button><span class="gt-sub">${esc([p.stage, p.agency].filter(Boolean).join(" · "))}</span></span>`,
        trackHtml: `<span class="gt-bar gt-thin" data-stage="${esc(p.stage)}" style="${esc(`left:${a}%;width:${Math.max(0.4, b - a)}%`)}"></span>${award === null ? "" : `<span class="gt-wait" style="${esc(`left:${b}%;width:${award - b}%`)}"></span><span class="gt-mark is-award gt-quiet" style="${esc(`left:${award}%`)}" title="${esc(`Expected award ${A.fmtLong(p.awardDate)}`)}"></span>`}<span class="gt-mark ${esc(mark)}" style="${esc(`left:${b}%`)}" title="${esc(`Response due ${A.fmtLong(p.due)}`)}"></span>` +
          `<span class="gt-date ${b > 86 ? "is-before" : "is-after"}" style="${esc(b > 86 ? `right:${Math.round((100 - b) * 100) / 100}%` : `left:${b}%`)}">${esc(`Due ${A.fmtDate(p.due, Math.abs(A.daysFrom(p.due)) < 300 ? { year: undefined } : {})}${late ? `, ${A.plural(-A.daysFrom(p.due), "day")} late` : ""}`)}</span>`
      };
    });
    const has = f => dated.some(f), mark = (cls, text) => `<li><span class="gt-mark ${esc(cls)}" aria-hidden="true"></span>${esc(text)}</li>`;
    const legend = `<ul class="pl-legend" aria-label="What the colors and marks mean">${A.STAGES.filter(s => has(p => p.stage === s)).map(s => `<li><span class="pl-swatch" data-stage="${esc(s)}" aria-hidden="true"></span>${esc(s)}</li>`).join("")}${has(p => countsDown(p) && A.utc(p.due) >= today) ? mark("is-due", "Response due") : ""}${has(p => countsDown(p) && A.utc(p.due) < today) ? mark("gt-late", "Late") : ""}${has(p => A.isOpen(p) && !countsDown(p)) ? mark("is-in", "Response is in") : ""}${has(p => A.isISO(p.awardDate) && p.awardDate > p.due) ? mark("is-award gt-quiet", "Expected award") : ""}<li><span class="pl-today" aria-hidden="true"></span>Today</li></ul>`;
    return `<div class="card rm-timeline-card pl-timeline">${A.charts.timeline({ scale, todayMs: today, label: "Pursuit", caption: "Pursuits by response due date", groups: [{ rows }] })}</div>${legend}${undated ? `<p class="small muted note-gap">${esc(`${A.plural(undated, "pursuit")} with no due date ${undated === 1 ? "is" : "are"} not drawn.`)}</p>` : ""}`;
  };

  A.views.pipeline = {
    title: "Pursuits",
    render(el) {
      const st = S.pipe;
      cfInitFilters("pursuits", st);
      const mode = pipeMode();
      const tabs = { page: "pipeline", label: "Pipeline views", panel: "pipe-results", st, base: { owner: "", role: "", closed: false }, count: s => A.db.pursuits.filter(p => pursuitMatches(p, s)).length,
        presets: [{ key: "all", label: "All open", set: {} }, ...(myOwnerId() ? [{ key: "mine", label: "Mine", set: { owner: myOwnerId() } }] : []),
          { key: "prime", label: "Prime", set: { role: "Prime" } }, { key: "sub", label: "Sub", set: { role: "Sub" } }, { key: "closed", label: "Show closed", set: { closed: true } }] };
      const seg = `<div class="seg pipe-seg" role="group" aria-label="Layout">
              <button type="button" data-pmode="list" aria-pressed="${mode === "list"}">${icon("list")}Table</button>
              <button type="button" data-pmode="board" aria-pressed="${mode === "board"}">${icon("board")}Board</button>
              <button type="button" data-pmode="timeline" aria-pressed="${mode === "timeline"}">${icon("clock")}Timeline</button>
            </div>`;
      const moreN = pipeMoreActiveCount(st);
      el.innerHTML = `
        <div class="page-head"><div><h1>Pursuits</h1><p data-pipe-sum></p></div>
          <div class="actions">
            ${A.db && A.db.clientsEnabled ? `<a class="btn ghost" href="#/clients/report">${icon("doc")}All clients report</a>` : ""}
            ${A.can("export") ? `<button type="button" class="btn ghost" data-action="pipe-export-menu" aria-haspopup="menu" aria-expanded="false">${icon("download")}Export${icon("chevronDown")}</button>` : ""}
            ${A.can("create") ? `<button type="button" class="btn" data-action="new-pursuit">${icon("plus")}New pursuit</button>` : ""}
          </div></div>
        ${readOnlyNote()}
        <div class="pipe-layout${pipeFiltersOpen ? " filters-open" : ""}" data-pipe-layout>
        <div class="pipe-filterbar">
          ${seg}
          <button type="button" class="btn ghost sm pipe-filters-btn" data-pipe-filters aria-expanded="${esc(pipeFiltersOpen)}" aria-controls="pipe-chrome">${icon("filter")}Filters<span class="pipe-more-n pipe-filters-n" hidden></span></button>
          <span class="pipe-filterbar-count small muted" data-pipe-count-sm></span>
        </div>
        <div class="pipe-chrome" id="pipe-chrome" role="group" aria-label="Pipeline views and filters">
        ${indexTabs({ ...tabs, extra: seg })}
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search pursuits" placeholder="Search title, agency, number, vehicle" value="${esc(st.q)}"></div>
          ${A.db && A.db.clientsEnabled ? filterChip("client", "Client", () => [{ value: "__unassigned__", label: "Unassigned" }].concat((A.db.clients || []).map(c => ({ value: String(c.id), label: c.name }))), st.client, "All clients") : ""}
          ${filterChip("owner", "Owner", () => A.ownerOpts(st.owner), st.owner, "All owners")}
          <button type="button" class="btn ghost sm pipe-more-btn" data-pipe-more aria-expanded="false" aria-controls="pipe-more-panel">${icon("filter")}More filters<span class="pipe-more-n"${moreN ? "" : " hidden"}>${esc(String(moreN))}</span></button>
          <div class="pipe-more-panel is-collapsed" id="pipe-more-panel" role="group" aria-label="More filters">
            ${A.db && A.db.clientsEnabled && mode === "board" ? toggleChip("groupByClient", "Group by client", st.groupByClient) : ""}
            ${filterChip("agency", "Agency", A.unique(A.db.pursuits.map(p => p.agency)), st.agency, "All agencies")}
            ${filterChip("role", "Prime or sub", A.ROLES, st.role, "Prime and sub")}
            ${SA() ? filterChip("setAside", "Set-aside", A.SET_ASIDES, st.setAside, "All set-asides") : ""}
            ${toggleChip("closed", "Show closed", st.closed, "(won, lost and no-bid)")}
            ${cfChips("pursuits", st)}
          </div>
          ${mode === "list" ? pipeColsControlHtml() : ""}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          ${A.savedSearchBar ? A.savedSearchBar("pursuits") : ""}
          <span class="result-count" id="pipe-count" aria-live="polite"></span>
        </div>
        </div>
        <p class="board-hint" ${mode === "board" && A.prefs.boardHint !== "done" ? "" : "hidden"}>Drag a card to another column, or use its ${icon("move")} button to pick a stage (works with touch and keyboard).</p>
        <div id="pipe-funnel" class="pipe-funnel-host"></div>
        <div id="pipe-results" role="tabpanel" aria-label="Pursuits"></div>
        </div>`;
      const toolbar = el.querySelector(".toolbar");
      let refresh = () => {};
      const update = () => { this.results(el); refresh(); syncPipeMore(toolbar, st); syncPipeFilters(el, st); };
      const filtersBtn = el.querySelector("[data-pipe-filters]");
      if (filtersBtn) filtersBtn.addEventListener("click", () => {
        pipeFiltersOpen = filtersBtn.getAttribute("aria-expanded") !== "true";
        filtersBtn.setAttribute("aria-expanded", String(pipeFiltersOpen));
        el.querySelector("[data-pipe-layout]").classList.toggle("filters-open", pipeFiltersOpen);
      });
      bindFilters(toolbar, st, update);
      A.ui.bindChips(toolbar);
      refresh = bindIndexTabs(el, toolbar, tabs, update);
      if (A.bindSavedSearchBar) A.bindSavedSearchBar(toolbar, "pursuits");
      const moreBtn = toolbar.querySelector("[data-pipe-more]");
      if (moreBtn) moreBtn.addEventListener("click", () => {
        const open = moreBtn.getAttribute("aria-expanded") !== "true";
        moreBtn.setAttribute("aria-expanded", String(open));
        syncPipeMore(toolbar, st);
      });
      bindPipeCols(toolbar);
      $$(".pipe-seg", el).forEach(s => s.addEventListener("click", e => {
        const b = e.target.closest("[data-pmode]");
        if (!b) return;
        A.prefs.pursuitLayout = b.dataset.pmode; A.savePrefs();
        A.render();
      }));
      update();
      bindRowOpen(el.querySelector("#pipe-results"), "open-pursuit");
      if (A.db && A.db.clientsEnabled && mode === "board" && A.clients && A.clients.fetchMainBoardOrder) {
        A.clients.fetchMainBoardOrder().then(() => { if (el.isConnected && A.route() === "pipeline" && pipeMode() === "board") this.results(el); });
      }
    },
    results(el) {
      const st = S.pipe;
      const box = el.querySelector("#pipe-results");
      const all = A.db.pursuits.filter(p => st.closed || A.isOpen(p));
      const list = A.db.pursuits.filter(p => pursuitMatches(p, st));
      el.querySelector("#pipe-count").textContent = countLabel(list.length, all.length, "pursuit");
      const sum = el.querySelector("[data-pipe-sum]"), worth = list.reduce((n, p) => n + (p.valuation && !p.valuation.placeholder ? Number(p.valuation.value) || 0 : 0), 0);
      if (sum) sum.textContent = `${A.fmtNum(list.length)} ${st.closed ? "shown" : "open"}${worth > 0 ? `, ${A.charts && A.charts.compactMoney ? A.charts.compactMoney(worth) : A.money(worth)}` : ""}`;
      const funnelHost = el.querySelector("#pipe-funnel");
      if (funnelHost) {
        if (!list.length || !A.charts || !A.charts.pipelineFunnel) {
          funnelHost.innerHTML = "";
        } else {
          const fStages = (st.closed ? A.STAGES : A.OPEN).map(name => {
            const matching = list.filter(p => p.stage === name);
            let val = 0, ph = 0;
            for (const p of matching) {
              const v = p.valuation;
              if (v && v.placeholder) ph++;
              else if (v && Number.isFinite(Number(v.value))) val += Number(v.value);
            }
            return { stage: name, open: A.OPEN.includes(name), count: matching.length, value: val, placeholders: ph };
          });
          const otherStages = A.charts.funnelOtherStages ? A.charts.funnelOtherStages(list, A.STAGES, A.CLOSED) : null;
          if (otherStages) fStages.push(otherStages);
          const fKey = A.user && A.user.id != null ? `bd-pipe-funnel:${A.user.id}` : "";
          let fOpen = false;
          try { fOpen = !!fKey && localStorage.getItem(fKey) === "1"; } catch (e) { fOpen = false; }
          // Lane headers already show each stage's count and value, so the plain board leaves the strip out.
          const lanes = pipeMode() === "board" && !(A.db.clientsEnabled && st.groupByClient);
          const openN = fStages.filter(s => s.open).reduce((sum, s) => sum + s.count, 0);
          const openVal = fStages.filter(s => s.open).reduce((sum, s) => sum + s.value, 0);
          const strip = fStages.filter(s => s.open || s.count).map(s => `<li><span class="pipe-strip-k">${esc(s.stage)}</span><span class="pipe-strip-v">${esc(A.fmtNum(s.count))}<small>${esc(s.value > 0 ? A.charts.compactMoney(s.value) : "")}</small></span></li>`).join("");
          funnelHost.innerHTML = `<details class="card pipe-funnel-card${lanes ? " is-plain" : ""}"${fOpen ? " open" : ""}><summary class="pipe-funnel-sum">${lanes ? "" : `<ul class="pipe-strip" aria-label="${esc(`Pursuits by stage: ${A.plural(openN, "open pursuit")}${openVal > 0 ? `, ${A.charts.compactMoney(openVal)}` : ""}`)}">${strip}</ul>`}<span class="pipe-funnel-more">${lanes ? "Stage funnel" : "Funnel"}${icon("chevronDown")}</span></summary><div class="pipe-funnel-body">${A.charts.pipelineFunnel({ title: "Filtered pipeline stage funnel", stages: fStages, compact: true })}</div></details>`;
          const det = funnelHost.querySelector("details");
          if (det && fKey) det.addEventListener("toggle", () => { try { localStorage.setItem(fKey, det.open ? "1" : "0"); } catch (e) { /* private mode */ } });
        }
      }
      if (!A.db.pursuits.length) {
        box.innerHTML = `<div class="card">${empty("board", "No pursuits yet", "Add the first opportunity you are tracking.", A.can("create") ? `<button type="button" class="btn" data-action="new-pursuit">${icon("plus")}New pursuit</button>` : "")}</div>`;
        return;
      }
      if (pipeMode() === "timeline") {
        box.innerHTML = list.length ? pursuitTimeline(list) : `<div class="card">${empty("filter", "No pursuits match", "Try clearing a filter or the search.")}</div>`;
        return;
      }
      if (pipeMode() === "list") {
        if (!list.length) { box.innerHTML = `<div class="card">${empty("filter", "No pursuits match", "Try clearing a filter or the search.")}</div>`; return; }
        const sorted = list.slice().sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || A.byDate("due")(a, b));
        const cellTip = (label, text) => text ? ` title="${esc(`${label}: ${text}`)}"` : "";
        box.innerHTML = `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Pursuits, sorted by due date. Select a title to open the pursuit.</caption><thead><tr><th scope="col">Pursuit</th><th scope="col" class="hide-sm" data-col="agency">Agency</th><th scope="col" data-w="stage">Stage</th><th scope="col" data-w="due">Due</th><th scope="col" class="num" data-w="value">Value</th><th scope="col" class="hide-sm" data-w="role">Role and route</th>${SA() ? `<th scope="col" class="hide-sm" data-col="setAside">Set-aside</th>` : ""}<th scope="col" class="hide-sm" data-w="owner">Owner</th><th scope="col" class="num" data-w="match">Match</th>${cfHeads("pursuits")}</tr></thead><tbody>
          ${sorted.map(p => {
            const roleRoute = `${p.role} · ${p.route}${p.vehicle ? ` · ${p.vehicle}` : ""}`;
            return `<tr class="row-link" data-id="${esc(p.id)}"><td><button type="button" class="title-btn" data-action="open-pursuit" data-id="${esc(p.id)}" title="${esc(p.title)}">${esc(p.title)}</button></td>
            <td class="hide-sm" data-col="agency" data-label="Agency"${cellTip("Agency", p.agency)}>${esc(p.agency)}</td>
            <td data-label="Stage"${hasPhase(p) ? ` title="${esc(`${phaseTitle(p)} (${A.plural(p.phase.days, "day")})`)}"` : ""}>${A.ui.stageDot(p.stage)}</td><td data-label="Due">${dueCell(p)}</td>
            <td class="num" data-label="${esc(VL())}">${p.valuation && !p.valuation.placeholder ? esc(A.money(p.valuation.value)) : `<span class="muted">Not valued</span>`}</td>
            <td class="hide-sm" data-label="Role and route"${cellTip("Role and route", roleRoute)}>${esc(roleRoute)}</td>
            ${SA() ? `<td class="hide-sm" data-col="setAside" data-label="Set-aside"${cellTip("Set-aside", p.setAside)}>${esc(p.setAside)}</td>` : ""}<td class="hide-sm" data-label="Owner"${cellTip("Owner", A.member(p.owner).name)}><span class="cell-owner">${tintedAvatar(A.member(p.owner).name, "xs")}<span>${esc(A.member(p.owner).name)}</span></span></td><td class="num" data-label="Match">${matchCell(p)}</td>${cfCells("pursuits", p)}</tr>`;
          }).join("")}
          </tbody></table></div>`;
        applyPipeColsAttr(box, loadPipeCols());
        return;
      }
      const baseStages = st.closed ? A.STAGES : A.OPEN;
      const extraStages = A.unique(list.map(p => p.stage)).filter(s => !baseStages.includes(s));
      const stages = baseStages.concat(extraStages);
      const filtered = st.q || st.owner || st.agency || st.role || st.setAside || (A.db && A.db.clientsEnabled && st.client) || Object.keys(st).some(k => k.startsWith("cf_") && st[k]);
      if (A.db && A.db.clientsEnabled && st.groupByClient && A.clients && A.clients.renderSwimlanes) {
        box.innerHTML = A.clients.renderSwimlanes(stages, list, filtered, pcard, laneDaysLeft);
        bindDnD(box);
        return;
      }
      const jump = `<div class="board-jump" role="group" aria-label="Go to a stage">${stages.map((s, i) => `<button type="button" data-go-stage="${esc(s)}" aria-pressed="${esc(i === 0)}">${esc(s)} <span class="n">${esc(A.fmtNum(list.filter(p => p.stage === s).length))}</span></button>`).join("")}</div>`;
      box.innerHTML = `${jump}<div class="board-wrap"><div class="board">${stages.map(s => {
        const stageList = list.filter(p => p.stage === s);
        const cards = A.db && A.db.clientsEnabled && A.clients && A.clients.sortMainColumn ? A.clients.sortMainColumn(s, stageList) : stageList.sort(A.byDate("due"));
        const head = { name: s, count: cards.length, due: A.OPEN.includes(s) ? A.ui.dueSoon(cards, laneDaysLeft) : null, value: laneValue(cards) ? A.charts.compactMoney(laneValue(cards)) : "",
          actionHtml: A.can("create") && A.OPEN.includes(s) ? `<button type="button" class="icon-btn sm bare" data-action="new-pursuit" data-stage="${esc(s)}" aria-label="${esc(`New pursuit in ${s}`)}" title="${esc(`New pursuit in ${s}`)}">${icon("plus")}</button>` : "" };
        return `<section class="col lane" data-stage="${esc(s)}" style="--stage:${esc(A.STAGE_COLOR[s])}" aria-label="${esc(A.ui.laneLabel(head))}">
          ${A.ui.laneHead(head)}
          <div class="col-body lane-body">${cards.map(pcard).join("") || `<div class="col-empty">${filtered ? "No matches" : "No pursuits in this stage"}</div>`}</div>
        </section>`;
      }).join("")}</div><p class="board-scroll-hint" hidden>Scroll sideways to see more stages.</p></div>`;
      bindDnD(box);
      bindBoardScroll(box);
    }
  };

  // The stage in view on a phone, kept so a move or a refresh does not jump back to the first one.
  let boardAt = "";
  // Edge fades and a small caption show only while the board has columns off screen.
  function bindBoardScroll(box) {
    const wrap = $(".board-wrap", box), board = $(".board", box), hint = $(".board-scroll-hint", box);
    const sync = () => {
      if (!board.isConnected) return window.removeEventListener("resize", sync);
      const over = board.scrollWidth > board.clientWidth + 1;
      wrap.classList.toggle("can-left", over && board.scrollLeft > 2);
      wrap.classList.toggle("can-right", over && board.scrollLeft + board.clientWidth < board.scrollWidth - 2);
      hint.hidden = !over;
    };
    // On a phone one stage fills the screen, and the buttons above the board go to a stage and mark the one in view.
    const jump = $(".board-jump", box), lanes = $$(".lane", board);
    const mark = () => {
      if (!jump || !jump.offsetParent) return;
      const at = lanes.reduce((a, b) => (Math.abs(b.offsetLeft - board.scrollLeft) < Math.abs(a.offsetLeft - board.scrollLeft) ? b : a));
      if (boardAt === at.dataset.stage && jump.dataset.at === boardAt) return;
      boardAt = jump.dataset.at = at.dataset.stage;
      $$("[data-go-stage]", jump).forEach(b => {
        const on = b.dataset.goStage === boardAt;
        b.setAttribute("aria-pressed", String(on));
        if (on) jump.scrollLeft = b.offsetLeft - 16;
      });
    };
    const go = stage => { const l = lanes.find(x => x.dataset.stage === stage); if (l) board.scrollLeft = l.offsetLeft; };
    if (jump) jump.addEventListener("click", e => { const b = e.target.closest("[data-go-stage]"); if (b) go(b.dataset.goStage); });
    if (jump && jump.offsetParent && boardAt) go(boardAt);
    board.addEventListener("scroll", () => { sync(); mark(); }, { passive: true });
    window.addEventListener("resize", sync);
    sync(); mark();
  }

  function bindDnD(box) {
    if (A.db && A.db.clientsEnabled && A.clients && A.clients.bindMainBoardDnD) {
      return A.clients.bindMainBoardDnD(box, hideBoardHint);
    }
    const cols = $$(".col", box);
    $$(".pcard[draggable]", box).forEach(c => {
      c.addEventListener("dragstart", e => { e.dataTransfer.setData("text/plain", c.dataset.id); e.dataTransfer.effectAllowed = "move"; c.classList.add("dragging"); });
      c.addEventListener("dragend", () => { c.classList.remove("dragging"); cols.forEach(x => x.classList.remove("drop-ok")); });
    });
    cols.forEach(col => {
      col.addEventListener("dragover", e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.classList.add("drop-ok"); });
      col.addEventListener("dragleave", e => { if (!col.contains(e.relatedTarget)) col.classList.remove("drop-ok"); });
      col.addEventListener("drop", e => {
        e.preventDefault();
        col.classList.remove("drop-ok");
        const id = e.dataTransfer.getData("text/plain");
        if (id) Promise.resolve(moveStage(id, col.dataset.stage)).then(out => { if (out) hideBoardHint(); });
      });
    });
  }

  // The board hint is a caption under the view tabs; it is hidden for good after the first successful drag.
  function hideBoardHint() {
    if (A.prefs.boardHint === "done") return;
    A.prefs.boardHint = "done"; A.savePrefs();
    const h = $(".board-hint"); if (h) h.hidden = true;
  }
  function moveStage(id, stage) {
    const p = A.get("pursuit", id);
    if (!p || p.stage === stage) return;
    return save(A.api("PUT", `/api/pursuits/${id}`, { stage }), `Moved "${p.title}" to ${stage}`);
  }

  actions["move-pursuit"] = id => {
    const p = A.get("pursuit", id);
    A.openDialog({
      title: `Move to stage`, className: "modal-sm",
      body: `<p class="muted small dlg-lead">${esc(p.title)}</p><div class="stage-pick">${A.STAGES.map(s => `<button type="button" class="stage-opt" data-stage="${esc(s)}"${s === p.stage ? ' aria-current="true"' : ""}><span class="dot" style="background:${esc(A.STAGE_COLOR[s])}"></span>${esc(s)}</button>`).join("")}</div>`,
      onMount: (dlg, api) => dlg.querySelector(".stage-pick").addEventListener("click", e => {
        const b = e.target.closest("[data-stage]");
        if (!b) return;
        if (b.dataset.stage === p.stage) { api.close(); return; }
        moveStage(id, b.dataset.stage);
      })
    });
  };

  // ---------- "Fill from notice" (new pursuits only): the AI proposes values, the person reviews and saves ----------
  const AI_FILL = () => [["title", "Title"], ["agency", "Agency"], ["solicitation", "Solicitation number"], ["naics", "NAICS"], ["type", "Notice type"], ["setAside", "Set-aside"], ["due", "Response due"], ["notes", "Notes"]]
    .filter(([name]) => name !== "setAside" || SA());
  const aiNoticePanel = (form, state) => {
    const ai = A.db.ai || {};
    if (!A.perms || !A.perms.useAi) return;
    const id = A.uid("ai");
    const panel = document.createElement("section");
    panel.className = "ai-panel";
    panel.setAttribute("aria-label", "Fill from notice");
    const anchor = form.querySelector("fieldset");
    if (!ai.enabled) {
      panel.innerHTML = `<div class="ai-row"><span class="ai-spark" aria-hidden="true">${icon("ai")}</span><div class="ai-copy"><strong class="ai-title">Fill from a notice</strong><span class="small muted">Paste a notice and AI proposes values for this form.</span></div><span class="tag neutral plain" title="AI help is off (no API key set)">AI help is off (no API key set)</span></div>`;
      (anchor && anchor.parentNode ? anchor.parentNode : form).insertBefore(panel, anchor);
      return;
    }
    panel.innerHTML = `<div class="ai-row"><span class="ai-spark" aria-hidden="true">${icon("ai")}</span><div class="ai-copy"><strong class="ai-title">Fill from a notice</strong><span class="small muted">Paste a notice and AI proposes values for this form.</span></div>
      <button type="button" class="btn ghost sm ai-toggle" aria-expanded="false" aria-controls="${esc(id)}-region">Fill from notice</button></div>
      <div class="ai-region" id="${esc(id)}-region" hidden>
        <div class="field full"><label for="${esc(id)}-text" class="lbl">Paste the notice or solicitation text</label>
          <textarea id="${esc(id)}-text" rows="6" aria-describedby="${esc(id)}-hint"></textarea>
          <p class="help" id="${esc(id)}-hint"><span class="ai-count">0</span> characters</p></div>
        <div class="ai-actions"><button type="button" class="btn sm ai-run">Fill form</button><span class="small ai-status" role="status" aria-live="polite" tabindex="-1"></span></div>
        <div class="alert bad ai-error" role="alert" hidden>${icon("x")}<span class="ai-error-text"></span></div>
        <p class="small muted">The pasted text is sent to Anthropic or OpenRouter to read it.</p>
        <p class="small muted">Nothing is saved until you review and save.</p>
      </div>`;
    (anchor && anchor.parentNode ? anchor.parentNode : form).insertBefore(panel, anchor);
    const q = sel => panel.querySelector(sel);
    const toggle = q(".ai-toggle"), region = q(".ai-region"), text = q("textarea"), run = q(".ai-run"), status = q(".ai-status"), err = q(".ai-error"), errText = q(".ai-error-text");
    toggle.addEventListener("click", () => {
      const open = region.hidden;
      region.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open) text.focus();
    });
    text.addEventListener("input", () => { q(".ai-count").textContent = A.fmtNum(text.value.length); });
    // The AI tag and the pale background go away as soon as the person edits that field.
    const clearAi = e => { const t = e.target.closest("[data-field]"); if (!t) return; t.classList.remove("ai-filled"); t.querySelectorAll(".ai-tag").forEach(n => n.remove()); };
    form.addEventListener("input", clearAi);
    form.addEventListener("change", clearAi);
    const fail = msg => { status.textContent = ""; errText.textContent = msg; err.hidden = false; };
    const setField = (name, val) => {
      const el = form.elements[name];
      if (!el || typeof el.value !== "string") return false;
      el.value = val;
      if (el.value !== val) return false;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    };
    const busy = on => {
      run.disabled = on;
      if (on) run.setAttribute("aria-busy", "true"); else run.removeAttribute("aria-busy");
      const old = run.querySelector(".spinner"); if (old) old.remove();
      if (on) { const s = document.createElement("span"); s.className = "spinner"; s.setAttribute("aria-hidden", "true"); run.prepend(s); }
    };
    run.addEventListener("click", async () => {
      if (run.disabled) return;
      err.hidden = true; errText.textContent = "";
      if (text.value.replace(/\s/g, "").length < 20) { fail("Paste the notice text first."); text.focus(); return; }
      busy(true);
      status.textContent = "Reading the notice…";
      try {
        const out = await A.api("POST", "/api/ai/fill-notice", { text: text.value });
        const prop = out.proposal || {}, filled = [];
        for (const [name, label] of AI_FILL()) {
          const val = prop[name];
          if (typeof val !== "string" || !val) continue;
          if (name === "notes" && form.elements.notes && form.elements.notes.value.trim()) continue;
          if (!setField(name, val)) continue;
          const wrap = form.querySelector(`[data-field="${name}"]`), lbl = wrap && wrap.querySelector(".lbl");
          if (lbl) {
            const tag = document.createElement("span"); tag.className = "ai-tag"; tag.title = "Proposed by AI. Check it before you save."; tag.textContent = "AI";
            const hid = document.createElement("span"); hid.className = "sr-only"; hid.textContent = " proposed";
            tag.append(hid); lbl.append(" ", tag);
          }
          if (wrap) wrap.classList.add("ai-filled");
          filled.push([name, label]);
        }
        state.fillId = filled.length ? String(out.fillId || "") : "";
        const labelOf = n => (AI_FILL().find(f => f[0] === n) || [n, n])[1];
        const parts = [`Filled ${A.plural(filled.length, "field")}. Check each one before you save.`];
        if ((out.dropped || []).length) parts.push(`Could not use: ${out.dropped.map(labelOf).join(", ")}.`);
        if (out.truncated) parts.push("The text was long, so only the beginning was read.");
        // Stepped New pursuit (Batch 3): say when some filled fields sit on a later step.
        if (filled.some(([n]) => { const w = form.querySelector(`[data-field="${n}"]`), pane = w && w.closest(".form-step"); return !!(pane && pane.hidden); })) parts.push("Some are on later steps.");
        status.textContent = parts.join(" ");
        const first = filled.length && form.elements[filled[0][0]];
        (first || status).focus();
      } catch (e) {
        fail(e && e.message ? e.message : "AI help could not be used right now.");
      } finally {
        busy(false);
      }
    });
  };


  // ---------- financial fields (pursuit form and the Financial tab's edit dialog) ----------
  const MONEY = /^\$?(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/;
  const PCT = /^\d{1,3}(\.\d{1,2})?%?$/;
  const financialFields = () => [
    { section: "Financial" },
    { name: "contractType", label: "Contract / funding type", type: "select", options: A.CONTRACT_TYPES, help: "IDIQ, GWAC and unfunded efforts always count as a $1 placeholder." },
    { name: "totalValue", label: "Total contract value ($)", max: 20, inputmode: "decimal", placeholder: "12,500,000", help: "Our estimate. Used when we are prime." },
    { name: "ceilingValue", label: "Ceiling ($)", max: 20, inputmode: "decimal", placeholder: "15,000,000", help: "Optional. The most the contract allows, if the solicitation states one." },
    { name: "shareValue", label: "Our work-share value ($)", max: 20, inputmode: "decimal", placeholder: "2,000,000", help: "Used when we are a sub." },
    { name: "targetPct", label: "Target %", max: 10, inputmode: "decimal", placeholder: "10", help: "Target percentage of contract value (0 to 100, default 10%). Target $ is computed automatically." },
    { name: "pwin", label: "Pwin %", max: 10, inputmode: "decimal", placeholder: "Stage default", help: "Probability of win, 0 to 100. Leave empty to use the stage default (Identified 10%, Capture 25%, Proposal 35%, Submitted 40%, Pending Award 50%)." },
    { name: "pgo", label: "pGo %", max: 10, inputmode: "decimal", placeholder: "100", help: "Probability we bid, 0 to 100. Leave empty for 100% (0% when the bid decision is No-bid)." }
  ];
  // The server computes Pwin, pGo, weighted value and the forecast date (src/pipeline.ts); these only label them.
  const pwinText = p => !p.probability ? "" : `${p.probability.pwin}%${p.probability.pwinSource === "stage" ? " (stage default)" : ""}`;
  const pgoText = p => !p.probability ? "" : `${p.probability.pgo}%${p.probability.pgoSource === "default" ? " (default)" : ""}`;
  // When the forecast places a pursuit: its expected award date, or its response due date as a stand-in.
  const forecastText = p => {
    const f = p.forecast || {};
    if (f.basis === "award") return `${A.fmtLong(f.date)} (expected award)`;
    if (f.basis === "due") return `${A.fmtLong(f.date)} (response due, no award date yet)`;
    return "";
  };
  const moneyErrors = x => {
    const errs = Object.fromEntries(["totalValue", "shareValue", "ceilingValue"].filter(k => x[k] && !MONEY.test(x[k].replace(/\s/g, ""))).map(k => [k, "Enter a dollar amount, like 1250000 or 1,250,000.50."]));
    const dollars = v => Number(String(v || "").replace(/[$,\s]/g, ""));
    if (!errs.ceilingValue && !errs.totalValue && x.ceilingValue && x.totalValue && dollars(x.ceilingValue) > 0 && dollars(x.ceilingValue) < dollars(x.totalValue)) errs.ceilingValue = "The ceiling is lower than the estimated total contract value.";
    for (const k of ["targetPct", "pwin", "pgo"]) {
      if (!x[k]) continue;
      const p = String(x[k]).replace(/\s/g, "");
      const n = Number(p.replace(/%$/, ""));
      if (!PCT.test(p) || !Number.isFinite(n) || n < 0 || n > 100) errs[k] = "Enter a percentage from 0 to 100.";
    }
    return errs;
  };

  // ---------- capture fields (pursuit form) ----------
  const PSC_RE = /^[A-Z0-9]{4}$/;
  const splitList = v => String(v || "").split(";").map(t => t.trim()).filter(Boolean);
  const captureErrors = x => {
    const errs = {};
    if (x.psc && !PSC_RE.test(String(x.psc).trim().toUpperCase())) errs.psc = "A PSC is four letters or digits, like D302 or 7030.";
    if (A.isISO(x.popStart) && A.isISO(x.popEnd) && x.popEnd < x.popStart) errs.popEnd = "The period of performance ends before it starts.";
    return errs;
  };

  let nextPursuitDefaults = null;
  const PURSUIT_STEPS = [{ key: "basics", label: "Basics" }, { key: "partners", label: "Partners" }, { key: "money", label: "Money" }, { key: "more", label: "More details" }];
  const pursuitForm = rec => {
    const defaults = nextPursuitDefaults;
    nextPursuitDefaults = null;
    const aiState = { fillId: "" };
    const baseRec = rec ? Object.assign({}, rec) : Object.assign({ stage: "Identified", role: "Prime", route: "Own bid", priority: "Medium", bid: "Pending", owner: A.can("edit", { createdBy: A.user.id }) ? myOwnerId() : "", targetPct: "10", partners: [], contacts: [] }, defaults || {});
    if (A.db && A.db.clientsEnabled) {
      baseRec.client_id = baseRec.client_id != null && baseRec.client_id !== "" ? String(baseRec.client_id) : "";
    }
    baseRec.competitors = Array.isArray(baseRec.competitors) ? baseRec.competitors.join("; ") : String(baseRec.competitors || "");
    const v = Object.assign(baseRec, cfValues("pursuits", rec));
    const stageOptions = rec && rec.stage && !A.STAGES.includes(rec.stage) ? A.STAGES.concat([rec.stage]) : A.STAGES;
    const clientField = A.db && A.db.clientsEnabled ? [{ name: "client_id", label: "Client", type: "select", options: () => (A.db.clients || []).map(c => ({ value: String(c.id), label: c.name })), empty: "Unassigned" }] : [];
    let fields;
    // FOR-28 P6: Title, Client, Stage, Owner, Due first (required Title stays visible); everything else in collapsed groups.
    const basics = [
      { section: "Basics", step: "basics" },
      { name: "title", label: "Title", required: true, max: 200, full: true },
      ...clientField,
      { name: "stage", label: "Stage", type: "select", options: stageOptions },
      { name: "owner", label: "Owner", type: "select", options: () => A.ownerOpts(baseRec.owner), empty: "Unassigned" },
      { name: "due", label: "Response due", type: "date" },
      { name: "awardDate", label: "Expected award", type: "date", help: "Optional. When you expect the award. Forecasts use it; without it they use the response due date." }
    ];
    fields = (basics.concat([
        { section: "Opportunity details", collapsible: true, collapsed: true, step: "more" },
        { name: "agency", label: "Agency", max: 160, list: () => A.unique(A.db.pursuits.map(p => p.agency)) },
        { name: "solicitation", label: "Solicitation number", max: 60 },
        { name: "naics", label: "NAICS", max: 6, inputmode: "numeric", placeholder: "541512" },
        { name: "type", label: "Notice type", type: "select", options: A.SOL_TYPES, empty: "Choose" },
        { name: "setAside", label: "Set-aside", type: "select", options: A.SET_ASIDES, empty: "Choose" },
        { name: "qaCutoff", label: "Q&A cutoff", type: "date", help: "Optional. Questions-and-answers deadline for the solicitation." },
        { name: "sharepoint", label: "SharePoint folder link", type: "url", max: 2000, full: true, placeholder: "https://", help: "Paste the folder's https:// link. Opportunity documents stay in SharePoint." },
        { section: "Capture details", collapsible: true, collapsed: true, step: "more" },
        { name: "office", label: "Office or sub-agency", max: 160, list: () => A.unique(A.db.pursuits.map(p => p.office)) },
        { name: "psc", label: "PSC", max: 4, placeholder: "D302", help: "Product Service Code: four letters or digits." },
        { name: "placeOfPerformance", label: "Place of performance", max: 200, placeholder: "Washington, DC" },
        { name: "popStart", label: "Performance starts", type: "date" },
        { name: "popEnd", label: "Performance ends", type: "date" },
        { name: "recompete", label: "New work or recompete", type: "select", options: ["New work", "Recompete"], empty: "Not known" },
        { name: "incumbent", label: "Incumbent", max: 160 },
        { name: "incumbentContract", label: "Contract being recompeted", max: 60, placeholder: "Contract number", showIf: x => x.recompete === "Recompete" },
        { name: "competitors", label: "Competitors", full: true, help: "Companies you expect to bid. Separate with semicolons." },
        { name: "rfiDate", label: "RFI or sources sought", type: "date" },
        { name: "draftRfpDate", label: "Draft RFP", type: "date" },
        { name: "rfpDate", label: "Final RFP", type: "date" },
        { section: "Partners and contacts", collapsible: true, collapsed: true, step: "partners" },
        { name: "role", label: "Our role", type: "select", options: A.ROLES },
        { name: "route", label: "Route to market", type: "select", options: A.ROUTES },
        { name: "vehicle", label: "Contract vehicle", max: 160 },
        { name: "prime", label: "Prime partner", type: "select", options: partnerOpts, empty: "None", showIf: x => x.role === "Sub" },
        { name: "partners", label: "Teaming partners", type: "checks", options: partnerOpts, full: true, emptyText: "No partners yet." },
        { name: "contacts", label: "Contacts", type: "checks", options: contactOpts, full: true, emptyText: "No contacts yet." },
        { section: "Status details", collapsible: true, collapsed: true, step: "more" },
        { name: "priority", label: "Priority", type: "select", options: A.PRIORITIES },
        { name: "bid", label: "Bid decision", type: "select", options: A.BIDS },
        { name: "bidReason", label: "No-bid reason", type: "textarea", max: 1000, full: true, showIf: x => x.bid === "No-bid" },
        { name: "notes", label: "Notes", type: "textarea", max: 4000, full: true }
      ], financialFields().map((f, i) => i === 0 ? Object.assign({}, f, { collapsible: true, collapsed: true, step: "money" }) : f), cfFormFields("pursuits"))).filter(f => f.name !== "setAside" || SA());
    A.formDialog({
      title: rec ? "Edit pursuit" : "New pursuit", submitLabel: rec ? "Save changes" : "Add pursuit", values: v,
      fields,
      // Batch 3: New pursuit is a short stepped flow (custom fields and anything without a step land on More details). Edit pursuit stays one form with collapsed groups.
      steps: rec ? undefined : PURSUIT_STEPS,
      validate: x => {
        const errs = Object.assign({}, x.naics && !/^\d{6}$/.test(x.naics) ? { naics: "NAICS codes are six digits." } : {},
          x.sharepoint && !A.isHttpUrl(x.sharepoint) ? { sharepoint: "Use a full link that starts with https:// or http://." } : {}, moneyErrors(x), captureErrors(x));
        return errs;
      },
      afterMount: rec ? undefined : (dlg, form) => aiNoticePanel(form, aiState),
      onSubmit: x => {
        cfCollect("pursuits", x);
        x.competitors = splitList(x.competitors);
        if (x.psc) x.psc = String(x.psc).trim().toUpperCase();
        if (x.recompete !== "Recompete") x.incumbentContract = "";
        if (x.role !== "Sub") x.prime = "";
        if (!rec && aiState.fillId) x.aiFillId = aiState.fillId;
        if (A.db && A.db.clientsEnabled) x.client_id = x.client_id ? Number(x.client_id) : null;
        save(rec ? A.api("PUT", `/api/pursuits/${rec.id}`, x) : A.api("POST", "/api/pursuits", x), rec ? "Pursuit saved" : `Added ${x.title}`);
        return false;
      }
    });
  };
  A.openPursuitForm = (rec, defaults) => { nextPursuitDefaults = defaults || null; pursuitForm(rec); };
  const pipeExportRows = () => {
    const list = A.db.pursuits.filter(p => pursuitMatches(p, S.pipe));
    return list.map(p => ({
      title: p.title, agency: p.agency, stage: p.stage, role: p.role, due: p.due || "",
      value: p.valuation ? p.valuation.value : 0, placeholder: !!(p.valuation && p.valuation.placeholder),
      targetPct: p.targetPct != null && p.targetPct !== "" ? p.targetPct : "10",
      targetDollars: p.targetDollars != null ? p.targetDollars : 0,
      owner: A.member(p.owner).name || ""
    }));
  };
  actions["export-pipe-xlsx"] = () => {
    if (!A.can("export") || !A.exportWriters) return;
    const rows = pipeExportRows();
    const buf = A.exportWriters.buildPipelineXlsx(rows, A.STAGES);
    A.exportWriters.downloadBytes(buf, `phasewick-pipeline-${A.TODAY}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  };
  actions["export-pipe-pdf"] = () => {
    if (!A.can("export") || !A.exportWriters) return;
    const rows = pipeExportRows();
    const buf = A.exportWriters.buildPipelinePdf(rows, A.STAGES, { title: `${APP_NAME} pipeline report`, date: A.TODAY });
    A.exportWriters.downloadBytes(buf, `phasewick-pipeline-${A.TODAY}.pdf`, "application/pdf");
  };
  // FOR-28 P3: one Export menu (CSV / Excel / PDF, plus archived CSV when available); New pursuit stays primary.
  actions["pipe-export-menu"] = (_id, btn) => {
    if (!A.can("export") || !btn || !A.ui.menu) return;
    const items = [
      { label: "Export CSV", icon: "download", onSelect: () => { const a = document.createElement("a"); a.href = "/api/export/pursuits.csv"; a.download = ""; a.click(); } },
      { label: "Export Excel", icon: "download", onSelect: () => actions["export-pipe-xlsx"]() },
      { label: "Export PDF", icon: "print", onSelect: () => actions["export-pipe-pdf"]() }
    ];
    if (A.can("manageSchema") && (A.db.customFields || []).some(d => d.entity === "pursuits" && d.archivedAt)) {
      items.push({ label: "Export with archived fields", icon: "download", onSelect: () => { const a = document.createElement("a"); a.href = "/api/export/pursuits.csv?archived=1"; a.download = ""; a.click(); } });
    }
    A.ui.menu(btn, items);
  };
  actions["new-pursuit"] = (_id, el) => A.openPursuitForm(null, el && el.dataset && el.dataset.stage ? { stage: el.dataset.stage } : null);
  actions["edit-pursuit"] = id => pursuitForm(A.get("pursuit", id));
  actions["delete-pursuit"] = id => {
    const p = A.get("pursuit", id);
    A.confirm({ title: "Delete pursuit?", message: `Delete <strong>${esc(p.title)}</strong>? This is recorded in the activity log. You can undo for a few seconds.`,
      onConfirm: () => deleteLater({ kind: "pursuit", id, url: `/api/pursuits/${id}`, label: `Pursuit "${p.title}"`, then: () => leaveRecord("pursuit", id, "pipeline") }) });
  };
  // The AI suggestion sits beside the official match score; it is stored separately and never changes it.
  // FOR-28 P7: Suggest / Ask AI / AI suggestion entry points live in one "AI" menu on the record actions row.
  const aiOn = () => !!(A.db.ai && A.db.ai.enabled);
  const canAiScore = () => aiOn() && !!A.db.ai.canUse && (A.user.role === "Admin" || A.user.role === "Editor");
  const aiSuggestion = p => {
    const s = p.aiSuggestion, can = canAiScore();
    const off = aiOn() ? "" : `<p class="small muted ai-note">AI suggestions are off.</p>`;
    const sends = can ? `<p class="small muted ai-note">${esc("Suggest sends this pursuit's details, its notes and its match score to Anthropic or OpenRouter.")}</p>` : "";
    if (!s) {
      const msg = can ? "No AI suggestion yet. Use the AI menu to ask for a second opinion on fit." : aiOn() ? "No AI suggestion yet. Admins and Editors can ask for one." : "AI suggestions are off.";
      return `<div class="why ai-sugg"><div class="why-head"><p class="grow small muted">${esc(msg)}</p></div>${sends}</div>`;
    }
    const band = A.scoreBand(Number(s.score) || 0);
    const aiRing = A.charts && A.charts.scoreRing
      ? A.charts.scoreRing({ score: Number(s.score) || 0, max: 100, size: 68, stroke: 6, tone: "ai" })
      : "";
    return `<div class="why ai-sugg">
      <div class="why-head"><div class="why-total ${esc(band.cls)}${aiRing ? " why-ring" : ""}" aria-hidden="true">${aiRing}<span class="why-ring-val"><b>${esc(s.score)}</b><small>of 100</small></span></div>
        <div class="grow"><strong>${esc(band.label)} fit, suggested by AI<span class="sr-only">, AI suggested score ${esc(s.score)} out of 100</span></strong>
          <p class="small muted">Suggested ${esc(fmtStamp(s.createdAt))}</p></div>
        ${s.stale ? '<span class="badge b-amber">Stale</span>' : ""}</div>
      <p class="ai-reason">${esc(s.reason)}</p>
      ${s.stale ? `<p class="callout small">${icon("clock")}<span>The pursuit changed after this suggestion.</span></p>` : ""}
      <p class="small muted ai-note">A second opinion from AI. The official match score above is not changed.</p>${sends}${off}</div>`;
  };
  // Record-page AI menu (P7) or a legacy Suggest control: updates the AI suggestion host on the page.
  actions["ai-score"] = async (id, btn) => {
    const inHost = btn && btn.closest && btn.closest(".ai-sugg-host");
    const host = inHost || $$(".ai-sugg-host").find(h => h.dataset.id === id);
    if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); }
    if (inHost) btn.innerHTML = `${icon("clock")}Asking AI…`;
    try {
      const s = await A.api("POST", `/api/pursuits/${encodeURIComponent(id)}/ai-score`);
      const p = A.get("pursuit", id);
      if (p) p.aiSuggestion = s;
      if (p && host && host.isConnected) host.innerHTML = aiSuggestion(p);
      if (btn && btn.isConnected && !inHost) btn.focus();
      const msg = `AI suggests ${s.score} of 100. The official score is unchanged.`;
      A.toast(msg); A.announce(msg);
    } catch (err) {
      A.toast(errorText(err));
      if (btn && btn.isConnected && inHost) {
        const p = A.get("pursuit", id);
        btn.innerHTML = `${icon("star")}${p && p.aiSuggestion ? "Refresh" : "Suggest"}`;
      }
    }
    if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute("aria-busy"); }
  };
  actions["pursuit-ai-menu"] = (id, btn) => {
    if (!btn || !A.ui.menu) return;
    const p = A.get("pursuit", id);
    const items = [];
    if (canAiScore()) {
      items.push({
        label: p && p.aiSuggestion ? "Refresh AI suggestion" : "AI suggestion",
        icon: "star",
        onSelect: () => actions["ai-score"](id, btn)
      });
    }
    if (items.length) A.ui.menu(btn, items);
  };

  // ================= financial (Work > Financial) =================
  // One row per pursuit, linked to its record. The value comes from the server's rule (valuation() in src/pipeline.ts); values are
  // entered by hand here or on the pursuit form. Unvalued (no value / IDIQ / GWAC / unfunded) is labelled as such, never as revenue.
  const unvaluedWord = () => "Not valued";
  const FIN_RULE = () => `Prime efforts use the total contract value; sub efforts use our work-share value. A pursuit with no value, or marked IDIQ, GWAC or unfunded, counts as ${unvaluedWord()}, which comes before any ceiling or prime/sub value and is not expected revenue. Target $ is Value used × Target %. Weighted is Value used × Pwin × pGo; an empty Pwin uses the stage default and an empty pGo counts as 100% (0% for a no-bid). Periods follow the expected award date, or the response due date when no award date is set.`;
  const FIN_PERIODS = [["fy", "Fiscal year"], ["year", "Calendar year"], ["quarter", "Quarter"], ["month", "Month"]];
  const finTileMoney = n => {
    const full = A.money(n);
    const short = (A.charts && A.charts.compactMoney) ? A.charts.compactMoney(n) : full;
    return { full, short: short === full ? full : short };
  };
  const finClientOn = () => !!(A.db && A.db.financialsByClient);
  const finClientLabel = cid => {
    if (!cid) return "";
    if (cid === "unassigned") return "Unassigned";
    const found = (A.db && Array.isArray(A.db.clients) ? A.db.clients : []).find(c => String(c.id) === String(cid));
    return found ? found.name : "";
  };
  const readFinHashClient = () => {
    const h = String(location.hash || "");
    const qi = h.indexOf("?");
    if (qi < 0) return null;
    const raw = new URLSearchParams(h.slice(qi + 1)).get("clientId");
    if (raw == null) return null;
    const v = raw.trim();
    if (!v) return "";
    if (v.toLowerCase() === "unassigned") return "unassigned";
    const found = (A.db && Array.isArray(A.db.clients) ? A.db.clients : []).find(c => String(c.id) === v);
    return found ? String(found.id) : "";
  };
  const writeFinHashClient = cid => {
    const next = cid ? `#/financial?clientId=${encodeURIComponent(cid)}` : "#/financial";
    if (location.hash !== next && typeof history !== "undefined" && history.replaceState) {
      history.replaceState(null, "", next);
    }
  };
  const finMatches = (p, st) => (st.closed || A.isOpen(p))
    && (!st.role || p.role === st.role)
    && (!finClientOn() || !st.clientId || (st.clientId === "unassigned" ? p.client_id == null : String(p.client_id) === String(st.clientId)))
    && A.matches(st.q, p.title, p.agency, p.solicitation, p.vehicle);
  const moneyCell = v => (v ? esc(A.money(v)) : '<span class="muted">Not set</span>');
  const finTab = () => { const h = String(location.hash || ""), i = h.indexOf("?"); return i < 0 ? "" : new URLSearchParams(h.slice(i + 1)).get("tab") || ""; };
  A.views.financial = {
    title: "Financials",
    render(el) {
      const st = S.financial;
      const byClient = finClientOn();
      if (byClient) {
        const hc = readFinHashClient();
        if (hc !== null) st.clientId = hc;
        else if (st.clientId && st.clientId !== "unassigned" && !finClientLabel(st.clientId)) st.clientId = "";
      }
      const selectedLabel = byClient && st.clientId ? finClientLabel(st.clientId) : "";
      // Contracts is the second tab of this page: #/financial?tab=contracts.
      const onContracts = !!A.contractsPage && finTab() === "contracts";
      const tabsHtml = A.contractsPage ? `<div class="tabs-row">${A.ui.tabs({ id: "fin-tabs", label: "Financials", selected: onContracts ? "contracts" : "forecast", panel: "fin-panel",
        tabs: [{ key: "forecast", label: "Forecast" }, { key: "contracts", label: "Contracts", count: ((A.db && A.db.contracts) || []).length }] })}</div>` : "";
      const bindFinTabs = () => {
        const list = $("#fin-tabs", el);
        if (list) A.ui.bindTabs(list, key => {
          history.replaceState(null, "", key === "contracts" ? "#/financial?tab=contracts" : st.clientId ? `#/financial?clientId=${encodeURIComponent(st.clientId)}` : "#/financial");
          this.render(el);
          const tab = $(`#fin-tabs-${key}`, el);
          if (tab) tab.focus();
        });
      };
      if (onContracts) {
        el.innerHTML = `<div class="page-head"><div><h1 id="fin-heading">Financials</h1><p>Contracts, their task orders and when each period ends</p></div></div>
          ${readOnlyNote()}${tabsHtml}<div id="fin-panel" role="tabpanel" aria-labelledby="fin-tabs-contracts">${A.contractsPage()}</div>`;
        bindFinTabs();
        return;
      }
      const headingText = selectedLabel ? `Financials · ${selectedLabel}` : "Financials";
      const periodSeg = `<div class="seg" role="group" aria-label="Breakdown period">${FIN_PERIODS.map(([k, lbl]) => `<button type="button" data-fperiod="${esc(k)}" aria-pressed="${esc(st.period === k)}">${esc(lbl)}</button>`).join("")}</div>`;
      const clientCtl = byClient ? `<div class="fin-head-controls"><label class="fin-client-ctl"><span class="sr-only">Client</span><select id="fin-client-select" aria-label="Client"><option value="">All clients</option>${(A.db.clients || []).map(c => `<option value="${esc(c.id)}"${String(st.clientId) === String(c.id) ? " selected" : ""}>${esc(c.name)}</option>`).join("")}<option value="unassigned"${st.clientId === "unassigned" ? " selected" : ""}>Unassigned</option></select></label>${periodSeg}</div>` : periodSeg;
      el.innerHTML = `
        <div class="page-head"><div><h1 id="fin-heading">${esc(headingText)}</h1><p>Total contract value and weighted forecast</p></div></div>
        ${readOnlyNote()}${tabsHtml}<div id="fin-panel"${tabsHtml ? ' role="tabpanel" aria-labelledby="fin-tabs-forecast"' : ""}>
        <div class="tiles fin-tiles" id="fin-tiles"></div>
        <dl class="fin-split" id="fin-split"></dl>
        <details class="fin-how"><summary class="fin-how-sum">How these numbers work</summary><p class="small muted fin-note">${esc(FIN_RULE())}</p></details>
        <section class="card fin-breakdown" aria-labelledby="fin-brk-h">
          <header class="card-head"><div><h2 class="card-title" id="fin-brk-h">Value by period</h2><span class="sub">Federal fiscal year, Oct 1 to Sep 30, by expected award date</span></div>
            ${clientCtl}</header>
          <div id="fin-breakdown-body">${A.ui && A.ui.skeleton ? A.ui.skeleton("chart", { label: "Loading financial breakdown…" }) : '<p class="muted small">Loading breakdown…</p>'}</div>
        </section>
        ${byClient ? '<div id="fin-by-client"></div>' : ""}
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search financial rows" placeholder="Search title, agency, number, vehicle" value="${esc(st.q)}"></div>
          ${filterChip("role", "Prime or sub", A.ROLES, st.role, "Prime and sub")}
          ${toggleChip("closed", "Include closed", st.closed, "(won, lost and no-bid)")}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="fin-count" aria-live="polite"></span>
        </div>
        <div id="fin-results"></div></div>`;
      bindFinTabs();
      const toolbar = el.querySelector(".toolbar");
      const refreshAll = () => { this.results(el); this.loadBreakdown(el); if (byClient) this.loadByClient(el); };
      bindFilters(toolbar, st, refreshAll, { q: "", role: "", closed: false, period: st.period, clientId: st.clientId });
      A.ui.bindChips(toolbar);
      el.querySelector(".fin-breakdown .seg").addEventListener("click", e => {
        const b = e.target.closest("[data-fperiod]");
        if (!b) return;
        st.period = b.dataset.fperiod;
        $$("[data-fperiod]", el).forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        this.loadBreakdown(el);
        if (byClient) this.loadByClient(el);
      });
      if (byClient) {
        const applyClient = cid => {
          st.clientId = cid || "";
          const sel = $("#fin-client-select", el);
          if (sel) sel.value = st.clientId;
          const h1 = $("#fin-heading", el);
          const lbl = st.clientId ? finClientLabel(st.clientId) : "";
          if (h1) h1.textContent = lbl ? `Financials · ${lbl}` : "Financials";
          writeFinHashClient(st.clientId);
          refreshAll();
        };
        const sel = $("#fin-client-select", el);
        if (sel) sel.addEventListener("change", () => applyClient(sel.value));
        const byClientHost = $("#fin-by-client", el);
        if (byClientHost) {
          byClientHost.addEventListener("click", e => {
            const btn = e.target.closest("[data-fin-client]");
            if (!btn) return;
            applyClient(btn.dataset.finClient || "");
          });
        }
      }
      refreshAll();
    },
    async loadBreakdown(el) {
      const box = $("#fin-breakdown-body", el);
      if (!box) return;
      const st = S.financial;
      const cidParam = finClientOn() && st.clientId ? `&clientId=${encodeURIComponent(st.clientId)}` : "";
      let data;
      try { data = await A.api("GET", `/api/financials?period=${encodeURIComponent(st.period || "fy")}${st.closed ? "&closed=1" : ""}${cidParam}`); }
      catch (err) { if (box.isConnected) box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      if (!box.isConnected) return;
      const buckets = Array.isArray(data.buckets) ? data.buckets : [];
      if (!buckets.length) { box.innerHTML = `<p class="muted small">No pursuits in this view yet.</p>`; return; }
      const top = Math.max(0, ...buckets.map(b => Number(b.tcv) || 0));
      // The bar repeats the value column as a picture, so screen readers skip it.
      const bar = b => `<td class="fin-bar-cell" aria-hidden="true"><span class="fin-bar"><span style="width:${esc(top ? Math.round(((Number(b.tcv) || 0) / top) * 1000) / 10 : 0)}%"></span></span></td>`;
      const tot = data.totals || { count: 0, tcv: 0, targetDollars: 0, weighted: 0, placeholders: 0, dueFallbacks: 0 };
      // Pursuits with no expected award date are placed by their response due date; say so, so nobody reads them as award quarters.
      const fallbackNote = tot.dueFallbacks ? `<p class="small muted fin-fallback-note">${esc(`${A.plural(tot.dueFallbacks, "pursuit")} ${tot.dueFallbacks === 1 ? "has" : "have"} no expected award date yet, so ${tot.dueFallbacks === 1 ? "it is" : "they are"} placed by response due date (marked *).`)}</p>` : "";
      const star = b => (b.dueFallbacks ? `<span title="${esc(`${A.plural(b.dueFallbacks, "pursuit")} placed by response due date`)}"> *</span>` : "");
      box.innerHTML = `<div class="table-wrap fin-brk-wrap"><table class="fin-brk-table fin-bars"><caption class="sr-only">${esc(VL())}, Target and weighted dollars by period</caption><thead><tr><th scope="col">Period</th><td class="fin-bar-cell" aria-hidden="true"></td><th scope="col" class="num">Pursuits</th><th scope="col" class="num">${esc(VL())}</th><th scope="col" class="num">Target $</th><th scope="col" class="num">Weighted</th><th scope="col" class="num hide-sm">Not valued</th><th scope="col" class="num hide-sm">By due date</th></tr></thead><tbody>` +
        buckets.map(b => `<tr><th scope="row">${esc(b.label)}${star(b)}</th>${bar(b)}<td class="num">${esc(A.fmtNum(b.count))}</td><td class="num">${esc(A.fmtMoney(b.tcv))}</td><td class="num">${esc(A.fmtMoney(b.targetDollars))}</td><td class="num">${esc(A.fmtMoney(b.weighted || 0))}</td><td class="num hide-sm">${esc(A.fmtNum(b.placeholders))}</td><td class="num hide-sm">${esc(A.fmtNum(b.dueFallbacks || 0))}</td></tr>`).join("") +
        `</tbody><tfoot><tr class="fin-tot-row"><th scope="row">Total</th><td class="fin-bar-cell" aria-hidden="true"></td><td class="num">${esc(A.fmtNum(tot.count))}</td><td class="num">${esc(A.fmtMoney(tot.tcv))}</td><td class="num">${esc(A.fmtMoney(tot.targetDollars))}</td><td class="num">${esc(A.fmtMoney(tot.weighted || 0))}</td><td class="num hide-sm">${esc(A.fmtNum(tot.placeholders))}</td><td class="num hide-sm">${esc(A.fmtNum(tot.dueFallbacks || 0))}</td></tr></tfoot></table></div>${fallbackNote}`;
    },
    async loadByClient(el) {
      const host = $("#fin-by-client", el);
      if (!host) return;
      const st = S.financial;
      if (!finClientOn() || st.clientId) { host.innerHTML = ""; return; }
      let data;
      try { data = await A.api("GET", `/api/financials/by-client?period=${encodeURIComponent(st.period || "fy")}${st.closed ? "&closed=1" : ""}`); }
      catch (err) { if (host.isConnected) host.innerHTML = `<section class="card fin-by-client"><p class="small err-text">${esc(err.message)}</p></section>`; return; }
      if (!host.isConnected || st.clientId) return;
      const rows = Array.isArray(data && data.clients) ? data.clients : [];
      if (!rows.length) { host.innerHTML = ""; return; }
      const sumOf = k => Math.round(rows.reduce((n, r) => n + (Number(r[k]) || 0), 0) * 100) / 100;
      // A client whose pursuits all have no counted value reads "Not valued", not $0.
      const dollars = (r, n) => (r.count && r.placeholders === r.count ? "" : esc(A.fmtMoney(n || 0)));
      host.innerHTML = `<section class="card fin-by-client" aria-labelledby="fin-by-client-h">
        <header class="card-head"><div><h2 class="card-title" id="fin-by-client-h">Financials by client</h2></div></header>
        <div class="table-wrap"><table class="fin-brk-table"><caption class="sr-only">${esc(VL())} and Target dollars by client</caption><thead><tr><th scope="col">Client</th><th scope="col" class="num">Pursuits</th><th scope="col" class="num">${esc(VL())}</th><th scope="col" class="num">Target $</th><th scope="col" class="num">Weighted</th></tr></thead><tbody>` +
        rows.map(r => {
          const cid = r.clientId == null ? "unassigned" : String(r.clientId);
          return `<tr><th scope="row"><button type="button" class="link-btn" data-fin-client="${esc(cid)}">${esc(r.clientName)}</button></th><td class="num">${esc(A.fmtNum(r.count))}</td><td class="num">${dollars(r, r.tcv) || `<span class="muted">${esc(unvaluedWord())}</span>`}</td><td class="num">${dollars(r, r.targetDollars)}</td><td class="num">${dollars(r, r.weighted)}</td></tr>`;
        }).join("") +
        `</tbody><tfoot><tr class="fin-tot-row"><th scope="row">Total</th><td class="num">${esc(A.fmtNum(sumOf("count")))}</td><td class="num">${esc(A.fmtMoney(sumOf("tcv")))}</td><td class="num">${esc(A.fmtMoney(sumOf("targetDollars")))}</td><td class="num">${esc(A.fmtMoney(sumOf("weighted")))}</td></tr></tfoot></table></div></section>`;
    },
    results(el) {
      const st = S.financial;
      const all = A.db.pursuits.filter(p => (st.closed || A.isOpen(p)) && (!finClientOn() || !st.clientId || (st.clientId === "unassigned" ? p.client_id == null : String(p.client_id) === String(st.clientId))));
      const list = A.db.pursuits.filter(p => finMatches(p, st)).sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || (b.valuation.value - a.valuation.value) || a.title.localeCompare(b.title));
      const valued = list.filter(p => !p.valuation.placeholder), held = list.length - valued.length;
      const sum = rows => rows.reduce((n, p) => n + p.valuation.value, 0);
      const sumTarget = rows => rows.reduce((n, p) => n + (Number(p.targetDollars) || 0), 0);
      el.querySelector("#fin-count").textContent = countLabel(list.length, all.length, "pursuit");
      // Won pursuits count here whether or not closed ones are listed below.
      const won = A.db.pursuits.filter(p => p.stage === "Won" && finMatches(p, Object.assign({}, st, { closed: true }))), wonValued = won.filter(p => !p.valuation.placeholder);
      const total = sum(valued), target = Math.round(sumTarget(valued) * 100) / 100;
      // The full amount shows where it fits; a narrow card shows the short one. The full value is always on title and aria-label.
      el.querySelector("#fin-tiles").innerHTML = [
        { label: `Total pipeline ${VL()}`, money: finTileMoney(total), hint: `${A.fmtNum(valued.length)} of ${A.plural(list.length, "pursuit")} valued` },
        { label: "Weighted forecast", money: finTileMoney(Math.round(valued.reduce((n, p) => n + (Number(p.weightedValue) || 0), 0) * 100) / 100), hint: `${VL()} × Pwin × pGo` },
        { label: "Awarded value", money: finTileMoney(sum(wonValued)), hint: won.length ? `${A.fmtNum(wonValued.length)} of ${A.plural(won.length, "won pursuit")} valued` : "No won pursuits" },
        { label: "Target $ total", money: finTileMoney(target), hint: total ? `${A.fmtNum(Math.round((target / total) * 1000) / 10)}% of ${VL()}, from each Target %` : `${VL()} × Target %` }
      ].map(t => {
        if (t.money) {
          return `<div class="tile"><div class="label">${esc(t.label)}</div><div class="value" title="${esc(t.money.full)}" aria-label="${esc(`${t.label}: ${t.money.full}`)}"><span class="fin-full">${esc(t.money.full)}</span><span class="fin-short">${esc(t.money.short)}</span></div><div class="hint">${esc(t.hint)}</div></div>`;
        }
        return "";
      }).join("");
      el.querySelector("#fin-split").innerHTML = [["As prime", A.money(sum(valued.filter(p => p.role === "Prime"))), "total contract value"], ["As sub", A.money(sum(valued.filter(p => p.role === "Sub"))), "our work-share value"], ["Not valued", A.fmtNum(held), "no value, IDIQ, GWAC or unfunded"]]
        .map(([k, v, note]) => `<div><dt>${esc(k)}</dt><dd><strong>${esc(v)}</strong> <span class="muted">${esc(note)}</span></dd></div>`).join("");
      const box = el.querySelector("#fin-results");
      if (!list.length) { box.innerHTML = `<div class="card">${A.db.pursuits.length ? empty("filter", "No pursuits match", "Try clearing a filter or the search.") : empty("chart", "No pursuits yet", "Add a pursuit to give it a value.")}</div>`; return; }
      box.innerHTML = `<div class="table-wrap table-card"><table class="fin-table"><caption class="sr-only">Pursuit values, open pursuits first, highest value first. Select a title to open the pursuit.</caption><thead><tr><th scope="col">Pursuit</th><th scope="col" class="hide-sm">Stage</th><th scope="col">Role</th><th scope="col" class="hide-sm">Contract type</th><th scope="col" class="num hide-sm">Total contract value</th><th scope="col" class="num hide-sm">Our work share</th><th scope="col" class="num">Value used</th><th scope="col" class="num hide-sm">Target %</th><th scope="col" class="num">Target $</th><th scope="col" class="num hide-sm">Pwin</th><th scope="col" class="num">Weighted</th><th scope="col" class="hide-sm">Forecast date</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
        ${list.map(p => `<tr${A.isOpen(p) ? "" : ' class="closed"'} data-id="${esc(p.id)}"><td><a class="rec-link" href="${esc(recordHref("pursuit", p.id))}">${esc(p.title)}</a><div class="line2">${esc(p.agency)}</div></td>
          <td class="hide-sm">${A.ui.stageDot(p.stage)}</td><td>${esc(p.role)}</td><td class="hide-sm">${esc(p.contractType || "Standard")}</td>
          <td class="num hide-sm">${moneyCell(p.totalValue)}</td><td class="num hide-sm">${moneyCell(p.shareValue)}</td>
          <td class="num"><span class="fin-used" title="${esc(p.valuation.reason)}">${p.valuation.placeholder ? `<span class="muted">${esc(unvaluedWord())}</span>` : `<strong>${esc(A.money(p.valuation.value))}</strong>`}</span></td>
          <td class="num hide-sm">${esc(`${p.targetPct || "10"}%`)}</td>
          <td class="num">${p.valuation.placeholder ? '<span class="muted">—</span>' : esc(A.fmtMoney(p.targetDollars || 0))}</td>
          <td class="num hide-sm"${p.probability && p.probability.pwinSource === "stage" ? ' title="Stage default"' : ""}>${p.probability ? esc(`${p.probability.pwin}%`) + (p.probability.pwinSource === "stage" ? '<span class="muted"> (stage)</span>' : "") : ""}</td>
          <td class="num">${p.valuation.placeholder ? '<span class="muted">—</span>' : esc(A.fmtMoney(p.weightedValue || 0))}</td>
          <td class="hide-sm">${p.forecast && p.forecast.date ? esc(A.fmtDate(p.forecast.date)) + (p.forecast.basis === "due" ? ` <span class="muted" title="No expected award date yet, so the response due date is used">(due date)</span>` : "") : '<span class="muted">Not set</span>'}</td>
          <td class="act">${A.can("edit", p) ? `<button type="button" class="icon-btn sm bare" data-action="fin-edit" data-id="${esc(p.id)}" aria-label="Edit values for ${esc(p.title)}" title="Edit values">${icon("edit")}</button>` : ""}</td></tr>`).join("")}
        </tbody></table></div>`;
    }
  };
  actions["fin-edit"] = id => {
    const p = A.get("pursuit", id);
    if (!p) return;
    A.formDialog({
      title: "Edit values", submitLabel: "Save values", values: Object.assign({}, p, { contractType: p.contractType || "Standard", targetPct: p.targetPct || "10" }),
      intro: `<strong>${esc(p.title)}</strong>. ${esc(FIN_RULE())}`,
      fields: [{ name: "role", label: "Our role", type: "select", options: A.ROLES }].concat(financialFields().slice(1)),
      validate: moneyErrors,
      onSubmit: x => {
        const body = { role: x.role, contractType: x.contractType, totalValue: x.totalValue, ceilingValue: x.ceilingValue, shareValue: x.shareValue, targetPct: x.targetPct, pwin: x.pwin, pgo: x.pgo };
        if (x.role !== "Sub") body.prime = "";
        save(A.api("PUT", `/api/pursuits/${encodeURIComponent(id)}`, body), `Values saved for ${p.title}`);
        return false;
      }
    });
  };

  // ================= partners =================
  const partnerPursuits = id => A.db.pursuits.filter(p => p.prime === id || p.partners.includes(id));
  A.views.partners = {
    title: "Partners",
    render(el) {
      const st = S.partners;
      cfInitFilters("partners", st);
      const tabs = { page: "partners", label: "Partner views", panel: "partner-results", st, base: { type: "" }, count: s => A.db.partners.filter(p => this.matches(p, s)).length,
        presets: [{ key: "all", label: "All" }, ...A.PARTNER_TYPES.map(t => ({ key: t.toLowerCase(), label: t, set: { type: t } }))].map(p => ({ set: {}, ...p })) };
      el.innerHTML = `
        <div class="page-head"><div><h1>Partners</h1><p>Primes, subs, mentors and consortia</p></div>
          <div class="actions">${listIoMenuBtn("partners")}
            ${A.can("create") ? `<button type="button" class="btn" data-action="new-partner">${icon("plus")}New partner</button>` : ""}</div></div>
        ${readOnlyNote()}
        ${indexTabs(tabs)}
        <div class="toolbar list-toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search partners" placeholder="Search partners" value="${esc(st.q)}"></div>
          <button type="button" class="btn ghost sm list-filters-btn" data-pa-filters aria-expanded="false" aria-controls="pa-filters-panel">${icon("filter")}Filters<span class="list-filters-n" hidden></span></button>
          <div class="list-filters-panel is-collapsed" id="pa-filters-panel" role="group" aria-label="Partner filters" hidden>
            ${filterChip("type", "Partner type", A.PARTNER_TYPES, st.type, "All types")}
            ${filterChip("ta", "Teaming agreement", A.TA, st.ta, "Any teaming status")}
            ${cfChips("partners", st)}
          </div>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          ${A.savedSearchBar ? A.savedSearchBar("partners") : ""}
          <span class="result-count" id="partner-count" aria-live="polite"></span>
        </div>
        <div id="partner-results" role="tabpanel" aria-label="Partners"></div>`;
      const toolbar = el.querySelector(".toolbar");
      const filtersBtn = toolbar.querySelector("[data-pa-filters]");
      const filtersPanel = toolbar.querySelector("#pa-filters-panel");
      let refresh = () => {};
      const syncPaFilters = () => {
        // FOR-28 PC1: type tabs cover the Partner type chip — keep the chip for tab sync, hide it.
        const typeChip = toolbar.querySelector('[data-chip="type"]');
        if (typeChip) typeChip.hidden = true;
        // Badge counts filters beyond what the active type tab already sets.
        const n = (st.ta ? 1 : 0) + Object.keys(st).filter(k => k.startsWith("cf_")).filter(k => st[k]).length;
        const badge = filtersBtn && filtersBtn.querySelector(".list-filters-n");
        if (badge) { badge.hidden = !n; badge.textContent = n ? String(n) : ""; }
        if (filtersBtn) filtersBtn.setAttribute("aria-label", n ? `Filters, ${n} active` : "Filters");
      };
      const update = () => { this.results(el); refresh(); syncPaFilters(); };
      if (filtersBtn) filtersBtn.addEventListener("click", () => {
        const openPanel = filtersBtn.getAttribute("aria-expanded") !== "true";
        filtersBtn.setAttribute("aria-expanded", String(openPanel));
        if (filtersPanel) {
          filtersPanel.hidden = !openPanel;
          if (filtersPanel.classList) filtersPanel.classList.toggle("is-collapsed", !openPanel);
        }
      });
      bindFilters(toolbar, st, update);
      A.ui.bindChips(toolbar);
      refresh = bindIndexTabs(el, toolbar, tabs, update);
      if (A.bindSavedSearchBar) A.bindSavedSearchBar(toolbar, "partners");
      bindRowOpen(el.querySelector("#partner-results"), "open-partner");
      update();
    },
    matches: (p, st) => (!st.type || p.type === st.type) && (!st.ta || p.ta === st.ta) && A.matches(st.q, p.name, p.caps, p.vehicles, p.uei, p.notes, p.contactName, p.customers, p.requestedSupport, p.consortiumType, p.consortiumOwner, ...cfSearchText("partners", p)) && cfMatches("partners", p, st),
    results(el) {
      const st = S.partners;
      const box = el.querySelector("#partner-results");
      const list = A.db.partners.filter(p => this.matches(p, st))
        .sort((a, b) => a.name.localeCompare(b.name));
      el.querySelector("#partner-count").textContent = countLabel(list.length, A.db.partners.length, "partner");
      if (!list.length) {
        box.innerHTML = `<div class="card">${A.db.partners.length ? empty("filter", "No partners match", "Try clearing a filter or the search.")
          : empty("partners", "No partners yet", "Add a partner or import a CSV.", A.can("create") ? `<button type="button" class="btn" data-action="new-partner">${icon("plus")}New partner</button>` : "")}</div>`;
        return;
      }
      // Sections are the type views. Subcontracts (Sub) show Requested support where the others show Capabilities; the consortium
      // section shows Date joined and Consortium owner in place of the teaming agreement and NDA, and names link to official websites.
      const section = st.type === "Consortium" ? "consortium" : st.type === "Sub" ? "sub" : "";
      const capsText = items => { const more = items.slice(3); return `<span class="cell-caps">${esc(items.slice(0, 3).join(", "))}${more.length ? ` <span class="muted" title="${esc(more.join(", "))}">${esc(`and ${A.fmtNum(more.length)} more`)}</span>` : ""}</span>`; };
      // FOR-28 PC2: hide empty Capabilities / Requested support columns.
      const showCaps = section === "sub"
        ? list.some(p => (p.requestedSupport || []).length)
        : list.some(p => (p.caps || []).length);
      const heads = section === "consortium"
        ? `<th scope="col">Partner</th><th scope="col">Consortium type</th><th scope="col">Date joined</th><th scope="col" class="hide-sm">Consortium owner</th>${showCaps ? '<th scope="col" class="hide-sm">Capabilities</th>' : ""}`
        : `<th scope="col">Partner</th><th scope="col">Type</th><th scope="col">Teaming agreement</th><th scope="col" class="hide-sm">NDA</th>${showCaps ? `<th scope="col" class="hide-sm">${section === "sub" ? '<span title="Technical roles, skills and expertise each subcontract needs">Requested support</span>' : "Capabilities"}</th>` : ""}`;
      const nameCell = p => {
        const sub = p.uei ? `UEI ${esc(p.uei)}` : "";
        const imported = p.importBatchId ? '<span class="badge b-purple import-tag" title="Added by CSV import">Imported</span>' : "";
        const site = section === "consortium" && A.isHttpUrl(p.website);
        const name = site ? webLink(p.website, p.name) : `<button type="button" class="title-btn" data-action="open-partner" data-id="${esc(p.id)}">${esc(p.name)}</button>`;
        const below = site ? `<div class="line2"><button type="button" class="link-btn small" data-action="open-partner" data-id="${esc(p.id)}">Open record<span class="sr-only"> for ${esc(p.name)}</span></button></div>`
          : section !== "consortium" && A.isHttpUrl(p.sharepoint) ? `<div class="line2 sp-line">${spLink(p.sharepoint, "Partnership folder")}</div>` : "";
        return `<td><div class="cell-main">${tintedAvatar(p.name, "sq")}<div>${name}${below}${sub ? `<div class="line2">${sub}</div>` : ""}</div>${imported}</div></td>`;
      };
      box.innerHTML = `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Partners. Select a name to open ${section === "consortium" ? "the consortium's official website; Open record opens the partner record" : "the partner record"}.</caption><thead><tr>${heads}<th scope="col" class="hide-sm num">Pursued together</th><th scope="col" class="hide-sm num">Open pursuits</th>${cfHeads("partners")}<th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
        ${list.map(p => {
          const n = partnerPursuits(p.id).filter(A.isOpen).length, joint = p.jointPursuits || 0;
          const capsCell = !showCaps ? "" : (section === "sub"
            ? `<td class="hide-sm" data-label="Requested support">${(p.requestedSupport || []).length ? capsText(p.requestedSupport) : '<span class="muted">Not set</span>'}</td>`
            : `<td class="hide-sm" data-label="Capabilities">${(p.caps || []).length ? capsText(p.caps) : '<span class="muted">Not set</span>'}</td>`);
          const cells = section === "consortium"
            ? `<td data-label="Consortium type">${p.consortiumType ? esc(p.consortiumType) : '<span class="muted">Not set</span>'}</td><td class="nowrap" data-label="Date joined">${A.isISO(p.dateJoined) ? `<span title="${esc(A.fmtLong(p.dateJoined))}">${esc(A.fmtDate(p.dateJoined))}</span>` : '<span class="muted">Not set</span>'}</td>
              <td class="hide-sm" data-label="Consortium owner">${p.consortiumOwner ? esc(p.consortiumOwner) : '<span class="muted">Not set</span>'}</td>${capsCell}`
            : `<td data-label="Type"><span class="${esc(`type-pill is-${p.type.toLowerCase()}`)}">${esc(p.type)}</span></td><td data-label="Teaming agreement">${agrCell(p.ta, TA_TONE[p.ta], p.taExpires)}</td><td class="hide-sm" data-label="NDA">${agrCell(p.nda, NDA_TONE[p.nda], p.ndaExpires)}</td>${capsCell}`;
          const act = `<td class="act"><div class="act-row">${A.can("edit", p) ? `<button type="button" class="icon-btn sm bare" data-action="edit-partner" data-id="${esc(p.id)}" aria-label="Edit ${esc(p.name)}" title="Edit">${icon("edit")}</button>` : ""}${A.can("delete", p) ? `<button type="button" class="icon-btn sm bare" data-action="delete-partner" data-id="${esc(p.id)}" aria-label="Delete ${esc(p.name)}" title="Delete">${icon("trash")}</button>` : ""}</div></td>`;
          return `<tr class="row-link" data-id="${esc(p.id)}">${nameCell(p)}${cells}
          <td class="hide-sm num" data-label="Pursued together"><span title="${esc(`${A.plural(joint, "pursuit")} with us, open or closed (No-bid not counted)`)}">${esc(A.fmtNum(joint))}</span></td>
          <td class="hide-sm num" data-label="Open pursuits">${esc(A.fmtNum(n))}${p.vehicles.length ? `<div class="line2">${esc(A.plural(p.vehicles.length, "vehicle"))}</div>` : ""}</td>${cfCells("partners", p)}${act}</tr>`;
        }).join("")}</tbody></table></div>`;
    }
  };

  const LIST_FIELDS = ["caps", "vehicles", "customers", "requestedSupport"];
  const CONSORTIUM_TYPES = ["OTA consortium", "Industry association", "Research consortium", "Joint venture"];
  const partnerForm = rec => {
    const notConsortium = x => x.type !== "Consortium", consortium = x => x.type === "Consortium";
    const lead = reminderLead();
    const fields = [
      { section: "Company" },
      { name: "name", label: "Company name", required: true, max: 120, full: true },
      { name: "type", label: "Type", type: "select", options: A.PARTNER_TYPES },
      { name: "uei", label: "UEI", max: 20, help: A.demoMode() ? "Fictional values only in Phase 1." : "" },
      { name: "sharepoint", label: "Partnership folder in SharePoint", type: "url", max: 2000, full: true, placeholder: "https://", help: "Paste the folder's https:// link. It shows beneath the company name." },
      { section: "Main contact" },
      { name: "contactName", label: "Name", max: 120 },
      { name: "contactPhone", label: "Phone", type: "tel", max: 40, autocomplete: "off" },
      { name: "contactEmail", label: "Email", type: "email", max: 200, full: true },
      { name: "contact", label: "Linked contact record", type: "select", options: contactOpts, empty: "None", full: true, help: "Optional. Fills in the name, phone and email when those are left empty." },
      { section: "Agreements" },
      { name: "ta", label: "Teaming agreement", type: "select", options: A.TA, showIf: notConsortium },
      { name: "taExpires", label: "Teaming agreement expires or renews", type: "date", showIf: notConsortium, help: `A follow-up is added ${lead} days before.` },
      { name: "nda", label: "NDA", type: "select", options: A.NDA, showIf: notConsortium },
      { name: "ndaExpires", label: "NDA expires or renews", type: "date", showIf: notConsortium, help: `A follow-up is added ${lead} days before.` },
      { section: "Consortium" },
      { name: "consortiumType", label: "Consortium type", max: 80, list: CONSORTIUM_TYPES, showIf: consortium },
      { name: "dateJoined", label: "Date joined", type: "date", showIf: consortium },
      { name: "consortiumOwner", label: "Consortium owner", max: 120, showIf: consortium, help: "The organization that runs the consortium." },
      { name: "website", label: "Official website", type: "url", max: 2000, placeholder: "https://", showIf: consortium, help: "The consortium name links here in the Consortium view." },
      { section: "Capabilities and past performance" },
      { name: "caps", label: "Capabilities", full: true, help: "Separate with semicolons." },
      { name: "requestedSupport", label: "Requested support", full: true, showIf: x => x.type === "Sub", help: "Technical roles, skills and expertise this subcontract needs. Separate with semicolons." },
      { name: "vehicles", label: "Contract vehicles", full: true, help: "Separate with semicolons." },
      { name: "customers", label: "Current customers", full: true, help: "Customers they support now, to spot future teaming. Separate with semicolons." },
      { name: "notes", label: "Notes", type: "textarea", max: 4000, full: true }
    ].concat(cfFormFields("partners"));
    const values = rec ? Object.assign({}, rec, Object.fromEntries(LIST_FIELDS.map(k => [k, (rec[k] || []).join("; ")]))) : { type: "Sub", ta: "Not started", nda: "Not started" };
    A.formDialog({
      title: rec ? "Edit partner" : "New partner", submitLabel: rec ? "Save changes" : "Add partner",
      values: Object.assign(values, cfValues("partners", rec)),
      fields,
      validate: x => Object.assign({},
        A.db.partners.some(p => p.name.toLowerCase() === x.name.toLowerCase() && (!rec || p.id !== rec.id)) ? { name: "A partner with this name already exists." } : {},
        ...["sharepoint", "website"].map(k => (x[k] && !A.isHttpUrl(x[k]) ? { [k]: "Use a full link that starts with https:// or http://." } : {}))),
      onSubmit: x => {
        const split = s => String(s || "").split(";").map(t => t.trim()).filter(Boolean);
        const body = Object.assign({}, x, Object.fromEntries(LIST_FIELDS.map(k => [k, split(x[k])])));
        // Fields hidden for this type are left out, so switching type for a moment does not wipe them.
        fields.forEach(f => { if (f.showIf && !f.showIf(x)) delete body[f.name]; });
        cfCollect("partners", body);
        save(rec ? A.api("PUT", `/api/partners/${rec.id}`, body) : A.api("POST", "/api/partners", body), rec ? "Partner saved" : `Added ${x.name}`);
        return false;
      }
    });
  };
  actions["new-partner"] = () => partnerForm(null);
  actions["edit-partner"] = id => partnerForm(A.get("partner", id));
  actions["delete-partner"] = id => {
    const p = A.get("partner", id);
    A.confirm({ title: "Delete partner?", message: `Delete <strong>${esc(p.name)}</strong>? It will also be removed from any pursuit teams.`,
      onConfirm: () => deleteLater({ kind: "partner", id, url: `/api/partners/${id}`, label: `Partner "${p.name}"`, then: () => leaveRecord("partner", id, "partners") }) });
  };
  // The capability a partner contributed to one joint pursuit: their capabilities are offered in the list, and any text is accepted.
  // The write-up link points at an existing technical write-up in SharePoint so it can be reused on similar efforts.
  actions["edit-contribution"] = (id, el) => {
    const p = A.get("partner", id), x = A.get("pursuit", el.dataset.pursuit);
    if (!p || !x || !A.can("edit", p)) return;
    const cur = (p.contributions || {})[x.id] || { capability: "", writeup: "" };
    A.formDialog({
      title: "Capability contributed", submitLabel: "Save capability", values: { capability: cur.capability, writeup: cur.writeup },
      draftKey: `contribution:${p.id}:${x.id}`,
      intro: `What <strong>${esc(p.name)}</strong> brought to <strong>${esc(x.title)}</strong>. Leave both fields empty to clear it.`,
      fields: [
        { name: "capability", label: "Capability contributed", max: 200, full: true, list: () => p.caps, placeholder: p.caps.length ? "Pick one of their capabilities or type your own" : "Type the capability",
          help: p.caps.length ? `Their capabilities: ${p.caps.join(", ")}.` : "This partner has no capabilities listed yet." },
        { name: "writeup", label: "Technical write-up link", type: "url", max: 2000, full: true, placeholder: "https://", help: "Optional. Link the write-up in SharePoint so it can be reused on the same or similar efforts." }
      ],
      validate: v => (v.writeup && !A.isHttpUrl(v.writeup) ? { writeup: "Use a full link that starts with https:// or http://." } : {}),
      onSubmit: v => {
        save(A.api("PUT", `/api/partners/${encodeURIComponent(p.id)}/contributions/${encodeURIComponent(x.id)}`, v), v.capability || v.writeup ? "Capability saved" : "Capability cleared");
        return false;
      }
    });
  };
  const PARTNER_STATUS = { __proto__: null, ta: "Signed", nda: "On file" };
  actions["partner-status"] = (id, el) => {
    const p = A.get("partner", id);
    if (!p || !Object.prototype.hasOwnProperty.call(PARTNER_STATUS, el.dataset.field) || PARTNER_STATUS[el.dataset.field] !== el.dataset.value) return;
    save(A.api("PUT", `/api/partners/${id}`, { [el.dataset.field]: el.dataset.value }), `${p.name}: ${el.dataset.value}`);
  };

  // ================= contacts =================
  const newContactBtn = () => A.can("create") ? `<button type="button" class="btn" data-action="new-contact">${icon("plus")}New contact</button>` : "";
  A.views.contacts = {
    title: "Contacts",
    render(el) {
      const st = S.contacts;
      cfInitFilters("contacts", st);
      const tabs = { page: "contacts", label: "Contact views", panel: "contact-results", st, base: { kind: "", owner: "" }, count: s => A.db.contacts.filter(c => this.matches(c, s)).length,
        presets: [{ key: "all", label: "All", set: {} }, ...(myTeamId() ? [{ key: "mine", label: "Mine", set: { owner: myTeamId() } }] : []),
          ...A.CONTACT_KINDS.map(k => ({ key: k.toLowerCase(), label: k, set: { kind: k } }))] };
      el.innerHTML = `
        <div class="page-head"><div><h1>Contacts</h1><p>People at agencies and partners</p></div>
          <div class="actions">${listIoMenuBtn("contacts")}${newContactBtn()}</div></div>
        ${readOnlyNote()}
        ${indexTabs(tabs)}
        <div class="toolbar list-toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search contacts" placeholder="Search contacts" value="${esc(st.q)}"></div>
          <button type="button" class="btn ghost sm list-filters-btn" data-ct-filters aria-expanded="false" aria-controls="ct-filters-panel">${icon("filter")}Filters<span class="list-filters-n" hidden></span></button>
          <div class="list-filters-panel is-collapsed" id="ct-filters-panel" role="group" aria-label="Contact filters" hidden>
            ${filterChip("kind", "Contact type", A.CONTACT_KINDS, st.kind, "Government and partner")}
            ${filterChip("owner", "Owner", teamOpts, st.owner, "All owners")}
            ${A.db && A.db.clientsEnabled ? filterChip("client", "Client", () => [{ value: "__unassigned__", label: "No client" }].concat((A.db.clients || []).map(c => ({ value: String(c.id), label: c.name }))), st.client, "All clients") : ""}
            ${cfChips("contacts", st)}
          </div>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          ${A.savedSearchBar ? A.savedSearchBar("contacts") : ""}
          <span class="result-count" id="contact-count" aria-live="polite"></span>
        </div>
        <div id="contact-results" role="tabpanel" aria-label="Contacts"></div>`;
      const toolbar = el.querySelector(".toolbar");
      const filtersBtn = toolbar.querySelector("[data-ct-filters]");
      const filtersPanel = toolbar.querySelector("#ct-filters-panel");
      let refresh = () => {};
      const syncCtFilters = () => {
        // FOR-28 PC1: type tabs cover the Contact type chip — keep the chip for tab sync, hide it.
        const kindChip = toolbar.querySelector('[data-chip="kind"]');
        if (kindChip) kindChip.hidden = true;
        // Mine tab covers Owner; hide that chip while Mine is selected (same idea as FU1).
        const mineOn = !!(myTeamId() && st.owner === myTeamId() && !st.kind);
        const ownerChip = toolbar.querySelector('[data-chip="owner"]');
        if (ownerChip) ownerChip.hidden = mineOn;
        // Badge ignores kind (tabs) and owner when Mine already sets it.
        const n = (!mineOn && st.owner ? 1 : 0) + (st.client ? 1 : 0) + Object.keys(st).filter(k => k.startsWith("cf_")).filter(k => st[k]).length;
        const badge = filtersBtn && filtersBtn.querySelector(".list-filters-n");
        if (badge) { badge.hidden = !n; badge.textContent = n ? String(n) : ""; }
        if (filtersBtn) filtersBtn.setAttribute("aria-label", n ? `Filters, ${n} active` : "Filters");
      };
      const update = () => { this.results(el); refresh(); syncCtFilters(); };
      if (filtersBtn) filtersBtn.addEventListener("click", () => {
        const openPanel = filtersBtn.getAttribute("aria-expanded") !== "true";
        filtersBtn.setAttribute("aria-expanded", String(openPanel));
        if (filtersPanel) {
          filtersPanel.hidden = !openPanel;
          if (filtersPanel.classList) filtersPanel.classList.toggle("is-collapsed", !openPanel);
        }
      });
      bindFilters(toolbar, st, update);
      A.ui.bindChips(toolbar);
      refresh = bindIndexTabs(el, toolbar, tabs, update);
      if (A.bindSavedSearchBar) A.bindSavedSearchBar(toolbar, "contacts");
      bindRowOpen(el.querySelector("#contact-results"), "open-contact");
      update();
    },
    matches: (c, st) => (!st.kind || c.kind === st.kind) && (!st.owner || c.owner === st.owner)
      && (!A.db || !A.db.clientsEnabled || !st.client || (st.client === "__unassigned__" ? c.client_id == null : String(c.client_id) === String(st.client)))
      && A.matches(st.q, c.name, c.org, c.division, c.email, c.role, ...cfSearchText("contacts", c)) && cfMatches("contacts", c, st),
    results(el) {
      const st = S.contacts;
      const box = el.querySelector("#contact-results");
      const list = A.db.contacts.filter(c => this.matches(c, st))
        .sort((a, b) => a.name.localeCompare(b.name));
      el.querySelector("#contact-count").textContent = countLabel(list.length, A.db.contacts.length, "contact");
      if (!list.length) {
        box.innerHTML = `<div class="card">${A.db.contacts.length ? empty("filter", "No contacts match", "Try clearing a filter or the search.")
          : empty("user", "No contacts yet", A.can("create") ? "Add a contact or import a CSV file." : "Contacts added by your team will show up here.", newContactBtn())}</div>`;
        return;
      }
      const clientsOnList = !!(A.db && A.db.clientsEnabled);
      // FOR-28 PC2: hide Owner / Client columns when every row is empty for that field.
      const showOwner = list.some(c => !!c.owner);
      const showClient = clientsOnList && list.some(c => c.client_id != null);
      box.innerHTML = `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Contacts. Select a name to open the contact record.</caption><thead><tr><th scope="col">Name</th><th scope="col">Organization</th><th scope="col">Type</th><th scope="col" class="hide-sm">Email</th><th scope="col" class="hide-sm">Phone</th>${showOwner ? '<th scope="col" class="hide-sm">Owner</th>' : ""}${showClient ? '<th scope="col" class="hide-sm">Client</th>' : ""}${cfHeads("contacts")}<th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
        ${list.map(c => `<tr class="row-link" data-id="${esc(c.id)}"><td><div class="cell-main">${tintedAvatar(c.name)}<div><button type="button" class="title-btn" data-action="open-contact" data-id="${esc(c.id)}">${esc(c.name)}</button><div class="line2">${esc(c.role)}${A.db && A.db.linkedinImport && c.linkedinUrl ? ` · <a class="li-list-link" href="${esc(c.linkedinUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(`${c.name} on LinkedIn`)}" title="LinkedIn">${icon("external")}LinkedIn</a>` : ""}</div></div>${c.importBatchId ? '<span class="badge b-purple import-tag" title="Added by CSV import">Imported</span>' : ""}</div></td>
          <td data-label="Organization">${esc(c.org)}${c.division ? `<div class="line2">${esc(c.division)}</div>` : ""}</td><td data-label="Type"><span class="${esc(`type-pill is-${String(c.kind).toLowerCase()}`)}">${esc(c.kind)}</span></td><td class="hide-sm" data-label="Email">${c.email ? `<span class="cell-copyable"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a>${listCopy(c.email, "Email", c.name)}</span>` : ""}</td>
          <td class="hide-sm nowrap" data-label="Phone">${c.phone ? `<span class="cell-copyable">${esc(c.phone)}${listCopy(c.phone, "Phone", c.name)}</span>` : ""}</td>${showOwner ? `<td class="hide-sm" data-label="Owner">${c.owner ? esc(A.member(c.owner).name) : ""}</td>` : ""}${showClient ? `<td class="hide-sm" data-label="Client">${c.client_id ? `<a class="rec-link" href="#/clients/${esc(c.client_id)}">${esc(c.client_name || "")}</a>` : ""}</td>` : ""}${cfCells("contacts", c)}
          <td class="act">${A.can("delete", c) ? `<button type="button" class="icon-btn sm bare" data-action="delete-contact" data-id="${esc(c.id)}" aria-label="Delete ${esc(c.name)}" title="Delete">${icon("trash")}</button>` : ""}${A.can("edit", c) ? `<button type="button" class="icon-btn sm bare" data-action="edit-contact" data-id="${esc(c.id)}" aria-label="Edit ${esc(c.name)}" title="Edit">${icon("edit")}</button>` : ""}</td></tr>`).join("")}
        </tbody></table></div>`;
    }
  };
  actions["delete-contact"] = id => {
    const c = A.get("contact", id);
    A.confirm({ title: "Delete contact?", message: `Delete <strong>${esc(c.name)}</strong>? It will also be removed from any pursuits. This is recorded in the activity log.`,
      onConfirm: () => deleteLater({ kind: "contact", id, url: `/api/contacts/${id}`, label: `Contact "${c.name}"`, then: () => leaveRecord("contact", id, "contacts") }) });
  };

  const lower = s => String(s || "").trim().toLowerCase();
  // Partners store their main contact by id; older or imported rows may hold the name, and a contact's org can be the partner itself.
  const contactPartners = c => A.db.partners.filter(p => p.contact === c.id || (p.contact && lower(p.contact) === lower(c.name)) || (c.org && lower(p.name) === lower(c.org)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const contactPursuits = c => A.db.pursuits.filter(p => (p.contacts || []).includes(c.id)).sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || A.byDate("due")(a, b));
  const telHref = s => String(s || "").replace(/[^\d+]/g, "");

  // ================= preview panel (spec 4.7, 5.2, 5.5, 5.6) =================
  // A click, Enter or the Preview button on a pursuit, partner or contact opens a right-side preview with the key fields. "Open record"
  // goes to the record page (#/pursuit/<id>, #/partner/<id>, #/contact/<id>). Opened from inside a modal, which makes the page behind
  // it inert, the modal closes and the record page opens instead. Edit, Move and Delete show only when A.can allows them.
  const RECORD_KINDS = ["pursuit", "partner", "contact"];
  const recordHref = (kind, id) => `#/${kind}/${encodeURIComponent(id)}`;
  // The route change closes the preview without moving focus and then focuses the page.
  const goRecord = (kind, id) => {
    const h = recordHref(kind, id);
    if (location.hash === h) { A.ui.panel.close(false); A.render(); } else location.hash = h;
  };
  const pvTitle = h => `<h3 class="panel-h">${h}</h3>`;
  // ---------- partner helpers (preview, record page and the Partners list) ----------
  // A consortium's official website: a separate link with its own icon, never the SharePoint partnership folder.
  const webLink = (url, label, cls = "web-link") => (A.isHttpUrl(url) ? `<a class="${esc(cls)}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon("globe")}${esc(label)}</a>` : "");
  // Agreement status and its expiration or renewal date shown together. The date turns amber inside the reminder lead time
  // (Settings > Agreement reminders, sent in /api/bootstrap) and red once it has passed.
  const reminderLead = () => (A.db && A.db.agreements && A.db.agreements.reminderDays) || 60;
  // `rel`: where the full date is already shown beside it, a far date reads "In 210 days" instead of repeating the date.
  const expiryLine = (iso, rel) => {
    if (!A.isISO(iso)) return "";
    const n = A.daysFrom(iso), soon = n >= 0 && n <= reminderLead();
    const txt = n < 0 ? `Expired ${rel ? `${A.plural(-n, "day")} ago` : A.fmtDate(iso)}` : n === 0 ? "Expires today" : soon ? `Expires in ${A.plural(n, "day")}` : rel ? `In ${A.plural(n, "day")}` : `Expires ${A.fmtDate(iso)}`;
    return `<span class="agr-exp${n < 0 ? " late" : soon ? " soon" : ""}" title="${esc(`Expiration or renewal date: ${A.fmtLong(iso)}`)}">${esc(txt)}</span>`;
  };
  const agrCell = (status, tone, iso) => `<div class="agr-cell">${A.ui.tag(status, { tone })}${expiryLine(iso)}</div>`;
  const isConsortium = p => p.type === "Consortium";
  // The partner's own main-contact fields win; without them, the linked contact record fills in.
  const mainContact = p => {
    const linked = A.get("contact", p.contact) || null;
    if (p.contactName || p.contactPhone || p.contactEmail) return { name: p.contactName, phone: p.contactPhone, email: p.contactEmail, linked, own: true };
    return linked ? { name: linked.name, phone: linked.phone, email: linked.email, linked, own: false } : null;
  };
  // TA/NDA quick fixes (the partner-status action), shown only to people who can edit the partner. Also used on the partner record page.
  const partnerQuick = (p, cls) => (A.can("edit", p) && (p.ta !== "Signed" || p.nda !== "On file")
    ? `<div class="actions ${esc(cls)}">${p.ta !== "Signed" ? `<button type="button" class="btn ghost sm" data-action="partner-status" data-id="${esc(p.id)}" data-field="ta" data-value="Signed">${icon("check")}Mark agreement signed</button>` : ""}${p.nda !== "On file" ? `<button type="button" class="btn ghost sm" data-action="partner-status" data-id="${esc(p.id)}" data-field="nda" data-value="On file">${icon("check")}Mark NDA on file</button>` : ""}</div>` : "");
  // The preview shows the AI number beside, never instead of, the official score.
  const pvAiTag = p => { const s = p.aiSuggestion; return s && s.score != null ? A.ui.tag(`AI ${s.score}`, { ai: true, hollow: true, title: "AI suggestion (not the official score)" }) : ""; };
  const PREVIEWS = { __proto__: null,
    pursuit(p) {
      const team = [p.prime].concat(p.partners).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
      return {
        title: p.title,
        tagsHtml: `${stageBadge(p.stage)}${scoreBadge(p)}${pvAiTag(p)}${roleBadge(p)}${dueHTML(p)}`,
        bodyHtml: `<dl class="detail-grid panel-dl">
          ${row("Agency", esc(p.agency))}${row("Solicitation", esc(p.solicitation))}${SA() ? row("Set-aside", esc(p.setAside)) : ""}${row("Route", esc(p.route))}
          ${row("Owner", esc(A.member(p.owner).name))}${row("Priority", esc(p.priority))}${row("Bid decision", esc(p.bid) + (p.bidReason ? `<div class="small muted">${esc(p.bidReason)}</div>` : ""))}${row("Due", A.isISO(p.due) ? esc(A.fmtLong(p.due)) : "")}
          ${p.phase && p.phase.days != null ? row("Time in stage", `<span title="${esc(phaseTitle(p))}">${esc(p.phase.label)}</span>`) : ""}${p.sharepoint ? row("SharePoint", spLink(p.sharepoint, "Open folder")) : ""}
          </dl><p class="small muted panel-note">${esc(SCORE_NOTE)}</p>
          ${pvTitle("Team")}${team.length ? `<div class="chip-list">${team.map(t => `<button type="button" class="chip link-btn" data-action="open-partner" data-id="${esc(t)}">${esc(partnerName(t) || "Removed partner")}</button>`).join("")}</div>` : `<p class="muted small">No teaming partners yet.</p>`}${cfPreview("pursuit", p)}`,
        footerHtml: A.ui.panelActions({ kind: "pursuit", id: p.id, canEdit: A.can("edit", p), canDelete: A.can("delete", p), moveAction: "move-pursuit", editAction: "edit-pursuit", deleteAction: "delete-pursuit",
          note: A.user.role === "Member" ? "Members can edit only pursuits they added." : "Read-only for your role." })
      };
    },
    partner(p) {
      const n = partnerPursuits(p.id).filter(A.isOpen).length, mc = mainContact(p), mod = A.can("edit", p), cons = isConsortium(p);
      const quick = cons ? "" : partnerQuick(p, "panel-quick");
      const mcHtml = mc ? `${esc(mc.name)}${mc.phone ? `<div class="small muted">${esc(mc.phone)}</div>` : ""}${mc.email ? `<div class="small"><a href="mailto:${esc(mc.email)}">${esc(mc.email)}</a></div>` : ""}` : "";
      const agr = (status, iso) => `${esc(status)}${A.isISO(iso) ? `<div class="small">${expiryLine(iso)}</div>` : ""}`;
      return {
        title: p.name,
        tagsHtml: cons ? `<span class="badge">${esc(p.type)}</span>${p.consortiumType ? `<span class="badge b-purple">${esc(p.consortiumType)}</span>` : ""}` : `${taBadge(p.ta)}${ndaBadge(p.nda)}<span class="badge">${esc(p.type)}</span>`,
        bodyHtml: `${quick}<dl class="detail-grid panel-dl">${row("UEI", esc(p.uei))}${row("Main contact", mcHtml)}
          ${cons ? row("Date joined", A.isISO(p.dateJoined) ? esc(A.fmtLong(p.dateJoined)) : "") + row("Consortium owner", esc(p.consortiumOwner)) + (p.website ? row("Official website", webLink(p.website, "Open website")) : "")
            : row("Teaming agreement", agr(p.ta, p.taExpires)) + row("NDA", agr(p.nda, p.ndaExpires))}
          ${row("Capabilities", esc(p.caps.join(", ")))}${p.type === "Sub" ? row("Requested support", esc((p.requestedSupport || []).join(", "))) : ""}${row("Vehicles", esc(p.vehicles.join(", ")))}
          ${row("Pursued together", esc(A.fmtNum(p.jointPursuits || 0)))}${row("Open pursuits", esc(A.fmtNum(n)))}${p.sharepoint ? row("SharePoint", spLink(p.sharepoint, "Partnership folder")) : ""}</dl>${cfPreview("partner", p)}`,
        footerHtml: A.ui.panelActions({ kind: "partner", id: p.id, canEdit: mod, canDelete: A.can("delete", p), editAction: "edit-partner", deleteAction: "delete-partner",
          note: A.user.role === "Member" ? "Members can edit only partners they added." : "Read-only for your role." })
      };
    },
    contact(c) {
      return {
        title: c.name,
        tagsHtml: `<span class="badge ${c.kind === "Partner" ? "b-purple" : "b-blue"}">${esc(c.kind)}</span>`,
        bodyHtml: `<dl class="detail-grid panel-dl">${row("Title / role", esc(c.role))}${row("Organization", esc(c.org))}${c.division ? row("Division supported", esc(c.division)) : ""}
          ${row("Email", c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "")}${row("Phone", c.phone ? (telHref(c.phone) ? `<a href="tel:${esc(telHref(c.phone))}">${esc(c.phone)}</a>` : esc(c.phone)) : "")}
          ${row("Owner", c.owner ? esc(A.member(c.owner).name) : "")}${row("Linked pursuits", esc(A.fmtNum(contactPursuits(c).length)))}${c.log ? row("Touchpoints", esc(A.fmtNum(c.log.length))) : ""}</dl>${cfPreview("contact", c)}`,
        footerHtml: A.ui.panelActions({ kind: "contact", id: c.id, canEdit: A.can("edit", c), canDelete: A.can("delete", c), editAction: "edit-contact", deleteAction: "delete-contact",
          note: A.user.role === "Member" ? "Members can edit only contacts they added." : "Read-only for your role." })
      };
    }
  };
  let pv = null;
  function showPreview(kind, id, opener) {
    const rec = A.get(kind, id);
    if (!rec) { A.toast(`That ${kind} no longer exists.`); return; }
    A.ui.panel.open(Object.assign({ opener, onClose: () => { pv = null; } }, PREVIEWS[kind](rec)));
    pv = { kind, id, opener: opener || document.activeElement };
  }
  // After a save, the open preview shows the new values, or closes when its record is gone.
  function refreshPreview() {
    if (!pv) return;
    if (!A.ui.panel.isOpen()) { pv = null; return; }
    if (!A.get(pv.kind, pv.id)) { A.ui.panel.close(); return; }
    showPreview(pv.kind, pv.id, pv.opener);
  }
  const openRecord = (kind, id, el) => {
    if (el && el.closest && el.closest("dialog")) {
      $$("dialog[open]").forEach(d => d.close());
      return goRecord(kind, id);
    }
    return showPreview(kind, id, el);
  };
  actions["open-pursuit"] = (id, el) => openRecord("pursuit", id, el);
  actions["open-partner"] = (id, el) => openRecord("partner", id, el);
  actions["open-contact"] = (id, el) => openRecord("contact", id, el);
  actions["open-record"] = (id, el) => {
    const kind = el && el.dataset ? el.dataset.kind : "";
    if (RECORD_KINDS.includes(kind) && id) goRecord(kind, id);
  };

  let nextContactDefaults = null;
  const contactForm = rec => {
    const defaults = nextContactDefaults;
    nextContactDefaults = null;
    const me = A.db.team.find(m => lower(m.name) === lower(A.user.name));
    const clientsOnForm = !!(A.db && A.db.clientsEnabled);
    A.formDialog({
      title: rec ? "Edit contact" : "New contact", submitLabel: rec ? "Save changes" : "Add contact",
      values: Object.assign(rec ? Object.assign({}, rec) : Object.assign({ kind: "Government", owner: me ? me.id : "" }, defaults), cfValues("contacts", rec)),
      fields: [
        { name: "name", label: "Full name", required: true, max: 120, full: true },
        { name: "role", label: "Title / role", max: 80, list: A.CONTACT_ROLES },
        { name: "org", label: "Organization", max: 120, list: () => A.unique(A.db.contacts.map(x => x.org).concat(A.db.partners.map(p => p.name), A.db.pursuits.map(p => p.agency))) },
        { name: "division", label: "Division supported", max: 120, list: () => A.unique(A.db.contacts.map(x => x.division)), help: "The office or division this contact works for." },
        { name: "kind", label: "Type", type: "select", options: A.CONTACT_KINDS },
        { name: "owner", label: "Owner", type: "select", options: teamOpts, empty: "Unassigned" }
      ].concat(clientsOnForm ? [{ name: "client_id", label: "Client", type: "select", options: () => A.db.clients.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => ({ value: c.id, label: c.name })), empty: "None" }] : []).concat([
        { name: "email", label: "Email", type: "email", max: 200 },
        { name: "phone", label: "Phone", type: "tel", max: 40 }
      ]).concat(A.db && A.db.linkedinImport ? [
        { name: "linkedinUrl", label: "LinkedIn URL", type: "url", max: 300, placeholder: "https://www.linkedin.com/in/...", help: "Must be a linkedin.com link." },
        { name: "connectedOn", label: "Connected on", type: "date" }
      ] : []).concat([
        { name: "notes", label: "Notes", type: "textarea", max: 4000, full: true }
      ]).concat(cfFormFields("contacts")),
      onSubmit: x => {
        cfCollect("contacts", x);
        if (clientsOnForm && "client_id" in x) x.client_id = x.client_id === "" || x.client_id == null ? null : Number(x.client_id);
        save(rec ? A.api("PUT", `/api/contacts/${rec.id}`, x) : A.api("POST", "/api/contacts", x), rec ? "Contact saved" : `Added ${x.name}`);
        return false;
      }
    });
  };
  actions["new-contact"] = () => contactForm(null);
  actions["edit-contact"] = id => contactForm(A.get("contact", id));
  A.openContactForm = (rec, defaults) => { nextContactDefaults = defaults || null; contactForm(rec); };

  // Log a touchpoint on a contact. Picking one of the contact's open follow-ups makes the server mark that follow-up done when the
  // touchpoint is saved; the contact's other follow-ups stay open.
  const tpForm = (contactId, followupId) => {
    const c = A.get("contact", contactId);
    if (!c) return;
    const open = A.db.followups.filter(f => f.contact === c.id && !f.done).sort(A.byDate("due"));
    A.formDialog({
      title: "Log touchpoint", submitLabel: "Log touchpoint", draftKey: `touchpoint:${c.id}`,
      intro: `With <strong>${esc(c.name)}</strong>.${A.demoMode() ? " Use made-up details only. This CRM holds fictional data in Phase 1." : ""}`,
      values: { date: A.TODAY, method: "Call", notes: "", followup: open.some(f => f.id === followupId) ? followupId : "" },
      fields: [
        { name: "date", label: "Date", type: "date", required: true },
        { name: "method", label: "Method", type: "select", required: true, options: A.TP_METHODS },
        { name: "notes", label: "Notes", type: "textarea", max: 1000, full: true, placeholder: "What was discussed, in a sentence or two" },
        { name: "followup", label: "Completes follow-up", type: "select", empty: "None", full: true,
          options: open.map(f => ({ value: f.id, label: `${f.text}${A.isISO(f.due) ? ` (due ${A.fmtDate(f.due)})` : ""}` })),
          help: open.length ? "Only the follow-up you pick is marked done. Others stay open." : "This contact has no open follow-ups." }
      ],
      onSubmit: v => {
        save(A.api("POST", `/api/contacts/${encodeURIComponent(c.id)}/touchpoints`, v), v.followup ? "Touchpoint logged and follow-up done" : "Touchpoint logged");
        return false;
      }
    });
  };
  actions["tp-new"] = (id, el) => tpForm(id, (el && el.dataset && el.dataset.followup) || "");

  // ================= CSV import =================
  const imp = { kind: "partners", filename: "", csv: "", xlsxBase64: "", headers: [], mapping: {}, guessed: {}, valueMap: {}, aiSuggest: null, aiBusy: false, aiDecisions: {}, aiValDecisions: {}, preview: null, result: null, targets: null, busy: false, at: 0, tab: "new", show: "", sample: [] };
  const STATUS_LABEL = { __proto__: null, new: "Ready", duplicate: "Already in the CRM", problem: "Needs a fix" };
  const STATUS_TONE = { __proto__: null, new: "ok", duplicate: "warn", problem: "bad" };
  // Preview tiles: status, label, note under the count.
  const IMP_GROUPS = [["new", "Ready", "to add"], ["duplicate", "Already in the CRM", "will be skipped"], ["problem", "Need a fix", "will be skipped"]];
  const IMP_STEPS = ["Upload file", "Map columns", "Preview", "Confirm"];
  // The furthest step the loaded file allows. imp.at holds an earlier step the person went back to, or 4 for Confirm.
  const impStep = () => {
    const max = imp.preview ? 3 : (imp.csv || imp.xlsxBase64) ? 2 : 1;
    if (imp.at === 4 && imp.preview && imp.preview.counts.new) return 4;
    return imp.at && imp.at < max ? imp.at : max;
  };
  const impFocus = () => { const h = $("#imp-step-h"); if (h && h.focus) h.focus(); };
  // Same rules as topCaps() and the duplicate check in src/importer.ts.
  const CAP_RULE = "Top three capabilities: map the file's capability columns (Top capability 1, 2 and 3). They are used in the order the columns appear in the file, followed by the Capabilities column in the order written; nothing is ranked for you. A company whose name matches an existing partner (ignoring case and extra spaces) is skipped, not added twice.";
  const canAiImport = () => !!(A.db && A.db.ai && A.db.ai.enabled && A.db.ai.canUse);
  const aiImportOptionsFor = (field, categories) => {
    const cats = categories || {};
    if (field === "stage") return cats.stages || A.STAGES;
    if (field === "contractType") return cats.contractTypes || A.CONTRACT_TYPES;
    if (field === "agency") return cats.agencies || [];
    if (field === "type" && imp.kind === "partners") return cats.partnerTypes || A.PARTNER_TYPES;
    if (field === "ta") return cats.ta || A.TA;
    if (field === "nda") return cats.nda || A.NDA;
    if (field === "kind") return cats.contactKinds || A.CONTACT_KINDS;
    if (cats[field]) return cats[field];
    return [];
  };
  const aiImportBoxHTML = targets => {
    if (imp.aiBusy) return `<div class="ai-imp-box" role="status">${icon("ai")}<span>Analyzing headers and sample rows with AI…</span></div>`;
    if (!imp.aiSuggest) return "";
    const labelOf = k => (targets.find(t => t.key === k) || { label: k }).label;
    const maps = imp.aiSuggest.mappings || [];
    const vals = (imp.aiSuggest.values || []).filter(v => !v.match || v.confidence < 0.85 || v.createNew);
    const mapRows = maps.map((m, i) => {
      const dec = imp.aiDecisions[i] || "";
      const pct = Math.round((m.confidence || 0) * 100);
      const q = m.field ? `Map "${m.column}" to ${labelOf(m.field)}? (${pct}%)` : `Skip column "${m.column}"? (${pct}%)`;
      return `<li class="ai-imp-item${dec === "confirmed" ? " is-done" : dec === "skipped" ? " is-skip" : ""}" data-ai-map-idx="${esc(i)}">
        <span class="ai-imp-q">${esc(q)}</span>
        <span class="ai-imp-acts">
          ${m.field ? `<button type="button" class="btn sm${dec === "confirmed" ? "" : " ghost"}" data-ai-map-act="confirm" data-idx="${esc(i)}">Confirm</button>` : ""}
          <select aria-label="${esc(`Change mapping for ${m.column}`)}" data-ai-map-sel="${esc(i)}">
            <option value="">Change…</option>
            ${targets.map(t => `<option value="${esc(t.key)}"${m.field === t.key ? " selected" : ""}>${esc(t.label)}</option>`).join("")}
          </select>
          <button type="button" class="btn ghost sm" data-ai-map-act="skip" data-idx="${esc(i)}">Skip</button>
        </span>
      </li>`;
    }).join("");
    const valRows = vals.map((v, i) => {
      const dec = imp.aiValDecisions[i] || "";
      const opts = aiImportOptionsFor(v.field, imp.aiSuggest.categories);
      const q = v.match ? `Treat "${v.value}" as ${v.match}?` : `How should "${v.value}" (${labelOf(v.field)}) be treated?`;
      return `<li class="ai-imp-item${dec === "confirmed" || dec === "created" ? " is-done" : dec === "skipped" ? " is-skip" : ""}" data-ai-val-idx="${esc(i)}">
        <span class="ai-imp-q">${esc(q)}</span>
        <span class="ai-imp-acts">
          ${v.match ? `<button type="button" class="btn sm${dec === "confirmed" ? "" : " ghost"}" data-ai-val-act="confirm" data-idx="${esc(i)}">Confirm</button>` : ""}
          ${opts.length ? `<select aria-label="${esc(`Change value for ${v.value}`)}" data-ai-val-sel="${esc(i)}">
            <option value="">Change…</option>
            ${opts.map(o => `<option value="${esc(o)}"${v.match === o ? " selected" : ""}>${esc(o)}</option>`).join("")}
          </select>` : ""}
          <button type="button" class="btn ghost sm" data-ai-val-act="create" data-idx="${esc(i)}">Create new category</button>
          <button type="button" class="btn ghost sm" data-ai-val-act="skip" data-idx="${esc(i)}">Skip</button>
        </span>
      </li>`;
    }).join("");
    if (!mapRows && !valRows) return "";
    return `<div class="ai-imp-box" id="ai-imp-box">
      <div class="ai-imp-head"><strong>${icon("ai")}AI mapping suggestions</strong><span class="small muted">Review each suggestion below, or adjust any column manually.</span></div>
      ${mapRows ? `<ul class="ai-imp-list">${mapRows}</ul>` : ""}
      ${valRows ? `<p class="small muted"><strong>Category values</strong></p><ul class="ai-imp-list">${valRows}</ul>` : ""}
    </div>`;
  };
  async function runAiImportSuggest() {
    if (!canAiImport() || (!imp.csv && !imp.xlsxBase64)) return;
    imp.aiBusy = true;
    imp.aiSuggest = null;
    imp.aiDecisions = {};
    imp.aiValDecisions = {};
    imp.valueMap = {};
    A.render();
    try {
      const body = imp.xlsxBase64 ? { kind: imp.kind, xlsxBase64: imp.xlsxBase64 } : { kind: imp.kind, csv: imp.csv };
      const res = await A.api("POST", "/api/import/ai-suggest", body);
      imp.aiSuggest = res;
      // Pre-apply high-confidence mappings and high-confidence value translations while still letting the user review/override.
      (res.mappings || []).forEach((m, i) => {
        const colIdx = imp.headers.indexOf(m.column);
        if (colIdx >= 0 && m.field && m.confidence >= 0.7) {
          imp.mapping[m.field] = colIdx;
          imp.aiDecisions[i] = "confirmed";
        }
      });
      (res.values || []).forEach(v => {
        if (v.match && v.confidence >= 0.85 && !v.createNew) {
          imp.valueMap[v.field] = imp.valueMap[v.field] || {};
          imp.valueMap[v.field][v.value] = v.match;
        }
      });
    } catch (err) {
      // Silent fallback to manual mapping step when AI is off or fails.
      imp.aiSuggest = null;
    }
    imp.aiBusy = false;
    A.render();
  }
  A.views.import = {
    title: "Import",
    async render(el) {
      const canBase = A.can("import"), canOpps = A.can("importPursuits");
      if (!canBase && !canOpps) { el.innerHTML = `<div class="page-head"><div><h1>Import</h1></div></div><div class="card">${empty("user", "Import is not available for your role", "Viewers can read records but cannot import. Ask an Admin to change your role.")}</div>`; return; }
      // Optional #/import?kind=linkedin (or partners/contacts/pursuits) preselects the kind when the role allows it.
      // It applies once per navigation (A.importQueryApplied holds the hash it was applied for, cleared by A.render when
      // the route leaves Import), so re-renders from the "Import into" dropdown or the stepper never snap the choice back.
      const hashNow = String(location.hash || "");
      if (A.importQueryApplied !== hashNow) {
        A.importQueryApplied = hashNow;
        const kindFromHash = (() => {
          const q = hashNow.split("?")[1] || "";
          try { return new URLSearchParams(q).get("kind") || ""; } catch { return ""; }
        })();
        if (kindFromHash) { imp.tab = "new"; if (imp.at) imp.at = 0; }
        if (kindFromHash === "linkedin" && canBase) imp.kind = "linkedin";
        else if (kindFromHash === "partners" && canBase) imp.kind = "partners";
        else if (kindFromHash === "contacts" && canBase) imp.kind = "contacts";
        else if (kindFromHash === "pursuits" && canOpps) imp.kind = "pursuits";
      }
      if (!canBase && canOpps) imp.kind = "pursuits";
      else if (imp.kind === "pursuits" && !canOpps) imp.kind = "partners";
      try { if (!imp.targets) imp.targets = await A.api("GET", canBase ? "/api/import/targets" : "/api/import/targets?kind=pursuits"); }
      catch (err) { el.innerHTML = errorCard(err.message); return; }
      // linkedin kind needs the flag/targets; fall back if the hash asked for it while unavailable.
      if (imp.kind === "linkedin" && !(canBase && imp.targets && imp.targets.linkedin)) imp.kind = canBase ? "partners" : "pursuits";
      const step = impStep();
      const targets = imp.targets[imp.kind] || [];
      const noun = imp.kind === "partners" ? "partner" : imp.kind === "pursuits" ? "pursuit" : "contact";
      const kinds = [
        canBase ? ["partners", "Partners", "partners"] : null,
        canBase ? ["contacts", "Contacts", "user"] : null,
        canBase && imp.targets.linkedin ? ["linkedin", "LinkedIn connections", "external"] : null,
        canOpps && imp.targets.pursuits ? ["pursuits", "Pursuits", "board"] : null
      ].filter(Boolean);
      const history = imp.tab === "history";
      const startOver = `<button type="button" class="btn ghost" data-action="import-reset">Start over</button>`;
      const back = n => `<button type="button" class="btn ghost" data-action="import-step" data-id="${esc(n)}">Back</button>`;
      const has = !!(imp.csv || imp.xlsxBase64);
      const uploadHTML = () => `<section class="card imp-card" aria-labelledby="imp-step-h">
          <div class="card-head"><h2 id="imp-step-h" tabindex="-1">What are you adding?</h2></div>
          <fieldset class="imp-kinds" id="imp-kind"><legend class="sr-only">Import into</legend>${kinds.map(([k, label, ic]) =>
            `<label class="imp-kind-opt"><input type="radio" name="imp-kind" value="${esc(k)}"${imp.kind === k ? " checked" : ""}>${icon(ic)}<span>${esc(label)}</span></label>`).join("")}</fieldset>
        </section>
        ${imp.kind === "linkedin" ? `<section class="card imp-card imp-li-help" aria-label="Get your LinkedIn file">
            <ol class="imp-li-steps"><li>In LinkedIn, open <strong>Settings &amp; Privacy</strong>, then <strong>Data privacy</strong>, then <strong>Get a copy of your data</strong>. Pick <strong>Connections</strong> and request it.</li>
            <li>LinkedIn emails you a file named <code>Connections.csv</code>.</li><li>Add that file here.</li></ol>
            <p class="small muted">Emails come only from people who chose to share theirs, so a blank email is normal.</p></section>` : ""}
        <label class="sr-only" for="imp-file">CSV or Excel (.xlsx) file</label>
        <div class="dropzone${imp.filename ? " has-file" : ""}" data-dropzone><span class="dz-ic" aria-hidden="true">${icon(imp.filename ? "doc" : "upload")}</span>
          <span class="dz-text"><strong>${imp.filename ? esc(imp.filename) : `Drop a CSV or Excel (.xlsx) file here or <span class="dz-pick">choose from your computer</span>`}</strong>
          <span class="dz-help" id="imp-file-help">${imp.filename ? `Loaded with ${esc(A.plural(imp.headers.length, "column"))}. Choose another file to replace it.` : "First row must contain column names. Nothing is saved until you confirm."}</span></span>
          <input id="imp-file" type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-describedby="imp-file-help"></div>
        ${has ? `<div class="imp-nav">${startOver}<button type="button" class="btn" data-action="import-step" data-id="2">Next: map columns</button></div>` : ""}`;
      const mapHTML = () => {
        const sampled = imp.sample.some(Boolean);
        return `<section class="card imp-card" aria-labelledby="imp-step-h">
          <div class="card-head"><h2 id="imp-step-h" tabindex="-1">Map columns</h2><span class="sub">${esc(imp.filename)}. We guessed from the column names; change any that are wrong.</span></div>
          ${aiImportBoxHTML(targets)}
          <div class="map-grid${sampled ? " has-sample" : ""}"><div class="map-head" aria-hidden="true"><span>${esc((typeof APP_NAME === "string" && APP_NAME) || (typeof document !== "undefined" && document.querySelector?.('meta[name="application-name"]')?.content) || "Phasewick")} field</span><span>Column in your file</span>${sampled ? "<span>First value</span>" : ""}<span>Match</span></div>
          ${targets.map(t => {
            const at = imp.mapping[t.key], on = at != null, req = t.key === "name" || t.key === "title" || t.required;
            const pill = on ? (imp.guessed[t.key] === at ? A.ui.tag("Matched", { tone: "ok", title: "Guessed from the column name" }) : A.ui.tag("Chosen", { tone: "info" })) : A.ui.tag(req ? "Needs a column" : "Skipped", { tone: req ? "warn" : "neutral" });
            return `<div class="map-row"><label class="lbl" for="map-${esc(t.key)}">${esc(t.label)}${req ? ' <span class="req" aria-hidden="true">*</span>' : ""}${t.custom ? ` ${A.ui.tag("Custom", { tone: "info", plain: true, title: t.help || "Custom field" })}` : ""}</label>
            <div class="map-ctl"><select id="map-${esc(t.key)}" data-map="${esc(t.key)}"><option value="">Do not import</option>${imp.headers.map((h, i) => `<option value="${esc(i)}"${at === i ? " selected" : ""}>${esc(h || `Column ${i + 1}`)}</option>`).join("")}</select></div>
            ${sampled ? `<span class="map-sample">${on && imp.sample[at] ? `<span class="sr-only">First value: </span>${esc(imp.sample[at])}` : ""}</span>` : ""}<span class="map-pill">${pill}</span></div>`;
          }).join("")}</div>
          ${imp.kind === "partners" ? `<p class="small muted imp-note">${esc(CAP_RULE)}</p>` : ""}
        </section>
        <div class="imp-nav">${back(1)}${startOver}<button type="button" class="btn" data-action="import-preview"${imp.busy ? " disabled" : ""}>Next: preview</button></div>`;
      };
      el.innerHTML = `<div class="imp-wrap">
        <div class="page-head"><div><h1>Import</h1><p>Add ${canBase ? (canOpps ? "partners, contacts or pursuits" : "partners or contacts") : "pursuits"} from a CSV or Excel file</p></div></div>
        <div class="tabs-row">${A.ui.tabs({ id: "imp-tabs", label: "Import", selected: imp.tab, panel: "imp-panel", tabs: [{ key: "new", label: "New import" }, { key: "history", label: "Import history", count: imp.batchCount }] })}</div>
        <div id="imp-panel" role="tabpanel" aria-labelledby="imp-tabs-${esc(imp.tab)}">
        ${history ? `<section id="imp-batches" aria-label="Import history">${A.ui.skeleton ? A.ui.skeleton("list", { count: 3, label: "Loading import history…" }) : '<p class="muted small">Loading…</p>'}</section>` : `
        ${imp.result ? `<div class="callout ok imp-result" role="status">${icon("checkCircle")}<div class="grow"><strong>Imported ${esc(A.plural(imp.result.added, noun))}.</strong>
          <span class="small"> Skipped ${esc(A.plural(imp.result.skipped, "duplicate"))} and ${esc(A.plural(imp.result.problems, "problem row"))}. Batch <code>${esc(imp.result.batchId)}</code>.</span></div>
          <button type="button" class="btn ghost sm" data-action="undo-import" data-id="${esc(imp.result.batchId)}">${icon("reset")}Undo this import</button></div>` : ""}
        <div class="imp-steps">${A.ui.stepper(IMP_STEPS, step - 1, { label: "Import steps" })}</div>
        ${step === 1 ? uploadHTML() : step === 2 ? mapHTML() : step === 3 ? this.previewHTML(back(2) + startOver) : this.confirmHTML(noun, back(3) + startOver)}`}
        </div></div>`;
      const tabs = el.querySelector && el.querySelector('[role="tablist"]');
      if (tabs) A.ui.bindTabs(tabs, key => {
        if (key === imp.tab) return;
        imp.tab = key;
        A.render();
        const t = document.getElementById(`imp-tabs-${key}`);
        if (t) t.focus();
      });
      this.batches(el);
      if (history) return;
      if (step === 3) {
        $$("[data-imp-show]", el).forEach(b => b.addEventListener("click", () => {
          const k = b.dataset.impShow;
          imp.show = imp.show === k ? "" : k;
          A.render();
          const n = $(`[data-imp-show="${k}"]`);
          if (n && n.focus) n.focus();
        }));
        return;
      }
      if (step === 4) return;
      if (step === 2) {
        $$("[data-map]", el).forEach(s => s.addEventListener("change", () => {
          imp.mapping[s.dataset.map] = s.value === "" ? null : Number(s.value); imp.preview = null;
          A.render();
          const n = document.getElementById(`map-${s.dataset.map}`);
          if (n) n.focus();
        }));
        this.bindAi(el);
        return;
      }
      $("#imp-kind", el).addEventListener("change", e => {
        imp.kind = e.target.value; imp.preview = null; imp.result = null; imp.aiSuggest = null; imp.valueMap = {};
        if (imp.csv || imp.xlsxBase64) { suggest(); runAiImportSuggest(); }
        A.render();
        const on = $("#imp-kind input:checked");
        if (on && on.focus) on.focus();
      });
      $("#imp-file", el).addEventListener("change", e => loadFile(e.target.files[0]));
      const zone = $("[data-dropzone]", el);
      const over = on => zone.classList.toggle("is-over", on);
      ["dragenter", "dragover"].forEach(n => zone.addEventListener(n, e => { e.preventDefault(); over(true); }));
      zone.addEventListener("dragleave", e => { if (!zone.contains(e.relatedTarget)) over(false); });
      zone.addEventListener("drop", e => { e.preventDefault(); over(false); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) loadFile(f); });
    },
    bindAi(el) {
      const aiBox = $("#ai-imp-box", el);
      if (aiBox && imp.aiSuggest) {
        const valsShown = (imp.aiSuggest.values || []).filter(v => !v.match || v.confidence < 0.85 || v.createNew);
        aiBox.addEventListener("click", async e => {
          const mb = e.target.closest("[data-ai-map-act]");
          if (mb) {
            const idx = Number(mb.dataset.idx);
            const m = (imp.aiSuggest.mappings || [])[idx];
            if (!m) return;
            const colIdx = imp.headers.indexOf(m.column);
            if (mb.dataset.aiMapAct === "confirm" && m.field && colIdx >= 0) {
              imp.mapping[m.field] = colIdx;
              imp.aiDecisions[idx] = "confirmed";
            } else if (mb.dataset.aiMapAct === "skip") {
              Object.keys(imp.mapping).forEach(k => { if (imp.mapping[k] === colIdx) imp.mapping[k] = null; });
              imp.aiDecisions[idx] = "skipped";
            }
            imp.preview = null;
            A.render();
            return;
          }
          const vb = e.target.closest("[data-ai-val-act]");
          if (vb) {
            const idx = Number(vb.dataset.idx);
            const v = valsShown[idx];
            if (!v) return;
            const act = vb.dataset.aiValAct;
            if (act === "confirm" && v.match) {
              imp.valueMap[v.field] = imp.valueMap[v.field] || {};
              imp.valueMap[v.field][v.value] = v.match;
              imp.aiValDecisions[idx] = "confirmed";
            } else if (act === "skip") {
              if (imp.valueMap[v.field]) delete imp.valueMap[v.field][v.value];
              imp.aiValDecisions[idx] = "skipped";
            } else if (act === "create") {
              // If this is a custom select/multiselect field and user can manageSchema, add the option via PATCH /api/custom-fields/:id.
              if (v.field.startsWith("custom.") && A.can("manageSchema")) {
                const key = v.field.slice(7);
                const def = (A.db.customFields || []).find(d => d.entity === imp.kind && d.key === key);
                if (def && (def.type === "select" || def.type === "multiselect")) {
                  const optVal = v.value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^([^a-z])/, "v_$1").slice(0, 40);
                  const nextOpts = (def.options || []).concat([{ value: optVal, label: v.value }]);
                  try {
                    await A.api("PATCH", `/api/custom-fields/${encodeURIComponent(def.id)}`, { options: nextOpts });
                    await A.refresh();
                    imp.valueMap[v.field] = imp.valueMap[v.field] || {};
                    imp.valueMap[v.field][v.value] = optVal;
                    A.toast(`Added "${v.value}" option to ${def.label}`);
                  } catch (err) { A.toast(err.message); }
                }
              } else {
                imp.valueMap[v.field] = imp.valueMap[v.field] || {};
                imp.valueMap[v.field][v.value] = v.value;
              }
              imp.aiValDecisions[idx] = "created";
            }
            imp.preview = null;
            A.render();
          }
        });
        aiBox.addEventListener("change", e => {
          const ms = e.target.closest("[data-ai-map-sel]");
          if (ms) {
            const idx = Number(ms.dataset.aiMapSel);
            const m = (imp.aiSuggest.mappings || [])[idx];
            if (!m) return;
            const colIdx = imp.headers.indexOf(m.column);
            Object.keys(imp.mapping).forEach(k => { if (imp.mapping[k] === colIdx) imp.mapping[k] = null; });
            if (ms.value && colIdx >= 0) { imp.mapping[ms.value] = colIdx; imp.aiDecisions[idx] = "confirmed"; }
            else imp.aiDecisions[idx] = "skipped";
            imp.preview = null;
            A.render();
            return;
          }
          const vs = e.target.closest("[data-ai-val-sel]");
          if (vs) {
            const idx = Number(vs.dataset.aiValSel);
            const v = valsShown[idx];
            if (!v) return;
            if (vs.value) {
              imp.valueMap[v.field] = imp.valueMap[v.field] || {};
              imp.valueMap[v.field][v.value] = vs.value;
              imp.aiValDecisions[idx] = "confirmed";
            } else if (imp.valueMap[v.field]) {
              delete imp.valueMap[v.field][v.value];
            }
            imp.preview = null;
            A.render();
          }
        });
      }
    },
    previewHTML(nav) {
      const p = imp.preview;
      const cols = imp.targets[imp.kind].filter(t => imp.mapping[t.key] != null);
      const cellOf = (r, t) => {
        const own = r.values.custom && Object.prototype.hasOwnProperty.call(r.values.custom, t.field);
        const v = t.custom ? (own ? r.values.custom[t.field] : undefined) : r.values[t.key];
        return Array.isArray(v) ? v.join("; ") : typeof v === "boolean" ? (v ? "Yes" : "No") : v == null ? "" : v;
      };
      const shown = p.rows.filter(r => !imp.show || r.status === imp.show);
      return `<h2 id="imp-step-h" class="sr-only" tabindex="-1">Preview</h2>
        <div class="imp-tiles" role="group" aria-label="Preview summary">${IMP_GROUPS.map(([k, label, note]) => `<button type="button" class="imp-tile is-${esc(k)}${p.counts[k] ? "" : " is-zero"}" data-imp-show="${esc(k)}" aria-pressed="${esc(imp.show === k)}"><span class="imp-tile-l">${esc(label)}</span><strong class="imp-tile-n">${esc(A.fmtNum(p.counts[k]))}</strong><span class="imp-tile-s">${esc(p.counts[k] === 1 ? "row" : "rows")} ${esc(note)}</span></button>`).join("")}</div>
        ${p.summary ? `<div class="imp-chips">${A.ui.tag(A.plural(p.summary.newCompanies, "new company", "new companies"), { tone: "info" })}${A.ui.tag(A.plural(p.summary.withoutEmail, "row without email"), { tone: "neutral" })}</div>` : ""}
        ${shown.length ? `<div class="imp-group"><div class="table-wrap table-card"><table><caption class="sr-only">Rows in your file</caption><thead><tr><th scope="col" class="num">Line</th>${cols.map(t => `<th scope="col">${esc(t.label.replace(/ \(.*\)$/, ""))}</th>`).join("")}<th scope="col">Check</th></tr></thead><tbody>
        ${shown.slice(0, 200).map(r => `<tr><td class="num">${esc(A.fmtNum(r.line))}</td>${cols.map(t => `<td>${esc(cellOf(r, t))}</td>`).join("")}<td class="imp-check">${A.ui.tag(STATUS_LABEL[r.status] || r.status, { tone: STATUS_TONE[r.status] || "neutral" })}${r.reason ? `<div class="line2">${esc(r.reason)}</div>` : ""}</td></tr>`).join("")}
        </tbody></table></div>${shown.length > 200 ? `<p class="small muted">Showing the first 200 of ${esc(A.fmtNum(shown.length))}. ${imp.show ? "" : "Pick a box above to see only those rows."}</p>` : ""}</div>` : `<p class="muted small">No rows here.</p>`}
        <div class="imp-bar" role="region" aria-label="Import steps">
          <p class="small imp-bar-note">${p.counts.new ? `${esc(A.plural(p.counts.new, "new row"))} will be added. Nothing is saved yet.` : "Nothing new to import."}</p>
          <div class="actions">${nav}<button type="button" class="btn" data-action="import-step" data-id="4"${p.counts.new ? "" : " disabled"}>Next: confirm</button></div>
        </div>`;
    },
    confirmHTML(noun, nav) {
      const c = imp.preview.counts, what = A.plural(c.new, noun);
      const fact = (k, v) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`;
      return `<section class="card imp-card imp-confirm" aria-labelledby="imp-step-h">
          <div class="card-head"><h2 id="imp-step-h" tabindex="-1">Add ${esc(what)}?</h2></div>
          <dl class="imp-facts">${fact("File", imp.filename)}${fact(`New ${noun}s`, A.fmtNum(c.new))}${fact("Skipped, already in the CRM", A.fmtNum(c.duplicate))}${fact("Skipped, need a fix", A.fmtNum(c.problem))}</dl>
          <p class="small muted">You can undo this import later from Import history.</p>
        </section>
        <div class="imp-nav">${nav}<button type="button" class="btn" data-action="import-commit"${imp.busy ? " disabled" : ""}>${icon("check")}Add ${esc(what)}</button></div>`;
    },
    async batches(el) {
      const box = $("#imp-batches", el), live = imp.tab === "history";
      try {
        const list = await A.api("GET", "/api/import/batches");
        imp.batchCount = list.length;
        const tab = $("#imp-tabs-history", el);
        if (tab && tab.isConnected && tab.tagName) tab.innerHTML = `Import history <span class="n">${esc(A.fmtNum(list.length))}</span>`;
        if (!live || !box || !box.isConnected) return;
        const kindName = b => (b.source === "linkedin" ? "Contacts, from LinkedIn" : String(b.kind).charAt(0).toUpperCase() + String(b.kind).slice(1));
        const by = b => (b.created_by_email ? `<span class="imp-by"><span class="avatar" aria-hidden="true">${esc(A.initials(b.created_by_email.split("@")[0]))}</span>${esc(b.created_by_email)}</span>` : "");
        box.innerHTML = list.length ? `<div class="table-wrap table-card"><table class="imp-hist"><caption class="sr-only">Import history</caption><thead><tr><th scope="col">File</th><th scope="col">Added to</th><th scope="col">When</th><th scope="col" class="hide-sm">By</th><th scope="col" class="num">Rows</th><th scope="col">Status</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
          ${list.map(b => `<tr><td><strong>${esc(b.filename || "No file name")}</strong><div class="line2"><code>${esc(b.id)}</code></div></td><td>${esc(kindName(b))}</td><td>${esc(fmtStamp(b.created_at))}</td><td class="hide-sm">${by(b)}</td><td class="num">${esc(A.fmtNum(b.row_count))}</td>
            <td>${b.undone_at ? `${A.ui.tag("Undone", { tone: "neutral" })}<div class="line2">${esc(fmtStamp(b.undone_at))}</div>` : A.ui.tag("Done", { tone: "ok" })}</td>
            <td class="act">${!b.undone_at && b.canUndo ? `<button type="button" class="btn ghost sm" data-action="undo-import" data-id="${esc(b.id)}" aria-label="${esc(`Undo import of ${b.filename || b.id}`)}">${icon("reset")}Undo</button>` : ""}</td></tr>`).join("")}
          </tbody></table></div>` : `<div class="card">${empty("upload", "No imports yet", "Files you import show up here, and you can undo them.")}</div>`;
      } catch (err) { if (live && box) box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; }
    }
  };
  const suggest = () => {
    imp.mapping = {}; imp.guessed = {};
    const norm = s => s.trim().toLowerCase().replace(/\s+/g, " ");
    imp.targets[imp.kind].forEach(t => { const i = imp.headers.findIndex(h => t.synonyms.includes(norm(h))); imp.mapping[t.key] = i >= 0 ? i : null; if (i >= 0) imp.guessed[t.key] = i; });
  };
  function bytesToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function loadFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { A.toast("That file is larger than 5 MB. Split it into smaller files."); return; }
    const isXlsx = /\.xlsx$/i.test(file.name || "");
    const r = new FileReader();
    r.onload = async () => {
      imp.preview = null; imp.result = null; imp.aiSuggest = null; imp.valueMap = {}; imp.aiDecisions = {}; imp.aiValDecisions = {};
      imp.at = 0; imp.show = ""; imp.sample = [];
      if (isXlsx) {
        const b64 = bytesToBase64(r.result);
        imp.csv = ""; imp.xlsxBase64 = b64; imp.filename = file.name;
        try {
          imp.targets = await A.api("GET", A.can("import") ? "/api/import/targets" : "/api/import/targets?kind=pursuits");
        } catch (err) { /* keep existing targets */ }
        try {
          const p = await A.api("POST", "/api/import/preview", { kind: imp.kind, xlsxBase64: b64 });
          imp.headers = p.headers || [];
          if (!imp.headers.some(Boolean)) { A.toast("That spreadsheet looks empty."); imp.xlsxBase64 = ""; imp.filename = ""; }
          else { suggest(); runAiImportSuggest(); }
        } catch (err) {
          A.toast(err.message || "Could not read that Excel file.");
          imp.xlsxBase64 = ""; imp.filename = ""; imp.headers = [];
        }
        A.render();
        impFocus();
        return;
      }
      const text = String(r.result || "");
      const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/), first = lines[0] || "";
      imp.csv = text; imp.xlsxBase64 = ""; imp.filename = file.name;
      imp.headers = parseHeader(first);
      imp.sample = parseHeader(lines[1] || "");
      if (!imp.headers.some(Boolean)) { A.toast("That file looks empty."); imp.csv = ""; }
      else {
        // Refetched per file, so custom fields an Admin just added in Settings > Data model can be mapped.
        try { imp.targets = await A.api("GET", A.can("import") ? "/api/import/targets" : "/api/import/targets?kind=pursuits"); } catch (err) { /* keep the targets already loaded */ }
        suggest();
        runAiImportSuggest();
      }
      A.render();
      impFocus();
    };
    r.onerror = () => A.toast("Could not read that file.");
    if (isXlsx) r.readAsArrayBuffer(file); else r.readAsText(file);
  }
  function parseHeader(line) {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"' && !cur) q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
    }
    out.push(cur);
    return out.map(s => s.trim());
  }
  actions["import-preview"] = async () => {
    const reqKey = imp.kind === "pursuits" ? "title" : imp.kind === "linkedin" ? "firstName" : "name";
    if (imp.mapping[reqKey] == null) { A.toast(`Map a column to the ${reqKey} field first.`); return; }
    imp.busy = true;
    const hasValMap = imp.valueMap && Object.keys(imp.valueMap).some(k => Object.keys(imp.valueMap[k] || {}).length > 0);
    const body = imp.xlsxBase64
      ? { kind: imp.kind, xlsxBase64: imp.xlsxBase64, mapping: imp.mapping, ...(hasValMap ? { valueMap: imp.valueMap } : {}) }
      : { kind: imp.kind, csv: imp.csv, mapping: imp.mapping, ...(hasValMap ? { valueMap: imp.valueMap } : {}) };
    try { imp.preview = await A.api("POST", "/api/import/preview", body); imp.at = 0; imp.show = ""; }
    catch (err) { A.toast(err.message); }
    imp.busy = false;
    A.render();
    impFocus();
  };
  actions["import-commit"] = async () => {
    imp.busy = true;
    const hasValMap = imp.valueMap && Object.keys(imp.valueMap).some(k => Object.keys(imp.valueMap[k] || {}).length > 0);
    const body = imp.xlsxBase64
      ? { kind: imp.kind, xlsxBase64: imp.xlsxBase64, mapping: imp.mapping, filename: imp.filename, ...(hasValMap ? { valueMap: imp.valueMap } : {}) }
      : { kind: imp.kind, csv: imp.csv, mapping: imp.mapping, filename: imp.filename, ...(hasValMap ? { valueMap: imp.valueMap } : {}) };
    try {
      imp.result = await A.api("POST", "/api/import/commit", body);
      Object.assign(imp, { csv: "", xlsxBase64: "", filename: "", headers: [], mapping: {}, guessed: {}, valueMap: {}, aiSuggest: null, aiDecisions: {}, aiValDecisions: {}, preview: null, at: 0, show: "", sample: [] });
      await A.refresh();
      A.announce(`Imported ${A.plural(imp.result.added, "row")}`);
    } catch (err) { A.toast(err.message); }
    imp.busy = false;
    A.render();
  };
  actions["import-reset"] = () => { Object.assign(imp, { csv: "", xlsxBase64: "", filename: "", headers: [], mapping: {}, guessed: {}, valueMap: {}, aiSuggest: null, aiDecisions: {}, aiValDecisions: {}, preview: null, result: null, at: 0, show: "", sample: [] }); A.render(); impFocus(); };
  actions["import-step"] = id => { imp.at = Number(id) || 0; A.render(); impFocus(); };
  actions["undo-import"] = id => {
    A.confirm({ title: "Undo this import?", message: `This removes every record added by import <code>${esc(id)}</code>, including any edits made to them since. Other records are not touched.`, confirmLabel: "Undo import",
      onConfirm: async () => {
        try {
          const r = await A.api("POST", `/api/import/batches/${encodeURIComponent(id)}/undo`);
          if (imp.result && imp.result.batchId === id) imp.result = null;
          await A.refresh();
          A.render();
          A.toast(`Import undone. Removed ${A.plural(r.removed, "record")}.`);
        } catch (err) { A.toast(err.message); }
      } });
  };

  // ================= activity log =================
  const ACTIONS = { __proto__: null, create: ["Created", "b-green"], edit: ["Edited", "b-blue"], delete: ["Deleted", "b-red"], import: ["Import", "b-purple"], ai_assist: ["AI-assisted", "b-purple"], ai_score: ["AI score", "b-purple"], ai_draft: ["AI draft", "b-purple"], import_undo: ["Import undone", "b-amber"],
    export: ["Export", "b-accent"], login: ["Signed in", ""], logout: ["Signed out", ""], failed_login: ["Failed sign-in", "b-red"], lockout: ["Account locked", "b-red"], user_create: ["User created", "b-purple"], user_edit: ["User changed", "b-purple"],
    status: ["Status changed", "b-blue"], profile_edit: ["Profile edited", "b-accent"], touchpoint: ["Touchpoint logged", "b-blue"],
    field_create: ["Custom field added", "b-green"], field_edit: ["Custom field edited", "b-blue"], field_archive: ["Custom field archived", "b-amber"], field_restore: ["Custom field restored", "b-green"],
    permission_edit: ["Permissions changed", "b-purple"],
    mfa_enroll: ["MFA turned on", "b-green"], mfa_disable: ["MFA turned off", "b-amber"], mfa_reset: ["MFA reset", "b-amber"], mfa_recovery_used: ["Recovery code used", "b-amber"], mfa_recovery_regen: ["Recovery codes renewed", "b-blue"],
    password_change: ["Password changed", "b-blue"], sso_link: ["SSO linked", "b-purple"], sso_provision: ["Added by SSO", "b-purple"], security_edit: ["Security changed", "b-purple"], owner_set: ["Owner set", "b-purple"],
    setting_edit: ["Setting changed", "b-purple"], sam_sync: ["SAM.gov sync", "b-accent"] };
  const fmtVal = v => v === "" || v == null ? "(empty)" : Array.isArray(v) ? (v.length ? v.join(", ") : "(none)") : String(v);
  // Entries the app writes by itself (agreement expiry follow-ups) record no user.
  const actorLabel = r => r.user_email || (r.user_id === null && r.action !== "failed_login" ? "Automatic" : "unknown");
  // Custom field types (Settings > Data model, its dialog, and custom-field entries in the activity log).
  const CF_TYPES = [["text", "Text"], ["longtext", "Long text"], ["number", "Number"], ["date", "Date"], ["select", "Pick one"], ["multiselect", "Pick several"], ["checkbox", "Yes/No"], ["url", "Link"], ["email", "Email"], ["phone", "Phone"]];
  const cfTypeLabel = t => (CF_TYPES.find(x => x[0] === t) || [t, t])[1];
  // field_* entries store the definition before and after; show them as named property changes instead of raw objects.
  const CF_PROPS = [["label", "Label"], ["entity", "Record type"], ["type", "Type"], ["key", "Key"], ["options", "Options"], ["required", "Required"], ["help", "Help text"],
    ["sortOrder", "Order"], ["showInList", "Show in list"], ["showOnRecord", "Show on record"], ["searchable", "Searchable"], ["archivedAt", "Archived"]];
  const cfProp = (k, v) => k === "type" ? cfTypeLabel(v) : k === "options" ? (v || []).map(o => o.label + (o.archived ? " [archived]" : "")) : typeof v === "boolean" ? (v ? "Yes" : "No") : k === "archivedAt" ? (v ? "Yes" : "No") : v;
  const fieldChanges = r => {
    const ch = r.changes || {}, before = ch.before || {}, after = ch.after || {}, out = {};
    for (const [k, name] of CF_PROPS) {
      if (r.action === "field_create") { if (k !== "archivedAt" && after[k] !== undefined) out[name] = cfProp(k, after[k]); continue; }
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[name] = { from: cfProp(k, before[k]), to: cfProp(k, after[k]) };
    }
    return out;
  };
  // permission_edit entries store one cell { role, capability, from, to }, or { cells: [...] } for a reset to defaults. The stored
  // summary keeps the capability key; the log shows the Settings name instead.
  const PERM_CAPS = { __proto__: null, read: "View records", create: "Add records", edit: "Edit records", delete: "Delete records", import: "Import CSV", importPursuits: "Import opportunities", export: "Export CSV",
    viewActivity: "View activity log", editProfile: "Edit match-score profile", manageUsers: "Manage users and settings", resetPasswords: "Reset passwords", backup: "Back up and restore", manageSchema: "Manage custom fields", editRoadmap: "Edit roadmap", viewTeam: "See everyone's pursuits" };
  const permCap = k => PERM_CAPS[k] || String(k == null ? "" : k);
  const permVal = v => (v === true ? "Allowed" : v === "own" ? "Own records only" : v === false ? "Not allowed" : fmtVal(v));
  const permCells = ch => (ch && Array.isArray(ch.cells) ? ch.cells : ch && ch.role && ch.capability ? [ch] : []).filter(c => c && typeof c === "object");
  const permChanges = r => Object.fromEntries(permCells(r.changes).map(c => [`${c.role}: ${permCap(c.capability)}`, { from: permVal(c.from), to: permVal(c.to) }]));
  const actSummary = r => {
    const c = r.changes;
    if (r.action !== "permission_edit" || !c || !c.role || !c.capability) return r.summary;
    return `${c.role}: ${permCap(c.capability)} ${c.to === false ? "turned off" : c.to === "own" ? "turned on (own records only)" : "turned on"}`;
  };
  const AREAS = [{ value: "pursuit", label: "Pursuits" }, { value: "partner", label: "Partners" }, { value: "contact", label: "Contacts" }, { value: "roadmap", label: "Roadmap" }, { value: "custom_field", label: "Custom fields" }, { value: "role_permission", label: "Role permissions" }, { value: "contract", label: "Contracts" }, { value: "task_order", label: "Task orders" }, { value: "integration", label: "SAM.gov syncs" }, { value: "sam_search", label: "SAM.gov searches" }];
  const changesHTML = (ch, r) => {
    const entries = Object.entries((r && r.entity === "custom_field" && /^field_/.test(r.action) ? fieldChanges(r) : r && r.action === "permission_edit" ? permChanges(r) : ch) || {});
    if (!entries.length) return "";
    const isDiff = entries.every(([, v]) => v && typeof v === "object" && "from" in v && "to" in v);
    return `<details class="changes"><summary>Details</summary><ul>${entries.map(([k, v]) => `<li><strong>${esc(k)}</strong>: ${isDiff ? `${esc(fmtVal(v.from))} → ${esc(fmtVal(v.to))}` : esc(fmtVal(v))}</li>`).join("")}</ul></details>`;
  };
  // Layout choice is kept in A.prefs.actMode. Unset defaults to Table on desktop, Timeline on phone (FOR-28 AL1).
  // Rows are fetched once per filter and per "Load older entries" page; switching layout only redraws them.
  const ACT_TYPE = { __proto__: null, create: "create", edit: "edit", status: "edit", profile_edit: "edit", user_edit: "edit", permission_edit: "edit", delete: "delete", import: "import", import_undo: "import", ai_assist: "ai", ai_score: "ai", ai_draft: "ai", field_create: "create", field_edit: "edit", field_archive: "delete", field_restore: "create", sam_sync: "import" };
  const ACT_KINDS = { __proto__: null, pursuit: "pursuit", partner: "partner", contact: "contact" };
  // FOR-28 AL1: sign-in noise is hidden by default; every fetched entry stays in actRows and returns when the switch is on.
  const SIGN_IN_ACTIONS = { __proto__: null, login: 1, logout: 1, failed_login: 1, lockout: 1 };
  const actMode = () => (A.prefs.actMode === "table" || A.prefs.actMode === "timeline") ? A.prefs.actMode
    : (typeof matchMedia === "function" && matchMedia("(min-width: 901px)").matches ? "table" : "timeline");
  const actVisible = rows => {
    if (A.prefs.actShowSignIns || SIGN_IN_ACTIONS[S.activity.action]) return rows;
    return rows.filter(r => !SIGN_IN_ACTIONS[r.action]);
  };
  const actTimelineItems = rows => rows.map(r => {
    const a = ACTIONS[r.action] || [r.action, ""], kind = ACT_KINDS[r.entity], rec = kind && r.entity_id ? A.get(kind, r.entity_id) : null;
    const who = actorLabel(r);
    const dm = r.entity === "custom_field" && A.can("manageSchema"), perm = r.action === "permission_edit" && A.can("manageUsers");
    return { date: r.at, text: actSummary(r), by: who, avatar: A.initials(who.split("@")[0]), type: ACT_TYPE[r.action] || "other", label: a[0], tone: a[1],
      timeText: fmtStamp(r.at), href: rec ? recordHref(kind, r.entity_id) : dm ? "#/settings/datamodel" : perm ? "#/settings/permissions" : "", linkText: rec ? rec.title || rec.name || "Open record" : dm ? "Data model" : perm ? "Role permissions" : "", extraHtml: changesHTML(r.changes, r) };
  });
  // What changed, as "Stage: old > new" chips. Long values and lists with no before and after stay under Details.
  const fieldName = k => { const t = String(k).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1).replace(/ [A-Z](?=[a-z])/g, x => x.toLowerCase()); };
  const chipVal = v => { const t = typeof v === "boolean" ? (v ? "Yes" : "No") : fmtVal(v); return /^\d{4}-\d{2}-\d{2}$/.test(t) && A.fmtDate ? A.fmtDate(t) || t : t; };
  const CHIP_MAX = 40;
  const changeChips = r => {
    const ch = r.entity === "custom_field" && /^field_/.test(r.action) ? fieldChanges(r) : r.action === "permission_edit" ? permChanges(r) : r.changes;
    const diffs = Object.entries(ch || {}).filter(([, v]) => v && typeof v === "object" && "from" in v && "to" in v);
    const all = diffs.length === Object.keys(ch || {}).length;
    const short = diffs.map(([k, v]) => [r.action === "permission_edit" ? k : fieldName(k), chipVal(v.from), chipVal(v.to)]).filter(([, a, b]) => a.length <= CHIP_MAX && b.length <= CHIP_MAX);
    const html = short.slice(0, 3).map(([k, a, b]) => `<span class="act-chg"><span class="act-chg-k">${esc(k)}</span><del><span class="sr-only">from </span>${esc(a)}</del>${icon("arrowRight")}<ins><span class="sr-only">to </span>${esc(b)}</ins></span>`).join("");
    return { html: html ? `<div class="act-chgs">${html}</div>` : "", complete: all && diffs.length <= 3 && short.length === diffs.length };
  };
  const ACT_NOUN = { __proto__: null, followup: "Follow-up", response: "Respond-by", seed: "Sample data", saved_search: "Saved view", sam_search: "SAM.gov search" };
  // The record by name while it still exists, otherwise what kind of thing it was.
  const actRecord = r => {
    const kind = ACT_KINDS[r.entity], rec = kind && r.entity_id ? A.get(kind, r.entity_id) : null, type = ACT_NOUN[r.entity] || fieldName(r.entity || "");
    return rec ? `<a class="rec-link" href="${esc(recordHref(kind, r.entity_id))}">${esc(rec.title || rec.name || "Open record")}</a><div class="line2">${esc(type)}</div>` : `<span class="muted">${esc(type)}</span>`;
  };
  const actTable = rows => `<div class="table-wrap"><table class="act-table act-compact"><caption class="sr-only">Activity, newest first</caption><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Record</th><th scope="col">What changed</th></tr></thead><tbody>${rows.map(r => { const a = ACTIONS[r.action] || [r.action, ""], chips = changeChips(r); return `<tr><td class="nowrap small">${esc(fmtStamp(r.at))}</td><td class="small"><div class="who"><span class="avatar" aria-hidden="true">${esc(A.initials(actorLabel(r).split("@")[0]))}</span><div class="who-t">${esc(actorLabel(r))}${r.ip ? `<div class="line2">${esc(r.ip)}</div>` : ""}</div></div></td>
          <td><span class="badge ${esc(a[1])}">${esc(a[0])}</span></td><td>${actRecord(r)}</td><td>${esc(actSummary(r))}${chips.html}${chips.complete ? "" : changesHTML(r.changes, r)}</td></tr>`; }).join("")}</tbody></table></div>`;
  let actRows = [];
  A.views.activity = {
    title: "Activity log",
    async render(el) {
      if (!A.can("viewActivity")) { el.innerHTML = `<div class="page-head"><div><h1>Activity log</h1></div></div><div class="card">${empty("log", "Your role cannot view the activity log", "Admins and Managers always can, and Editors can by default. Ask an Admin if you need access.")}</div>`; return; }
      const st = S.activity, mode = actMode();
      const showSignIns = !!A.prefs.actShowSignIns;
      actRows = [];
      const scopeNote = (A.user || {}).isOwner ? "You are the account owner, so you see everyone's activity." : "You see only your own activity. Only the account owner sees everyone's.";
      el.innerHTML = `<div class="page-head"><div><h1>Activity log</h1><p>Who did what, and when. Entries can't be edited. ${scopeNote}</p></div>
          <div class="actions"><div class="seg" role="group" aria-label="Layout">
            <button type="button" data-amode="timeline" aria-pressed="${mode === "timeline"}">${icon("clock")}Timeline</button>
            <button type="button" data-amode="table" aria-pressed="${mode === "table"}">${icon("list")}Table</button></div></div></div>
        <div class="toolbar">${filterSelect("action", "Action", Object.entries(ACTIONS).map(([k, v]) => ({ value: k, label: v[0] })), st.action, "All actions")}${filterSelect("entity", "Area", AREAS, st.entity, "All areas")}
          <label class="fchip fchip-toggle${showSignIns ? " is-set" : ""}"><input type="checkbox" data-show-signins${showSignIns ? " checked" : ""}><span>Show sign-ins</span></label>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button><span class="result-count" id="act-count" aria-live="polite"></span></div>
        <div id="act-results"><div class="card">${A.ui && A.ui.skeleton ? A.ui.skeleton("list", { count: 5, label: "Loading activity log…" }) : '<p class="muted">Loading…</p>'}</div></div>`;
      bindFilters(el.querySelector(".toolbar"), st, () => this.load(el));
      const signIns = $("[data-show-signins]", el);
      if (signIns) signIns.addEventListener("change", () => {
        A.prefs.actShowSignIns = !!signIns.checked; A.savePrefs();
        const chip = signIns.closest(".fchip");
        if (chip) chip.classList.toggle("is-set", !!signIns.checked);
        this.draw(el);
      });
      el.querySelector(".seg").addEventListener("click", e => {
        const b = e.target.closest("[data-amode]");
        if (!b) return;
        A.prefs.actMode = b.dataset.amode; A.savePrefs();
        $$("[data-amode]", el).forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        this.draw(el);
      });
      this.load(el);
    },
    async load(el, before) {
      const box = $("#act-results", el);
      let rows;
      try { rows = await A.api("GET", `/api/activity?limit=100${S.activity.action ? `&action=${encodeURIComponent(S.activity.action)}` : ""}${S.activity.entity ? `&entity=${encodeURIComponent(S.activity.entity)}` : ""}${before ? `&before=${encodeURIComponent(before)}` : ""}`); }
      catch (err) { box.innerHTML = errorCard(err.message); return; }
      if (!box.isConnected) return;
      actRows = before ? actRows.concat(rows) : rows;
      this.more = rows.length === 100 ? rows[rows.length - 1].id : null;
      this.draw(el);
    },
    draw(el) {
      const box = $("#act-results", el), all = actRows, rows = actVisible(all);
      if (!all.length) { box.innerHTML = `<div class="card">${empty("log", "No activity yet", S.activity.action || S.activity.entity ? "Nothing matches this filter." : "Changes, imports, exports and sign-ins will appear here.")}</div>`; $("#act-count", el).textContent = ""; return; }
      if (!rows.length) {
        box.innerHTML = `<div class="card">${empty("log", "No activity to show", "Sign-ins are hidden. Turn on Show sign-ins, or pick another filter.")}</div>`;
        $("#act-count", el).textContent = `0 of ${A.plural(all.length, "entry", "entries")} shown`;
        return;
      }
      const mode = actMode();
      const body = mode === "table" ? actTable(rows) : `<div class="card act-timeline tl-compact">${A.ui.timeline(actTimelineItems(rows), { days: true })}</div>`;
      box.innerHTML = `${body}${this.more ? `<div class="actions block-gap"><button type="button" class="btn ghost" id="act-more" data-before="${esc(this.more)}">Load older entries</button></div>` : ""}`;
      $("#act-count", el).textContent = rows.length === all.length
        ? A.plural(rows.length, "entry", "entries") + " shown"
        : `${rows.length} of ${A.plural(all.length, "entry", "entries")} shown`;
      const more = $("#act-more", box);
      if (more) more.addEventListener("click", () => this.load(el, more.dataset.before));
    }
  };

  // ================= settings (Admin): users, role permissions, match-score profile, AI assistance =================
  // Sections of the Settings page, grouped into tabs. The hash is #/settings/<section>: it opens the tab holding that section
  // and scrolls to it; the default is users. id is the section element's id.
  const SETTINGS_SECTIONS_BASE = () => {
    const intIcon = "sliders";
    return [["users", "Users", "user", "set-users"], ["permissions", "Role permissions", "lock", "set-perms"], ["profile", "Match-score profile", "sliders", "set-profile"], ["ai", "AI assistance", "ai", "set-ai"], ["agreements", "Agreement reminders", "clock", "set-agr"], ["backup", "Backup and restore", "download", "set-backup"], ["datamodel", "Data model", "board", "set-dm"], ["security", "Security", "lock", "set-sec"], ["integrations", "Integrations", intIcon, "set-int"]];
  };
  // The Company profile section is appended only when its flag is on; with it off, Settings has
  // exactly the base sections. FOR-28 S1: in-app icons (not external-link) for Connections sections.
  const SETTINGS_SECTIONS = () => SETTINGS_SECTIONS_BASE()
    .concat(A.db && A.db.companyProfile ? [["companyknowledge", "Company profile", "sliders", "set-company-knowledge"]] : []);
  // FOR-28 S1: four tabs (General, People, Security, Connections). Each tab links to its first section (no new routes).
  // The optional Company profile section folds into General when its flag is on.
  const SETTINGS_TABS_BASE = () => [["General", "sliders", ["profile", "ai", "agreements", "datamodel", "backup"]], ["People", "user", ["users", "permissions"]], ["Security", "lock", ["security"]], ["Connections", "list", ["integrations"]]];
  const SETTINGS_TABS = () => {
    const tabs = SETTINGS_TABS_BASE().map(([label, ic, keys]) => [label, ic, keys.slice()]);
    if (A.db && A.db.companyProfile) tabs[0][2].splice(1, 0, "companyknowledge");
    return tabs;
  };
  const SETTINGS_HELP = {
    users: "Add people, change their role, and unlock or reset their sign-in.",
    permissions: "Choose what each role can do.",
    profile: "The NAICS codes, set-asides and vehicles behind every match score.",
    companyknowledge: "Your company's capabilities, past performance and key people, kept in one place for your team. Separate from the match-score profile.",
    ai: "Whether AI help is on, and how much of today's limit is used. Counted by the server.",
    agreements: "How many days before a teaming agreement or NDA expires its renewal follow-up is added to Follow-ups due.",
    security: `Sign-in rules for everyone: two-step sign-in (MFA) and single sign-on. Your own password and MFA are in <a href="#/account">Account security</a>.`,
    datamodel: "Extra fields on partners, contacts and pursuits, shown in forms and on record pages.",
    backup: "Download every table as one JSON file, or replace all CRM data from one.",
    integrations: "SAM.gov and GovWin feeds. Each stays off until its key is set on the server."
  };
  const COMPANY_KNOWLEDGE_FIELDS = [
    { key: "capabilities", label: "Capabilities", rows: 4, placeholder: "e.g. Cloud migration, data analytics, cybersecurity assessments for civilian agencies" },
    { key: "pastPerformance", label: "Past performance", rows: 4, placeholder: "e.g. Contract name, agency, period, value range, and outcome — one per line" },
    { key: "certifications", label: "Certifications", rows: 3, placeholder: "e.g. ISO 9001, CMMI Level 3, small business designations" },
    { key: "keyPeople", label: "Key people", rows: 3, placeholder: "e.g. Name — role — years of experience — clearance" },
    { key: "differentiators", label: "Differentiators", rows: 3, placeholder: "e.g. What sets your team apart on similar work" },
    { key: "voiceTone", label: "Voice and tone", rows: 2, placeholder: "e.g. Plain, confident, specific; avoid jargon" }
  ];
  const canViewCompanyKnowledge = () => !!(A.user && (A.user.role === "Admin" || A.user.role === "Editor" || A.user.role === "Manager"));
  const USER_ROLES = ["Admin", "Manager", "Editor", "Member", "Viewer"];
  const settingsKey = () => { const k = location.hash.replace(/^#\/?/, "").split(/[?]/)[0].split("/")[1] || ""; return SETTINGS_SECTIONS().some(x => x[0] === k) ? k : "users"; };
  const AI_NOTE = "Makes no outside calls unless an Admin enables AI help, which sends pasted notice text or pursuit details to Anthropic or OpenRouter.";
  A.views.settings = {
    title: "Settings",
    async render(el) {
      if (!A.can("manageUsers")) {
        const limited = [];
        if (A.db && A.db.companyProfile && canViewCompanyKnowledge()) limited.push(["companyknowledge", "Company profile", "sliders", "set-company-knowledge"]);
        if (limited.length) {
          const key = (() => { const k = location.hash.replace(/^#\/?/, "").split(/[?]/)[0].split("/")[1] || ""; return limited.some(x => x[0] === k) ? k : limited[0][0]; })();
          const cur = limited.find(x => x[0] === key) || limited[0];
          el.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>${limited.length > 1 ? "Account settings available for your role." : "Company facts for your team."}</p></div></div>
            <nav class="set-tabs" aria-label="Settings sections"><ul>${limited.map(([k, label, ic]) => `<li><a href="#/settings/${esc(k)}"${k === cur[0] ? ' aria-current="page"' : ""}>${icon(ic)}<span>${esc(label)}</span></a></li>`).join("")}</ul></nav>
            <div class="set-panel">${limited.filter(x => x[0] === cur[0]).map(([k, label, , sid]) =>
              `<section class="card set-sec set-main" id="${esc(sid)}" aria-labelledby="${esc(sid)}-h"><div class="card-head"><div class="set-title"><h2 id="${esc(sid)}-h" tabindex="-1">${esc(label)}</h2><p class="set-help">${SETTINGS_HELP[k]}</p></div></div>${
                `<div id="company-knowledge-editor">${A.ui && A.ui.skeleton ? A.ui.skeleton("text", { count: 3, label: "Loading company knowledge…" }) : '<p class="muted small">Loading…</p>'}</div>`
              }</section>`
            ).join("")}</div>`;
          if (cur[0] === "companyknowledge") await this.companyKnowledge(el);
          return;
        }
        el.innerHTML = `<div class="page-head"><div><h1>Settings</h1></div></div><div class="card">${empty("user", "Only Admins can manage users", "Ask an Admin to add people or change roles.")}</div>`; return;
      }
      const key = settingsKey();
      const sections = SETTINGS_SECTIONS(), tabs = SETTINGS_TABS();
      const tab = tabs.find(t => t[2].includes(key));
      const action = {
        users: `<button type="button" class="btn sm" data-action="new-user">${icon("plus")}New user</button>`,
        datamodel: A.can("manageSchema") ? `<button type="button" class="btn sm" data-action="new-field">${icon("plus")}New field</button>` : ""
      };
      const skelRow = (kind, lbl) => (A.ui && A.ui.skeleton ? A.ui.skeleton(kind, { count: 3, label: lbl }) : '<p class="muted small">Loading…</p>');
      const body = { users: `<div id="user-results">${skelRow("table", "Loading users…")}</div>`, permissions: `<div id="perm-results">${skelRow("table", "Loading permissions…")}</div>`, profile: `<div id="profile-editor"></div>`, companyknowledge: `<div id="company-knowledge-editor">${skelRow("text", "Loading company knowledge…")}</div>`, ai: `<div id="ai-usage">${skelRow("text", "Loading AI usage…")}</div>`, agreements: `<div id="agr-settings">${skelRow("text", "Loading agreement settings…")}</div>`, backup: `<div id="backup-tools"></div>`, datamodel: `<div id="dm-results">${skelRow("table", "Loading data model…")}</div>`, security: `<div id="sec-results">${skelRow("text", "Loading security settings…")}</div>`, integrations: `<div id="int-results">${skelRow("cards", "Loading integrations…")}</div>` };
      const section = k => {
        const [, label, , sid] = sections.find(x => x[0] === k);
        return `<section class="card set-sec set-main" id="${esc(sid)}" aria-labelledby="${esc(sid)}-h"><div class="card-head"><div class="set-title"><h2 id="${esc(sid)}-h" tabindex="-1">${esc(label)}</h2><p class="set-help">${SETTINGS_HELP[k]}</p></div>${action[k] || ""}</div>${body[k]}</section>`;
      };
      el.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>Only Admins see this page</p></div></div>
        <nav class="set-tabs" aria-label="Settings sections"><ul>${tabs.map(([label, ic, keys]) => `<li><a href="#/settings/${esc(keys[0])}"${keys === tab[2] ? ' aria-current="page"' : ""}>${icon(ic)}<span>${esc(label)}</span></a></li>`).join("")}</ul></nav>
        <div class="set-panel">${tab[2].map(section).join("")}</div>`;
      const load = {
        profile: () => this.profile(el), companyknowledge: () => this.companyKnowledge(el), users: () => this.users(el), permissions: () => this.perms(el), backup: () => this.backup(el),
        datamodel: () => this.dataModel(el), security: () => (A.securitySettings ? A.securitySettings(el) : null),
        integrations: () => (A.integrationsSettings ? A.integrationsSettings(el) : null), ai: () => this.aiUsage(el), agreements: () => this.agreements(el)
      };
      await Promise.all(tab[2].map(k => load[k]()));
      // Scrolled once the sections above it have their full height.
      if (key !== tab[2][0] && settingsKey() === key) {
        const h = $(`#${sections.find(x => x[0] === key)[3]}-h`, el);
        if (h && h.isConnected && h.scrollIntoView) h.scrollIntoView({ block: "start" });
      }
    },
    async agreements(el) {
      const box = $("#agr-settings", el);
      if (!box) return;
      let data;
      try { data = await A.api("GET", "/api/settings/agreements"); } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      if (!box.isConnected) return;
      const fid = A.uid("agr");
      box.innerHTML = `<p class="small muted">When a teaming agreement or NDA has an expiration or renewal date, a follow-up linked to the partner is added to Follow-ups due this many days before it, so a new agreement can be executed in time. Each agreement date gets one follow-up; a changed date gets a new one. Consortium memberships are not included.</p>
        <form class="agr-form" novalidate><div class="field"><label for="${esc(fid)}-days" class="lbl">Days before expiration</label>
          <input type="number" id="${esc(fid)}-days" name="reminderDays" min="1" max="${esc(data.maxDays)}" step="1" inputmode="numeric" value="${esc(data.reminderDays)}" required aria-describedby="${esc(fid)}-help">
          <p class="help" id="${esc(fid)}-help">Default ${esc(data.defaultDays)}. From 1 to ${esc(data.maxDays)} days.</p></div>
          <button type="submit" class="btn">Save</button><p class="small agr-status" role="status"></p></form>`;
      const form = $(".agr-form", box), status = $(".agr-status", box), input = $("input[name=reminderDays]", box);
      form.addEventListener("submit", async e => {
        e.preventDefault();
        status.classList.remove("err-text");
        try {
          const out = await A.api("PUT", "/api/settings/agreements", { reminderDays: input.value.trim() });
          A.db.agreements = { reminderDays: out.reminderDays };
          if (out.created) { try { await A.refresh(); } catch (err) { /* the next page load picks it up */ } }
          const msg = `Saved. Follow-ups now come ${A.plural(out.reminderDays, "day")} before an agreement expires.${out.created ? ` ${A.plural(out.created, "new follow-up")} added.` : ""}`;
          status.textContent = msg; A.announce(msg);
        } catch (err) { status.textContent = (err.data && err.data.fields && err.data.fields.reminderDays) || err.message; status.classList.add("err-text"); }
      });
    },
    // Restore is two calls: a dry run that checks the file and returns row counts, then the real one with the typed phrase.
    backup(el) {
      const box = $("#backup-tools", el);
      if (!box) return;
      // Default server limit is 6 MB on the compact request body. With client files enabled, restore accepts up to 32 MiB (file blobs).
      const fid = A.uid("bk"), PHRASE = "RESTORE", MAX_FILE_BYTES = 32 * 1024 * 1024;
      const MAX_BODY_BYTES = (A.db && A.db.clientFilesEnabled) ? (32 * 1024 * 1024 - 1024) : (6 * 1024 * 1024 - 1024);
      const LABELS = { __proto__: null, role_permissions: "Role permissions", settings: "Settings", custom_fields: "Custom fields", company_profile: "Match-score profile", team: "Team members", import_batches: "Import batches", pursuit_import_batches: "Pursuit import batches", partners: "Partners", contacts: "Contacts", client_folders: "Client folders", client_files: "Client files", client_file_chunks: "Client file chunks", pursuits: "Pursuits", contracts: "Contracts", task_orders: "Task orders", sam_searches: "SAM.gov searches", sam_notices: "SAM.gov notices imported", responses: "Respond-by items", followups: "Follow-ups", ai_suggestions: "AI fit suggestions", partner_contributions: "Capabilities contributed", agreement_reminders: "Agreement reminders", roadmap_items: "Roadmap items", proposal_templates: "Proposal templates", pursuit_proposals: "Proposal sections" };
      box.innerHTML = `<div class="bk-block"><h3>Export all</h3>
          <p class="small muted bk-intro">Downloads one JSON file with every table: records, Respond-by, follow-ups, imports, settings, role permissions, users (without passwords) and the activity log. Sign-in sessions and password hashes are never included. The export is recorded in the activity log.</p>
          ${A.db && A.db.clientFilesEnabled ? `<p class="small muted bk-intro">Client files are in the download while they add up to 20 MB or less. Past that the download leaves them out, and restoring it keeps the files already on this site.</p>` : ""}
          <a class="btn" href="/api/backup/export" download data-backup-export>${icon("download")}Download backup (JSON)</a></div>
        <div class="bk-block"><h3>Restore from a backup</h3>
          <p class="small muted bk-intro">Replaces all CRM data with the file's copy, in one step: if any row fails, nothing changes. Users, passwords, sessions, the activity log and AI usage are kept as they are, so everyone keeps their sign-in and role, and you stay signed in as Admin.</p>
          <div class="field bk-file"><label for="${esc(fid)}-file">Backup file</label><input type="file" id="${esc(fid)}-file" accept="application/json,.json" data-backup-file></div>
          <p class="small bk-status" role="status"></p>
          <div class="bk-preview" hidden></div></div>`;
      const status = (text, bad) => { const s = $(".bk-status", box); if (!s) return; s.textContent = text; s.classList.toggle("err-text", !!bad); };
      const preview = $(".bk-preview", box);
      let backup = null;
      // The browser downloads the link itself, so the identity check has to pass before the link is followed.
      let confirmed = false;
      $("[data-backup-export]", box).addEventListener("click", async e => {
        if (confirmed) { confirmed = false; return; }
        const link = e.currentTarget;
        e.preventDefault();
        try { confirmed = await A.ensureIdentity(); } catch (err) { return A.toast(err.message); }
        if (confirmed) link.click();
      });
      $("[data-backup-file]", box).addEventListener("change", async e => {
        const file = e.target.files && e.target.files[0];
        backup = null; preview.hidden = true; preview.innerHTML = "";
        if (!file) return status("");
        if (file.size > MAX_FILE_BYTES) return status("This file is too large to restore here.", true);
        try { backup = JSON.parse(await file.text()); } catch (err) { return status("This file is not valid JSON.", true); }
        if (new Blob([JSON.stringify({ backup, confirm: PHRASE })]).size > MAX_BODY_BYTES) { backup = null; return status("This file is too large to restore here.", true); }
        status("Checking the file…");
        let check;
        try {
          // Asked first, so a large file is not sent twice.
          if (!(await A.ensureIdentity())) { backup = null; e.target.value = ""; return status("Not confirmed, so the file was not checked.", true); }
          check = await A.api("POST", "/api/backup/restore", { backup, dryRun: true });
        } catch (err) { backup = null; return status(err.message, true); }
        if (!box.isConnected) return;
        const when = check.exportedAt ? new Date(check.exportedAt) : null;
        const cleared = Number(check.cleared) || 0;
        status(`The file checks out${when && !isNaN(when) ? `: exported ${when.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}` : ""}.${cleared ? ` ${A.fmtNum(cleared)} ${cleared === 1 ? "link points" : "links point"} to records the file does not have and will be cleared.` : ""}${check.keepFiles ? " This backup left client files out, so the files on this site stay as they are, apart from files for clients the backup does not have." : ""} Review what changes, then confirm.`);
        preview.innerHTML = `<div class="table-wrap table-card"><table class="bk-table"><caption class="sr-only">Rows now and after restoring</caption>
            <thead><tr><th scope="col">Table</th><th scope="col" class="num">Now</th><th scope="col" class="num">After restore</th></tr></thead>
            <tbody>${Object.keys(check.incoming).map(t => `<tr><th scope="row">${esc(LABELS[t] || t)}</th><td class="num">${esc(A.fmtNum(check.current[t]))}</td><td class="num">${esc(A.fmtNum(check.incoming[t]))}</td></tr>`).join("")}</tbody></table></div>
          <div class="bk-confirm"><div class="field"><label for="${esc(fid)}-confirm">Type <strong>${esc(PHRASE)}</strong> to replace all CRM data</label>
            <input type="text" id="${esc(fid)}-confirm" autocomplete="off" spellcheck="false" data-backup-confirm></div>
            <button type="button" class="btn danger" data-backup-restore disabled>${icon("upload")}Restore backup</button></div>`;
        preview.hidden = false;
        const input = $("[data-backup-confirm]", preview), go = $("[data-backup-restore]", preview);
        input.addEventListener("input", () => { go.disabled = input.value.trim() !== PHRASE; });
        go.addEventListener("click", async () => {
          if (!backup || input.value.trim() !== PHRASE) return;
          go.disabled = true; input.disabled = true;
          status("Restoring…");
          try {
            await A.api("POST", "/api/backup/restore", { backup, confirm: PHRASE });
            try { await A.refresh(); } catch (err) { /* the next page load picks it up */ }
            const ok = "Backup restored. Users and sign-ins were not changed.";
            A.toast(ok); A.announce(ok);
            if (box.isConnected) { this.backup(el); status(ok); }
          } catch (err) {
            status(err.message, true);
            go.disabled = false; input.disabled = false;
          }
        });
      });
    },

    // ---------- custom fields ---------- (Settings > Data model; Admin only on the server too)
    async dataModel(el) {
      const box = $("#dm-results", el);
      if (!box) return;
      let data;
      try { data = await A.api("GET", "/api/custom-fields"); } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      if (!box.isConnected) return;
      this.fields = data.fields;
      const entity = this.dmEntity || "partners", max = data.max || 30;
      const rows = this.fields.filter(d => d.entity === entity).sort((a, b) => (!!a.archivedAt - !!b.archivedAt) || a.sortOrder - b.sortOrder);
      const active = rows.filter(d => !d.archivedAt);
      const flag = (on, label) => (on ? A.ui.tag(label, { plain: true }) : "");
      const tabs = [["partners", "Partners"], ["contacts", "Contacts"], ["pursuits", "Pursuits"]];
      box.innerHTML = `<div class="dm-head"><div class="seg" role="group" aria-label="Record type">${tabs.map(([k, label]) => `<button type="button" class="btn ghost sm" data-dm-entity="${esc(k)}" aria-pressed="${k === entity ? "true" : "false"}">${esc(label)}</button>`).join("")}</div>
          <p class="small muted dm-count" role="status">${esc(`${A.fmtNum(active.length)} of ${A.fmtNum(max)} active fields`)}</p></div>
        <p class="small muted dm-intro">Custom fields appear under "Custom" in the add and edit forms, and in a "Custom fields" card on record pages. Archiving hides a field but keeps its values; the type and key never change.</p>
        ${rows.length ? `<div class="table-wrap table-card"><table class="dm-table"><caption class="sr-only">${esc(`Custom fields on ${entity}`)}</caption>
          <thead><tr><th scope="col">Order</th><th scope="col">Field</th><th scope="col">Type</th><th scope="col" class="hide-sm">Shown</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
          ${rows.map(d => {
            const i = active.indexOf(d);
            return `<tr${d.archivedAt ? ' class="closed"' : ""}><td class="dm-order">${d.archivedAt ? "" : `<button type="button" class="icon-btn sm bare" data-action="move-field" data-id="${esc(d.id)}" data-dir="-1" aria-label="${esc(`Move ${d.label} up`)}"${i === 0 ? " disabled" : ""}>${icon("arrowUp")}</button><button type="button" class="icon-btn sm bare" data-action="move-field" data-id="${esc(d.id)}" data-dir="1" aria-label="${esc(`Move ${d.label} down`)}"${i === active.length - 1 ? " disabled" : ""}>${icon("arrowDown")}</button>`}</td>
              <td><strong>${esc(d.label)}</strong>${d.required ? ` ${A.ui.tag("Required", { tone: "info", plain: true })}` : ""}${d.archivedAt ? ` ${A.ui.tag("Archived", { tone: "neutral" })}` : ""}<div class="line2 mono">${esc(d.key)}</div>${d.help ? `<div class="line2">${esc(d.help)}</div>` : ""}</td>
              <td>${A.ui.tag(cfTypeLabel(d.type), { plain: true })}${d.options.length ? `<div class="line2">${esc(A.plural(d.options.filter(o => !o.archived).length, "option"))}</div>` : ""}</td>
              <td class="hide-sm"><div class="tags-cell">${flag(d.showOnRecord, "Record")}${flag(d.showInList, "List")}${flag(d.searchable, "Search")}</div></td>
              <td class="act"><div class="row-actions">${d.archivedAt ? `<button type="button" class="btn ghost sm" data-action="restore-field" data-id="${esc(d.id)}">Restore</button>`
                : `<button type="button" class="btn ghost sm" data-action="edit-field" data-id="${esc(d.id)}">Edit</button><button type="button" class="btn ghost sm" data-action="archive-field" data-id="${esc(d.id)}">Archive</button>`}</div></td></tr>`;
          }).join("")}</tbody></table></div>` : `<div class="card">${empty("board", "No custom fields yet", "Add a field to capture something the built-in fields do not cover.")}</div>`}`;
      $$("[data-dm-entity]", box).forEach(b => b.addEventListener("click", () => { this.dmEntity = b.dataset.dmEntity; this.dataModel(el); }));
    },
    // ---------- end custom fields ----------
    async aiUsage(el) {
      const box = $("#ai-usage", el);
      let u;
      try { u = await A.api("GET", "/api/ai/usage"); } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      if (!box.isConnected) return;
      const n = x => A.fmtNum(Number(x || 0)), cost = Number(u.last30.approxCostUsd || 0);
      const used = Number(u.today.calls || 0), cap = Math.max(Number(u.dailyCap || 0), 0), pct = cap ? Math.min(100, Math.round((used / cap) * 100)) : 0;
      box.innerHTML = `<div class="ai-status"><span class="lbl">Status</span>${A.ui.tag(u.enabled ? "Enabled" : "Off", { tone: u.enabled ? "ok" : "neutral" })}</div>
        <div class="meter-wrap"><div class="meter-top"><span id="ai-meter-l" class="lbl">Today's calls</span><span class="small muted">${esc(n(used))} of ${esc(n(cap))}</span></div>
          <div class="meter${pct >= 90 ? " is-high" : ""}" role="progressbar" aria-labelledby="ai-meter-l" aria-valuemin="0" aria-valuemax="${esc(cap)}" aria-valuenow="${esc(Math.min(used, cap))}" aria-valuetext="${esc(`${n(used)} of ${n(cap)} calls used today`)}"><span class="meter-bar" style="width:${esc(pct)}%"></span></div></div>
        <dl class="kv">
          <dt>Today</dt><dd>${esc(n(u.today.calls))} of ${esc(n(u.dailyCap))} calls, ${esc(n(u.today.inputTokens))} input / ${esc(n(u.today.outputTokens))} output tokens</dd>
          <dt>Last 30 days</dt><dd>${esc(n(u.last30.calls))} ${u.last30.calls === 1 ? "call" : "calls"}, ${cost > 0 && cost < 0.01 ? `under ${esc(A.fmtMoney(0.01))}` : `about ${esc(A.fmtMoney(cost))}`}</dd>
        </dl>
        ${u.enabled ? "" : '<p class="small muted ai-note">Off: AI is not set up on the server yet. Whoever runs the server can turn it on.</p>'}
        <p class="small muted ai-note">The daily limit resets at midnight UTC. Costs are estimates from token counts.</p>
        <p class="small muted ai-note" data-ai-data-note>${esc(AI_NOTE)}</p>`;
    },
    async users(el) {
      const box = $("#user-results", el);
      if (!box) return;
      let users;
      try { users = await A.api("GET", "/api/users"); } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      if (!box.isConnected) return;
      const userActs = u => {
        const btn = (label, attrs, danger) => `<button type="button" class="row-act${danger ? " danger" : ""}" data-id="${esc(u.id)}" ${attrs}>${esc(label)}</button>`;
        const items = [];
        if (u.lockedUntil) items.push(btn("Unlock", `data-action="user-patch" data-patch='{"unlock":true}'`));
        // The resets are for other people; your own password and MFA are changed on the Account security page.
        if (u.id === A.user.id) items.push(`<a class="row-act" href="#/account">Account security</a>`);
        else items.push(btn("Reset password", `data-action="reset-password" data-email="${esc(u.email)}"`));
        if (u.mfa && u.id !== A.user.id) items.push(btn("Reset MFA", `data-action="reset-mfa" data-email="${esc(u.email)}"`, true));
        if (u.id !== A.user.id && !(u.isOwner && u.active)) items.push(btn(u.active ? "Deactivate" : "Reactivate", `data-action="user-patch" data-email="${esc(u.email)}" data-patch='{"active":${!u.active}}'`, !!u.active));
        return `<div class="row-actions">${items.join("")}</div>`;
      };
      box.innerHTML = `<div class="table-wrap table-card"><table><caption class="sr-only">Users</caption><thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>
        ${users.map(u => `<tr><td><div class="user-cell"><span class="avatar" aria-hidden="true">${esc(A.initials(u.name))}</span><div><div class="user-name"><strong>${esc(u.name)}</strong><span class="user-tags">${u.id === A.user.id ? A.ui.tag("You", { plain: true }) : ""}${u.isOwner ? A.ui.tag("Owner", { tone: "info", plain: true, title: "Account owner: sees everyone's activity. Set by whoever runs the server." }) : ""}</span></div><div class="line2">${esc(u.email)}</div></div></div></td>
          <td><select class="role-select is-${esc(String(u.role).toLowerCase())}" data-role-for="${esc(u.id)}" aria-label="Role for ${esc(u.name)}"${u.isOwner && u.role === "Admin" ? " disabled" : ""}>${USER_ROLES.map(r => `<option${r === u.role ? " selected" : ""}>${r}</option>`).join("")}</select></td>
          <td><div class="user-status">${u.lockedUntil ? A.ui.tag(`Locked until ${new Date(u.lockedUntil).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`, { tone: "bad" }) : u.active ? A.ui.tag("Active", { tone: "ok" }) : A.ui.tag("Deactivated", { tone: "neutral" })}${u.mfa ? A.ui.tag("MFA", { tone: "ok", plain: true, title: "Two-step sign-in is on" }) : ""}${u.sso ? A.ui.tag("SSO", { tone: "info", plain: true, title: "Linked to single sign-on" }) : ""}</div></td>
          <td class="act">${userActs(u)}</td></tr>`).join("")}
        </tbody></table></div>`;
      const sub = $("#set-users .set-help", el), on = users.filter(u => u.active).length, off = users.length - on;
      if (sub) sub.textContent = `${SETTINGS_HELP.users} ${A.fmtNum(on)} active${off ? `, ${A.fmtNum(off)} deactivated` : ""}.`;
      $$("[data-role-for]", box).forEach(s => s.addEventListener("change", () => patchUser(s.dataset.roleFor, { role: s.value })));
    },
    async perms(el) {
      const box = $("#perm-results", el);
      let m;
      try { m = await A.api("GET", "/api/permissions"); } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
      if (!box.isConnected) return;
      const NOUN = { __proto__: null, create: "create records", edit: "edit records", delete: "delete records", import: "import CSV files", importPursuits: "import opportunities", export: "export CSV files", viewActivity: "view the activity log", editProfile: "edit the match-score profile", read: "view records", manageUsers: "manage users", resetPasswords: "reset passwords", backup: "back up and restore", manageSchema: "manage custom fields", editRoadmap: "edit the company roadmap", viewTeam: "see everyone's pursuits" };
      const fid = A.uid("perm");
      const control = (r, role) => {
        const v = r.allowed[role], on = v !== false;
        const what = `${role} can ${NOUN[r.key] || r.label.toLowerCase()}`;
        const note = v === "own" ? `<span class="perm-note">${esc(r.note || "own records only")}</span>` : "";
        return `<label class="perm-toggle"><input type="checkbox" data-role="${esc(role)}" data-cap="${esc(r.key)}"${on ? " checked" : ""}><span class="sr-only">${esc(what)}${v === "own" ? ", own records only" : ""}</span></label>${note}`;
      };
      const cell = (r, role) => `<td class="c">${control(r, role)}</td>`;
      // The same controls again, one card per role, for narrow screens. CSS shows either the table or the cards, and a change
      // in one is copied to its twin, so gather() reads the same values from both.
      const roleCards = () => `<div class="perm-roles">${m.roles.map((role, i) => `<section class="perm-role" aria-labelledby="${esc(`${fid}-role-${i}`)}">
          <div class="perm-role-head"><h3 class="perm-role-name" id="${esc(`${fid}-role-${i}`)}">${A.ui.tag(role, { tone: role === "Admin" ? "info" : "neutral", plain: true })}</h3></div>
          <ul class="perm-role-list">${m.rows.map(r => `<li><span class="perm-cap">${esc(r.label)}</span><span class="perm-val">${control(r, role)}</span></li>`).join("")}</ul></section>`).join("")}</div>`;
      const msg = (text, bad) => { const s = $(".perm-status", box); if (!s) return; s.textContent = text; s.classList.toggle("err-text", !!bad); };
      const draw = (data, status) => {
        m = data;
        box.innerHTML = `<div class="perm-head"><p class="small muted perm-intro" id="${esc(fid)}-intro">Defaults keep Viewer read-only, Manager on records only, and Admin with every permission. Admins can change any role's permissions. The account owner always keeps full access. Changes apply on each person's next request. Members can only edit or delete their own records when that right is granted.</p>
          <div class="perm-tools">${m.customized ? '<span class="badge b-purple">Customized</span>' : ""}<button type="button" class="btn ghost sm" data-perm-reset${m.customized ? "" : " disabled"}>Reset to defaults</button></div></div>
          <p class="small perm-status" role="status"></p>
          <div class="table-wrap table-card"><table class="perm-table" aria-describedby="${esc(fid)}-intro"><caption class="sr-only">What each role can do</caption>
          <thead><tr><th scope="col">Capability</th>${m.roles.map(r => `<th scope="col" class="c">${A.ui.tag(r, { tone: r === "Admin" ? "info" : "neutral", plain: true })}</th>`).join("")}</tr></thead>
          <tbody>${m.rows.map(r => `<tr><th scope="row">${esc(r.label)}</th>${m.roles.map(role => cell(r, role)).join("")}</tr>`).join("")}</tbody></table></div>
          ${roleCards()}`;
        if (status) msg(status.text, status.bad);
        $$("input[data-cap]", box).forEach(inp => inp.addEventListener("change", () => {
          $$("input[data-cap]", box).forEach(o => { if (o !== inp && o.dataset.role === inp.dataset.role && o.dataset.cap === inp.dataset.cap) o.checked = inp.checked; });
          run("PUT", "/api/permissions", { overrides: gather() });
        }));
        $("[data-perm-reset]", box).addEventListener("click", () => A.confirm({
          title: "Reset permissions?", confirmLabel: "Reset", danger: false,
          message: "Put every role back to the built-in defaults? Anything you changed in this table is undone.",
          onConfirm: () => run("POST", "/api/permissions/reset")
        }));
      };
      const busy = on => {
        const t = $(".perm-table", box);
        if (t) t.setAttribute("aria-busy", on ? "true" : "false");
        $$("input, button", box).forEach(x => { if (on) { x.dataset.wasOff = x.disabled ? "1" : ""; x.disabled = true; } else if (x.dataset.wasOff !== undefined) x.disabled = x.dataset.wasOff === "1"; });
      };
      const gather = () => {
        const out = {};
        $$("input[data-cap]", box).forEach(inp => {
          const row = m.rows.find(r => r.key === inp.dataset.cap), role = inp.dataset.role;
          if (row && inp.checked !== (row.defaults[role] !== false)) (out[role] ||= {})[row.key] = inp.checked;
        });
        return out;
      };
      const run = async (method, url, body) => {
        const was = document.activeElement && document.activeElement.dataset ? { role: document.activeElement.dataset.role, cap: document.activeElement.dataset.cap } : {};
        const refocus = () => {
          if (!was.cap) return;
          const same = $$("input[data-cap]", box).filter(i => i.dataset.role === was.role && i.dataset.cap === was.cap);
          const n = same.find(i => i.getClientRects().length) || same[0];
          if (n) n.focus();
        };
        busy(true);
        try {
          const next = await A.api(method, url, body);
          // Buttons follow the saved grid: pull this session's capabilities again (the same call as at boot).
          try { await loadMe(); renderQuickCreate(); } catch (e) { /* keep the last capabilities */ }
          if (!box.isConnected) return;
          const ok = "Saved. Changes apply on each person's next request.";
          draw(next, { text: ok }); refocus();
          A.toast("Permissions saved"); A.announce(ok);
        } catch (err) {
          const text = permSaveError(err);
          let fresh = m;
          try { fresh = await A.api("GET", "/api/permissions"); } catch (e) { /* keep the last matrix */ }
          if (!box.isConnected) return;
          draw(fresh, { text, bad: true }); refocus();
          A.announce(text);
        }
      };
      draw(m);
    },
    async companyKnowledge(el) {
      const box = $("#company-knowledge-editor", el);
      if (!box) return;
      let data;
      try { data = await A.api("GET", "/api/company-knowledge"); }
      catch (err) { box.textContent = ""; const p = document.createElement("p"); p.className = "small err-text"; p.textContent = (err && err.message) || "Could not load company profile."; box.appendChild(p); return; }
      if (!box.isConnected) return;
      const k = data.knowledge || {};
      const canEdit = !!data.canEdit;
      const fid = A.uid("ck");
      box.textContent = "";
      const form = document.createElement("form");
      form.className = "form";
      form.id = fid;
      form.noValidate = true;
      const intro = document.createElement("p");
      intro.className = "form-intro";
      intro.textContent = "A shared reference for your team. Each site keeps its own profile.";
      form.appendChild(intro);
      if (!canEdit) {
        const note = document.createElement("p");
        note.className = "callout small";
        note.textContent = "Read-only for your role. Ask an Admin to update these fields.";
        form.appendChild(note);
      }
      const fieldsEmpty = () => COMPANY_KNOWLEDGE_FIELDS.every(f => !String((form.elements[f.key] && form.elements[f.key].value) || k[f.key] || "").trim());
      // FOR-27b B3: when every narrative field is empty and the viewer can edit, prompt them to start filling in.
      let emptyPrompt = null;
      if (canEdit && COMPANY_KNOWLEDGE_FIELDS.every(f => !String(k[f.key] || "").trim())) {
        emptyPrompt = document.createElement("p");
        emptyPrompt.className = "callout small ck-empty-prompt";
        emptyPrompt.textContent = "Start with Capabilities and Past performance.";
        form.appendChild(emptyPrompt);
      }
      const grid = document.createElement("div");
      grid.className = "form-grid";
      COMPANY_KNOWLEDGE_FIELDS.forEach(f => {
        const wrap = document.createElement("div");
        wrap.className = "field full";
        wrap.dataset.field = f.key;
        const lab = document.createElement("label");
        lab.className = "lbl";
        lab.htmlFor = `${fid}-${f.key}`;
        lab.textContent = f.label;
        const ta = document.createElement("textarea");
        ta.id = `${fid}-${f.key}`;
        ta.name = f.key;
        ta.rows = f.rows;
        ta.maxLength = 4000;
        ta.placeholder = f.placeholder;
        ta.value = k[f.key] || "";
        ta.readOnly = !canEdit;
        ta.disabled = !canEdit;
        wrap.appendChild(lab);
        wrap.appendChild(ta);
        grid.appendChild(wrap);
      });
      form.appendChild(grid);
      if (emptyPrompt) {
        form.addEventListener("input", () => {
          if (!emptyPrompt || !emptyPrompt.isConnected) return;
          if (!fieldsEmpty()) emptyPrompt.hidden = true;
          else emptyPrompt.hidden = false;
        });
      }
      if (canEdit) {
        const actions = document.createElement("div");
        actions.className = "actions";
        const btn = document.createElement("button");
        btn.type = "submit";
        btn.className = "btn";
        btn.appendChild(document.createTextNode("Save company profile"));
        actions.appendChild(btn);
        const stamp = document.createElement("span");
        stamp.className = "small muted";
        stamp.setAttribute("data-stamp", "");
        const who = k.updatedByEmail || "";
        const when = k.updatedAt ? String(k.updatedAt).slice(0, 10) : "";
        stamp.textContent = who && when ? `Last updated ${when} by ${who}` : (when ? `Last updated ${when}` : "");
        actions.appendChild(stamp);
        form.appendChild(actions);
        form.addEventListener("submit", e => {
          e.preventDefault();
          const body = {};
          COMPANY_KNOWLEDGE_FIELDS.forEach(f => { body[f.key] = form.elements[f.key].value; });
          btn.disabled = true;
          A.api("PUT", "/api/company-knowledge", body)
            .then(() => { A.toast("Company profile saved"); A.announce("Company profile saved"); if (box.isConnected) this.companyKnowledge(el); })
            .catch(err => { btn.disabled = false; A.toast(errorText(err)); });
        });
      } else {
        const stamp = document.createElement("p");
        stamp.className = "small muted";
        const who = k.updatedByEmail || "";
        const when = k.updatedAt ? String(k.updatedAt).slice(0, 10) : "";
        stamp.textContent = who && when ? `Last updated ${when} by ${who}` : (when ? `Last updated ${when}` : "No company profile saved yet.");
        form.appendChild(stamp);
      }
      box.appendChild(form);
    },
    profile(el) {
      const box = $("#profile-editor", el), pr = A.db.profile, fid = A.uid("prof"), stamp = profileStamp(pr);
      const values = profileValues(pr);
      box.innerHTML = `<form class="form" id="${esc(fid)}" novalidate>
          <p class="form-intro">These settings feed the <strong>${A.demoMode() ? "sample scoring model" : "scoring model"}</strong> behind every match score. ${A.demoMode() ? "It runs on a fictional company and is not advice." : "It is a guide, not advice."} Saving rescores every pursuit and is recorded in the activity log.</p>
          <div class="form-summary" role="alert" hidden></div>
          <div class="form-grid set-profile-grid">${SETTINGS_PROFILE_ORDER().map(f => A.fieldHTML(f, values, `${fid}-${f.name}`)).join("")}</div>
          <div class="actions profile-actions"><button type="submit" class="btn">${icon("check")}Save and rescore</button><span class="small muted" data-stamp>${esc(stamp)}</span></div>
        </form>`;
      const form = $("form", box), summary = $(".form-summary", form), submit = $("button[type=submit]", form);
      const setErr = (name, msg) => {
        const wrap = form.querySelector(`[data-field="${name}"]`), err = $(".err", wrap);
        err.textContent = msg || ""; err.hidden = !msg;
        wrap.classList.toggle("invalid", !!msg);
        $$("textarea, input", wrap).forEach(x => x.setAttribute("aria-invalid", msg ? "true" : "false"));
      };
      form.addEventListener("input", e => { const w = e.target.closest("[data-field]"); if (w && w.classList.contains("invalid")) setErr(w.dataset.field, ""); });
      form.addEventListener("submit", e => {
        e.preventDefault();
        // Set-aside eligibilities are kept as-is (not wiped) when the field is hidden (SET_ASIDES_ENABLED off).
        const v = { naicsText: form.elements.naicsText.value, setAsides: SA() ? $$('input[name="setAsides"]:checked', form).map(i => i.value) : pr.setAsides.slice(), vehiclesText: form.elements.vehiclesText.value };
        const errors = Object.assign(Object.fromEntries(PROFILE_FIELDS().filter(f => f.max && v[f.name].length > f.max).map(f => [f.name, `Keep it under ${f.max} characters.`])), profileErrors(v));
        PROFILE_FIELDS().forEach(f => setErr(f.name, errors[f.name]));
        const bad = Object.keys(errors);
        summary.hidden = !bad.length;
        if (bad.length) {
          summary.textContent = bad.length === 1 ? "Please fix the highlighted field." : `Please fix the ${bad.length} highlighted fields.`;
          const first = form.querySelector(".field.invalid textarea, .field.invalid input");
          if (first) first.focus();
          return;
        }
        submit.disabled = true;
        saveProfile(v).then(msg => { A.toast(msg); A.announce(msg); if (box.isConnected) this.profile(el); })
          .catch(err => { submit.disabled = false; A.toast(errorText(err)); });
      });
    }
  };
  const refreshUsers = () => (A.route() === "settings" ? A.views.settings.users($("#view")) : A.render());
  // ---------- custom fields ---------- (Data model actions)
  const dmReload = async msg => {
    try { await A.refresh(); } catch (e) { /* keep the last data */ }
    if (A.route() === "settings") await A.views.settings.dataModel($("#view"));
    if (msg) { A.toast(msg); A.announce(msg); }
  };
  const dmRun = async (method, url, body, msg) => {
    try { await A.api(method, url, body); closeTopDialog(); await dmReload(msg); return true; }
    catch (err) { A.toast(errorText(err)); return false; }
  };
  // Options are edited one per line as "Label", or "value: Label" to keep an existing value; "[archived]" at the end archives one.
  const optsToText = opts => opts.map(o => o.value + ": " + o.label + (o.archived ? " [archived]" : "")).join("\n");
  const textToOpts = text => text.split("\n").map(l => l.trim()).filter(Boolean).map(l => {
    const archived = /\s*\[archived\]$/i.test(l), line = l.replace(/\s*\[archived\]$/i, "");
    const m = /^([a-z][a-z0-9_]{1,39}):\s*(.+)$/.exec(line);
    return Object.assign(m ? { value: m[1], label: m[2] } : { label: line }, archived ? { archived: true } : {});
  });
  const FLAG_OPTS = [{ value: "required", label: "Required" }, { value: "showOnRecord", label: "Show on record page" }, { value: "showInList", label: "Show in list" }, { value: "searchable", label: "Include in search" }];
  const fieldDialog = def => {
    const entity = def ? def.entity : A.views.settings.dmEntity || "partners";
    const hasOpts = t => t === "select" || t === "multiselect";
    A.formDialog({
      title: def ? "Edit custom field" : "New custom field", submitLabel: def ? "Save changes" : "Add field",
      draftKey: def ? ["custom-field", def.entity, def.key].join(":") : ["custom-field", entity, "new"].join(":"),
      intro: def ? `${esc(cfTypeLabel(def.type))} field, key <span class="mono">${esc(def.key)}</span>. The type and key cannot change.` : `Adds a field to every ${esc(entity.replace(/s$/, ""))}. The type and key cannot change later.`,
      values: def ? { label: def.label, help: def.help, type: def.type, optionsText: optsToText(def.options), flags: FLAG_OPTS.map(f => f.value).filter(k => def[k]) } : { type: "text", flags: ["showOnRecord"] },
      fields: [
        { name: "label", label: "Label", required: true, max: 60, full: true },
        def ? null : { name: "type", label: "Type", type: "select", options: CF_TYPES.map(([value, label]) => ({ value, label })) },
        { name: "optionsText", label: "Options", type: "textarea", rows: 5, full: true, help: "One per line. To retire an option that is in use, add [archived] after it.", showIf: x => hasOpts(def ? def.type : x.type) },
        { name: "help", label: "Help text", max: 200, full: true },
        { name: "flags", label: "Settings", type: "checks", options: FLAG_OPTS, full: true }
      ].filter(Boolean),
      onSubmit: x => {
        const type = def ? def.type : x.type, flags = x.flags || [];
        const body = { label: x.label, help: x.help };
        FLAG_OPTS.forEach(f => { body[f.value] = flags.includes(f.value); });
        if (hasOpts(type)) body.options = textToOpts(x.optionsText || "");
        if (!def) Object.assign(body, { entity, type });
        dmRun(def ? "PATCH" : "POST", def ? `/api/custom-fields/${encodeURIComponent(def.id)}` : "/api/custom-fields", body, def ? "Field saved" : "Field added");
        return false;
      }
    });
  };
  const dmGet = id => (A.views.settings.fields || []).find(d => d.id === id);
  actions["new-field"] = () => fieldDialog(null);
  actions["edit-field"] = id => { const d = dmGet(id); if (d) fieldDialog(d); };
  actions["archive-field"] = id => {
    const d = dmGet(id);
    if (d) A.confirm({ title: "Archive this field?", confirmLabel: "Archive", danger: false, message: `"${esc(d.label)}" is hidden from forms and record pages. Its values are kept, and restoring the field shows them again.`, onConfirm: () => dmRun("POST", `/api/custom-fields/${encodeURIComponent(id)}/archive`, {}, "Field archived") });
  };
  actions["restore-field"] = id => dmRun("POST", `/api/custom-fields/${encodeURIComponent(id)}/restore`, {}, "Field restored");
  actions["move-field"] = async (id, el) => {
    const d = dmGet(id);
    if (!d) return;
    const list = (A.views.settings.fields || []).filter(x => x.entity === d.entity && !x.archivedAt).sort((a, b) => a.sortOrder - b.sortOrder);
    const i = list.indexOf(d), j = i + Number(el.dataset.dir);
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    try { for (const [n, f] of list.entries()) if (f.sortOrder !== n) await A.api("PATCH", `/api/custom-fields/${encodeURIComponent(f.id)}`, { sortOrder: n }); }
    catch (err) { A.toast(errorText(err)); }
    await dmReload("Order saved");
  };
  // ---------- end custom fields ----------
  async function patchUser(id, body) {
    try { await A.api("PATCH", `/api/users/${id}`, body); A.toast("User updated"); }
    catch (err) { A.toast(err.message); }
    refreshUsers();
  }
  // Only the Settings users table renders these actions, and only with these keys; role changes go through its select.
  const USER_PATCH_KEYS = ["unlock", "active"];
  actions["user-patch"] = (id, el) => {
    if (!el.closest("#user-results")) return;
    let patch;
    try { patch = JSON.parse(el.dataset.patch); } catch (e) { return; }
    if (!patch || typeof patch !== "object" || !Object.keys(patch).length || !Object.keys(patch).every(k => USER_PATCH_KEYS.includes(k))) return;
    if ("active" in patch) {
      const on = !!patch.active, email = el.dataset.email || "this user";
      A.confirm({
        title: on ? "Reactivate user?" : "Deactivate user?", confirmLabel: on ? "Reactivate" : "Deactivate", danger: !on,
        message: on
          ? `Turn <strong>${esc(email)}</strong> back on so they can sign in again?`
          : `Deactivate <strong>${esc(email)}</strong>? They cannot sign in until someone reactivates them.`,
        onConfirm: () => patchUser(id, patch)
      });
      return;
    }
    patchUser(id, patch);
  };
  actions["reset-password"] = (id, el) => {
    if (!el.closest("#user-results")) return;
    const email = el.dataset.email;
    A.confirm({
      title: "Reset password?", confirmLabel: "Reset password", danger: false,
      message: `Create a new temporary password for <strong>${esc(email)}</strong>? Their current password stops working, any lockout is cleared, and they are signed out everywhere.`,
      onConfirm: async () => {
        let out;
        try { out = await A.api("POST", `/api/users/${encodeURIComponent(id)}/reset-password`); } catch (err) { A.toast(err.message); return; }
        showTempPassword(email, out.tempPassword);
      }
    });
  };
  // The temporary password lives only in this dialog's input and is cleared when the dialog closes.
  function showTempPassword(email, tempPassword) {
    A.openDialog({
      title: "Temporary password", className: "modal-sm",
      body: `<p class="small dlg-lead">New password for <strong>${esc(email)}</strong>:</p>
        <div class="temp-pw"><input type="text" readonly class="mono" aria-label="Temporary password" autocomplete="off" spellcheck="false">
          <button type="button" class="btn ghost" data-copy>${icon("copy")}Copy</button></div>
        <p class="callout small block-gap">${icon("user")}<span>Shown once. Share it directly, not by email.</span></p>`,
      footer: `<button type="button" class="btn" data-close>Done</button>`,
      onMount: dlg => {
        const input = $("input", dlg);
        input.value = tempPassword;
        tempPassword = "";
        input.addEventListener("focus", () => input.select());
        $("[data-copy]", dlg).addEventListener("click", async () => {
          input.select();
          try { await navigator.clipboard.writeText(input.value); } catch (e) { document.execCommand("copy"); }
          A.toast("Copied to the clipboard");
        });
        dlg.addEventListener("close", () => { input.value = ""; }, { once: true });
        input.focus();
      },
      onClose: () => refreshUsers()
    });
    A.announce("Temporary password created");
  }
  actions["new-user"] = () => A.formDialog({
    title: "New user", submitLabel: "Create user", values: { role: "Member" },
    intro: `Share the starting password with the person directly, not by email.${A.demoMode() ? " Use fictional people only in Phase 1." : ""}`,
    fields: [
      { name: "name", label: "Full name", required: true, max: 120 },
      { name: "email", label: "Email", type: "email", required: true, max: 200, autocomplete: "off" },
      { name: "role", label: "Role", type: "select", options: USER_ROLES },
      { name: "password", label: "Starting password", type: "password", required: true, help: "At least 12 characters.", autocomplete: "new-password" }
    ],
    validate: x => (x.password && x.password.length < 12 ? { password: "Use at least 12 characters." } : {}),
    onSubmit: x => {
      A.api("POST", "/api/users", x).then(() => { closeTopDialog(); A.toast(`Created ${x.email}`); refreshUsers(); }).catch(err => A.toast(errorText(err)));
      return false;
    }
  });

  // ================= our profile (inputs to the server-side match score) =================
  // Shared by the "Our profile" dialog and the inline editor on Settings.
  const codeList = t => String(t || "").split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
  const ELIGIBILITY = A.SET_ASIDES.filter(x => x !== "Full and Open" && x !== "Not applicable");
  const PROFILE_FIELDS_ALL = [
    { name: "naicsText", label: "Our capabilities (NAICS codes)", type: "textarea", rows: 4, full: true, max: 400, placeholder: "541512", help: "6-digit codes, one per line or separated by commas. A code in the same 4-digit industry group earns half points." },
    { name: "setAsides", label: "Set-aside eligibilities", type: "checks", full: true, options: ELIGIBILITY },
    { name: "vehiclesText", label: "Contract vehicles we hold", type: "textarea", rows: 2, full: true, max: 400, help: "One per line. Vehicles held by partners are read from the Partners page." }
  ];
  // Hidden (not deleted) when SET_ASIDES_ENABLED is off: the stored eligibilities are left untouched (see saveProfile).
  const PROFILE_FIELDS = () => PROFILE_FIELDS_ALL.filter(f => f.name !== "setAsides" || SA());
  // Settings lays the profile out in two columns: the two text lists side by side, the eligibility checkboxes across the bottom.
  const SETTINGS_PROFILE_ORDER = () => ["naicsText", "vehiclesText", "setAsides"].filter(n => n !== "setAsides" || SA())
    .map(n => { const f = PROFILE_FIELDS_ALL.find(x => x.name === n); return { ...f, full: n === "setAsides" }; });
  const profileValues = pr => ({ naicsText: pr.naics.join("\n"), setAsides: pr.setAsides.slice(), vehiclesText: pr.vehicles.join("\n") });
  const profileStamp = pr => (pr.updatedAt ? `Last saved ${fmtStamp(pr.updatedAt)}${pr.updatedBy ? ` by ${pr.updatedBy}` : ""}.` : "");
  const profileErrors = v => {
    const bad = codeList(v.naicsText).filter(c => !/^\d{6}$/.test(c));
    return bad.length ? { naicsText: `NAICS codes are 6 digits. Check ${bad.slice(0, 3).join(", ")}.` } : {};
  };
  /** Saves the profile, refreshes the cache and resolves with a message saying how many scores changed.
   *  When the set-aside field is hidden, v.setAsides is never collected, so the stored eligibilities are kept as-is. */
  const saveProfile = async v => {
    const body = { naics: codeList(v.naicsText), setAsides: Object.prototype.hasOwnProperty.call(v, "setAsides") ? v.setAsides : A.db.profile.setAsides.slice(), vehicles: String(v.vehiclesText || "").split("\n").map(x => x.trim()).filter(Boolean) };
    const out = await A.api("PUT", "/api/profile", body);
    await A.refresh();
    const n = out.rescored.length;
    return out.changed.length ? `Profile saved. ${n ? A.plural(n, "match score") + " changed." : "No match scores changed."}` : "No changes to save.";
  };
  actions["edit-profile"] = () => {
    const pr = A.db.profile;
    const stamp = profileStamp(pr);
    if (!A.can("editProfile")) {
      A.openDialog({
        title: "Our profile", className: "modal-form",
        body: `<p class="form-intro">These settings feed the <strong>${A.demoMode() ? "sample scoring model" : "scoring model"}</strong> behind every match score. Only Admins and Editors can change them.</p>
          <dl class="detail-grid">${row("NAICS codes", esc(pr.naics.join(", ")))}${SA() ? row("Set-aside eligibilities", esc(pr.setAsides.join(", "))) : ""}${row("Contract vehicles we hold", esc(pr.vehicles.join(", ")))}</dl>
          ${stamp ? `<p class="small muted note-gap">${esc(stamp)}</p>` : ""}`,
        footer: `<button type="button" class="btn ghost" data-close>Close</button>`
      });
      return;
    }
    A.formDialog({
      title: "Our profile", submitLabel: "Save and rescore",
      intro: `These settings feed the <strong>${A.demoMode() ? "sample scoring model" : "scoring model"}</strong> behind every match score. ${A.demoMode() ? "It runs on a fictional company and is not advice." : "It is a guide, not advice."} The server rescores every pursuit when you save, and the change is recorded in the activity log.${stamp ? ` <span class="muted">${esc(stamp)}</span>` : ""}`,
      values: profileValues(pr),
      fields: PROFILE_FIELDS(),
      validate: profileErrors,
      onSubmit: v => {
        saveProfile(v).then(msg => { closeTopDialog(); A.render(); A.toast(msg); A.announce(msg); }).catch(err => A.toast(errorText(err)));
        return false;
      }
    });
  };

  // ================= follow-ups (dashboard rows) =================
  // The owner of a follow-up may complete it even when their role edits only their own records (same rule as the server).
  A.fuCompleteRec = f => (A.user && f.ownerUser != null && f.ownerUser === A.user.id ? { createdBy: A.user.id } : f);
  A.fuOwnerName = f => f.ownerName || (f.owner ? A.member(f.owner).name : "");
  const fuRows = (list, opts = {}) => list.length ? `<ul class="rows">${list.map(f => {
    const c = A.get("contact", f.contact), p = A.get("pursuit", f.pursuit), pa = f.partner ? A.get("partner", f.partner) : null;
    const bits = [esc(f.type)];
    if (pa && opts.partner !== false) bits.push(esc(pa.name));
    if (c && opts.contact !== false) bits.push(`<button type="button" class="link-btn" data-action="open-contact" data-id="${esc(c.id)}">${esc(c.name)}</button>`);
    if (p && opts.pursuit !== false) bits.push(`<button type="button" class="link-btn" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button>`);
    if (opts.owner !== false) bits.push(esc(f.ownerName || (f.owner ? A.member(f.owner).name : "")));
    const owned = !!A.user && f.ownerUser != null && f.ownerUser === A.user.id;
    const mod = A.can("edit", owned ? { createdBy: A.user.id } : f), edit = A.can("edit", f);
    return `<li class="${f.done ? "done" : ""}">
      <button type="button" class="check-btn" data-action="toggle-followup" data-id="${esc(f.id)}" aria-pressed="${esc(f.done)}" aria-label="${f.done ? "Mark not done" : "Mark done"}: ${esc(f.text)}"${mod ? "" : ' disabled title="Read-only for your role"'}>${icon("check")}</button>
      <div class="grow"><div class="line1">${esc(f.text)}</div><div class="line2">${bits.join(" · ")}</div></div>
      ${f.done ? `<span class="when">Done ${esc(A.fmtDate(f.doneOn || f.due))}</span>` : when(f.due)}${edit ? `<button type="button" class="icon-btn sm bare" data-action="fu-edit" data-id="${esc(f.id)}" aria-label="Edit follow-up: ${esc(f.text)}" title="Edit">${icon("edit")}</button>` : ""}
    </li>`;
  }).join("")}</ul>` : "";
  // FOR-28 FU3: toast with Undo for a few seconds after marking done (restores via the same done API).
  actions["toggle-followup"] = async (id, btn) => {
    const f = A.get("followup", id);
    if (!f) return;
    const wasDone = !!f.done;
    const nextDone = !wasDone;
    // Focus Undo only when the person just activated the done control (never steal focus from a text field).
    const focusUndo = !!(btn && (btn.matches?.('[data-action="toggle-followup"]') || btn.closest?.('[data-action="toggle-followup"]')));
    try {
      await A.api("POST", `/api/followups/${encodeURIComponent(id)}/done`, { done: nextDone });
      await A.refresh();
      A.render();
      refreshPreview();
      const msg = nextDone ? "Follow-up done" : "Follow-up reopened";
      if (nextDone) {
        A.toast(msg, [{
          label: "Undo",
          run: () => { save(A.api("POST", `/api/followups/${encodeURIComponent(id)}/done`, { done: false }), "Follow-up reopened"); }
        }], { focusAction: focusUndo });
        A.announce("Follow-up done. Undo available.");
      } else {
        A.toast(msg);
        A.announce(msg);
      }
    } catch (err) {
      A.toast(errorText(err));
    }
  };

  // ================= dashboard (spec 5.1): header, KPI strip, three rows of cards on a 12-column grid =================
  // The server still sends GET /api/dashboard unchanged. Every card is a plain A.ui.card; Recent activity is the shared compact timeline.
  const dashSkeleton = () => `<div class="dash-skel" aria-busy="true"><p class="sr-only" role="status">Loading the dashboard…</p>
    <div class="skel-line skel-title" aria-hidden="true"></div>
    <div class="tiles kpi-strip" aria-hidden="true">${"<div class=\"tile skel-tile\"><div class=\"skel-line\"></div><div class=\"skel-line skel-value\"></div><div class=\"skel-line\"></div></div>".repeat(5)}</div>
    <div class="dash-grid" aria-hidden="true">${"<div class=\"card dash-a skel-card\"><div class=\"skel-line\"></div><div class=\"skel-line\"></div><div class=\"skel-line\"></div></div>".repeat(3)}</div></div>`;
  // Trend line for a KPI tile: hand-written inline SVG (no chart library), one point per week, oldest first. The line is the brand
  // indigo and the newest week carries the orange dot. The same numbers are in the aria-label and the caption, so nothing is chart-only.
  const sparkline = (values, label) => {
    const v = (values || []).map(n => Math.max(0, Number(n) || 0));
    if (v.length < 2) return "";
    const W = 120, H = 32, P = 4, max = Math.max(1, ...v), r1 = n => Math.round(n * 10) / 10;
    const pts = v.map((n, i) => [r1(P + (i * (W - 2 * P)) / (v.length - 1)), r1(H - P - (n / max) * (H - 2 * P))]);
    const line = pts.map(p => p.join(",")).join(" "), last = pts[pts.length - 1];
    const text = `${label}: ${v.map(n => A.fmtNum(n)).join(", ")}`;
    return `<svg class="spark" viewBox="${esc(`0 0 ${W} ${H}`)}" width="${esc(W)}" height="${esc(H)}" role="img" aria-label="${esc(text)}"><title>${esc(text)}</title>` +
      `<polygon class="spark-area" points="${esc(`${P},${H - P} ${line} ${W - P},${H - P}`)}"/><polyline class="spark-line" points="${esc(line)}"/>` +
      `<circle class="spark-dot" cx="${esc(last[0])}" cy="${esc(last[1])}" r="3.5"/></svg>`;
  };
  // One KPI tile: label, big number, hint and, when the server sent weekly history for it, a trend line with a one-line caption.
  // tone "warn" adds a dot beside the label and a screen-reader note, so the state is never color only. `trend` is
  // { values, label, caption }; `slot` keeps an empty trend row so every tile in the strip has the same shape.
  const kpiTile = (o) => {
    const dot = o.warn ? `<span class="kpi-dot" aria-hidden="true"></span>` : "", note = o.warn ? `<span class="sr-only"> (needs attention)</span>` : "";
    const t = o.trend, spark = t ? sparkline(t.values, t.label) : "";
    const trend = spark ? `<div class="kpi-trend" data-chart-tip-title="${esc(o.label)}" data-chart-tip-value="${esc(t.caption)}" data-chart-tip-meta="${esc(`Weekly: ${(t.values || []).map(n => A.fmtNum(n)).join(" · ")}`)}" data-chart-tip-swatch="chart-bar-a">${spark}<div class="kpi-cap">${esc(t.caption)}</div></div>` : o.slot ? `<div class="kpi-trend" aria-hidden="true"></div>` : "";
    const inner = `<div class="label">${dot}${esc(o.label)}${note}</div><div class="value">${esc(o.value)}</div><div class="hint">${esc(o.hint)}</div>${trend}`;
    return o.href ? `<a class="tile ${o.warn ? "warn" : ""}" href="${esc(o.href)}">${inner}</a>` : `<div class="tile ${o.warn ? "warn" : ""}">${inner}</div>`;
  };
  // Pipeline by stage: one row per stage in board order, two horizontal bars per row (pursuit count, dollar value), each on its
  // own scale with the number printed beside it. Dollars follow the server's valuation rule: a $1 placeholder is counted and
  // named, never added to the total. Closed stages sit under their own "Closed" heading and are muted.
  const plBar = (n, max, closed) => `<svg class="pl-bar${closed ? " is-closed" : ""}" width="100%" height="8" aria-hidden="true" focusable="false"><rect class="pl-track" width="100%" height="8" rx="4"/>` +
    (n > 0 && max > 0 ? `<rect class="pl-fill" width="${esc(Math.max(2, Math.round((n / max) * 1000) / 10))}%" height="8" rx="4"/>` : "") + `</svg>`;
  const pipelineChart = stages => {
    const maxCount = Math.max(0, ...stages.map(s => s.count)), maxValue = Math.max(0, ...stages.map(s => s.value));
    const row = s => {
      const held = s.placeholders ? `<span class="pl-held" title="No value yet, IDIQ, GWAC or unfunded: counted, not added to the dollars">+ ${esc(A.fmtNum(s.placeholders))} not valued</span>` : "";
      return `<li class="pl-row${s.open ? "" : " is-closed"}"><span class="pl-stage">${esc(s.stage)}</span>` +
        `<span class="pl-m">${plBar(s.count, maxCount, !s.open)}<span class="pl-num"><span class="sr-only">Pursuits: </span>${esc(A.fmtNum(s.count))}</span></span>` +
        `<span class="pl-m">${plBar(s.value, maxValue, !s.open)}<span class="pl-num pl-money"><span class="sr-only">Value: </span>${esc(A.fmtMoney(s.value))}${held}</span></span></li>`;
    };
    const open = stages.filter(s => s.open), closed = stages.filter(s => !s.open);
    return `<ul class="pl-chart"><li class="pl-row pl-head" aria-hidden="true"><span>Stage</span><span>Pursuits</span><span>Value</span></li>${open.map(row).join("")}` +
      (closed.length ? `<li class="pl-sep">Closed</li>${closed.map(row).join("")}` : "") + `</ul>`;
  };
  // UX batch 2 D1: every dashboard card can fold to its head line. Empty cards start folded to one line that says what is
  // empty; on a phone the cards below the top row (Respond next, Follow-ups by default) start folded too. Each person's
  // choice per card is kept in localStorage (bd-dash-fold:<userId>). The KPI strip and Customize layout are untouched;
  // a saved layout that moves cards re-applies the phone default to cards the person has not folded or opened.
  const dashFoldKey = () => "bd-dash-fold:" + String((A.user && A.user.id) != null ? A.user.id : "anon");
  const dashCardLabel = sec => {
    const h = sec.querySelector("h2"), sub = h && h.querySelector(".sub");
    const t = h ? String(h.textContent || "") : "";
    return (sub ? t.replace(String(sub.textContent || ""), "") : t).replace(/\s+/g, " ").trim() || "Dashboard card";
  };
  const foldDashboard = el => {
    const grid = el.querySelector(".dash-grid");
    if (!grid || !A.ui.foldCards) return;
    const wraps = () => Array.from(grid.children).filter(w => w.classList && w.classList.contains("dash-a"));
    const cards = wraps().map((wrap, i) => {
      const section = wrap.querySelector("section.card");
      return section ? { section, wrap, id: section.id || section.getAttribute("aria-labelledby"), label: dashCardLabel(section), top: i < 2 } : null;
    }).filter(Boolean);
    const ctl = A.ui.foldCards(cards, { storageKey: dashFoldKey() });
    grid.addEventListener("dash-layout-applied", () => {
      const order = wraps().map(w => { const s = w.querySelector("section.card"); return s ? s.id || s.getAttribute("aria-labelledby") : ""; });
      ctl.forEach(c => c.setTop(order.indexOf(c.id) > -1 && order.indexOf(c.id) < 2));
    });
  };
  A.views.dashboard = {
    title: "Dashboard",
    async render(el) {
      if (!el.querySelector(".kpi-strip")) el.innerHTML = dashSkeleton();
      let d;
      try { d = await A.api("GET", "/api/dashboard"); } catch (err) { el.innerHTML = errorCard(err.message); return; }
      if (A.route() !== "dashboard") return;
      const c = d.counts;
      const h = new Date().getHours();
      const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
      // The AI number comes from the cached pursuit (the bootstrap data carries aiSuggestion); it is shown beside, never instead of, the official score.
      const aiTag = p => { const s = (A.get("pursuit", p.id) || p).aiSuggestion; return s && s.score != null ? A.ui.tag(`AI ${s.score}`, { ai: true, hollow: true, title: "AI suggestion (not the official score)" }) : ""; };
      const pursuitRow = (p, side) => `<li class="clickable-card"><div class="grow"><button type="button" class="title-btn card-open line1" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button><div class="line2">${esc(p.agency)} · ${esc(side === "best" ? p.stage : SA() ? `${p.role} · ${p.setAside || "No set-aside"}` : p.role)}</div></div>${side === "best" ? scoreBadge(p) + aiTag(p) + dueHTML(p) : stageBadge(p.stage) + when(p.due)}</li>`;
      // Follow-ups due: Mine (default) or the whole team. The choice is remembered in this browser.
      // An older server without followupsDueMine shows the team list with no toggle.
      const fuMineData = d.followupsDueMine || null;
      const fuKey = `bd-dash-fu-scope:${A.user && A.user.id}`;
      let fuScope = "team";
      if (fuMineData) { try { fuScope = localStorage.getItem(fuKey) === "team" ? "team" : "mine"; } catch (e) { fuScope = "mine"; } }
      const fuData = () => (fuScope === "mine" && fuMineData ? fuMineData : d.followupsDue);
      const fuBody = () => {
        const data = fuData(), list = data.items.map(f => A.get("followup", f.id) || f);
        const none = fuScope === "mine"
          ? empty("checkCircle", "You're all caught up", "None of your follow-ups are overdue or due in the next week.", "", true)
          : empty("checkCircle", "You're all caught up", "Nothing overdue or due in the next week.", "", true);
        return (fuRows(list) || none) + (data.total > list.length ? `<p class="small muted note-gap">+ ${esc(num(data.total - list.length))} more</p>` : "");
      };
      const fuSub = () => (fuScope === "mine" ? "yours, overdue and next 7 days" : `${A.can("viewTeam") ? "whole team" : "all you can see"}, overdue and next 7 days`);
      const fuSeg = fuMineData ? `<div class="seg seg-sm" role="group" aria-label="Whose follow-ups">${[["mine", "Mine"], ["team", "Team"]].map(([k, lbl]) => `<button type="button" data-fu-scope="${esc(k)}" aria-pressed="${esc(String(fuScope === k))}">${lbl}</button>`).join("")}</div>` : "";
      const card = (id, title, sub, body, extra = {}) => A.ui.card(Object.assign({ id, title, sub, bodyHtml: body }, extra));
      const acts = d.recentActivity.items.slice(0, 8);
      const num = A.fmtNum;
      // Weekly history from the server (team-wide counts). A dashboard payload without it renders the tiles as before.
      const tr = d.trends || null, slot = !!tr;
      const trend = (key, what, word) => {
        const values = tr && Array.isArray(tr[key]) ? tr[key] : null;
        if (!values) return null;
        const n = values.length, sum = values.reduce((a, b) => a + (Number(b) || 0), 0);
        return { values, label: `${what} per week, last ${n} weeks, oldest first`, caption: `${num(sum)} ${word} in ${n} weeks` };
      };
      const kpis = [
        { href: "#/pipeline", label: "Open pursuits", value: num(c.openPursuits), hint: `${num(c.prime)} as prime · ${num(c.sub)} as sub`, trend: trend("pursuitsCreated", "Pursuits created", "new"), slot },
        { href: "#/pipeline", label: "Responses due in 30 days", value: num(c.due30), hint: `${num(c.dueThisWeek)} this week`, slot },
        { href: "#/respond", label: "Respond-by: overdue or due in 24 h", value: num(c.respondUrgent), hint: A.plural(c.respondOpen, "open item"), warn: !!c.respondUrgent, trend: trend("responsesSent", "Responses sent", "sent"), slot },
        { label: "Overdue follow-ups", value: num(c.followupsOverdue), hint: `${num(c.followupsOpen)} open in total`, warn: !!c.followupsOverdue, trend: trend("followupsDone", "Follow-ups completed", "completed"), slot },
        { label: "Win rate, last 12 months", value: c.winRate === null ? "–" : num(c.winRate) + "%", hint: `${num(c.won)} won · ${num(c.lost)} lost`, trend: trend("pursuitsClosed", "Pursuits won or lost", "decided"), slot }
      ];
      const stages = Array.isArray(d.pipelineByStage) ? d.pipelineByStage : null;
      const openStages = stages ? stages.filter(s => s.open) : [];
      const sumOf = k => openStages.reduce((n, s) => n + s[k], 0);
      const pipelineCard = !stages ? "" : `<div class="dash-a dash-12">${card("d-stages", "Pipeline by stage", `${A.plural(sumOf("count"), "open pursuit")} · ${A.fmtMoney(sumOf("value"))} valued`,
        // One chart per card: the stage table already draws count and value bars, so the separate bar chart that
        // repeated the same counts above it is gone.
        stages.some(s => s.count) ? pipelineChart(stages) + `<p class="small muted note-gap">Prime efforts count the total contract value and sub efforts our work share. Pursuits with no value yet are counted but not added to the dollars.</p>`
          : empty("board", "No pursuits yet", "Add a pursuit to see the pipeline by stage.", "", true),
        { actionsHtml: `<a class="small" href="#/financial">Financials</a>` })}</div>`;
      const fyBuckets = Array.isArray(d.tcvByFy) ? d.tcvByFy : null;
      const fyCard = !fyBuckets ? "" : `<div class="dash-a dash-12">${card("d-fy", `${VL()} by fiscal year`, "open pursuits, US Federal FY (Oct–Sep)",
        fyBuckets.length && A.charts
          ? A.charts.barChart({
            title: `${VL()} and Target dollars by fiscal year`,
            compact: true,
            series: [{ label: VL(), cls: "chart-bar-a" }, { label: "Target $", cls: "chart-bar-b" }],
            buckets: fyBuckets.map(b => ({ label: b.label, values: [b.tcv, b.targetDollars] })),
            formatValue: A.fmtMoney
          })
          : empty("chart", "No fiscal-year data yet", `Add pursuits with due dates and values to see ${VL()} by fiscal year.`, "", true),
        { actionsHtml: `<a class="small" href="#/financial">Financials</a>` })}</div>`;
      el.innerHTML = `
        <div class="page-head"><div><h1>${greet}, ${esc(A.user.name.split(" ")[0])}</h1><p>${esc(A.fmtLong(A.TODAY))} · ${A.demoMode() ? "numbers below are computed by the server from the sample records." : "numbers below come from your pursuits."}</p></div>
          <div class="actions">${A.can("create") ? `<a class="btn ghost" href="#/respond">${icon("timer")}Respond-by queue</a><button type="button" class="btn" data-action="new-pursuit">${icon("plus")}New pursuit</button>` : ""}</div></div>
        <div class="tiles kpi-strip">${kpis.map(kpiTile).join("")}</div>
        <div class="dash-grid">
          <div class="dash-a dash-7">${A.respondCard ? A.respondCard(d.respondNext, d.respondGroups) : ""}</div>
          <div class="dash-a dash-5">${card("d-fu", "Follow-ups due", fuSub(),
            `<div data-fu-body>${fuBody()}</div>`,
            { actionsHtml: `${fuSeg}<a class="small" href="#/followups">Follow-ups</a>` })}</div>
          ${pipelineCard}
          ${fyCard}
          <div class="dash-a dash-6">${card("d-best", "Best matches", A.demoMode() ? "top 5 open, sample scoring model" : profileSparse() ? "top 5 open, rough until your NAICS codes are set" : "top 5 open, by match score",
            d.bestMatches.length ? `<ul class="rows">${d.bestMatches.map(p => pursuitRow(p, "best")).join("")}</ul><p class="small muted note-gap">${esc(SCORE_NOTE)}</p>` : empty("star", "No open pursuits to score", "Add a pursuit to see match scores.", "", true),
            { footerHtml: `<button type="button" class="link-btn small" data-action="edit-profile">Match-score profile</button>` })}</div>
          <div class="dash-a dash-6">${card("d-due", "Upcoming response deadlines", "next 30 days",
            d.upcoming.length ? `<ul class="rows">${d.upcoming.map(p => pursuitRow(p, "due")).join("")}</ul>` : empty("clock", "No deadlines in the next 30 days", "New pursuits with due dates show up here.", "", true),
            { actionsHtml: `<a class="small" href="#/pipeline">Pipeline</a>` })}</div>
          <div class="dash-a dash-12">${card("d-act", "Recent activity", d.recentActivity.scope === "team" ? "whole team" : "your changes",
            acts.length ? `<div class="tl-compact">${A.ui.timeline(activityItems(acts), { empty: "No recent activity" })}</div>` : empty("log", "No recent activity", "Changes you make will show up here.", "", true),
            { footerHtml: A.can("viewActivity") ? `<a class="small" href="#/activity">Activity log</a>` : "" })}</div>
        </div>`;
      if (A.db && A.db.clientsEnabled && A.layoutDnd && A.layoutDnd.attachDashboardLayout) {
        A.layoutDnd.attachDashboardLayout(el);
      }
      foldDashboard(el);
      const fuCard = el.querySelector("#d-fu");
      if (fuCard) fuCard.querySelectorAll("[data-fu-scope]").forEach(b => b.addEventListener("click", () => {
        fuScope = b.dataset.fuScope === "team" ? "team" : "mine";
        try { localStorage.setItem(fuKey, fuScope); } catch (e) { /* private mode: not remembered */ }
        fuCard.querySelectorAll("[data-fu-scope]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        const body = fuCard.querySelector("[data-fu-body]");
        if (body) body.innerHTML = fuBody();
        const sub = fuCard.querySelector(".card-head .sub");
        if (sub) sub.textContent = fuSub();
      }));
    }
  };

  // ================= record pages (spec 5.3, 5.5, 5.6): #/pursuit/<id>, #/partner/<id>, #/contact/<id> =================
  // Client-side routes only: the record comes from the bootstrap cache, every action is an existing data-action, and Edit, Move and
  // Delete still open the existing dialogs. A record that is not in the cache (deleted, or a bad link) gets a not-found state.
  const recordId = () => {
    const raw = (location.hash.split("/")[2] || "").split("?")[0];
    try { return decodeURIComponent(raw); } catch (e) { return ""; }
  };
  const REC_BACK = { __proto__: null, pursuit: ["pursuits", "Pursuits", "board"], partner: ["partners", "Partners", "partners"], contact: ["contacts", "Contacts", "user"] };
  const backLink = kind => `<a class="rec-back" href="#/${esc(REC_BACK[kind][0])}">${icon("back")}<span class="sr-only">Back to </span>${esc(REC_BACK[kind][1])}</a>`;
  const recLink = (kind, id, label) => `<a class="rec-link" href="${esc(recordHref(kind, id))}">${esc(label)}</a>`;
  const recAct = (action, id, ic, label) => `<button type="button" class="rec-act" data-action="${esc(action)}" data-id="${esc(id)}"><span class="rec-act-ic" aria-hidden="true">${icon(ic)}</span><span class="rec-act-lbl">${esc(label)}</span></button>`;
  // Overflow menu: Delete is the only item, behind the same permission as everywhere else (partners/contacts).
  const recMore = (action, id, label) => `<div class="menu-wrap rec-more"><button type="button" class="rec-act" id="rec-more-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="rec-more-menu"><span class="rec-act-ic" aria-hidden="true">${icon("more")}</span><span class="rec-act-lbl">More</span></button>` +
    `<div class="menu" id="rec-more-menu" role="menu" aria-label="More actions" hidden><button type="button" class="menu-item danger" role="menuitem" tabindex="-1" data-action="${esc(action)}" data-id="${esc(id)}">${icon("trash")}${esc(label)}</button></div></div>`;
  // FOR-28 P7: pursuit Delete is a direct action (More had only one item). The AI menu holds the AI suggestion; Ask AI is a box in the right column.
  const recDelete = (action, id, label) => `<button type="button" class="rec-act" data-action="${esc(action)}" data-id="${esc(id)}"><span class="rec-act-ic" aria-hidden="true">${icon("trash")}</span><span class="rec-act-lbl">${esc(label)}</span></button>`;
  const recAiMenuBtn = (id) => {
    if (!canAiScore()) return "";
    return `<button type="button" class="rec-act" data-action="pursuit-ai-menu" data-id="${esc(id)}" aria-haspopup="menu" aria-expanded="false"><span class="rec-act-ic" aria-hidden="true">${icon("ai")}</span><span class="rec-act-lbl">AI</span></button>`;
  };
  const recActions = (label, buttons) => (buttons.join("") ? `<div class="rec-actions" role="group" aria-label="${esc(label)}">${buttons.join("")}</div>` : "");
  const recNote = text => `<p class="rec-note small muted">${icon("lock")}<span>${esc(text)}</span></p>`;
  const recCard = (id, title, bodyHtml, extra = {}) => A.ui.card(Object.assign({ id, title, bodyHtml, collapsible: true }, extra));
  // Follow-ups linked to one record, open first; "Add follow-up" opens the form with this record already linked.
  const fuCard = (field, id, noun, opts) => {
    const fus = A.db.followups.filter(f => f[field] === id).sort((a, b) => (a.done - b.done) || A.byDate("due")(a, b));
    const add = A.can("create") ? `<button type="button" class="btn ghost sm fu-add" data-action="fu-new" data-${field}="${esc(id)}">${icon("plus")}Add follow-up</button>` : "";
    return recCard("rec-fus", "Follow-ups", (fuRows(fus, opts) || `<p class="muted small">No follow-ups for this ${esc(noun)}.</p>`) + add, { sub: A.plural(fus.filter(f => !f.done).length, "open follow-up") });
  };
  const recMissing = kind => {
    const noun = kind[0].toUpperCase() + kind.slice(1), [route, label, ic] = REC_BACK[kind];
    return `<div class="page-head"><div>${backLink(kind)}<h1>${esc(noun)} not found</h1></div></div>
      <div class="card">${empty(ic, `We could not find that ${kind}`, "It may have been deleted, or the link may be out of date.", `<a class="btn ghost" href="#/${esc(route)}">${icon("back")}Back to ${esc(label)}</a>`)}</div>`;
  };
  // History entries are { d, by, text }; the type only picks the icon, from the wording the server writes.
  const HIST_TYPES = [[/^stage moved/i, "stage"], [/^(created|imported)/i, "create"]];
  const historyItems = list => (list || []).map(h => ({ date: h.d, text: h.text, by: h.by ? A.member(h.by).name : "", type: (HIST_TYPES.find(([re]) => re.test(h.text || "")) || [])[1] }));
  const recTab = {};
  /** Opens a record page on one of its tabs (for example a pursuit's Proposal tab) the next time it renders. */
  A.setRecordTab = (kind, id, key) => { recTab[`${kind}:${id}`] = String(key); };
  // o: { kind, id, titleHtml, noteHtml, leftHtml, overviewHtml, tabs ([{ key, label, count, html }] shown after
  //      Overview), activityHtml (leave out for no Activity tab), rightHtml }
  // The title and the tabs run across the page. Under them, the open section on the left and a side column with leftHtml,
  // rightHtml and the small Ask AI box (AI_ASSISTANT_ENABLED) at the end.
  const askBox = (kind, id) => (A.aiAssistant && typeof A.aiAssistant.boxHtml === "function" ? A.aiAssistant.boxHtml(kind, id) : "");
  const recordPage = o => {
    const extra = (o.tabs || []).concat(o.activityHtml != null ? [{ key: "activity", label: "Activity", html: o.activityHtml }] : []);
    const hasTabs = extra.length > 0, saved = recTab[`${o.kind}:${o.id}`], tab = hasTabs && extra.some(t => t.key === saved) ? saved : "overview";
    const tabs = hasTabs ? `<div class="tabs-row">${A.ui.tabs({ id: "rec-tabs", label: "Record sections", selected: tab,
      tabs: [{ key: "overview", label: "Overview", panel: "rec-overview" }].concat(extra.map(t => ({ key: t.key, label: t.label, count: t.count, panel: `rec-${t.key}` }))) })}</div>` : "";
    const panel = (key, html) => `<div class="rec-panel" id="rec-${esc(key)}"${hasTabs ? ` role="tabpanel" aria-labelledby="rec-tabs-${esc(key)}"` : ""}${key === tab ? "" : " hidden"}>${html}</div>`;
    return `<div class="record-grid" data-kind="${esc(o.kind)}">
      <div class="rec-left"><section class="card rec-title" aria-labelledby="rec-name">${backLink(o.kind)}${o.titleHtml}</section>${o.noteHtml || ""}${tabs}</div>
      <div class="rec-main">${panel("overview", o.overviewHtml)}${extra.map(t => panel(t.key, t.html)).join("")}</div>
      <aside class="rec-right" aria-label="Summary">${o.leftHtml || ""}${o.rightHtml || ""}${askBox(o.kind, o.id)}</aside></div>`;
  };
  const bindRecord = (el, kind, id, onTab) => {
    A.ui.bindCards(el);
    A.ui.bindTimeline(el);
    const list = $("#rec-tabs", el);
    if (list) A.ui.bindTabs(list, key => {
      recTab[`${kind}:${id}`] = key;
      $$(".rec-panel", el).forEach(p => { p.hidden = p.id !== `rec-${key}`; });
      if (onTab) onTab(key);
    });
    const more = $("#rec-more-btn", el);
    if (more) bindMenu(more, $("#rec-more-menu", el));
  };
  // Financial values for one pursuit, with the value the Financial tab uses and the rule that picked it.
  const recFinancial = (p, canEdit) => recCard("rec-fin", "Value and odds",
    `<div class="fin-value"><strong class="${p.valuation.placeholder ? "fin-ph" : ""}">${esc(valueText(p.valuation))}</strong><span class="small muted">${esc(p.valuation.reason)}</span></div>` +
    A.ui.props([
      { label: "Contract / funding type", html: esc(p.contractType || "Standard") },
      { label: VL() === "TCV" ? "Total contract value (TCV)" : "Contract Value", html: p.totalValue ? esc(A.money(p.totalValue)) : "" },
      { label: "Ceiling", html: p.ceilingValue ? esc(A.money(p.ceilingValue)) : "" },
      { label: "Our work-share value", html: p.shareValue ? esc(A.money(p.shareValue)) : "" },
      { label: "Target %", html: esc(`${p.targetPct || "10"}%`) },
      { label: "Target $", html: p.valuation.placeholder ? '<span class="muted">Not counted</span>' : esc(A.fmtMoney(p.targetDollars || 0)) },
      { label: "Pwin", html: esc(pwinText(p)) },
      { label: "pGo", html: esc(pgoText(p)) },
      { label: "Weighted value", html: p.valuation.placeholder ? '<span class="muted">Not counted</span>' : esc(A.fmtMoney(p.weightedValue || 0)) },
      { label: "Forecast date", html: esc(forecastText(p)) }
    ], { editable: canEdit }),
    { actionsHtml: `<a class="small" href="#/financial">Financials</a>` });
  const copyValue = (text, what) => {
    const ok = () => A.toast(`${what} copied`), no = () => A.toast("This browser blocked copying. Select the text and copy it by hand.");
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, no); else no();
  };
  actions["copy-value"] = (id, el) => { if (el.dataset.copy) copyValue(el.dataset.copy, el.dataset.what || "Value"); };
  // Where an imported pursuit came from. The server stores only sam.gov links, and the link is checked again here before it is drawn.
  const sourceHTML = p => {
    const url = /^https:\/\/sam\.gov\/[A-Za-z0-9_\/%-]*$/.test(p.sourceUrl || "") ? p.sourceUrl : "";
    const label = p.sourceId ? `Notice ${p.sourceId}` : "Open on SAM.gov";
    return `${esc(p.source)}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}${icon("external")}</a>` : p.sourceId ? ` · ${esc(label)}` : ""}`;
  };

  // Capture details for one pursuit: where and when the work happens, whether it is a recompete, and who else is bidding.
  const recCapture = (p, canEdit) => {
    const pop = A.isISO(p.popStart) || A.isISO(p.popEnd)
      ? `${A.isISO(p.popStart) ? esc(A.fmtLong(p.popStart)) : "Start not set"} to ${A.isISO(p.popEnd) ? esc(A.fmtLong(p.popEnd)) : "end not set"}` : "";
    const comp = (p.competitors || []).length ? `<span class="chip-list">${p.competitors.map(c => `<span class="chip">${esc(c)}</span>`).join("")}</span>` : "";
    return recCard("rec-capture", "Capture", A.ui.props([
      { label: "Place of performance", html: esc(p.placeOfPerformance) },
      { label: "Period of performance", html: pop },
      { label: "New work or recompete", html: p.recompete ? esc(p.recompete) + (p.recompete === "Recompete" && p.incumbentContract ? `<span class="prop-more">Replaces ${esc(p.incumbentContract)}</span>` : "") : "" },
      { label: "Incumbent", html: esc(p.incumbent) },
      { label: "Competitors", html: comp }
    ], { editable: canEdit, emptyMode: "toggle", empty: "No capture details yet." }));
  };
  // The schedule from first notice to award, as one track across the top of the record. Past steps are filled, the next
  // one is marked, and steps with no date stay in place so it is clear what is still unknown.
  const SCHEDULE = [["rfiDate", "RFI or sources sought"], ["draftRfpDate", "Draft RFP"], ["rfpDate", "Final RFP"], ["qaCutoff", "Q&A cutoff"], ["due", "Response due"], ["awardDate", "Expected award"]];
  const recSchedule = (p, canEdit) => {
    const set = SCHEDULE.filter(([k]) => A.isISO(p[k])), open = A.isOpen(p);
    const next = open ? set.filter(([k]) => A.daysFrom(p[k]) >= 0 && !(k === "due" && !countsDown(p))).sort((a, b) => A.utc(p[a[0]]) - A.utc(p[b[0]]))[0] : null;
    const steps = SCHEDULE.map(([k, label]) => {
      if (!A.isISO(p[k])) return `<li class="sch-step is-unset"><span class="sch-dot" aria-hidden="true"></span><span class="sch-k">${esc(label)}</span><span class="sch-d">Not set</span></li>`;
      const n = A.daysFrom(p[k]), isNext = !!next && next[0] === k, late = k === "due" && n < 0 && countsDown(p);
      const rel = late ? `${A.plural(-n, "day")} late` : k === "due" && open && !countsDown(p) ? "Response in" : n === 0 ? "Today" : n === 1 ? "Tomorrow" : n > 1 ? `In ${A.plural(n, "day")}` : "Done";
      return `<li class="${esc(`sch-step${n < 0 || (k === "due" && !countsDown(p)) ? " is-done" : ""}${isNext ? " is-next" : ""}${late ? " is-late" : ""}`)}"${isNext ? ' aria-current="step"' : ""}><span class="sch-dot" aria-hidden="true"></span><span class="sch-k">${esc(label)}</span><span class="sch-d" title="${esc(A.fmtLong(p[k]))}">${esc(A.fmtDay(p[k]))}</span><span class="sch-r">${esc(rel)}</span></li>`;
    }).join("");
    return `<section class="card rec-schedule" id="rec-dates" aria-labelledby="rec-dates-h"><div class="sch-head"><h2 id="rec-dates-h">Schedule</h2>${canEdit && set.length < SCHEDULE.length ? `<button type="button" class="link-btn small" data-action="edit-pursuit" data-id="${esc(p.id)}">${set.length ? "Add the missing dates" : "Add dates"}</button>` : ""}</div><ol class="sch">${steps}</ol></section>`;
  };
  // The numbers people look for first, in one row under the stage steps. A missing Q&A cutoff links to the form for editors.
  const recNumbers = (p, canEdit) => {
    const v = p.valuation, held = !v || v.placeholder, pr = p.probability || {};
    const rel = iso => { const n = A.daysFrom(iso); return n < 0 ? `${A.plural(-n, "day")} late` : n === 0 ? "Today" : n === 1 ? "Tomorrow" : `In ${A.plural(n, "day")}`; };
    const hasDue = A.isISO(p.due), days = hasDue && countsDown(p) ? A.daysFrom(p.due) : null, hasQa = A.isISO(p.qaCutoff);
    const cells = [
      { k: "Value", v: v ? valueText(v) : "Not valued", hint: esc(held ? (p.totalValue ? `${VL()} ${A.money(p.totalValue)}, not counted` : "Not counted") : `${A.fmtMoney(p.weightedValue || 0)} weighted`) },
      { k: "Pwin", v: pwinText(p).split(" ")[0] || "Not set", hint: pr.pwinSource === "stage" ? "Stage default" : "" },
      { k: "Pgo", v: pgoText(p).split(" ")[0] || "Not set", hint: pr.pgoSource === "default" ? "Default" : "" },
      { k: "Due date", v: hasDue ? A.fmtDay(p.due) : "Not set", hint: days == null ? (hasDue && A.isOpen(p) ? "Response in" : "") : esc(rel(p.due)), cls: days == null ? "" : days < 0 ? "is-late" : days <= 7 ? "is-soon" : "" },
      { k: "Q&A cutoff", v: hasQa ? A.fmtDay(p.qaCutoff) : "Not set", hint: hasQa ? (A.isOpen(p) ? (A.daysFrom(p.qaCutoff) < 0 ? "Passed" : esc(rel(p.qaCutoff))) : "")
        : canEdit && A.isOpen(p) ? `<button type="button" class="link-btn" data-action="edit-pursuit" data-id="${esc(p.id)}">Add a date<span class="sr-only"> for the Q&amp;A cutoff</span></button>` : "" }
    ];
    return `<dl class="rec-nums">${cells.map(c => `<div${c.cls ? ` class="${esc(c.cls)}"` : ""}><dt>${esc(c.k)}</dt><dd>${esc(c.v)}</dd>${c.hint ? `<dd class="rec-num-hint">${c.hint}</dd>` : ""}</div>`).join("")}</dl>`;
  };

  // The open stages in order with this pursuit's place marked. Only while it is open; a closed one shows its outcome instead.
  const stagePath = p => {
    const at = (A.OPEN || []).indexOf(p.stage);
    if (at < 0) return "";
    return `<ol class="rec-path" aria-label="Pipeline stage">${A.OPEN.map((s, i) => `<li class="${i < at ? "is-done" : i === at ? "is-now" : "is-next"}"${i === at ? ' aria-current="step"' : ""}>${i < at ? icon("check") : ""}<span>${esc(s)}</span></li>`).join("")}</ol>`;
  };

  const copyBtn = (v, what) => `<button type="button" class="icon-btn sm bare" data-action="copy-value" data-copy="${esc(v)}" data-what="${esc(what)}" aria-label="${esc(`Copy ${what.toLowerCase()}`)}" title="Copy">${icon("copy")}</button>`;
  // What partner pa brings to pursuit x (one of their capabilities or free text), with an optional write-up link.
  const contribCell = (pa, x, canEdit) => {
    if (x.stage === "No-bid") return `<span class="muted small">Not pursued</span>`;
    const c = (pa.contributions || {})[x.id], edit = canEdit ? `<button type="button" class="icon-btn sm bare" data-action="edit-contribution" data-id="${esc(pa.id)}" data-pursuit="${esc(x.id)}" aria-label="${esc(`${c ? "Edit" : "Add"} the capability ${pa.name} contributed to ${x.title}`)}" title="${c ? "Edit" : "Add"}">${icon(c ? "edit" : "plus")}</button>` : "";
    const body = c ? `${c.capability ? `<span class="chip">${esc(c.capability)}</span>` : ""}${A.isHttpUrl(c.writeup) ? `<a class="contrib-link small" href="${esc(c.writeup)}" target="_blank" rel="noopener noreferrer">${icon("doc")}Technical write-up</a>` : ""}` : canEdit ? `<span class="not-set">Not set</span>` : `<span class="muted small">None recorded</span>`;
    return `<div class="contrib-cell"><div class="grow">${body}</div>${edit}</div>`;
  };

  A.views.pursuit = {
    title: "Pursuit",
    render(el) {
      const p = A.get("pursuit", recordId());
      if (!p) { el.innerHTML = recMissing("pursuit"); return; }
      document.title = `${p.title} · ${APP_NAME}`;
      const canEdit = A.can("edit", p), canDel = A.can("delete", p);
      const team = [p.prime].concat(p.partners).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
      const contacts = (p.contacts || []).map(id => A.get("contact", id) || { id, name: "", removed: true });
      const primeName = p.role === "Sub" && p.prime ? partnerName(p.prime) : "";
      const sub = [p.agency ? esc(p.agency) : "", esc(p.role === "Prime" ? "Prime" : primeName ? `Sub to ${primeName}` : "Sub"),
        p.solicitation ? `<span class="rec-sol"><span class="sr-only">Solicitation </span>${esc(p.solicitation)}${copyBtn(p.solicitation, "Solicitation number")}</span>` : ""].filter(Boolean).join("<span>·</span>");
      const path = stagePath(p), at = (A.OPEN || []).indexOf(p.stage);
      const titleHtml = `<div class="rec-top"><div class="grow"><h1 class="rec-name" id="rec-name">${esc(p.title)}</h1><p class="rec-sub">${sub}</p></div>
        <span class="rec-fit">${matchCell(p)}</span>
        ${recActions("Pursuit actions", [canEdit ? recAct("edit-pursuit", p.id, "edit", "Edit") : "", canEdit ? recAct("move-pursuit", p.id, "move", "Move stage") : "",
          recAiMenuBtn(p.id),
          canDel ? recDelete("delete-pursuit", p.id, "Delete") : ""])}</div>
        ${path}
        <p class="rec-facts"><span class="rec-stage">${A.ui.stageDot(p.stage)}</span>${p.phase && p.phase.days != null ? `<span title="${esc(phaseTitle(p))}">${esc(A.plural(p.phase.days, "day"))} in this stage</span>` : ""}${path ? `<span class="rec-step-n" aria-hidden="true">Stage ${esc(at + 1)} of ${esc(A.OPEN.length)}</span>` : ""}${p.sharepoint ? `<span class="rec-sp">${spLink(p.sharepoint)}</span>` : ""}${p.source === "SAM.gov" ? "<span>Imported from SAM.gov</span>" : ""}</p>
        ${recNumbers(p, canEdit)}`;
      const about = A.ui.props([
        { label: "Agency", html: esc(p.agency) }, { label: "Office or sub-agency", html: esc(p.office) }, { label: "Solicitation", html: esc(p.solicitation) }, { label: "NAICS", html: esc(p.naics) },
        { label: "PSC", html: esc(p.psc) },
        { label: "Notice type", html: esc(p.type) }
      ].concat(SA() ? [{ label: "Set-aside", html: esc(p.setAside) }] : [], [
        { label: "Route", html: esc(p.route) },
        { label: "Vehicle", html: esc(p.vehicle) }, { label: "Owner", html: p.owner ? esc(A.member(p.owner).name) : "" }, { label: "Priority", html: esc(p.priority) },
        { label: "Bid decision", html: p.bid ? esc(p.bid) + (p.bidReason ? `<span class="prop-more">${esc(p.bidReason)}</span>` : "") : "" }
      ], A.db && A.db.clientsEnabled && A.clients ? [{ label: "Client", html: A.clients.pursuitClientControl(p, canEdit) }] : [], (p.source ? [{ label: "Source", html: sourceHTML(p) }] : [])), { editable: canEdit, emptyMode: "toggle" });
      const editLinks = canEdit ? `<button type="button" class="btn ghost sm" data-action="edit-pursuit" data-id="${esc(p.id)}">${icon("edit")}Edit list</button>` : "";
      const teamTable = team.length ? `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Partners on ${esc(p.title)} and what each one brings</caption>
        <thead><tr><th scope="col">Partner</th><th scope="col">Their role</th><th scope="col">Capability contributed</th><th scope="col">Agreement</th><th scope="col">NDA</th></tr></thead><tbody>${team.map(t => {
        const pa = A.get("partner", t);
        if (!pa) return `<tr><td><span class="muted">Removed partner</span></td><td data-label="Their role">${t === p.prime ? "Prime on this pursuit" : "Teaming partner"}</td><td></td><td></td><td></td></tr>`;
        const mc = mainContact(pa), cons = isConsortium(pa);
        return `<tr><td>${recLink("partner", pa.id, pa.name)}${mc && mc.name ? `<div class="line2">${esc(mc.name)}</div>` : ""}</td><td data-label="Their role">${t === p.prime ? "Prime on this pursuit" : "Teaming partner"}</td>
          <td data-label="Capability contributed">${contribCell(pa, p, A.can("edit", pa))}</td>
          <td data-label="Agreement">${cons || !pa.ta ? "" : A.ui.tag(pa.ta, { tone: TA_TONE[pa.ta] })}</td><td data-label="NDA">${cons || !pa.nda ? "" : A.ui.tag(pa.nda, { tone: NDA_TONE[pa.nda] })}</td></tr>`;
      }).join("")}</tbody></table></div>` : `<p class="muted small">No teaming partners yet.</p>`;
      const contactTable = contacts.length ? `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Contacts linked to ${esc(p.title)}</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Organization</th><th scope="col">Email and phone</th></tr></thead><tbody>${contacts.map(c => {
        if (c.removed) return `<tr><td><span class="muted">Removed contact</span></td><td></td><td></td></tr>`;
        const tel = telHref(c.phone);
        return `<tr><td><div class="cell-main"><span class="avatar" aria-hidden="true">${esc(A.initials(c.name || "?"))}</span><div>${recLink("contact", c.id, c.name)}${c.role ? `<div class="line2">${esc(c.role)}</div>` : ""}</div></div></td>
          <td data-label="Organization">${esc(c.org || "")}</td>
          <td data-label="Email and phone">${c.email ? `<div class="rec-reach"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a>${copyBtn(c.email, "Email address")}</div>` : ""}${c.phone ? `<div class="line2">${tel ? `<a href="tel:${esc(tel)}">${esc(c.phone)}</a>` : esc(c.phone)}</div>` : ""}</td></tr>`;
      }).join("")}</tbody></table></div>` : `<p class="muted small">No contacts linked.</p>`;
      el.innerHTML = recordPage({
        kind: "pursuit", id: p.id, titleHtml,
        noteHtml: canEdit || canDel ? "" : recNote(A.user.role === "Member" ? "Members can edit only pursuits they added." : "Read-only for your role."),
        overviewHtml: `${recSchedule(p, canEdit)}${recCard("rec-about", "Key facts", about)}
          ${fuCard("pursuit", p.id, "pursuit", { pursuit: false })}
          ${p.valuation ? recFinancial(p, canEdit) : ""}${recCapture(p, canEdit)}${cfCard("pursuit", p, canEdit)}${p.notes ? recCard("rec-notes", "Notes", `<p class="notes">${esc(p.notes)}</p>`) : ""}${A.contractsCard ? A.contractsCard("pursuit", p) : ""}`,
        tabs: (A.proposalTabHtml ? [{ key: "proposal", label: "Proposal", html: A.proposalTabHtml(p) }] : []).concat([{ key: "people", label: "Partners and contacts", count: team.length + contacts.length,
          html: recCard("rec-team", "Partner contributions", teamTable, { sub: A.plural(team.length, "partner"), actionsHtml: editLinks }) + recCard("rec-contacts", "Contacts", contactTable, { sub: A.plural(contacts.length, "contact"), actionsHtml: editLinks }) }]),
        activityHtml: recCard("rec-history", "History", A.ui.timeline(historyItems(p.history), { id: "rec-tl", empty: "No history yet." })),
        leftHtml: recCard("rec-score", "Match score", whyScore(p)) + recCard("rec-ai", "AI suggestion (not the official score)", `<div class="ai-sugg-host" data-id="${esc(p.id)}">${aiSuggestion(p)}</div>`, { actionsHtml: A.ui.tag("AI", { ai: true, title: "Suggested by AI" }) })
      });
      bindRecord(el, "pursuit", p.id, key => { if (key === "proposal" && A.loadPursuitProposals) A.loadPursuitProposals(el, p); });
      if (A.db && A.db.clientsEnabled && A.clients && A.clients.bindPursuitClientControl) A.clients.bindPursuitClientControl(el);
      if (recTab[`pursuit:${p.id}`] === "proposal" && A.loadPursuitProposals) A.loadPursuitProposals(el, p);
    }
  };

  const contactLines = c => `${c.email ? `<div class="line2"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></div>` : ""}${c.phone ? `<div class="line2">${telHref(c.phone) ? `<a href="tel:${esc(telHref(c.phone))}">${esc(c.phone)}</a>` : esc(c.phone)}</div>` : ""}`;
  A.views.partner = {
    title: "Partner",
    render(el) {
      const p = A.get("partner", recordId());
      if (!p) { el.innerHTML = recMissing("partner"); return; }
      document.title = `${p.name} · ${APP_NAME}`;
      const canEdit = A.can("edit", p), canDel = A.can("delete", p), mc = mainContact(p), cons = isConsortium(p);
      const opps = partnerPursuits(p.id).sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || A.byDate("due")(a, b));
      const joint = p.jointPursuits != null ? p.jointPursuits : opps.filter(x => x.stage !== "No-bid").length, wins = opps.filter(x => x.stage === "Won"), won = wins.length, contribs = p.contributions || {};
      const links = [p.sharepoint && A.isHttpUrl(p.sharepoint) ? `<p class="rec-ident rec-sp">${spLink(p.sharepoint, "Partnership folder in SharePoint")}</p>` : "",
        cons && A.isHttpUrl(p.website) ? `<p class="rec-ident rec-web">${webLink(p.website, "Official website")}</p>` : ""].join("");
      const mail = mc && mc.email ? mc.email : "";
      const titleHtml = `<div class="rec-top"><div class="rec-head grow"><span class="avatar sq lg" aria-hidden="true">${esc(A.initials(p.name))}</span><div class="grow"><h1 class="rec-name" id="rec-name">${esc(p.name)}</h1>
          <div class="badges rec-tags">${p.uei ? `<span class="rec-uei">UEI ${esc(p.uei)}</span>` : ""}${A.ui.tag(p.type, { plain: true })}${cons ? (p.consortiumType ? A.ui.tag(p.consortiumType, { tone: "info" }) : "") : `${A.ui.tag(`TA: ${p.ta}`, { tone: TA_TONE[p.ta] })}${A.ui.tag(`NDA: ${p.nda}`, { tone: NDA_TONE[p.nda] })}`}</div></div></div>
        ${recActions("Partner actions", [mail ? recLinkAct(`mailto:${mail}`, "mail", "Email") : "", canEdit ? recAct("edit-partner", p.id, "edit", "Edit") : "",
          canDel ? recMore("delete-partner", p.id, "Delete partner") : ""])}</div>
        ${links ? `<div class="rec-links">${links}</div>` : ""}`;
      const chipList = items => (items && items.length ? `<span class="chip-list">${items.map(c => `<span class="chip">${esc(c)}</span>`).join("")}</span>` : "");
      const about = A.ui.props([
        { label: "UEI", html: esc(p.uei), copy: p.uei },
        { label: "Main contact", html: mc ? `${!mc.own && mc.linked ? recLink("contact", mc.linked.id, mc.linked.name) : esc(mc.name)}${mc.email ? `<span class="prop-more">${esc(mc.email)}</span>` : ""}` : "" },
        { label: "Capabilities", html: chipList(p.caps) },
        ...(p.type === "Sub" ? [{ label: "Requested support", html: chipList(p.requestedSupport) }] : []),
        { label: "Vehicles", html: esc(p.vehicles.join(", ")) }
      ], { editable: canEdit });
      // Teaming agreement and NDA, each with its expiration or renewal date in the same box. Consortia show their own fields instead.
      const agrBox = (label, status, tone, iso) => `<div class="agr-box"><div class="agr-top"><span class="agr-lbl">${esc(label)}</span>${A.ui.tag(status, { tone })}</div>
        <div class="agr-date">${A.isISO(iso) ? `<span class="muted">Expires or renews <strong>${esc(A.fmtLong(iso))}</strong></span>${expiryLine(iso, true)}` : `<span class="not-set">No expiration date</span>`}</div></div>`;
      const agreements = cons
        ? recCard("rec-cons", "Consortium", A.ui.props([
          { label: "Consortium name", html: esc(p.name) }, { label: "Consortium type", html: esc(p.consortiumType) },
          { label: "Date joined", html: A.isISO(p.dateJoined) ? esc(A.fmtLong(p.dateJoined)) : "" }, { label: "Consortium owner", html: esc(p.consortiumOwner) },
          { label: "Official website", html: webLink(p.website, "Open website") }], { editable: canEdit }))
        : recCard("rec-agr", "Agreements", `<div class="agr-grid">${agrBox("Teaming agreement", p.ta, TA_TONE[p.ta], p.taExpires)}${agrBox("NDA", p.nda, NDA_TONE[p.nda], p.ndaExpires)}</div>${partnerQuick(p, "rec-quick")}
          <p class="small muted agr-note">A follow-up is added to Follow-ups due ${esc(A.plural(reminderLead(), "day"))} before an agreement expires.</p>`);
      const table = opps.length ? `<div class="table-wrap table-card rec-table"><table><caption class="sr-only">Pursuits with ${esc(p.name)}, open ones first, by due date, with the capability they contributed</caption>
        <thead><tr><th scope="col">Pursuit</th><th scope="col">Their role</th><th scope="col">Capability contributed</th><th scope="col" class="hide-sm rec-ag">Agency</th><th scope="col">Due</th><th scope="col">Match</th><th scope="col">Stage</th></tr></thead><tbody>
        ${opps.map(x => `<tr${A.isOpen(x) ? "" : ' class="closed"'}><td>${recLink("pursuit", x.id, x.title)}<div class="line2 rec-agency">${esc(x.agency)}</div></td><td>${x.prime === p.id ? "They are prime" : "Teaming partner"}</td>
          <td>${contribCell(p, x, canEdit)}</td><td class="hide-sm rec-ag">${esc(x.agency)}</td><td>${dueCell(x)}</td><td>${matchCell(x)}</td><td>${A.ui.stageDot(x.stage)}</td></tr>`).join("")}
        </tbody></table></div>` : `<p class="muted small">This partner is not on any pursuit yet.</p>`;
      const pastPerf = recCard("rec-pp", "Past performance", `${won ? `<h3 class="pp-sub">Won together</h3><ul class="pp-wins">${wins.map(x => `<li>${recLink("pursuit", x.id, x.title)}<span class="small muted">${esc(x.agency)}</span></li>`).join("")}</ul>` : ""}<h3 class="pp-sub">Current customers</h3>${p.customers && p.customers.length ? chipList(p.customers)
          : `<p class="muted small">No current customers recorded.${canEdit ? " Add them from Edit to spot future teaming." : ""}</p>`}
        <div class="pp-stats"><span><strong>${esc(joint)}</strong> pursued together</span><span><strong>${esc(won)}</strong> won together</span><span><strong>${esc(Object.values(contribs).filter(c => c.capability).length)}</strong> with a capability recorded</span></div>`,
        { sub: A.plural((p.customers || []).length, "customer") });
      const main = mc ? `<div class="mini-contact"><span class="avatar md" aria-hidden="true">${esc(A.initials(mc.name || "?"))}</span><div class="grow">${mc.own || !mc.linked ? `<strong>${esc(mc.name || "No name")}</strong>` : recLink("contact", mc.linked.id, mc.linked.name)}
          ${!mc.own && (mc.linked.role || mc.linked.org) ? `<div class="line2">${esc([mc.linked.role, mc.linked.org].filter(Boolean).join(" · "))}</div>` : ""}${contactLines(mc)}
          ${mc.own && mc.linked ? `<div class="line2">Contact record: ${recLink("contact", mc.linked.id, mc.linked.name)}</div>` : ""}</div></div>` : `<p class="muted small">No main contact set.</p>`;
      el.innerHTML = recordPage({
        kind: "partner", id: p.id, titleHtml,
        noteHtml: canEdit || canDel ? "" : recNote(A.user.role === "Member" ? "Members can edit only partners they added." : "Read-only for your role."),
        leftHtml: agreements + recCard("rec-contact", "Main contact", main) + recCard("rec-about", "About this partner", about) + cfCard("partner", p, canEdit) + (p.notes ? recCard("rec-notes", "Notes", `<p class="notes">${esc(p.notes)}</p>`) : ""),
        overviewHtml: recCard("rec-opps", "Opportunities with this partner", table, { sub: `${A.plural(joint, "pursuit")} together` }) + pastPerf + fuCard("partner", p.id, "partner", { partner: false }) + (A.contractsCard ? A.contractsCard("partner", p) : ""),
        activityHtml: recCard("rec-history", "History", A.ui.timeline(historyItems(p.history), { id: "rec-tl", empty: "No history yet." }))
      });
      bindRecord(el, "partner", p.id);
    }
  };

  // Activity rows for one contact: the existing per-record feed (Admins and Editors only), drawn as the shared timeline.
  const ACT_TL_TYPE = { __proto__: null, create: "create", import: "create", edit: "edit", delete: "delete", ai_assist: "ai", ai_score: "ai" };
  const activityItems = rows => rows.map(r => ({ date: r.at, text: r.summary, by: r.user_email || (r.user_id === null ? "Automatic" : "unknown"), type: ACT_TL_TYPE[r.action] }));
  async function loadContactActivity(el, c) {
    const box = $("#rec-act-feed", el);
    if (!box || box.dataset.loaded) return;
    box.dataset.loaded = "1";
    try {
      const rows = await A.api("GET", `/api/activity?entity=contact&entityId=${encodeURIComponent(c.id)}&limit=10`);
      if (box.isConnected) box.innerHTML = A.ui.timeline(activityItems(rows), { id: "rec-tl", empty: "No changes recorded for this contact yet." });
    } catch (err) {
      if (box.isConnected) box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`;
    }
  }
  const recLinkAct = (href, ic, label) => `<a class="rec-act" href="${esc(href)}"><span class="rec-act-ic" aria-hidden="true">${icon(ic)}</span><span class="rec-act-lbl">${esc(label)}</span></a>`;
  // Touchpoints tab: the contact's interaction history (its log), newest first, with the count in the tab. Entries logged here may
  // name the follow-up they completed.
  const tpCard = c => {
    const list = (c.log || []).slice().sort((a, b) => String(b.d || "").localeCompare(String(a.d || "")));
    const add = A.can("create") ? `<button type="button" class="btn ghost sm" data-action="tp-new" data-id="${esc(c.id)}">${icon("plus")}Log touchpoint</button>` : "";
    const rows = list.length ? `<ul class="rows tp-rows">${list.map(t => {
      const f = t.followup ? A.get("followup", t.followup) : null;
      return `<li><span class="tp-type">${A.ui.tag(t.type || "Note", { plain: true })}</span><div class="grow"><div class="line1 tp-text">${t.text ? esc(t.text) : '<span class="muted">No notes</span>'}</div>
        <div class="line2">${esc(A.fmtDate(t.d) || t.d || "")}${t.by ? ` · ${esc(A.member(t.by).name)}` : ""}${f ? ` · Completed follow-up: ${esc(f.text)}` : ""}</div></div></li>`;
    }).join("")}</ul>` : `<p class="muted small">No touchpoints logged yet.</p>`;
    return recCard("rec-tps", "Touchpoints", rows, { sub: A.plural(list.length, "interaction"), actionsHtml: add });
  };
  A.views.contact = {
    title: "Contact",
    render(el) {
      const c = A.get("contact", recordId());
      if (!c) { el.innerHTML = recMissing("contact"); return; }
      document.title = `${c.name} · ${APP_NAME}`;
      const canEdit = A.can("edit", c), canDel = A.can("delete", c), tel = telHref(c.phone);
      const pursuits = contactPursuits(c), partners = contactPartners(c), withLog = A.can("viewActivity");
      const titleHtml = `<div class="rec-top"><div class="rec-head grow"><span class="avatar lg" aria-hidden="true">${esc(A.initials(c.name))}</span><div class="grow"><h1 class="rec-name" id="rec-name">${esc(c.name)}</h1>
          <div class="rec-line">${c.role || c.org ? `<p class="rec-sub">${esc([c.role, c.org].filter(Boolean).join(" · "))}</p>` : ""}
          <div class="badges rec-tags">${A.ui.tag(c.kind, { tone: c.kind === "Government" ? "info" : "", plain: c.kind !== "Government" })}${c.importBatchId ? A.ui.tag("Imported", { plain: true, title: "Added by CSV import" }) : ""}</div></div></div></div>
        ${recActions("Contact actions", [c.email ? recLinkAct(`mailto:${c.email}`, "mail", "Email") : "", tel ? recLinkAct(`tel:${tel}`, "phone", "Call") : "",
          canEdit ? recAct("edit-contact", c.id, "edit", "Edit") : "", A.can("create") ? recAct("tp-new", c.id, "plus", "Log touchpoint") : "",
          canDel ? recMore("delete-contact", c.id, "Delete contact") : ""])}</div>`;
      const reach = `${c.email ? `<p class="rec-ident">${icon("mail")}<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>${copyBtn(c.email, "Email address")}</p>` : ""}${c.phone ? `<p class="rec-ident">${icon("phone")}${tel ? `<a href="tel:${esc(tel)}">${esc(c.phone)}</a>` : esc(c.phone)}${copyBtn(c.phone, "Phone number")}</p>` : ""}`;
      const about = A.ui.props([
        { label: "Type", html: esc(c.kind) }, ...(c.division ? [{ label: "Division supported", html: esc(c.division) }] : []), { label: "Owner", html: c.owner ? esc(A.member(c.owner).name) : "" },
        ...(A.db && A.db.clientsEnabled && c.client_id ? [{ label: "Client", html: `<a class="rec-link" href="#/clients/${esc(c.client_id)}">${esc(c.client_name || "")}</a>` }] : []),
        // LinkedIn connections import (LINKEDIN_IMPORT_ENABLED): shown only when the flag is on and the contact has a value.
        ...(A.db && A.db.linkedinImport && c.linkedinUrl ? [{ label: "LinkedIn", html: `<a class="rec-link li-link" href="${esc(c.linkedinUrl)}" target="_blank" rel="noopener noreferrer">${esc(c.linkedinUrl)}${icon("external")}</a>` }] : []),
        ...(A.db && A.db.linkedinImport && c.connectedOn ? [{ label: "Connected on", html: esc(A.isISO(c.connectedOn) ? A.fmtDate(c.connectedOn) : c.connectedOn) }] : []),
        { label: "Added", html: esc(fmtStamp(c.createdAt)) }, { label: "Updated", html: esc(fmtStamp(c.updatedAt)) }
      ], { editable: canEdit });
      const table = pursuits.length ? `<div class="table-wrap table-card rec-table"><table><caption class="sr-only">Pursuits linked to ${esc(c.name)}, open ones first, by due date</caption>
        <thead><tr><th scope="col">Pursuit</th><th scope="col" class="hide-sm rec-ag">Agency</th><th scope="col">Due</th><th scope="col">Match</th><th scope="col">Stage</th></tr></thead><tbody>
        ${pursuits.map(x => `<tr${A.isOpen(x) ? "" : ' class="closed"'}><td>${recLink("pursuit", x.id, x.title)}<div class="line2 rec-agency">${esc(x.agency)}</div></td><td class="hide-sm rec-ag">${esc(x.agency)}</td><td>${dueCell(x)}</td><td>${matchCell(x)}</td><td>${A.ui.stageDot(x.stage)}</td></tr>`).join("")}
        </tbody></table></div>` : `<p class="muted small">Not linked to any pursuit yet. Add the contact from a pursuit's edit form.</p>`;
      const partnerRows = partners.length ? `<ul class="rows mini-rows">${partners.map(p => `<li><span class="avatar sq" aria-hidden="true">${esc(A.initials(p.name))}</span><div class="grow">${recLink("partner", p.id, p.name)}</div>${A.ui.tag(p.type, { plain: true })}</li>`).join("")}</ul>`
        : `<p class="muted small">No partner lists this contact.</p>`;
      el.innerHTML = recordPage({
        kind: "contact", id: c.id, titleHtml,
        noteHtml: canEdit || canDel ? "" : recNote(A.user.role === "Member" ? "Members can edit only contacts they added." : "Read-only for your role."),
        leftHtml: recCard("rec-about", "Details", reach + about) + cfCard("contact", c, canEdit) + (c.notes ? recCard("rec-notes", "Notes", `<p class="notes">${esc(c.notes)}</p>`) : ""),
        overviewHtml: recCard("rec-pursuits", "Linked pursuits", table, { sub: A.plural(pursuits.length, "pursuit") }) +
          fuCard("contact", c.id, "contact", { contact: false }),
        tabs: [{ key: "touchpoints", label: "Touchpoints", count: (c.log || []).length, html: tpCard(c) }],
        activityHtml: withLog ? recCard("rec-history", "Recent activity", `<div id="rec-act-feed"><p class="muted small">Loading…</p></div>`) : null,
        rightHtml: recCard("rec-partners", "Linked partners", partnerRows, { sub: A.plural(partners.length, "partner") })
      });
      bindRecord(el, "contact", c.id, key => { if (key === "activity") loadContactActivity(el, c); });
      if (withLog && recTab[`contact:${c.id}`] === "activity") loadContactActivity(el, c);
    }
  };

  // ---------- custom fields ----------
  // Admin-defined fields (Settings > Data model). Labels, help, options and values are data: every one goes through esc().
  const CF_KIND = { __proto__: null, partner: "partners", contact: "contacts", pursuit: "pursuits" };
  const cfDefs = entity => (A.db.customFields || []).filter(d => d.entity === entity && !d.archivedAt).sort((a, b) => a.sortOrder - b.sortOrder);
  const cfName = d => "custom." + d.key;
  /** The record's own value for a field; a key like "constructor" must not read Object.prototype. */
  const cfVal = (rec, d) => { const c = rec && rec.custom; return c && Object.prototype.hasOwnProperty.call(c, d.key) ? c[d.key] : undefined; };
  const cfOptions = d => values => d.options.filter(o => !o.archived || [].concat(values[cfName(d)] || []).includes(o.value)).map(o => ({ value: o.value, label: o.label }));
  const CF_INPUT = { __proto__: null, number: "number", date: "date", url: "url", email: "email", phone: "tel" };
  const cfFormFields = entity => {
    const defs = cfDefs(entity);
    if (!defs.length) return [];
    return [{ section: "Custom" }].concat(defs.map(d => {
      const base = { name: cfName(d), label: d.label, help: d.help || "", required: d.required };
      if (d.type === "longtext") return Object.assign(base, { type: "textarea", max: 4000, full: true });
      if (d.type === "select") return Object.assign(base, { type: "select", options: cfOptions(d), empty: "Choose" });
      if (d.type === "multiselect") return Object.assign(base, { type: "checks", options: cfOptions(d), full: true });
      if (d.type === "checkbox") return Object.assign(base, { type: "checks", options: [{ value: "yes", label: "Yes" }], required: false });
      return Object.assign(base, { type: CF_INPUT[d.type] || "text", max: d.type === "text" ? 200 : d.type === "phone" ? 40 : undefined });
    }));
  };
  const cfValues = (entity, rec) => {
    const out = {};
    cfDefs(entity).forEach(d => {
      const v = cfVal(rec, d);
      out[cfName(d)] = d.type === "checkbox" ? (v ? ["yes"] : []) : d.type === "multiselect" ? (v || []) : v == null ? "" : String(v);
    });
    return out;
  };
  /** Moves the form's custom.* entries into body.custom, the shape the API expects. */
  const cfCollect = (entity, x) => {
    const custom = {};
    cfDefs(entity).forEach(d => {
      const v = x[cfName(d)];
      delete x[cfName(d)];
      custom[d.key] = d.type === "checkbox" ? (v || []).length > 0 : v;
    });
    if (cfDefs(entity).length) x.custom = custom;
    return x;
  };
  const cfValueHtml = (d, v) => {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) return "";
    const optLabel = val => (d.options.find(o => o.value === val) || { label: val }).label;
    if (d.type === "checkbox") return v ? "Yes" : "No";
    if (d.type === "select") return esc(optLabel(v));
    if (d.type === "multiselect") return `<span class="chip-list">${v.map(x => `<span class="chip">${esc(optLabel(x))}</span>`).join("")}</span>`;
    if (d.type === "url") return /^https?:\/\//i.test(String(v)) ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer">${esc(v)}</a>` : esc(v);
    if (d.type === "email") return `<a href="mailto:${esc(v)}">${esc(v)}</a>`;
    if (d.type === "phone") return `<a href="tel:${esc(String(v).replace(/[^0-9+]/g, ""))}">${esc(v)}</a>`;
    if (d.type === "date" && A.isISO(v)) return esc(A.fmtLong(v));
    if (d.type === "number") return esc(A.fmtNum(v));
    if (d.type === "longtext") return `<span class="notes">${esc(v)}</span>`;
    return esc(v);
  };
  const cfCard = (kind, rec, editable) => {
    const defs = cfDefs(CF_KIND[kind]).filter(d => d.showOnRecord);
    if (!defs.length) return "";
    return recCard("rec-custom", "Custom fields", A.ui.props(defs.map(d => ({ label: d.label, html: cfValueHtml(d, cfVal(rec, d)) })), { editable }));
  };
  const cfPreview = (kind, rec) => {
    const defs = cfDefs(CF_KIND[kind]).filter(d => d.showOnRecord);
    return defs.length ? `${pvTitle("Custom fields")}<dl class="detail-grid panel-dl pv-custom">${defs.map(d => row(esc(d.label), cfValueHtml(d, cfVal(rec, d)))).join("")}</dl>` : "";
  };
  // List pages: a column and a typed filter chip for each "Show in list" field (the server caps them at 5). Filter state keys are
  // "cf_" + key, plus "_min" and "_max" for number and date ranges.
  const CF_MAX_LIST = 5;
  const CF_RANGE = { __proto__: null, number: "number", date: "date" };
  const cfListDefs = entity => cfDefs(entity).filter(d => d.showInList).slice(0, CF_MAX_LIST);
  const cfKey = d => "cf_" + d.key;
  const cfInitFilters = (entity, st) => cfListDefs(entity).forEach(d => (CF_RANGE[d.type] ? [cfKey(d) + "_min", cfKey(d) + "_max"] : [cfKey(d)]).forEach(k => { if (!(k in st)) st[k] = ""; }));
  const cfChips = (entity, st) => A.ui.chips(cfListDefs(entity).map(d => {
    const k = cfKey(d);
    if (d.type === "select" || d.type === "multiselect") return { key: k, label: d.label, value: st[k], allLabel: "Any", options: d.options.map(o => ({ value: o.value, label: o.archived ? o.label + " (archived)" : o.label })) };
    if (d.type === "checkbox") return { key: k, label: d.label, value: st[k], allLabel: "Any", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] };
    if (CF_RANGE[d.type]) return { type: "range", label: d.label, input: CF_RANGE[d.type], min: { key: k + "_min", value: st[k + "_min"] }, max: { key: k + "_max", value: st[k + "_max"] } };
    return { type: "text", key: k, label: d.label, value: st[k] };
  }));
  const cfMatches = (entity, rec, st) => cfListDefs(entity).every(d => {
    const k = cfKey(d), v = cfVal(rec, d);
    if (CF_RANGE[d.type]) {
      const lo = st[k + "_min"] || "", hi = st[k + "_max"] || "";
      if (!lo && !hi) return true;
      if (v == null || v === "") return false;
      return d.type === "number" ? (!lo || Number(v) >= Number(lo)) && (!hi || Number(v) <= Number(hi)) : (!lo || String(v) >= lo) && (!hi || String(v) <= hi);
    }
    const f = st[k] || "";
    if (!f) return true;
    if (d.type === "checkbox") return (f === "yes") === (v === true);
    if (d.type === "select") return v === f;
    if (d.type === "multiselect") return Array.isArray(v) && v.includes(f);
    return String(v == null ? "" : v).toLowerCase().includes(f.trim().toLowerCase());
  });
  /** Values of "Include in search" fields for the page search box (option labels, not values). */
  const cfSearchText = (entity, rec) => cfDefs(entity).filter(d => d.searchable && d.type !== "checkbox").map(d => {
    const v = cfVal(rec, d), opt = x => (d.options.find(o => o.value === x) || { label: x }).label;
    return v == null ? "" : d.type === "select" ? opt(v) : Array.isArray(v) ? v.map(opt) : String(v);
  });
  const cfListValue = (d, v) => (d.type === "longtext" && v && String(v).length > 80 ? `<span title="${esc(v)}">${esc(String(v).slice(0, 80))}…</span>` : cfValueHtml(d, v));
  const cfNum = d => (d.type === "number" ? " num" : "");
  const cfHeads = entity => cfListDefs(entity).map(d => `<th scope="col" class="${esc("cf-col" + cfNum(d))}" data-col="cf">${esc(d.label)}</th>`).join("");
  const cfCells = (entity, rec) => cfListDefs(entity).map(d => `<td class="${esc("cf-col cf-cell" + cfNum(d))}" data-col="cf">${cfListValue(d, cfVal(rec, d))}</td>`).join("");
  // ---------- end custom fields ----------

  // Shared with respond.js.
  A.actions = actions;
  Object.assign(A.ui, { dueCell, matchCell, indexTabs, bindIndexTabs, bindRowOpen, filterChip, toggleChip, myTeamId, empty, errorCard, filterSelect, bindFilters, save, deleteLater, errorText, teamOpts, countLabel, readOnlyNote, closeTopDialog, fuRows, when, stageBadge });

  // ================= shell =================
  const APP_NAME = document.querySelector('meta[name="application-name"]')?.content || "Phasewick";
  // Sidebar groups. Each item is [id, label, icon, permission, href, view]: the permission is optional (items the user may
  // not use are left out), href defaults to #/<id> and view (the page it opens) defaults to id. The first group has no
  // heading. Clients joins Relationships when the Clients area is on.
  const NAV_GROUPS = [
    ["", [["home", "Home", "home"]]],
    ["Capture", [["pursuits", "Pursuits", "board", "", "#/pursuits", "pipeline"], ["proposals", "Proposals", "doc"], ["respond", "Respond-by", "timer"], ["followups", "Follow-ups", "checkCircle"], ["calendar", "Calendar", "calendar"]]],
    ["Relationships", [["partners", "Partners", "partners"], ["contacts", "Contacts", "user"]]],
    ["Planning", [["roadmap", "Roadmap", "roadmap"], ["financial", "Financials", "chart"]]],
    ["Data", [["import", "Import", "download", "import"], ["integrations", "Integrations", "globe", "manageUsers", "#/settings/integrations", "settings"], ["activity", "Activity log", "log", "viewActivity"]]],
    ["Admin", [["users", "Users", "user", "manageUsers", "#/settings/users", "settings"], ["settings", "Settings", "sliders", "manageUsers", "#/settings/profile"]]]
  ];
  A.listMatch.partners = (p, st) => A.views.partners.matches(p, st);
  A.listMatch.contacts = (c, st) => A.views.contacts.matches(c, st);
  // Quick Create offers only the create actions that already exist; every one needs the create permission.
  const QUICK_CREATE = [["new-pursuit", "New pursuit", "board"], ["new-partner", "New partner", "partners"], ["new-contact", "New contact", "user"], ["rb-new", "New Respond-by item", "timer"], ["fu-new", "New follow-up", "checkCircle"]];
  // FOR-28 G5: New client, New roadmap item and New contract join the menu, each with the same gate as its own page
  // button (Clients on and create; company roadmap with editRoadmap, else a personal one with create; contracts with
  // create). Only adds: the five items above keep their order.
  const quickCreateItems = () => {
    const out = QUICK_CREATE.slice();
    if (A.db && A.db.clientsEnabled && A.can("create")) out.splice(1, 0, ["new-client", "New client", "partners"]);
    if (Object.prototype.hasOwnProperty.call(actions, "roadmap-new-item") && (A.can("editRoadmap") || A.can("create"))) out.push(["roadmap-new-item", "New roadmap item", "roadmap"]);
    if (Object.prototype.hasOwnProperty.call(actions, "contract-new") && A.can("create")) out.push(["contract-new", "New contract", "doc"]);
    return out;
  };
  A.quickCreateItems = quickCreateItems;
  // Old chat links (#/chat/<id>) land on the welcome page.
  // #/pursuits is the Pipeline in its List layout.
  // The old Dashboard is part of Home now.
  const ROUTE_ALIASES = { users: "settings", chat: "home", dashboard: "home", pursuits: "pipeline" };
  // Record pages keep their list page highlighted in the top bar and in All pages.
  const NAV_ACTIVE = { __proto__: null, pipeline: "pursuits", pursuit: "pursuits", partner: "partners", contact: "contacts" };
  // An empty hash (#/ or no hash) lands on the welcome page (home.js).
  const rawRoute = () => location.hash.replace(/^#\/?/, "").split(/[?/]/)[0] || "home";
  A.route = () => { let r = (Object.prototype.hasOwnProperty.call(ROUTE_ALIASES, rawRoute()) && ROUTE_ALIASES[rawRoute()]) || rawRoute(); return Object.prototype.hasOwnProperty.call(A.views, r) ? r : "home"; };
  // The sidebar item to mark: Pursuits on #/pursuits, Users or Integrations on their Settings sections.
  const navRoute = () => {
    if (rawRoute() === "pursuits") return "pursuits";
    const r = A.route();
    if (r === "settings" && A.can && A.can("manageUsers")) {
      const k = location.hash.replace(/^#\/?/, "").split("?")[0].split("/")[1] || "users";
      return k === "integrations" ? "integrations" : k === "users" || k === "permissions" ? "users" : "settings";
    }
    return Object.prototype.hasOwnProperty.call(NAV_ACTIVE, r) ? NAV_ACTIVE[r] : r;
  };
  A.navRoute = navRoute;
  // One Pursuits page, three layouts, and it opens on the one you used last. Until you pick one it is the table, except
  // that an old #/pipeline link still opens the board.
  const PIPE_MODES = ["list", "board", "timeline"];
  const pipeMode = () => (PIPE_MODES.includes(A.prefs.pursuitLayout) ? A.prefs.pursuitLayout : rawRoute() === "pipeline" && A.prefs.pipeMode !== "list" ? "board" : "list");
  // Same visibility as the sidebar DATA > Import item (role + route present).
  const canSeeImportNav = () => {
    if (!(A.can && A.can("import"))) return false;
    if (!(A.views && A.views.import)) return false;
    return true;
  };
  A.canSeeImportNav = canSeeImportNav;
  // The rail items this user may open in one group (permission and flag gates only; the nav layout is applied later).
  function navGroupItems(group, items) {
    const shown = items.filter(n => !n[3] || A.can(n[3]));
    if (group === "Admin" && !shown.some(n => n[0] === "settings") && (
      A.db && A.db.companyProfile && canViewCompanyKnowledge()
    )) {
      shown.push(["settings", "Settings", "sliders"]);
    }
    if (group === "Relationships" && A.db && A.db.clientsEnabled) shown.unshift(["clients", "Clients", "partners"]);
    return shown;
  }
  // One line under each page's name in All pages.
  const NAV_ABOUT = { __proto__: null, home: "What needs you today", pursuits: "Table, board and timeline",
    proposals: "Pursuits being written", respond: "RFIs and requests to answer", followups: "Calls, emails and tasks", calendar: "Due dates by month", clients: "Accounts, pursuits and files",
    partners: "Primes, subs and agreements", contacts: "People at agencies and partners", roadmap: "Capabilities on a timeline", financial: "Value by period and pursuit",
    import: "Add records from a file", integrations: "SAM.gov and other feeds", activity: "Who changed what", users: "People and roles", settings: "Scoring, security and backups" };
  const navHref = n => n[4] || `#/${n[0]}`;
  // Batch 3 command bar: every rail destination this user can reach, as [id, label, icon, href, view], in built-in order.
  A.navDestinations = () => NAV_GROUPS.flatMap(([group, items]) => navGroupItems(group, items).map(n => [n[0], n[1], n[2], navHref(n), n[5] || n[0]]));
  function renderNav() {
    const r = navRoute();
    const urgent = A.respondUrgent ? A.respondUrgent() : 0, late = A.fuLateMine ? A.fuLateMine() : 0;
    const groupsHtml = NAV_GROUPS.map(([group, items], g) => {
      const shown = navGroupItems(group, items);
      if (!shown.length) return "";
      const head = group ? ` role="group" aria-labelledby="nav-g${esc(g)}"><div class="nav-eyebrow" id="nav-g${esc(g)}">${esc(group)}</div>` : ">";
      return `<div class="nav-group${group ? "" : " nav-group-top"}"${head}${shown.map(n => {
        const [id, label, ic] = n;
        const wl = A.watchlistNewByPage ? A.watchlistNewByPage(id) : 0;
        return `<a href="${esc(navHref(n))}" title="${esc(label)}"${id === r ? ' aria-current="page"' : ""}>${icon(ic)}<span class="lbl">${esc(label)}${NAV_ABOUT[id] ? `<span class="nav-about">${esc(NAV_ABOUT[id])}</span>` : ""}</span>${id === "respond" && urgent ? `<span class="count" title="Overdue or due within 24 hours">${esc(A.fmtNum(urgent))}<span class="sr-only"> overdue or due within 24 hours</span></span>` : ""}${id === "followups" && late ? `<span class="count" title="Your overdue follow-ups">${esc(A.fmtNum(late))}<span class="sr-only"> of your follow-ups overdue</span></span>` : ""}${wl ? `<span class="count" title="New watchlist matches">${esc(A.fmtNum(wl))}<span class="sr-only"> new watchlist matches</span></span>` : ""}</a>`;
      }).join("")}</div>`;
    }).join("");
    $("#nav").innerHTML = groupsHtml;
    renderTabs();
  }
  A.renderNav = renderNav;
  // Sidebar keyboard: Up and Down move between the links, Home and End jump to the first and last.
  const navBox = document.getElementById("nav");
  if (navBox) navBox.addEventListener("keydown", e => rowArrowKeys(e, navBox, "a[href]", true));

  // The tabs in the top bar: the pages people open most, as one flat row. Everything else is one click away in All pages
  // (the button at the left end of the bar). A page that isn't one of these gets a tab of its own while it is open, so
  // the bar always shows where you are. The pages, their links and who may open them all come from NAV_GROUPS.
  const NAV_TABS = ["home", "pursuits", "proposals", "partners", "contacts", "roadmap", "financial"];
  /** What needs attention on one page: { n, title, text } for its count, or null. */
  function navCount(id) {
    const urgent = id === "respond" && A.respondUrgent ? A.respondUrgent() : 0, late = id === "followups" && A.fuLateMine ? A.fuLateMine() : 0;
    if (urgent) return { n: urgent, title: "Overdue or due within 24 hours", text: "overdue or due within 24 hours" };
    if (late) return { n: late, title: "Your overdue follow-ups", text: "of your follow-ups overdue" };
    const wl = A.watchlistNewByPage ? A.watchlistNewByPage(id) : 0;
    return wl ? { n: wl, title: "New watchlist matches", text: "new watchlist matches" } : null;
  }
  const navCountHtml = c => (c ? `<span class="count" title="${esc(c.title)}">${esc(A.fmtNum(c.n))}<span class="sr-only"> ${esc(c.text)}</span></span>` : "");
  function renderTabs() {
    const bar = $("#top-tabs");
    if (!bar) return;
    const open = new Map(NAV_GROUPS.flatMap(([group, items]) => navGroupItems(group, items)).map(n => [n[0], n]));
    const r = navRoute();
    // Users and Integrations are sections of Settings, so its tab stands for them.
    const here = (r === "users" || r === "integrations") && open.has("settings") ? "settings" : r;
    const ids = NAV_TABS.filter(id => open.has(id)).concat(open.has(here) && !NAV_TABS.includes(here) ? [here] : []);
    // Home carries the count of what is late or due today, because its list is where that work is.
    const due = ["respond", "followups"].reduce((sum, id) => sum + ((navCount(id) || {}).n || 0), 0);
    bar.innerHTML = ids.map(id => {
      const n = open.get(id), c = id === "home" ? (due ? { n: due, title: "Needs attention", text: "need attention" } : null) : navCount(id);
      return `<a href="${esc(navHref(n))}" data-tab="${esc(id)}"${id === here ? ' aria-current="page"' : ""}>${esc(n[1])}${navCountHtml(c)}</a>`;
    }).join("");
  }
  A.renderTabs = renderTabs;

  // All pages, find a page: keeps the pages whose name or description holds every word typed; Enter opens the first.
  function filterPages(q) {
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    $$(".nav-group", $("#nav")).forEach(g => {
      let any = false;
      $$("a", g).forEach(a => {
        const hit = words.every(w => a.textContent.toLowerCase().includes(w));
        a.hidden = !hit;
        if (hit) { any = true; shown++; }
      });
      g.hidden = !any;
    });
    $("#rail-none").hidden = shown > 0;
  }

  // ----- menus (Quick Create, account): button + role="menu"; arrows, Home/End, Esc returns focus to the button -----
  const menus = [];
  function bindMenu(btn, menu) {
    for (let i = menus.length - 1; i >= 0; i--) if (!menus[i].btn.isConnected) menus.splice(i, 1);
    // Hidden or disabled items are skipped so arrow keys never get stuck on an item that cannot take focus.
    const items = () => $$('[role="menuitem"]', menu).filter(el => !el.hidden && !el.disabled && el.getAttribute("aria-disabled") !== "true");
    const close = focusBtn => {
      if (menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      if (focusBtn) btn.focus();
    };
    const open = at => {
      menus.forEach(m => { if (m.menu !== menu) m.close(false); });
      menu.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      const list = items();
      if (list.length) list[at < 0 ? list.length - 1 : at].focus();
    };
    btn.addEventListener("click", () => { if (menu.hidden) open(0); else close(true); });
    btn.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { e.preventDefault(); open(0); }
      else if (e.key === "ArrowUp") { e.preventDefault(); open(-1); }
    });
    menu.addEventListener("keydown", e => {
      const list = items();
      const at = list.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === "Tab") close(false);
      else if (e.key === "ArrowDown") { e.preventDefault(); list[(at + 1) % list.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); list[(at - 1 + list.length) % list.length].focus(); }
      else if (e.key === "Home") { e.preventDefault(); list[0].focus(); }
      else if (e.key === "End") { e.preventDefault(); list[list.length - 1].focus(); }
    });
    menu.addEventListener("click", e => { if (e.target.closest('[role="menuitem"]')) close(true); });
    menus.push({ btn, menu, close });
  }
  // A click anywhere else closes an open menu without moving focus.
  document.addEventListener("click", e => {
    menus.forEach(m => { if (!m.menu.hidden && !m.menu.contains(e.target) && !m.btn.contains(e.target)) m.close(false); });
  });

  // ----- All pages: the button at the left end of the bar opens every page in one panel. At 1100px and under the tabs fold into it. -----
  const narrow = window.matchMedia ? window.matchMedia("(max-width: 1100px)") : { matches: false };
  function setDrawer(open, returnFocus) {
    const rail = $("#rail"), toggle = $("#rail-toggle"), find = $("#rail-find");
    rail.classList.toggle("drawer-open", open);
    $("#scrim").hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    const label = open ? "Close all pages" : "All pages";
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
    if (find && find.value) { find.value = ""; filterPages(""); }
    // On a phone, focusing the search box would bring up the keyboard over the list.
    if (open) ((!narrow.matches && find) || $('a[aria-current="page"]', rail) || $("a", rail) || toggle).focus();
    else if (returnFocus) toggle.focus();
  }
  // while the drawer is open Tab and Shift+Tab cycle inside the rail (hidden controls such as the pin button at 900px and under are skipped); focus that sits outside it (the opener) re-enters at the nearest end
  function trapDrawerTab(e, rail) {
    const items = Array.from(rail.querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")).filter(el => el.getClientRects().length > 0);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1], at = document.activeElement;
    if (!rail.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }
  function initShell() {
    $("#rail-toggle").innerHTML = icon("apps");
    bindMenu($("#qc-btn"), $("#qc-menu"));
    bindMenu($("#user-btn"), $("#user-menu"));
    $("#rail-toggle").addEventListener("click", () => setDrawer(!$("#rail").classList.contains("drawer-open"), true));
    $("#scrim").addEventListener("click", () => setDrawer(false, true));
    // choosing a destination closes the drawer; focus then goes to the page, as on any navigation
    $("#nav").addEventListener("click", e => { if (e.target.closest("a")) setDrawer(false, false); });
    document.addEventListener("keydown", e => {
      const rail = $("#rail");
      if (!rail.classList.contains("drawer-open")) return;
      if (e.key === "Escape") { e.preventDefault(); setDrawer(false, true); }
      else if (e.key === "Tab") trapDrawerTab(e, rail);
    });
    const find = $("#rail-find");
    find.addEventListener("input", () => filterPages(find.value));
    find.addEventListener("keydown", e => {
      const first = $$("a", $("#nav")).find(a => !a.hidden);
      if (!first) return;
      if (e.key === "Enter") { e.preventDefault(); first.click(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); first.focus(); }
    });
    // Quick Create items are not data-action buttons: the same create handlers run, but focus first goes back to the Create button so dialogs restore focus to a visible control
    $("#qc-menu").addEventListener("click", e => {
      const el = e.target.closest("[data-qc]");
      if (!el || !Object.prototype.hasOwnProperty.call(actions, el.dataset.qc)) return;
      $("#qc-btn").focus();
      actions[el.dataset.qc]();
    });
  }
  function renderQuickCreate() {
    const can = A.can("create");
    $("#qc-wrap").hidden = !can;
    if (!can) return;
    $("#qc-btn").innerHTML = `${icon("plus")}<span class="qc-label">Create</span>${icon("chevronDown", "i caret")}`;
    const people = ["new-client", "new-partner", "new-contact"], items = quickCreateItems();
    const group = (key, label, list) => list.length ? `<div role="group" aria-labelledby="qc-g-${esc(key)}"><div class="menu-group" id="qc-g-${esc(key)}">${esc(label)}</div>${list.map(([id, label, ic]) => `<button type="button" class="menu-item" role="menuitem" tabindex="-1" data-qc="${esc(id)}">${icon(ic)}${esc(label)}</button>`).join("")}</div>` : "";
    let html = group("work", "Capture", items.filter(x => !people.includes(x[0]))) + `<div class="menu-sep" role="separator"></div>` + group("people", "Relationships", items.filter(x => people.includes(x[0])));
    if (canSeeImportNav()) {
      html += `<div class="menu-sep" role="separator"></div><a class="menu-item" role="menuitem" tabindex="-1" href="#/import" data-qc-import>${icon("download")}Import data</a>`;
    }
    $("#qc-menu").innerHTML = html;
  }
  function renderUser() {
    const name = A.user.name || "", role = A.user.role || "";
    const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
    $("#who").innerHTML = `<span class="avatar-ini" aria-hidden="true">${esc(initials)}</span><span class="who-name">${esc(name)}</span>${icon("chevronDown", "i caret")}`;
    $("#user-btn").setAttribute("aria-label", `Account menu for ${name}`);
    $("#user-name").textContent = name;
    $("#user-role").textContent = role;
    const ini = $("#user-ini"), mail = $("#user-email");
    if (ini) ini.textContent = initials;
    if (mail) mail.textContent = A.user.email || "";
    $('[data-action="logout"]', $("#user-menu")).innerHTML = `${icon("logout")}Sign out`;
    const acct = $("[data-account-link]", $("#user-menu"));
    if (acct) acct.innerHTML = `${icon("lock")}Account security`;
    const about = $("[data-about-link]", $("#user-menu"));
    if (about) about.innerHTML = `${icon("doc")}About and privacy`;
    // Settings and Users used to be a second button in the bar; they live here now, for roles that can open them.
    const admin = $("#user-admin");
    if (admin) {
      const link = (id, label, ic) => `<a class="menu-item" role="menuitem" tabindex="-1" href="#/settings/${esc(id)}">${icon(ic)}${esc(label)}</a>`;
      admin.innerHTML = A.can("manageUsers") ? link("profile", "Settings", "sliders") + link("users", "Users", "user") : "";
    }
    const manual = $('a[href="/manual"]', $("#user-menu"));
    if (manual) manual.innerHTML = `${icon("list")}User manual`;
    syncImportMenuItems();
  }
  // Account + Create "Import data" entries: same gate as sidebar Import; idempotent after every refresh.
  function syncImportMenuItems() {
    const show = !!(A.canSeeImportNav && A.canSeeImportNav());
    const userMenu = $("#user-menu");
    if (userMenu) {
      let link = $("[data-import-link]", userMenu);
      const extras = $$("[data-import-link]", userMenu).slice(1);
      extras.forEach(el => el.remove());
      if (show) {
        if (!link) {
          link = document.createElement("a");
          link.className = "menu-item";
          link.setAttribute("role", "menuitem");
          link.tabIndex = -1;
          link.href = "#/import";
          link.setAttribute("data-import-link", "");
          const settingsish = $("[data-account-link]", userMenu) || $('[data-action="logout"]', userMenu);
          if (settingsish) userMenu.insertBefore(link, settingsish);
          else userMenu.appendChild(link);
        }
        link.innerHTML = `${icon("download")}Import data`;
        link.hidden = false;
      } else if (link) link.remove();
    }
  }
  A.syncImportMenuItems = syncImportMenuItems;
  A.render = () => {
    if (!A.db) return;
    const r = A.route();
    if (r !== "import") A.importQueryApplied = "";
    // Old aliases are rewritten to the page's own hash; #/pursuits keeps its own.
    if (Object.prototype.hasOwnProperty.call(ROUTE_ALIASES, rawRoute()) && rawRoute() !== "pursuits") history.replaceState(null, "", `#/${r}`);
    renderNav();
    syncWhatsNew();
    const view = $("#view");
    document.title = `${rawRoute() === "pursuits" ? "Pursuits" : A.views[r].title} · ${APP_NAME}`;
    Promise.resolve(A.views[r].render(view)).catch(err => { view.innerHTML = errorCard(err.message); });
  };

  document.addEventListener("click", e => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    if (a === "retry") { boot(); return; }
    if (a === "logout") { logout(); return; }
    if (Object.prototype.hasOwnProperty.call(actions, a)) { e.preventDefault(); actions[a](el.dataset.id, el); }
  });
  window.addEventListener("hashchange", () => { A.ui.panel.close(false); A.render(); $("#view").focus({ preventScroll: true }); });

  async function logout() {
    try { await A.api("POST", "/api/auth/logout"); } catch (e) { /* session may already be gone */ }
    location.href = "/logout";
  }

  // Read state is kept in this browser per user (the existing dismissed-stamp key), so it never writes to the server
  // (Viewers stay read-only). FOR-28 G6: with unread notes (a newer or longer list than the one last read) the full box
  // shows; otherwise one line, "What's new, N notes", that expands the whole list in place. Dismiss marks the notes read
  // and collapses the box to that line; nothing is ever lost.
  const whatsNewKey = () => `iqsig-whats-new-dismissed:${A.user.id}`;
  // The panel is loaded once per sign-in, but shown on the Dashboard only (syncWhatsNew runs on every render).
  let whatsNewReady = false;
  let whatsNewItems = [];
  function syncWhatsNew() {
    const box = $("#whats-new");
    if (box) box.hidden = !(whatsNewReady && A.route() === "home");
  }
  const wnDate = d => A.fmtDay(d) || d;
  const wnItem = (i, more) => `<li${more ? " hidden data-more" : ""}><time datetime="${esc(i.date)}">${esc(wnDate(i.date))}</time>${esc(i.text)}</li>`;
  A.whatsNewHtml = (items, unread) => {
    const SHOWN = 3;
    if (!unread) {
      return `<div class="grow wn-collapsed"><button type="button" class="link-btn wn-line" data-action="toggle-whats-new-line" aria-expanded="false" aria-controls="wn-all">${icon("chevronDown", "i wn-caret")}<span>What's new, ${esc(A.plural(items.length, "note"))}</span></button>` +
        `<ul id="wn-all" hidden>${items.map(i => wnItem(i, false)).join("")}</ul></div>`;
    }
    return `<div class="grow"><h2>What's new</h2><ul>${items.map((i, n) => wnItem(i, n >= SHOWN)).join("")}</ul>
      ${items.length > SHOWN ? `<button type="button" class="link-btn small wn-more" data-action="toggle-whats-new" aria-expanded="false">Show all (${esc(items.length)})</button>` : ""}</div>
      <button type="button" class="icon-btn sm" data-action="dismiss-whats-new" aria-label="Dismiss what's new" title="Mark as read">${icon("x")}</button>`;
  };
  function paintWhatsNew(unread) {
    const box = $("#whats-new");
    box.innerHTML = A.whatsNewHtml(whatsNewItems, unread);
    box.classList.toggle("wn-is-collapsed", !unread);
  }
  async function showWhatsNew() {
    const box = $("#whats-new");
    let items;
    try { items = (await A.api("GET", "/api/whats-new")).items; } catch (e) { return; }
    if (!items.length) return;
    const stamp = `${items[0].date}|${items.length}`;
    let dismissed = "";
    try { dismissed = localStorage.getItem(whatsNewKey()) || ""; } catch (e) { /* private mode */ }
    whatsNewItems = items;
    box.dataset.stamp = stamp;
    paintWhatsNew(dismissed !== stamp);
    whatsNewReady = true;
    syncWhatsNew();
  }
  actions["toggle-whats-new"] = () => {
    const box = $("#whats-new"), btn = $('[data-action="toggle-whats-new"]', box);
    const open = btn.getAttribute("aria-expanded") !== "true";
    $$("li[data-more]", box).forEach(li => { li.hidden = !open; });
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = open ? "Show fewer" : `Show all (${$$("li", box).length})`;
  };
  // The collapsed one-liner opens and closes the full list in place.
  actions["toggle-whats-new-line"] = () => {
    const box = $("#whats-new"), btn = $('[data-action="toggle-whats-new-line"]', box), list = $("#wn-all", box);
    if (!btn || !list) return;
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    list.hidden = !open;
  };
  actions["dismiss-whats-new"] = () => {
    const box = $("#whats-new");
    try { localStorage.setItem(whatsNewKey(), box.dataset.stamp || ""); } catch (e) { /* private mode */ }
    paintWhatsNew(false);
    syncWhatsNew();
    const line = $('[data-action="toggle-whats-new-line"]', box);
    if (line && !box.hidden) line.focus({ preventScroll: true }); else $("#view").focus({ preventScroll: true });
  };

  // "About and privacy" (FOR-28 G2): the footer shows one short link; the full privacy text is server-rendered into the
  // inert <template id="about-privacy-tpl"> (app name escaped by pages.ts) and opens here, from the footer link or the
  // account menu. Nothing user-typed goes into it.
  A.aboutPrivacyHtml = () => {
    const tpl = document.getElementById("about-privacy-tpl");
    return tpl ? tpl.innerHTML.trim() : "";
  };
  actions["about-privacy"] = () => {
    const body = A.aboutPrivacyHtml();
    if (!body) return;
    A.openDialog({ title: "About and privacy", className: "modal-sm about-privacy", body,
      footer: `<button type="button" class="btn" data-close autofocus>Close</button>` });
  };

  // The signed-in user's role, flags and capabilities. Boot calls it, and so does the permissions editor after a save.
  async function loadMe() {
    const me = await A.api("GET", "/api/auth/me");
    A.user = me.user; A.perms = me.permissions; A.caps = me.capabilities || {}; A.csrf = me.csrfToken;
    if (typeof A.startIdleWatch === "function") A.startIdleWatch(me.idleMinutes);
  }

  // Only a real permission denial (code "forbidden") says "Only Admins". Other 403s, such as an expired CSRF token, get a generic message.
  function permSaveError(err) {
    if (err && err.data && err.data.code === "step_up_required") return err.message;
    if (err && err.status === 403) return err.data && err.data.code === "forbidden" ? "Only Admins can change permissions." : "Could not save. Reload the page and try again.";
    return (err && err.message) || "Could not save permissions. Try again.";
  }

  /** Blocks the CRM until the seeded owner changes their temporary password. */
  function showMustChangePassword() {
    const shell = $("#shell"), top = document.querySelector(".topbar");
    if (shell) shell.hidden = true;
    if (top) top.hidden = true;
    let gate = $("#must-change-pw");
    if (!gate) {
      gate = document.createElement("main");
      gate.id = "must-change-pw";
      gate.className = "auth-page";
      document.body.appendChild(gate);
    }
    gate.hidden = false;
    gate.innerHTML = `<div class="auth-card" role="dialog" aria-labelledby="mcp-title" aria-modal="true">
      <h1 id="mcp-title">Choose a new password</h1>
      <p class="small">For security, change the temporary password before using the CRM.</p>
      <form class="form" id="mcp-form" novalidate>
        <div class="form-summary" role="alert" hidden></div>
        <div class="field"><label class="lbl" for="mcp-cur">Current password</label><input id="mcp-cur" name="currentPassword" type="password" autocomplete="current-password" required></div>
        <div class="field"><label class="lbl" for="mcp-new">New password</label><input id="mcp-new" name="newPassword" type="password" autocomplete="new-password" required></div>
        <div class="field"><label class="lbl" for="mcp-new2">New password again</label><input id="mcp-new2" name="confirmPassword" type="password" autocomplete="new-password" required></div>
        <button type="submit" class="btn" id="mcp-btn">Change password</button>
      </form>
      <p class="small muted"><button type="button" class="link-btn" data-action="logout">Sign out</button></p></div>`;
    const form = $("#mcp-form", gate);
    form.currentPassword.focus();
    form.addEventListener("submit", async ev => {
      ev.preventDefault();
      const sum = $(".form-summary", form);
      $$(".field-err", form).forEach(n => n.remove());
      $$("[aria-invalid]", form).forEach(n => n.removeAttribute("aria-invalid"));
      if (sum) { sum.hidden = true; sum.textContent = ""; }
      if (form.newPassword.value !== form.confirmPassword.value) {
        const p = document.createElement("p");
        p.className = "field-err small err-text";
        p.textContent = "The two new passwords do not match.";
        form.confirmPassword.closest(".field").appendChild(p);
        form.confirmPassword.setAttribute("aria-invalid", "true");
        form.confirmPassword.focus();
        return;
      }
      const btn = $("#mcp-btn", form);
      btn.disabled = true;
      try {
        await A.api("POST", "/api/account/password", { currentPassword: form.currentPassword.value, newPassword: form.newPassword.value });
        A.toast("Password changed.");
        gate.hidden = true;
        if (shell) shell.hidden = false;
        if (top) top.hidden = false;
        A.user.mustChangePassword = false;
        await boot();
      } catch (err) {
        const fields = (err && err.data && err.data.fields) || {};
        let first = null;
        for (const [name, msg] of Object.entries(fields)) {
          const input = form.elements[name];
          if (!input) continue;
          const p = document.createElement("p");
          p.className = "field-err small err-text";
          p.textContent = msg;
          input.closest(".field").appendChild(p);
          input.setAttribute("aria-invalid", "true");
          first = first || input;
        }
        if (sum) { sum.textContent = err.message || "Could not change password."; sum.hidden = false; }
        if (first) first.focus();
        btn.disabled = false;
      }
    });
  }

  // renderQuickCreate runs again after every refresh, so items that depend on bootstrap flags (New client) appear.
  A.afterRefresh = () => { if (A.user) { syncImportMenuItems(); renderQuickCreate(); } if (A.aiAssistant) A.aiAssistant.syncTopButton(); };

  async function boot() {
    const view = $("#view");
    view.innerHTML = A.ui && A.ui.skeleton ? A.ui.skeleton("page", { label: "Loading…" }) : `<div class="card"><p class="muted">Loading…</p></div>`;
    try {
      await loadMe();
      if (A.user && A.user.mustChangePassword) {
        showMustChangePassword();
        return;
      }
      renderUser();
      renderQuickCreate();
      showWhatsNew();
      await A.refresh();
      A.render();
    } catch (err) {
      if (err.status === 401) return;
      view.innerHTML = errorCard(err.message);
    }
  }

  A.applyTheme();
  initShell();
  $("#theme-btn").addEventListener("click", () => {
    A.prefs.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    A.savePrefs(); A.applyTheme();
  });
  boot();
})();
