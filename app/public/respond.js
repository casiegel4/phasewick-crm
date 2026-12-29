// Respond-by queue: RFIs, sources-sought notices, solicitations and partner requests, soonest due first.
// Adapted from demo/respond.js; data and permissions come from the server. Nothing here sends anything:
// drafts are placeholder templates and "Sent" only records what a person did outside the app. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const { empty, bindFilters, save, errorText, teamOpts, countLabel, readOnlyNote, indexTabs, bindIndexTabs, bindRowOpen, filterChip, toggleChip, myTeamId } = A.ui;
  const actions = A.actions;
  // when is the Due this week or Upcoming tile; the Overdue tile uses late.
  // group and late pick a type group's due or overdue view (A.RB_GROUPS); the view tabs leave them alone.
  // Batch 3: q is the shared list search; Filters wraps the chips; Saved views use listFilters.respond.
  const S = { q: "", owner: "", status: "", hide: true, group: "", late: false, when: "" };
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
  const ST_CLASS = { __proto__: null, New: "is-new", Drafting: "is-drafting", "Ready for review": "is-ready", Sent: "is-sent", Skipped: "is-skipped" };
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
      el.innerHTML = dueInner(c);
    });
    // Never redraw under someone who is typing a reply; the next pass after they leave the box does it.
    if (changed && !(document.activeElement && document.activeElement.matches("[data-rb-text]"))) A.render();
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

  // Typing that is not saved yet, by item id, so a redraw, another selection or a reload never loses it. from is the
  // saved draft the typing started from. A copy sits with the other form drafts in this browser.
  const typed = new Map();
  const typedKey = id => (A.formDraftKey ? A.formDraftKey(`response-reply:${id}`) : "");
  const unsaved = r => {
    if (!typed.has(r.id)) {
      const kept = A.formDrafts ? A.formDrafts.read(typedKey(r.id)) : null;
      typed.set(r.id, kept && typeof kept.text === "string" && A.can("edit", r) ? { text: kept.text, from: String(kept.from || "") } : null);
    }
    return typed.get(r.id);
  };
  const keepTyped = (r, text) => {
    const was = unsaved(r);
    const now = text === draftText(r) ? null : { text, from: was ? was.from : r.draft || "" };
    typed.set(r.id, now);
    if (!A.formDrafts) return;
    if (now) A.formDrafts.write(typedKey(r.id), now); else A.formDrafts.clear(typedKey(r.id));
  };
  const dropTyped = id => { typed.set(id, null); if (A.formDrafts) A.formDrafts.clear(typedKey(id)); };
  const shownText = r => { const t = unsaved(r); return t ? t.text : draftText(r); };
  /** Saves a draft reply, for the dialog and the side pane. Typing added while it was saving stays as unsaved. */
  const saveDraft = (id, raw) => {
    const r = A.get("response", id);
    if (!r) return Promise.resolve(null);
    const text = raw.trim(), draft = text === template(r).trim() ? "" : text, bump = r.status === "New" && draft;
    const put = A.api("PUT", `/api/responses/${id}`, { draft }).then(out => {
      const t = typed.get(id);
      if (t && t.text !== raw) t.from = draft; else dropTyped(id);
      return out;
    });
    return save(put, draft ? (bump ? "Draft saved. Status set to Drafting." : "Draft saved") : "Draft reset to the template");
  };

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
          <textarea id="${esc(fid)}" class="rb-textarea" rows="14" maxlength="4000" aria-describedby="${esc(fid)}-help"${mod ? "" : " readonly"}>${esc(shownText(r))}</textarea>
          <p class="help" id="${esc(fid)}-help">${mod ? "Placeholder text. Replace the parts in brackets with your own details. Clear it all and save to get the template back." : "Read-only for your role. You can still copy it."}</p></div>`,
      footer: `<button type="button" class="btn ghost spacer" data-copy>${icon("copy")}Copy</button><button type="button" class="btn ghost" data-close>${mod ? "Cancel" : "Close"}</button>${mod ? `<button type="button" class="btn" data-save>Save draft</button>` : ""}`,
      onMount: (dlg, api) => {
        const ta = dlg.querySelector("textarea");
        dlg.querySelector("[data-copy]").addEventListener("click", () => copyText(ta.value));
        const saveBtn = dlg.querySelector("[data-save]");
        if (saveBtn) saveBtn.addEventListener("click", () => {
          if (ta.value.trim() === start.trim()) { dropTyped(id); api.close(); A.render(); return; }
          const sent = ta.value;
          if (unsaved(r)) keepTyped(r, sent);
          saveDraft(id, sent);
        });
      }
    });
  };
  actions["rb-copy"] = id => { const r = A.get("response", id); if (r) copyText(shownText(r)); };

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
  actions["rb-skip"] = id => setStatus(id, "Skipped");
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
    const p = A.get("pursuit", r.pursuit), mod = A.can("edit", r);
    const bits = [r.org ? esc(r.org) : "", p ? `<button type="button" class="link-btn" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button>` : ""].filter(Boolean);
    const sent = sentLine(r) ? ` · ${esc(sentLine(r))}` : "";
    return `<tr class="row-link" data-id="${esc(r.id)}">
      <td><div>${A.ui.tag(r.kind, { tone: KIND_TONE[r.kind], plain: true })}</div>
        <button type="button" class="title-btn" data-action="rb-draft" data-id="${esc(r.id)}">${esc(r.title)}<span class="sr-only">, open draft reply</span></button>
        ${bits.length ? `<div class="line2">${bits.join(" · ")}</div>` : ""}</td>
      <td data-label="Respond by">${dueBadge(r)}<div class="line2">${esc(A.fmtDT(r.due) || "No date")}${sent}</div></td>
      <td data-label="Status">${statusCtl(r, mod)}</td>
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
    // The side pane already shows the draft, so its menu leaves that entry out.
    const inPane = !!(el.closest && el.closest(".rb-pane"));
    const items = [
      ...(inPane ? [] : [{ label: mod ? "Edit draft" : "Open draft", icon: "edit", onSelect: () => actions["rb-draft"](id, el) }]),
      { label: "Copy draft", icon: "copy", onSelect: () => actions["rb-copy"](id, el) }
    ];
    if (mod && !closed) items.push({ label: "Mark as sent", icon: "check", onSelect: () => actions["rb-sent"](id, el) });
    if (mod) items.push({ label: "Edit item", icon: "edit", onSelect: () => actions["rb-edit"](id, el) });
    if (A.can("delete", r)) items.push({ label: "Delete", icon: "trash", danger: true, onSelect: () => actions["rb-delete"](id, el) });
    A.ui.menu(el, items);
  };

  // ---------- two panes (wide screens): the queue as cards, and the selected item beside it ----------
  const WIDE = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 1100px)") : null;
  const isWide = () => !!(WIDE && WIDE.matches);
  if (WIDE && WIDE.addEventListener) WIDE.addEventListener("change", () => {
    if (A.db && A.route() === "respond" && !A.$$("dialog[open]").length) A.render();
  });
  let selected = "", lastFilters = "";
  /** Which item the side pane shows. The choice stays through redraws and saves, even when a new status takes the item out
   *  of the list; it moves to the first item only when the filters change or the item is gone. */
  const pickItem = (list, filters) => {
    const inList = list.some(r => r.id === selected), known = !!selected && !!A.get("response", selected);
    if (!inList && (!known || (lastFilters && filters !== lastFilters))) selected = list.length ? list[0].id : "";
    lastFilters = filters;
    return selected;
  };
  const statusCtl = (r, mod) => (mod ? `<button type="button" class="${esc(`btn ghost sm rb-st ${ST_CLASS[r.status] || ""}`)}" style="--st:${esc(ST_COLOR[r.status])}" data-action="rb-status" data-id="${esc(r.id)}" aria-haspopup="dialog"><span class="dot" aria-hidden="true"></span>${esc(r.status)}<span class="sr-only">, change status of ${esc(r.title)}</span></button>`
    : statusTag(r));
  const statusTag = r => `<span class="${esc(`badge rb-st ${ST_CLASS[r.status] || ""}`)}" style="--st:${esc(ST_COLOR[r.status])}"><span class="dot" aria-hidden="true"></span>${esc(r.status)}</span>`;
  const sentLine = r => (r.status === "Sent" && r.sentBy ? `Sent, recorded by ${r.sentBy}${A.isISO(r.sentOn) ? ` on ${A.fmtDate(r.sentOn)}` : ""}` : "");
  const cardHTML = r => `<li class="rb-card clickable-card" data-id="${esc(r.id)}">
      <div class="rb-card-row">${dueBadge(r)}<span class="rb-kind">${esc(r.kind)}</span></div>
      <button type="button" class="title-btn card-open" data-action="rb-select" data-id="${esc(r.id)}" aria-current="${esc(String(r.id === selected))}" aria-controls="rb-pane">${esc(r.title)}</button>
      <div class="rb-card-row"><span class="rb-card-org">${esc(r.org || A.member(r.owner).name)}</span><span class="rb-card-st">${unsaved(r) ? `<span class="rb-unsaved-tag">Not saved</span>` : ""}${statusTag(r)}</span></div></li>`;
  // The linked pursuit's own match score. Left out while the company profile is empty, because the score means little then.
  const matchHTML = p => {
    const pr = A.db.profile || {}, set = ["naics", "setAsides", "vehicles"].some(k => pr[k] && pr[k].length);
    if (!p || !p.score || !set) return "";
    const s = A.score(p), factors = (s.factors || []).filter(f => f.key !== "setAside" || !A.setAsidesOn || A.setAsidesOn());
    return `<section class="rb-match" aria-labelledby="rb-match-h"><h3 id="rb-match-h">Company profile match</h3>
      <div class="rb-match-score">${A.ui.matchCell(p)}<div><strong>${esc(s.band.label)} fit</strong><span class="muted small">${esc(s.total)} of 100 points, from the linked pursuit</span></div></div>
      ${factors.length ? `<ul class="rb-factors">${factors.map(f => { const full = f.points >= f.weight; return `<li class="${full ? "is-full" : f.points > 0 ? "is-part" : "is-none"}" title="${esc(f.reason)}">${full ? icon("check") : ""}${esc(f.label)} <span>${esc(f.points)} of ${esc(f.weight)}</span></li>`; }).join("")}</ul>` : ""}</section>`;
  };
  const paneHTML = r => {
    const p = A.get("pursuit", r.pursuit), closed = isClosed(r), mod = A.can("edit", r), t = unsaved(r), late = countdown(r).level === "late";
    const fact = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    const stale = t && t.from !== (r.draft || "");
    return `<header class="rb-pane-head"><div class="grow">
        <p class="rb-pane-kind">${esc([r.kind, r.org].filter(Boolean).join(" · "))}</p>
        <h2 id="rb-pane-h" tabindex="-1">${esc(r.title)}</h2>
        <p class="rb-pane-due">${dueBadge(r)}<span>${A.isDT(r.due) ? `${late ? "was due" : "due"} ${esc(A.fmtDT(r.due))}` : ""}</span></p></div>
        <div class="rb-pane-acts">
          ${mod && !closed ? `<button type="button" class="btn ghost" data-action="rb-skip" data-id="${esc(r.id)}">Skip</button>` : ""}
          ${mod ? `<button type="button" class="btn ghost" data-action="rb-edit" data-id="${esc(r.id)}">${icon("edit")}Edit item</button>` : ""}
          ${mod && !closed ? `<button type="button" class="btn" data-action="rb-sent" data-id="${esc(r.id)}">${icon("check")}Mark as sent</button>` : ""}
          <button type="button" class="icon-btn" data-action="rb-more" data-id="${esc(r.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${esc(r.title)}">${icon("more")}</button></div></header>
      <div class="rb-pane-cols"><section aria-labelledby="rb-facts-h"><h3 id="rb-facts-h">Details</h3><dl class="rb-facts">
        ${fact("Status", statusCtl(r, mod) + (sentLine(r) ? `<span class="muted small">${esc(sentLine(r))}</span>` : ""))}
        ${fact("Owner", esc(A.member(r.owner).name))}
        ${fact("Linked pursuit", p ? `<button type="button" class="link-btn" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button>` : '<span class="muted">None</span>')}
      </dl></section>${matchHTML(p)}</div>
      <section class="rb-reply" aria-labelledby="rb-reply-h"><div class="rb-reply-head"><h3 id="rb-reply-h"><label for="rb-text">Draft reply</label></h3>
          <span class="rb-reply-state" role="status" data-rb-state>${t ? "Changes not saved" : ""}</span>
          ${mod ? `<button type="button" class="btn ghost sm" data-action="rb-discard" data-id="${esc(r.id)}"${t ? "" : " hidden"}>Discard changes</button>` : ""}
          <button type="button" class="btn ghost sm" data-action="rb-copy" data-id="${esc(r.id)}">${icon("copy")}Copy</button>
          ${mod ? `<button type="button" class="btn sm" data-action="rb-save" data-id="${esc(r.id)}"${t ? "" : " disabled"}>Save draft</button>` : ""}</div>
        ${stale ? `<p class="rb-stale">${icon("info")}The saved draft changed after you started typing. Saving replaces it with yours.</p>` : ""}
        <textarea id="rb-text" data-rb-text data-id="${esc(r.id)}" rows="14" maxlength="4000" aria-describedby="rb-text-help"${mod ? "" : " readonly"}>${esc(shownText(r))}</textarea></section>
      <p class="rb-pane-note" id="rb-text-help">${esc(DRAFT_NOTE)} This app does not send anything.${mod ? " Clear the draft and save to get the template back." : " It is read-only for your role, and you can still copy it."}</p>`;
  };
  const drawPane = () => {
    const pane = document.getElementById("rb-pane"), r = A.get("response", selected);
    if (!pane) return;
    pane.innerHTML = r ? paneHTML(r) : "";
    A.$$('[data-action="rb-select"]').forEach(b => b.setAttribute("aria-current", String(b.dataset.id === selected)));
  };
  actions["rb-select"] = id => {
    if (!A.get("response", id)) return;
    selected = id;
    drawPane();
    const pane = document.getElementById("rb-pane");
    if (pane) pane.scrollTop = 0;
  };
  /** Opens one item from another page: beside the queue on a wide screen, in the reply dialog on a narrow one. */
  actions["rb-open"] = (id, el) => {
    const r = A.get("response", id);
    if (!r) return;
    if (!isWide()) { actions["rb-draft"](id, el); return; }
    selected = id;
    lastFilters = "";
    if (A.route() === "respond") A.render(); else location.hash = "#/respond";
  };
  actions["rb-save"] = id => { const r = A.get("response", id); if (r && unsaved(r)) saveDraft(id, shownText(r)); };
  actions["rb-discard"] = id => {
    dropTyped(id);
    A.render();
    const ta = document.getElementById("rb-text");
    if (ta) ta.focus();
  };
  // Focus, caret and scroll place in the two panes, put back after a redraw.
  const placeOf = el => {
    const a = document.activeElement, pane = el.querySelector("#rb-pane"), top = pane ? pane.scrollTop : 0;
    const inside = a && el.contains(a) && a.closest(".rb-split") ? a : null;
    const text = inside && inside.matches("[data-rb-text]");
    const box = el.querySelector("#rb-text");
    return { top, height: box ? box.style.height : "", id: box ? box.dataset.id : "",
      sel: !inside ? "" : text ? "[data-rb-text]" : inside.dataset.action ? `[data-action="${inside.dataset.action}"]` : "",
      forId: inside ? inside.dataset.id || "" : "", range: text ? [inside.selectionStart, inside.selectionEnd, inside.scrollTop] : null };
  };
  const putBack = (el, was) => {
    const pane = el.querySelector("#rb-pane"), box = el.querySelector("#rb-text");
    if (!pane || !box) return;
    if (box.dataset.id === was.id) { pane.scrollTop = was.top; box.style.height = was.height; }
    if (!was.sel) return;
    const target = A.$$(`.rb-split ${was.sel}`, el).find(x => (x.dataset.id || "") === was.forId);
    if (!target) return;
    target.focus({ preventScroll: true });
    if (was.range) { target.setSelectionRange(was.range[0], was.range[1]); target.scrollTop = was.range[2]; }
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
    Object.assign(S, { group: g.key, late: el.dataset.late === "1", when: "", status: "", hide: true });
    A.prefs.tab = Object.assign({}, A.prefs.tab, { respond: "open" }); A.savePrefs();
    if (A.route() === "respond") A.render(); else location.hash = "#/respond";
  };

  /** Dashboard card. `items` and `groups` come from /api/dashboard; the cache supplies the latest copy of each item. */
  A.respondCard = (items, groups) => {
    const next = (items || []).map(x => A.get("response", x.id) || x).filter(r => !isClosed(r)).sort(bySoonest).slice(0, 3);
    return `<section class="card" aria-labelledby="d-rb"><div class="card-head"><h2 id="d-rb">Respond next <span class="sub">· soonest due${A.can("viewTeam") ? ", whole team" : ""}</span></h2><a class="small" href="#/respond">Respond-by queue</a></div>
      ${groupCounts(groups)}
      ${next.length ? `<ol class="rb-next">${next.map(r => `<li class="rb-mini clickable-card tone-${esc(countdown(r).level)}">
        <div class="rb-head"><span class="badge ${esc(KIND_BADGE[r.kind] || "")}">${esc(r.kind)}</span>${dueBadge(r)}</div>
        <button type="button" class="title-btn card-open line1" data-action="rb-draft" data-id="${esc(r.id)}">${esc(r.title)}<span class="sr-only">, open draft reply</span></button>
        <div class="line2">${r.org ? esc(r.org) + " · " : ""}${esc(A.member(r.owner).name)} · ${esc(r.status)}</div></li>`).join("")}</ol>`
        : empty("timer", "Nothing waiting for a response", "New RFIs, notices and partner requests show up here.", "", true)}</section>`;
  };

  // Which tile an open item counts in: overdue, due in the next 7 days, or later (also when it has no due time).
  const dueWindow = r => countdown(r).level === "late" ? "late" : A.isDT(r.due) && A.dtTime(r.due) - Date.now() < 7 * DAY ? "week" : "later";
  const rowMatch = (r, st) => (!st.owner || r.owner === st.owner) && (st.status ? r.status === st.status : !(st.hide && isClosed(r))) && (!st.group || inGroup(r, st.group)) && (!st.late || countdown(r).level === "late") && (!st.when || (!isClosed(r) && dueWindow(r) === st.when))
    && A.matches(st.q, r.title, r.kind, r.org, r.status, r.draft);
  A.listMatch = A.listMatch || {};
  A.listMatch.responses = rowMatch;
  A.views.respond = {
    title: "Respond-by",
    render(el) {
      const was = isWide() ? placeOf(el) : null;
      const open = responses().filter(r => !isClosed(r));
      // Three tiles by urgency. Each is a button that filters the queue to what it counts; pressing it again shows everything.
      const tilePressed = k => (k === "late" ? S.late : S.when === k);
      const summaryTiles = () => `<div class="rb-tiles rb-summary" role="group" aria-label="Open items by due date">${[["late", "Overdue"], ["week", "Due this week"], ["later", "Upcoming"]].map(([k, label]) => {
        const items = open.filter(r => dueWindow(r) === k).sort(bySoonest), n = items.length;
        const hint = !n ? (k === "late" ? "Nothing is late" : k === "week" ? "Nothing in the next 7 days" : "Nothing after this week")
          : k === "later" ? "More than 7 days out" : k === "late" ? `Oldest: ${countdown(items[0]).long.replace(/^Overdue by /, "")} late` : `Next: ${countdown(items[0]).long.toLowerCase()}`;
        return `<button type="button" class="${esc(`rb-tile is-${k}${n ? "" : " is-zero"}`)}" data-rb-tile="${esc(k)}" aria-pressed="${esc(String(tilePressed(k)))}"><span class="rb-tile-n">${esc(A.fmtNum(n))}</span><span class="rb-tile-t"><strong>${esc(label)}</strong><span>${esc(hint)}</span></span></button>`;
      }).join("")}</div>`;
      const disclaimer = `Drafts are placeholder templates. This app never sends anything: a person sends each response and then marks it as sent here.${A.user.role === "Member" ? " Members can change only items they added." : ""}`;
      const mineOwner = myRespondOwner();
      const tabs = { page: "respond", label: "Respond-by views", panel: "rb-results", st: S, base: { owner: "", status: "", hide: true }, count: st => responses().filter(r => rowMatch(r, st)).length,
        presets: [{ key: "open", label: "Open", set: {} }, ...(mineOwner ? [{ key: "mine", label: "Mine", set: { owner: mineOwner } }] : []),
          { key: "ready", label: "Ready for review", set: { status: "Ready for review" } }, { key: "sent", label: "Sent", set: { status: "Sent" } }, { key: "skipped", label: "Skipped", set: { status: "Skipped" } }] };
      el.innerHTML = `
        <div class="page-head"><div><h1>Respond-by</h1><p>RFIs, notices and partner requests, soonest due first
          <button type="button" class="icon-btn sm bare rb-info" title="${esc(disclaimer)}" aria-label="${esc(disclaimer)}">${icon("info")}</button></p></div>
          <div class="actions">${A.can("create") ? `<button type="button" class="btn" data-action="rb-new">${icon("plus")}New item</button>` : ""}</div></div>
        ${readOnlyNote()}
        ${summaryTiles()}
        ${indexTabs(tabs)}
        <div class="toolbar rb-toolbar list-toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search Respond-by" placeholder="Search title, org, kind" value="${esc(S.q || "")}"></div>
          <button type="button" class="btn ghost sm rb-filters-btn list-filters-btn" data-rb-filters aria-expanded="false" aria-controls="rb-filters-panel">${icon("filter")}Filters<span class="rb-filters-n" hidden></span></button>
          <div class="rb-filters-panel list-filters-panel is-collapsed" id="rb-filters-panel" role="group" aria-label="Respond-by filters" hidden>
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
        const n = ["owner", "status", "group", "late", "when", "hide"].reduce((c, k) => c + (S[k] !== (k in baseForTab ? baseForTab[k] : k === "late" ? false : "") ? 1 : 0), 0);
        const badge = filtersBtn && filtersBtn.querySelector(".rb-filters-n");
        if (badge) { badge.hidden = !n; badge.textContent = n ? String(n) : ""; }
        if (filtersBtn) filtersBtn.setAttribute("aria-label", n ? `Filters, ${n} active` : "Filters");
      };
      const pressTiles = () => A.$$("[data-rb-tile]", el).forEach(b => b.setAttribute("aria-pressed", String(tilePressed(b.dataset.rbTile))));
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
      A.$$("[data-rb-tile]", el).forEach(b => b.addEventListener("click", () => {
        const k = b.dataset.rbTile, on = !tilePressed(k);
        Object.assign(S, { late: on && k === "late", when: on && k !== "late" ? k : "" });
        const lateBox = toolbar.querySelector('[data-filter="late"]');
        if (lateBox) lateBox.checked = S.late;
        toolbar.dispatchEvent(new Event("filters-reset"));
        update();
      }));
      const results = el.querySelector("#rb-results");
      results.addEventListener("keydown", e => A.rowArrowKeys(e, results, '[data-action="rb-select"]', true));
      results.addEventListener("input", e => {
        const ta = e.target.closest("[data-rb-text]"), r = ta && A.get("response", ta.dataset.id);
        if (!r) return;
        keepTyped(r, ta.value);
        const on = !!unsaved(r), state = results.querySelector("[data-rb-state]");
        results.querySelector('[data-action="rb-save"]').disabled = !on;
        results.querySelector('[data-action="rb-discard"]').hidden = !on;
        if (state.textContent !== (on ? "Changes not saved" : "")) state.textContent = on ? "Changes not saved" : "";
      });
      update();
      if (was) putBack(el, was);
    },
    results(el) {
      const all = responses();
      const list = all.filter(r => rowMatch(r, S)).sort(bySoonest);
      el.querySelector("#rb-count").textContent = countLabel(list.length, all.length, "item");
      const box = el.querySelector("#rb-results");
      const shown = pickItem(list, JSON.stringify(S));
      if (!list.length) {
        const filtered = S.owner || S.status || S.group || S.late || S.when;
        box.innerHTML = `<div class="card">${!all.length
          ? empty("timer", "No response items yet", "Add the next RFI, sources-sought notice, solicitation or partner request.", A.can("create") ? `<button type="button" class="btn" data-action="rb-new">${icon("plus")}New item</button>` : "")
          : filtered ? empty("filter", "No items match", "Try clearing a filter.") : empty("checkCircle", "All caught up", "Everything is sent or skipped. Open the Sent or Skipped tab to see them.")}</div>`;
        return;
      }
      if (isWide()) {
        box.innerHTML = `<div class="rb-split"><ul class="rb-cards" aria-label="Response items, soonest due first">${list.map(cardHTML).join("")}</ul>
          <section class="rb-pane" id="rb-pane" aria-labelledby="rb-pane-h"></section></div>`;
        if (shown) drawPane();
        return;
      }
      box.innerHTML = `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Response items, soonest due first. Select a title to open its draft reply.</caption><thead><tr><th scope="col">Item</th><th scope="col">Respond by</th><th scope="col">Status</th><th scope="col" class="hide-sm">Owner</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${list.map(itemHTML).join("")}</tbody></table></div>`;
    }
  };
})();
