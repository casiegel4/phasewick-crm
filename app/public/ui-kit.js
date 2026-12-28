/* Phasewick UI kit (design spec 4.x, 7.3): tabs, filter chips, tag, card, timeline, panel and stepper.
   Plain browser JS on window.App.ui, loaded after core.js and before client.js. Every function that
   returns markup returns a string and passes every caller-supplied text through App.esc(). The
   parameters named *Html (body, footer, actions, tags) are trusted markup the caller already built with esc(). */
(function () {
  "use strict";
  const A = window.App;
  const ui = (A.ui = A.ui || {});
  const esc = s => A.esc(s);
  const ic = (name, cls) => (A.icon ? A.icon(name, cls) : "");
  const num = n => (A.fmtNum ? A.fmtNum(n) : String(n));
  let seq = 0;
  const nid = p => `${p}-${++seq}`;
  const when = f => (window.requestAnimationFrame || (g => g()))(f);

  /* ---------- tag (4.4) ---------- */
  const TONES = ["ok", "info", "warn", "bad", "neutral"];
  ui.TONES = TONES;
  ui.tag = (label, o = {}) => {
    const cls = ["tag", o.ai ? "ai" : TONES.includes(o.tone) ? o.tone : "neutral"];
    if (o.hollow) cls.push("hollow");
    if (o.plain) cls.push("plain");
    return `<span class="${esc(cls.join(" "))}"${o.title ? ` title="${esc(o.title)}"` : ""}>${esc(label)}</span>`;
  };
  // Pursuit stage to tone, one object so a stage is never colored two ways (4.4).
  ui.STAGE_TONE = { __proto__: null,
    Identified: { tone: "neutral" }, Qualifying: { tone: "neutral" }, Capture: { tone: "info" }, Proposal: { tone: "info" },
    Submitted: { tone: "warn" }, "Pending Award": { tone: "warn" }, Won: { tone: "ok" }, Lost: { tone: "bad" }, "No-bid": { tone: "neutral", hollow: true },
    Discovery: { tone: "neutral" }, "White Paper": { tone: "neutral" }, "Pitch/Demo": { tone: "info" }, "Solution Brief/RFP": { tone: "info" },
    Negotiation: { tone: "warn" }, "Prototype Award": { tone: "ok" }, "Follow-on Production": { tone: "ok" },
  };
  // The stage as a dot and its name, for tables and lists where a filled pill on every row would be noise. Open stages
  // darken step by step toward submission, so the column reads as progress; closed ones keep their outcome's color.
  ui.STAGE_STEP = { __proto__: null, Identified: 1, Qualifying: 2, Capture: 3, Proposal: 4, Submitted: 5, "Pending Award": 5,
    Discovery: 1, "White Paper": 2, "Pitch/Demo": 3, "Solution Brief/RFP": 4, Negotiation: 5 };
  ui.stageDot = stage => `<span class="${esc(`stage-dot ${ui.STAGE_STEP[stage] ? `st-${ui.STAGE_STEP[stage]}` : (ui.STAGE_TONE[stage] || { tone: "neutral" }).tone}`)}">${esc(stage)}</span>`;
  // A match score as a ring with its number in the middle. `after` is trusted HTML for screen readers.
  const RING = 103.67; // 2 * pi * 16.5, the circle's length
  ui.scoreRing = (total, after = `<span class="sr-only"> out of 100</span>`) => {
    const has = total !== null && total !== undefined, n = has ? Math.max(0, Math.min(100, Number(total) || 0)) : 0;
    return `<span class="${esc(`fit-ring${n >= 91 ? " is-top" : n >= 80 ? " is-good" : ""}`)}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="fit-ring-track" cx="18" cy="18" r="16.5"/>${n ? `<circle class="fit-ring-arc" cx="18" cy="18" r="16.5" stroke-dasharray="${esc(Math.round((RING * n) / 10) / 10)} ${esc(RING)}" transform="rotate(-90 18 18)"/>` : ""}</svg><span class="fit-ring-n">${esc(has ? total : "–")}${after}</span></span>`;
  };
  ui.stageTag = stage => ui.tag(stage, ui.STAGE_TONE[stage] || { tone: "neutral" });

  /* ---------- tabs (4.2): role=tablist, roving tabindex, arrows/Home/End ---------- */
  // tabs: [{ key, label, count?, panel? }]; panel: id of the role="tabpanel" element the tabs control (a tab's own panel wins).
  ui.tabs = ({ id, label, tabs, selected, panel }) => {
    const sel = tabs.some(t => t.key === selected) ? selected : "";
    const tabbable = sel || (tabs[0] && tabs[0].key);
    return `<div class="view-tabs" role="tablist" id="${esc(id)}" aria-label="${esc(label)}">${tabs.map(t => {
      const on = t.key === sel, pid = t.panel || panel;
      return `<button type="button" role="tab" id="${esc(id)}-${esc(t.key)}" data-tab="${esc(t.key)}" aria-selected="${esc(on)}" tabindex="${esc(t.key === tabbable ? 0 : -1)}"${pid ? ` aria-controls="${esc(pid)}"` : ""}>${esc(t.label)}${t.count == null ? "" : ` <span class="n">${esc(num(t.count))}</span>`}</button>`;
    }).join("")}</div>`;
  };
  // Wires a tablist built by ui.tabs. Arrow keys move focus and select (automatic activation); Home/End jump.
  ui.bindTabs = (list, onSelect) => {
    const all = () => Array.from(list.querySelectorAll('[role="tab"]'));
    const labelPanel = tab => {
      const pid = tab && tab.getAttribute("aria-controls"), p = pid && document.getElementById(pid);
      if (!p) return;
      if (tab) p.setAttribute("aria-labelledby", tab.id); else p.removeAttribute("aria-labelledby");
    };
    // Marks one tab selected (or none), without calling onSelect. With none, the first tab stays the tab stop.
    const mark = key => {
      const tabs = all(), cur = tabs.find(t => t.dataset.tab === key) || null;
      tabs.forEach(t => { t.setAttribute("aria-selected", String(t === cur)); t.tabIndex = t === (cur || tabs[0]) ? 0 : -1; });
      const pid = (cur || tabs[0]) && (cur || tabs[0]).getAttribute("aria-controls"), p = pid && document.getElementById(pid);
      if (p) { if (cur) p.setAttribute("aria-labelledby", cur.id); else p.removeAttribute("aria-labelledby"); }
      return cur;
    };
    const choose = (tab, focus) => {
      mark(tab.dataset.tab);
      if (focus) tab.focus();
      if (onSelect) onSelect(tab.dataset.tab, tab);
    };
    const tabOf = e => e.target && e.target.closest ? e.target.closest('[role="tab"]') : null;
    list.addEventListener("click", e => { const t = tabOf(e); if (t && list.contains(t)) choose(t, false); });
    list.addEventListener("keydown", e => {
      const t = tabOf(e);
      if (!t || e.altKey || e.ctrlKey || e.metaKey) return;
      const tabs = all(), i = tabs.indexOf(t), n = tabs.length;
      const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      choose(tabs[to], true);
    });
    return {
      setSelected: key => { mark(key); },
      setCounts: counts => all().forEach(t => {
        if (!(t.dataset.tab in counts)) return;
        let n = t.querySelector(".n");
        if (!n) { n = document.createElement("span"); n.className = "n"; t.appendChild(n); }
        n.textContent = num(counts[t.dataset.tab]);
      }),
    };
  };

  /* ---------- filter chips (4.2): a select or toggle styled as a chip, with a clear x on a set chip ---------- */
  // item: { key, label, value, options: [string | { value, label }], allLabel } for a select chip,
  //       { key, label, type: "toggle", checked, hint } for a toggle chip. key is the data-filter name.
  //       { key, label, type: "text", value } for a "contains" chip; { label, type: "range", input: "number" | "date", min: { key, value }, max: { key, value } }
  //       for a from/to chip whose two inputs are separate filters.
  const clearX = (key, label, set) => `<button type="button" class="fchip-x" data-chip-clear="${esc(key)}" aria-label="${esc(`Clear ${label} filter`)}"${set ? "" : " hidden"}>${ic("x")}</button>`;
  const chipHTML = it => {
    if (it.type === "toggle") {
      return `<label class="fchip fchip-toggle${it.checked ? " is-set" : ""}"><input type="checkbox" data-filter="${esc(it.key)}"${it.checked ? " checked" : ""}><span>${esc(it.label)}${it.hint ? `<span class="sr-only"> ${esc(it.hint)}</span>` : ""}</span></label>`;
    }
    if (it.type === "text") {
      const set = !!it.value;
      return `<span class="fchip fchip-input${set ? " is-set" : ""}" data-chip="${esc(it.key)}"><span class="fchip-lbl" aria-hidden="true">${esc(it.label)}:</span>` +
        `<input type="search" data-filter="${esc(it.key)}" aria-label="${esc(`${it.label} contains`)}" placeholder="contains" maxlength="200" value="${esc(it.value || "")}">${clearX(it.key, it.label, set)}</span>`;
    }
    if (it.type === "range") {
      const set = !!(it.min.value || it.max.value), type = it.input === "date" ? "date" : "number";
      const inp = (b, word) => `<input type="${esc(type)}" data-filter="${esc(b.key)}" aria-label="${esc(`${it.label} ${word}`)}" value="${esc(b.value || "")}"${type === "number" ? ' step="any"' : ""}>`;
      return `<span class="fchip fchip-input fchip-range${set ? " is-set" : ""}" data-chip="${esc(it.min.key)}"><span class="fchip-lbl" aria-hidden="true">${esc(it.label)}:</span>` +
        `${inp(it.min, "from")}<span class="fchip-sep" aria-hidden="true">to</span>${inp(it.max, "to")}${clearX(it.min.key, it.label, set)}</span>`;
    }
    const set = it.value != null && it.value !== "";
    const opts = (it.options || []).map(o => (typeof o === "string" ? { value: o, label: o } : o));
    return `<span class="fchip${set ? " is-set" : ""}" data-chip="${esc(it.key)}"><span class="fchip-lbl" aria-hidden="true">${esc(it.label)}:</span>` +
      `<select data-filter="${esc(it.key)}" aria-label="${esc(it.label)}"><option value="">${esc(it.allLabel || "All")}</option>${opts.map(o => `<option value="${esc(o.value)}"${o.value === it.value ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>` +
      `${clearX(it.key, it.label, set)}</span>`;
  };
  ui.chips = items => items.map(chipHTML).join("");
  // Keeps chip look in step with the controls, and the x clears one filter through the normal input event.
  ui.bindChips = root => {
    const sync = () => {
      root.querySelectorAll("[data-chip]").forEach(c => {
        const set = Array.from(c.querySelectorAll("select, input")).some(x => x.value !== "");
        c.classList.toggle("is-set", set);
        const x = c.querySelector("[data-chip-clear]");
        if (x) x.hidden = !set;
      });
      root.querySelectorAll(".fchip-toggle").forEach(c => { const i = c.querySelector("input"); c.classList.toggle("is-set", !!(i && i.checked)); });
    };
    root.addEventListener("input", sync);
    root.addEventListener("change", sync);
    root.addEventListener("filters-reset", sync);
    root.addEventListener("click", e => {
      const x = e.target && e.target.closest ? e.target.closest("[data-chip-clear]") : null;
      if (!x) return;
      const ctls = Array.from(x.closest("[data-chip]").querySelectorAll("select, input"));
      ctls.forEach(c => { c.value = ""; c.dispatchEvent(new window.Event("input", { bubbles: true })); });
      ctls[0].focus();
    });
    sync();
    return sync;
  };

  /* ---------- card (4.10) ---------- */
  // { id, title, sub, actionsHtml, bodyHtml, footerHtml, collapsible, open }. The title is a heading that labels the section;
  // a collapsible card puts a chevron button with aria-expanded/aria-controls inside that heading (wired by ui.bindCards).
  ui.card = o => {
    const id = o.id || nid("card"), bid = `${id}-body`, open = o.open !== false;
    const title = o.collapsible
      ? `<button type="button" class="card-toggle" data-card-toggle aria-expanded="${esc(open)}" aria-controls="${esc(bid)}">${ic("chevronDown")}<span>${esc(o.title)}</span></button>`
      : esc(o.title);
    return `<section class="card ui-card${o.collapsible ? " is-collapsible" : ""}" id="${esc(id)}" aria-labelledby="${esc(id)}-t"><header class="card-head"><h2 class="card-title" id="${esc(id)}-t">${title}</h2>${o.sub ? `<span class="sub">${esc(o.sub)}</span>` : ""}${o.actionsHtml ? `<div class="card-actions">${o.actionsHtml}</div>` : ""}</header>` +
      `<div class="card-body" id="${esc(bid)}"${open ? "" : " hidden"}>${o.bodyHtml || ""}</div>${o.footerHtml ? `<footer class="card-foot">${o.footerHtml}</footer>` : ""}</section>`;
  };
  // Collapse toggles inside root. Enter is handled on keydown and Space on keyup, each with preventDefault, so the button's
  // native keyboard click cannot toggle a second time; pointer and screen-reader activation arrive as a plain click.
  ui.bindCards = root => {
    const toggleOf = e => (e.target && e.target.closest ? e.target.closest("[data-card-toggle]") : null);
    const flip = b => {
      const open = b.getAttribute("aria-expanded") !== "true";
      b.setAttribute("aria-expanded", String(open));
      const body = document.getElementById(b.getAttribute("aria-controls"));
      if (body) body.hidden = !open;
    };
    root.addEventListener("click", e => { const b = toggleOf(e); if (b && root.contains(b)) flip(b); });
    root.addEventListener("keydown", e => {
      const b = toggleOf(e);
      if (!b || !root.contains(b) || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      if (e.key === "Enter") flip(b);
    });
    root.addEventListener("keyup", e => {
      const b = toggleOf(e);
      if (!b || !root.contains(b) || e.key !== " ") return;
      e.preventDefault();
      flip(b);
    });
  };

  /* ---------- folding cards (UX batch 2 D1: the dashboard) ---------- */
  // A phone is a narrow window, or a touch screen up to small-tablet width. Pipeline's phone CSS uses the same 720px edge.
  ui.PHONE_MQ = "(max-width: 720px), (pointer: coarse) and (max-width: 900px)";
  ui.isPhone = () => !!(window.matchMedia && window.matchMedia(ui.PHONE_MQ).matches);
  const readFold = key => {
    try { const v = JSON.parse(window.localStorage.getItem(key) || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
    catch (e) { return {}; }
  };
  const writeFold = (key, id, open) => {
    try { const v = readFold(key); v[id] = open ? 1 : 0; window.localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode or quota */ }
  };
  // cards: [{ section, wrap?, id, label, top }]. Everything in a card after its .card-head moves into one body that a
  // Show/Hide button at the end of the head discloses (aria-expanded + aria-controls). Nothing is removed, only hidden.
  // Defaults: a card whose body is an .empty state folds to one line that says what is empty ("Nothing waiting for a
  // response"); on a phone every card outside the top row (top: false) also starts folded. A person's own choice per card
  // is kept in localStorage under o.storageKey and wins over both defaults. Returns one controller per card;
  // setTop(top) re-applies the default after a saved layout moves cards, unless the person already chose.
  ui.foldCards = (cards, o = {}) => {
    const saved = o.storageKey ? readFold(o.storageKey) : {};
    const phone = o.phone != null ? !!o.phone : ui.isPhone();
    return (cards || []).map(c => {
      const sec = c && c.section;
      const kids = sec ? Array.from(sec.children) : [];
      const head = kids.find(k => k.classList && k.classList.contains("card-head"));
      if (!head || !c.id) return null;
      const body = document.createElement("div");
      body.className = "card-fold-body";
      body.id = `${c.id}-fold`;
      kids.forEach(k => { if (k !== head) body.appendChild(k); });
      sec.appendChild(body);
      const em = body.querySelector(".empty strong");
      const emptyText = em ? String(em.textContent || "").trim() : "";
      const label = String(c.label || "card");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "card-fold";
      btn.setAttribute("data-card-fold", "");
      btn.setAttribute("aria-controls", body.id);
      head.appendChild(btn);
      sec.classList.add("is-foldable");
      if (emptyText) sec.classList.add("is-empty");
      let chosen = Object.hasOwn(saved, c.id);
      const set = open => {
        btn.setAttribute("aria-expanded", String(open));
        body.hidden = !open;
        sec.classList.toggle("is-folded", !open);
        if (c.wrap && c.wrap.classList) c.wrap.classList.toggle("has-folded", !open);
        // Name: "Hide Recent activity", "Show Recent activity", or "Nothing waiting for a response, show Respond next".
        const shown = open ? "Hide" : emptyText || "Show";
        const rest = !open && emptyText ? `, show ${label}` : ` ${label}`;
        btn.innerHTML = `${ic("chevronDown")}<span class="card-fold-lbl">${esc(shown)}</span><span class="sr-only">${esc(rest)}</span>`;
      };
      const byDefault = top => !(emptyText || (phone && !top));
      set(chosen ? !!saved[c.id] : byDefault(!!c.top));
      btn.addEventListener("click", () => {
        const open = btn.getAttribute("aria-expanded") !== "true";
        chosen = true;
        set(open);
        if (o.storageKey) writeFold(o.storageKey, c.id, open);
      });
      return { id: c.id, button: btn, body, empty: !!emptyText, isOpen: () => btn.getAttribute("aria-expanded") === "true", setTop: top => { if (!chosen) set(byDefault(!!top)); } };
    }).filter(Boolean);
  };

  /* ---------- property list (4.5): label above value ---------- */
  // items: [{ label, html, copy? }]. html is trusted markup the caller built with esc(); copy is the plain value for the copy
  // button. Empty values are left out for read-only viewers. For editable records, emptyMode "toggle" (pursuit page)
  // hides "Not set" rows behind "Show empty fields"; the default still shows them so partner/contact pages stay as they are.
  const propRow = it => `<div class="prop"><dt>${esc(it.label)}</dt><dd>${it.html ? `<span class="prop-v">${it.html}</span>` : '<span class="not-set">Not set</span>'}${it.html && it.copy ? `<button type="button" class="icon-btn sm bare prop-copy" data-action="copy-value" data-copy="${esc(it.copy)}" data-what="${esc(it.label)}" aria-label="${esc(`Copy ${it.label.toLowerCase()}`)}" title="Copy">${ic("copy")}</button>` : ""}</dd></div>`;
  ui.props = (items, o = {}) => {
    const list = items || [];
    const filled = list.filter(it => it.html);
    const emptyRows = list.filter(it => !it.html);
    if (o.emptyMode === "toggle" && o.editable) {
      if (!filled.length && !emptyRows.length) return `<p class="muted small">${esc(o.empty || "Nothing recorded yet.")}</p>`;
      const main = filled.length ? `<dl class="prop-list">${filled.map(propRow).join("")}</dl>` : `<p class="muted small">${esc(o.empty || "Nothing recorded yet.")}</p>`;
      const more = emptyRows.length
        ? `<details class="prop-empty"><summary>Show empty fields (${esc(String(emptyRows.length))})</summary><dl class="prop-list prop-list-empty">${emptyRows.map(propRow).join("")}</dl></details>`
        : "";
      return main + more;
    }
    const rows = list.filter(it => it.html || o.editable);
    if (!rows.length) return `<p class="muted small">${esc(o.empty || "Nothing recorded yet.")}</p>`;
    return `<dl class="prop-list">${rows.map(propRow).join("")}</dl>`;
  };

  /* ---------- timeline (4.6): month-grouped, newest first ---------- */
  const TL_ICON = { __proto__: null, stage: "board", ai: "ai", create: "plus", edit: "edit", delete: "trash", note: "doc", import: "download" };
  const monthLabel = ym => {
    const [y, m] = ym.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  };
  const dayLabel = d => {
    const [y, m, dd] = d.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  };
  const isoDay = s => /^\d{4}-\d{2}-\d{2}/.test(String(s || ""));
  const dtAttr = s => String(s).replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T");
  // One entry. Only in-app record links (#/...) are rendered as links; anything else is dropped.
  const tlItem = r => {
    const day = isoDay(r.date) ? String(r.date).slice(0, 10) : "";
    const link = r.href && /^#\/[\w\-\/%.]+$/.test(String(r.href)) ? ` <a class="rec-link tl-link" href="${esc(r.href)}">${esc(r.linkText || "Open record")}</a>` : "";
    const who = r.by ? `<div class="tl-by">${r.avatar ? `<span class="avatar xs" aria-hidden="true">${esc(r.avatar)}</span>` : ""}${esc(r.by)}</div>` : "";
    const time = r.timeText && day ? `<time class="tl-time" datetime="${esc(dtAttr(r.date))}">${esc(r.timeText)}</time>` : day ? `<time class="tl-time" datetime="${esc(day)}">${esc(A.fmtDate ? A.fmtDate(day) : day)}</time>` : "";
    const label = r.label ? `<span class="badge tl-label ${esc(r.tone || "")}">${esc(r.label)}</span> ` : "";
    return `<li class="tl-item tl-${esc(r.type || "note")}"><span class="tl-ic" aria-hidden="true">${ic(TL_ICON[r.type] || "clock")}</span><div class="tl-main"><div class="tl-text">${label}${esc(r.text)}${link}</div>${r.extraHtml || ""}${who}</div>${time}</li>`;
  };
  // items: [{ date: ISO string, text, by?, type?, avatar?, label?, tone?, href?, linkText?, timeText?, extraHtml? }].
  // o.days adds a day sub-header inside each month. With o.id the list gets an Expand all / Collapse all button (ui.bindTimeline):
  // collapsed, each entry shows one line; expanded, the full text. extraHtml is trusted markup the caller built with esc().
  ui.timeline = (items, o = {}) => {
    const rows = (items || []).slice().sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    if (!rows.length) return `<p class="muted small tl-empty">${esc(o.empty || "No activity yet.")}</p>`;
    if (o.id) {
      const lid = `${o.id}-list`;
      return `<div class="tl-wrap" id="${esc(o.id)}"><div class="tl-toolbar"><button type="button" class="btn ghost sm tl-toggle" data-tl-toggle aria-expanded="false" aria-controls="${esc(lid)}">${ic("chevronDown")}<span>Expand all</span></button></div>` +
        `<div class="tl-list is-collapsed" id="${esc(lid)}">${ui.timeline(rows, { empty: o.empty, days: o.days })}</div></div>`;
    }
    const groups = [];
    rows.forEach(r => {
      const key = isoDay(r.date) ? String(r.date).slice(0, 7) : "";
      let g = groups[groups.length - 1];
      if (!g || g.key !== key) { g = { key, rows: [] }; groups.push(g); }
      g.rows.push(r);
    });
    const body = g => {
      if (!o.days || !g.key) return `<ol class="tl">${g.rows.map(tlItem).join("")}</ol>`;
      const days = [];
      g.rows.forEach(r => {
        const d = String(r.date).slice(0, 10);
        let x = days[days.length - 1];
        if (!x || x.d !== d) { x = { d, rows: [] }; days.push(x); }
        x.rows.push(r);
      });
      return days.map(x => `<h4 class="tl-day">${esc(dayLabel(x.d))}</h4><ol class="tl">${x.rows.map(tlItem).join("")}</ol>`).join("");
    };
    return groups.map(g => `<section class="tl-group"><h3 class="tl-month">${esc(g.key ? monthLabel(g.key) : "Undated")}</h3>${body(g)}</section>`).join("");
  };
  ui.bindTimeline = root => root.addEventListener("click", e => {
    const b = e.target && e.target.closest ? e.target.closest("[data-tl-toggle]") : null;
    if (!b || !root.contains(b)) return;
    const open = b.getAttribute("aria-expanded") !== "true";
    b.setAttribute("aria-expanded", String(open));
    const lbl = b.querySelector("span");
    if (lbl) lbl.textContent = open ? "Collapse all" : "Expand all";
    const list = document.getElementById(b.getAttribute("aria-controls"));
    if (list) list.classList.toggle("is-collapsed", !open);
  });

  /* ---------- preview panel (4.7): non-modal dialog; focus in, Esc closes, focus back to the opener ---------- */
  let cur = null;
  const focusables = el => Array.from(el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter(n => !n.hidden);
  const narrow = () => !!(window.matchMedia && window.matchMedia("(max-width: 559px)").matches);
  function closePanel(restore) {
    if (!cur) return;
    const c = cur;
    cur = null;
    document.removeEventListener("keydown", c.onDoc);
    c.el.remove();
    if (restore !== false) { if (A.restoreFocus) A.restoreFocus(c.opener); else if (c.opener && c.opener.focus) c.opener.focus(); }
    if (c.onClose) c.onClose();
  }
  // { title, tagsHtml, bodyHtml, footerHtml, opener, label, onClose }
  ui.panel = {
    open(o) {
      let opener = o.opener || document.activeElement;
      if (cur) { if (cur.el.contains(opener)) opener = cur.opener; closePanel(false); }
      const tid = nid("panel-t"), el = document.createElement("aside");
      el.className = "panel";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "false");
      el.setAttribute("aria-labelledby", tid);
      el.innerHTML = `<header class="panel-head"><div class="panel-title"><h2 id="${esc(tid)}" tabindex="-1">${esc(o.title)}</h2>${o.tagsHtml ? `<div class="panel-tags">${o.tagsHtml}</div>` : ""}</div>` +
        `<button type="button" class="icon-btn bare" data-panel-close aria-label="${esc(o.label || "Close preview")}" title="${esc(o.label || "Close preview")}">${ic("x")}</button></header>` +
        `<div class="panel-body">${o.bodyHtml || ""}</div><footer class="panel-foot">${o.footerHtml || ""}<span class="panel-hint">Press Esc to close</span></footer>`;
      const onKey = e => {
        if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closePanel(); return; }
        if (e.key === "Tab" && narrow()) {
          const f = focusables(el);
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1], act = document.activeElement;
          if (e.shiftKey && (act === first || act === el)) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && act === last) { e.preventDefault(); first.focus(); }
        }
      };
      // Esc anywhere closes the panel, unless a modal dialog is open on top (that one takes the Esc).
      const onDoc = e => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) { e.preventDefault(); closePanel(); } };
      el.addEventListener("keydown", e => { onKey(e); if (e.key === "Escape") e.stopPropagation(); });
      el.addEventListener("click", e => { const b = e.target && e.target.closest ? e.target.closest("[data-panel-close]") : null; if (b) closePanel(); });
      document.body.appendChild(el);
      document.addEventListener("keydown", onDoc);
      cur = { el, opener, onDoc, onClose: o.onClose };
      when(() => { if (cur && cur.el === el) el.classList.add("open"); });
      el.querySelector("h2").focus();
      return { el, close: () => closePanel() };
    },
    close: restore => closePanel(restore),
    isOpen: () => !!cur,
    element: () => (cur ? cur.el : null),
  };

  /* ---------- board lane (4.3): count, due-soon summary and header markup ---------- */
  // How many cards are due within `within` days (today counts). daysLeft(card) returns whole days from today, or null when
  // the card has no countable due date (no date, already closed or submitted); null never counts.
  ui.dueSoon = (cards, daysLeft, within = 7) => (cards || []).reduce((n, c) => {
    const d = daysLeft(c);
    return n + (typeof d === "number" && d >= 0 && d <= within ? 1 : 0);
  }, 0);
  ui.laneSummary = (due, within = 7) => `${num(due)} due in ${num(within)} days`;
  // { name, count, due (number, or null to leave it out), value? (money text), actionHtml? } -> sticky lane header markup.
  ui.laneHead = o => `<header class="col-head"><div class="col-title"><span class="dot" aria-hidden="true"></span><h2>${esc(o.name)}</h2><span class="n">${esc(num(o.count))}<span class="sr-only"> ${esc(o.count === 1 ? "pursuit" : "pursuits")}</span></span>${o.actionHtml || ""}</div>` +
    `${o.due == null && !o.value ? "" : `<p class="col-sum">${esc([o.value, o.due == null ? "" : ui.laneSummary(o.due)].filter(Boolean).join(" · "))}</p>`}</header>`;
  ui.laneLabel = o => `${o.name}, ${num(o.count)} ${o.count === 1 ? "pursuit" : "pursuits"}${o.due == null ? "" : `, ${ui.laneSummary(o.due)}`}`;

  /* ---------- preview panel actions (4.7): Open record always; Edit, Move and Delete only when the caller allows them ---------- */
  // { id, kind, canEdit, canDelete, editAction, moveAction, deleteAction, note, extraHtml }. The caller passes the permission
  // results (App.can), so a Viewer gets Open record and the read-only note only.
  ui.panelActions = o => {
    const btn = (cls, act, icon, label) => `<button type="button" class="btn ${esc(cls)}" data-action="${esc(act)}" data-id="${esc(o.id)}">${ic(icon)}${esc(label)}</button>`;
    const parts = [`<button type="button" class="btn" data-action="open-record" data-kind="${esc(o.kind)}" data-id="${esc(o.id)}">${ic("external")}Open record</button>`];
    if (o.canEdit && o.moveAction) parts.push(btn("ghost", o.moveAction, "move", "Move stage"));
    if (o.canEdit && o.editAction) parts.push(btn("ghost", o.editAction, "edit", "Edit"));
    if (o.canDelete && o.deleteAction) parts.push(btn("danger-ghost", o.deleteAction, "trash", "Delete"));
    if (!o.canEdit && !o.canDelete && o.note) parts.push(`<p class="small muted panel-note">${esc(o.note)}</p>`);
    return parts.join("");
  };

  /* ---------- stepper (5.7) ---------- */
  // steps: [label]; current: index of the current step. Earlier steps read as done.
  ui.stepper = (steps, current, o = {}) => `<ol class="stepper"${o.label ? ` aria-label="${esc(o.label)}"` : ""}>${steps.map((s, i) => {
    const state = i < current ? "done" : i === current ? "current" : "todo";
    return `<li class="step ${esc(state)}"${state === "current" ? ' aria-current="step"' : ""}><span class="step-dot" aria-hidden="true">${state === "done" ? ic("check") : i + 1}</span><span class="step-label">${esc(s)}${state === "done" ? '<span class="sr-only"> (completed)</span>' : ""}</span></li>`;
  }).join("")}</ol>`;

  /* ---------- overflow / kebab menu ---------- */
  // ui.menu(button, items): open a floating role="menu" below the button.
  // items: [{ label, icon?, danger?, onSelect, attrs? }]. attrs is a plain object of extra HTML attributes
  // (already escaped values). Closes on Esc, click-outside, scroll, resize; arrows/Home/End move focus.
  let openMenu = null;
  const closeOpenMenu = (restore) => {
    if (!openMenu) return;
    const m = openMenu;
    openMenu = null;
    document.removeEventListener("click", m.onDocClick, true);
    document.removeEventListener("keydown", m.onDocKey, true);
    window.removeEventListener("scroll", m.onReposition, true);
    window.removeEventListener("resize", m.onReposition);
    m.el.remove();
    m.btn.setAttribute("aria-expanded", "false");
    m.btn.removeAttribute("aria-controls");
    if (restore !== false && m.btn.focus) m.btn.focus();
  };
  const placeMenu = (btn, el) => {
    const br = btn.getBoundingClientRect();
    const pad = 8;
    el.style.visibility = "hidden";
    el.hidden = false;
    const mw = el.offsetWidth || 220;
    const mh = el.offsetHeight || 40;
    el.style.visibility = "";
    let top = br.bottom + 6;
    let left = br.right - mw;
    if (left < pad) left = pad;
    if (left + mw > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - mw - pad);
    if (top + mh > window.innerHeight - pad && br.top - mh - 6 > pad) top = br.top - mh - 6;
    if (top < pad) top = pad;
    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  };
  ui.menu = (btn, items) => {
    if (!btn || !Array.isArray(items) || !items.length) return null;
    if (openMenu && openMenu.btn === btn) { closeOpenMenu(true); return null; }
    closeOpenMenu(false);
    const mid = nid("ui-menu");
    const el = document.createElement("div");
    el.className = "menu ui-float-menu";
    el.id = mid;
    el.setAttribute("role", "menu");
    el.setAttribute("aria-label", btn.getAttribute("aria-label") || "More actions");
    el.innerHTML = items.map((it, i) => {
      const cls = ["menu-item", it.danger ? "danger" : ""].filter(Boolean).join(" ");
      const extra = it.attrs && typeof it.attrs === "object"
        ? Object.keys(it.attrs).filter(k => Object.hasOwn(it.attrs, k)).map(k => ` ${esc(k)}="${esc(it.attrs[k])}"`).join("")
        : "";
      return `<button type="button" class="${esc(cls)}" role="menuitem" tabindex="-1" data-menu-idx="${esc(i)}"${extra}>${it.icon ? ic(it.icon) : ""}${esc(it.label)}</button>`;
    }).join("");
    document.body.appendChild(el);
    btn.setAttribute("aria-expanded", "true");
    btn.setAttribute("aria-controls", mid);
    placeMenu(btn, el);
    const list = () => Array.from(el.querySelectorAll('[role="menuitem"]'));
    const focusAt = i => { const L = list(); if (L.length) L[(i + L.length) % L.length].focus(); };
    const onDocClick = e => {
      if (!el.contains(e.target) && !btn.contains(e.target)) closeOpenMenu(false);
    };
    const onDocKey = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeOpenMenu(true); }
    };
    const onReposition = () => { if (openMenu && openMenu.el === el) placeMenu(btn, el); else closeOpenMenu(false); };
    el.addEventListener("keydown", e => {
      const L = list();
      const at = L.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeOpenMenu(true); }
      else if (e.key === "ArrowDown") { e.preventDefault(); focusAt(at + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); focusAt(at - 1); }
      else if (e.key === "Home") { e.preventDefault(); focusAt(0); }
      else if (e.key === "End") { e.preventDefault(); focusAt(L.length - 1); }
      else if (e.key === "Tab") closeOpenMenu(false);
    });
    el.addEventListener("click", e => {
      const item = e.target && e.target.closest ? e.target.closest('[role="menuitem"]') : null;
      if (!item || !el.contains(item)) return;
      const idx = Number(item.getAttribute("data-menu-idx"));
      const spec = items[idx];
      closeOpenMenu(true);
      if (spec && typeof spec.onSelect === "function") when(() => spec.onSelect());
    });
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onDocKey, true);
    window.addEventListener("scroll", onReposition, true);
    window.addEventListener("resize", onReposition);
    openMenu = { btn, el, onDocClick, onDocKey, onReposition };
    when(() => focusAt(0));
    return { close: () => closeOpenMenu(true), el };
  };
  ui.closeMenu = () => closeOpenMenu(true);

  /* ---------- dialog helpers (proposals.js New/Edit template) ---------- */
  ui.dialog = ({ title, bodyHtml }) => {
    const api = A.openDialog({ title, body: bodyHtml });
    api.el.addEventListener("click", e => {
      // Cancel asks "Discard changes?" first when the form has edits (core.js openDialog, FOR-28 G4).
      if (e.target && e.target.closest && e.target.closest("[data-close-dialog]")) (api.requestClose || api.close)();
    });
    return api.el;
  };
  ui.closeTopDialog = () => { const d = A.$$("dialog[open]").pop(); if (d) d.close(); };

  /* ---------- shimmer loading skeletons (accessible, reduced-motion safe) ---------- */
  ui.skeleton = (kind = "list", opts = {}) => {
    const k = String(kind || "list");
    const label = String((opts && opts.label) || "Loading…");
    const count = Math.max(1, Math.min(8, Math.round(Number(opts && opts.count) || (k === "cards" ? 3 : k === "table" ? 4 : 3))));
    let inner = "";
    if (k === "table") {
      const head = `<div class="skel-table-head"><span class="skel-shimmer skel-w-md"></span><span class="skel-shimmer skel-w-sm"></span><span class="skel-shimmer skel-w-sm"></span><span class="skel-shimmer skel-w-xs"></span></div>`;
      const rows = Array.from({ length: count }, (_, i) =>
        `<div class="skel-table-row"><span class="skel-shimmer ${i % 2 === 0 ? "skel-w-lg" : "skel-w-md"}"></span><span class="skel-shimmer skel-w-sm"></span><span class="skel-shimmer skel-w-sm"></span><span class="skel-shimmer skel-pill"></span></div>`
      ).join("");
      inner = `<div class="skel-table">${head}${rows}</div>`;
    } else if (k === "cards") {
      inner = `<div class="skel-cards">${Array.from({ length: count }, () =>
        `<div class="skel-card-box"><div class="skel-card-top"><span class="skel-shimmer skel-w-md skel-h-lg"></span><span class="skel-shimmer skel-pill"></span></div><span class="skel-shimmer skel-w-full"></span><span class="skel-shimmer skel-w-lg"></span></div>`
      ).join("")}</div>`;
    } else if (k === "chart") {
      const heights = ["42%", "78%", "60%", "92%", "54%", "70%"];
      inner = `<div class="skel-chart"><div class="skel-chart-bars">${heights.map(h =>
        `<span class="skel-shimmer skel-chart-bar" style="height:${esc(h)}"></span>`
      ).join("")}</div><div class="skel-chart-axis"><span class="skel-shimmer skel-w-xs"></span><span class="skel-shimmer skel-w-xs"></span><span class="skel-shimmer skel-w-xs"></span><span class="skel-shimmer skel-w-xs"></span></div></div>`;
    } else if (k === "page") {
      inner = `<div class="skel-page"><span class="skel-shimmer skel-w-md skel-h-xl"></span><div class="skel-cards">${Array.from({ length: 3 }, () =>
        `<div class="skel-card-box"><span class="skel-shimmer skel-w-sm"></span><span class="skel-shimmer skel-w-md skel-h-xl"></span><span class="skel-shimmer skel-w-lg"></span></div>`
      ).join("")}</div><div class="skel-card-box"><span class="skel-shimmer skel-w-full"></span><span class="skel-shimmer skel-w-lg"></span><span class="skel-shimmer skel-w-md"></span></div></div>`;
    } else if (k === "text") {
      inner = `<div class="skel-text">${Array.from({ length: count }, (_, i) =>
        `<span class="skel-shimmer ${i === count - 1 ? "skel-w-md" : "skel-w-full"}"></span>`
      ).join("")}</div>`;
    } else {
      inner = `<div class="skel-list">${Array.from({ length: count }, (_, i) =>
        `<div class="skel-row"><span class="skel-shimmer skel-circle"></span><div class="skel-row-text"><span class="skel-shimmer ${i % 2 === 0 ? "skel-w-lg" : "skel-w-md"}"></span><span class="skel-shimmer skel-w-sm"></span></div><span class="skel-shimmer skel-pill"></span></div>`
      ).join("")}</div>`;
    }
    return `<div class="skel-group" aria-busy="true"><span class="sr-only" role="status">${esc(label)}</span><div aria-hidden="true">${inner}</div></div>`;
  };
})();
