// Batch 3 Today: one short list on the welcome page of what needs attention now, built only from bootstrap data the page
// already has (no new API). "Due" reuses each page's own rule:
//   - Follow-ups: yours (the Mine tab / nav badge rule), not done, due today or overdue.
//   - Respond-by: open items overdue or due within 24 hours (the nav badge and the queue's red/amber countdown).
//   - Calendar: proposal dues today or overdue (the calendar's own overdue flag), and Q&A cutoffs today.
// A passed Q&A cutoff is left out (nothing is left to do), and follow-ups come only from the follow-up list so the
// calendar's copy of them is not shown twice. Every row opens the existing record or dialog. All text goes through esc().
// Loaded after client.js / respond.js / followups.js / calendar.js; the welcome page (home.js) calls A.today.mount(container).
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const SHOW = 6;
  const KIND = {
    __proto__: null,
    followup: { label: "Follow-up", icon: "checkCircle" },
    response: { label: "Respond-by", icon: "timer" },
    proposal_due: { label: "Proposal due", icon: "doc" },
    qa_cutoff: { label: "Q&A cutoff", icon: "timer" }
  };
  const localDay = iso => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).getTime(); };
  const fuHref = f => f.pursuit ? `#/pursuit/${encodeURIComponent(f.pursuit)}`
    : f.partner ? `#/partner/${encodeURIComponent(f.partner)}`
    : f.contact ? `#/contact/${encodeURIComponent(f.contact)}` : "#/followups";
  const dayWhen = (iso, today) => iso === today ? { short: "Today", long: "Due today" }
    : { short: `Overdue · ${A.fmtDay(iso)}`, long: `Overdue, due ${A.fmtDay(iso)}` };

  /** The merged, sorted Today list: overdue first, then the rest soonest first. */
  function items() {
    const db = A.db || {}, today = A.TODAY, out = [];
    const isMine = typeof A.fuIsMine === "function" ? A.fuIsMine : () => false;
    for (const f of db.followups || []) {
      if (f.done || !ISO.test(f.due || "") || f.due > today || !isMine(f)) continue;
      out.push({ kind: "followup", id: String(f.id), title: f.text || "Follow-up", overdue: f.due < today, t: localDay(f.due), when: dayWhen(f.due, today), href: fuHref(f), type: f.type, canDone: !!(A.can && A.can("edit", A.fuCompleteRec ? A.fuCompleteRec(f) : f)) });
    }
    if (typeof A.respondCountdown === "function") {
      for (const r of db.responses || []) {
        const c = A.respondCountdown(r);
        if (c.level !== "late" && c.level !== "soon") continue;
        out.push({ kind: "response", id: String(r.id), title: r.title || "Respond-by item", overdue: c.level === "late", t: A.dtTime(r.due), when: { short: c.short, long: c.long }, action: "rb-draft" });
      }
    }
    const events = typeof A.buildCalendarEvents === "function" ? A.buildCalendarEvents(db.pursuits || [], []) : [];
    for (const e of events) {
      const due = e.kind === "proposal_due" ? e.date === today || e.overdue : e.kind === "qa_cutoff" && e.date === today;
      if (!due) continue;
      const when = e.date === today ? { short: "Today", long: `${e.meta} today` } : { short: `Overdue · ${A.fmtDay(e.date)}`, long: `${e.meta} was ${A.fmtDay(e.date)}` };
      out.push({ kind: e.kind, id: String(e.recordId), title: e.title, overdue: e.date < today, t: localDay(e.date), when, href: e.href });
    }
    return out.sort((a, b) => (b.overdue - a.overdue) || (a.t - b.t) || a.title.localeCompare(b.title));
  }

  // Collapsed or open, remembered per user in this browser (no server write, so Viewers stay read-only).
  const prefKey = () => (A.user && A.user.id != null ? `bd-today-collapsed:${A.user.id}` : "");
  const readCollapsed = () => { const k = prefKey(); try { return !!k && localStorage.getItem(k) === "1"; } catch (e) { return false; } };
  const writeCollapsed = v => { const k = prefKey(); if (!k) return; try { if (v) localStorage.setItem(k, "1"); else localStorage.removeItem(k); } catch (e) { /* private mode */ } };

  const row = (it, hidden) => {
    const k = KIND[it.kind];
    const inner = `<span class="today-ico" aria-hidden="true">${icon(k.icon)}</span><span class="today-text"><span class="today-kind">${esc(it.type || k.label)}</span><span class="today-name">${esc(it.title)}</span></span><span class="today-when${it.overdue ? " is-late" : ""}"><span aria-hidden="true">${esc(it.when.short)}</span><span class="sr-only">, ${esc(it.when.long)}</span></span>${it.canDone ? "" : `<span class="btn ghost sm today-go" aria-hidden="true">Open</span>`}`;
    const open = it.action
      ? `<button type="button" class="today-open" data-action="${esc(it.action)}" data-id="${esc(it.id)}">${inner}</button>`
      : `<a class="today-open" href="${esc(it.href)}">${inner}</a>`;
    // A follow-up can be checked off right here; the other rows show that they open.
    const done = it.kind === "followup" && it.canDone ? `<button type="button" class="btn ghost sm today-done" data-action="toggle-followup" data-id="${esc(it.id)}" aria-label="${esc(`Mark done: ${it.title}`)}">Done</button>` : "";
    return `<li class="today-item${it.overdue ? " overdue" : ""}${it.kind === "response" ? " is-response" : ""}"${hidden ? " hidden" : ""}>${open}${done}</li>`;
  };

  function html(list, collapsed) {
    const n = list.length;
    const canAdd = A.can && A.can("create");
    const late = list.filter(i => i.overdue).length;
    const count = n ? `<span class="today-count">${esc(A.fmtNum(n))}<span class="sr-only"> ${n === 1 ? "item" : "items"}${late ? `, ${esc(A.fmtNum(late))} overdue` : ""}</span></span>` : "";
    const body = n
      ? `<ul class="today-list">${list.map((it, i) => row(it, i >= SHOW)).join("")}</ul>${n > SHOW ? `<button type="button" class="link-btn small today-more" aria-expanded="false">Show ${esc(A.fmtNum(n - SHOW))} more</button>` : ""}`
      : `<div class="today-empty"><p>Nothing due today. You're all caught up.</p>${canAdd ? `<div class="today-add"><button type="button" class="btn ghost sm" data-action="fu-new">${icon("plus")}Add a follow-up</button><button type="button" class="btn ghost sm" data-action="rb-new">${icon("plus")}Add a Respond-by item</button></div>` : ""}</div>`;
    return `<h2 class="today-title" id="today-h"><button type="button" class="today-toggle" id="today-toggle" aria-expanded="${collapsed ? "false" : "true"}" aria-controls="today-body">${icon("chevronDown", "i today-caret")}<span>Today's action feed</span>${count}</button></h2>
      <div class="today-body" id="today-body"${collapsed ? " hidden" : ""}>${body}
        <p class="today-links small"><a href="#/followups">Follow-ups</a><a href="#/respond">Respond-by</a><a href="#/calendar">Calendar</a></p></div>`;
  }

  /** Renders the Today section into a new <section> appended to `container`; returns it. */
  function mount(container) {
    const sec = document.createElement("section");
    sec.className = "today";
    sec.setAttribute("aria-labelledby", "today-h");
    const list = items();
    sec.innerHTML = html(list, readCollapsed());
    const toggle = sec.querySelector(".today-toggle"), body = sec.querySelector(".today-body");
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
      writeCollapsed(!open);
    });
    const more = sec.querySelector(".today-more");
    if (more) more.addEventListener("click", () => {
      const rows = Array.from(sec.querySelectorAll(".today-item[hidden]"));
      rows.forEach(li => { li.hidden = false; });
      more.remove();
      const first = rows[0] && rows[0].querySelector(".today-open");
      if (first) first.focus();
    });
    container.appendChild(sec);
    return sec;
  }

  A.today = { items, mount, SHOW };
})();
