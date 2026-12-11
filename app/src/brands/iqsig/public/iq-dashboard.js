/* IQ Sig Dashboard (IQ Sig layer). IQ Sig's own implementation of the Dashboard view: it replaces the shared view in
   App.views when the iqsig build loads it (after client.js), so the shared Dashboard code stays untouched.

   Layout: a hero band (greeting, what needs attention today, main actions), a strip of KPI cards with weekly column
   trends, then a two-column board: pipeline by stage, upcoming deadlines and best matches on the left; respond next,
   follow-ups, win rate and value by fiscal year on the right; recent activity across the bottom. Same data as the
   shared view (GET /api/dashboard plus the bootstrap cache) and the same actions (data-action handlers that client.js
   and respond.js already register), so nothing new is sent to the server. Charts are hand-written SVG with the numbers
   in text beside them, so nothing is chart-only. */
(function () {
  "use strict";
  const A = window.App;
  if (!A || !A.views) return;
  const esc = A.esc;
  const icon = name => (A.icon ? A.icon(name) : "");
  const num = n => A.fmtNum(Number(n) || 0);
  const money = n => A.fmtMoney(Number(n) || 0);
  const valueLabel = () => (A.valueLabel ? A.valueLabel() : "Value");

  // ---------- small parts ----------
  const card = (id, title, sub, body, opts = {}) => `<section class="iq-card${opts.cls ? " " + esc(opts.cls) : ""}" aria-labelledby="${esc(id)}-h" id="${esc(id)}">
      <div class="iq-card-head"><div><h2 class="iq-card-title" id="${esc(id)}-h">${esc(title)}</h2>${sub ? `<p class="iq-card-sub">${esc(sub)}</p>` : ""}</div>${opts.actions ? `<div class="iq-card-actions">${opts.actions}</div>` : ""}</div>
      <div class="iq-card-body${opts.flush ? " flush" : ""}">${body}</div>${opts.foot ? `<div class="iq-card-foot">${opts.foot}</div>` : ""}</section>`;
  const emptyState = (title, text) => `<div class="iq-empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;
  const pill = (text, tone) => `<span class="iq-pill${tone ? " " + esc(tone) : ""}">${esc(text)}</span>`;
  const daysUntil = iso => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) return null;
    return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(A.TODAY + "T00:00:00Z")) / 864e5);
  };
  const duePill = iso => {
    const d = daysUntil(iso);
    if (d === null) return pill("No date");
    if (d < 0) return pill(`${A.plural(-d, "day")} late`, "bad");
    if (d === 0) return pill("Today", "warn");
    if (d <= 7) return pill(`In ${A.plural(d, "day")}`, "warn");
    return pill(A.fmtDate(iso) || iso);
  };
  const STAGE_TONE = { Won: "ok", Lost: "bad", "No bid": "", Submitted: "info" };
  const stagePill = s => pill(s, STAGE_TONE[s] !== undefined ? STAGE_TONE[s] : "brand");

  // Weekly trend as small columns, oldest first; the newest week is orange. The numbers are in the label.
  const columns = (values, label) => {
    const v = (values || []).map(n => Math.max(0, Number(n) || 0));
    if (v.length < 2) return "";
    const W = 112, H = 30, gap = 3, bw = (W - gap * (v.length - 1)) / v.length, max = Math.max(1, ...v);
    const text = `${label}: ${v.map(num).join(", ")}`;
    const bars = v.map((n, i) => {
      const h = Math.max(2, Math.round((n / max) * H));
      const x = Math.round(i * (bw + gap) * 10) / 10;
      return `<rect class="${i === v.length - 1 ? "bar-hi" : "bar-3"}" x="${esc(x)}" y="${esc(H - h)}" width="${esc(Math.round(bw * 10) / 10)}" height="${esc(h)}" rx="2"/>`;
    }).join("");
    return `<svg class="iq-chart iq-kpi-chart" viewBox="${esc(`0 0 ${W} ${H}`)}" width="${esc(W)}" height="${esc(H)}" role="img" aria-label="${esc(text)}"><title>${esc(text)}</title>${bars}</svg>`;
  };
  const trendOf = (tr, key, what, word) => {
    const values = tr && Array.isArray(tr[key]) ? tr[key] : null;
    if (!values) return null;
    const sum = values.reduce((a, b) => a + (Number(b) || 0), 0);
    return { values, label: `${what} per week, last ${values.length} weeks, oldest first`, caption: `${num(sum)} ${word} in ${values.length} weeks` };
  };
  const kpi = k => {
    const chart = k.trend ? columns(k.trend.values, k.trend.label) : "";
    const inner = `<div class="iq-kpi-top"><span class="iq-kpi-icon" aria-hidden="true">${icon(k.icon)}</span><span class="iq-kpi-label">${esc(k.label)}</span>${k.warn ? `<span class="iq-kpi-flag">${pill("Needs attention", "warn")}</span>` : ""}</div>
      <div class="iq-kpi-value">${esc(k.value)}</div>
      <div class="iq-kpi-foot"><span class="iq-kpi-hint">${esc(k.hint)}</span>${chart ? `<span class="iq-kpi-trend">${chart}<span class="iq-kpi-cap">${esc(k.trend.caption)}</span></span>` : ""}</div>`;
    return k.href ? `<a class="iq-kpi${k.warn ? " is-warn" : ""}" href="${esc(k.href)}">${inner}</a>` : `<div class="iq-kpi${k.warn ? " is-warn" : ""}">${inner}</div>`;
  };

  // Pipeline by stage: one row per stage, count meter and value meter on their own scales, closed stages muted.
  const pipeline = stages => {
    const maxC = Math.max(1, ...stages.map(s => s.count)), maxV = Math.max(1, ...stages.map(s => s.value));
    const pct = (n, m) => (n > 0 ? Math.max(3, Math.round((n / m) * 1000) / 10) : 0);
    const row = s => `<tr class="${s.open ? "" : "is-closed"}"><th scope="row">${esc(s.stage)}</th>
      <td><div class="iq-meter" aria-hidden="true"><span style="width:${esc(pct(s.count, maxC))}%"></span></div></td><td class="num">${esc(num(s.count))}</td>
      <td><div class="iq-meter alt" aria-hidden="true"><span style="width:${esc(pct(s.value, maxV))}%"></span></div></td><td class="num">${esc(money(s.value))}${s.placeholders ? `<span class="iq-cell-sub">+ ${esc(num(s.placeholders))} at $1 placeholder</span>` : ""}</td></tr>`;
    const open = stages.filter(s => s.open), closed = stages.filter(s => !s.open);
    return `<div class="iq-table-wrap"><table class="iq-table iq-stage-table"><caption class="sr-only">Pursuits and value by stage</caption>
      <thead><tr><th scope="col">Stage</th><th scope="col"><span class="sr-only">Pursuits bar</span></th><th scope="col" class="num">Pursuits</th><th scope="col"><span class="sr-only">Value bar</span></th><th scope="col" class="num">Value</th></tr></thead>
      <tbody>${open.map(row).join("")}${closed.length ? `<tr class="iq-group-row"><th scope="rowgroup" colspan="5">Closed</th></tr>${closed.map(row).join("")}` : ""}</tbody></table></div>`;
  };

  // Win rate donut: won share of decided pursuits in the last 12 months.
  const donut = (won, lost) => {
    const total = won + lost, R = 34, C = 2 * Math.PI * R, share = total ? won / total : 0;
    const text = total ? `${num(won)} won, ${num(lost)} lost in the last 12 months` : "No pursuits decided in the last 12 months";
    return `<svg class="iq-chart iq-donut" viewBox="0 0 88 88" width="88" height="88" role="img" aria-label="${esc(text)}"><title>${esc(text)}</title>
      <circle class="iq-donut-track" cx="44" cy="44" r="${R}"/>
      ${total ? `<circle class="iq-donut-val" cx="44" cy="44" r="${R}" stroke-dasharray="${esc(`${Math.round(C * share * 10) / 10} ${Math.round(C * 10) / 10}`)}" transform="rotate(-90 44 44)"/>` : ""}</svg>`;
  };

  // Value by fiscal year: paired columns (value and target dollars) with the amounts listed under the chart.
  const fyChart = buckets => {
    const W = 320, H = 120, pad = 18, n = buckets.length, slot = (W - 8) / n, bw = Math.min(16, slot / 3);
    const max = Math.max(1, ...buckets.flatMap(b => [Number(b.tcv) || 0, Number(b.targetDollars) || 0]));
    const h = v => Math.max(v > 0 ? 2 : 0, Math.round(((Number(v) || 0) / max) * (H - pad)));
    const cols = buckets.map((b, i) => {
      const x = 4 + i * slot + slot / 2;
      return `<rect class="bar-1" x="${esc(Math.round((x - bw - 1) * 10) / 10)}" y="${esc(H - pad - h(b.tcv))}" width="${esc(bw)}" height="${esc(h(b.tcv))}" rx="2"/>` +
        `<rect class="bar-3" x="${esc(Math.round((x + 1) * 10) / 10)}" y="${esc(H - pad - h(b.targetDollars))}" width="${esc(bw)}" height="${esc(h(b.targetDollars))}" rx="2"/>` +
        `<text class="lbl" x="${esc(Math.round(x * 10) / 10)}" y="${esc(H - 4)}" text-anchor="middle">${esc(b.label)}</text>`;
    }).join("");
    const text = buckets.map(b => `${b.label}: ${money(b.tcv)} ${valueLabel()}, ${money(b.targetDollars)} target`).join("; ");
    return `<svg class="iq-chart" viewBox="${esc(`0 0 ${W} ${H}`)}" role="img" aria-label="${esc(text)}"><title>${esc(text)}</title><line class="axis" x1="0" x2="${esc(W)}" y1="${esc(H - pad + 0.5)}" y2="${esc(H - pad + 0.5)}"/>${cols}</svg>
      <ul class="iq-legend"><li><span class="sw"></span>${esc(valueLabel())}</li><li><span class="sw s2"></span>Target $</li></ul>`;
  };

  // ---------- view ----------
  const skeleton = () => `<div class="iq-dash" aria-busy="true"><p class="sr-only" role="status">Loading the dashboard…</p>
    <div class="iq-hero iq-skel" aria-hidden="true"></div><div class="iq-kpis" aria-hidden="true">${'<div class="iq-kpi iq-skel"></div>'.repeat(4)}</div></div>`;

  A.views.dashboard = {
    title: "Dashboard",
    async render(el) {
      if (!el.querySelector(".iq-dash")) el.innerHTML = skeleton();
      let d;
      try { d = await A.api("GET", "/api/dashboard"); } catch (err) {
        el.innerHTML = `<div class="iq-dash">${card("iq-d-err", "Something went wrong", "", emptyState("The dashboard could not load.", String(err && err.message || "")), { actions: `<button type="button" class="iq-btn sm" data-action="retry">Try again</button>` })}</div>`;
        return;
      }
      if (A.route() !== "dashboard") return;
      const c = d.counts || {};
      const firstName = String((A.user && A.user.name) || "").split(" ")[0];
      const h = new Date().getHours();
      const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
      const tr = d.trends || null;

      // Hero: what needs attention today, as one line of pills.
      const attention = [
        c.respondUrgent ? pill(`${A.plural(c.respondUrgent, "response")} due within 24 hours`, "warn") : "",
        c.followupsOverdue ? pill(`${A.plural(c.followupsOverdue, "follow-up")} overdue`, "bad") : "",
        c.dueThisWeek ? pill(`${A.plural(c.dueThisWeek, "deadline")} this week`, "brand") : ""
      ].filter(Boolean);
      const hero = `<section class="iq-hero" aria-labelledby="iq-hero-h">
        <div class="iq-hero-text"><p class="iq-eyebrow">${esc(A.fmtLong(A.TODAY))}</p><h1 id="iq-hero-h">${esc(greet)}${firstName ? `, ${esc(firstName)}` : ""}</h1>
          <p class="iq-hero-sub">${attention.length ? "Needs your attention today:" : "Nothing urgent today."} ${A.demoMode() ? "Numbers are computed from the sample records." : ""}</p>
          ${attention.length ? `<div class="iq-hero-pills">${attention.join("")}</div>` : ""}</div>
        ${A.can("create") ? `<div class="iq-hero-actions"><a class="iq-btn secondary" href="#/respond">${icon("timer")}Respond-by queue</a><button type="button" class="iq-btn" data-action="new-pursuit">${icon("plus")}New pursuit</button></div>` : ""}
      </section>`;

      const kpis = [
        { href: "#/pipeline", icon: "board", label: "Open pursuits", value: num(c.openPursuits), hint: `${num(c.prime)} prime · ${num(c.sub)} sub`, trend: trendOf(tr, "pursuitsCreated", "Pursuits created", "new") },
        { href: "#/pipeline", icon: "clock", label: "Due in 30 days", value: num(c.due30), hint: `${num(c.dueThisWeek)} this week` },
        { href: "#/respond", icon: "timer", label: "Respond-by urgent", value: num(c.respondUrgent), hint: `${A.plural(c.respondOpen, "open item")}`, warn: !!c.respondUrgent, trend: trendOf(tr, "responsesSent", "Responses sent", "sent") },
        { href: "#/followups", icon: "checkCircle", label: "Overdue follow-ups", value: num(c.followupsOverdue), hint: `${num(c.followupsOpen)} open`, warn: !!c.followupsOverdue, trend: trendOf(tr, "followupsDone", "Follow-ups completed", "completed") }
      ];

      // Pipeline
      const stages = Array.isArray(d.pipelineByStage) ? d.pipelineByStage : [];
      const openStages = stages.filter(s => s.open);
      const openCount = openStages.reduce((n, s) => n + s.count, 0), openValue = openStages.reduce((n, s) => n + s.value, 0);
      const pipelineCard = card("iq-d-stages", "Pipeline by stage", `${A.plural(openCount, "open pursuit")} · ${money(openValue)} valued`,
        stages.some(s => s.count) ? pipeline(stages) : emptyState("No pursuits yet", "Add a pursuit to see the pipeline by stage."),
        { flush: stages.some(s => s.count), actions: `<a class="iq-link" href="#/financial">Financial</a>`, foot: stages.some(s => s.count) ? "Prime efforts count total contract value; sub efforts count our work share. $1 placeholders are counted, not added." : "" });

      // Upcoming deadlines and best matches as tables
      const pursuitTable = (rows, caption, last) => `<div class="iq-table-wrap"><table class="iq-table"><caption class="sr-only">${esc(caption)}</caption>
        <thead><tr><th scope="col">Pursuit</th><th scope="col">Stage</th><th scope="col">Role</th><th scope="col" class="num">${esc(last)}</th></tr></thead>
        <tbody>${rows.map(p => `<tr><td><button type="button" class="iq-cell-title" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button><span class="iq-cell-sub">${esc(p.agency || "")}</span></td>
          <td>${stagePill(p.stage)}</td><td class="muted">${esc(p.role || "")}</td>
          <td class="num">${last === "Match" ? pill(String(p.score && p.score.total != null ? p.score.total : "–"), "brand") : duePill(p.due)}</td></tr>`).join("")}</tbody></table></div>`;
      const upcoming = Array.isArray(d.upcoming) ? d.upcoming : [];
      const upcomingCard = card("iq-d-due", "Upcoming response deadlines", "next 30 days",
        upcoming.length ? pursuitTable(upcoming, "Upcoming response deadlines", "Due") : emptyState("No deadlines in the next 30 days", "New pursuits with due dates show up here."),
        { flush: !!upcoming.length, actions: `<a class="iq-link" href="#/pipeline">Pipeline</a>` });
      const best = Array.isArray(d.bestMatches) ? d.bestMatches : [];
      const bestCard = card("iq-d-best", "Best matches", A.demoMode() ? "top 5 open, sample scoring model" : "top 5 open, by match score",
        best.length ? pursuitTable(best, "Best matches", "Match") : emptyState("No open pursuits to score", "Add a pursuit to see match scores."),
        { flush: !!best.length, foot: `A guide only. It is not advice and does not predict an award. <button type="button" class="link-btn small" data-action="edit-profile">Match-score profile</button>` });

      // Respond next (same items and draft action as the shared card)
      const rb = (Array.isArray(d.respondNext) ? d.respondNext : []).map(x => A.get("response", x.id) || x);
      const respondCard = card("iq-d-rb", "Respond next", "soonest due, whole team",
        rb.length ? `<ul class="iq-list">${rb.map(r => `<li><div class="grow"><button type="button" class="iq-cell-title" data-action="rb-draft" data-id="${esc(r.id)}">${esc(r.title)}<span class="sr-only">, open draft reply</span></button>
          <span class="iq-cell-sub">${esc([r.kind, r.org, r.owner ? A.member(r.owner).name : "", r.status].filter(Boolean).join(" · "))}</span></div>${duePill(String(r.due || "").slice(0, 10))}</li>`).join("")}</ul>`
          : emptyState("Nothing waiting for a response", "New RFIs, notices and partner requests show up here."),
        { flush: !!rb.length, actions: `<a class="iq-link" href="#/respond">Queue</a>` });

      // Follow-ups due: Mine (default) or Team, remembered per person in this browser (same key as the shared view).
      const fuMine = d.followupsDueMine || null;
      const fuKey = `bd-dash-fu-scope:${A.user && A.user.id}`;
      let fuScope = "team";
      if (fuMine) { try { fuScope = localStorage.getItem(fuKey) === "team" ? "team" : "mine"; } catch (e) { fuScope = "mine"; } }
      const fuData = () => (fuScope === "mine" && fuMine ? fuMine : d.followupsDue || { total: 0, items: [] });
      const fuBody = () => {
        const data = fuData(), list = (data.items || []).map(f => A.get("followup", f.id) || f);
        if (!list.length) return emptyState("You're all caught up", fuScope === "mine" ? "None of your follow-ups are overdue or due in the next week." : "Nothing overdue or due in the next week.");
        return `<ul class="iq-list">${list.map(f => {
          const owned = !!A.user && f.ownerUser != null && f.ownerUser === A.user.id;
          const can = A.can("edit", owned ? { createdBy: A.user.id } : f);
          const who = f.ownerName || (f.owner ? A.member(f.owner).name : "");
          return `<li><button type="button" class="iq-check" data-action="toggle-followup" data-id="${esc(f.id)}" aria-pressed="${esc(String(!!f.done))}" aria-label="Mark done: ${esc(f.text)}"${can ? "" : ' disabled title="Read-only for your role"'}>${icon("check")}</button>
            <div class="grow"><span class="iq-cell-title iq-static">${esc(f.text)}</span><span class="iq-cell-sub">${esc([f.type, who].filter(Boolean).join(" · "))}</span></div>${duePill(f.due)}</li>`;
        }).join("")}</ul>${data.total > list.length ? `<p class="iq-more">+ ${esc(num(data.total - list.length))} more</p>` : ""}`;
      };
      const fuSeg = fuMine ? `<div class="seg seg-sm" role="group" aria-label="Whose follow-ups">${[["mine", "Mine"], ["team", "Team"]].map(([k, l]) => `<button type="button" data-iq-fu="${esc(k)}" aria-pressed="${esc(String(fuScope === k))}">${esc(l)}</button>`).join("")}</div>` : "";
      const fuCard = card("iq-d-fu", "Follow-ups due", "overdue and next 7 days", `<div data-iq-fu-body>${fuBody()}</div>`, { flush: true, actions: fuSeg });

      // Win rate
      const won = Number(c.won) || 0, lost = Number(c.lost) || 0;
      const winCard = card("iq-d-win", "Win rate", "last 12 months",
        `<div class="iq-win">${donut(won, lost)}<div><div class="iq-win-value">${c.winRate === null || c.winRate === undefined ? "–" : esc(num(c.winRate)) + "%"}</div>
          <div class="iq-win-meta">${pill(`${num(won)} won`, "ok")} ${pill(`${num(lost)} lost`, "bad")}</div></div></div>`);

      const fy = Array.isArray(d.tcvByFy) ? d.tcvByFy : null;
      const fyCard = !fy ? "" : card("iq-d-fy", `${valueLabel()} by fiscal year`, "open pursuits, US Federal FY (Oct–Sep)",
        fy.length ? fyChart(fy) : emptyState("No fiscal-year data yet", `Add pursuits with due dates and values to see ${valueLabel()} by fiscal year.`));

      // Recent activity
      const acts = (d.recentActivity && Array.isArray(d.recentActivity.items) ? d.recentActivity.items : []).slice(0, 8);
      const actCard = card("iq-d-act", "Recent activity", d.recentActivity && d.recentActivity.scope === "team" ? "whole team" : "your changes",
        acts.length ? `<ol class="iq-feed">${acts.map(r => `<li><span class="iq-feed-dot" aria-hidden="true"></span><div class="grow"><span class="iq-feed-text">${esc(r.summary)}</span>
          <span class="iq-cell-sub">${esc(r.user_email || (r.user_id === null ? "Automatic" : "unknown"))} · ${esc(A.fmtDate(String(r.at || "").slice(0, 10)) || String(r.at || ""))}</span></div></li>`).join("")}</ol>`
          : emptyState("No recent activity", "Changes you make will show up here."),
        { flush: !!acts.length, foot: A.can("viewActivity") ? `<a class="iq-link" href="#/activity">Activity log</a>` : "" });

      el.innerHTML = `<div class="iq-dash">
        ${hero}
        <div class="iq-kpis">${kpis.map(kpi).join("")}</div>
        <div class="iq-board">
          <div class="iq-col-main">${pipelineCard}${upcomingCard}${bestCard}</div>
          <div class="iq-col-side">${respondCard}${fuCard}${winCard}${fyCard}</div>
        </div>
        ${actCard}
      </div>`;

      const fuEl = el.querySelector("#iq-d-fu");
      if (fuEl) fuEl.querySelectorAll("[data-iq-fu]").forEach(b => b.addEventListener("click", () => {
        fuScope = b.getAttribute("data-iq-fu") === "team" ? "team" : "mine";
        try { localStorage.setItem(fuKey, fuScope); } catch (e) { /* private mode: not remembered */ }
        fuEl.querySelectorAll("[data-iq-fu]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        const body = fuEl.querySelector("[data-iq-fu-body]");
        if (body) body.innerHTML = fuBody();
      }));
      // Dashboard as the home page (Chat Home off): the shared first-run checklist still mounts under the hero.
      if (!(A.db && A.db.chatHome) && A.firstRun) {
        const heroEl = el.querySelector(".iq-hero");
        try { A.firstRun.mount(el.querySelector(".iq-dash"), heroEl ? heroEl.nextElementSibling : null); } catch (e) { /* dashboard still renders */ }
      }
    }
  };

  // If the router already drew the shared Dashboard before this script ran, draw the IQ Sig one in its place.
  if (typeof A.route === "function" && A.route() === "dashboard" && typeof A.render === "function" && document.querySelector("#view .kpi-strip")) A.render();
})();
