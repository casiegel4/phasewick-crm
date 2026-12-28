// Visual capability roadmap view (#/roadmap): timeline (one row per item, grouped by platform, COCOM or status, a bar from
// start to end) and board mode (columns per COCOM). Supports Company roadmap vs My roadmap, COCOM & platform filters.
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

  const st = { scope: "company", items: [], canEditCompany: false, canEditMine: false, loaded: false };
  // Kept apart from st, so Clear filters resets only these.
  const flt = { cocom: "", platform: "", status: "" };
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
      : { pursuitId: "", platform: "", cocom: flt.cocom || "INDOPACOM", startDate: A.TODAY, endDate: A.addDays(A.TODAY, 180), status: "Planned", notes: "" };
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

  // The server filters by COCOM and platform; status is filtered here.
  const shown = () => (flt.status ? st.items.filter(i => i.status === flt.status) : st.items);
  const filtered = () => !!(flt.cocom || flt.platform || flt.status);

  // How the timeline is grouped: platform (default), COCOM or status. Saved per browser.
  const GROUPS = { __proto__: null, platform: "Platform", cocom: "COCOM", status: "Status" };
  const groupMode = () => (GROUPS[A.prefs.rmGroup] ? A.prefs.rmGroup : "platform");
  const startMs = it => (A.isISO(it.startDate) ? A.utc(it.startDate) : A.utc(A.TODAY));
  const endMs = it => (A.isISO(it.endDate) ? A.utc(it.endDate) : startMs(it) + 30 * 864e5);
  // What an item is called: its linked pursuit, or its platform when nothing is linked.
  const itemName = it => (it.pursuitId ? it.pursuitTitle || "Linked pursuit" : it.platform);

  function renderTimeline(items, editable) {
    if (!items.length) {
      return `<div class="card">${A.ui.empty("roadmap", "No roadmap items yet",
        filtered() ? "Try clearing a filter to see more items." : "Add a capability milestone to map platforms across COCOMs.",
        editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "")}</div>`;
    }
    const todayMs = A.utc(A.TODAY), range = rangeMode(), by = groupMode();
    // "From today" starts the window 45 days back so current work fills the width; bars that began earlier are cut at
    // the left edge and marked. "All dates" starts at the earliest start date so older work shows in full.
    const recentMin = todayMs - 45 * 864e5;
    const minMs = range === "all" ? Math.min(recentMin, Math.min(...items.map(startMs)) - 15 * 864e5) : recentMin;
    const maxMs = Math.max(todayMs + 180 * 864e5, ...items.map(endMs)) + 15 * 864e5;
    const scale = A.charts.timeScale(minMs, maxMs);

    const order = by === "cocom" ? COCOMS : by === "status" ? STATUSES : null;
    const names = order ? order.filter(n => items.some(i => i[by] === n)) : A.unique(items.map(i => i.platform));
    const groups = names.map(name => {
      const rows = items.filter(i => i[by] === name).sort((a, b) => startMs(a) - startMs(b) || endMs(a) - endMs(b) || itemName(a).localeCompare(itemName(b)));
      return { name, note: A.plural(rows.length, "item"), rows: rows.map(it => row(it, by, scale, minMs, editable)) };
    });

    const srTable = `<table class="sr-only"><caption>Capability roadmap items</caption><thead><tr><th scope="col">COCOM</th><th scope="col">Platform</th><th scope="col">Pursuit</th><th scope="col">Dates</th><th scope="col">Status</th></tr></thead><tbody>` +
      items.map(i => `<tr><td>${esc(i.cocom)}</td><td>${esc(i.platform)}</td><td>${esc(i.pursuitTitle || "None")}</td><td>${esc(`${i.startDate} to ${i.endDate}`)}</td><td>${esc(i.status)}</td></tr>`).join("") +
      `</tbody></table>`;
    const key = `<ul class="rm-key">${STATUSES.filter(n => items.some(i => i.status === n)).map(n => `<li><span class="${esc(`rm-sw rm-${STATUS_TONE[n] || "neutral"}`)}" aria-hidden="true"></span>${esc(n)}</li>`).join("")}${groups.some(g => g.rows.some(r => r.trackHtml.includes("rm-award"))) ? `<li><span class="rm-sw rm-sw-award" aria-hidden="true"></span>Expected award</li>` : ""}<li><span class="rm-sw rm-sw-today" aria-hidden="true"></span>Today</li></ul>`;
    return `<div class="${esc(`card rm-timeline-card rm-by-${by}`)}">${A.charts.timeline({ scale, todayMs, label: "Item", meta: "Status", caption: `Roadmap timeline by ${GROUPS[by]}`, groups })}${srTable}</div>${key}`;
  }

  // One item: its name, what the grouping doesn't already say, its status, and a bar with its dates.
  function row(it, by, scale, minMs, editable) {
    const tone = STATUS_TONE[it.status] || "neutral", s = startMs(it), e = endMs(it), clipped = s < minMs;
    const left = scale.pct(s), width = Math.max(0.8, Math.min(100 - left, scale.pct(e) - left));
    const dates = A.charts.monthRange(s, e);
    const name = itemName(it);
    const more = [by !== "platform" && name !== it.platform ? it.platform : "", by !== "cocom" && it.cocom !== "Other" ? it.cocom : ""].filter(Boolean).join(" · ");
    const tip = `${it.platform}${it.pursuitTitle ? ` · ${it.pursuitTitle}` : ""} · ${it.cocom} · ${it.status} · ${A.fmtDate(it.startDate) || it.startDate} to ${A.fmtDate(it.endDate) || it.endDate}${clipped ? " · starts before this view" : ""}`;
    // The dates go inside the bar when they fit, otherwise right after it, or before it at the right edge.
    const where = width >= 14 ? "in" : left + width <= 84 ? "after" : "before";
    const pos = where === "in" ? "" : ` style="${esc(where === "after" ? `left:${left + width}%` : `right:${100 - left}%`)}"`;
    const nameHtml = it.pursuitId
      ? `<a class="gt-link" href="${esc(`#/pursuit/${encodeURIComponent(it.pursuitId)}`)}" title="${esc(name)}">${esc(name)}</a>`
      : `<span class="gt-link is-plain" title="${esc(name)}">${esc(name)}</span>`;
    const acts = editable ? `<span class="gt-acts"><button type="button" class="icon-btn sm bare" data-rm-action="edit" data-id="${esc(it.id)}" aria-label="${esc(`Edit ${name}`)}" title="Edit">${icon("edit")}</button><button type="button" class="icon-btn sm bare" data-rm-action="delete" data-id="${esc(it.id)}" aria-label="${esc(`Delete ${name}`)}" title="Delete">${icon("trash")}</button></span>` : "";
    // The linked pursuit's expected award date, when it is inside the window.
    const pursuit = it.pursuitId && A.get ? A.get("pursuit", it.pursuitId) : null, award = pursuit && A.isISO(pursuit.awardDate) ? A.utc(pursuit.awardDate) : NaN;
    const mark = award >= scale.minMs && award <= scale.maxMs ? `<span class="rm-award" style="left:${esc(scale.pct(award))}%" title="${esc(`Expected award ${A.fmtDate(pursuit.awardDate) || pursuit.awardDate}`)}"></span>` : "";
    const lbl = `<span class="${esc(`gt-date is-${where}`)}"${pos}>${esc(dates)}</span>`;
    return {
      labelHtml: `<span class="gt-text">${nameHtml}${more ? `<span class="gt-sub">${esc(more)}</span>` : ""}<span class="gt-when">${esc(dates)}</span></span>${acts}`,
      metaHtml: `<span class="stage-dot rm-${esc(tone)}">${esc(it.status)}</span>`,
      trackHtml: `<span class="${esc(`gt-bar rm-${tone}${clipped ? " is-clipped" : ""}`)}" style="${esc(`left:${left}%;width:${width}%`)}" title="${esc(tip)}">${where === "in" ? lbl : ""}</span>${where === "in" ? "" : lbl}${mark}`
    };
  }

  function renderBoard(items, editable) {
    if (!items.length) {
      return `<div class="card">${A.ui.empty("roadmap", "No roadmap items yet",
        filtered() ? "Try clearing a filter to see more items." : "Add a capability milestone to see it on the COCOM board.",
        editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "")}</div>`;
    }
    const cols = flt.cocom ? [flt.cocom] : COCOMS.filter(c => items.some(i => i.cocom === c));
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
      const seg = (label, attr, now, list) => `<div class="seg" role="group" aria-label="${esc(label)}">${list.map(([k, text, ic]) => `<button type="button" data-rm-${attr}="${esc(k)}" aria-pressed="${esc(String(now === k))}">${ic ? icon(ic) : ""}${esc(text)}</button>`).join("")}</div>`;
      el.innerHTML = `
        <div class="page-head"><div><h1>Roadmap</h1><p>Platforms and pursuits across the combatant commands (COCOMs)</p></div>
          <div class="actions rm-head">${seg("Roadmap layout", "mode", mode, [["timeline", "Timeline", "clock"], ["board", "Board", "board"]].concat(flowEnabled() ? [["flow", "Flow", "roadmap"]] : []))}<span class="rm-head-acts" id="rm-head-acts"></span></div></div>
        ${A.ui.readOnlyNote()}
        <div class="toolbar rm-tools">
          ${seg("Roadmap scope", "scope", st.scope, [["company", "Company"], ["mine", "Mine"]])}
          <div class="search-in">${icon("search")}<input type="search" data-filter="platform" aria-label="Filter by platform" placeholder="Filter by platform" value="${esc(flt.platform)}"></div>
          ${A.ui.filterChip("cocom", "COCOM", COCOMS, flt.cocom, "All COCOMs")}
          ${A.ui.filterChip("status", "Status", STATUSES, flt.status, "All")}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="rm-time-tools" data-rm-time${mode === "timeline" ? "" : " hidden"}><label class="fchip"><span class="fchip-lbl">Group by</span><select data-rm-group aria-label="Group the timeline by">${Object.keys(GROUPS).map(k => `<option value="${esc(k)}"${k === groupMode() ? " selected" : ""}>${esc(GROUPS[k])}</option>`).join("")}</select></label>
          ${seg("Timeline dates", "range", rangeMode(), [["recent", "From today"], ["all", "All dates"]])}</span>
          <span class="result-count" id="rm-count" aria-live="polite"></span>
        </div>
        <div id="rm-results"><div class="card"><p class="muted">Loading…</p></div></div>`;

      const toolbar = $(".toolbar", el);
      A.ui.bindFilters(toolbar, flt, () => this.load(el));
      A.ui.bindChips(toolbar);
      toolbar.querySelector("[data-rm-group]").addEventListener("change", e => { A.prefs.rmGroup = e.target.value; A.savePrefs(); this.draw(el); });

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
          $$("[data-rm-range]", el).forEach(b => b.setAttribute("aria-pressed", String(b.dataset.rmRange === rangeMode())));
          this.draw(el);
          return;
        }
        const md = e.target.closest("[data-rm-mode]");
        if (md) {
          A.prefs.rmMode = md.dataset.rmMode === "board" ? "board" : md.dataset.rmMode === "flow" ? "flow" : "timeline";
          A.savePrefs();
          const activeMode = resolveMode();
          $$("[data-rm-mode]", el).forEach(b => b.setAttribute("aria-pressed", String(b.dataset.rmMode === activeMode)));
          $("[data-rm-time]", el).hidden = activeMode !== "timeline";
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
      });

      await this.load(el);
    },
    async load(el) {
      const box = $("#rm-results", el);
      if (!box) return;
      const qs = new URLSearchParams({ scope: st.scope });
      if (flt.cocom) qs.set("cocom", flt.cocom);
      if (flt.platform) qs.set("platform", flt.platform);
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
      const editable = canWriteCurrent(), items = shown();
      if (acts) acts.innerHTML = editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "";
      if (count) count.textContent = A.plural(items.length, "item");
      const mode = resolveMode();
      if (mode === "flow") {
        if (!items.length) {
          box.innerHTML = `<div class="card">${A.ui.empty("roadmap", "No roadmap items yet",
            filtered() ? "Try clearing a filter to see more items." : "Add a capability milestone to see the flow across platforms and COCOMs.",
            editable ? `<button type="button" class="btn" data-rm-action="new">${icon("plus")}Add roadmap item</button>` : "")}</div>`;
        } else {
          box.innerHTML = A.roadmapFlow.renderFlow(items, { editable, statusTone: STATUS_TONE, cocomOrder: COCOMS });
          flowDestroy = A.roadmapFlow.mountFlow(box, { editable, statusTone: STATUS_TONE, cocomOrder: COCOMS });
        }
      } else {
        box.innerHTML = mode === "board" ? renderBoard(items, editable) : renderTimeline(items, editable);
      }
    }
  };
})();
