// Batch 3 command bar: Cmd+K (Mac) / Ctrl+K (elsewhere) opens one box to jump to a page, start something new, or search
// any record. Pages are the rail destinations this user can already reach (A.navDestinations), creates are the Quick
// Create items they are allowed (same handlers, same New dialogs), and records come from the existing GET /api/search
// (role checks and the contact silo stay on the server). The keys never take over while someone is typing in a field
// or working in a dialog. All server and user text goes through esc().
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;
  const MIN = 2, LIMIT = 5, DEBOUNCE = 150;
  const KIND = {
    __proto__: null,
    pursuits: "Pursuit", partners: "Partner", contacts: "Contact", clients: "Client",
    followups: "Follow-up", responses: "Respond-by", roadmap: "Roadmap", files: "File", activity: "Activity"
  };
  const KIND_ICON = { __proto__: null, pursuits: "board", partners: "partners", contacts: "user", clients: "partners", followups: "checkCircle", responses: "timer", roadmap: "roadmap", files: "doc", activity: "log" };
  // Extra words so "pursuits", "rfi" or "deadlines" still find the right page.
  const PAGE_WORDS = {
    __proto__: null,
    home: "welcome today start dashboard overview kpi", proposals: "proposal writing responses", pipeline: "pipeline opportunities board timeline table", respond: "respond by rfi sources sought deadlines",
    followups: "follow ups tasks reminders", calendar: "deadlines dates schedule", clients: "accounts", partners: "teaming companies",
    contacts: "people", activity: "log history", settings: "admin users", account: "password mfa security"
  };
  const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
  const searchHref = q => `#/search?${new URLSearchParams({ q })}`;
  const go = href => { if (location.hash === href) A.render(); else location.hash = href; };
  const isMac = () => {
    const nav = typeof navigator !== "undefined" ? navigator : {};
    return /Mac|iPhone|iPad|iPod/i.test(String((nav.userAgentData && nav.userAgentData.platform) || nav.platform || ""));
  };
  const modKey = e => (isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
  const isK = e => !!e && String(e.key || "").toLowerCase() === "k" && !e.altKey && !e.shiftKey && modKey(e);

  const st = { open: false, dlg: null, input: null, list: null, status: null, opener: null, items: [], active: 0, activeKey: "", seq: 0, timer: 0, results: null };

  /** True when Cmd/Ctrl+K should open the bar for this keydown (never while typing in a field or inside a dialog). */
  function shouldOpen(e) {
    if (!isK(e) || e.defaultPrevented || st.open || !A.db || !A.user) return false;
    if (document.querySelector && document.querySelector("dialog[open]")) return false;
    const t = e.target;
    if (t && t.closest) {
      if (t.closest("dialog, [role='dialog'], [aria-modal='true']")) return false;
      const field = t.closest(EDITABLE);
      if (field) return false;
    }
    return true;
  }

  function pages() {
    const out = [];
    const add = (id, label, ic, href) => { if (Object.prototype.hasOwnProperty.call(A.views || {}, id)) out.push({ id, label, icon: ic, href: href || `#/${id}` }); };
    for (const [id, label, ic, href, view] of typeof A.navDestinations === "function" ? A.navDestinations() : []) add(view || id, label, ic, href);
    add("account", "Account security", "lock");
    return out;
  }
  // Same list and gate as the Create menu: nothing at all without the create permission.
  function creates() {
    if (!A.can || !A.can("create") || typeof A.quickCreateItems !== "function") return [];
    const actions = A.actions || {};
    return A.quickCreateItems().filter(([id]) => Object.prototype.hasOwnProperty.call(actions, id)).map(([id, label, ic]) => ({ id, label, icon: ic }));
  }

  function groups(q) {
    const out = [];
    const pg = pages().filter(p => A.matches(q, p.label, PAGE_WORDS[p.id] || ""));
    if (pg.length) out.push({ label: "Go to", items: pg.map(p => ({ type: "page", key: `page:${p.href}`, title: p.label, icon: p.icon, kind: "Page", href: p.href })) });
    const cr = creates().filter(c => A.matches(q, c.label, "new add create"));
    if (cr.length) out.push({ label: "Create", items: cr.map(c => ({ type: "create", key: `create:${c.id}`, title: c.label, icon: c.icon, kind: "Create", action: c.id })) });
    if (q.length < MIN) return out;
    const res = st.results && st.results.q === q ? st.results : null;
    if (res && res.data) {
      for (const g of res.data.groups || []) {
        // Rows without a link (some activity lines) are left out: every option here must open something.
        const its = (g.items || []).filter(it => typeof it.href === "string" && it.href.startsWith("#/"));
        // Partner sub-lines can carry registration ids; the bar shows the partner name only.
        if (its.length) out.push({ label: g.label, items: its.map(it => ({ type: "record", key: `rec:${it.href}:${it.id}`, title: it.title, sub: g.type === "partners" ? "" : it.sub || "", kind: KIND[g.type] || "", icon: KIND_ICON[g.type] || "", href: it.href })) });
      }
    }
    out.push({ label: "", items: [{ type: "all", key: "all", title: `See all results for “${q}”`, icon: "search", kind: "", href: searchHref(q) }] });
    return out;
  }

  function paintActive() {
    const opts = Array.from(st.list.querySelectorAll('[role="option"]'));
    opts.forEach((o, i) => { const on = i === st.active; o.classList.toggle("active", on); o.setAttribute("aria-selected", String(on)); });
    if (st.items[st.active]) {
      st.input.setAttribute("aria-activedescendant", `cmdk-opt-${st.active}`);
      const el = opts[st.active];
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
    } else st.input.removeAttribute("aria-activedescendant");
  }

  function move(i) {
    st.active = i;
    st.activeKey = st.items[i] ? st.items[i].key : "";
    paintActive();
  }

  function paint() {
    if (!st.open) return;
    const q = st.input.value.trim();
    const gs = groups(q);
    st.items = [];
    st.list.innerHTML = gs.map((g, gi) => {
      const head = g.label ? `<div class="cmdk-head" id="cmdk-g-${esc(gi)}">${esc(g.label)}</div>` : "";
      const label = g.label ? `aria-labelledby="cmdk-g-${esc(gi)}"` : 'aria-label="All results"';
      return `<div class="cmdk-group" role="group" ${label}>${head}${g.items.map(it => {
        const i = st.items.push(it) - 1;
        return `<div class="cmdk-opt" role="option" id="cmdk-opt-${esc(i)}" data-i="${esc(i)}" aria-selected="false">${it.icon ? `<span class="cmdk-ico" aria-hidden="true">${icon(it.icon)}</span>` : ""}<span class="cmdk-text"><span class="cmdk-title">${esc(it.title)}</span>${it.sub ? `<span class="cmdk-sub">${esc(it.sub)}</span>` : ""}</span>${it.kind ? `<span class="cmdk-kind">${esc(it.kind)}</span>` : ""}</div>`;
      }).join("")}</div>`;
    }).join("");
    // Results arriving later keep the row the person arrowed to; otherwise the first row is active (Enter opens it).
    const keep = st.activeKey ? st.items.findIndex(it => it.key === st.activeKey) : -1;
    st.active = keep >= 0 ? keep : 0;
    paintActive();
    const res = st.results && st.results.q === q ? st.results : null;
    if (q.length >= MIN && res && res.error) {
      st.status.innerHTML = `<span>${esc(res.error)}</span> <button type="button" class="btn ghost sm cmdk-retry">${icon("reset")}Retry</button>`;
    } else if (q.length >= MIN && !res) {
      st.status.textContent = "Searching…";
    } else if (q.length >= MIN && res && res.data && !st.items.some(it => it.type === "record")) {
      st.status.textContent = `No records match “${q}”.`;
    } else st.status.textContent = "";
  }

  function search() {
    const q = st.input.value.trim(), mine = ++st.seq;
    if (q.length < MIN) return;
    A.api("GET", `/api/search?${new URLSearchParams({ q, limit: String(LIMIT) })}`)
      .then(data => {
        if (mine !== st.seq || !st.open) return;
        st.results = { q, data };
        paint();
        const n = (data.groups || []).reduce((s, g) => s + (g.items || []).filter(it => it.href).length, 0);
        if (A.announce) A.announce(n ? `${A.plural(n, "record")} found. Use arrow keys to choose.` : "No matching records.");
      })
      .catch(err => {
        if (mine !== st.seq || !st.open) return;
        const msg = A.ui && A.ui.errorText ? A.ui.errorText(err) : (err && err.message) || "Search failed.";
        st.results = { q, error: `Search failed: ${msg}` };
        paint();
        if (A.announce) A.announce("Search failed.");
      });
  }
  function onInput() {
    clearTimeout(st.timer);
    st.activeKey = "";
    paint();
    if (st.input.value.trim().length >= MIN) st.timer = setTimeout(search, DEBOUNCE);
    else st.seq++;
  }

  function close(restore = true) {
    if (!st.open) return;
    st.open = false;
    clearTimeout(st.timer);
    st.seq++;
    const dlg = st.dlg, opener = st.opener;
    st.dlg = st.input = st.list = st.status = null;
    if (dlg) {
      if (dlg.open && typeof dlg.close === "function") { try { dlg.close(); } catch (e) { /* already closed */ } }
      if (A.placeLive) A.placeLive(); // the toasts sit in the open dialog: take them out before it goes
      dlg.remove();
    }
    if (A.placeLive) A.placeLive();
    if (restore) {
      if (opener && opener.isConnected && opener.focus) opener.focus();
      else if (A.restoreFocus) A.restoreFocus(opener);
    }
  }

  function pick(i) {
    const it = st.items[i];
    if (!it) return;
    // Focus goes back where it was first, so a New dialog (or the next page) hands it back to a real control.
    close(true);
    if (it.type === "create") {
      const fn = A.actions && Object.prototype.hasOwnProperty.call(A.actions, it.action) ? A.actions[it.action] : null;
      if (fn) fn();
      return;
    }
    go(it.href);
  }

  function trapTab(e) {
    const f = Array.from(st.dlg.querySelectorAll("input, button:not([disabled])")).filter(el => !el.hidden);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1], at = document.activeElement;
    if (!st.dlg.contains(at)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  function open() {
    if (st.open) return;
    st.opener = document.activeElement;
    st.results = null;
    st.active = 0;
    st.activeKey = "";
    const dlg = document.createElement("dialog");
    dlg.className = "cmdk";
    dlg.setAttribute("aria-label", "Command bar");
    dlg.innerHTML = `<div class="cmdk-card">
        <div class="cmdk-field"><span class="cmdk-field-ico" aria-hidden="true">${icon("search")}</span><input type="text" class="cmdk-input" id="cmdk-input" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-autocomplete="list" aria-label="Search records, go to a page, or create something" placeholder="Search, go to a page, or create…" maxlength="80" autocomplete="off" spellcheck="false"><kbd class="cmdk-esc" aria-hidden="true">Esc</kbd></div>
        <div class="cmdk-list" id="cmdk-list" role="listbox" aria-label="Pages, actions and records"></div>
        <div class="cmdk-status small" role="status" aria-live="polite"></div>
        <p class="cmdk-hint small" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></p>
      </div>`;
    document.body.appendChild(dlg);
    st.dlg = dlg;
    st.input = dlg.querySelector(".cmdk-input");
    st.list = dlg.querySelector(".cmdk-list");
    st.status = dlg.querySelector(".cmdk-status");
    st.open = true;
    if (typeof dlg.showModal === "function") { try { dlg.showModal(); } catch (e) { dlg.setAttribute("open", ""); } } else dlg.setAttribute("open", "");
    if (A.placeLive) A.placeLive();

    st.input.addEventListener("input", onInput);
    dlg.addEventListener("keydown", e => {
      const n = st.items.length;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (isK(e)) { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === "Tab") trapTab(e);
      else if (e.target !== st.input) return;
      else if (e.key === "ArrowDown" && n) { e.preventDefault(); move((st.active + 1) % n); }
      else if (e.key === "ArrowUp" && n) { e.preventDefault(); move((st.active - 1 + n) % n); }
      else if (e.key === "Enter") { e.preventDefault(); pick(st.active); }
    });
    // Native Esc on a modal dialog: close through the same path so focus is restored.
    dlg.addEventListener("cancel", e => { e.preventDefault(); close(true); });
    dlg.addEventListener("close", () => { if (st.dlg === dlg) close(false); });
    dlg.addEventListener("mousedown", e => { if (e.target && e.target.closest && e.target.closest('[role="option"]')) e.preventDefault(); });
    dlg.addEventListener("click", e => {
      if (e.target === dlg) { close(true); return; }
      const opt = e.target.closest && e.target.closest('[role="option"]');
      if (opt) { pick(Number(opt.dataset.i)); return; }
      if (e.target.closest && e.target.closest(".cmdk-retry")) { st.results = null; paint(); st.input.focus(); search(); }
    });
    paint();
    st.input.focus();
  }

  document.addEventListener("keydown", e => {
    if (!shouldOpen(e)) return;
    e.preventDefault();
    open();
  });

  A.commandBar = { open, close, shouldOpen, isOpen: () => st.open, groups };
})();
