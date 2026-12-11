// Global search: the top-bar box ("/" focuses it unless you are typing in a field) with a grouped dropdown, and the
// #/search?q= results page. /api/search leaves out what the user's role cannot read. All server text goes through esc().
(function () {
  "use strict";
  const A = window.App;
  const { esc, $, $$, icon } = A;
  const MIN = 2, DROP_LIMIT = 5, PAGE_LIMIT = 25;
  const KIND = {
    __proto__: null,
    pursuits: "Pursuit", partners: "Partner", contacts: "Contact", clients: "Client",
    followups: "Follow-up", responses: "Respond-by", roadmap: "Roadmap", files: "File", activity: "Activity"
  };

  const hashQuery = () => { const i = location.hash.indexOf("?"); return new URLSearchParams(i < 0 ? "" : location.hash.slice(i + 1)); };
  const searchHref = (q, type) => `#/search?${new URLSearchParams(type ? { q, type } : { q })}`;
  const fetchResults = (q, limit, type) => A.api("GET", `/api/search?${new URLSearchParams(Object.assign({ q, limit: String(limit) }, type ? { type } : {}))}`);
  const go = href => { if (location.hash === href) A.render(); else location.hash = href; };

  // ----- top-bar dropdown: a combobox over a grouped listbox; arrows move, Enter opens, Esc closes -----
  function bindTopSearch() {
    const input = $("#top-search-q"), box = $("#top-search-list");
    if (!input || !box) return;
    $("#top-search .gs-icon").innerHTML = icon("search");
    let items = [], active = -1, seq = 0, timer = 0;
    const close = () => { box.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; };
    const paint = () => {
      $$('[role="option"]', box).forEach((b, i) => { b.classList.toggle("active", i === active); b.setAttribute("aria-selected", String(i === active)); });
      if (active >= 0) input.setAttribute("aria-activedescendant", `gs-opt-${active}`); else input.removeAttribute("aria-activedescendant");
    };
    const option = (i, inner, cls = "") => `<button type="button" role="option" id="gs-opt-${esc(i)}" class="${esc(cls)}" tabindex="-1" data-i="${esc(i)}" aria-selected="false">${inner}</button>`;
    const show = (q, data) => {
      items = [];
      const groups = data.groups.filter(g => g.items.length);
      const html = groups.map(g => `<div class="gs-group" role="group" aria-label="${esc(g.label)}"><div class="gs-head" aria-hidden="true">${esc(g.label)}${g.total > g.items.length ? `<span class="gs-count">${esc(A.fmtNum(g.total))}</span>` : ""}</div>${g.items.map(it => {
        const i = items.push(it.href || searchHref(q, g.type)) - 1;
        // Titles only — no leading icon on record rows (keeps the search glyph on "See all" alone).
        return option(i, `<span class="gs-text"><span class="gs-title">${esc(it.title)}</span>${it.sub ? `<span class="gs-sub">${esc(it.sub)}</span>` : ""}</span><span class="kind">${esc(KIND[g.type] || "")}</span>`);
      }).join("")}</div>`).join("");
      const all = items.push(searchHref(q)) - 1;
      box.innerHTML = (html || `<div class="none">No matches for “${esc(q)}”.</div>`) + option(all, `<span class="gs-all-ic" aria-hidden="true">${icon("search")}</span><span class="gs-text">See all results for “${esc(q)}”</span>`, "gs-all");
      active = -1;
      box.hidden = false;
      input.setAttribute("aria-expanded", "true");
      const n = groups.reduce((s, g) => s + g.items.length, 0);
      A.announce(n ? `${A.plural(n, "result")}. Use arrow keys to choose.` : "No matches.");
    };
    const run = () => {
      const q = input.value.trim(), mine = ++seq;
      if (q.length < MIN) { close(); return; }
      fetchResults(q, DROP_LIMIT).then(data => { if (mine === seq && document.activeElement === input) show(q, data); }).catch(() => { if (mine === seq) close(); });
    };
    const pick = i => {
      const href = items[i];
      if (!href) return;
      close();
      if (!href.startsWith("#/search")) input.value = "";
      input.blur();
      go(href);
    };
    input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 150); });
    input.addEventListener("focus", () => { if (input.value.trim().length >= MIN) run(); });
    input.addEventListener("keydown", e => {
      const n = items.length;
      if (e.key === "ArrowDown" && !box.hidden && n) { e.preventDefault(); active = (active + 1) % n; paint(); }
      else if (e.key === "ArrowUp" && !box.hidden && n) { e.preventDefault(); active = (active - 1 + n) % n; paint(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        const q = input.value.trim();
        if (active >= 0 && !box.hidden) pick(active);
        else if (q.length >= MIN) { close(); input.blur(); go(searchHref(q)); }
      }
      else if (e.key === "Escape") { e.preventDefault(); if (!box.hidden) close(); else { input.value = ""; input.blur(); } }
    });
    box.addEventListener("mousedown", e => e.preventDefault());
    box.addEventListener("click", e => { const b = e.target.closest("[data-i]"); if (b) pick(Number(b.dataset.i)); });
    input.addEventListener("blur", () => setTimeout(close, 120));
    $("#top-search").addEventListener("submit", e => e.preventDefault());
    document.addEventListener("keydown", e => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target;
      if (t && t.closest && t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog")) return;
      e.preventDefault();
      input.focus();
      input.select();
    });
  }

  // ----- results page: every group the role can read, up to PAGE_LIMIT each; ?type= narrows to one group -----
  const resultRow = (g, it, q) => {
    const href = it.href || (g.type === "activity" ? "" : searchHref(q, g.type));
    const title = href ? `<a href="${esc(href)}">${esc(it.title)}</a>` : `<span class="strong">${esc(it.title)}</span>`;
    return `<li><div class="grow">${title}${it.sub ? `<div class="line2">${esc(it.sub)}</div>` : ""}</div><span class="badge">${esc(KIND[g.type] || "")}</span></li>`;
  };
  const groupCard = (g, q, narrowed) => {
    const more = !narrowed && g.total > g.items.length ? `<a class="btn ghost sm" href="${esc(searchHref(q, g.type))}">See all ${esc(A.fmtNum(g.total))}</a>` : "";
    const sub = g.type === "activity" && g.scope === "mine" ? "Your own entries" : g.total > g.items.length ? `${A.fmtNum(g.items.length)} of ${A.fmtNum(g.total)}` : A.plural(g.total, "match", "matches");
    return `<section class="card search-group" aria-labelledby="sg-${esc(g.type)}"><div class="card-head"><h2 id="sg-${esc(g.type)}">${esc(g.label)} <span class="sub">${esc(sub)}</span></h2>${more}</div>
      ${g.items.length ? `<ul class="rows">${g.items.map(it => resultRow(g, it, q)).join("")}</ul>` : `<p class="muted small">No ${esc(g.label.toLowerCase())} match.</p>`}</section>`;
  };

  A.views.search = {
    title: "Search",
    async render(el) {
      const p = hashQuery(), q = (p.get("q") || "").trim(), type = KIND[p.get("type") || ""] ? p.get("type") : "";
      const input = $("#top-search-q");
      if (input && document.activeElement !== input) input.value = q;
      // LEGACY_FEATURES=search-blurb: #49 “Partners, contacts…” copy (default stays “Records and activity…”).
      const blurb = (A.legacy && A.legacy("search-blurb"))
        ? "Partners, contacts, pursuits and activity you can see."
        : "Records and activity you can see.";
      const head = `<div class="page-head"><div><h1>Search</h1><p>${blurb}${q ? ` Results for “${esc(q)}”.` : ""}</p></div>${type ? `<div class="actions"><a class="btn ghost" href="${esc(searchHref(q))}">${icon("back")}All result types</a></div>` : ""}</div>`;
      if (q.length < MIN) {
        el.innerHTML = `${head}<div class="card">${A.ui.empty("search", "Type at least two characters", "Use the search box at the top. Press / to jump to it from anywhere.")}</div>`;
        return;
      }
      el.innerHTML = `${head}<div class="card"><p class="muted">Searching…</p></div>`;
      let data;
      try {
        data = await fetchResults(q, PAGE_LIMIT, type);
      } catch (err) {
        if (A.route() !== "search" || hashQuery().get("q") !== p.get("q")) return;
        const msg = A.ui.errorText ? A.ui.errorText(err) : (err && err.message) || "Search failed.";
        el.innerHTML = head + (A.ui.errorCard ? A.ui.errorCard(msg) : `<div class="card"><p>${esc(msg)}</p><button type="button" class="btn" data-action="retry">${icon("reset")}Try again</button></div>`);
        A.announce("Search failed.");
        return;
      }
      if (A.route() !== "search" || hashQuery().get("q") !== p.get("q")) return;
      const total = data.groups.reduce((s, g) => s + g.total, 0);
      el.innerHTML = head + (total
        ? `<div class="search-results">${data.groups.filter(g => g.total || type).map(g => groupCard(g, q, !!type)).join("")}</div>`
        : `<div class="card">${A.ui.empty("search", `No matches for “${q}”`, "Check the spelling, or try a shorter word or part of a name.")}</div>`);
      A.announce(total ? `${A.plural(total, "result")} for ${q}.` : "No matches.");
    }
  };

  bindTopSearch();
})();
