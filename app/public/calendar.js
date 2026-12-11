// Deadline calendar: proposal dues, Q&A cutoffs and follow-up dues from bootstrap data. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const pad = n => String(n).padStart(2, "0");
  const today = () => A.TODAY;
  const openNotResponded = p => A.isOpen(p) && !A.RESPONDED.includes(p.stage);
  const isFuLate = f => !f.done && ISO.test(f.due) && f.due < today();

  /** Same rules as app/src/calendar.ts buildCalendarEvents. */
  const buildEvents = (pursuits, followups) => {
    const out = [];
    for (const p of pursuits || []) {
      if (ISO.test(p.due)) out.push({ id: "due:" + p.id, kind: "proposal_due", date: p.due, title: p.title || "Pursuit",
        overdue: openNotResponded(p) && p.due < today(), href: "#/pursuit/" + encodeURIComponent(p.id), meta: "Proposal due", recordId: p.id });
      if (ISO.test(p.qaCutoff)) out.push({ id: "qa:" + p.id, kind: "qa_cutoff", date: p.qaCutoff, title: p.title || "Pursuit",
        overdue: A.isOpen(p) && p.qaCutoff < today(), href: "#/pursuit/" + encodeURIComponent(p.id), meta: "Q&A cutoff", recordId: p.id });
    }
    for (const f of followups || []) {
      if (!ISO.test(f.due)) continue;
      let href = "#/followups";
      if (f.pursuit) href = "#/pursuit/" + encodeURIComponent(f.pursuit);
      else if (f.partner) href = "#/partner/" + encodeURIComponent(f.partner);
      else if (f.contact) href = "#/contact/" + encodeURIComponent(f.contact);
      out.push({ id: "fu:" + f.id, kind: "followup", date: f.due, title: f.text || "Follow-up",
        overdue: isFuLate(f), href, meta: "Follow-up", recordId: f.id });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  };
  A.buildCalendarEvents = buildEvents;

  const state = { mode: "month", cursor: today() };
  const parse = iso => { const [y, m, d] = iso.split("-").map(Number); return { y, m, d }; };
  const toIso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const addMonths = (iso, n) => { const { y, m } = parse(iso); const dt = new Date(Date.UTC(y, m - 1 + n, 1)); return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1); };
  const startOfWeek = iso => { const { y, m, d } = parse(iso); const dt = new Date(Date.UTC(y, m - 1, d)); const dow = dt.getUTCDay(); dt.setUTCDate(dt.getUTCDate() - dow); return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()); };
  const addDays = (iso, n) => A.addDays(iso, n);
  const monthLabel = iso => { const { y, m } = parse(iso); return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }); };
  const weekLabel = iso => { const a = startOfWeek(iso), b = addDays(a, 6); return `${A.fmtDate(a)} – ${A.fmtDate(b)}`; };
  // Batch 2 CA1: type tone + icon (not color-only); used in month titles, week chips, and the legend.
  const kindTone = { proposal_due: "cal-due", qa_cutoff: "cal-qa", followup: "cal-fu" };
  const kindIcon = { proposal_due: "doc", qa_cutoff: "timer", followup: "checkCircle" };
  const kindLabel = { proposal_due: "Proposal due", qa_cutoff: "Q&A cutoff", followup: "Follow-up" };

  const eventChip = e => `<a class="cal-item ${esc(kindTone[e.kind] || "")}${e.overdue ? " overdue" : ""}" href="${esc(e.href)}" title="${esc(e.meta + ": " + e.title)}"><span class="cal-item-ico" aria-hidden="true">${icon(kindIcon[e.kind] || "doc")}</span><span class="cal-item-meta">${esc(e.meta)}</span> ${esc(e.title)}</a>`;

  const monthTitles = dayEvents => {
    const show = dayEvents.slice(0, 2);
    const more = dayEvents.length - show.length;
    const rows = show.map(e => `<span class="cal-day-title ${esc(kindTone[e.kind] || "")}${e.overdue ? " overdue" : ""}"><span class="cal-day-ico" aria-hidden="true">${icon(kindIcon[e.kind] || "doc")}</span><span class="cal-day-title-text">${esc(e.title)}</span></span>`).join("");
    return `<span class="cal-day-titles">${rows}${more > 0 ? `<span class="cal-more">+${esc(String(more))} more</span>` : ""}</span>`;
  };

  const dayCell = (iso, events, opts = {}) => {
    const dayEvents = events.filter(e => e.date === iso);
    const late = dayEvents.some(e => e.overdue);
    const cls = ["cal-day", opts.outside ? "outside" : "", iso === today() ? "today" : "", iso === state.selected ? "selected" : "", late ? "has-overdue" : ""].filter(Boolean).join(" ");
    return `<button type="button" class="${esc(cls)}" data-day="${esc(iso)}" aria-label="${esc(A.fmtLong(iso) + (dayEvents.length ? `, ${dayEvents.length} item${dayEvents.length === 1 ? "" : "s"}` : ""))}" aria-pressed="${esc(String(iso === state.selected))}">
      <span class="cal-day-num">${esc(String(parse(iso).d))}</span>
      ${dayEvents.length ? monthTitles(dayEvents) : ""}
    </button>`;
  };

  const monthGrid = (cursor, events) => {
    const { y, m } = parse(cursor);
    const first = toIso(y, m, 1);
    const start = startOfWeek(first);
    const days = [];
    for (let i = 0; i < 42; i++) {
      const iso = addDays(start, i);
      const outside = parse(iso).m !== m;
      days.push(dayCell(iso, events, { outside }));
    }
    return `<div class="cal-grid cal-month" role="grid" aria-label="Month">${["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(d => `<div class="cal-dow">${d}</div>`).join("")}${days.join("")}</div>`;
  };

  const weekGrid = (cursor, events) => {
    const start = startOfWeek(cursor);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const iso = addDays(start, i);
      const dayEvents = events.filter(e => e.date === iso);
      days.push(`<div class="cal-week-col${iso === today() ? " today" : ""}${iso === state.selected ? " selected" : ""}">
        <button type="button" class="cal-week-head" data-day="${esc(iso)}"><span class="cal-dow">${esc(["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][i])}</span><span class="cal-day-num">${esc(String(parse(iso).d))}</span></button>
        <div class="cal-week-items">${dayEvents.map(eventChip).join("") || `<p class="muted small">No deadlines</p>`}</div>
      </div>`);
    }
    return `<div class="cal-week" role="grid" aria-label="Week">${days.join("")}</div>`;
  };

  const dayList = (iso, events) => {
    const list = events.filter(e => e.date === iso);
    if (!list.length) return `<div class="card cal-day-panel"><h2 class="cal-panel-title">${esc(A.fmtLong(iso))}</h2><p class="muted">No deadlines on this day.</p></div>`;
    return `<div class="card cal-day-panel"><h2 class="cal-panel-title">${esc(A.fmtLong(iso))}</h2>
      <ul class="cal-list">${list.map(e => `<li class="${e.overdue ? "overdue" : ""}"><a href="${esc(e.href)}"><span class="cal-item-ico" aria-hidden="true">${icon(kindIcon[e.kind] || "doc")}</span><span class="cal-item-meta">${esc(e.meta)}</span><span class="cal-item-title">${esc(e.title)}</span>${e.overdue ? '<span class="cal-late">Overdue</span>' : ""}</a></li>`).join("")}</ul></div>`;
  };

  const legendHtml = () => `<ul class="cal-legend" aria-label="Calendar legend">
      ${["proposal_due", "qa_cutoff", "followup"].map(k => `<li class="cal-legend-item ${esc(kindTone[k])}"><span class="cal-legend-ico" aria-hidden="true">${icon(kindIcon[k])}</span><span class="cal-legend-swatch" aria-hidden="true"></span><span>${esc(kindLabel[k])}</span></li>`).join("")}
      <li class="cal-legend-item cal-legend-overdue"><span class="cal-legend-swatch cal-legend-overdue-swatch" aria-hidden="true"></span><span>Overdue day</span></li>
    </ul>`;

  A.views.calendar = {
    title: "Calendar",
    render(el) {
      if (!state.selected) state.selected = today();
      const events = buildEvents((A.db && A.db.pursuits) || [], (A.db && A.db.followups) || []);
      const label = state.mode === "month" ? monthLabel(state.cursor) : weekLabel(state.cursor);
      el.innerHTML = `
        <div class="page-head"><div><h1>Calendar</h1><p>Proposal dues, Q&amp;A cutoffs and follow-ups.</p></div>
          <div class="actions">
            <div class="seg" role="group" aria-label="Calendar view">
              <button type="button" data-cal-mode="month" aria-pressed="${state.mode === "month"}">Month</button>
              <button type="button" data-cal-mode="week" aria-pressed="${state.mode === "week"}">Week</button>
            </div>
          </div></div>
        <div class="cal-toolbar">
          <button type="button" class="btn ghost" data-cal-nav="-1" aria-label="Previous">${icon("back")}</button>
          <button type="button" class="btn ghost" data-cal-today>Today</button>
          <button type="button" class="btn ghost" data-cal-nav="1" aria-label="Next">${icon("arrowRight")}</button>
          <h2 class="cal-range" id="cal-range">${esc(label)}</h2>
        </div>
        ${legendHtml()}
        <div class="cal-layout">
          <div id="cal-grid">${state.mode === "month" ? monthGrid(state.cursor, events) : weekGrid(state.cursor, events)}</div>
          <div id="cal-side">${dayList(state.selected, events)}</div>
        </div>`;
      el.querySelector(".seg").addEventListener("click", e => {
        const b = e.target.closest("[data-cal-mode]");
        if (!b) return;
        state.mode = b.dataset.calMode;
        A.render();
      });
      el.querySelector(".cal-toolbar").addEventListener("click", e => {
        const nav = e.target.closest("[data-cal-nav]");
        if (nav) {
          const n = Number(nav.dataset.calNav);
          state.cursor = state.mode === "month" ? addMonths(state.cursor, n) : addDays(state.cursor, n * 7);
          A.render();
          return;
        }
        if (e.target.closest("[data-cal-today]")) { state.cursor = today(); state.selected = today(); A.render(); }
      });
      el.addEventListener("click", e => {
        const day = e.target.closest("[data-day]");
        if (!day) return;
        state.selected = day.dataset.day;
        A.render();
      });
    }
  };
})();
