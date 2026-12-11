// Respond-by queue: RFIs, sources-sought notices, solicitations and partner requests, soonest due first.
// Nothing here sends anything. Drafts are placeholders and "Sent" only records what a person did. Loaded after views.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const S = A.state;
  S.respond = { owner: "", status: "", hide: true };
  const FILTER_DEFAULTS = { hide: true };
  const openDrafts = new Set();

  const HOUR = 36e5, DAY = 864e5;
  const KIND_BADGE = { RFI: "b-blue", "Sources sought": "b-purple", Solicitation: "b-accent", "Partner request": "" };
  const ST_COLOR = { New: "var(--c3)", Drafting: "var(--c2)", "Ready for review": "var(--c4)", Sent: "var(--c5)", Skipped: "var(--c6)" };
  const DRAFT_NOTE = "Draft only: a person must review and edit before anything is sent.";
  const isClosed = r => r.status === "Sent" || r.status === "Skipped";
  const bySoonest = (a, b) => (isClosed(a) - isClosed(b)) || ((A.isDT(a.due) ? A.dtTime(a.due) : Infinity) - (A.isDT(b.due) ? A.dtTime(b.due) : Infinity));

  // ---------- countdown ----------
  // level drives color: late (overdue), soon (under 24 h), near (under 3 days), later.
  const countdown = r => {
    if (isClosed(r)) return { level: "closed", short: r.status === "Sent" ? "Sent" : "Skipped", long: r.status === "Sent" ? "Sent" : "Skipped" };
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
  const LEVEL_BADGE = { late: "b-red", soon: "b-amber", near: "b-blue", later: "", closed: "" };
  const dueInner = c => `<span aria-hidden="true">${esc(c.short)}</span><span class="sr-only">${esc(c.long)}</span>`;
  const dueBadge = r => {
    const c = countdown(r);
    return `<span class="badge rb-due ${LEVEL_BADGE[c.level]}" data-rb-due="${r.id}" data-level="${c.level}" title="${esc(A.fmtDT(r.due))}">${dueInner(c)}</span>`;
  };
  A.respondUrgent = () => A.db.responses.filter(r => ["late", "soon"].includes(countdown(r).level)).length;

  // Updates countdowns in place every 30 seconds; a full render only when an item changes urgency.
  setInterval(() => {
    if (!A.db || document.hidden) return;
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

  // ---------- placeholder drafts (fictional, neutral voice) ----------
  A.respondTemplate = r => {
    const p = A.get("pursuit", r.pursuit), m = A.member(r.owner);
    const ref = p ? `${p.title} (${p.solicitation})` : r.title;
    const hello = `Hello ${r.org ? r.org + " team" : "team"},`;
    const bodies = {
      RFI: `Subject: RFI response: ${ref}\n\n${hello}\n\nThank you for the opportunity to respond to this request for information. Below is a short summary of our relevant experience, followed by a few questions for your team.\n\n1. Relevant experience: [Add one or two short examples.]\n2. Suggested approach: [Two or three sentences on how we would approach the work.]\n3. Questions: [List any clarifying questions.]\n\nWe would welcome a short call if that would help your planning.`,
      "Sources sought": `Subject: Sources sought response: ${ref}\n\n${hello}\n\nPlease accept this short capability statement in response to the sources sought notice. We are interested in this requirement and would like to be considered.\n\n- Company overview: [Two sentences about the company.]\n- Relevant capabilities: [List the capabilities that match the notice.]\n- Recent examples: [One or two short, relevant examples.]\n- Point of contact: ${m.name}\n\nThank you for considering our response.`,
      Solicitation: `Subject: ${ref}: questions for clarification\n\n${hello}\n\nWe have reviewed the solicitation and plan to respond by the stated due date. We respectfully submit the following questions for clarification.\n\n1. [Question about scope or deliverables.]\n2. [Question about the response format or page limits.]\n\nThank you for your time and for any clarification you can provide.`,
      "Partner request": `Subject: Re: ${ref}\n\n${hello}\n\nThank you for reaching out. We are interested in supporting this effort and have started on the information you asked for.\n\n- Proposed role: [Describe the work we would take on.]\n- Relevant experience: [One or two short examples.]\n- Availability: [Key people and timing.]\n\nPlease let us know the best time to talk.`
    };
    return `${bodies[r.kind] || bodies.RFI}\n\nRegards,\n${m.name}\n${m.role || "Business development"}, [Company name]`;
  };
  const draftText = r => r.draft || A.respondTemplate(r);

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
  A.actions["rb-draft"] = id => {
    const r = A.get("response", id);
    if (!r) return;
    const fid = A.uid("draft"), start = draftText(r);
    A.openDialog({
      title: "Draft reply", className: "modal-form",
      body: `<p class="callout">${icon("doc")}<span><strong>${esc(DRAFT_NOTE)}</strong> This demo does not send anything.</span></p>
        <p class="small muted rb-meta">${esc(r.kind)} · ${esc(r.title)}${r.org ? ` · ${esc(r.org)}` : ""}</p>
        <div class="field"><label class="lbl" for="${fid}">Draft reply</label>
          <textarea id="${fid}" class="rb-textarea" rows="14" maxlength="4000" aria-describedby="${fid}-help">${esc(start)}</textarea>
          <p class="help" id="${fid}-help">Placeholder text with fictional details. Replace the parts in brackets. Clear it all and save to get the template back.</p></div>`,
      footer: `<button type="button" class="btn ghost spacer" data-copy>${icon("copy")}Copy</button><button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn" data-save>Save draft</button>`,
      onMount: (dlg, api) => {
        const ta = dlg.querySelector("textarea");
        dlg.querySelector("[data-copy]").addEventListener("click", () => copyText(ta.value));
        dlg.querySelector("[data-save]").addEventListener("click", () => {
          const text = ta.value.trim();
          api.close();
          if (text === start.trim()) return;
          const draft = text === A.respondTemplate(r).trim() ? "" : text;
          const bump = r.status === "New" && draft;
          A.commit(draft ? (bump ? "Draft saved. Status set to Drafting." : "Draft saved") : "Draft reset to the template", () => {
            r.draft = draft;
            if (bump) r.status = "Drafting";
          });
        });
      }
    });
  };
  A.actions["rb-copy"] = id => { const r = A.get("response", id); if (r) copyText(draftText(r)); };

  const setStatus = (id, status) => {
    const r = A.get("response", id);
    if (!r || r.status === status) return;
    if (status === "Sent") { markSent(id); return; }
    A.commit(`Status set to ${status}`, () => { r.status = status; r.sentBy = ""; r.sentOn = ""; });
    A.announce(`${r.title}: status set to ${status}.`);
  };
  const markSent = id => {
    const r = A.get("response", id);
    if (!r) return;
    A.confirm({
      title: "Mark as sent?", confirmLabel: "Mark as sent", danger: false,
      message: `<strong>This demo does not send anything.</strong> Marking <strong>${esc(r.title)}</strong> as sent only records that a person on the team sent the response outside this app.`,
      onConfirm: () => {
        A.commit(`Marked as sent: "${r.title}"`, () => { r.status = "Sent"; r.sentBy = A.actor(r); r.sentOn = A.TODAY; });
        A.announce(`${r.title} recorded as sent.`);
      }
    });
  };
  A.actions["rb-sent"] = id => markSent(id);
  A.actions["rb-status"] = id => {
    const r = A.get("response", id);
    if (!r) return;
    A.openDialog({
      title: "Change status", className: "modal-sm",
      body: `<p class="muted" style="margin-bottom:12px">${esc(r.title)}</p>
        <div class="stage-pick" role="group" aria-label="Statuses">${A.RB_STATUSES.map(s => `<button type="button" class="stage-opt" data-st="${esc(s)}" style="--stage:${ST_COLOR[s]}"${s === r.status ? ' aria-current="true"' : ""}><span class="dot" aria-hidden="true"></span>${esc(s)}${s === r.status ? ' <span class="muted small">(current)</span>' : s === "Sent" ? ' <span class="muted small">(asks you to confirm)</span>' : ""}</button>`).join("")}</div>`,
      onMount: (dlg, api) => {
        const cur = dlg.querySelector('[aria-current="true"]');
        if (cur) setTimeout(() => cur.focus(), 0);
        dlg.addEventListener("click", e => {
          const b = e.target.closest("[data-st]");
          if (!b) return;
          // Wait for the picker to close and hand focus back, so a follow-up confirm returns focus to the row.
          dlg.addEventListener("close", () => setStatus(id, b.dataset.st), { once: true });
          api.close();
        });
      }
    });
  };

  A.respondForm = rec => {
    const statuses = A.RB_STATUSES.filter(s => s !== "Sent" || (rec && rec.status === "Sent"));
    A.formDialog({
      title: rec ? "Edit response item" : "New response item",
      submitLabel: rec ? "Save changes" : "Add item",
      intro: rec ? "" : "Use made-up details in this demo.",
      values: rec ? Object.assign({}, rec) : { kind: "", owner: A.actor(), due: `${A.dayOffset(1)}T17:00`, status: "New", org: "", pursuit: "" },
      fields: [
        { name: "title", label: "Title", required: true, full: true, max: 120, placeholder: "e.g. Capability questions for the help desk RFI" },
        { name: "kind", label: "Type", type: "select", required: true, empty: "Choose a type", options: A.RB_KINDS },
        { name: "due", label: "Respond by", type: "datetime-local", required: true, help: "Date and time, in your local time." },
        { name: "owner", label: "Owner", type: "select", required: true, empty: "Choose an owner", options: A.teamOpts },
        { name: "status", label: "Status", type: "select", options: statuses, help: rec && rec.status === "Sent" ? "" : "Use Mark as sent to record a sent response." },
        { name: "org", label: "Agency or partner", max: 80, list: () => A.unique(A.agencies().concat(A.db.partners.map(p => p.name))) },
        { name: "pursuit", label: "Linked pursuit", type: "select", empty: "No linked pursuit", options: () => A.pursuitOpts().map(o => ({ value: o.value, label: o.label })) }
      ],
      validate: v => (v.due && !A.isDT(v.due) ? { due: "Enter a valid date and time." } : {}),
      onSubmit: v => {
        v.due = v.due.slice(0, 16);
        if (rec) {
          A.commit("Response item updated", () => {
            if (v.status !== "Sent") { v.sentBy = ""; v.sentOn = ""; }
            Object.assign(rec, v);
          });
        } else {
          const r = Object.assign({ id: A.uid("r"), draft: "", sentBy: "", sentOn: "" }, v);
          A.commit(`Added "${r.title}"`, () => A.db.responses.push(r));
        }
      }
    });
  };
  A.actions["rb-new"] = () => A.respondForm(null);
  A.actions["rb-edit"] = id => { const r = A.get("response", id); if (r) A.respondForm(r); };
  A.actions["rb-delete"] = id => {
    const r = A.get("response", id);
    if (!r) return;
    A.confirm({
      title: "Delete response item?",
      message: `Delete <strong>${esc(r.title)}</strong> and its draft? You can undo right after.`,
      onConfirm: () => {
        A.commit(`Deleted "${r.title}"`, () => { A.db.responses = A.db.responses.filter(x => x.id !== id); });
      }
    });
  };

  // <details> toggle does not bubble, so listen in the capture phase to remember which drafts are open.
  document.addEventListener("toggle", e => {
    const d = e.target;
    if (!d.matches || !d.matches("details[data-rb-draft]")) return;
    if (d.open) openDrafts.add(d.dataset.rbDraft); else openDrafts.delete(d.dataset.rbDraft);
  }, true);

  // ---------- rendering ----------
  const orgHTML = r => {
    const pt = A.db.partners.find(p => p.name === r.org);
    return pt ? `<button type="button" class="link-btn" data-action="open-partner" data-id="${pt.id}">${esc(r.org)}</button>` : esc(r.org);
  };
  const itemHTML = r => {
    const c = countdown(r), p = A.get("pursuit", r.pursuit), closed = isClosed(r);
    const bits = [r.org ? orgHTML(r) : "", p ? `<button type="button" class="link-btn" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)}</button>` : "", esc(A.member(r.owner).name)].filter(Boolean);
    const sent = r.status === "Sent" && r.sentBy ? ` · Sent, recorded by ${esc(A.member(r.sentBy).name)}${A.isISO(r.sentOn) ? ` on ${esc(A.fmtDate(r.sentOn))}` : ""}` : "";
    return `<li class="rb-item tone-${c.level}">
      <div class="rb-head"><span class="badge ${KIND_BADGE[r.kind] || ""}">${esc(r.kind)}</span>${dueBadge(r)}</div>
      <div class="rb-main"><div class="line1">${esc(r.title)}</div><div class="line2">${bits.join(" · ")}</div>
        <div class="line2">Respond by ${esc(A.fmtDT(r.due) || "not set")}${sent}</div></div>
      <details class="rb-draft" data-rb-draft="${r.id}"${openDrafts.has(r.id) ? " open" : ""}><summary>Draft reply${r.draft ? "" : ' <span class="muted small">(template)</span>'}</summary>
        <div class="rb-draft-body"><p class="draft-note">${esc(DRAFT_NOTE)}</p><div class="notes rb-draft-text">${esc(draftText(r))}</div>
          <div class="rb-actions"><button type="button" class="btn ghost sm" data-action="rb-draft" data-id="${r.id}">${icon("edit")}Edit draft</button><button type="button" class="btn ghost sm" data-action="rb-copy" data-id="${r.id}">${icon("copy")}Copy</button></div></div></details>
      <div class="rb-actions">
        <button type="button" class="btn ghost sm rb-st" style="--st:${ST_COLOR[r.status]}" data-action="rb-status" data-id="${r.id}" aria-haspopup="dialog"><span class="dot" aria-hidden="true"></span>${esc(r.status)}<span class="sr-only">, change status of ${esc(r.title)}</span></button>
        ${closed ? "" : `<button type="button" class="btn ghost sm" data-action="rb-sent" data-id="${r.id}" data-focus-after='[data-action="rb-status"][data-id="${r.id}"]'>${icon("check")}Mark as sent<span class="sr-only">: ${esc(r.title)}</span></button>`}
        <span class="push"></span>
        <button type="button" class="icon-btn sm bare" data-action="rb-edit" data-id="${r.id}" aria-label="Edit ${esc(r.title)}" title="Edit">${icon("edit")}</button>
        <button type="button" class="icon-btn sm bare" data-action="rb-delete" data-id="${r.id}" data-focus-after='.page-head [data-action="rb-new"]' aria-label="Delete ${esc(r.title)}" title="Delete">${icon("trash")}</button>
      </div>
    </li>`;
  };

  A.respondCard = () => {
    const next = A.db.responses.filter(r => !isClosed(r)).sort(bySoonest).slice(0, 3);
    return `<section class="card span-all" aria-labelledby="d-rb"><div class="card-head"><h2 id="d-rb">Respond next <span class="sub">· soonest due, whole team</span></h2><a class="small" href="#/respond">Respond-by queue</a></div>
      ${next.length ? `<ol class="rb-next">${next.map(r => `<li class="rb-mini tone-${countdown(r).level}">
        <div class="rb-head"><span class="badge ${KIND_BADGE[r.kind] || ""}">${esc(r.kind)}</span>${dueBadge(r)}</div>
        <button type="button" class="title-btn line1" data-action="rb-draft" data-id="${r.id}">${esc(r.title)}<span class="sr-only">, open draft reply</span></button>
        <div class="line2">${r.org ? esc(r.org) + " · " : ""}${esc(A.member(r.owner).name)} · ${esc(r.status)}</div></li>`).join("")}</ol>`
        : A.empty("timer", "Nothing waiting for a response", "New RFIs, notices and partner requests show up here.", "", true)}</section>`;
  };

  A.views.respond = {
    render(el) {
      const st = S.respond;
      const open = A.db.responses.filter(r => !isClosed(r));
      const lv = r => countdown(r).level;
      const late = open.filter(r => lv(r) === "late").length, soon = open.filter(r => lv(r) === "soon").length;
      el.innerHTML = `
        <div class="page-head"><div><h1>Respond-by</h1><p>RFIs, sources-sought notices, solicitations and partner requests, soonest due first. The first to respond often wins.</p></div>
          <div class="actions"><button type="button" class="btn" data-action="rb-new">${icon("plus")}New item</button></div></div>
        <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
          <div class="tile ${late ? "warn" : ""}"><div class="label">Overdue</div><div class="value">${late}</div><div class="hint">not sent or skipped</div></div>
          <div class="tile"><div class="label">Due within 24 hours</div><div class="value">${soon}</div><div class="hint">${A.plural(open.length, "open item")}</div></div>
          <div class="tile"><div class="label">Ready for review</div><div class="value">${open.filter(r => r.status === "Ready for review").length}</div><div class="hint">waiting on a reviewer</div></div>
        </div>
        <p class="small muted rb-note">Drafts are placeholders. This demo never sends anything: a person sends each response and then marks it as sent here.</p>
        <div class="toolbar">
          ${A.filterSelect("owner", "Owner", A.teamOpts, st.owner, "All owners")}
          ${A.filterSelect("status", "Status", A.RB_STATUSES, st.status, "Any status")}
          <label class="toggle"><input type="checkbox" data-filter="hide"${st.hide ? " checked" : ""}> Hide sent and skipped</label>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="rb-count" aria-live="polite"></span>
        </div>
        <div id="rb-results"></div>`;
      A.bindFilters(el.querySelector(".toolbar"), st, () => this.results(el), FILTER_DEFAULTS);
      this.results(el);
    },
    results(el) {
      const st = S.respond;
      const all = A.db.responses;
      const list = all.filter(r => (!st.owner || r.owner === st.owner) && (st.status ? r.status === st.status : !(st.hide && isClosed(r)))).sort(bySoonest);
      el.querySelector("#rb-count").textContent = A.countLabel(list.length, all.length, "item");
      const box = el.querySelector("#rb-results");
      if (!list.length) {
        const filtered = st.owner || st.status;
        box.innerHTML = `<div class="card">${!all.length
          ? A.empty("timer", "No response items yet", "Add the next RFI, sources-sought notice, solicitation or partner request.", `<button type="button" class="btn" data-action="rb-new">${icon("plus")}New item</button>`)
          : filtered ? A.empty("filter", "No items match", "Try clearing a filter.") : A.empty("checkCircle", "All caught up", "Everything is sent or skipped. Turn off Hide sent and skipped to see them.")}</div>`;
        return;
      }
      box.innerHTML = `<ul class="rb-list" aria-label="Response items, soonest due first">${list.map(itemHTML).join("")}</ul>`;
    }
  };
})();
