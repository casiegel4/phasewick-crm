// Saved views (formerly "saved searches") and watchlists for Pipeline, Partners, Contacts, Follow-ups and Respond-by.
// Personal prefs; Viewers may manage their own.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;

  const ENTITY_PAGE = { pursuits: "pipeline", partners: "partners", contacts: "contacts", followups: "followups", responses: "respond" };
  const PAGE_ENTITY = { pipeline: "pursuits", partners: "partners", contacts: "contacts", followups: "followups", respond: "responses" };

  const searches = () => (A.db && A.db.savedSearches) || [];
  const forEntity = entity => searches().filter(s => s.entity === entity);

  /** Count of matching ids not in lastSeenIds (watchlist badge). */
  const newMatchCount = (saved, matchIds) => {
    if (!saved.isWatchlist) return 0;
    const seen = new Set(saved.lastSeenIds || []);
    return matchIds.filter(id => !seen.has(id)).length;
  };

  const matchIdsFor = (entity, filters) => {
    const st = Object.assign({}, filters || {});
    if (entity === "pursuits") return ((A.db && A.db.pursuits) || []).filter(p => A.listMatch && A.listMatch.pursuits(p, st)).map(p => p.id);
    if (entity === "partners") return ((A.db && A.db.partners) || []).filter(p => A.listMatch && A.listMatch.partners(p, st)).map(p => p.id);
    if (entity === "contacts") return ((A.db && A.db.contacts) || []).filter(c => A.listMatch && A.listMatch.contacts(c, st)).map(c => c.id);
    if (entity === "followups") return ((A.db && A.db.followups) || []).filter(f => A.listMatch && A.listMatch.followups(f, st)).map(f => f.id);
    if (entity === "responses") return ((A.db && A.db.responses) || []).filter(r => A.listMatch && A.listMatch.responses(r, st)).map(r => r.id);
    return [];
  };

  A.watchlistNewTotal = () => {
    let n = 0;
    for (const s of searches()) if (s.isWatchlist) n += newMatchCount(s, matchIdsFor(s.entity, s.filters));
    return n;
  };
  A.watchlistNewByPage = page => {
    const entity = PAGE_ENTITY[page];
    if (!entity) return 0;
    let n = 0;
    for (const s of forEntity(entity)) if (s.isWatchlist) n += newMatchCount(s, matchIdsFor(entity, s.filters));
    return n;
  };
  A.savedSearchNewCount = newMatchCount;

  const refreshList = async () => {
    try {
      A.db.savedSearches = await A.api("GET", "/api/saved-searches");
    } catch (e) { /* keep cache */ }
    if (A.renderNav) A.renderNav();
  };

  const applyFilters = (entity, filters) => {
    const page = ENTITY_PAGE[entity];
    const key = page === "pipeline" ? "pipe" : page === "respond" ? "respond" : page;
    const st = A.listFilters && A.listFilters[key];
    if (!st) return;
    for (const k of Object.keys(st)) delete st[k];
    Object.assign(st, filters && typeof filters === "object" ? filters : {});
    location.hash = "#/" + page;
    A.render();
  };

  const openSaved = async saved => {
    applyFilters(saved.entity, saved.filters);
    const ids = matchIdsFor(saved.entity, saved.filters);
    try {
      const updated = await A.api("POST", `/api/saved-searches/${encodeURIComponent(saved.id)}/viewed`, { ids });
      const list = searches().slice();
      const i = list.findIndex(s => s.id === saved.id);
      if (i >= 0) list[i] = updated; else list.push(updated);
      A.db.savedSearches = list;
      if (A.renderNav) A.renderNav();
    } catch (e) { A.toast((e && e.message) || "Could not update watchlist."); }
  };

  const saveCurrent = entity => {
    const page = ENTITY_PAGE[entity];
    const key = page === "pipeline" ? "pipe" : page === "respond" ? "respond" : page;
    const st = A.listFilters && A.listFilters[key];
    if (!st) return;
    const filters = JSON.parse(JSON.stringify(st));
    A.formDialog({
      title: "Save view",
      submitLabel: "Save",
      values: { name: "", isWatchlist: [] },
      fields: [
        { name: "name", label: "Name", required: true, max: 80, full: true },
        { name: "isWatchlist", label: "Watchlist", type: "checks", options: [{ value: "yes", label: "Badge new matches since I last opened it" }], full: true }
      ],
      onSubmit: async v => {
        try {
          const created = await A.api("POST", "/api/saved-searches", { name: v.name, entity, filters, isWatchlist: (v.isWatchlist || []).includes("yes") });
          A.db.savedSearches = searches().concat([created]);
          A.toast(`Saved "${v.name}"`);
          if (A.renderNav) A.renderNav();
          A.render();
        } catch (e) { A.toast((e && e.message) || "Could not save."); return false; }
        return false;
      }
    });
  };

  const toggleWatch = async saved => {
    try {
      const updated = await A.api("PUT", `/api/saved-searches/${encodeURIComponent(saved.id)}`, { isWatchlist: !saved.isWatchlist });
      A.db.savedSearches = searches().map(s => s.id === saved.id ? updated : s);
      if (A.renderNav) A.renderNav();
      A.render();
    } catch (e) { A.toast((e && e.message) || "Could not update."); }
  };

  const removeSaved = saved => {
    A.confirm({
      title: "Delete saved view?",
      message: `Delete <strong>${esc(saved.name)}</strong>?`,
      onConfirm: async () => {
        try {
          await A.api("DELETE", `/api/saved-searches/${encodeURIComponent(saved.id)}`);
          A.db.savedSearches = searches().filter(s => s.id !== saved.id);
          A.toast(`Deleted "${saved.name}"`);
          if (A.renderNav) A.renderNav();
          A.render();
        } catch (e) { A.toast((e && e.message) || "Could not delete."); }
      }
    });
  };

  /** Compact control for a list page toolbar / page-head. Label is "Saved views". */
  A.savedSearchBar = entity => {
    const list = forEntity(entity);
    const saveLbl = "Save view";
    const menuLbl = "Saved views";
    const items = list.map(s => {
      const n = newMatchCount(s, matchIdsFor(entity, s.filters));
      return `<div class="ss-row" data-ssid="${esc(s.id)}">
        <button type="button" class="link-btn ss-open" data-ss-open="${esc(s.id)}">${esc(s.name)}${s.isWatchlist && n ? `<span class="count ss-badge">${esc(A.fmtNum(n))}</span>` : ""}</button>
        <button type="button" class="icon-btn sm bare" data-ss-watch="${esc(s.id)}" aria-pressed="${esc(String(!!s.isWatchlist))}" title="${esc(s.isWatchlist ? "Remove from watchlists" : "Mark as watchlist")}" aria-label="${esc((s.isWatchlist ? "Unwatch" : "Watch") + " " + s.name)}">${icon("star")}</button>
        <button type="button" class="icon-btn sm bare" data-ss-del="${esc(s.id)}" title="Delete" aria-label="Delete ${esc(s.name)}">${icon("trash")}</button>
      </div>`;
    }).join("");
    return `<div class="ss-bar" data-ss-entity="${esc(entity)}">
      <button type="button" class="btn ghost sm" data-ss-save>${icon("pin")}${saveLbl}</button>
      ${list.length ? `<details class="ss-menu"><summary class="btn ghost sm">${menuLbl}${list.some(s => s.isWatchlist) ? `<span class="count">${esc(A.fmtNum(list.reduce((n, s) => n + newMatchCount(s, matchIdsFor(entity, s.filters)), 0)))}</span>` : ""}</summary>
        <div class="ss-dropdown" role="menu">${items || `<p class="muted small">None yet.</p>`}</div></details>` : ""}
    </div>`;
  };

  A.bindSavedSearchBar = (root, entity) => {
    if (!root) return;
    root.addEventListener("click", e => {
      if (e.target.closest("[data-ss-save]")) { saveCurrent(entity); return; }
      const open = e.target.closest("[data-ss-open]");
      if (open) { const s = searches().find(x => x.id === open.dataset.ssOpen); if (s) openSaved(s); return; }
      const watch = e.target.closest("[data-ss-watch]");
      if (watch) { const s = searches().find(x => x.id === watch.dataset.ssWatch); if (s) toggleWatch(s); return; }
      const del = e.target.closest("[data-ss-del]");
      if (del) { const s = searches().find(x => x.id === del.dataset.ssDel); if (s) removeSaved(s); }
    });
  };

  const ENTITY_LABEL = { __proto__: null, pursuits: "Pursuits", partners: "Partners", contacts: "Contacts", followups: "Follow-ups", responses: "Respond-by" };
  /** The person's saved views from every list, for the side of the Search page. Each opens its list with those filters. */
  A.savedViewsCard = () => {
    const list = searches();
    return `<section class="card sv-card" aria-labelledby="sv-h"><h2 class="sv-h" id="sv-h">Saved views</h2>${list.length ? `<ul class="sv-list">${list.map(s => {
      const ids = matchIdsFor(s.entity, s.filters), fresh = newMatchCount(s, ids);
      return `<li><button type="button" class="sv-open" data-ss-open="${esc(s.id)}">${icon("pin")}<span class="sv-name">${esc(s.name)}<span class="line2">${esc(ENTITY_LABEL[s.entity] || "")}${fresh ? `, ${esc(A.fmtNum(fresh))} new` : ""}</span></span><span class="sv-n">${esc(A.fmtNum(ids.length))}<span class="sr-only"> ${ids.length === 1 ? "match" : "matches"}</span></span></button></li>`;
    }).join("")}</ul>` : `<p class="muted small">Save a view on Pursuits, Partners, Contacts, Follow-ups or Respond-by and it shows here.</p>`}</section>`;
  };
  A.openSavedView = id => { const s = searches().find(x => x.id === id); if (s) openSaved(s); };

  // Keep bootstrap cache fresh after refresh().
  const prevRefresh = A.refresh;
  A.refresh = async () => {
    const data = await prevRefresh();
    if (!data.savedSearches) data.savedSearches = [];
    return data;
  };
})();
