// Respond-by queue: RFIs, sources-sought notices, solicitations and partner requests, soonest due first.
// Adapted from demo/respond.js; data and permissions come from the server. Nothing here sends anything:
// drafts are placeholder templates and "Sent" only records what a person did outside the app. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const { empty, bindFilters, save, errorText, teamOpts, countLabel, readOnlyNote, indexTabs, bindIndexTabs, bindRowOpen, filterChip, toggleChip, myTeamId } = A.ui;
  const actions = A.actions;
  // group and late pick a type group's due or overdue view (A.RB_GROUPS); the view tabs leave them alone.
  // Batch 3: q is the shared list search; Filters wraps the chips; Saved views use listFilters.respond.
  const S = { q: "", owner: "", status: "", hide: true, group: "", late: false };
  if (A.listFilters) A.listFilters.respond = S;
  else A.listFilters = { respond: S };
  // Prefer real users (bootstrap assignees, same as Follow-ups). Keep legacy team ids so older rows stay editable.
  const rbOwnerOpts = () => {
    const seen = new Set(), opts = [];
    for (const u of (A.db && A.db.assignees) || []) {
      const v = String(u.id);
      if (seen.has(v)) continue;
      seen.add(v);
      opts.push({ value: v, label: u.name });
    }
    for (const m of (A.db && A.db.team) || []) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      opts.push({ value: m.id, label: m.name });
    }
    return opts.length ? opts : teamOpts();
  };
  const myRespondOwner = () => (A.user ? String(A.user.id) : myTeamId());

  const HOUR = 36e5, DAY = 864e5;
  const KIND_TONE = { __proto__: null, RFI: "info", "Market Survey": "info", "Sources sought": "neutral", Solicitation: "warn" };
  const KIND_BADGE = { __proto__: null, RFI: "b-blue", "Market Survey": "b-blue", "Sources sought": "b-purple", Solicitation: "b-accent", "Partner request": "" };
  const groupOf = key => A.RB_GROUPS.find(g => g.key === key);
  const inGroup = (r, key) => { const g = groupOf(key); return !!g && g.kinds.includes(r.kind); };
  const ST_COLOR = { __proto__: null, New: "var(--c3)", Drafting: "var(--c2)", "Ready for review": "var(--c4)", Sent: "var(--c5)", Skipped: "var(--c6)" };
  const DRAFT_NOTE = "Draft only: a person must review and edit before anything is sent.";
  const isClosed = r => r.status === "Sent" || r.status === "Skipped";
  const bySoonest = (a, b) => (isClosed(a) - isClosed(b)) || ((A.isDT(a.due) ? A.dtTime(a.due) : Infinity) - (A.isDT(b.due) ? A.dtTime(b.due) : Infinity));
  const responses = () => (A.db && A.db.responses) || [];

  // ---------- countdown ----------
  // level drives color: late (overdue), soon (under 24 h), near (under 3 days), later.
  const countdown = r => {
    if (isClosed(r)) return { level: "closed", short: r.status, long: r.status };
    if (!A.isDT(r.due)) return { level: "later", short: "No due time", long: "No due time" };
    const ms = A.dtTime(r.due) - Date.now(), abs = Math.abs(ms);
    let n, s, l;
    if (abs < HOUR) { n = Math.max(1, Math.round(abs / 6e4)); s = `${n} min`; l = A.plural(n, "minute"); }
    else if (abs < DAY) { n = Math.round(abs / HOUR); s = `${n} h`; l = A.plural(n, "hour"); }
    else { n = Math.floor(abs / DAY); s = l = A.plural(n, "day"); }
    if (ms < 0) return { level: "late", short: `Overdue by ${s}`, long: `Overdue by ${l}` };
    if (ms < DAY) return { level: "soon", short: `Due in ${s}`, long: `Due in ${l}` };
    return { level: ms < 3 * DAY ? "near" : "later", short: `${s} left`, long: `${l} left` };
  };
  const LEVEL_BADGE = { __proto__: null, late: "b-red", soon: "b-amber", near: "b-blue", later: "", closed: "" };
  const dueInner = c => `<span aria-hidden="true">${esc(c.short)}</span><span class="sr-only">${esc(c.long)}</span>`;
  const dueBadge = r => {
    const c = countdown(r);
    return `<span class="badge rb-due ${esc(LEVEL_BADGE[c.level])}" data-rb-due="${esc(r.id)}" data-level="${esc(c.level)}" title="${esc(A.fmtDT(r.due))}">${dueInner(c)}</span>`;
  };
  A.respondUrgent = () => responses().filter(r => ["late", "soon"].includes(countdown(r).level)).length;
  // Batch 3 Today: the same countdown the queue shows ("Overdue by 2 h", "Due in 5 h"; level late/soon = the nav badge's rule).
  A.respondCountdown = countdown;

  // Updates countdowns in place every 30 seconds; a full render only when an item changes urgency.
  setInterval(() => {
    if (!A.db || document.hidden || A.$$("dialog[open]").length) return;
    let changed = false;
    A.$$("[data-rb-due]").forEach(el => {
      const r = A.get("response", el.dataset.rbDue);
      if (!r) return;
      const c = countdown(r);
      if (c.level !== el.dataset.level) changed = true;
      else el.innerHTML = dueInner(c);
    });
    if (changed) A.render();
  }, 30000);

  // ---------- placeholder drafts (fixed templates, fictional, neutral voice; no AI) ----------
  const template = r => {
    const p = A.get("pursuit", r.pursuit), m = A.member(r.owner);
    const ref = p ? `${p.title}${p.solicitation ? ` (${p.solicitation})` : ""}` : r.title;
    const hello = `Hello ${r.org ? r.org + " team" : "team"},`;
    const bodies = { __proto__: null,
      RFI: `Subject: RFI response: ${ref}\n\n${hello}\n\nThank you for the opportunity to respond to this request for information. Below is a short summary of our relevant experience, followed by a few questions for your team.\n\n1. Relevant experience: [Add one or two short examples.]\n2. Suggested approach: [Two or three sentences on how we would approach the work.]\n3. Questions: [List any clarifying questions.]\n\nWe would welcome a short call if that would help your planning.`,
      "Market Survey": `Subject: Market survey response: ${ref}\n\n${hello}\n\nThank you for including us in this market survey. Our answers to your questions are below.\n\n1. Company overview: [Two sentences about the company, size and set-aside status.]\n2. Relevant capabilities: [The capabilities that match the survey.]\n3. Contract vehicles: [Vehicles we hold or can reach through partners.]\n4. Recent examples: [One or two short, relevant examples.]\n\nWe are glad to answer follow-up questions.`,
      "Sources sought": `Subject: Sources sought response: ${ref}\n\n${hello}\n\nPlease accept this short capability statement in response to the sources sought notice. We are interested in this requirement and would like to be considered.\n\n- Company overview: [Two sentences about the company.]\n- Relevant capabilities: [List the capabilities that match the notice.]\n- Recent examples: [One or two short, relevant examples.]\n- Point of contact: ${m.name}\n\nThank you for considering our response.`,
      Solicitation: `Subject: ${ref}: questions for clarification\n\n${hello}\n\nWe have reviewed the solicitation and plan to respond by the stated due date. We respectfully submit the following questions for clarification.\n\n1. [Question about scope or deliverables.]\n2. [Question about the response format or page limits.]\n\nThank you for your time and for any clarification you can provide.`,
      "Partner request": `Subject: Re: ${ref}\n\n${hello}\n\nThank you for reaching out. We are interested in supporting this effort and have started on the information you asked for.\n\n- Proposed role: [Describe the work we would take on.]\n- Relevant experience: [One or two short examples.]\n- Availability: [Key people and timing.]\n\nPlease let us know the best time to talk.`
    };
    return `${bodies[r.kind] || bodies.RFI}\n\nRegards,\n${m.name}\n${m.role || "Business development"}, [Company name]`;
  };
  const draftText = r => r.draft || template(r);

  const copyText = text => {
    const back = document.activeElement;
    const ok = () => A.toast("Draft copied. Review and edit it before anyone sends it.");
    const fallback = () => {
      const open = A.$$("dialog[open]");
      const ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.className = "sr-only";
      (open.length ? open[open.length - 1] : document.body).appendChild(ta);
      ta.select();
      let done = false;
      try { done = document.execCommand("copy"); } catch (e) { /* not supported */ }
      ta.remove();
      if (back && back.isConnected) back.focus();
      if (done) ok(); else A.toast("This browser blocked copying. Select the text and copy it by hand.");
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
  };

  // ---------- actions ----------
  actions["rb-draft"] = id => {
    const r = A.get("response", id);
    if (!r) return;
    const fid = A.uid("draft"), start = draftText(r), mod = A.can("edit", r);
    A.openDialog({
      title: "Draft reply", className: "modal-form",
      body: `<p class="callout">${icon("doc")}<span><strong>${esc(DRAFT_NOTE)}</strong> This app does not send anything.</span></p>
        <p class="small muted rb-meta">${esc(r.kind)} · ${esc(r.title)}${r.org ? ` · ${esc(r.org)}` : ""}</p>
        <div class="field"><label class="lbl" for="${esc(fid)}">Draft reply</label>
          <textarea id="${esc(fid)}" class="rb-textarea" rows="14" maxlength="4000" aria-describedby="${esc(fid)}-help"${mod ? "" : " readonly"}>${esc(start)}</textarea>
          <p class="help" id="${esc(fid)}-help">${mod ? "Placeholder text. Replace the parts in brackets with your own details. Clear it all and save to get the template back." : "Read-only for your role. You can still copy it."}</p></div>`,
      footer: `<button type="button" class="btn ghost spacer" data-copy>${icon("copy")}Copy</button><button type="button" class="btn ghost" data-close>${mod ? "Cancel" : "Close"}</button>${mod ? `<button type="button" class="btn" data-save>Save draft</button>` : ""}`,
      onMount: (dlg, api) => {
        const ta = dlg.querySelector("textarea");
        dlg.querySelector("[data-copy]").addEventListener("click", () => copyText(ta.value));
        const saveBtn = dlg.querySelector("[data-save]");
        if (saveBtn) saveBtn.addEventListener("click", () => {
          const text = ta.value.trim();
          if (text === start.trim()) { api.close(); return; }
          const draft = text === template(r).trim() ? "" : text;
          const bump = r.status === "New" && draft;
          save(A.api("PUT", `/api/responses/${id}`, { draft }), draft ? (bump ? "Draft saved. Status set to Drafting." : "Draft saved") : "Draft reset to the template");
        });
      }
    });
  };
  actions["rb-copy"] = id => { const r = A.get("response", id); if (r) copyText(draftText(r)); };

  async function setStatus(id, status, opts = {}) {
    const r = A.get("response", id);
    if (!r || r.status === status) return;
    try {
      const out = await A.api("POST", `/api/responses/${id}/status`, { status, confirm: status === "Sent", undo: !!opts.undo });
      await A.refresh();
      A.render();
      const msg = opts.undo ? `Undone. Status is ${status} again.` : out.message;
      A.toast(msg, opts.undo ? [] : [{ label: "Undo", run: () => setStatus(id, out.previous, { undo: true }) }]);
      A.announce(`${r.title}: ${msg}`);
    } catch (err) { A.toast(errorText(err)); }
  }
  const markSent = id => {
    const r = A.get("response", id);
    if (!r) return;
    A.confirm({
      title: "Mark as sent?", confirmLabel: "Mark as sent", danger: false,
      message: `<strong>This app does not send anything.</strong> Marking <strong>${esc(r.title)}</strong> as sent only records that a person on the team already sent the response outside this app.`,
      onConfirm: () => setStatus(id, "Sent")
    });
  };
  actions["rb-sent"] = id => markSent(id);
  actions["rb-status"] = id => {
    const r = A.get("response", id);
    if (!r) return;
    A.openDialog({
      title: "Change status", className: "modal-sm",
      body: `<p class="muted small dlg-lead">${esc(r.title)}</p>
        <div class="stage-pick" role="group" aria-label="Statuses">${A.RB_STATUSES.map(s => `<button type="button" class="stage-opt" data-st="${esc(s)}" style="--stage:${esc(ST_COLOR[s])}"${s === r.status ? ' aria-current="true"' : ""}><span class="dot" aria-hidden="true" style="background:${esc(ST_COLOR[s])}"></span>${esc(s)}${s === r.status ? ' <span class="muted small">(current)</span>' : s === "Sent" ? ' <span class="muted small">(asks you to confirm)</span>' : ""}</button>`).join("")}</div>`,
      onMount: (dlg, api) => {
        const cur = dlg.querySelector('[aria-current="true"]');
        if (cur) setTimeout(() => cur.focus(), 0);
        dlg.addEventListener("click", e => {
          const b = e.target.closest("[data-st]");
          if (!b) return;
          dlg.addEventListener("close", () => (b.dataset.st === "Sent" ? markSent(id) : setStatus(id, b.dataset.st)), { once: true });
          api.close();
        });
      }
    });
  };

  const respondForm = rec => {
    const statuses = A.RB_STATUSES.filter(s => s !== "Sent" || (rec && rec.status === "Sent"));
    const pursuitOpts = () => A.db.pursuits.slice().sort((a, b) => a.title.localeCompare(b.title)).map(p => ({ value: p.id, label: p.title }));
    A.formDialog({
      title: rec ? "Edit response item" : "New response item",
      submitLabel: rec ? "Save changes" : "Add item",
      intro: rec || !A.demoMode() ? "" : "Use made-up details only. This CRM holds fictional data in Phase 1.",
      values: rec ? Object.assign({}, rec) : { kind: "", owner: myRespondOwner() || ((A.db.team[0] || {}).id || ""), due: `${A.dayOffset(1)}T17:00`, status: "New", org: "", pursuit: "" },
      fields: [
        { name: "title", label: "Title", required: true, full: true, max: 120, placeholder: "e.g. Capability questions for the help desk RFI" },
        { name: "kind", label: "Type", type: "select", required: true, empty: "Choose a type", options: A.RB_KINDS },
        { name: "due", label: "Respond by", type: "datetime-local", required: true, help: "Date and time, in your local time." },
        { name: "owner", label: "Owner", type: "select", required: true, empty: "Choose an owner", options: rbOwnerOpts },
        { name: "status", label: "Status", type: "select", options: statuses, help: rec && rec.status === "Sent" ? "" : "Use Mark as sent to record a sent response." },
        { name: "org", label: "Agency or partner", max: 80, list: () => A.unique(A.db.pursuits.map(p => p.agency).concat(A.db.partners.map(p => p.name))) },
        { name: "pursuit", label: "Linked pursuit", type: "select", empty: "No linked pursuit", options: pursuitOpts }
      ],
      validate: v => (v.due && !A.isDT(v.due) ? { due: "Enter a valid date and time." } : {}),
      onSubmit: v => {
        v.due = v.due.slice(0, 16);
        save(rec ? A.api("PUT", `/api/responses/${rec.id}`, v) : A.api("POST", "/api/responses", v), rec ? "Response item updated" : `Added "${v.title}"`);
        return false;
      }
    });
  };
  actions["rb-new"] = () => respondForm(null);
  actions["rb-edit"] = id => { const r = A.get("response", id); if (r) respondForm(r); };
  actions["rb-delete"] = id => {
    const r = A.get("response", id);
    if (!r) return;
    A.confirm({
      title: "Delete response item?",
      message: `Delete <strong>${esc(r.title)}</strong> and its draft? This is recorded in the activity log.`,
      // G11: held behind an Undo toast; the DELETE goes out when the toast times out or is dismissed.
      onConfirm: () => A.ui.deleteLater({ kind: "response", id, url: `/api/responses/${id}`, label: `Response item "${r.title}"` })
    });
  };

  // ---------- rendering ----------
  // Batch 2 RB2: title is the one primary open (draft); Copy / Mark as sent / Edit item / Delete live in a … menu.
  const itemHTML = r => {
    const p = A.get("pursuit", r.pursuit), closed = isClosed(r), mod = A.can("edit", r);
    const bits = [r.org ? esc(r.org) : "", p ? `<button type="button" class="link-btn" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button>` : ""].filter(Boolean);
    const sent = r.status === "Sent" && r.sentBy ? ` · Sent, recorded by ${esc(r.sentBy)}${A.isISO(r.sentOn) ? ` on ${esc(A.fmtDate(r.sentOn))}` : ""}` : "";
    return `<tr class="row-link" data-id="${esc(r.id)}">
      <td><div>${A.ui.tag(r.kind, { tone: KIND_TONE[r.kind], plain: !KIND_TONE[r.kind] })}</div>
        <button type="button" class="title-btn" data-action="rb-draft" data-id="${esc(r.id)}">${esc(r.title)}<span class="sr-only">, open draft reply</span></button>
        ${bits.length ? `<div class="line2">${bits.join(" · ")}</div>` : ""}</td>
      <td data-label="Respond by">${dueBadge(r)}<div class="line2">${esc(A.fmtDT(r.due) || "No date")}${sent}</div></td>
      <td data-label="Status">${mod ? `<button type="button" class="btn ghost sm rb-st" style="--st:${esc(ST_COLOR[r.status])}" data-action="rb-status" data-id="${esc(r.id)}" aria-haspopup="dialog"><span class="dot" aria-hidden="true"></span>${esc(r.status)}<span class="sr-only">, change status of ${esc(r.title)}</span></button>`
        : `<span class="badge rb-st" style="--st:${esc(ST_COLOR[r.status])}"><span class="dot" aria-hidden="true"></span>${esc(r.status)}</span>`}</td>
      <td class="hide-sm" data-label="Owner">${esc(A.member(r.owner).name)}</td>
      <td><div class="act-row">
        <button type="button" class="icon-btn sm bare" data-action="rb-more" data-id="${esc(r.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(r.title)}">${icon("more")}</button>
      </div></td>
    </tr>`;
  };
  actions["rb-more"] = (id, el) => {
    const r = A.get("response", id);
    if (!r || !el || !A.ui.menu) return;
    const mod = A.can("edit", r), closed = isClosed(r);
    const items = [
      { label: mod ? "Edit draft" : "Open draft", icon: "edit", onSelect: () => actions["rb-draft"](id, el) },
      { label: "Copy draft", icon: "copy", onSelect: () => actions["rb-copy"](id, el) }
    ];
    if (mod && !closed) items.push({ label: "Mark as sent", icon: "check", onSelect: () => actions["rb-sent"](id, el) });
    if (mod) items.push({ label: "Edit item", icon: "edit", onSelect: () => actions["rb-edit"](id, el) });
    if (A.can("delete", r)) items.push({ label: "Delete", icon: "trash", danger: true, onSelect: () => actions["rb-delete"](id, el) });
    A.ui.menu(el, items);
  };

  // Due and overdue counts per type group; each count opens that group's view in the queue. Partner requests show when there are any.
  const groupCounts = groups => {
    const shown = (groups || []).filter(g => g.key !== "partner" || g.open);
    return shown.length ? `<div class="rb-groups-mini" role="group" aria-label="Responses due by type">${shown.map(g => `<div class="rb-gm">
      <span class="rb-gm-lbl">${esc(g.label)}</span>
      <button type="button" class="link-btn small" data-action="rb-view" data-group="${esc(g.key)}" data-late="0">${esc(g.open)} due</button>
      <button type="button" class="link-btn small rb-gm-late${g.overdue ? " is-late" : ""}" data-action="rb-view" data-group="${esc(g.key)}" data-late="1">${esc(g.overdue)} overdue</button></div>`).join("")}</div>` : "";
  };
  actions["rb-view"] = (id, el) => {
    const g = groupOf(el && el.dataset ? el.dataset.group : "");
    if (!g) return;
    Object.assign(S, { group: g.key, late: el.dataset.late === "1", status: "", hide: true });
    A.prefs.tab = Object.assign({}, A.prefs.tab, { respond: "open" }); A.savePrefs();
    if (A.route() === "respond") A.render(); else location.hash = "#/respond";
  };

  /** Dashboard card. `items` and `groups` come from /api/dashboard; the cache supplies the latest copy of each item. */
  A.respondCard = (items, groups) => {
    const next = (items || []).map(x => A.get("response", x.id) || x).filter(r => !isClosed(r)).sort(bySoonest).slice(0, 3);
    return `<section class="card" aria-labelledby="d-rb"><div class="card-head"><h2 id="d-rb">Respond next <span class="sub">· soonest due, whole team</span></h2><a class="small" href="#/respond">Respond-by queue</a></div>
      ${groupCounts(groups)}
      ${next.length ? `<ol class="rb-next">${next.map(r => `<li class="rb-mini clickable-card tone-${esc(countdown(r).level)}">
        <div class="rb-head"><span class="badge ${esc(KIND_BADGE[r.kind] || "")}">${esc(r.kind)}</span>${dueBadge(r)}</div>
        <button type="button" class="title-btn card-open line1" data-action="rb-draft" data-id="${esc(r.id)}">${esc(r.title)}<span class="sr-only">, open draft reply</span></button>
        <div class="line2">${r.org ? esc(r.org) + " · " : ""}${esc(A.member(r.owner).name)} · ${esc(r.status)}</div></li>`).join("")}</ol>`
        : empty("timer", "Nothing waiting for a response", "New RFIs, notices and partner requests show up here.", "", true)}</section>`;
  };

  const rowMatch = (r, st) => (!st.owner || r.owner === st.owner) && (st.status ? r.status === st.status : !(st.hide && isClosed(r))) && (!st.group || inGroup(r, st.group)) && (!st.late || countdown(r).level === "late")
    && A.matches(st.q, r.title, r.kind, r.org, r.status, r.draft);
  A.listMatch = A.listMatch || {};
  A.listMatch.responses = rowMatch;
  A.views.respond = {
    title: "Respond-by",
    render(el) {
      const open = responses().filter(r => !isClosed(r));
      const lv = r => countdown(r).level;
      const legacyRespond = !!(A.legacy && A.legacy("respond-legacy"));
      // LEGACY_FEATURES=list-inline: filter chips start visible (Filters panel/button remain).
      const listInline = !!(A.legacy && A.legacy("list-inline"));
      // Batch 2 RB2: one summary line instead of KPI tiles; the same due/overdue counts stay clickable presets.
      // LEGACY_FEATURES=respond-legacy restores #49 Ready tile + inline rb-note disclaimer (D30/D31).
      const summaryLine = () => {
        if (legacyRespond) {
          const readyN = open.filter(r => r.status === "Ready for review").length;
          const groupTile = g => {
            const items = open.filter(r => g.kinds.includes(r.kind)), late = items.filter(r => lv(r) === "late").length;
            return `<div class="tile"><div class="label">${esc(g.label)}</div><div class="rb-metrics">
              <button type="button" class="rb-metric" data-action="rb-view" data-group="${esc(g.key)}" data-late="0" aria-pressed="${esc(String(S.group === g.key && !S.late))}"><span class="rb-metric-n">${esc(A.fmtNum(items.length))}</span><span class="rb-metric-lbl">due</span></button>
              <button type="button" class="rb-metric rb-gm-late${late ? " is-late" : ""}" data-action="rb-view" data-group="${esc(g.key)}" data-late="1" aria-pressed="${esc(String(S.group === g.key && S.late))}"><span class="rb-metric-n">${esc(A.fmtNum(late))}</span><span class="rb-metric-lbl">overdue</span></button>
            </div></div>`;
          };
          return `<div class="tiles rb-tiles">
          ${A.RB_GROUPS.filter(g => g.key !== "partner" || open.some(r => g.kinds.includes(r.kind))).map(groupTile).join("")}
          <div class="tile rb-ready"><div class="label">Ready for review</div><div class="rb-metrics"><div class="rb-metric is-static"><span class="rb-metric-n">${esc(A.fmtNum(readyN))}</span><span class="rb-metric-lbl">waiting</span></div></div><div class="hint">waiting on a reviewer</div></div>
        </div>`;
        }
        const groups = A.RB_GROUPS.filter(g => g.key !== "partner" || open.some(r => g.kinds.includes(r.kind)));
        const parts = groups.map(g => {
          const items = open.filter(r => g.kinds.includes(r.kind)), late = items.filter(r => lv(r) === "late").length;
          return `<span class="rb-sum-g"><span class="rb-sum-lbl">${esc(g.label)}</span>
            <button type="button" class="link-btn small rb-metric" data-action="rb-view" data-group="${esc(g.key)}" data-late="0" aria-pressed="${esc(String(S.group === g.key && !S.late))}">${esc(A.fmtNum(items.length))} due</button>
            <button type="button" class="link-btn small rb-metric rb-gm-late${late ? " is-late" : ""}" data-action="rb-view" data-group="${esc(g.key)}" data-late="1" aria-pressed="${esc(String(S.group === g.key && S.late))}">${esc(A.fmtNum(late))} overdue</button></span>`;
        });
        const readyN = open.filter(r => r.status === "Ready for review").length;
        parts.push(`<span class="rb-sum-g"><span class="rb-sum-lbl">Ready for review</span><span class="rb-sum-ready">${esc(A.fmtNum(readyN))} waiting</span></span>`);
        return `<div class="rb-tiles rb-summary" role="group" aria-label="Responses due by type">${parts.join("")}</div>`;
      };
      const disclaimer = `Drafts are placeholder templates. This app never sends anything: a person sends each response and then marks it as sent here.${A.user.role === "Member" ? " Members can change only items they added." : ""}`;
      const mineOwner = myRespondOwner();
      const tabs = { page: "respond", label: "Respond-by views", panel: "rb-results", st: S, base: { owner: "", status: "", hide: true }, count: st => responses().filter(r => rowMatch(r, st)).length,
        presets: [{ key: "open", label: "Open", set: {} }, ...(mineOwner ? [{ key: "mine", label: "Mine", set: { owner: mineOwner } }] : []),
          { key: "ready", label: "Ready for review", set: { status: "Ready for review" } }, { key: "sent", label: "Sent", set: { status: "Sent" } }, { key: "skipped", label: "Skipped", set: { status: "Skipped" } }] };
      el.innerHTML = `
        <div class="page-head"><div><h1>Respond-by</h1><p>RFIs, market surveys, sources-sought notices, solicitations and partner requests, soonest due first. The first to respond often wins.${legacyRespond ? "" : `
          <button type="button" class="icon-btn sm bare rb-info" title="${esc(disclaimer)}" aria-label="${esc(disclaimer)}">${icon("info")}</button>`}</p></div>
          <div class="actions">${A.can("create") ? `<button type="button" class="btn" data-action="rb-new">${icon("plus")}New item</button>` : ""}</div></div>
        ${readOnlyNote()}
        ${summaryLine()}
        ${legacyRespond ? `<p class="small muted rb-note">${esc(disclaimer)}</p>` : ""}
        ${indexTabs(tabs)}
        <div class="toolbar rb-toolbar list-toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search Respond-by" placeholder="Search title, org, kind" value="${esc(S.q || "")}"></div>
          <button type="button" class="btn ghost sm rb-filters-btn list-filters-btn" data-rb-filters aria-expanded="${esc(listInline)}" aria-controls="rb-filters-panel">${icon("filter")}Filters<span class="rb-filters-n" hidden></span></button>
          <div class="rb-filters-panel list-filters-panel${listInline ? "" : " is-collapsed"}" id="rb-filters-panel" role="group" aria-label="Respond-by filters"${listInline ? "" : " hidden"}>
            ${filterChip("owner", "Owner", rbOwnerOpts, S.owner, "All owners")}
            ${filterChip("status", "Status", A.RB_STATUSES, S.status, "Any status")}
            ${filterChip("group", "Type", A.RB_GROUPS.map(g => ({ value: g.key, label: g.label })), S.group, "All types")}
            ${toggleChip("late", "Overdue only", S.late)}
            <span class="rb-hide-sent">${toggleChip("hide", "Hide sent and skipped", S.hide)}</span>
          </div>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          ${A.savedSearchBar ? A.savedSearchBar("responses") : ""}
          <span class="result-count" id="rb-count" aria-live="polite"></span>
        </div>
        <div id="rb-results" role="tabpanel" aria-label="Response items"></div>`;
      const toolbar = el.querySelector(".toolbar");
      const filtersBtn = toolbar.querySelector("[data-rb-filters]");
      const filtersPanel = toolbar.querySelector("#rb-filters-panel");
      let refresh = () => {};
      // Open/Sent/Skipped tabs already cover this filter; keep the checkbox only when those tabs are not shown.
      const syncHideChip = () => {
        const wrap = toolbar.querySelector(".rb-hide-sent");
        const tabsEl = el.querySelector("#respond-tabs");
        if (!wrap) return;
        let tabsVisible = !!tabsEl && !tabsEl.hidden;
        if (tabsVisible && typeof getComputedStyle === "function") {
          try {
            const cs = getComputedStyle(tabsEl);
            if (cs.display === "none" || cs.visibility === "hidden") tabsVisible = false;
          } catch (e) { /* keep */ }
        }
        wrap.hidden = tabsVisible;
      };
      const tabKey = () => {
        const p = tabs.presets.find(x => Object.entries(Object.assign({}, tabs.base, x.set)).every(([k, v]) => S[k] === v));
        return p ? p.key : "";
      };
      // Hide chips a selected tab already expresses (Owner on Mine; Status on Ready/Sent/Skipped).
      const syncCoveredChips = () => {
        const key = tabKey();
        const setHidden = (node, on) => { if (node) node.hidden = !!on; };
        setHidden(toolbar.querySelector('[data-chip="owner"]'), key === "mine");
        setHidden(toolbar.querySelector('[data-chip="status"]'), key === "ready" || key === "sent" || key === "skipped");
        const baseForTab = key ? Object.assign({}, tabs.base, (tabs.presets.find(p => p.key === key) || {}).set || {}) : tabs.base;
        const n = ["owner", "status", "group", "late", "hide"].reduce((c, k) => c + (S[k] !== baseForTab[k] ? 1 : 0), 0);
        const badge = filtersBtn && filtersBtn.querySelector(".rb-filters-n");
        if (badge) { badge.hidden = !n; badge.textContent = n ? String(n) : ""; }
        if (filtersBtn) filtersBtn.setAttribute("aria-label", n ? `Filters, ${n} active` : "Filters");
      };
      const pressTiles = () => A.$$(".rb-metric[data-action='rb-view']", el).forEach(b => b.setAttribute("aria-pressed", String(S.group === b.dataset.group && S.late === (b.dataset.late === "1"))));
      const update = () => { this.results(el); pressTiles(); refresh(); syncHideChip(); syncCoveredChips(); };
      if (filtersBtn) filtersBtn.addEventListener("click", () => {
        const openPanel = filtersBtn.getAttribute("aria-expanded") !== "true";
        filtersBtn.setAttribute("aria-expanded", String(openPanel));
        if (filtersPanel) {
          filtersPanel.hidden = !openPanel;
          if (filtersPanel.classList) filtersPanel.classList.toggle("is-collapsed", !openPanel);
        }
      });
      bindFilters(toolbar, S, update, { hide: true });
      A.ui.bindChips(toolbar);
      refresh = bindIndexTabs(el, toolbar, tabs, update);
      if (A.bindSavedSearchBar) A.bindSavedSearchBar(toolbar, "responses");
      bindRowOpen(el.querySelector("#rb-results"), "rb-draft");
      if (typeof ResizeObserver === "function") {
        const ro = new ResizeObserver(() => syncHideChip());
        const tabsEl = el.querySelector(".tabs-row");
        if (tabsEl) ro.observe(tabsEl);
      }
      update();
    },
    results(el) {
      const all = responses();
      const list = all.filter(r => rowMatch(r, S)).sort(bySoonest);
      el.querySelector("#rb-count").textContent = countLabel(list.length, all.length, "item");
      const box = el.querySelector("#rb-results");
      if (!list.length) {
        const filtered = S.owner || S.status || S.group || S.late;
        box.innerHTML = `<div class="card">${!all.length
          ? empty("timer", "No response items yet", "Add the next RFI, sources-sought notice, solicitation or partner request.", A.can("create") ? `<button type="button" class="btn" data-action="rb-new">${icon("plus")}New item</button>` : "")
          : filtered ? empty("filter", "No items match", "Try clearing a filter.") : empty("checkCircle", "All caught up", "Everything is sent or skipped. Open the Sent or Skipped tab to see them.")}</div>`;
        return;
      }
      box.innerHTML = `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Response items, soonest due first. Select a title to open its draft reply.</caption><thead><tr><th scope="col">Item</th><th scope="col">Respond by</th><th scope="col">Status</th><th scope="col" class="hide-sm">Owner</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${list.map(itemHTML).join("")}</tbody></table></div>`;
    }
  };
})();
