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
    // The long hint would be cut off on a phone.
    if (window.matchMedia && window.matchMedia("(max-width: 760px)").matches) input.placeholder = "Search";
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

  // ----- results page: a card per match, tabs that narrow to one type (?type=), and saved views at the side -----
  const KIND_ICON = { __proto__: null, pursuits: "board", partners: "partners", contacts: "user", clients: "grid", followups: "checkCircle", responses: "timer", roadmap: "roadmap", files: "doc", activity: "log" };
  /** `text` with each search word in <mark>. Text and matches are escaped piece by piece, so markup in either stays text. */
  const highlight = (text, q) => {
    const terms = String(q || "").split(/\s+/).filter(Boolean).slice(0, 5).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const t = String(text == null ? "" : text);
    if (!terms.length) return esc(t);
    return t.split(new RegExp(`(${terms.sort((a, b) => b.length - a.length).join("|")})`, "gi")).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join("");
  };
  A.highlightMatches = highlight;
  const resultCard = (g, it, q) => {
    const href = it.href || (g.type === "activity" ? "" : searchHref(q, g.type));
    const title = href ? `<a href="${esc(href)}">${highlight(it.title, q)}</a>` : `<span class="strong">${highlight(it.title, q)}</span>`;
    // A pursuit's stage comes at the end of its subtitle; show it as the usual stage pill.
    const rec = g.type === "pursuits" && A.get ? A.get("pursuit", it.id) : null, stage = rec && A.ui.stageDot ? rec.stage : "";
    const sub = stage && String(it.sub || "").endsWith(stage) ? it.sub.slice(0, -stage.length).replace(/ · $/, "") : it.sub;
    return `<li class="card sr-card"><span class="sr-ic" aria-hidden="true">${icon(KIND_ICON[g.type] || "search")}</span><div class="grow"><div class="sr-title">${title}${stage ? A.ui.stageDot(stage) : ""}</div><div class="line2">${esc(KIND[g.type] || "")}${sub ? ` · ${highlight(sub, q)}` : ""}</div></div></li>`;
  };
  const groupHtml = (g, q, narrowed) => {
    const more = !narrowed && g.total > g.items.length ? `<a class="btn ghost sm" href="${esc(searchHref(q, g.type))}">See all ${esc(A.fmtNum(g.total))}</a>` : "";
    const sub = g.type === "activity" && g.scope === "mine" ? "Your own entries" : g.total > g.items.length ? `${A.fmtNum(g.items.length)} of ${A.fmtNum(g.total)}` : A.plural(g.total, "match", "matches");
    return `<section class="search-group" aria-labelledby="sg-${esc(g.type)}"><div class="sr-head"><h2 id="sg-${esc(g.type)}">${esc(g.label)} <span class="sub">${esc(sub)}</span></h2>${more}</div>
      ${g.items.length ? `<ul class="sr-list">${g.items.map(it => resultCard(g, it, q)).join("")}</ul>` : `<div class="card"><p class="muted small">No ${esc(g.label.toLowerCase())} match.</p></div>`}</section>`;
  };

  A.views.search = {
    title: "Search",
    async render(el) {
      const p = hashQuery(), q = (p.get("q") || "").trim(), type = KIND[p.get("type") || ""] ? p.get("type") : "";
      const input = $("#top-search-q");
      if (input && document.activeElement !== input) input.value = q;
      const blurb = "Records and activity you can see.";
      const head = `<div class="page-head"><div><h1>Search</h1><p>${blurb}${q ? ` Results for “${esc(q)}”.` : ""}</p></div></div>
        <form class="sr-form" role="search" aria-label="Search page"><div class="search-in">${icon("search")}<input type="search" name="q" maxlength="80" aria-label="Search for" placeholder="Search records and activity" value="${esc(q)}"></div><button type="submit" class="btn">Search</button></form>`;
      const side = A.savedViewsCard ? A.savedViewsCard() : "";
      const page = main => `${head}<div class="${side ? "sr-page" : ""}">${side ? `<aside class="sr-side" aria-label="Saved views">${side}</aside>` : ""}<div class="sr-main">${main}</div></div>`;
      const show = main => {
        el.innerHTML = page(main);
        const form = el.querySelector && el.querySelector(".sr-form");
        if (!form) return;
        form.addEventListener("submit", e => { e.preventDefault(); const next = form.elements.q.value.trim(); if (next.length >= MIN) go(searchHref(next, type)); else form.elements.q.focus(); });
        const aside = el.querySelector(".sr-side");
        if (aside) aside.addEventListener("click", e => { const b = e.target.closest("[data-ss-open]"); if (b) A.openSavedView(b.dataset.ssOpen); });
      };
      if (q.length < MIN) {
        show(`<div class="card">${A.ui.empty("search", "Type at least two characters", "Press / to jump to the search box at the top from anywhere.")}</div>`);
        return;
      }
      show(`<div class="card"><p class="muted">Searching…</p></div>`);
      const stale = () => A.route() !== "search" || (hashQuery().get("q") || "").trim() !== q;
      let data;
      // Every type is fetched even when one is chosen, so the tabs can show how many matches each has.
      try {
        data = await fetchResults(q, PAGE_LIMIT);
      } catch (err) {
        if (stale()) return;
        const msg = A.ui.errorText ? A.ui.errorText(err) : (err && err.message) || "Search failed.";
        show(A.ui.errorCard ? A.ui.errorCard(msg) : `<div class="card"><p>${esc(msg)}</p><button type="button" class="btn" data-action="retry">${icon("reset")}Try again</button></div>`);
        A.announce("Search failed.");
        return;
      }
      if (stale()) return;
      const total = data.groups.reduce((s, g) => s + g.total, 0);
      if (!total) {
        show(`<div class="card">${A.ui.empty("search", `No matches for “${q}”`, "Check the spelling, or try a shorter word or part of a name.")}</div>`);
        A.announce("No matches.");
        return;
      }
      const bodyFor = key => data.groups.filter(g => (key ? g.type === key : g.total)).map(g => groupHtml(g, q, !!key)).join("");
      const now = data.groups.some(g => g.type === type) ? type : "";
      const tabs = A.ui.tabs ? `<div class="tabs-row">${A.ui.tabs({ id: "sr-tabs", label: "Result types", selected: now || "all", panel: "sr-results",
        tabs: [{ key: "all", label: "All", count: total }].concat(data.groups.map(g => ({ key: g.type, label: g.label, count: g.total }))) })}</div>` : "";
      show(`${tabs}<div class="search-results" id="sr-results"${tabs ? ` role="tabpanel" aria-labelledby="sr-tabs-${esc(now || "all")}"` : ""}>${bodyFor(now)}</div>`);
      const list = el.querySelector && el.querySelector("#sr-tabs");
      if (list) A.ui.bindTabs(list, key => {
        history.replaceState(null, "", searchHref(q, key === "all" ? "" : key));
        el.querySelector("#sr-results").innerHTML = bodyFor(key === "all" ? "" : key);
      });
      A.announce(`${A.plural(total, "result")} for ${q}.`);
    }
  };

  bindTopSearch();
})();
