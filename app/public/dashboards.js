// Dashboards on Home: the tab strip, the filter chips, the grid of widgets, the editor and the New dashboard page.
// A dashboard is a list of widgets, each with a width on a 12-column grid. The four ready-made ones (A.dashWidgets.TEMPLATES)
// show until a person changes one; their version then takes that tab's place. Saved in /api/dashboards, private unless
// shared. A shared one opens read-only, always with the viewer's own access to records, and can be copied.
// Links: #/home (the tab last used), #/home/<ready-made key or dashboard id>, #/home/new.
// What a widget draws is in dash-widgets.js; the "Build your own" dialog is in dash-builder.js. All text goes through esc().
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;

  const READY = ["today", "pipeline", "financials", "leadership"];
  const TEMPLATE_ORDER = ["today", "pipeline", "financials", "leadership", "partners"];
  const CAN_CHANGE = ["custom", "history"]; // these have settings of their own (dash-builder.js)
  const MAX_WIDGETS = 30, NAME_MAX = 60;
  const W = () => A.dashWidgets;
  const clone = v => JSON.parse(JSON.stringify(v));
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // rows: the person's saved dashboards, null until loaded. draft: the dashboard being edited. filters: chips set per tab.
  const S = { rows: null, failed: false, draft: null, filters: Object.create(null), view: null };
  let root = null, seq = 0;

  /* ---------- remembered in this browser, per person ---------- */
  const pref = what => (A.user && A.user.id != null ? `phasewick-dash-${what}:${A.user.id}` : "");
  const readPref = what => { try { return (pref(what) && localStorage.getItem(pref(what))) || ""; } catch (e) { return ""; } };
  const writePref = (what, v) => { try { if (pref(what)) localStorage.setItem(pref(what), v); } catch (e) { /* private mode */ } };

  /* ---------- which dashboards there are ---------- */
  const template = key => { const t = W().TEMPLATES; return own(t, key) ? t[key] : null; };
  const rowFor = key => (S.rows || []).find(r => (r.base || r.id) === key || r.id === key) || null;
  // { key, name, layout, row } for a ready-made key or a saved id; null when there is no such tab.
  function dashFor(key) {
    const row = rowFor(key);
    if (row && !row.hidden) return { key: row.base || row.id, name: row.name, layout: row.layout, row };
    if (row || !READY.includes(key)) return null;
    const t = template(key);
    return t ? { key, name: t.name, layout: t.layout, row: null } : null;
  }
  const tabs = () => READY.map(dashFor).concat((S.rows || []).filter(r => !r.base && !r.hidden).map(r => dashFor(r.id))).filter(Boolean);
  const hashKey = () => {
    const m = /^#\/home\/([^/?]+)/.exec(location.hash);
    if (!m) return "";
    try { return decodeURIComponent(m[1]); } catch (e) { return ""; }
  };
  const hrefOf = key => `#/home/${encodeURIComponent(key)}`;

  async function loadRows() {
    try { S.rows = (await A.api("GET", "/api/dashboards")).items || []; S.failed = false; } catch (e) { S.failed = true; return; }
    writePref("own", S.rows.length ? "1" : "");
  }
  const putRow = row => {
    const list = S.rows || (S.rows = []), i = list.findIndex(r => r.id === row.id);
    if (i < 0) list.push(row); else list[i] = row;
    writePref("own", "1");
  };

  /* ---------- filters ---------- */
  const cleanFilters = f => { const out = {}; for (const k of ["owner", "role", "period", "client"]) if (f && f[k]) out[k] = k === "owner" && A.ownerKey ? A.ownerKey(f[k]) : String(f[k]); return out; };
  const filtersOf = d => S.filters[d.key] || cleanFilters(d.layout.filters);
  function chipsHtml(f) {
    const o = W().filterOptions();
    const chip = (key, label, allLabel) => ({ key, label, value: f[key] || "", options: o[key] || [], allLabel });
    return `<div class="dsh-chips" role="group" aria-label="Filter this dashboard">${A.ui.chips([
      chip("owner", "Owner", "Everyone"), chip("role", "Role", "Prime and sub"), chip("period", "Award date", "Any"),
      ...(A.db && A.db.clientsEnabled ? [chip("client", "Client", "All")] : [])
    ])}</div>`;
  }
  function bindChips(onChange) {
    const bar = root.querySelector(".dsh-chips");
    if (!bar) return;
    A.ui.bindChips(bar);
    bar.addEventListener("input", () => {
      const f = {};
      bar.querySelectorAll("[data-filter]").forEach(s => { if (s.value) f[s.dataset.filter] = s.value; });
      onChange(f);
    });
  }

  /* ---------- the grid ---------- */
  const num = n => (A.fmtNum ? A.fmtNum(n) : String(n));
  const labelOf = w => { try { return String(W().meta(w).label || "Widget"); } catch (e) { return "Widget"; } };
  const widthClass = w => `dsh-cell w-${[3, 4, 6, 8, 12].includes(w.w) ? w.w : 6}`;
  const bodyHtml = (w, ctx) => {
    try { return W().html(w, ctx); } catch (e) { return `<section class="iq-card dash-card"><div class="iq-empty"><strong>${esc(labelOf(w))}</strong>This could not be shown.</div></section>`; }
  };
  function mountWidget(cell, w, ctx) {
    const body = cell && cell.querySelector(".dsh-body");
    if (!body) return;
    try { const p = W().mount(body, w, ctx); if (p && p.catch) p.catch(() => {}); } catch (e) { /* the widget shows its own message */ }
  }
  const cellIn = id => Array.from(root.querySelectorAll(".dsh-cell")).find(c => c.dataset.layoutId === id) || null;
  const viewCells = (list, ctx) => list.map(w => `<div class="${esc(widthClass(w))}" data-layout-id="${esc(w.id)}"><div class="dsh-body">${bodyHtml(w, ctx)}</div></div>`).join("");
  function drawGrid(layout, filters) {
    const grid = root.querySelector(".dsh-grid"), ctx = W().context(filters);
    grid.innerHTML = layout.widgets.length ? viewCells(layout.widgets, ctx) : `<p class="dsh-none">Nothing on this dashboard yet.</p>`;
    layout.widgets.forEach(w => mountWidget(cellIn(w.id), w, ctx));
  }

  /* ---------- page parts ---------- */
  const setActions = html => {
    const box = root.parentElement && root.parentElement.querySelector("[data-dash-actions]");
    if (box) box.innerHTML = html;
    return box;
  };
  const btn = (act, label, ic, cls = "ghost") => `<button type="button" class="btn ${esc(cls)}" data-dsh="${esc(act)}">${ic ? icon(ic) : ""}${esc(label)}</button>`;
  function tabsHtml(cur, extra) {
    const link = (href, label, on, plus) => `<a href="${esc(href)}"${on ? ' aria-current="page"' : ""}${plus ? ' class="is-new" aria-label="New dashboard"' : ""}>${plus ? icon("plus") : ""}${esc(label)}</a>`;
    return `<nav class="dsh-tabs" aria-label="Dashboards">${tabs().map(t => link(hrefOf(t.key), t.name, t.key === cur)).join("")}${extra ? link(hrefOf(extra.key), extra.name, true) : ""}${link("#/home/new", "New", cur === "new", true)}</nav>`;
  }
  // Keeps the current tab in sight when the strip scrolls sideways.
  const showTab = () => {
    const nav = root.querySelector(".dsh-tabs"), on = nav && nav.querySelector("[aria-current]");
    if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, on.offsetLeft - nav.offsetLeft - 24);
  };
  const failNote = () => (S.failed ? `<p class="dsh-note" role="status">Your own dashboards could not load. The ready-made ones still work.<button type="button" class="link-btn small" data-dsh="reload">Try again</button></p>` : "");

  function drawDash(d) {
    S.view = d;
    if (READY.includes(d.key) || d.row) writePref("last", d.key);
    setActions(`${btn("share", "Share", "external")}${btn("edit", "Edit dashboard", "edit")}`);
    root.innerHTML = `${tabsHtml(d.key)}${failNote()}${chipsHtml(filtersOf(d))}<div class="dsh-grid"></div>`;
    bindChips(f => { S.filters[d.key] = f; drawGrid(d.layout, f); });
    drawGrid(d.layout, filtersOf(d));
    showTab();
  }
  function drawLoading(cur) {
    setActions("");
    root.innerHTML = `${tabsHtml(cur)}<p class="iq-empty dsh-loading" role="status">Loading your dashboard…</p>`;
  }

  /** Someone else's shared dashboard: the same widgets, filled with what this person may see. */
  function drawShared(d) {
    S.view = Object.assign({ shared: true }, d);
    setActions(btn("copy", "Make my copy", "copy", ""));
    root.innerHTML = `${tabsHtml("", { key: d.key, name: d.name })}
      <p class="dsh-note">${esc(`Shared by ${d.ownerName || "a teammate"}. You can look but not change it. It shows only the records you can see.`)}</p>
      ${chipsHtml(filtersOf(d))}<div class="dsh-grid"></div>`;
    bindChips(f => { S.filters[d.key] = f; drawGrid(d.layout, f); });
    drawGrid(d.layout, filtersOf(d));
    showTab();
  }

  /* ---------- New dashboard ---------- */
  function drawNew() {
    S.view = null;
    setActions("");
    const hidden = (S.rows || []).filter(r => r.base && r.hidden);
    const card = key => {
      const t = template(key);
      return t ? `<li><button type="button" class="dsh-tpl" data-dsh="start" data-key="${esc(key)}">${W().thumb(t.layout)}<span class="dsh-tpl-t"><strong>${esc(t.name)}</strong><span>${esc(t.desc)}</span></span></button></li>` : "";
    };
    root.innerHTML = `${tabsHtml("new")}${failNote()}
      <div class="dsh-new-h"><h2>New dashboard</h2><p>Start from a ready-made one and change anything, or start blank.</p></div>
      <ul class="dsh-tpls">${TEMPLATE_ORDER.map(card).join("")}<li><button type="button" class="dsh-tpl is-blank" data-dsh="start" data-key="blank">${icon("plus")}<strong>Blank dashboard</strong><span>Add every widget yourself</span></button></li></ul>
      ${hidden.length ? `<section class="iq-card dsh-list" aria-labelledby="dsh-hid-h"><div class="iq-card-head"><h2 class="iq-card-title" id="dsh-hid-h">Hidden tabs</h2></div><ul>${hidden.map(r => `<li><span class="grow"><strong>${esc(r.name)}</strong></span><button type="button" class="btn ghost sm" data-dsh="unhide" data-id="${esc(r.id)}">Show again<span class="sr-only">: ${esc(r.name)}</span></button></li>`).join("")}</ul></section>` : ""}
      <section class="iq-card dsh-list" aria-labelledby="dsh-sh-h"><div class="iq-card-head"><div><h2 class="iq-card-title" id="dsh-sh-h">Shared with the team</h2><p class="iq-card-sub">Your copy is yours to change. The original stays as it is.</p></div></div><div data-dsh-shared><p class="iq-empty" role="status">Loading shared dashboards…</p></div></section>`;
    showTab();
    return loadShared(root.querySelector("[data-dsh-shared]"));
  }
  async function loadShared(box) {
    let items;
    try { items = (await A.api("GET", "/api/dashboards/shared")).items || []; } catch (e) {
      box.innerHTML = `<div class="iq-empty"><strong>Shared dashboards could not load</strong>Reload the page to try again.</div>`;
      return;
    }
    if (!items.length) { box.innerHTML = `<div class="iq-empty"><strong>Nothing shared yet</strong>When someone shares a dashboard with the team, it shows up here.</div>`; return; }
    box.innerHTML = `<ul>${items.map(r => `<li><span class="avatar" aria-hidden="true">${esc(A.initials ? A.initials(r.ownerName || "") : "")}</span><span class="grow"><strong>${esc(r.name)}</strong><span class="iq-cell-sub">${esc(`${r.mine ? "Shared by you" : `Shared by ${r.ownerName || "a teammate"}`} · ${num(r.widgets)} ${r.widgets === 1 ? "widget" : "widgets"}`)}</span></span>
      <a class="btn ghost sm" href="${esc(hrefOf(r.id))}">View<span class="sr-only"> ${esc(r.name)}</span></a><button type="button" class="btn ghost sm" data-dsh="copy" data-id="${esc(r.id)}">${icon("copy")}Make my copy<span class="sr-only"> of ${esc(r.name)}</span></button></li>`).join("")}</ul>`;
  }

  /* ---------- editor ---------- */
  const payload = d => ({ name: d.name.trim(), layout: d.layout, shared: d.shared });
  const isDirty = () => !!S.draft && (JSON.stringify(payload(S.draft)) !== S.draft.start);
  const nextId = () => { let id; do id = `w${++seq}`; while (S.draft.layout.widgets.some(w => w.id === id)); return id; };
  function freeName(name) {
    const used = new Set(tabs().map(t => t.name.toLowerCase()));
    if (!used.has(name.toLowerCase())) return name;
    let n = 2;
    while (used.has(`${name} ${n}`.toLowerCase())) n++;
    return `${name} ${n}`;
  }
  // base: the ready-made tab this will replace, "" for an own one. reset: what Start over goes back to.
  function startDraft({ key, row, base, name, layout, shared, reset, carried }) {
    const d = { key, row: row || null, base: base || "", name, layout: clone(layout), shared: !!shared, reset: clone(reset || layout), carried: !!carried, saving: false };
    d.layout.widgets = d.layout.widgets || [];
    d.layout.filters = cleanFilters(d.layout.filters);
    d.start = JSON.stringify(payload(d));
    S.draft = d;
    history.replaceState(null, "", editorHash());
    drawEditor();
    const h = root.querySelector("#dsh-ed-h");
    if (h) h.focus();
  }
  function editCurrent() {
    const d = S.view;
    if (!d || d.shared) return;
    const base = READY.includes(d.key) ? d.key : "", t = base && template(base);
    // Filters set before Edit come along. On their own they are not an edit to ask about, but Done saves them.
    const filters = filtersOf(d), carried = JSON.stringify(filters) !== JSON.stringify(cleanFilters(d.layout.filters));
    startDraft({ key: d.key, row: d.row, base, name: d.name, carried, layout: Object.assign({}, d.layout, { filters }), shared: d.row && d.row.shared, reset: t ? t.layout : d.layout });
  }

  const select = (attrs, label, options, value) => `<select class="ui-select sm" ${attrs} aria-label="${esc(label)}">${options.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(value) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const tool = (act, label, ic) => `<button type="button" class="dsh-tool" data-dsh="${esc(act)}" aria-label="${esc(label)}" title="${esc(label.split(":")[0])}">${icon(ic)}</button>`;
  const GRIP = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${[6, 12, 18].map(y => `<circle cx="9" cy="${esc(y)}" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="${esc(y)}" r="1.4" fill="currentColor" stroke="none"/>`).join("")}</svg>`;
  function editCellHtml(w, ctx) {
    const label = labelOf(w), min = W().minWidth(w);
    return `<div class="dsh-tools" role="group" aria-label="${esc(`${label} controls`)}"><button type="button" class="dsh-tool dsh-grip" aria-label="${esc(`Move ${label}: drag, or use the arrow keys`)}" title="Drag to move">${GRIP}</button>${tool("earlier", `Move earlier: ${label}`, "arrowUp")}${tool("later", `Move later: ${label}`, "arrowDown")}<span class="grow"></span>${CAN_CHANGE.includes(w.type) ? tool("change", `Change: ${label}`, "edit") : ""}${select("data-dsh-width", `Width of ${label}`, W().WIDTHS.filter(([n]) => n >= min), w.w)}${tool("remove", `Remove: ${label}`, "x")}</div><div class="dsh-body" inert>${bodyHtml(w, ctx)}</div>`;
  }
  const editCell = (w, ctx) => `<div class="${esc(widthClass(w))}" data-layout-id="${esc(w.id)}" data-layout-label="${esc(labelOf(w))}" draggable="true" role="group" aria-label="${esc(labelOf(w))}">${editCellHtml(w, ctx)}</div>`;

  function galleryHtml() {
    const cat = W().CATALOG, used = new Set(S.draft.layout.widgets.map(w => w.type)), full = S.draft.layout.widgets.length >= MAX_WIDGETS;
    return W().GROUPS.map((g, gi) => {
      const list = Object.keys(cat).map(k => cat[k]).filter(c => c.group === g);
      return list.length ? `<section aria-labelledby="dsh-g-${esc(gi)}"><h3 id="dsh-g-${esc(gi)}">${esc(g)}</h3><ul>${list.map(c => {
        const on = used.has(c.type);
        return `<li><span class="grow"><strong>${esc(c.label)}</strong><span>${esc(c.desc)}</span></span><button type="button" class="${esc(`btn ghost sm${on ? " is-added" : ""}`)}" data-dsh="add" data-type="${esc(c.type)}"${on || full ? " disabled" : ""}>${on ? icon("check") : icon("plus")}${on ? "Added" : "Add"}<span class="sr-only"> ${esc(c.label)}</span></button></li>`;
      }).join("")}</ul></section>` : "";
    }).join("");
  }
  const drawGallery = () => {
    const full = S.draft.layout.widgets.length >= MAX_WIDGETS;
    root.querySelector("[data-dsh-gallery]").innerHTML = galleryHtml();
    root.querySelector("[data-dsh-full]").hidden = !full;
    root.querySelector('[data-dsh="build"]').disabled = full;
  };
  const drawEmpty = () => { root.querySelector(".dsh-none").hidden = S.draft.layout.widgets.length > 0; };

  function drawEditor() {
    const d = S.draft;
    setActions("");
    const canHide = !!d.base && d.base !== "today", canDelete = !d.base && !!d.row;
    root.innerHTML = `<div class="dsh-ed" data-dsh-editor>
      <div class="dsh-ed-bar"><h2 class="sr-only" id="dsh-ed-h" tabindex="-1">${esc(d.row || d.base ? `Editing ${d.name}` : "New dashboard")}</h2>
        <label class="field dsh-name"><span>Dashboard name</span><input type="text" data-dsh-name maxlength="${esc(NAME_MAX)}" value="${esc(d.name)}" autocomplete="off"></label>
        <label class="dsh-vis"><span>Who can see it</span><select class="ui-select" data-dsh-vis><option value="">Only me</option><option value="1"${d.shared ? " selected" : ""}>Everyone on the team</option></select></label>
        <div class="dsh-ed-btns">${btn("jump", "Add a widget", "plus")}${btn("reset", "Start over", "reset")}${btn("cancel", "Cancel", "")}${btn("done", "Done", "", "")}</div>
        <p class="dsh-err" role="alert" data-dsh-err hidden></p>
      </div>
      ${chipsHtml(d.layout.filters)}<p class="dsh-hint">Drag a widget to move it, or use its arrows. Filters you set here are saved with the dashboard.</p>
      <div class="dsh-ed-cols"><div class="dsh-ed-main"><p class="dsh-none" hidden>Nothing here yet. Add a widget to start.</p><div class="dsh-grid is-editing"></div></div>
        <aside class="iq-card dsh-gal" id="dsh-gal" aria-labelledby="dsh-gal-h"><h2 id="dsh-gal-h" tabindex="-1">Add a widget</h2>
          <button type="button" class="btn dsh-build" data-dsh="build">${icon("sliders")}Build your own</button><p class="dsh-full" data-dsh-full hidden>A dashboard holds up to ${esc(MAX_WIDGETS)} widgets. Remove one to add another.</p>
          <div class="dsh-gal-list" data-dsh-gallery></div></aside></div>
      ${canHide || canDelete ? `<div class="dsh-ed-foot">${canHide ? btn("hide", "Hide this tab", "") : btn("delete", "Delete dashboard", "trash", "danger-ghost")}</div>` : ""}
    </div>`;
    bindChips(f => { d.layout.filters = f; drawEditCells(); });
    drawEditCells();
    drawGallery();
    A.layoutDnd.makeSortable(root.querySelector(".dsh-grid"), {
      itemSelector: ".dsh-cell", handleSelector: ".dsh-grip",
      onReorder: ids => { d.layout.widgets.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)); }
    });
  }
  const editCtx = () => W().context(S.draft.layout.filters);
  function drawEditCells() {
    const list = S.draft.layout.widgets, ctx = editCtx();
    root.querySelector(".dsh-grid").innerHTML = list.map(w => editCell(w, ctx)).join("");
    list.forEach(w => mountWidget(cellIn(w.id), w, ctx));
    drawEmpty();
  }
  function redrawCell(w) {
    const cell = cellIn(w.id), ctx = editCtx();
    if (!cell) return null;
    cell.className = widthClass(w);
    cell.dataset.layoutLabel = labelOf(w);
    cell.setAttribute("aria-label", labelOf(w));
    cell.innerHTML = editCellHtml(w, ctx);
    mountWidget(cell, w, ctx);
    return cell;
  }
  function addWidget(w) {
    const list = S.draft.layout.widgets;
    if (list.length >= MAX_WIDGETS) return;
    const ctx = editCtx(), tmp = document.createElement("div");
    list.push(w);
    tmp.innerHTML = editCell(w, ctx);
    const cell = tmp.children[0];
    root.querySelector(".dsh-grid").appendChild(cell);
    mountWidget(cell, w, ctx);
    drawEmpty();
    drawGallery();
    A.announce(`${labelOf(w)} added at the end`);
    if (cell.scrollIntoView) cell.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  function move(id, step) {
    const list = S.draft.layout.widgets, i = list.findIndex(w => w.id === id), to = i + step, grid = root.querySelector(".dsh-grid");
    if (i < 0) return;
    if (to < 0 || to >= list.length) { A.announce(`${labelOf(list[i])} is already ${step < 0 ? "first" : "last"}`); return; }
    const w = list.splice(i, 1)[0];
    list.splice(to, 0, w);
    const cell = cellIn(id), next = list[to + 1];
    grid.insertBefore(cell, next ? cellIn(next.id) : null);
    const b = cell.querySelector(`[data-dsh="${step < 0 ? "earlier" : "later"}"]`);
    if (b) b.focus();
    A.announce(`Moved ${labelOf(w)} to position ${num(to + 1)} of ${num(list.length)}`);
  }
  function removeWidget(id) {
    const list = S.draft.layout.widgets, i = list.findIndex(w => w.id === id);
    if (i < 0) return;
    const [w] = list.splice(i, 1), cell = cellIn(id);
    if (cell) cell.remove();
    drawEmpty();
    drawGallery();
    A.announce(`${labelOf(w)} removed`);
    const near = list[Math.min(i, list.length - 1)], b = near ? cellIn(near.id).querySelector('[data-dsh="remove"]') : root.querySelector("#dsh-gal-h");
    if (b) b.focus();
  }
  function build(opener, id) {
    const w = id && S.draft.layout.widgets.find(x => x.id === id);
    A.dashBuilder.open({
      ...(w ? { widget: clone(w) } : {}), ctx: editCtx(), opener,
      onSave: made => {
        if (!S.draft) return;
        if (!w) { addWidget({ id: nextId(), type: "custom", w: made.w || 6, opts: made.opts }); return; }
        w.opts = made.opts;
        w.w = Math.max(made.w || w.w, W().minWidth(w));
        const cell = redrawCell(w), b = cell && cell.querySelector('[data-dsh="change"]');
        if (b) b.focus();
      }
    });
  }

  function showError(msg) {
    const p = root.querySelector("[data-dsh-err]");
    if (!p) { A.toast(msg); return; }
    p.textContent = msg;
    p.hidden = !msg;
  }
  const errText = (e, what) => (e && e.status && e.status < 500 && e.message) || `${what} Check your connection and try again. Your changes are still here.`;
  async function save() {
    const d = S.draft;
    if (!d || d.saving) return;
    const name = d.name.trim(), input = root.querySelector("[data-dsh-name]");
    if (!name) { showError("Give the dashboard a name."); if (input) { input.setAttribute("aria-invalid", "true"); input.focus(); } return; }
    // Done on a ready-made one that was not changed saves nothing, so it keeps following the ready-made version.
    if (!isDirty() && !d.carried && (d.row || d.base)) { finish(d.key); return; }
    d.saving = true;
    showError("");
    const ed = root.querySelector("[data-dsh-editor]"), done = root.querySelector('[data-dsh="done"]');
    if (done) { done.disabled = true; done.textContent = "Saving…"; }
    if (ed) ed.setAttribute("aria-busy", "true");
    let row;
    try {
      row = d.row ? await A.api("PUT", `/api/dashboards/${encodeURIComponent(d.row.id)}`, payload(d))
        : await A.api("POST", "/api/dashboards", Object.assign(payload(d), d.base ? { base: d.base } : {}));
    } catch (e) {
      d.saving = false;
      if (S.draft !== d || !root.isConnected) return;
      if (done) { done.disabled = false; done.textContent = "Done"; }
      if (ed) ed.removeAttribute("aria-busy");
      // Saved from another window first: take its id, so the next Done updates that one.
      if (e && e.status === 409 && d.base) { await loadRows(); d.row = rowFor(d.base); showError("This dashboard was also changed in another window. Select Done again to replace that version with this one."); return; }
      showError(errText(e, "The dashboard could not be saved."));
      return;
    }
    putRow(row);
    const key = row.base || row.id;
    delete S.filters[key];
    if (S.draft !== d) return;
    finish(key, "Dashboard saved");
  }
  // Leaves the editor for a tab and puts focus back where the person can go on.
  function finish(key, msg) {
    S.draft = null;
    if (hashKey() !== key) go(key); else render();
    if (msg) A.toast(msg);
    const b = root && root.parentElement && root.parentElement.querySelector('[data-dsh="edit"]');
    if (b) b.focus();
  }
  function go(key) {
    history.replaceState(null, "", hrefOf(key));
    render();
  }
  function cancel() {
    const key = S.draft.key;
    const out = () => { S.draft = null; if (key === "new") { history.replaceState(null, "", "#/home/new"); render(); } else finish(key); };
    if (isDirty()) A.confirmDiscard(out); else out();
  }
  function startOver() {
    const d = S.draft;
    const run = () => { d.layout = clone(d.reset); d.layout.filters = cleanFilters(d.layout.filters); drawEditor(); A.announce("Started over"); };
    A.confirm({ title: "Start over?", confirmLabel: "Start over", danger: false, message: esc(d.base ? "This puts the ready-made widgets back. Nothing is saved until you select Done." : "This puts back the widgets you began with. Nothing is saved until you select Done."), onConfirm: run });
  }
  function hideTab() {
    const d = S.draft;
    A.confirm({
      title: "Hide this tab?", confirmLabel: "Hide tab", danger: false, message: esc(`"${d.name}" leaves your tabs. You can bring it back from New. Changes you have not saved are dropped.`),
      onConfirm: async () => {
        try {
          putRow(d.row ? await A.api("PUT", `/api/dashboards/${encodeURIComponent(d.row.id)}`, { hidden: true })
            : await A.api("POST", "/api/dashboards", { name: template(d.base).name, base: d.base, layout: template(d.base).layout, hidden: true }));
        } catch (e) { showError(errText(e, "The tab could not be hidden.")); return; }
        finish("today", "Tab hidden");
      }
    });
  }
  function deleteDash() {
    const d = S.draft;
    A.confirm({
      title: "Delete this dashboard?", message: esc(`"${d.name}" is deleted for good${d.row.shared ? ", and your team can no longer open it" : ""}. No records are deleted.`),
      onConfirm: async () => {
        try { await A.api("DELETE", `/api/dashboards/${encodeURIComponent(d.row.id)}`); } catch (e) { if (!e || e.status !== 404) { showError(errText(e, "The dashboard could not be deleted.")); return; } }
        S.rows = (S.rows || []).filter(r => r.id !== d.row.id);
        finish("today", "Dashboard deleted");
      }
    });
  }

  /* ---------- share and copy ---------- */
  function shareDialog() {
    const d = S.view, row = d && d.row;
    if (!d) return;
    if (!row) {
      A.openDialog({
        title: `Share ${d.name}`, className: "modal-sm", dirtyGuard: false, footer: `<button type="button" class="btn" data-close autofocus>OK</button>`,
        body: `<p class="confirm-msg">Everyone already has this ready-made dashboard. Change it with Edit dashboard, then share your version.</p>`
      });
      return;
    }
    const url = `${location.origin || ""}${location.pathname || "/"}#/home/${encodeURIComponent(row.id)}`;
    A.openDialog({
      title: `Share ${d.name}`, className: "modal-sm",
      body: `<fieldset class="dsh-share"><legend>Who can see it</legend>
        <label><input type="radio" name="dsh-share" value=""${row.shared ? "" : " checked"}><span><strong>Only me</strong></span></label>
        <label><input type="radio" name="dsh-share" value="1"${row.shared ? " checked" : ""}><span><strong>Everyone on the team</strong><span>They can view and copy it, not change it. Each person sees only the records they have access to.</span></span></label></fieldset>
        ${row.shared ? `<button type="button" class="btn ghost sm" data-action="copy-value" data-copy="${esc(url)}" data-what="Link">${icon("copy")}Copy link</button>` : ""}<p class="dsh-err" role="alert" hidden></p>`,
      footer: `<button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn" data-save>Save</button>`,
      onMount: (dlg, api) => dlg.querySelector("[data-save]").addEventListener("click", async e => {
        const shared = !!Array.from(dlg.querySelectorAll('input[name="dsh-share"]')).find(i => i.checked && i.value), b = e.target.closest("button");
        b.disabled = true;
        try { putRow(await A.api("PUT", `/api/dashboards/${encodeURIComponent(row.id)}`, { shared })); } catch (err) {
          const p = dlg.querySelector(".dsh-err");
          p.textContent = errText(err, "Sharing could not be changed.");
          p.hidden = false;
          b.disabled = false;
          return;
        }
        api.markClean();
        api.close();
        A.toast(shared ? "Shared with the team" : "Only you can see it now");
        render();
      })
    });
  }
  async function copyDash(id, b) {
    if (b) b.disabled = true;
    let row;
    try { row = await A.api("POST", `/api/dashboards/${encodeURIComponent(id)}/copy`, {}); } catch (e) {
      if (b) b.disabled = false;
      A.toast((e && e.status && e.status < 500 && e.message) || "The copy could not be made. Try again.");
      return;
    }
    putRow(row);
    location.hash = hrefOf(row.id);
    A.toast("This copy is yours to change");
  }

  /* ---------- clicks and changes, one listener each ---------- */
  const acts = {
    __proto__: null,
    edit: editCurrent, share: shareDialog, done: save, cancel, reset: startOver, hide: hideTab, delete: deleteDash,
    reload: async () => { await loadRows(); render(); },
    copy: b => copyDash(b.dataset.id || (S.view && S.view.key), b),
    unhide: async b => {
      b.disabled = true;
      try { const row = await A.api("PUT", `/api/dashboards/${encodeURIComponent(b.dataset.id)}`, { hidden: false }); putRow(row); location.hash = hrefOf(row.base || row.id); } catch (e) { b.disabled = false; A.toast("The tab could not be shown. Try again."); }
    },
    start: b => { const t = template(b.dataset.key); if (t) startDraft({ key: "new", name: freeName(b.dataset.key === "blank" ? "My dashboard" : t.name), layout: t.layout, reset: t.layout }); },
    add: b => { const c = W().CATALOG[b.dataset.type]; if (!c) return; addWidget({ id: nextId(), type: c.type, w: c.w }); const h = Array.from(root.querySelectorAll('[data-dsh="add"]')).find(x => !x.disabled); if (h && !root.contains(document.activeElement)) root.querySelector("#dsh-gal-h").focus({ preventScroll: true }); },
    build: b => build(b),
    jump: () => { const h = root.querySelector("#dsh-gal-h"); if (h.scrollIntoView) h.scrollIntoView({ block: "start" }); h.focus({ preventScroll: true }); },
    change: (b, id) => build(b, id), earlier: (b, id) => move(id, -1), later: (b, id) => move(id, 1), remove: (b, id) => removeWidget(id)
  };
  const cellId = el => { const c = el.closest(".dsh-cell"); return c ? c.dataset.layoutId : ""; };
  function bind(page) {
    page.addEventListener("click", e => {
      const b = e.target && e.target.closest ? e.target.closest("[data-dsh]") : null;
      if (!b || b.disabled || !acts[b.dataset.dsh]) return;
      e.preventDefault();
      acts[b.dataset.dsh](b, cellId(b));
    });
    page.addEventListener("input", e => {
      if (!S.draft || !e.target.hasAttribute || !e.target.hasAttribute("data-dsh-name")) return;
      S.draft.name = e.target.value;
      e.target.removeAttribute("aria-invalid");
    });
    page.addEventListener("change", e => {
      const t = e.target;
      if (!S.draft || !t.hasAttribute) return;
      if (t.hasAttribute("data-dsh-vis")) { S.draft.shared = t.value === "1"; return; }
      const w = S.draft.layout.widgets.find(x => x.id === cellId(t));
      if (!w) return;
      if (!t.hasAttribute("data-dsh-width")) return;
      w.w = Number(t.value);
      cellIn(w.id).className = widthClass(w);
      A.announce(`${labelOf(w)} width changed`);
    });
  }

  /* ---------- leaving with unsaved changes ---------- */
  // Every page change goes through A.render (client.js), so the question is asked there: a hashchange listener of our own
  // would run after client.js's. The address goes back to the editor's until the person decides.
  const editorHash = () => (S.draft.key === "new" ? "#/home/new" : hrefOf(S.draft.key));
  const draw = A.render;
  A.render = () => {
    const to = location.hash;
    if (!S.draft || to === editorHash()) return draw();
    if (!isDirty()) { S.draft = null; return draw(); }
    history.replaceState(null, "", editorHash());
    if (document.querySelector("dialog[open]")) return undefined;
    return A.confirmDiscard(() => { S.draft = null; if (location.hash === to) draw(); else location.hash = to; });
  };
  window.addEventListener("beforeunload", e => { if (isDirty()) { e.preventDefault(); e.returnValue = ""; } });

  /* ---------- which screen to show ---------- */
  function lastKey() {
    const k = readPref("last");
    return k && dashFor(k) ? k : "today";
  }
  async function openShared(id) {
    drawLoading("");
    let d;
    try { d = await A.api("GET", `/api/dashboards/${encodeURIComponent(id)}`); } catch (e) {
      if (!root.isConnected || hashKey() !== id) return;
      A.toast(e && e.status === 404 ? "That dashboard is not available. It may no longer be shared." : "That dashboard could not load.");
      go("today");
      return;
    }
    if (!root.isConnected || hashKey() !== id || S.draft) return;
    drawShared({ key: id, name: d.name, layout: d.layout, ownerName: d.ownerName });
  }
  function render() {
    if (!root || !root.isConnected) return undefined;
    const first = root.parentElement && root.parentElement.querySelector("#home-main");
    if (S.draft) { if (first) first.hidden = true; drawEditor(); return undefined; }
    const asked = hashKey(), key = asked || lastKey();
    // The setup steps belong with Today.
    if (first) first.hidden = key !== "today";
    if (key === "new") return drawNew();
    const d = dashFor(key);
    if (d) { drawDash(d); return undefined; }
    if (S.rows === null && !S.failed) { drawLoading(key); return undefined; }
    if (READY.includes(key)) { go("today"); return undefined; }
    return openShared(key);
  }

  /** Draws the dashboards into `el` (Home calls it on every render). Resolves once the saved ones are in. */
  async function mount(el) {
    root = el;
    bind(el.parentElement || el);
    if (S.rows !== null || S.draft) return render();
    // The first visit after sign-in: ready-made tabs show at once, unless this person has their own versions to wait for.
    const asked = hashKey() || readPref("last") || "today", ready = READY.includes(asked) && readPref("own") !== "1";
    if (ready || asked === "new") render(); else drawLoading(asked);
    const before = S.draft;
    await loadRows();
    if (root !== el || !el.isConnected || S.draft !== before) return undefined;
    // Nothing of the person's own to add: leave what is already drawn (and any open menu or filter) alone.
    if (ready && !S.failed && !S.rows.length) return undefined;
    return render();
  }

  A.dashboards = { mount, isEditing: () => !!S.draft, isDirty, state: S };
})();
