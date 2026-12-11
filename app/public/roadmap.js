// Visual capability roadmap view (#/roadmap): timeline (rows grouped by COCOM then platform, bars from start to end,
// today marker) and board mode (columns per COCOM). Supports Company roadmap vs My roadmap, COCOM & platform filters.
// Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, $, $$, icon } = A;

  const COCOMS = ["AFRICOM", "CENTCOM", "CYBERCOM", "EUCOM", "INDOPACOM", "NORTHCOM", "SOCOM", "SOUTHCOM", "SPACECOM", "STRATCOM", "TRANSCOM", "Other"];
  const STATUSES = ["Planned", "In Progress", "Fielded", "On Hold", "Completed"];
  // "done" gives Completed its own look (soft green with a green edge) so it no longer matches Fielded.
  const STATUS_TONE = { __proto__: null, Planned: "info", "In Progress": "warn", Fielded: "ok", "On Hold": "neutral", Completed: "done" };
  // Tags only know the shared tones, so Completed reads as a plain neutral tag there.
  const tagTone = s => (STATUS_TONE[s] === "done" ? "neutral" : STATUS_TONE[s] || "neutral");

  const st = { scope: "company", cocom: "", platform: "", items: [], canEditCompany: false, canEditMine: false, loaded: false };
  let flowDestroy = null;
  const destroyFlow = () => { if (flowDestroy) { try { flowDestroy(); } catch (e) { /* ignore */ } flowDestroy = null; } };
  // Flow is iqsig-only (A.db.roadmapFlow from ROADMAP_FLOW_ENABLED). Timeline stays the default;
  // "flow" falls back to timeline if the flag is off or the flow module failed to load.
  const flowEnabled = () => !!(A.db && A.db.roadmapFlow);
  const resolveMode = () => {
    const raw = A.prefs.rmMode;
    if (raw === "board") return "board";
    if (raw === "flow") return (flowEnabled() && A.roadmapFlow) ? "flow" : "timeline";
    return "timeline";
  };

  const canWriteCurrent = () => (st.scope === "mine" ? st.canEditMine : st.canEditCompany);
  const pursuitOpts = () => (A.db && A.db.pursuits ? A.db.pursuits : [])
    .slice().sort((a, b) => a.title.localeCompare(b.title))
    .map(p => ({ value: p.id, label: p.title, sub: p.agency }));

  const platformSuggestions = () => A.unique(st.items.map(i => i.platform));

  function openRoadmapForm(rec, opts = {}) {
    const isEdit = !!rec;
    const scope = isEdit ? rec.scope : opts.scope || st.scope;
    const vals = isEdit
      ? Object.assign({}, rec)
      : { pursuitId: "", platform: "", cocom: st.cocom || "INDOPACOM", startDate: A.TODAY, endDate: A.addDays(A.TODAY, 180), status: "Planned", notes: "" };
    A.formDialog({
      title: isEdit ? "Edit roadmap item" : `New ${scope === "mine" ? "personal " : "company "}roadmap item`,
      submitLabel: isEdit ? "Save changes" : "Add item",
      values: vals,
      fields: [
        { name: "pursuitId", label: "Linked pursuit", type: "select", options: pursuitOpts, empty: "None (capability only)", full: true },
        { name: "platform", label: "Platform / capability", required: true, max: 120, list: platformSuggestions, placeholder: "e.g. Platform name" },
        { name: "cocom", label: "COCOM", type: "select", required: true, options: COCOMS },
        { name: "startDate", label: "Start date", type: "date", required: true },
        { name: "endDate", label: "End date", type: "date", required: true },
        { name: "status", label: "Status", type: "select", options: STATUSES },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true }
      ],
      validate: x => (x.startDate && x.endDate && x.endDate < x.startDate ? { endDate: "End date must be on or after the start date." } : {}),
      onSubmit: async x => {
        try {
          const payload = isEdit ? x : Object.assign({ scope }, x);
          if (isEdit) await A.api("PUT", `/api/roadmap/${encodeURIComponent(rec.id)}`, payload);
          else await A.api("POST", "/api/roadmap", payload);
          A.ui.closeTopDialog();
          const msg = isEdit ? `Saved ${x.platform}` : `Added ${x.platform} to roadmap`;
          A.toast(msg); A.announce(msg);
          A.render();
        } catch (err) {
          A.toast(A.ui.errorText(err));
        }
        return false;
      }
    });
  }

  // Create menu > New roadmap item (FOR-28 G5), from any page. Same server gates as the Roadmap page: the company
  // roadmap needs editRoadmap; anyone who can create records can add to their personal roadmap.
  if (A.actions) A.actions["roadmap-new-item"] = () => {
    if (A.can("editRoadmap")) openRoadmapForm(null, { scope: "company" });
    else if (A.can("create")) openRoadmapForm(null, { scope: "mine" });
  };

  function deleteRoadmapItem(id) {
    const rec = st.items.find(i => i.id === id);
    if (!rec) return;
    A.confirm({
      title: "Delete roadmap item?",
      message: `Delete <strong>${esc(rec.platform)}</strong> (${esc(rec.cocom)}) from the ${rec.scope === "mine" ? "personal" : "company"} roadmap?`,
      // G11: the item leaves the roadmap at once; the DELETE waits for the Undo toast to time out or be dismissed.
      onConfirm: () => A.undoableDelete({
        kind: "roadmap", id, url: `/api/roadmap/${encodeURIComponent(id)}`,
        message: `Roadmap item "${rec.platform}" deleted`, restoredMessage: `Roadmap item "${rec.platform}" restored`,
        hide: () => { st.items = st.items.filter(i => i.id !== id); redraw(); },
        restore: () => A.render(),
        after: () => A.render(),
        onError: err => A.toast(A.ui.errorText(err))
      })
    });
  }
  const redraw = () => { const el = document.getElementById("view"); if (el && el.querySelector("#rm-results")) A.views.roadmap.draw(el); };

  // Timeline date window: "recent" (45 days back from today, the default) or "all" (from the earliest start date).
  const rangeMode = () => (A.prefs.rmRange === "all" ? "all" : "recent");

  const RM_LANE_H = 42; // one bar (36px min) plus the gap between stacked bars

  function renderTimeline(items, editable) {
    if (!items.length) {
      return `<div class="card">${A.ui.empty("roadmap", "No roadmap items yet",
        st.cocom || st.platform ? "Try clearing a filter to see more items." : "Add a capability milestone to map platforms across COCOMs.",
        editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "")}</div>`;
    }
    const todayMs = A.utc(A.TODAY);
    const ends = items.map(i => (A.isISO(i.endDate) ? A.utc(i.endDate) : todayMs + 90 * 864e5));
    const starts = items.map(i => (A.isISO(i.startDate) ? A.utc(i.startDate) : todayMs));
    const padMs = 15 * 864e5;
    // "From today" starts the window 45 days back so current work fills the width; bars that began earlier are cut at
    // the left edge and marked. "All dates" starts at the earliest start date so older work shows in full.
    const range = rangeMode();
    const recentMin = todayMs - 45 * 864e5;
    const minMs = range === "all" ? Math.min(recentMin, Math.min(...starts) - padMs) : recentMin;
    const before = items.filter((_, i) => starts[i] < minMs).length;
    const maxMs = Math.max(todayMs + 180 * 864e5, ...ends) + padMs;
    const spanMs = Math.max(30 * 864e5, maxMs - minMs);
    const pct = ms => Math.max(0, Math.min(100, Math.round(((ms - minMs) / spanMs) * 1000) / 10));

    // Build quarter/month ticks across the span.
    const tickCount = 6;
    const ticks = Array.from({ length: tickCount }, (_, i) => {
      const ms = minMs + (spanMs * i) / (tickCount - 1);
      const iso = new Date(ms).toISOString().slice(0, 10);
      return { left: pct(ms), label: A.fmtDate(iso, { year: "numeric" }) || iso };
    });
    const todayLeft = pct(todayMs);

    // Group rows by COCOM, then platform.
    const groups = [];
    for (const c of COCOMS) {
      const cItems = items.filter(i => i.cocom === c);
      if (!cItems.length) continue;
      const platNames = Array.from(new Set(cItems.map(i => i.platform))).sort((a, b) => a.localeCompare(b));
      groups.push({ cocom: c, platforms: platNames.map(p => ({ platform: p, items: cItems.filter(i => i.platform === p) })) });
    }

    const rowsHtml = groups.map(g => {
      const head = `<div class="rm-group-head" role="rowgroup"><span class="rm-cocom-lbl">${esc(g.cocom)}</span><span class="small muted">${esc(A.plural(g.platforms.reduce((n, p) => n + p.items.length, 0), "item"))}</span></div>`;
      const plats = g.platforms.map(pl => {
        // Several items on one platform used to sit on top of each other at the same height. Give each bar the
        // first lane (row inside the track) where it doesn't overlap a bar already placed, by drawn position.
        const placed = pl.items.map(it => {
          const sMs = A.isISO(it.startDate) ? A.utc(it.startDate) : todayMs;
          const eMs = A.isISO(it.endDate) ? A.utc(it.endDate) : sMs + 30 * 864e5;
          const left = pct(sMs);
          const width = Math.max(2.5, Math.min(100 - left, pct(eMs) - left));
          return { it, left, width, clipped: sMs < minMs };
        }).sort((a, b) => a.left - b.left || b.width - a.width);
        const laneEnds = [];
        for (const b of placed) {
          let lane = laneEnds.findIndex(end => end <= b.left + 0.01);
          if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
          laneEnds[lane] = b.left + b.width + 0.6;
          b.lane = lane;
        }
        const lanes = Math.max(1, laneEnds.length);
        const bars = placed.map(({ it, left, width, lane, clipped }) => {
          const tone = STATUS_TONE[it.status] || "neutral";
          const dateRange = `${A.fmtDate(it.startDate) || it.startDate} – ${A.fmtDate(it.endDate) || it.endDate}`;
          const tip = `${it.platform}${it.pursuitTitle ? ` · ${it.pursuitTitle}` : ""} · ${it.status} · ${dateRange}${clipped ? " · starts before this view" : ""}`;
          // Bar shows the platform; linked pursuit is a second line so rows (platform) and bars stay clear.
          const pursuitLine = it.pursuitId
            ? `<span class="rm-bar-pursuit"><a class="rm-bar-link" href="${esc(`#/pursuit/${encodeURIComponent(it.pursuitId)}`)}">${esc(it.pursuitTitle || "Linked pursuit")}</a></span>`
            : `<span class="rm-bar-pursuit muted">No linked pursuit</span>`;
          return `<div class="rm-bar rm-tone-${esc(tone)}${clipped ? " is-clipped" : ""}" style="${esc(`left:${left}%;width:${width}%;top:${4 + lane * RM_LANE_H}px`)}" title="${esc(tip)}" tabindex="0" role="group" aria-label="${esc(tip)}">` +
            `<span class="rm-bar-lbl"><span class="rm-bar-platform">${esc(it.platform)}</span>${pursuitLine}</span>` +
            `${editable ? `<span class="rm-bar-acts"><button type="button" class="icon-btn sm bare" data-rm-action="edit" data-id="${esc(it.id)}" aria-label="${esc(`Edit ${it.platform}`)}" title="Edit">${icon("edit")}</button><button type="button" class="icon-btn sm bare" data-rm-action="delete" data-id="${esc(it.id)}" aria-label="${esc(`Delete ${it.platform}`)}" title="Delete">${icon("trash")}</button></span>` : ""}` +
            `</div>`;
        }).join("");
        return `<div class="rm-row"><div class="rm-plat"><span class="rm-plat-k">Platform</span><span class="rm-plat-v">${esc(pl.platform)}</span></div><div class="rm-track" style="${esc(`min-height:${lanes * RM_LANE_H - 2}px`)}"><div class="rm-today" style="${esc(`left:${todayLeft}%`)}" aria-hidden="true"></div>${bars}</div></div>`;
      }).join("");
      return `<section class="rm-group" aria-label="${esc(g.cocom)}">${head}${plats}</section>`;
    }).join("");

    const srTable = `<table class="sr-only"><caption>Capability roadmap items</caption><thead><tr><th scope="col">COCOM</th><th scope="col">Platform</th><th scope="col">Pursuit</th><th scope="col">Dates</th><th scope="col">Status</th></tr></thead><tbody>` +
      items.map(i => `<tr><td>${esc(i.cocom)}</td><td>${esc(i.platform)}</td><td>${esc(i.pursuitTitle || "None")}</td><td>${esc(`${i.startDate} to ${i.endDate}`)}</td><td>${esc(i.status)}</td></tr>`).join("") +
      `</tbody></table>`;

    const legend = `<p class="rm-legend" role="note"><span class="rm-legend-item"><strong>Rows</strong> are platforms</span><span class="rm-legend-item"><strong>Bars</strong> show that platform timeline (linked pursuit on the bar)</span></p>`;
    const rangeSeg = `<div class="rm-range"><div class="seg seg-sm" role="group" aria-label="Timeline dates">` +
      [["recent", "From today"], ["all", "All dates"]].map(([k, lbl]) => `<button type="button" data-rm-range="${esc(k)}" aria-pressed="${esc(String(range === k))}">${lbl}</button>`).join("") +
      `</div>${range === "recent" && before ? `<span class="small muted">${esc(`${A.plural(before, "item")} started earlier and ${before === 1 ? "is" : "are"} cut at the left edge`)}</span>` : ""}</div>`;
    // Today sits on its own row under the date ticks so it never covers an axis label.
    return `<div class="card rm-timeline-card"><div class="rm-timeline-scroll">${rangeSeg}${legend}<div class="rm-axis"><div class="rm-axis-lbl">COCOM / Platform</div><div class="rm-axis-track">${ticks.map(t => `<span class="rm-tick" style="${esc(`left:${t.left}%`)}">${esc(t.label)}</span>`).join("")}</div></div><div class="rm-today-row" aria-hidden="true"><div class="rm-axis-lbl"></div><div class="rm-axis-track"><span class="rm-today-lbl" style="${esc(`left:${todayLeft}%`)}">Today</span></div></div>${rowsHtml}</div>${srTable}</div>`;
  }

  function renderBoard(items, editable) {
    if (!items.length) {
      return `<div class="card">${A.ui.empty("roadmap", "No roadmap items yet",
        st.cocom || st.platform ? "Try clearing a filter to see more items." : "Add a capability milestone to see it on the COCOM board.",
        editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "")}</div>`;
    }
    const cols = st.cocom ? [st.cocom] : COCOMS.filter(c => items.some(i => i.cocom === c));
    return `<div class="rm-board">${cols.map(c => {
      const cards = items.filter(i => i.cocom === c);
      return `<section class="col rm-col" aria-label="${esc(`${c}, ${A.plural(cards.length, "item")}`)}">` +
        `<header class="col-head"><div class="col-title"><h2>${esc(c)}</h2><span class="n">${esc(A.fmtNum(cards.length))}</span></div></header>` +
        `<div class="col-body">${cards.map(it => `<article class="bcard rm-card">` +
          `<div class="rm-card-top"><strong>${esc(it.platform)}</strong>${A.ui.tag(it.status, { tone: tagTone(it.status) })}</div>` +
          `${it.pursuitId ? `<div class="rm-card-pursuit"><a class="rec-link" href="${esc(`#/pursuit/${encodeURIComponent(it.pursuitId)}`)}">${esc(it.pursuitTitle || "Linked pursuit")}</a></div>` : `<div class="small muted">No linked pursuit</div>`}` +
          `<div class="small muted rm-card-dates">${icon("calendar")}<span>${esc(`${A.fmtDate(it.startDate) || it.startDate} – ${A.fmtDate(it.endDate) || it.endDate}`)}</span></div>` +
          `${it.notes ? `<p class="small rm-card-notes">${esc(it.notes)}</p>` : ""}` +
          `${editable ? `<div class="rm-card-foot"><button type="button" class="btn ghost sm" data-rm-action="edit" data-id="${esc(it.id)}">${icon("edit")}Edit</button><button type="button" class="btn ghost sm" data-rm-action="delete" data-id="${esc(it.id)}">${icon("trash")}Delete</button></div>` : ""}` +
          `</article>`).join("") || `<div class="col-empty">No items</div>`}</div></section>`;
    }).join("")}</div>`;
  }

  A.views.roadmap = {
    title: "Roadmap",
    async render(el) {
      const mode = resolveMode();
      el.innerHTML = `
        <div class="page-head"><div><h1>Capability Roadmap</h1><p>Track platforms and linked pursuits across combatant commands (COCOMs).</p></div>
          <div class="actions" id="rm-head-acts"></div></div>
        ${A.ui.readOnlyNote()}
        <div class="rm-bar">
          <div class="seg" role="group" aria-label="Roadmap scope">
            <button type="button" data-rm-scope="company" aria-pressed="${st.scope === "company"}">Company roadmap</button>
            <button type="button" data-rm-scope="mine" aria-pressed="${st.scope === "mine"}">My roadmap</button>
          </div>
          <div class="seg" role="group" aria-label="Roadmap layout">
            <button type="button" data-rm-mode="timeline" aria-pressed="${mode === "timeline"}">${icon("clock")}Timeline</button>
            <button type="button" data-rm-mode="board" aria-pressed="${mode === "board"}">${icon("board")}Board</button>
            ${flowEnabled() ? `<button type="button" data-rm-mode="flow" aria-pressed="${mode === "flow"}">${icon("roadmap")}Flow</button>` : ""}
          </div>
        </div>
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="platform" aria-label="Filter by platform" placeholder="Filter by platform (e.g. Platform name)" value="${esc(st.platform)}"></div>
          ${A.ui.filterChip("cocom", "COCOM", COCOMS, st.cocom, "All COCOMs")}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="rm-count" aria-live="polite"></span>
        </div>
        <div id="rm-results"><div class="card"><p class="muted">Loading…</p></div></div>`;

      const toolbar = $(".toolbar", el);
      A.ui.bindFilters(toolbar, st, () => this.load(el), { cocom: "", platform: "" });
      A.ui.bindChips(toolbar);

      el.addEventListener("click", e => {
        const sc = e.target.closest("[data-rm-scope]");
        if (sc) {
          st.scope = sc.dataset.rmScope === "mine" ? "mine" : "company";
          $$("[data-rm-scope]", el).forEach(b => b.setAttribute("aria-pressed", String(b.dataset.rmScope === st.scope)));
          this.load(el);
          return;
        }
        const rg = e.target.closest("[data-rm-range]");
        if (rg) {
          A.prefs.rmRange = rg.dataset.rmRange === "all" ? "all" : "recent";
          A.savePrefs();
          this.draw(el);
          return;
        }
        const md = e.target.closest("[data-rm-mode]");
        if (md) {
          A.prefs.rmMode = md.dataset.rmMode === "board" ? "board" : md.dataset.rmMode === "flow" ? "flow" : "timeline";
          A.savePrefs();
          const activeMode = resolveMode();
          $$("[data-rm-mode]", el).forEach(b => b.setAttribute("aria-pressed", String(b.dataset.rmMode === activeMode)));
          this.draw(el);
          return;
        }
        const act = e.target.closest("[data-rm-action]");
        if (act) {
          const kind = act.dataset.rmAction;
          if (kind === "new") openRoadmapForm(null);
          else if (kind === "edit") {
            const rec = st.items.find(i => i.id === act.dataset.id);
            if (rec) openRoadmapForm(rec);
          } else if (kind === "delete") deleteRoadmapItem(act.dataset.id);
          return;
        }
        // Touch / click selects a timeline bar so edit/delete stay reachable when icons are hover-only.
        const bar = e.target.closest(".rm-track .rm-bar");
        if (bar) {
          const on = !bar.classList.contains("is-selected");
          $$(".rm-track .rm-bar.is-selected", el).forEach(b => b.classList.remove("is-selected"));
          if (on) bar.classList.add("is-selected");
        }
      });
      el.addEventListener("keydown", e => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const bar = e.target.closest(".rm-track .rm-bar");
        if (!bar || e.target.closest("[data-rm-action]")) return;
        e.preventDefault();
        const on = !bar.classList.contains("is-selected");
        $$(".rm-track .rm-bar.is-selected", el).forEach(b => b.classList.remove("is-selected"));
        if (on) bar.classList.add("is-selected");
      });

      await this.load(el);
    },
    async load(el) {
      const box = $("#rm-results", el);
      if (!box) return;
      const qs = new URLSearchParams({ scope: st.scope });
      if (st.cocom) qs.set("cocom", st.cocom);
      if (st.platform) qs.set("platform", st.platform);
      let data;
      try { data = await A.api("GET", `/api/roadmap?${qs.toString()}`); }
      catch (err) { if (box.isConnected) box.innerHTML = A.ui.errorCard(err.message); return; }
      if (!box.isConnected) return;
      st.items = (Array.isArray(data.items) ? data.items : []).filter(i => !A.isPendingDelete("roadmap", i.id));
      st.canEditCompany = !!data.canEditCompany;
      st.canEditMine = !!data.canEditMine;
      st.loaded = true;
      this.draw(el);
    },
    draw(el) {
      const box = $("#rm-results", el), acts = $("#rm-head-acts", el), count = $("#rm-count", el);
      if (!box || !box.isConnected) return;
      destroyFlow();
      const editable = canWriteCurrent();
      if (acts) acts.innerHTML = editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "";
      if (count) count.textContent = A.plural(st.items.length, "item");
      const mode = resolveMode();
      if (mode === "flow") {
        if (!st.items.length) {
          box.innerHTML = `<div class="card">${A.ui.empty("roadmap", "No roadmap items yet",
            st.cocom || st.platform ? "Try clearing a filter to see more items." : "Add a capability milestone to see the flow across platforms and COCOMs.",
            editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "")}</div>`;
        } else {
          box.innerHTML = A.roadmapFlow.renderFlow(st.items, { editable, statusTone: STATUS_TONE, cocomOrder: COCOMS });
          flowDestroy = A.roadmapFlow.mountFlow(box, { editable, statusTone: STATUS_TONE, cocomOrder: COCOMS });
        }
      } else {
        box.innerHTML = mode === "board" ? renderBoard(st.items, editable) : renderTimeline(st.items, editable);
      }
    }
  };
})();
