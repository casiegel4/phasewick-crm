// Home (#/ and #/home, and the old #/dashboard links) and the Proposals list (#/proposals).
// Home is the one landing page: a greeting, one strip of numbers, the next six weeks of response deadlines side by side,
// then what needs you today (today.js), the pipeline by stage, best matches, value by fiscal year and recent activity.
// The deadlines come from the records the page already has; the rest from GET /api/dashboard. A person with an empty site
// sees the first-run checklist (first-run.js) first.
// Proposals: the open pursuits that are being written up (Capture, Proposal, Submitted), soonest due first. Each row
// opens the pursuit on its Proposal tab, where sections are written and saved.
// Loaded after client.js, today.js and first-run.js. All server and user text goes through esc().
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;

  function greetingWord() {
    const h = new Date().getHours();
    return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  }
  const firstName = () => ((A.user && A.user.name) || "").trim().split(/\s+/)[0] || "there";
  const num = n => (A.fmtNum ? A.fmtNum(Number(n) || 0) : String(Number(n) || 0));
  const money = n => (A.fmtMoney ? A.fmtMoney(Number(n) || 0) : `$${Number(n) || 0}`);

  const short = n => (A.charts && A.charts.compactMoney ? A.charts.compactMoney(Number(n) || 0) : money(n));

  // One bordered panel with a heading, an optional link and a body.
  const panel = (id, title, sub, body, link) => `<section class="iq-card home-panel" id="${esc(id)}" aria-labelledby="${esc(id)}-h">
      <div class="iq-card-head"><div><h2 class="iq-card-title" id="${esc(id)}-h">${esc(title)}</h2>${sub ? `<p class="iq-card-sub">${esc(sub)}</p>` : ""}</div>${link ? `<div class="iq-card-actions">${link}</div>` : ""}</div>
      <div class="iq-card-body flush" data-home-body>${body}</div></section>`;
  const loading = what => `<p class="iq-empty home-loading" role="status">Loading ${esc(what)}…</p>`;
  const emptyState = (title, text) => `<div class="iq-empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;

  // The numbers people check first, in one strip. Each opens the page behind it.
  function kpiStrip(d) {
    const c = d.counts || {}, open = (Array.isArray(d.pipelineByStage) ? d.pipelineByStage : []).filter(s => s.open);
    const value = open.reduce((n, s) => n + (Number(s.value) || 0), 0);
    const won = Number(c.won) || 0, lost = Number(c.lost) || 0;
    const list = [
      { href: "#/pursuits", label: "Open pursuits", value: num(c.openPursuits), hint: `${num(c.prime)} prime, ${num(c.sub)} sub` },
      { href: "#/financial", label: "Pipeline value", value: short(value), hint: `${A.valueLabel ? A.valueLabel() : "Value"} of open pursuits` },
      { href: "#/calendar", label: "Due in 30 days", value: num(c.due30), hint: `${num(c.dueThisWeek)} this week` },
      { href: "#/respond", label: "Urgent replies", value: num(c.respondUrgent), hint: `${num(c.respondOpen)} open in Respond-by`, late: Number(c.respondUrgent) > 0 },
      { href: "#/followups", label: "Overdue follow-ups", value: num(c.followupsOverdue), hint: `${num(c.followupsOpen)} open`, late: Number(c.followupsOverdue) > 0 },
      { href: "#/pursuits", label: "Win rate", value: c.winRate === null || c.winRate === undefined ? "–" : `${num(c.winRate)}%`, hint: `${num(won)} won, ${num(lost)} lost in 12 months` }
    ];
    return list.map(k => `<li><a class="${esc(`home-kpi${k.late ? " is-late" : ""}`)}" href="${esc(k.href)}"><span class="home-kpi-k">${esc(k.label)}</span><span class="home-kpi-v">${esc(k.value)}</span><span class="home-kpi-h">${esc(k.hint)}</span></a></li>`).join("");
  }

  // Response deadlines for the next six weeks, one column per week starting today. Late ones are in the Today list.
  const WEEKS = 6, PER_WEEK = 4;
  function weekBoard() {
    const responded = A.RESPONDED || [];
    const due = ((A.db && A.db.pursuits) || []).filter(p => !p.archivedAt && A.isISO && A.isISO(p.due) && (!A.isOpen || A.isOpen(p)) && !responded.includes(p.stage))
      .map(p => ({ p, n: A.daysFrom(p.due) })).filter(x => x.n >= 0 && x.n < WEEKS * 7).sort((a, b) => a.n - b.n || String(a.p.title).localeCompare(String(b.p.title)));
    if (!due.length) return emptyState("Nothing due in the next six weeks", "Pursuits with a response due date show up here.");
    const day = n => A.fmtDate(A.addDays(A.TODAY, n), { year: undefined }) || "";
    return `<ol class="home-weeks">${Array.from({ length: WEEKS }, (_, w) => {
      const list = due.filter(x => Math.floor(x.n / 7) === w);
      const items = list.slice(0, PER_WEEK).map(({ p, n }) => `<li><button type="button" class="home-week-item" data-action="open-pursuit" data-id="${esc(p.id)}"><span class="${esc(`home-week-day${n <= 7 ? " is-soon" : ""}`)}">${esc(n === 0 ? "Today" : A.fmtDate(p.due, { weekday: "short", year: undefined }))}</span><span class="home-week-name">${esc(p.title || "Untitled pursuit")}</span></button></li>`).join("");
      return `<li class="${esc(`home-week${list.length ? "" : " is-empty"}`)}"><h3 class="home-week-h">${esc(w === 0 ? "This week" : w === 1 ? "Next week" : `${day(w * 7)} to ${day(w * 7).slice(0, 3) === day(w * 7 + 6).slice(0, 3) ? day(w * 7 + 6).slice(4) : day(w * 7 + 6)}`)}<span class="home-week-n">${esc(list.length ? num(list.length) : "")}</span></h3>${
        list.length ? `<ul>${items}</ul>${list.length > PER_WEEK ? `<a class="iq-link home-week-more" href="#/calendar">${esc(num(list.length - PER_WEEK))} more</a>` : ""}` : `<p class="home-week-none">Nothing due</p>`}</li>`;
    }).join("")}</ol>`;
  }

  // Pipeline totals by stage: open stages as horizontal bars with the count and value beside each (numbers right-aligned).
  function stageTable(stages) {
    const open = stages.filter(s => s.open);
    if (!open.some(s => s.count)) return emptyState("No open pursuits", "Add a pursuit to see the pipeline by stage.");
    const max = Math.max(1, ...open.map(s => Number(s.count) || 0));
    const pct = n => (n > 0 ? Math.max(4, Math.round((n / max) * 100)) : 0);
    const total = open.reduce((n, s) => n + (Number(s.count) || 0), 0), value = open.reduce((n, s) => n + (Number(s.value) || 0), 0);
    return `<div class="iq-table-wrap"><table class="iq-table home-stage-table"><caption class="sr-only">Open pursuits and value by stage</caption>
      <thead><tr><th scope="col">Stage</th><th scope="col"><span class="sr-only">Share of open pursuits</span></th><th scope="col" class="num">Pursuits</th><th scope="col" class="num">Value</th></tr></thead>
      <tbody>${open.map(s => `<tr><th scope="row">${esc(s.stage)}</th><td class="home-bar-cell"><div class="iq-meter" aria-hidden="true"><span style="width:${esc(pct(Number(s.count) || 0))}%"></span></div></td><td class="num">${esc(num(s.count))}</td><td class="num">${esc(money(s.value))}</td></tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row">Total</th><td></td><td class="num">${esc(num(total))}</td><td class="num">${esc(money(value))}</td></tr></tfoot></table></div>`;
  }
  // The open pursuits that fit best, by match score.
  function bestList(rows) {
    if (!rows.length) return emptyState("No open pursuits to score", "Add a pursuit to see match scores.");
    return `<ul class="iq-list">${rows.slice(0, 5).map(p => `<li><div class="grow"><button type="button" class="iq-cell-title" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title || "Untitled pursuit")}</button><span class="iq-cell-sub">${esc([p.agency, p.stage].filter(Boolean).join(" · "))}</span></div><span class="home-score">${esc(p.score && p.score.total != null ? p.score.total : "–")}<span class="sr-only"> out of 100</span></span></li>`).join("")}</ul>`;
  }
  // Open value by federal fiscal year, one bar per year with the amount beside it.
  function fyBars(buckets) {
    if (!buckets.length) return emptyState("No fiscal-year data yet", "Add pursuits with due or award dates and values to see this.");
    const max = Math.max(1, ...buckets.map(b => Number(b.tcv) || 0));
    return `<ul class="home-fy">${buckets.slice(0, 5).map(b => `<li><span class="home-fy-k">${esc(b.label)}</span><span class="iq-meter" aria-hidden="true"><span style="width:${esc(Math.max(2, Math.round(((Number(b.tcv) || 0) / max) * 100)))}%"></span></span><span class="home-fy-v">${esc(short(b.tcv))}</span></li>`).join("")}</ul>`;
  }
  function activityList(acts) {
    if (!acts.length) return emptyState("No recent activity", "Changes you and your team make show up here.");
    return `<ol class="iq-feed">${acts.slice(0, 6).map(r => `<li><span class="iq-feed-dot" aria-hidden="true"></span><div class="grow"><span class="iq-feed-text">${esc(r.summary)}</span>
      <span class="iq-cell-sub">${esc(r.user_email || (r.user_id === null ? "Automatic" : "unknown"))} · ${esc((A.fmtDate && A.fmtDate(String(r.at || "").slice(0, 10))) || String(r.at || ""))}</span></div></li>`).join("")}</ol>`;
  }

  // Fills the panels once GET /api/dashboard answers; a failure leaves a calm note in each.
  const FROM_SERVER = ["home-stages", "home-best", "home-fy", "home-act"];
  async function loadPanels(el) {
    const fill = (id, html) => { const b = el.querySelector(`#${id} [data-home-body]`); if (b) b.innerHTML = html; };
    if (typeof A.api !== "function") return;
    let d;
    try { d = await A.api("GET", "/api/dashboard"); } catch (err) {
      const msg = emptyState("This could not load", "Reload the page to try again.");
      FROM_SERVER.forEach(id => fill(id, msg));
      const k = el.querySelector("#home-kpis");
      if (k) k.remove();
      return;
    }
    if (!el.isConnected || (typeof A.route === "function" && A.route() !== "home")) return;
    const kpis = el.querySelector("#home-kpis");
    if (kpis) kpis.innerHTML = kpiStrip(d);
    fill("home-stages", stageTable(Array.isArray(d.pipelineByStage) ? d.pipelineByStage : []));
    fill("home-best", bestList(Array.isArray(d.bestMatches) ? d.bestMatches : []));
    fill("home-fy", fyBars(Array.isArray(d.tcvByFy) ? d.tcvByFy : []));
    fill("home-act", activityList(d.recentActivity && Array.isArray(d.recentActivity.items) ? d.recentActivity.items : []));
    const sub = el.querySelector("#home-act .iq-card-sub");
    if (sub) sub.textContent = d.recentActivity && d.recentActivity.scope === "team" ? "whole team" : "your changes";
  }

  A.views.home = {
    title: "Home",
    render(el) {
      const today = A.TODAY && A.fmtLong ? A.fmtLong(A.TODAY) : "";
      el.innerHTML = `<section class="home-page" aria-labelledby="home-h">
        <div class="page-head home-head"><div><h1 id="home-h">${esc(greetingWord())}, ${esc(firstName())}</h1>${today ? `<p class="home-date">${esc(today)}</p>` : ""}</div></div>
        <ul class="home-kpis" id="home-kpis" aria-label="Key numbers">${`<li aria-hidden="true"><span class="home-kpi">&nbsp;</span></li>`.repeat(6)}</ul>
        ${panel("home-due", "Next six weeks", "responses due", weekBoard(), `<a class="iq-link" href="#/calendar">Calendar</a>`)}
        <div class="home-grid">
          <div class="home-main" id="home-main"></div>
          <div class="home-col">
            ${panel("home-stages", "Pipeline by stage", "open pursuits", loading("pipeline totals"), `<a class="iq-link" href="#/pursuits">All pursuits</a>`)}
            ${panel("home-fy", "Value by fiscal year", "open pursuits, by expected award", loading("fiscal years"), `<a class="iq-link" href="#/financial">Financials</a>`)}
          </div>
          <div class="home-side">
            ${panel("home-best", "Best matches", "by match score", loading("best matches"), "")}
            ${panel("home-act", "Recent activity", "", loading("recent activity"), typeof A.can === "function" && A.can("viewActivity") ? `<a class="iq-link" href="#/activity">Activity log</a>` : "")}
          </div>
        </div>
      </section>`;
      const main = el.querySelector("#home-main");
      // A failure in either block never breaks the page.
      if (A.firstRun && typeof A.firstRun.mount === "function") { try { A.firstRun.mount(main); } catch (e) { /* page still renders */ } }
      if (A.today && typeof A.today.mount === "function") { try { A.today.mount(main); } catch (e) { /* page still renders */ } }
      return loadPanels(el);
    }
  };

  const PROPOSAL_STAGES = ["Capture", "Proposal", "Submitted"];
  /** Open pursuits in a writing stage, soonest due first (no due date last, then by title). */
  function proposalPursuits() {
    const list = ((A.db && A.db.pursuits) || []).filter(p => !p.archivedAt && PROPOSAL_STAGES.includes(p.stage));
    return list.sort((a, b) => (a.due || "9999-99-99").localeCompare(b.due || "9999-99-99") || String(a.title || "").localeCompare(String(b.title || "")));
  }
  A.proposalPursuits = proposalPursuits;

  A.views.proposals = {
    title: "Proposals",
    render(el) {
      const list = proposalPursuits();
      const ui = A.ui || {};
      const stage = s => (ui.stageDot ? ui.stageDot(s) : esc(s));
      const due = p => (ui.dueCell ? ui.dueCell(p) : esc(p.due || ""));
      const value = p => (p.valuation && !p.valuation.placeholder ? esc(money(p.valuation.value)) : `<span class="muted">Not valued</span>`);
      const body = list.length
        ? `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Pursuits in Capture, Proposal or Submitted, soonest due first. Select a title to open its Proposal tab.</caption>
            <thead><tr><th scope="col">Pursuit</th><th scope="col" class="hide-sm">Agency</th><th scope="col">Stage</th><th scope="col">Due</th><th scope="col" class="num">Value</th><th scope="col" class="hide-sm">Owner</th></tr></thead>
            <tbody>${list.map(p => `<tr><td><button type="button" class="title-btn" data-action="open-proposal" data-id="${esc(p.id)}">${esc(p.title || "Untitled pursuit")}</button></td><td class="hide-sm" data-label="Agency">${esc(p.agency || "")}</td><td data-label="Stage">${stage(p.stage)}</td><td data-label="Due">${due(p)}</td><td class="num" data-label="Value">${value(p)}</td><td class="hide-sm" data-label="Owner">${esc(p.owner && A.member ? A.member(p.owner).name : "")}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card">${ui.empty ? ui.empty("doc", "No proposals in progress", "Pursuits show here once they reach Capture, Proposal or Submitted.", `<a class="btn ghost" href="#/pursuits">Open pursuits</a>`) : "<p>No proposals in progress.</p>"}</div>`;
      el.innerHTML = `<div class="page-head"><div><h1>Proposals</h1><p>${esc(num(list.length))} being written, soonest due first</p></div></div>${body}`;
    }
  };
  // Opens a pursuit on its Proposal tab (the shared click handler in client.js runs A.actions by data-action).
  if (A.actions) A.actions["open-proposal"] = id => {
    if (typeof A.setRecordTab === "function") A.setRecordTab("pursuit", id, "proposal");
    location.hash = `#/pursuit/${encodeURIComponent(id)}`;
  };
})();
