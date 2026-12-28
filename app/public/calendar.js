// Deadline calendar: proposal dues, Q&A cutoffs, Respond-by times and follow-up dues from bootstrap data. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const pad = n => String(n).padStart(2, "0");
  const today = () => A.TODAY;
  const openNotResponded = p => A.isOpen(p) && !A.RESPONDED.includes(p.stage);
  const isFuLate = f => !f.done && ISO.test(f.due) && f.due < today();

  /** Same rules as app/src/calendar.ts buildCalendarEvents, plus Respond-by items when a caller passes them. */
  const buildEvents = (pursuits, followups, responses) => {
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
        overdue: isFuLate(f), href, meta: "Follow-up", recordId: f.id, done: !!f.done,
        note: [f.type, A.fuOwnerName ? A.fuOwnerName(f) : ""].filter(Boolean).join(" · ") });
    }
    for (const r of responses || []) {
      if (r.status === "Skipped" || !A.isDT(r.due)) continue;
      out.push({ id: "rb:" + r.id, kind: "respond", date: r.due.slice(0, 10), time: r.due.slice(11, 16), title: r.title || "Respond-by item", overdue: A.respondCountdown(r).level === "late",
        href: "#/respond", meta: "Respond-by", recordId: r.id, done: r.status === "Sent", note: `due ${A.fmtDT(r.due).split(", ").pop()}` });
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
  const weekLabel = iso => { const a = startOfWeek(iso), b = addDays(a, 6); return `${A.fmtDate(a, { year: "numeric" })} to ${A.fmtDate(b, { year: "numeric" })}`; };
  // Each kind has its own color and icon, so color is never the only sign.
  const kindTone = { proposal_due: "cal-due", qa_cutoff: "cal-qa", respond: "cal-rb", followup: "cal-fu" };
  const kindIcon = { proposal_due: "doc", qa_cutoff: "timer", respond: "mail", followup: "checkCircle" };
  const kindLabel = { proposal_due: "Proposal due", qa_cutoff: "Q&A cutoff", respond: "Respond-by", followup: "Follow-up" };
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const chipCls = e => `${kindTone[e.kind] || ""}${e.overdue ? " overdue" : ""}${e.done ? " is-done" : ""}`;
  // A Respond-by item opens in its queue; every other item links to its record.
  const linkAttrs = e => `href="${esc(e.href)}"${e.kind === "respond" ? ` data-action="rb-open" data-id="${esc(e.recordId)}"` : ""}`;

  const eventChip = e => `<a class="cal-item ${esc(chipCls(e))}" ${linkAttrs(e)} title="${esc(`${e.meta}: ${e.title}`)}"><span class="cal-item-ico" aria-hidden="true">${icon(kindIcon[e.kind] || "doc")}</span><span class="cal-item-title"><span class="sr-only">${esc(e.meta)}: </span>${esc(e.title)}${e.overdue ? '<span class="cal-late">Overdue</span>' : ""}</span></a>`;

  const MONTH_ROWS = 3;
  const monthTitles = dayEvents => {
    const show = dayEvents.slice(0, dayEvents.length > MONTH_ROWS ? MONTH_ROWS - 1 : MONTH_ROWS);
    const more = dayEvents.length - show.length;
    const rows = show.map(e => `<span class="cal-day-title ${esc(chipCls(e))}"><span class="cal-day-ico" aria-hidden="true">${icon(kindIcon[e.kind] || "doc")}</span><span class="cal-day-title-text">${esc(e.title)}</span></span>`).join("");
    return `<span class="cal-day-titles">${rows}${more > 0 ? `<span class="cal-more">+${esc(String(more))} more</span>` : ""}</span>`;
  };

  const dayName = (iso, dayEvents) => {
    const late = dayEvents.filter(e => e.overdue).length;
    return A.fmtLong(iso) + (iso === today() ? ", today" : "") + (dayEvents.length ? `, ${dayEvents.length} item${dayEvents.length === 1 ? "" : "s"}` : "") + (late ? `, ${late} overdue` : "");
  };
  const dayCell = (iso, events, opts = {}) => {
    const dayEvents = events.filter(e => e.date === iso);
    const cls = ["cal-day", opts.outside ? "outside" : "", iso === today() ? "today" : "", dayEvents.some(e => e.overdue) ? "has-overdue" : ""].filter(Boolean).join(" ");
    return `<button type="button" class="${esc(cls)}" data-day="${esc(iso)}" aria-haspopup="dialog" aria-label="${esc(dayName(iso, dayEvents))}">
      <span class="cal-day-num">${esc(String(parse(iso).d))}</span>
      ${dayEvents.length ? monthTitles(dayEvents) : ""}
    </button>`;
  };

  const monthGrid = (cursor, events) => {
    const { y, m } = parse(cursor);
    const first = toIso(y, m, 1);
    const start = startOfWeek(first);
    const days = [];
    // As many weeks as the month needs: five most months, sometimes four or six.
    const last = addDays(addMonths(first, 1), -1);
    for (let i = 0; i < 42 && (i % 7 || addDays(start, i) <= last); i++) {
      const iso = addDays(start, i);
      const outside = parse(iso).m !== m;
      days.push(dayCell(iso, events, { outside }));
    }
    return `<div class="cal-grid cal-month" role="group" aria-label="Month">${DOW.map(d => `<div class="cal-dow">${d}</div>`).join("")}${days.join("")}</div>`;
  };

  const weekGrid = (cursor, events) => {
    const start = startOfWeek(cursor);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const iso = addDays(start, i);
      const dayEvents = events.filter(e => e.date === iso);
      days.push(`<div class="cal-week-col${iso === today() ? " today" : ""}${dayEvents.some(e => e.overdue) ? " has-overdue" : ""}">
        <button type="button" class="cal-week-head" data-day="${esc(iso)}" aria-haspopup="dialog" aria-label="${esc(dayName(iso, dayEvents))}"><span class="cal-dow">${esc(DOW[i])}</span><span class="cal-day-num">${esc(String(parse(iso).d))}</span></button>
        <div class="cal-week-items">${dayEvents.map(eventChip).join("") || `<p class="muted small">No deadlines</p>`}</div>
      </div>`);
    }
    return `<div class="cal-week" role="group" aria-label="Week">${days.join("")}</div>`;
  };

  const dayList = list => (!list.length ? `<p class="muted">Nothing is due on this day.</p>`
    : `<ul class="cal-list">${list.map(e => `<li class="${esc(chipCls(e))}"><span class="cal-legend-swatch" aria-hidden="true"></span><div><a ${linkAttrs(e)}>${esc(e.title)}</a>
        <span class="cal-item-meta">${esc([e.meta, e.note].filter(Boolean).join(" · "))}${e.done ? " · Done" : ""}</span>${e.overdue ? '<span class="cal-late">Overdue</span>' : ""}</div></li>`).join("")}</ul>`);

  // One day's items. On a wide screen the dialog sits next to the day that was pressed.
  const openDay = (iso, btn) => {
    const events = allEvents().filter(e => e.date === iso), cell = btn.getBoundingClientRect();
    A.openDialog({
      title: A.fmtLong(iso), className: "modal-sm cal-pop", body: dayList(events),
      footer: A.can("create") && A.actions && A.actions["fu-new"] ? `<button type="button" class="btn ghost sm" data-cal-add>${icon("plus")}Add follow-up</button>` : "",
      onMount: (dlg, api) => {
        if (window.innerWidth >= 720) {
          const box = dlg.getBoundingClientRect(), gap = 8, fit = (v, size, max) => Math.max(gap, Math.min(v, max - size - gap));
          const right = cell.right + gap + box.width <= window.innerWidth ? cell.right + gap : cell.left - gap - box.width;
          dlg.style.margin = "0";
          dlg.style.left = `${fit(right, box.width, window.innerWidth)}px`;
          dlg.style.top = `${fit(cell.top, box.height, window.innerHeight)}px`;
        }
        dlg.addEventListener("click", e => {
          if (e.target.closest("a")) api.close();
          if (e.target.closest("[data-cal-add]")) { api.close(); A.actions["fu-new"]("", { dataset: { due: iso } }); }
        });
      }
    });
  };

  const legendHtml = () => `<ul class="cal-legend" aria-label="Calendar legend">
      ${Object.keys(kindLabel).map(k => `<li class="cal-legend-item ${esc(kindTone[k])}"><span class="cal-legend-ico" aria-hidden="true">${icon(kindIcon[k])}</span><span class="cal-legend-swatch" aria-hidden="true"></span><span>${esc(kindLabel[k])}</span></li>`).join("")}
      <li class="cal-legend-item cal-legend-overdue"><span class="cal-legend-swatch cal-legend-overdue-swatch" aria-hidden="true"></span><span>Overdue day</span></li>
    </ul>`;

  // Within a day: proposal dues, then Q&A cutoffs, Respond-by times and follow-ups, so the short month list shows the weightiest first.
  const rank = e => Object.keys(kindLabel).indexOf(e.kind);
  const allEvents = () => buildEvents((A.db && A.db.pursuits) || [], (A.db && A.db.followups) || [], (A.db && A.db.responses) || [])
    .sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b) || (a.time || "").localeCompare(b.time || ""));

  A.views.calendar = {
    title: "Calendar",
    render(el) {
      const events = allEvents();
      const label = state.mode === "month" ? monthLabel(state.cursor) : weekLabel(state.cursor);
      el.innerHTML = `
        <div class="page-head"><div><h1>Calendar</h1><p>Every due date in one place</p></div>
          <div class="actions">
            ${legendHtml()}
            <div class="seg" role="group" aria-label="Calendar view">
              <button type="button" data-cal-mode="month" aria-pressed="${state.mode === "month"}">Month</button>
              <button type="button" data-cal-mode="week" aria-pressed="${state.mode === "week"}">Week</button>
            </div>
          </div></div>
        <div class="cal-toolbar">
          <button type="button" class="btn ghost cal-step" data-cal-nav="-1" aria-label="Previous ${esc(state.mode)}">${icon("back")}</button>
          <button type="button" class="btn ghost cal-step cal-step-next" data-cal-nav="1" aria-label="Next ${esc(state.mode)}">${icon("back")}</button>
          <h2 class="cal-range" id="cal-range" aria-live="polite">${esc(label)}</h2>
          <button type="button" class="btn ghost" data-cal-today>Today</button>
        </div>
        <div id="cal-grid">${state.mode === "month" ? monthGrid(state.cursor, events) : weekGrid(state.cursor, events)}</div>`;
      // Keep the keyboard on the control that was pressed, because each press redraws the page.
      const again = sel => { A.render(); const b = el.querySelector(sel); if (b && b.focus) b.focus(); };
      el.querySelector(".seg").addEventListener("click", e => {
        const b = e.target.closest("[data-cal-mode]");
        if (!b) return;
        state.mode = b.dataset.calMode;
        again(`[data-cal-mode="${state.mode}"]`);
      });
      el.querySelector(".cal-toolbar").addEventListener("click", e => {
        const nav = e.target.closest("[data-cal-nav]");
        if (nav) {
          const n = Number(nav.dataset.calNav);
          state.cursor = state.mode === "month" ? addMonths(state.cursor, n) : addDays(state.cursor, n * 7);
          again(`[data-cal-nav="${n}"]`);
          return;
        }
        if (e.target.closest("[data-cal-today]")) { state.cursor = today(); again("[data-cal-today]"); }
      });
      el.querySelector("#cal-grid").addEventListener("click", e => {
        const day = e.target.closest("[data-day]");
        if (day) openDay(day.dataset.day, day);
      });
    }
  };
})();
