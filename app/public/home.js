// Home dashboard (#/ and #/home) and the Proposals list (#/proposals).
// Home: a greeting with the person's first name and today's date, the first-run checklist on an empty site
// (first-run.js), the Today list (today.js: due follow-ups, Respond-by items and calendar dues), then three panels read
// from GET /api/dashboard (the same data the Dashboard uses): pipeline totals by stage, upcoming response deadlines and
// recent activity. A small Go to list links Pipeline, Clients, Proposals and Roadmap.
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

  /** Quick links shown on the home page; each keeps the rail's own gate (Clients only when the area is on). */
  function quickLinks() {
    const out = [["pipeline", "Pipeline", "board", "Every pursuit from first look to award."]];
    if (A.db && A.db.clientsEnabled) out.push(["clients", "Clients", "partners", "Client accounts, their pursuits and files."]);
    out.push(["proposals", "Proposals", "doc", "Pursuits being written up, soonest due first."]);
    out.push(["roadmap", "Roadmap", "roadmap", "Plans and milestones on a timeline."]);
    return out;
  }

  // One bordered panel with a heading, an optional link and a body.
  const panel = (id, title, sub, body, link) => `<section class="iq-card home-panel" id="${esc(id)}" aria-labelledby="${esc(id)}-h">
      <div class="iq-card-head"><div><h2 class="iq-card-title" id="${esc(id)}-h">${esc(title)}</h2>${sub ? `<p class="iq-card-sub">${esc(sub)}</p>` : ""}</div>${link ? `<div class="iq-card-actions">${link}</div>` : ""}</div>
      <div class="iq-card-body flush" data-home-body>${body}</div></section>`;
  const loading = what => `<p class="iq-empty home-loading" role="status">Loading ${esc(what)}…</p>`;
  const emptyState = (title, text) => `<div class="iq-empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;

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
  function dueText(iso) {
    if (!A.isISO || !A.isISO(iso)) return "No date";
    const n = A.daysFrom(iso);
    return n < 0 ? `${A.plural(-n, "day")} late` : n === 0 ? "Today" : n === 1 ? "Tomorrow" : n < 7 ? `In ${n} days` : (A.fmtDate(iso) || iso);
  }
  function deadlineTable(rows) {
    if (!rows.length) return emptyState("No deadlines in the next 30 days", "Pursuits with a response due date show up here.");
    return `<div class="iq-table-wrap"><table class="iq-table home-due-table"><caption class="sr-only">Response deadlines in the next 30 days, soonest first</caption>
      <thead><tr><th scope="col">Pursuit</th><th scope="col">Stage</th><th scope="col" class="num">Due</th></tr></thead>
      <tbody>${rows.slice(0, 6).map(p => `<tr><td><button type="button" class="iq-cell-title" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title || "Untitled pursuit")}</button><span class="iq-cell-sub">${esc(p.agency || "")}</span></td>
        <td><span class="iq-pill brand">${esc(p.stage || "")}</span></td><td class="num"><span title="${esc(A.fmtLong && A.isISO && A.isISO(p.due) ? A.fmtLong(p.due) : "")}">${esc(dueText(p.due))}</span></td></tr>`).join("")}</tbody></table></div>`;
  }
  function activityList(acts) {
    if (!acts.length) return emptyState("No recent activity", "Changes you and your team make show up here.");
    return `<ol class="iq-feed">${acts.slice(0, 6).map(r => `<li><span class="iq-feed-dot" aria-hidden="true"></span><div class="grow"><span class="iq-feed-text">${esc(r.summary)}</span>
      <span class="iq-cell-sub">${esc(r.user_email || (r.user_id === null ? "Automatic" : "unknown"))} · ${esc((A.fmtDate && A.fmtDate(String(r.at || "").slice(0, 10))) || String(r.at || ""))}</span></div></li>`).join("")}</ol>`;
  }

  // Fills the three dashboard panels once GET /api/dashboard answers; a failure leaves a calm note in each.
  async function loadPanels(el) {
    const fill = (id, html) => { const b = el.querySelector(`#${id} [data-home-body]`); if (b) b.innerHTML = html; };
    if (typeof A.api !== "function") return;
    let d;
    try { d = await A.api("GET", "/api/dashboard"); } catch (err) {
      const msg = emptyState("This could not load", "Reload the page to try again.");
      ["home-stages", "home-due", "home-act"].forEach(id => fill(id, msg));
      return;
    }
    if (!el.isConnected || (typeof A.route === "function" && A.route() !== "home")) return;
    fill("home-stages", stageTable(Array.isArray(d.pipelineByStage) ? d.pipelineByStage : []));
    fill("home-due", deadlineTable(Array.isArray(d.upcoming) ? d.upcoming : []));
    fill("home-act", activityList(d.recentActivity && Array.isArray(d.recentActivity.items) ? d.recentActivity.items : []));
    const sub = el.querySelector("#home-act .iq-card-sub");
    if (sub) sub.textContent = d.recentActivity && d.recentActivity.scope === "team" ? "whole team" : "your changes";
  }

  A.views.home = {
    title: "Home",
    render(el) {
      const today = A.TODAY && A.fmtLong ? A.fmtLong(A.TODAY) : "";
      const canCreate = typeof A.can === "function" && A.can("create");
      el.innerHTML = `<section class="home-page" aria-labelledby="home-h">
        <div class="page-head home-head"><div>${today ? `<p class="home-date">${esc(today)}</p>` : ""}<h1 id="home-h">${esc(greetingWord())}, ${esc(firstName())}</h1><p>Here is what is due, where the pipeline stands and what changed.</p></div>
          ${canCreate ? `<div class="actions"><a class="btn ghost" href="#/pipeline">${icon("board")}Open pipeline</a><button type="button" class="btn cta" data-action="new-pursuit">${icon("plus")}New pursuit</button></div>` : ""}</div>
        <div class="home-grid">
          <div class="home-col">
            <div class="home-main" id="home-main"></div>
            ${panel("home-due", "Upcoming deadlines", "responses due in the next 30 days", loading("deadlines"), `<a class="iq-link" href="#/pursuits">All pursuits</a>`)}
            ${panel("home-act", "Recent activity", "", loading("recent activity"), typeof A.can === "function" && A.can("viewActivity") ? `<a class="iq-link" href="#/activity">Activity log</a>` : "")}
          </div>
          <div class="home-side">
            ${panel("home-stages", "Pipeline by stage", "open pursuits", loading("pipeline totals"), `<a class="iq-link" href="#/pipeline">Pipeline</a>`)}
            <nav class="iq-card home-links" aria-labelledby="home-links-h">
              <div class="iq-card-head"><h2 class="iq-card-title" id="home-links-h">Go to</h2></div>
              <ul class="home-link-list">${quickLinks().map(([id, label, ic, text]) => `<li><a class="home-link" href="#/${esc(id)}"><span class="home-link-ico" aria-hidden="true">${icon(ic)}</span><span class="home-link-text"><span class="home-link-name">${esc(label)}</span><span class="home-link-sub">${esc(text)}</span></span></a></li>`).join("")}</ul>
            </nav>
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
      const badge = s => (ui.stageBadge ? ui.stageBadge(s) : `<span class="badge">${esc(s)}</span>`);
      const due = d => (ui.when ? ui.when(d) : esc(d || ""));
      const body = list.length
        ? `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Pursuits in Capture, Proposal or Submitted, soonest due first. Select a title to open its Proposal tab.</caption>
            <thead><tr><th scope="col">Pursuit</th><th scope="col" class="hide-sm">Agency</th><th scope="col">Stage</th><th scope="col">Due</th></tr></thead>
            <tbody>${list.map(p => `<tr><td><button type="button" class="title-btn" data-action="open-proposal" data-id="${esc(p.id)}">${esc(p.title || "Untitled pursuit")}</button></td><td class="hide-sm">${esc(p.agency || "")}</td><td>${badge(p.stage)}</td><td>${due(p.due)}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card">${ui.empty ? ui.empty("doc", "No proposals in progress", "Pursuits show here once they reach Capture, Proposal or Submitted.", `<a class="btn ghost" href="#/pipeline">Open the pipeline</a>`) : "<p>No proposals in progress.</p>"}</div>`;
      el.innerHTML = `<div class="page-head"><div><h1>Proposals</h1><p>Pursuits being written up. Each proposal is written on the pursuit's Proposal tab.</p></div></div>${body}`;
    }
  };
  // Opens a pursuit on its Proposal tab (the shared click handler in client.js runs A.actions by data-action).
  if (A.actions) A.actions["open-proposal"] = id => {
    if (typeof A.setRecordTab === "function") A.setRecordTab("pursuit", id, "proposal");
    location.hash = `#/pursuit/${encodeURIComponent(id)}`;
  };
})();
