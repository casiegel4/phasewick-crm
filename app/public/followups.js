// Follow-ups: reminders tied to a partner, contact or pursuit, with a due date, an owner (a user), notes and a done state.
// Data and permissions come from the server; the owner of a follow-up may complete it, and logging a touchpoint linked to it
// (client.js, tp-new) completes it too. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const { empty, bindFilters, save, countLabel, readOnlyNote, indexTabs, bindIndexTabs, filterChip, toggleChip, when } = A.ui;
  const actions = A.actions;
  // dueSoon: tile preset + Filters chip for "Due in the next 7 days" (not overdue).
  // Batch 3: q is the shared list search box (tabs never write it).
  const S = { q: "", scope: "", status: "open", overdue: false, dueSoon: false };
  const BASE = { scope: "", status: "open", overdue: false, dueSoon: false };
  if (A.listFilters) A.listFilters.followups = S;
  else A.listFilters = { followups: S };

  const FU_TYPES = ["Call", "Email", "Meeting", "Task"];
  const TYPE_TONE = { __proto__: null, Call: "info", Email: "neutral", Meeting: "warn" };
  const followups = () => (A.db && A.db.followups) || [];
  const isLate = f => !f.done && A.isISO(f.due) && A.daysFrom(f.due) < 0;
  const isDueIn = (f, days) => !f.done && A.isISO(f.due) && A.daysFrom(f.due) >= 0 && A.daysFrom(f.due) <= days;
  const myTeam = () => A.ui.myTeamId();
  /** Same rule as the server: assigned to me, or (for rows from before owners were users) owned by my team entry. */
  const isMine = f => (f.ownerUser != null ? f.ownerUser === A.user.id : !!myTeam() && f.owner === myTeam());
  A.fuLateMine = () => followups().filter(f => isLate(f) && isMine(f)).length;
  // Batch 3 Today: the same "mine" rule as the Mine tab and the nav badge.
  A.fuIsMine = isMine;
  const byDue = (a, b) => (a.done - b.done) || A.byDate("due")(a, b);

  // ---------- form ----------
  const byName = (list, label) => list.slice().sort((a, b) => label(a).localeCompare(label(b)));
  const fuForm = (rec, link = {}) => {
    const owners = () => ((A.db && A.db.assignees) || []).map(u => ({ value: String(u.id), label: u.name }));
    // FOR-28 FU2: make the required link obvious (section label + helper + validation). Lead with the prefilled link when opened from a record.
    const linkFields = [
      { name: "partner", label: "Partner", type: "select", empty: "No partner", options: () => byName(A.db.partners, p => p.name).map(p => ({ value: p.id, label: p.name })) },
      { name: "contact", label: "Contact", type: "select", empty: "No contact", options: () => byName(A.db.contacts, c => c.name).map(c => ({ value: c.id, label: c.name })) },
      { name: "pursuit", label: "Pursuit", type: "select", empty: "No pursuit", options: () => byName(A.db.pursuits, p => p.title).map(p => ({ value: p.id, label: p.title })) }
    ];
    const leadKey = link.pursuit ? "pursuit" : link.contact ? "contact" : link.partner ? "partner" : "pursuit";
    linkFields.sort((a, b) => (a.name === leadKey ? -1 : b.name === leadKey ? 1 : 0));
    linkFields[0] = Object.assign({}, linkFields[0], { help: "Required: choose a partner, contact, or pursuit." });
    A.formDialog({
      title: rec ? "Edit follow-up" : "New follow-up",
      submitLabel: rec ? "Save changes" : "Add follow-up",
      intro: rec || !A.demoMode() ? "" : "Use made-up details only. This CRM holds fictional data in Phase 1.",
      values: rec ? Object.assign({}, rec, { ownerUser: rec.ownerUser != null ? String(rec.ownerUser) : "" })
        : Object.assign({ text: "", type: "Task", due: A.dayOffset(1), ownerUser: String(A.user.id), partner: "", contact: "", pursuit: "", notes: "" }, link),
      fields: [
        { name: "text", label: "Follow-up", required: true, full: true, max: 200, placeholder: "e.g. Call about teaming agreement redlines" },
        { name: "type", label: "Type", type: "select", required: true, options: FU_TYPES },
        { name: "due", label: "Due", type: "date", required: true },
        { name: "ownerUser", label: "Owner", type: "select", required: true, empty: "Choose an owner", options: owners },
        { section: "Link to one of these" },
        ...linkFields,
        { name: "notes", label: "Notes", type: "textarea", full: true, max: 2000 }
      ],
      validate: v => (v.partner || v.contact || v.pursuit ? {} : { [leadKey]: "Link to a partner, contact, or pursuit." }),
      onSubmit: v => {
        const body = Object.assign({}, v, { ownerUser: Number(v.ownerUser) });
        save(rec ? A.api("PUT", `/api/followups/${encodeURIComponent(rec.id)}`, body) : A.api("POST", "/api/followups", body), rec ? "Follow-up updated" : `Added "${v.text}"`);
        return false;
      }
    });
  };
  actions["fu-new"] = (id, el) => {
    const d = (el && el.dataset) || {}, link = {};
    for (const k of ["partner", "contact", "pursuit"]) if (d[k]) link[k] = d[k];
    fuForm(null, link);
  };
  actions["fu-edit"] = id => { const f = A.get("followup", id); if (f) fuForm(f); };
  actions["fu-delete"] = id => {
    const f = A.get("followup", id);
    if (!f) return;
    A.confirm({
      title: "Delete follow-up?",
      message: `Delete <strong>${esc(f.text)}</strong>? This is recorded in the activity log.`,
      // G11: held behind an Undo toast; the DELETE goes out when the toast times out or is dismissed.
      onConfirm: () => A.ui.deleteLater({ kind: "followup", id, url: `/api/followups/${encodeURIComponent(id)}`, label: `Follow-up "${f.text}"` })
    });
  };

  // ---------- page ----------
  const linksHTML = f => {
    const pa = A.get("partner", f.partner), c = A.get("contact", f.contact), p = A.get("pursuit", f.pursuit);
    const out = [pa ? `<a href="#/partner/${esc(encodeURIComponent(pa.id))}">${esc(pa.name)}</a>` : "", c ? `<a href="#/contact/${esc(encodeURIComponent(c.id))}">${esc(c.name)}</a>` : "",
      p ? `<a href="#/pursuit/${esc(encodeURIComponent(p.id))}">${esc(p.title)}</a>` : ""].filter(Boolean);
    return out.length ? out.join('<span class="muted"> · </span>') : '<span class="muted">Not linked</span>';
  };
  const rowHTML = f => {
    const done = A.can("edit", A.fuCompleteRec(f)), edit = A.can("edit", f), del = A.can("delete", f);
    return `<tr class="${f.done ? "closed" : ""}" data-id="${esc(f.id)}">
      <td class="fu-chk"><button type="button" class="check-btn" data-action="toggle-followup" data-id="${esc(f.id)}" aria-pressed="${esc(f.done)}" aria-label="${f.done ? "Mark not done" : "Mark done"}: ${esc(f.text)}"${done ? "" : ' disabled title="Read-only for your role"'}>${icon("check")}</button></td>
      <td class="fu-main"><div>${A.ui.tag(f.type, { tone: TYPE_TONE[f.type], plain: !TYPE_TONE[f.type] })}</div><div class="line1 fu-text">${esc(f.text)}</div>${f.notes ? `<div class="line2 fu-notes">${esc(f.notes)}</div>` : ""}</td>
      <td class="fu-links">${linksHTML(f)}</td>
      <td class="fu-due">${f.done ? `<span class="when">Done ${esc(A.fmtDate(f.doneOn || f.due))}</span>` : when(f.due)}</td>
      <td class="hide-sm fu-owner">${esc(A.fuOwnerName(f)) || '<span class="muted">No owner</span>'}</td>
      <td class="act fu-act"><div class="act-row">
        ${f.contact && !f.done && A.get("contact", f.contact) && A.can("create") ? `<button type="button" class="icon-btn sm bare" data-action="tp-new" data-id="${esc(f.contact)}" data-followup="${esc(f.id)}" aria-label="Log touchpoint: ${esc(f.text)}" title="Log touchpoint (completes this follow-up)">${icon("log")}</button>` : ""}
        ${edit ? `<button type="button" class="icon-btn sm bare" data-action="fu-edit" data-id="${esc(f.id)}" aria-label="Edit follow-up: ${esc(f.text)}" title="Edit">${icon("edit")}</button>` : ""}
        ${del ? `<button type="button" class="icon-btn sm bare" data-action="fu-delete" data-id="${esc(f.id)}" aria-label="Delete follow-up: ${esc(f.text)}" title="Delete">${icon("trash")}</button>` : ""}
      </div></td>
    </tr>`;
  };
  const rowMatch = (f, st) => {
    if (!((!st.scope || isMine(f)) && (st.status === "open" ? !f.done : st.status === "done" ? f.done : true) && (!st.overdue || isLate(f)) && (!st.dueSoon || isDueIn(f, 7)))) return false;
    if (!st.q) return true;
    const pa = A.get("partner", f.partner), c = A.get("contact", f.contact), p = A.get("pursuit", f.pursuit);
    return A.matches(st.q, f.text, f.type, f.notes, A.fuOwnerName ? A.fuOwnerName(f) : "", pa && pa.name, c && c.name, p && p.title);
  };
  A.listMatch = A.listMatch || {};
  A.listMatch.followups = rowMatch;

  // Batch 2 FU1: KPI tiles are clickable presets; chips a tab already covers stay hidden; the rest live under Filters.
  const FU_PRESETS = {
    mineLate: { scope: "mine", status: "open", overdue: true, dueSoon: false },
    teamLate: { scope: "", status: "open", overdue: true, dueSoon: false },
    due7: { scope: "", status: "open", overdue: false, dueSoon: true }
  };
  const presetPressed = key => {
    const p = FU_PRESETS[key];
    return !!p && S.scope === p.scope && S.overdue === p.overdue && S.dueSoon === p.dueSoon && S.status === p.status;
  };
  actions["fu-preset"] = (id, el) => {
    const key = (el && el.dataset && el.dataset.preset) || id;
    const set = FU_PRESETS[key];
    if (!set) return;
    Object.assign(S, BASE, set);
    // Only teamLate matches the Overdue tab exactly. Other presets clear the remembered tab so
    // indexTabs on first paint does not overwrite scope / dueSoon.
    A.prefs.tab = Object.assign({}, A.prefs.tab, { followups: key === "teamLate" ? "overdue" : "" });
    if (A.savePrefs) A.savePrefs();
    if (A.route() === "followups") A.render(); else location.hash = "#/followups";
  };

  A.views.followups = {
    title: "Follow-ups",
    render(el) {
      const all = followups(), open = all.filter(f => !f.done);
      const tabs = { page: "followups", label: "Follow-up views", panel: "fu-results", st: S, base: BASE, count: st => all.filter(f => rowMatch(f, st)).length,
        presets: [{ key: "open", label: "Open", set: {} }, { key: "mine", label: "Mine", set: { scope: "mine" } }, { key: "overdue", label: "Overdue", set: { overdue: true } },
          { key: "done", label: "Done", set: { status: "done" } }] };
      const mineLateN = A.fuLateMine(), teamLateN = open.filter(isLate).length, due7N = open.filter(f => isDueIn(f, 7)).length;
      // LEGACY_FEATURES=fu-tiles: static KPI tiles (#49); default keeps clickable presets.
      const fuTilesLegacy = !!(A.legacy && A.legacy("fu-tiles"));
      // LEGACY_FEATURES=list-inline: chips start visible (Filters button remains).
      const listInline = !!(A.legacy && A.legacy("list-inline"));
      const tile = (preset, label, value, hint, warn) =>
        `<button type="button" class="tile fu-preset${warn ? " warn" : ""}${presetPressed(preset) ? " is-pressed" : ""}" data-action="fu-preset" data-preset="${esc(preset)}" aria-pressed="${esc(String(presetPressed(preset)))}">
          <div class="label">${esc(label)}</div><div class="value">${esc(A.fmtNum(value))}</div><div class="hint">${esc(hint)}</div></button>`;
      const staticTiles = `<div class="tiles fu-tiles">
          <div class="tile ${mineLateN ? "warn" : ""}"><div class="label">Your overdue</div><div class="value">${esc(A.fmtNum(mineLateN))}</div><div class="hint">${esc(A.plural(open.filter(isMine).length, "open follow-up"))} assigned to you</div></div>
          <div class="tile"><div class="label">Overdue, whole team</div><div class="value">${esc(A.fmtNum(teamLateN))}</div><div class="hint">${esc(A.plural(open.length, "open follow-up"))}</div></div>
          <div class="tile"><div class="label">Due in the next 7 days</div><div class="value">${esc(A.fmtNum(due7N))}</div><div class="hint">not overdue yet</div></div>
        </div>`;
      const presetTiles = `<div class="tiles fu-tiles" role="group" aria-label="Follow-up presets">
          ${tile("mineLate", "Your overdue", mineLateN, `${A.plural(open.filter(isMine).length, "open follow-up")} assigned to you`, !!mineLateN)}
          ${tile("teamLate", "Overdue, whole team", teamLateN, A.plural(open.length, "open follow-up"), false)}
          ${tile("due7", "Due in the next 7 days", due7N, "not overdue yet", false)}
        </div>`;
      el.innerHTML = `
        <div class="page-head"><div><h1>Follow-ups</h1><p>Calls, emails, meetings and tasks tied to a partner, contact or pursuit, soonest due first.</p></div>
          <div class="actions">${A.can("create") ? `<button type="button" class="btn" data-action="fu-new">${icon("plus")}New follow-up</button>` : ""}</div></div>
        ${readOnlyNote()}
        ${fuTilesLegacy ? staticTiles : presetTiles}
        ${indexTabs(tabs)}
        <div class="toolbar fu-toolbar list-toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search follow-ups" placeholder="Search follow-ups" value="${esc(S.q || "")}"></div>
          <button type="button" class="btn ghost sm fu-filters-btn list-filters-btn" data-fu-filters aria-expanded="${esc(listInline)}" aria-controls="fu-filters-panel">${icon("filter")}Filters<span class="fu-filters-n" hidden></span></button>
          <div class="fu-filters-panel list-filters-panel${listInline ? "" : " is-collapsed"}" id="fu-filters-panel" role="group" aria-label="Follow-up filters"${listInline ? "" : " hidden"}>
            ${filterChip("scope", "Owner", [{ value: "mine", label: "Mine" }], S.scope, "Everyone")}
            ${filterChip("status", "Status", [{ value: "open", label: "Open" }, { value: "done", label: "Done" }], S.status, "Open and done")}
            ${toggleChip("overdue", "Overdue only", S.overdue)}
            ${toggleChip("dueSoon", "Due in 7 days", S.dueSoon)}
          </div>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          ${A.savedSearchBar ? A.savedSearchBar("followups") : ""}
          <span class="result-count" id="fu-count" aria-live="polite"></span>
        </div>
        <div id="fu-results" role="tabpanel" aria-label="Follow-ups"></div>`;
      const toolbar = el.querySelector(".toolbar");
      const q = (sel) => (toolbar && toolbar.querySelector ? toolbar.querySelector(sel) : null);
      const panel = q("#fu-filters-panel");
      const filtersBtn = q("[data-fu-filters]");
      let refresh = () => {};
      const tabKey = () => {
        const p = tabs.presets.find(x => Object.entries(Object.assign({}, tabs.base, x.set)).every(([k, v]) => S[k] === v));
        return p ? p.key : "";
      };
      // Hide chips a selected tab already expresses (Overdue only on Overdue; Status on Open/Mine/Overdue/Done; Owner on Mine).
      const syncCoveredChips = () => {
        if (!panel || !panel.querySelector) return;
        const key = tabKey();
        const setHidden = (node, on) => { if (node) node.hidden = !!on; };
        const overdueInp = panel.querySelector('[data-filter="overdue"]');
        setHidden(overdueInp && overdueInp.closest ? overdueInp.closest("label, .fchip") : overdueInp, key === "overdue");
        setHidden(panel.querySelector('[data-chip="status"]'), key === "open" || key === "mine" || key === "overdue" || key === "done");
        setHidden(panel.querySelector('[data-chip="scope"]'), key === "mine");
        const baseForTab = key ? Object.assign({}, BASE, (tabs.presets.find(p => p.key === key) || {}).set || {}) : BASE;
        const n = ["scope", "status", "overdue", "dueSoon"].reduce((c, k) => c + (S[k] !== baseForTab[k] ? 1 : 0), 0);
        const badge = filtersBtn && filtersBtn.querySelector ? filtersBtn.querySelector(".fu-filters-n") : null;
        if (badge) { badge.hidden = !n; badge.textContent = n ? String(n) : ""; }
        if (filtersBtn && filtersBtn.setAttribute) filtersBtn.setAttribute("aria-label", n ? `Filters, ${n} active` : "Filters");
      };
      const update = () => { this.results(el); refresh(); syncCoveredChips(); };
      if (filtersBtn && filtersBtn.addEventListener) filtersBtn.addEventListener("click", () => {
        const openPanel = filtersBtn.getAttribute("aria-expanded") !== "true";
        filtersBtn.setAttribute("aria-expanded", String(openPanel));
        if (panel) {
          panel.hidden = !openPanel;
          if (panel.classList && panel.classList.toggle) panel.classList.toggle("is-collapsed", !openPanel);
        }
      });
      if (toolbar) {
        bindFilters(toolbar, S, update, { status: "open" });
        if (A.ui.bindChips) A.ui.bindChips(toolbar);
        refresh = bindIndexTabs(el, toolbar, tabs, update);
        if (A.bindSavedSearchBar) A.bindSavedSearchBar(toolbar, "followups");
      }
      update();
    },
    results(el) {
      const all = followups();
      const list = all.filter(f => rowMatch(f, S)).sort(byDue);
      el.querySelector("#fu-count").textContent = countLabel(list.length, all.length, "follow-up");
      const box = el.querySelector("#fu-results");
      if (!list.length) {
        box.innerHTML = `<div class="card">${!all.length
          ? empty("checkCircle", "No follow-ups yet", "Add the next call, email, meeting or task for a partner, contact or pursuit.", A.can("create") ? `<button type="button" class="btn" data-action="fu-new">${icon("plus")}New follow-up</button>` : "")
          : S.status === "open" && !S.scope && !S.overdue && !S.dueSoon ? empty("checkCircle", "You're all caught up", "Every follow-up is done.") : empty("filter", "No follow-ups match", "Try clearing a filter.")}</div>`;
        return;
      }
      box.innerHTML = `<div class="table-wrap table-card"><table class="fu-table"><caption class="sr-only">Follow-ups, open first, soonest due first</caption><thead><tr><th scope="col"><span class="sr-only">Done</span></th><th scope="col">Follow-up</th><th scope="col">Linked to</th><th scope="col">Due</th><th scope="col" class="hide-sm">Owner</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>${list.map(rowHTML).join("")}</tbody></table></div>`;
    }
  };
})();
