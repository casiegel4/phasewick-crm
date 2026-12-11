// App shell, routing, search, dashboard and pipeline. Depends on core.js (window.App) and data.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, $, $$, icon } = A;

  const S = (A.state = {
    pipe: { q: "", owner: "", agency: "", role: "", route: "", setAside: "", match: "", sort: "", closed: false },
    partners: { q: "", type: "", ta: "", vehicle: "" },
    contacts: { q: "", kind: "", owner: "", due: "" },
    fu: { q: "", owner: "", type: "", done: false },
    contracts: { q: "", status: "" }
  });
  A.views = {};
  A.actions = {};
  A.details = {};

  A.STAGE_COLOR = { Identified: "var(--c6)", Qualifying: "var(--c8)", Capture: "var(--c2)", Proposal: "var(--c4)", Submitted: "var(--c1)", Won: "var(--c5)", Lost: "var(--c7)", "No-bid": "var(--c6)" };
  const STAGE_BADGE = { Identified: "", Qualifying: "b-purple", Capture: "b-blue", Proposal: "b-accent", Submitted: "b-blue", Won: "b-green", Lost: "b-red", "No-bid": "" };
  const NAV = [
    ["dashboard", "Dashboard", "home"], ["pipeline", "Pipeline", "board"], ["respond", "Respond-by", "timer"], ["followups", "Follow-ups", "checkCircle"],
    ["contacts", "Contacts", "user"], ["partners", "Partners", "partners"], ["contracts", "Contracts", "doc"], ["reports", "Reports", "chart"]
  ];

  // ---------- shared render helpers ----------
  A.stageBadge = s => `<span class="badge ${STAGE_BADGE[s] || ""}">${esc(s)}</span>`;
  A.taBadge = t => `<span class="badge ${{ Signed: "b-green", "In draft": "b-amber", Expired: "b-red" }[t] || ""}">TA: ${esc(t)}</span>`;
  A.ndaBadge = t => `<span class="badge ${{ "On file": "b-green", Requested: "b-amber" }[t] || ""}">NDA: ${esc(t)}</span>`;
  A.roleBadge = p => p.role === "Prime" ? `<span class="badge b-blue">Prime</span>`
    : `<span class="badge b-purple">Sub${p.prime && A.get("partner", p.prime) ? " to " + esc(A.get("partner", p.prime).name) : ""}</span>`;
  A.avatar = id => { const m = A.member(id); return `<span class="avatar" title="${esc(m.name)}" aria-hidden="true">${esc(A.initials(m.name))}</span><span class="sr-only">Owner ${esc(m.name)}</span>`; };
  A.when = iso => {
    if (!A.isISO(iso)) return `<span class="when">No date</span>`;
    const n = A.daysFrom(iso);
    let txt, cls = "";
    if (n < 0) { txt = n === -1 ? "1 day overdue" : `${-n} days overdue`; cls = "late"; }
    else if (n === 0) { txt = "Today"; cls = "today"; }
    else if (n === 1) txt = "Tomorrow";
    else if (n < 7) txt = `In ${n} days`;
    else txt = A.fmtDate(iso);
    return `<span class="when ${cls}" title="${esc(A.fmtLong(iso))}">${esc(txt)}</span>`;
  };
  A.dueHTML = p => {
    if (!A.isISO(p.due)) return `<span class="when">No due date</span>`;
    if (!A.isOpen(p) || p.stage === "Submitted") return `<span class="when" title="${esc(A.fmtLong(p.due))}">Due ${esc(A.fmtDate(p.due))}</span>`;
    const n = A.daysFrom(p.due);
    const txt = n < 0 ? `Past due by ${A.plural(-n, "day")}` : n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : n < 7 ? `Due in ${n} days` : `Due ${A.fmtDate(p.due)}`;
    return `<span class="when ${n < 0 ? "late" : n <= 1 ? "today" : ""}" title="${esc(A.fmtLong(p.due))}">${esc(txt)}</span>`;
  };
  A.scoreBadge = p => {
    const s = A.score(p), band = s.band.label.toLowerCase();
    return `<span class="badge score ${s.band.cls}" title="Match score ${s.total} of 100, ${band} fit. Sample scoring model, not advice.">Match ${s.total}<span class="sr-only"> out of 100, ${band} fit</span></span>`;
  };
  A.SCORE_NOTE = "Sample scoring model for this demo only. It is not advice and does not predict an award.";
  A.whyScore = p => {
    const s = A.score(p);
    return `<div class="why">
      <div class="why-head"><div class="why-total ${s.band.cls}" aria-hidden="true"><b>${s.total}</b><small>of 100</small></div>
        <div class="grow"><strong>${esc(s.band.label)} fit<span class="sr-only">, match score ${s.total} out of 100</span></strong><p class="small muted">${esc(A.SCORE_NOTE)}</p></div>
        <button type="button" class="btn ghost sm" data-action="edit-profile">${icon("sliders")}Our profile</button></div>
      <ul class="why-list">${s.factors.map(f => {
        const share = f.weight ? f.points / f.weight : 0;
        return `<li><div class="why-row"><span class="why-lbl">${esc(f.label)}</span>
          <span class="bar-track" aria-hidden="true"><span class="bar-fill" style="--w:${share * 100}%;--bar:${share >= 1 ? "var(--c5)" : share > 0 ? "var(--c4)" : "var(--c6)"}"></span></span>
          <span class="why-pts"><span aria-hidden="true">${f.points}<span class="muted"> / ${f.weight}</span></span><span class="sr-only">${f.points} of ${f.weight} points</span></span></div>
          <p class="why-reason">${esc(f.reason)}</p></li>`;
      }).join("")}</ul></div>`;
  };
  A.empty = (ic, title, text, btn = "", sm) => `<div class="empty ${sm ? "sm" : ""}">${sm ? "" : `<div class="empty-icon">${icon(ic)}</div>`}<strong>${esc(title)}</strong><p>${esc(text)}</p>${btn}</div>`;
  A.partnerName = id => (A.get("partner", id) || {}).name || "";
  A.contactName = id => (A.get("contact", id) || {}).name || "";
  A.viewerIsAll = () => !A.prefs.viewer || A.prefs.viewer === "ALL";
  A.mine = owner => A.viewerIsAll() || owner === A.prefs.viewer;
  A.lastTouch = c => (c.log || []).reduce((m, l) => (l.d > m ? l.d : m), "");
  A.nextFollowup = (field, id) => A.db.followups.filter(f => !f.done && f[field] === id).sort(A.byDate("due"))[0];
  A.teamOpts = () => A.db.team.map(m => ({ value: m.id, label: m.name }));
  A.partnerOpts = () => A.db.partners.slice().sort((a, b) => a.name.localeCompare(b.name)).map(p => ({ value: p.id, label: p.name, sub: p.type }));
  A.contactOpts = () => A.db.contacts.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => ({ value: c.id, label: c.name, sub: c.org }));
  A.pursuitOpts = () => A.db.pursuits.slice().sort((a, b) => a.title.localeCompare(b.title)).map(p => ({ value: p.id, label: p.title, sub: p.solicitation }));
  A.agencies = () => A.unique(A.db.pursuits.map(p => p.agency).concat(A.db.contracts.map(c => c.agency)));
  A.vehicles = () => A.unique(A.db.partners.flatMap(p => p.vehicles || []).concat(A.db.pursuits.map(p => p.vehicle), A.db.contracts.map(c => c.vehicle)));

  A.filterSelect = (key, label, opts, value, allLabel) => {
    const list = (typeof opts === "function" ? opts() : opts).map(o => (typeof o === "object" ? o : { value: o, label: o }));
    return `<select data-filter="${key}" aria-label="${esc(label)}"><option value="">${esc(allLabel)}</option>${list.map(o => `<option value="${esc(o.value)}"${String(o.value) === String(value) ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
  };
  // Filters re-render only the results area so the focused control keeps focus while typing.
  A.bindFilters = (root, state, update, initial = {}) => {
    const defaults = JSON.parse(JSON.stringify(state));
    Object.keys(defaults).forEach(k => { defaults[k] = typeof defaults[k] === "boolean" ? false : ""; });
    Object.assign(defaults, initial);
    const clear = root.querySelector("[data-clear]");
    const sync = () => { if (clear) clear.hidden = !Object.keys(defaults).some(k => state[k] !== defaults[k] && (state[k] || defaults[k])); };
    root.addEventListener("input", e => {
      const f = e.target.dataset && e.target.dataset.filter;
      if (!f) return;
      state[f] = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      sync(); update();
    });
    if (clear) clear.addEventListener("click", () => {
      Object.assign(state, defaults);
      $$("[data-filter]", root).forEach(el => { if (el.type === "checkbox") el.checked = !!defaults[el.dataset.filter]; else el.value = ""; });
      sync(); update();
      const q = root.querySelector('[data-filter="q"]');
      if (q) q.focus();
    });
    sync();
  };
  A.countLabel = (n, total, word) => n === total ? A.plural(total, word) : `${n} of ${A.plural(total, word)}`;

  // ---------- focus-preserving render ----------
  const focusSelector = el => {
    if (!el || el === document.body) return null;
    if (el.id) return "#" + CSS.escape(el.id);
    const d = el.dataset || {};
    if (d.action) return `[data-action="${d.action}"]${d.id ? `[data-id="${d.id}"]` : ""}`;
    if (d.filter) return `[data-filter="${d.filter}"]`;
    if (d.pmode) return `[data-pmode="${d.pmode}"]`;
    return null;
  };
  A.keepFocus = fn => {
    const a = document.activeElement;
    const sel = focusSelector(a);
    const dlg = a && a.closest && a.closest("dialog");
    fn();
    const lost = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
    if (sel && lost) {
      const root = dlg && dlg.isConnected ? dlg : document;
      const el = root.querySelector(sel);
      if (el) el.focus();
    }
  };

  // ---------- routing ----------
  A.route = () => { const r = location.hash.replace(/^#\/?/, "").split(/[?/]/)[0] || "dashboard"; return A.views[r] ? r : "dashboard"; };
  A.go = r => { if (location.hash === "#/" + r) A.render(); else location.hash = "#/" + r; };
  // Deep links such as #/pipeline/o1 or #/partners/p1 open that record over its list page.
  const DEEP = { pipeline: "pursuit", partners: "partner", contacts: "contact", contracts: "contract" };
  const deepParts = () => location.hash.replace(/^#\/?/, "").split("?")[0].split("/");
  A.openFromHash = () => {
    const [view, raw] = deepParts();
    const kind = DEEP[view], id = raw && decodeURIComponent(raw);
    if (kind && id && A.get(kind, id)) A.openDetail(kind, id);
  };

  function renderNav() {
    const r = A.route();
    const late = A.db.followups.filter(f => A.isLate(f) && A.mine(f.owner)).length;
    const urgent = A.respondUrgent ? A.respondUrgent() : 0;
    $("#nav").innerHTML = NAV.map(([id, label, ic]) => `<a href="#/${id}"${id === r ? ' aria-current="page"' : ""}>${icon(ic)}<span>${label}</span>${id === "followups" && late ? `<span class="count" title="Overdue follow-ups">${late}<span class="sr-only"> overdue</span></span>` : ""}${id === "respond" && urgent ? `<span class="count" title="Overdue or due within 24 hours">${urgent}<span class="sr-only"> overdue or due within 24 hours</span></span>` : ""}</a>`).join("");
    const cur = NAV.find(n => n[0] === r);
    document.title = `${cur ? cur[1] : "Dashboard"} · IQ Sig Workspace (sample data)`;
  }

  A.render = () => {
    if (!A.db) return;
    A.keepFocus(() => {
      renderNav();
      A.views[A.route()].render($("#view"));
      A.refreshDetail();
    });
  };

  // ---------- detail dialogs (one at a time, refreshed in place) ----------
  A.detail = null;
  A.openDetail = (kind, id) => {
    const rec = A.get(kind, id);
    if (!rec) return;
    if (A.detail && A.detail.api.el.open) {
      A.detail.kind = kind; A.detail.id = id;
      A.refreshDetail();
      const h = A.detail.api.el.querySelector(".modal-head h2");
      h.setAttribute("tabindex", "-1"); h.focus();
      A.detail.api.el.querySelector(".modal-body").scrollTop = 0;
      return;
    }
    const d = A.details[kind](rec);
    const api = A.openDialog({
      title: d.title, body: d.body, footer: d.footer || " ", className: "modal-detail",
      onClose: () => {
        if (A.detail && A.detail.api === api) A.detail = null;
        if (!A.detail && deepParts()[1]) history.replaceState(null, "", "#/" + A.route());
      }
    });
    A.detail = { kind, id, api };
    const h = api.el.querySelector(".modal-head h2");
    h.setAttribute("tabindex", "-1"); h.focus();
  };
  A.refreshDetail = () => {
    const det = A.detail;
    if (!det || !det.api.el.open) return;
    const rec = A.get(det.kind, det.id);
    if (!rec) { det.api.close(); return; }
    const d = A.details[det.kind](rec);
    const el = det.api.el;
    el.querySelector(".modal-head h2").textContent = d.title;
    el.querySelector(".modal-body").innerHTML = d.body;
    const foot = el.querySelector(".modal-foot");
    if (foot) foot.innerHTML = d.footer || "";
    if (det.after) det.after(el);
    if (A.detailAfter[det.kind]) A.detailAfter[det.kind](el, rec);
  };
  A.detailAfter = {};
  A.section = (title, inner, extra = "") => `<h3>${esc(title)}${extra}</h3>${inner}`;
  A.closeDetail = () => { if (A.detail) A.detail.api.close(); };

  // ---------- global click delegation ----------
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-action]");
    if (!b) return;
    const fn = A.actions[b.dataset.action];
    if (fn) { e.preventDefault(); fn(b.dataset.id, b, e); }
  });

  // ---------- global search ----------
  function searchResults(q) {
    if (!q.trim()) return [];
    const out = [];
    A.db.pursuits.forEach(p => { if (A.matches(q, p.title, p.agency, p.solicitation, p.vehicle, p.naics)) out.push({ kind: "pursuit", id: p.id, label: p.title, sub: `${p.agency} · ${p.stage}`, tag: "Pursuit" }); });
    A.db.partners.forEach(p => { if (A.matches(q, p.name, p.caps, p.vehicles, p.type)) out.push({ kind: "partner", id: p.id, label: p.name, sub: `${p.type} · ${(p.vehicles || []).length} vehicles`, tag: "Partner" }); });
    A.db.contacts.forEach(c => { if (A.matches(q, c.name, c.org, c.role, c.email)) out.push({ kind: "contact", id: c.id, label: c.name, sub: `${c.role} · ${c.org}`, tag: "Contact" }); });
    A.db.contracts.forEach(c => { if (A.matches(q, c.title, c.number, c.vehicle, c.agency)) out.push({ kind: "contract", id: c.id, label: c.title, sub: `${c.number} · ${c.agency}`, tag: "Contract" }); });
    return out.slice(0, 10);
  }
  function bindSearch() {
    const input = $("#gsearch"), box = $("#gresults");
    let items = [], active = -1;
    const close = () => { box.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; };
    const paint = () => {
      $$("button", box).forEach((b, i) => { b.classList.toggle("active", i === active); b.setAttribute("aria-selected", i === active ? "true" : "false"); });
      if (active >= 0) input.setAttribute("aria-activedescendant", `gr-${active}`); else input.removeAttribute("aria-activedescendant");
    };
    const show = () => {
      const q = input.value;
      items = searchResults(q);
      active = -1;
      if (!q.trim()) { close(); return; }
      box.innerHTML = items.length
        ? items.map((r, i) => `<button type="button" role="option" id="gr-${i}" tabindex="-1" data-i="${i}"><span><span class="strong">${esc(r.label)}</span><br><span class="muted small">${esc(r.sub)}</span></span><span class="kind">${r.tag}</span></button>`).join("")
        : `<div class="none">No matches for “${esc(q)}”.</div>`;
      box.hidden = false;
      input.setAttribute("aria-expanded", "true");
      A.announce(items.length ? `${A.plural(items.length, "result")}. Use arrow keys to choose.` : "No matches.");
    };
    const pick = i => { const r = items[i]; if (!r) return; close(); input.value = ""; A.openDetail(r.kind, r.id); };
    input.addEventListener("input", show);
    input.addEventListener("focus", () => { if (input.value.trim()) show(); });
    input.addEventListener("keydown", e => {
      if (e.key === "ArrowDown" && items.length) { e.preventDefault(); active = (active + 1) % items.length; paint(); }
      else if (e.key === "ArrowUp" && items.length) { e.preventDefault(); active = (active - 1 + items.length) % items.length; paint(); }
      else if (e.key === "Enter") { e.preventDefault(); pick(active >= 0 ? active : 0); }
      else if (e.key === "Escape") { if (!box.hidden) { e.preventDefault(); close(); } else input.value = ""; }
    });
    box.addEventListener("mousedown", e => e.preventDefault());
    box.addEventListener("click", e => { const b = e.target.closest("button[data-i]"); if (b) pick(+b.dataset.i); });
    input.addEventListener("blur", () => setTimeout(close, 120));
    document.addEventListener("keydown", e => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t.closest && (t.closest("input, textarea, select, [contenteditable]") || t.closest("dialog"))) return;
      e.preventDefault(); input.focus();
    });
  }

  // ---------- pursuits: form, detail, actions ----------
  const nextSample = () => {
    const nums = A.db.pursuits.map(p => (/^SAMPLE-(\d{4})$/.exec(p.solicitation || "") || [])[1]).filter(Boolean).map(Number);
    return "SAMPLE-" + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(4, "0");
  };

  A.pursuitForm = (rec, preset = {}) => {
    const values = rec ? JSON.parse(JSON.stringify(rec)) : Object.assign({
      stage: "Identified", owner: A.actor(), priority: "Medium", bid: "Pending", role: "Prime", route: "Own bid",
      type: "Sources Sought", setAside: "Small Business", solicitation: nextSample(), partners: [], contacts: [], due: A.dayOffset(21)
    }, preset);
    A.formDialog({
      title: rec ? "Edit pursuit" : "New pursuit",
      submitLabel: rec ? "Save changes" : "Add pursuit",
      values,
      fields: [
        { section: "Opportunity" },
        { name: "title", label: "Title", required: true, full: true, max: 90, placeholder: "e.g. Network Operations Support" },
        { name: "agency", label: "Agency", required: true, list: A.agencies, max: 80, placeholder: "e.g. Office of Demo Programs" },
        { name: "solicitation", label: "Solicitation number", required: true, max: 30, help: "Fictional in this demo, e.g. SAMPLE-0021." },
        { name: "type", label: "Notice type", type: "select", options: A.SOL_TYPES },
        { name: "setAside", label: "Set-aside", type: "select", options: A.SET_ASIDES },
        { name: "naics", label: "NAICS", max: 6, inputmode: "numeric", placeholder: "541512" },
        { name: "incumbent", label: "Incumbent", max: 60, placeholder: "Unknown" },
        { section: "Route to market" },
        { name: "role", label: "Our role", type: "select", options: A.ROLES },
        { name: "route", label: "Route", type: "select", options: A.ROUTES },
        { name: "prime", label: "Prime partner", type: "select", empty: "Choose a prime", options: () => A.partnerOpts(), showIf: v => v.role === "Sub" },
        { name: "vehicle", label: "Contract vehicle", list: A.vehicles, max: 80, showIf: v => v.route === "Partner vehicle" || v.route === "OTA consortium", help: "The vehicle this bid goes through." },
        { name: "partners", label: "Teaming partners", type: "checks", full: true, options: () => A.partnerOpts(), emptyText: "Add partners on the Partners page first." },
        { section: "Capture" },
        { name: "stage", label: "Stage", type: "select", options: A.STAGES },
        { name: "owner", label: "Owner", type: "select", options: A.teamOpts },
        { name: "due", label: "Response due", type: "date", required: true },
        { name: "priority", label: "Priority", type: "select", options: A.PRIORITIES },
        { name: "bid", label: "Bid / no-bid", type: "select", options: A.BIDS },
        { name: "bidReason", label: "No-bid reason", type: "textarea", rows: 2, max: 300, full: true, showIf: v => v.bid === "No-bid" || v.stage === "No-bid" },
        { name: "contacts", label: "Agency and partner contacts", type: "checks", full: true, options: () => A.contactOpts(), emptyText: "No contacts yet." },
        { name: "notes", label: "Notes", type: "textarea", rows: 3, max: 1000, full: true }
      ],
      validate: v => {
        const e = {};
        if (v.naics && !/^\d{6}$/.test(v.naics)) e.naics = "NAICS codes are 6 digits.";
        if (A.db.pursuits.some(p => p.solicitation.toLowerCase() === v.solicitation.toLowerCase() && (!rec || p.id !== rec.id))) e.solicitation = "Another pursuit already uses this number.";
        if ((v.bid === "No-bid" || v.stage === "No-bid") && !v.bidReason) e.bidReason = "Add a short reason for the no-bid decision.";
        if (v.role === "Sub" && v.route === "Partner vehicle" && !v.prime) e.prime = "Choose the prime whose vehicle this goes through.";
        return e;
      },
      onSubmit: v => {
        if (v.stage === "No-bid" || v.bid === "No-bid") { v.stage = "No-bid"; v.bid = "No-bid"; }
        if (v.role !== "Sub") v.prime = "";
        if (v.bid !== "No-bid") v.bidReason = "";
        if (rec) {
          const from = rec.stage;
          A.commit("Pursuit updated", () => {
            Object.assign(rec, v);
            if (from !== v.stage) { rec.closed = A.CLOSED.includes(v.stage) ? A.TODAY : ""; A.addHistory(rec, `Stage moved from ${from} to ${v.stage}.`); }
            else A.addHistory(rec, "Details edited.");
          });
        } else {
          const p = Object.assign({ id: A.uid("o"), created: A.TODAY, closed: A.CLOSED.includes(v.stage) ? A.TODAY : "", history: [] }, v);
          A.addHistory(p, "Created.");
          A.commit(`Added "${p.title}"`, () => A.db.pursuits.unshift(p), { actions: [{ label: "Open", run: () => A.openDetail("pursuit", p.id) }] });
        }
      }
    });
  };

  A.fuRows = (list, opts = {}) => list.length ? `<ul class="rows">${list.map(f => {
    const c = A.get("contact", f.contact), p = A.get("pursuit", f.pursuit);
    const bits = [esc(f.type)];
    if (c && opts.hide !== "contact") bits.push(`<button type="button" class="link-btn" data-action="open-contact" data-id="${c.id}">${esc(c.name)}</button>`);
    if (p && opts.hide !== "pursuit") bits.push(`<button type="button" class="link-btn" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button>`);
    if (opts.owner !== false) bits.push(esc(A.member(f.owner).name));
    return `<li class="${f.done ? "done" : ""}">
      <button type="button" class="check-btn" data-action="toggle-followup" data-id="${f.id}" aria-pressed="${f.done}" aria-label="${f.done ? "Mark not done" : "Mark done"}: ${esc(f.text)}">${icon("check")}</button>
      <div class="grow"><div class="line1">${esc(f.text)}</div><div class="line2">${bits.join(" · ")}</div></div>
      ${f.done ? `<span class="when">Done ${esc(A.fmtDate(f.doneOn || f.due))}</span>` : A.when(f.due)}
      ${opts.edit !== false ? `<button type="button" class="icon-btn sm bare" data-action="edit-followup" data-id="${f.id}" aria-label="Edit follow-up: ${esc(f.text)}">${icon("edit")}</button>` : ""}
    </li>`;
  }).join("")}</ul>` : "";

  A.details.pursuit = p => {
    const prime = A.get("partner", p.prime);
    const fus = A.db.followups.filter(f => f.pursuit === p.id).sort((a, b) => (a.done - b.done) || A.byDate("due")(a, b));
    const partners = (p.partners || []).map(id => A.get("partner", id)).filter(Boolean);
    const contacts = (p.contacts || []).map(id => A.get("contact", id)).filter(Boolean);
    const contract = A.db.contracts.find(c => c.recompete === p.id);
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v || '<span class="muted">Not set</span>'}</dd></div>`;
    const body = `
      <div class="detail-top">${A.scoreBadge(p)}${A.stageBadge(p.stage)}${A.roleBadge(p)}<span class="badge">${esc(p.setAside)}</span>${p.priority === "High" ? '<span class="badge b-red">High priority</span>' : ""}${p.bid === "Pending" ? '<span class="badge b-amber">Bid decision pending</span>' : p.bid === "Bid" ? '<span class="badge b-green">Bid</span>' : ""}</div>
      <dl class="detail-grid">
        ${row("Agency", esc(p.agency))}${row("Solicitation", `${esc(p.solicitation)} <span class="muted">· ${esc(p.type)}</span>`)}
        ${row("Route to market", esc(p.route))}${row("Vehicle", esc(p.vehicle))}
        ${row("Prime", prime ? `<button type="button" class="link-btn" data-action="open-partner" data-id="${prime.id}">${esc(prime.name)}</button>` : p.role === "Prime" ? "We are prime" : "")}
        ${row("Incumbent", esc(p.incumbent))}
        ${row("Response due", A.isISO(p.due) ? `${esc(A.fmtDate(p.due))} · ${A.dueHTML(p)}` : "")}${row("NAICS", esc(p.naics))}
        ${row("Owner", esc(A.member(p.owner).name))}${row("Priority", esc(p.priority))}
        ${contract ? row("Recompete of", `<button type="button" class="link-btn" data-action="open-contract" data-id="${contract.id}">${esc(contract.number)}</button>`) : ""}
      </dl>
      ${A.section("Why this score", A.whyScore(p))}
      ${p.bid === "No-bid" && p.bidReason ? A.section("No-bid reason", `<p class="notes">${esc(p.bidReason)}</p>`) : ""}
      ${p.notes ? A.section("Notes", `<p class="notes">${esc(p.notes)}</p>`) : ""}
      ${A.section("Teaming partners", partners.length ? `<div class="chip-list">${partners.map(x => `<button type="button" class="chip link-btn" data-action="open-partner" data-id="${x.id}">${esc(x.name)}</button>`).join("")}</div>` : `<p class="muted small">No teaming partners yet.</p>`)}
      ${A.section("Contacts", contacts.length ? `<div class="chip-list">${contacts.map(x => `<button type="button" class="chip link-btn" data-action="open-contact" data-id="${x.id}">${esc(x.name)} <span class="muted">· ${esc(x.role)}</span></button>`).join("")}</div>` : `<p class="muted small">No contacts linked.</p>`)}
      ${A.section("Follow-ups", (A.fuRows(fus, { hide: "pursuit" }) || `<p class="muted small">No follow-ups yet.</p>`) + `<button type="button" class="btn ghost sm" style="margin-top:8px" data-action="new-followup" data-pursuit="${p.id}">${icon("plus")}Add follow-up</button>`)}
      ${A.section("History", (p.history || []).length ? `<ul class="timeline">${p.history.map(h => `<li>${esc(h.text)}<div class="meta">${esc(A.fmtDate(h.d))} · ${esc(A.member(h.by).name)}</div></li>`).join("")}</ul>` : `<p class="muted small">No history yet.</p>`)}`;
    const footer = `<button type="button" class="btn danger-ghost spacer" data-action="delete-pursuit" data-id="${p.id}">${icon("trash")}Delete</button>
      <button type="button" class="btn ghost" data-action="move-pursuit" data-id="${p.id}">${icon("move")}Move stage</button>
      <button type="button" class="btn" data-action="edit-pursuit" data-id="${p.id}">${icon("edit")}Edit</button>`;
    return { title: p.title, body, footer };
  };

  A.actions["open-pursuit"] = id => A.openDetail("pursuit", id);
  A.actions["new-pursuit"] = (id, b) => A.pursuitForm(null, b.dataset.stage ? { stage: b.dataset.stage } : {});
  A.actions["edit-pursuit"] = id => A.pursuitForm(A.get("pursuit", id));
  A.actions["move-pursuit"] = id => stagePicker(id);
  A.actions["delete-pursuit"] = id => {
    const p = A.get("pursuit", id);
    if (!p) return;
    A.confirm({
      title: "Delete pursuit?",
      message: `Delete <strong>${esc(p.title)}</strong>? Its follow-ups stay but are no longer linked to it. You can undo right after.`,
      onConfirm: () => {
        if (A.detail && A.detail.id === id) A.closeDetail();
        A.commit(`Deleted "${p.title}"`, () => {
          A.db.pursuits = A.db.pursuits.filter(x => x.id !== id);
          A.db.followups.forEach(f => { if (f.pursuit === id) f.pursuit = ""; });
          A.db.contracts.forEach(c => { if (c.recompete === id) c.recompete = ""; });
          A.db.responses.forEach(r => { if (r.pursuit === id) r.pursuit = ""; });
        });
      }
    });
  };

  function stagePicker(id) {
    const p = A.get("pursuit", id);
    if (!p) return;
    A.openDialog({
      title: "Move to stage", className: "modal-sm",
      body: `<p class="muted" style="margin-bottom:12px">${esc(p.title)}</p>
        <div class="stage-pick" role="group" aria-label="Stages">${A.STAGES.map(s => `<button type="button" class="stage-opt" data-stage="${esc(s)}" style="--stage:${A.STAGE_COLOR[s]}"${s === p.stage ? ' aria-current="true"' : ""}><span class="dot" aria-hidden="true"></span>${esc(s)}${s === p.stage ? ' <span class="muted small">(current)</span>' : ""}</button>`).join("")}</div>`,
      onMount: (dlg, api) => {
        const cur = dlg.querySelector('[aria-current="true"]');
        if (cur) setTimeout(() => cur.focus(), 0);
        dlg.addEventListener("click", e => {
          const b = e.target.closest("[data-stage]");
          if (!b) return;
          api.close();
          A.moveStage(id, b.dataset.stage);
        });
      }
    });
  }

  A.moveStage = (id, stage) => {
    const p = A.get("pursuit", id);
    if (!p || p.stage === stage) return;
    const from = p.stage;
    const apply = reason => {
      A.commit(`"${p.title}" moved to ${stage}`, () => {
        p.stage = stage;
        p.closed = A.CLOSED.includes(stage) ? A.TODAY : "";
        if (stage === "No-bid") { p.bid = "No-bid"; p.bidReason = reason; }
        else if (p.bid === "No-bid") { p.bid = "Pending"; p.bidReason = ""; }
        if (["Proposal", "Submitted", "Won", "Lost"].includes(stage) && p.bid === "Pending") p.bid = "Bid";
        A.addHistory(p, `Stage moved from ${from} to ${stage}.${reason ? " Reason: " + reason : ""}`);
      }, { actions: stage === "Won" && A.contractForm ? [{ label: "Add contract", run: () => A.contractForm(null, A.contractFromPursuit(p)) }] : [] });
      A.announce(`${p.title} moved from ${from} to ${stage}.`);
    };
    if (stage === "No-bid") {
      A.formDialog({
        title: "Record no-bid decision", submitLabel: "Mark no-bid",
        intro: `Why is the team passing on <strong>${esc(p.title)}</strong>?`,
        values: { bidReason: p.bidReason },
        fields: [{ name: "bidReason", label: "No-bid reason", type: "textarea", required: true, full: true, max: 300, placeholder: "e.g. Scope is outside our current bench" }],
        onSubmit: v => apply(v.bidReason)
      });
      return;
    }
    apply("");
  };

  // ---------- our profile (inputs to the sample match score) ----------
  const codeList = s => String(s || "").split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
  A.ELIGIBILITY = A.SET_ASIDES.filter(s => s !== "Full and Open" && s !== "Not applicable");
  A.actions["edit-profile"] = () => {
    const pr = A.db.profile;
    A.formDialog({
      title: "Our profile", submitLabel: "Save and rescore",
      intro: "These settings feed the <strong>sample scoring model</strong> behind every match score. It is a demo on a fictional company, not advice. Scores update as soon as you save.",
      values: { naicsText: pr.naics.join("\n"), setAsides: pr.setAsides.slice(), vehiclesText: pr.vehicles.join("\n") },
      fields: [
        { name: "naicsText", label: "Our capabilities (NAICS codes)", type: "textarea", rows: 4, full: true, max: 400, placeholder: "541512", help: "6-digit codes, one per line or separated by commas. A code in the same 4-digit industry group earns half points." },
        { name: "setAsides", label: "Set-aside eligibilities", type: "checks", full: true, options: A.ELIGIBILITY },
        { name: "vehiclesText", label: "Contract vehicles we hold", type: "textarea", rows: 2, full: true, max: 400, help: "One per line. Vehicles held by partners are read from the Partners page." }
      ],
      validate: v => {
        const bad = codeList(v.naicsText).filter(c => !/^\d{6}$/.test(c));
        return bad.length ? { naicsText: `NAICS codes are 6 digits. Check ${bad.slice(0, 3).join(", ")}.` } : {};
      },
      onSubmit: v => {
        A.commit("Profile saved. Match scores updated.", () => {
          A.db.profile = {
            naics: Array.from(new Set(codeList(v.naicsText))),
            setAsides: A.ELIGIBILITY.filter(s => v.setAsides.includes(s)),
            vehicles: Array.from(new Set(String(v.vehiclesText || "").split("\n").map(s => s.trim()).filter(Boolean)))
          };
        });
        A.announce("Profile saved. Match scores updated.");
      }
    });
  };

  // ---------- mock SAM.gov import (fictional list, no network) ----------
  const fromSample = s => {
    const p = {
      id: A.uid("o"), title: s.title, agency: s.agency, solicitation: s.solicitation, naics: s.naics, type: s.type, setAside: s.setAside,
      role: s.role, route: s.route, vehicle: s.vehicle, prime: "", partners: [], contacts: [], stage: "Identified", owner: A.actor(),
      priority: "Medium", due: s.due, bid: "Pending", bidReason: "", incumbent: "Unknown",
      notes: `${s.summary} Imported from the SAM.gov sample list (fictional). Notice: ${s.notice}.`, created: A.TODAY, closed: "", history: []
    };
    A.addHistory(p, "Imported from the SAM.gov sample list.");
    return p;
  };
  A.actions["sam-import"] = () => {
    const samples = window.IQ_SAM_SAMPLE(A.dayOffset);
    const have = new Set(A.db.pursuits.map(p => String(p.solicitation).toLowerCase()));
    const isDup = s => have.has(s.solicitation.toLowerCase());
    const fresh = samples.filter(s => !isDup(s)).length;
    const body = `
      <p class="callout">${icon("doc")}<span><strong>Sample data only.</strong> A live import would use the free SAM.gov Get Opportunities API with a key from the account owner.</span></p>
      <p class="small muted" style="margin:10px 0 8px">Six made-up solicitations. Match scores use Our profile and the sample scoring model (not advice). New pursuits start in Identified.</p>
      <div class="import-tools">${fresh ? `<button type="button" class="link-btn small" data-select-all>Select all new</button>` : ""}<span class="small muted" data-sel-count aria-live="polite">0 selected</span></div>
      <ul class="import-list">${samples.map((s, i) => {
        const dup = isDup(s);
        return `<li${dup ? ' class="dup"' : ""}><label class="imp" for="imp-${i}">
          <input type="checkbox" id="imp-${i}" value="${i}"${dup ? " disabled" : ""} aria-describedby="imp-${i}-meta">
          <span class="grow"><span class="line1">${esc(s.title)}</span>
            <span class="line2" id="imp-${i}-meta">${esc(s.agency)} · ${esc(s.solicitation)} · ${esc(s.type)}<br>NAICS ${esc(s.naics)} · ${esc(s.setAside)} · due ${esc(A.fmtDate(s.due))}${dup ? " · already in the pipeline" : ""}</span>
            <span class="line2 faint">${esc(s.notice)}</span></span>
          <span class="imp-side">${A.scoreBadge(Object.assign({ prime: "", partners: [], stage: "Identified" }, s))}${dup ? '<span class="badge" aria-hidden="true">In pipeline</span>' : ""}</span>
        </label></li>`;
      }).join("")}</ul>`;
    const footer = `<button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn" data-add disabled>${icon("plus")}Add to pipeline</button>`;
    A.openDialog({
      title: "Import from SAM.gov (sample)", body, footer, className: "modal-form",
      onMount: (dlg, api) => {
        const boxes = $$('.import-list input[type="checkbox"]:not([disabled])', dlg);
        const add = dlg.querySelector("[data-add]"), count = dlg.querySelector("[data-sel-count]");
        const picked = () => boxes.filter(b => b.checked).map(b => samples[+b.value]);
        const sync = () => {
          const n = picked().length;
          count.textContent = `${n} selected`;
          add.disabled = !n;
          add.innerHTML = `${icon("plus")}${n ? `Add ${A.plural(n, "pursuit")}` : "Add to pipeline"}`;
        };
        dlg.addEventListener("change", sync);
        const all = dlg.querySelector("[data-select-all]");
        if (all) all.addEventListener("click", () => { boxes.forEach(b => { b.checked = true; }); sync(); });
        add.addEventListener("click", () => {
          const list = picked();
          const now = new Set(A.db.pursuits.map(p => String(p.solicitation).toLowerCase()));
          const toAdd = list.filter(s => !now.has(s.solicitation.toLowerCase()));
          const skipped = list.length - toAdd.length;
          api.close();
          if (!toAdd.length) { A.toast("Nothing added. Those solicitation numbers are already in the pipeline."); return; }
          const msg = `Added ${A.plural(toAdd.length, "pursuit")} to Identified${skipped ? `, skipped ${A.plural(skipped, "duplicate")}` : ""}`;
          A.commit(msg, () => { toAdd.slice().reverse().forEach(s => A.db.pursuits.unshift(fromSample(s))); });
          A.announce(msg);
        });
        sync();
      }
    });
  };

  // ---------- pipeline view ----------
  const pursuitMatches = (p, st) =>
    (st.closed || A.isOpen(p)) &&
    (!st.owner || p.owner === st.owner) && (!st.agency || p.agency === st.agency) && (!st.role || p.role === st.role) &&
    (!st.route || p.route === st.route) && (!st.setAside || p.setAside === st.setAside) && matchOK(p, st.match) &&
    A.matches(st.q, p.title, p.agency, p.solicitation, p.vehicle, p.naics, A.partnerName(p.prime), p.incumbent);
  const matchOK = (p, m) => {
    if (!m) return true;
    const n = A.score(p).total;
    return m === "weak" ? n < A.SCORE_BANDS[1].min : n >= Number(m);
  };
  const MATCH_OPTS = [
    { value: String(A.SCORE_BANDS[0].min), label: `Strong match (${A.SCORE_BANDS[0].min}+)` },
    { value: String(A.SCORE_BANDS[1].min), label: `Fair or better (${A.SCORE_BANDS[1].min}+)` },
    { value: "weak", label: `Weak match (under ${A.SCORE_BANDS[1].min})` }
  ];
  const pipeSort = st => st.sort === "score"
    ? (a, b) => (A.score(b).total - A.score(a).total) || A.byDate("due")(a, b)
    : A.byDate("due");

  const pcard = p => `<article class="pcard" draggable="true" data-id="${p.id}" style="--stage:${A.STAGE_COLOR[p.stage]}">
      <button type="button" class="title-btn t" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button>
      <div class="agency">${esc(p.agency)} · ${esc(p.solicitation)}</div>
      <div class="badges">${A.scoreBadge(p)}${A.roleBadge(p)}<span class="badge">${esc(p.setAside)}</span>${p.bid === "Pending" && A.isOpen(p) ? '<span class="badge b-amber">Bid decision pending</span>' : ""}${p.priority === "High" && A.isOpen(p) ? '<span class="badge b-red">High</span>' : ""}</div>
      <div class="foot"><div class="left">${A.avatar(p.owner)}${A.dueHTML(p)}</div>
        <button type="button" class="icon-btn sm bare" data-action="move-pursuit" data-id="${p.id}" aria-label="Move ${esc(p.title)} to another stage" title="Move to stage">${icon("move")}</button></div>
    </article>`;

  A.views.pipeline = {
    render(el) {
      const st = S.pipe;
      const mode = A.prefs.pipeMode === "list" ? "list" : "board";
      el.innerHTML = `
        <div class="page-head"><div><h1>Pipeline</h1><p>Every pursuit from first look to award.</p></div>
          <div class="actions">
            <div class="seg" role="group" aria-label="Layout">
              <button type="button" data-pmode="board" aria-pressed="${mode === "board"}">${icon("board")}Board</button>
              <button type="button" data-pmode="list" aria-pressed="${mode === "list"}">${icon("list")}List</button>
            </div>
            <button type="button" class="btn ghost" data-action="sam-import">${icon("download")}Import from SAM.gov (sample)</button>
            <button type="button" class="btn" data-action="new-pursuit">${icon("plus")}New pursuit</button>
          </div></div>
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search pursuits" placeholder="Search title, agency, number, vehicle" value="${esc(st.q)}"></div>
          ${A.filterSelect("owner", "Owner", A.teamOpts, st.owner, "All owners")}
          ${A.filterSelect("agency", "Agency", A.unique(A.db.pursuits.map(p => p.agency)), st.agency, "All agencies")}
          ${A.filterSelect("role", "Prime or sub", A.ROLES, st.role, "Prime and sub")}
          ${A.filterSelect("route", "Route to market", A.ROUTES, st.route, "All routes")}
          ${A.filterSelect("setAside", "Set-aside", A.SET_ASIDES, st.setAside, "All set-asides")}
          ${A.filterSelect("match", "Match score", MATCH_OPTS, st.match, "Any match score")}
          ${A.filterSelect("sort", "Sort pursuits", [{ value: "score", label: "Sort: match, high first" }], st.sort, "Sort: due date")}
          <label class="toggle"><input type="checkbox" data-filter="closed"${st.closed ? " checked" : ""}> Show won, lost and no-bid</label>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="pipe-count" aria-live="polite"></span>
        </div>
        <p class="board-hint" ${mode === "board" ? "" : "hidden"}>Drag a card to another column, or use its ${icon("move", "i")} button to pick a stage (works with touch and keyboard). Match scores come from a sample scoring model, not advice.</p>
        <div id="pipe-results"></div>`;
      const update = () => this.results(el);
      A.bindFilters(el.querySelector(".toolbar"), st, update);
      el.querySelector(".seg").addEventListener("click", e => {
        const b = e.target.closest("[data-pmode]");
        if (!b) return;
        A.prefs.pipeMode = b.dataset.pmode; A.savePrefs();
        A.render();
      });
      update();
    },
    results(el) {
      const st = S.pipe;
      const box = el.querySelector("#pipe-results");
      const all = A.db.pursuits.filter(p => st.closed || A.isOpen(p));
      const list = A.db.pursuits.filter(p => pursuitMatches(p, st));
      el.querySelector("#pipe-count").textContent = A.countLabel(list.length, all.length, "pursuit");
      if (!A.db.pursuits.length) { box.innerHTML = `<div class="card">${A.empty("board", "No pursuits yet", "Add the first opportunity you are tracking.", `<button type="button" class="btn" data-action="new-pursuit">${icon("plus")}New pursuit</button>`)}</div>`; return; }
      if (A.prefs.pipeMode === "list") {
        if (!list.length) { box.innerHTML = `<div class="card">${A.empty("filter", "No pursuits match", "Try clearing a filter or the search.")}</div>`; return; }
        const sorted = list.slice().sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || pipeSort(st)(a, b));
        box.innerHTML = `<p class="score-note small muted">${esc(A.SCORE_NOTE)} <button type="button" class="link-btn small" data-action="edit-profile">Edit our profile</button></p>
          <div class="table-wrap"><table><caption class="sr-only">Pursuits${st.sort === "score" ? ", sorted by match score, highest first" : ", sorted by due date"}</caption><thead><tr><th scope="col">Pursuit</th><th scope="col"${st.sort === "score" ? ' aria-sort="descending"' : ""}>Match</th><th scope="col">Stage</th><th scope="col" class="hide-sm">Agency</th><th scope="col" class="hide-sm">Role and route</th><th scope="col" class="hide-sm">Set-aside</th><th scope="col">Due</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
          ${sorted.map(p => `<tr><td><button type="button" class="title-btn" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button><div class="line2">${esc(p.solicitation)} · ${esc(A.member(p.owner).name)}</div></td>
            <td>${A.scoreBadge(p)}</td><td>${A.stageBadge(p.stage)}</td><td class="hide-sm">${esc(p.agency)}</td>
            <td class="hide-sm">${esc(p.role)} · ${esc(p.route)}${p.vehicle ? `<div class="line2">${esc(p.vehicle)}</div>` : ""}</td>
            <td class="hide-sm">${esc(p.setAside)}</td><td>${A.dueHTML(p)}</td>
            <td><button type="button" class="icon-btn sm bare" data-action="move-pursuit" data-id="${p.id}" aria-label="Move ${esc(p.title)} to another stage">${icon("move")}</button></td></tr>`).join("")}
          </tbody></table></div>`;
        return;
      }
      const stages = st.closed ? A.STAGES : A.OPEN;
      box.innerHTML = `<div class="board">${stages.map(s => {
        const cards = list.filter(p => p.stage === s).sort(pipeSort(st));
        return `<section class="col" data-stage="${esc(s)}" style="--stage:${A.STAGE_COLOR[s]}" aria-label="${esc(s)}, ${A.plural(cards.length, "pursuit")}">
          <div class="col-head"><span class="dot" aria-hidden="true"></span><h2 style="font-size:13px">${esc(s)}</h2><span class="n">${cards.length}</span>
            ${A.isOpen({ stage: s }) ? `<button type="button" class="icon-btn sm bare" style="margin-left:auto" data-action="new-pursuit" data-stage="${esc(s)}" aria-label="Add pursuit in ${esc(s)}">${icon("plus")}</button>` : ""}</div>
          <div class="col-body">${cards.map(pcard).join("") || `<div class="col-empty">${st.q || st.owner || st.agency || st.role || st.route || st.setAside || st.match ? "No matches" : "Drop a pursuit here"}</div>`}</div>
        </section>`;
      }).join("")}</div>`;
      bindDnD(box);
    }
  };

  function bindDnD(box) {
    const cols = $$(".col", box);
    $$(".pcard", box).forEach(c => {
      c.addEventListener("dragstart", e => {
        e.dataTransfer.setData("text/plain", c.dataset.id);
        e.dataTransfer.effectAllowed = "move";
        c.classList.add("dragging");
      });
      c.addEventListener("dragend", () => { c.classList.remove("dragging"); cols.forEach(x => x.classList.remove("drop-ok")); });
    });
    cols.forEach(col => {
      col.addEventListener("dragover", e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.classList.add("drop-ok"); });
      col.addEventListener("dragleave", e => { if (!col.contains(e.relatedTarget)) col.classList.remove("drop-ok"); });
      col.addEventListener("drop", e => {
        e.preventDefault();
        col.classList.remove("drop-ok");
        const id = e.dataTransfer.getData("text/plain");
        if (id) A.moveStage(id, col.dataset.stage);
      });
    });
  }

  // ---------- dashboard ----------
  const bars = (rows, opts = {}) => {
    const max = Math.max(1, ...rows.map(r => r.v));
    return `<div class="bars">${rows.map(r => `<div class="bar-row"><span class="lbl" title="${esc(r.label)}">${esc(r.label)}</span><span class="bar-track" aria-hidden="true"><span class="bar-fill" style="--w:${(r.v / max) * 100}%;--bar:${r.color || "var(--c1)"}"></span></span><span class="v">${r.v}${opts.suffix || ""}</span></div>`).join("")}</div>`;
  };
  A.bars = bars;

  A.views.dashboard = {
    render(el) {
      const db = A.db;
      const open = db.pursuits.filter(A.isOpen);
      const due30 = open.filter(p => p.stage !== "Submitted" && A.isISO(p.due) && A.daysFrom(p.due) >= 0 && A.daysFrom(p.due) <= 30).sort(A.byDate("due"));
      const myFU = db.followups.filter(f => !f.done && A.mine(f.owner));
      const late = myFU.filter(A.isLate);
      const soon = myFU.filter(f => A.isISO(f.due) && A.daysFrom(f.due) <= 7).sort(A.byDate("due"));
      const yearAgo = A.dayOffset(-365);
      const closed12 = db.pursuits.filter(p => (p.stage === "Won" || p.stage === "Lost") && p.closed >= yearAgo);
      const won = closed12.filter(p => p.stage === "Won").length;
      const rate = closed12.length ? Math.round((won / closed12.length) * 100) : null;
      const activeC = db.contracts.filter(c => A.isISO(c.end) && A.daysFrom(c.end) >= 0);
      const ending = activeC.filter(c => A.daysFrom(c.end) <= 365);
      const viewer = A.viewerIsAll() ? null : A.member(A.prefs.viewer);
      const best = open.map(p => ({ p, n: A.score(p).total })).sort((a, b) => (b.n - a.n) || A.byDate("due")(a.p, b.p)).slice(0, 5).map(x => x.p);
      const h = new Date().getHours();
      const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";

      const attention = [];
      open.filter(p => p.bid === "Pending" && A.isISO(p.due) && A.daysFrom(p.due) <= 21).sort(A.byDate("due")).forEach(p =>
        attention.push(`<li><span class="badge b-amber">Bid decision</span><div class="grow"><button type="button" class="title-btn" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button><div class="line2">Still pending · response due ${esc(A.fmtDate(p.due))}</div></div></li>`));
      db.partners.forEach(pt => {
        const uses = open.filter(p => p.prime === pt.id || (p.partners || []).includes(pt.id)).length;
        if (uses && pt.ta !== "Signed") attention.push(`<li>${A.taBadge(pt.ta)}<div class="grow"><button type="button" class="title-btn" data-action="open-partner" data-id="${pt.id}">${esc(pt.name)}</button><div class="line2">On ${A.plural(uses, "open pursuit")} without a signed teaming agreement</div></div></li>`);
      });
      activeC.filter(c => A.daysFrom(c.end) <= 240 && !c.recompete).forEach(c =>
        attention.push(`<li><span class="badge b-red">Recompete</span><div class="grow"><button type="button" class="title-btn" data-action="open-contract" data-id="${c.id}">${esc(c.title)}</button><div class="line2">Ends in ${c.end ? A.daysFrom(c.end) : "?"} days · no recompete pursuit yet</div></div><button type="button" class="btn ghost sm" data-action="track-recompete" data-id="${c.id}">Track</button></li>`));

      el.innerHTML = `
        <div class="page-head"><div><h1>${viewer ? `${greet}, ${esc(viewer.name.split(" ")[0])}` : "Team overview"}</h1><p>${esc(A.fmtLong(A.TODAY))} · numbers below are computed live from the sample records.</p></div>
          <div class="actions"><button type="button" class="btn ghost" data-action="new-followup">${icon("plus")}Follow-up</button><button type="button" class="btn" data-action="new-pursuit">${icon("plus")}New pursuit</button></div></div>
        <div class="tiles">
          <a class="tile" href="#/pipeline"><div class="label">Open pursuits</div><div class="value">${open.length}</div><div class="hint">${open.filter(p => p.role === "Prime").length} as prime · ${open.filter(p => p.role === "Sub").length} as sub</div></a>
          <a class="tile" href="#/pipeline"><div class="label">Responses due in 30 days</div><div class="value">${due30.length}</div><div class="hint">${due30.filter(p => A.daysFrom(p.due) <= 7).length} this week</div></a>
          <a class="tile ${late.length ? "warn" : ""}" href="#/followups"><div class="label">${viewer ? "Your overdue follow-ups" : "Overdue follow-ups"}</div><div class="value">${late.length}</div><div class="hint">${myFU.length} open in total</div></a>
          <a class="tile" href="#/reports"><div class="label">Win rate, last 12 months</div><div class="value">${rate === null ? "–" : rate + "%"}</div><div class="hint">${won} won · ${closed12.length - won} lost</div></a>
          <a class="tile" href="#/contracts"><div class="label">Contracts ending in 12 months</div><div class="value">${ending.length}</div><div class="hint">${ending.filter(c => c.recompete).length} with a recompete tracked</div></a>
        </div>
        <div class="grid g2">
          ${A.respondCard ? A.respondCard() : ""}
          <section class="card" aria-labelledby="d-fu"><div class="card-head"><h2 id="d-fu">${viewer ? "Your follow-ups" : "Team follow-ups"} <span class="sub">· overdue and next 7 days</span></h2><a class="small" href="#/followups">View all</a></div>
            ${A.fuRows(soon.slice(0, 8), { owner: !viewer }) || A.empty("checkCircle", "You're all caught up", "Nothing overdue or due in the next week.", "", true)}
            ${soon.length > 8 ? `<p class="small muted" style="margin-top:8px">+ ${soon.length - 8} more on the Follow-ups page</p>` : ""}</section>
          <section class="card" aria-labelledby="d-due"><div class="card-head"><h2 id="d-due">Upcoming response deadlines <span class="sub">· next 30 days</span></h2><a class="small" href="#/pipeline">Pipeline</a></div>
            ${due30.length ? `<ul class="rows">${due30.slice(0, 8).map(p => `<li><div class="grow"><button type="button" class="title-btn line1" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button><div class="line2">${esc(p.agency)} · ${esc(p.role)} · ${esc(p.setAside)}</div></div>${A.stageBadge(p.stage)}${A.when(p.due)}</li>`).join("")}</ul>` : A.empty("clock", "No deadlines in the next 30 days", "New pursuits with due dates show up here.", "", true)}</section>
          <section class="card" aria-labelledby="d-best"><div class="card-head"><h2 id="d-best">Best matches <span class="sub">· top 5 open, sample scoring model</span></h2><button type="button" class="link-btn small" data-action="edit-profile">Our profile</button></div>
            ${best.length ? `<ul class="rows">${best.map(p => `<li><div class="grow"><button type="button" class="title-btn line1" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button><div class="line2">${esc(p.agency)} · ${esc(p.stage)}</div></div>${A.scoreBadge(p)}${A.dueHTML(p)}</li>`).join("")}</ul>
              <p class="small muted" style="margin-top:8px">${esc(A.SCORE_NOTE)}</p>` : A.empty("star", "No open pursuits to score", "Add or import a pursuit to see match scores.", "", true)}</section>
          <section class="card" aria-labelledby="d-att"><div class="card-head"><h2 id="d-att">Needs attention</h2><span class="sub">${A.plural(attention.length, "item")}</span></div>
            ${attention.length ? `<ul class="rows">${attention.slice(0, 7).join("")}</ul>` : A.empty("checkCircle", "Nothing needs attention", "Bid decisions, agreements and recompetes are all in order.", "", true)}</section>
          <section class="card span-all" aria-labelledby="d-stage"><div class="card-head"><h2 id="d-stage">Open pipeline by stage</h2><a class="small" href="#/reports">Reports</a></div>
            ${open.length ? bars(A.OPEN.map(s => ({ label: s, v: open.filter(p => p.stage === s).length, color: A.STAGE_COLOR[s] }))) : A.empty("board", "No open pursuits", "Add one to start the pipeline.", "", true)}</section>
        </div>`;
    }
  };

  // ---------- boot ----------
  function boot() {
    A.db = A.load();
    A.save();
    const viewer = $("#viewer");
    viewer.innerHTML = A.db.team.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join("") + `<option value="ALL">Whole team</option>`;
    if (!A.db.team.some(m => m.id === A.prefs.viewer) && A.prefs.viewer !== "ALL") A.prefs.viewer = A.db.team[0] ? A.db.team[0].id : "ALL";
    viewer.value = A.prefs.viewer;
    viewer.addEventListener("change", () => { A.prefs.viewer = viewer.value; A.savePrefs(); A.render(); A.announce(`Viewing as ${viewer.options[viewer.selectedIndex].text}`); });
    A.applyTheme();
    $("#theme-btn").addEventListener("click", () => {
      A.prefs.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      A.savePrefs(); A.applyTheme();
    });
    if (window.matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (!A.prefs.theme) A.applyTheme(); });
    const reset = () => A.confirm({
      title: "Reset sample data?",
      message: "This replaces everything in this browser with the original fictional sample records. Your edits will be lost.",
      confirmLabel: "Reset sample data",
      onConfirm: () => {
        A.closeDetail();
        A.db = A.seed(); A.save(); A.render();
        A.toast("Sample data restored");
      }
    });
    $("#reset-btn").addEventListener("click", reset);
    $("#reset-btn-2").addEventListener("click", reset);
    bindSearch();
    window.addEventListener("hashchange", () => {
      $$("dialog[open]").forEach(d => d.close());
      A.render();
      window.scrollTo(0, 0);
      $("#view").focus({ preventScroll: true });
      A.openFromHash();
    });
    A.render();
    A.openFromHash();
    if (!A.persistOK) A.toast("This browser is blocking storage, so changes will not be saved.");
  }
  document.addEventListener("DOMContentLoaded", boot);
})();
