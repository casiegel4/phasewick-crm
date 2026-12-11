// Welcome page (#/ and #/home) and the Proposals list (#/proposals).
// Home: a greeting with the person's first name and today's date, the first-run checklist on an empty site
// (first-run.js), the Today list (today.js: due follow-ups, Respond-by items and calendar dues) and quick links to
// Pipeline, Clients, Proposals and Roadmap. Built only from bootstrap data the page already has (no new API).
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

  /** Quick links shown on the welcome page; each keeps the rail's own gate (Clients only when the area is on). */
  function quickLinks() {
    const out = [["pipeline", "Pipeline", "board", "Every pursuit from first look to award."]];
    if (A.db && A.db.clientsEnabled) out.push(["clients", "Clients", "partners", "Client accounts, their pursuits and files."]);
    out.push(["proposals", "Proposals", "doc", "Pursuits being written up, soonest due first."]);
    out.push(["roadmap", "Roadmap", "roadmap", "Plans and milestones on a timeline."]);
    return out;
  }

  A.views.home = {
    title: "Home",
    render(el) {
      const today = A.TODAY && A.fmtLong ? A.fmtLong(A.TODAY) : "";
      el.innerHTML = `<section class="home-page" aria-labelledby="home-h">
        <div class="page-head home-head"><div><h1 id="home-h">${esc(greetingWord())}, ${esc(firstName())}</h1>${today ? `<p>${esc(today)}</p>` : ""}</div></div>
        <div class="home-grid">
          <div class="home-main" id="home-main"></div>
          <nav class="card home-links" aria-labelledby="home-links-h">
            <div class="card-head"><h2 id="home-links-h">Go to</h2></div>
            <ul class="home-link-list">${quickLinks().map(([id, label, ic, text]) => `<li><a class="home-link" href="#/${esc(id)}"><span class="home-link-ico" aria-hidden="true">${icon(ic)}</span><span class="home-link-text"><span class="home-link-name">${esc(label)}</span><span class="home-link-sub">${esc(text)}</span></span></a></li>`).join("")}</ul>
          </nav>
        </div>
      </section>`;
      const main = el.querySelector("#home-main");
      // A failure in either block never breaks the page.
      if (A.firstRun && typeof A.firstRun.mount === "function") { try { A.firstRun.mount(main); } catch (e) { /* page still renders */ } }
      if (A.today && typeof A.today.mount === "function") { try { A.today.mount(main); } catch (e) { /* page still renders */ } }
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
