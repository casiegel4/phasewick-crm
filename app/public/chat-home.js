/* Chat Home: Claude-like shell (sidebar New/Search, floating Create, account/theme popover) plus the #/ (and #/home)
   landing view and the #/chat/<id> thread view. Gated on bootstrap.chatHome (this file is only ever served when
   CHAT_HOME_ENABLED is on, see pages.ts). Shell changes are plain DOM reparenting after client.js has booted —
   nothing here deletes existing controls that other scripts bind to. CSP: script-src 'self' — no inline handlers.
   Assistant/user text always goes through textContent or createTextNode; innerHTML is used only for our own static
   markup strings / icons, never for server/user text. */
(function () {
  "use strict";

  // ---------------- pure helpers (no DOM; exposed as window.BDChatHomeUtil for tests) ----------------
  const AI_OFF_MSG_MAIN = "AI features are turned off. An Admin needs to add the AI key in the site settings.";
  // #49 copy (LEGACY_FEATURES=chat-copy): names the Anthropic key env var the way the old admin hint did.
  const AI_OFF_MSG_LEGACY = "AI features are turned off. An Admin needs to set the ANTHROPIC_API_KEY secret.";
  const AI_OFF_MSG = AI_OFF_MSG_MAIN;
  const AI_UNAVAILABLE_MSG = "The AI service is unavailable right now. An Admin should check the AI key in the site settings.";
  // Defense in depth: never show a secret / env-var name in Chat Home even if a server string carries one.
  // LEGACY_FEATURES=chat-copy only restores the #49 "turned off" admin hint; the filter still runs otherwise.
  const SECRET_NAME_RE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|anthropic|api[ _-]?key|secret|server's key|password|credential/i;
  const chatCopyOn = () => !!(window.App && window.App.legacy && window.App.legacy("chat-copy"));
  const chatTopbarOn = () => !!(window.App && window.App.legacy && window.App.legacy("chat-topbar"));
  const chatSendOn = () => !!(window.App && window.App.legacy && window.App.legacy("chat-send"));
  const chatSourcesOn = () => !!(window.App && window.App.legacy && window.App.legacy("chat-sources"));
  const chatBubblesOn = () => !!(window.App && window.App.legacy && window.App.legacy("chat-bubbles"));
  const chatAccountMenuOn = () => !!(window.App && window.App.legacy && window.App.legacy("chat-account-menu"));
  function aiOffMsg() { return chatCopyOn() ? AI_OFF_MSG_LEGACY : AI_OFF_MSG_MAIN; }
  function safeMsg(m, fallback) {
    const s = typeof m === "string" ? m : "";
    if (!s.trim()) return fallback;
    if (/turned off/i.test(s)) return aiOffMsg();
    return SECRET_NAME_RE.test(s) ? AI_UNAVAILABLE_MSG : s;
  }
  // Chat Home's own pages: no rail (Work/Records/...) item is the current page there; New / the Recents row is.
  const isChatRoute = r => r === "home" || r === "chat";
  // Settings > Role permissions says this in the section help line and again in the matrix intro (client.js).
  const OWNER_SENTENCE = "The account owner always keeps full access.";
  // Removes `sentence` from `laterText` only when `firstText` already says it (keeps the first occurrence). Returns
  // `laterText` unchanged (same string) when either text lacks the sentence, so a second pass is a no-op.
  function stripRepeatedSentence(firstText, laterText, sentence) {
    const s = sentence || OWNER_SENTENCE;
    const later = typeof laterText === "string" ? laterText : "";
    if (typeof firstText !== "string" || !firstText.includes(s) || !later.includes(s)) return later;
    return later.split(s).join("").replace(/[ \t]{2,}/g, " ").trim();
  }
  // Viewport (position:fixed) geometry for the account popover, so the rail's overflow scroller can never clip it.
  // Expanded rail / mobile drawer: above the account foot, 6px wider than it on each side, 8px gap. Collapsed desktop
  // rail: beside the rail (8px gap), 280px wide, bottom-aligned with the foot like before. Always clamped into the
  // viewport with an 8px margin; maxHeight lets the popover scroll on very short screens.
  function accountMenuPos(o) {
    const M = 8, GAP = 8;
    const vw = Math.max(0, Number(o.vw) || 0), vh = Math.max(0, Number(o.vh) || 0);
    const foot = o.foot, rail = o.rail || o.foot;
    let left, width, bottom;
    if (o.collapsed && !o.narrow) {
      width = 280;
      left = rail.right + GAP;
      bottom = vh - foot.bottom + GAP;
    } else {
      width = foot.width + 12;
      left = foot.left - 6;
      bottom = vh - foot.top + GAP;
    }
    width = Math.max(160, Math.min(width, vw - 2 * M));
    left = Math.max(M, Math.min(left, vw - width - M));
    bottom = Math.max(M, Math.min(bottom, vh - M - 120));
    const maxHeight = Math.max(120, vh - bottom - M);
    return { left: Math.round(left), bottom: Math.round(bottom), width: Math.round(width), maxHeight: Math.round(maxHeight) };
  }
  // Theme reconciliation: apply the server's saved pref only when it is valid, differs from local, and the user has not
  // changed the local pref (picker / another tab) while the GET was in flight.
  const THEME_PREFS = ["light", "dark", "system"];
  function serverThemeToApply(serverTheme, localBefore, localNow, picksBefore, picksNow) {
    if (THEME_PREFS.indexOf(serverTheme) < 0) return null;
    if (picksNow !== picksBefore || localNow !== localBefore) return null;
    return serverTheme === localNow ? null : serverTheme;
  }
  window.BDChatHomeUtil = Object.freeze({ safeMsg, isChatRoute, stripRepeatedSentence, accountMenuPos, serverThemeToApply, AI_OFF_MSG, AI_UNAVAILABLE_MSG, OWNER_SENTENCE });

  const A = window.App;
  if (!A) return;

  const icon = (n, cls) => (A.icon ? A.icon(n, cls) : "");
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const CHAT_ROLES = new Set(["Admin", "Editor", "Manager"]);
  const canChat = () => !!(A.user && CHAT_ROLES.has(A.user.role));
  const aiOff = () => !!(A.db && A.db.ai && A.db.ai.enabled === false);
  const ROLE_OFF_MSG = "Only Admins, Editors and Managers can use Chat Home.";
  const CAP_MSG = "The daily AI limit has been reached. It resets at midnight UTC.";
  const disabledReason = () => (!canChat() ? ROLE_OFF_MSG : aiOff() ? aiOffMsg() : "");
  const canOpenSettings = () => !!(A.can && A.can("manageUsers"));
  // Prefer the server's error string (already friendly for Chat Home); fall back by status for 403/429/503.
  const friendlyErr = err => {
    if (!err) return "Could not send. Try again.";
    if (err.status === 403) return safeMsg(err.message, ROLE_OFF_MSG);
    if (err.status === 429) return safeMsg(err.message, CAP_MSG);
    if (err.status === 503) return safeMsg(err.message, aiOffMsg());
    return safeMsg(err.message, "Could not send. Try again.");
  };

  // Prefer application-name meta (always set by pages.ts from APP_NAME), with a generic fallback.
  const APP_NAME = (document.querySelector('meta[name="application-name"]') || {}).content || "App";
  const COMPOSER_PLACEHOLDER_MAIN = "How can I help you today?";
  const COMPOSER_PLACEHOLDER = COMPOSER_PLACEHOLDER_MAIN;
  const composerPlaceholder = (kind) => {
    if (chatCopyOn()) return kind === "thread" ? "Ask a follow-up…" : "Ask anything…";
    return COMPOSER_PLACEHOLDER_MAIN;
  };
  const newChatLabel = () => (chatCopyOn() ? "New chat" : "New");

  // ---------------- theme: neutralize core.js App.applyTheme under Chat Home ----------------
  if (window.BDTheme) {
    const prevApplyTheme = A.applyTheme;
    A.applyTheme = function () {
      if ((A.db && A.db.chatHome) || document.body.classList.contains("chat-shell")) {
        document.documentElement.dataset.theme = window.BDTheme.resolve(window.BDTheme.get());
        return;
      }
      if (typeof prevApplyTheme === "function") return prevApplyTheme.apply(this, arguments);
    };
    // client.js already called applyTheme before this file loaded — re-apply BDTheme now.
    A.applyTheme();
  }

  // ---------------- sidebar skeleton (static DOM, safe before bootstrap resolves) ----------------
  let els = null;
  let allChats = [];
  let recentsExpanded = false;
  let currentChatId = null;
  let themeSynced = false;   // true only after a successful GET /api/me/prefs
  let themeSyncing = false;  // a GET is in flight
  let themeSyncArmed = false; // first bootstrap done; focus / navigation may retry a failed sync
  let themePicks = 0;        // bumped on every local pick, so an in-flight GET never clobbers a fresh choice
  const chatCache = Object.create(null);

  function buildSkeleton() {
    const rail = $("#rail");
    if (!rail || $("#ch-rail-head")) return;
    const nav = $("#nav", rail);

    const head = document.createElement("div");
    head.className = "ch-rail-head";
    head.innerHTML =
      `<button type="button" class="ch-brand" id="ch-brand-btn">` +
      `<img class="ch-mark" width="26" height="26" alt="">` +
      `<span class="ch-wordmark"></span>` +
      `</button>` +
      `<button type="button" class="ch-collapse-btn" id="ch-collapse-btn" aria-pressed="false"></button>`;
    rail.insertBefore(head, nav);
    const topLogo = $(".topbar .logo");
    $(".ch-mark", head).src = (topLogo && topLogo.getAttribute("src")) || "/brand/phasewick-mark.svg";
    $(".ch-wordmark", head).textContent = APP_NAME;
    $("#ch-brand-btn", head).setAttribute("aria-label", `${APP_NAME} — go to chat home`);
    $("#ch-collapse-btn", head).innerHTML = icon("panelRight");

    const newChat = document.createElement("button");
    newChat.type = "button";
    newChat.className = "ch-new-chat";
    newChat.id = "ch-new-chat-btn";
    newChat.innerHTML = `${icon("plus")}<span class="ch-new-chat-text">${newChatLabel()}</span>`;
    rail.insertBefore(newChat, nav);

    // Reparent the existing top-search form (keeps #top-search-q / #top-search-list and search.js bindings).
    // LEGACY_FEATURES=chat-topbar: leave search in the topbar with the #49 placeholder (do not reparent/shorten).
    let searchRow = null;
    let searchBtn = null;
    if (!chatTopbarOn()) {
      searchRow = document.createElement("div");
      searchRow.className = "ch-search-row";
      searchRow.id = "ch-search-row";
      const topSearch = $("#top-search");
      if (topSearch) {
        const q = $("#top-search-q", topSearch);
        if (q) {
          q.placeholder = "Search";
          q.setAttribute("aria-label", "Search");
        }
        searchRow.appendChild(topSearch);
      }
      rail.insertBefore(searchRow, nav);
      // Icon-only Search for the collapsed rail (the input row is hidden there): expands the rail and focuses search.
      searchBtn = document.createElement("button");
      searchBtn.type = "button";
      searchBtn.className = "ch-search-btn";
      searchBtn.id = "ch-search-btn";
      searchBtn.setAttribute("aria-label", "Search");
      searchBtn.setAttribute("aria-keyshortcuts", "/");
      searchBtn.title = "Search (/)";
      searchBtn.innerHTML = icon("search");
      rail.insertBefore(searchBtn, nav);
    }

    const recents = document.createElement("section");
    recents.className = "ch-recents";
    recents.id = "ch-recents";
    recents.setAttribute("aria-label", "Recents");
    recents.innerHTML =
      `<h2>Recents</h2>` +
      `<div class="ch-recents-wrap" id="ch-recents-wrap">` +
      `<ul id="ch-recents-list"></ul>` +
      `<ul id="ch-recents-more" hidden></ul>` +
      `</div>` +
      `<button type="button" class="ch-recents-more-btn" id="ch-recents-toggle" aria-expanded="false" hidden>Show more</button>`;
    rail.insertBefore(recents, nav);

    const foot = document.createElement("div");
    foot.className = "ch-account-foot";
    foot.id = "ch-account-foot";
    // LEGACY_FEATURES=chat-account-menu: "Daily AI usage" + #49 order (Account security, Settings, Sign out),
    // then main-era items (Import / About / Customize / Theme) after that trio.
    // Usage label/aria-label are fixed literals (no ${} in attributes — xss-escape scanner).
    const themeBlockHtml =
      `<div class="ch-theme-block" id="ch-theme-block">` +
      `<div class="ch-theme-label" id="ch-theme-label">Theme</div>` +
      `<div class="ch-theme-seg" role="radiogroup" aria-labelledby="ch-theme-label">` +
      `<button type="button" class="ch-theme-opt" role="radio" data-theme-pref="light" aria-checked="false">Light</button>` +
      `<button type="button" class="ch-theme-opt" role="radio" data-theme-pref="dark" aria-checked="false">Dark</button>` +
      `<button type="button" class="ch-theme-opt" role="radio" data-theme-pref="system" aria-checked="false">System</button>` +
      `</div></div>`;
    const extrasHtml =
      `<a class="ch-menu-item" href="#/import" id="ch-import-link" hidden></a>` +
      `<button type="button" class="ch-menu-item" id="ch-about-privacy" data-action="about-privacy" aria-haspopup="dialog">About and privacy</button>` +
      `<a class="ch-menu-item" href="/manual">User manual</a>` +
      themeBlockHtml;
    const usageHtml = chatAccountMenuOn()
      ? (`<div class="ch-usage-label">Daily AI usage</div>` +
         `<div class="ch-usage-bar" id="ch-usage-bar" role="progressbar" aria-valuemin="0" aria-valuemax="150" aria-valuenow="0" aria-label="Daily AI usage"><span class="ch-usage-fill" id="ch-usage-fill"></span></div>`)
      : (`<div class="ch-usage-label">Daily usage</div>` +
         `<div class="ch-usage-bar" id="ch-usage-bar" role="progressbar" aria-valuemin="0" aria-valuemax="150" aria-valuenow="0" aria-label="Daily usage"><span class="ch-usage-fill" id="ch-usage-fill"></span></div>`);
    const menuItemsHtml = chatAccountMenuOn()
      ? (`<a class="ch-menu-item" href="#/account">Account security</a>` +
         `<a class="ch-menu-item" href="#/settings" id="ch-settings-link" hidden>Settings</a>` +
         `<button type="button" class="ch-menu-item" data-action="logout">Sign out</button>` +
         `<div class="ch-menu-sep"></div>` +
         extrasHtml)
      : (`<a class="ch-menu-item" href="#/settings" id="ch-settings-link" hidden>Settings</a>` +
         `<a class="ch-menu-item" href="#/import" id="ch-import-link" hidden></a>` +
         `<a class="ch-menu-item" href="#/account">Account security</a>` +
         `<button type="button" class="ch-menu-item" id="ch-about-privacy" data-action="about-privacy" aria-haspopup="dialog">About and privacy</button>` +
         `<a class="ch-menu-item" href="/manual">User manual</a>` +
            themeBlockHtml +
         `<div class="ch-menu-sep"></div>` +
         `<button type="button" class="ch-menu-item" data-action="logout">Sign out</button>`);
    foot.innerHTML =
      `<button type="button" class="ch-account-btn" id="ch-account-btn" aria-haspopup="dialog" aria-expanded="false" aria-controls="ch-account-menu">` +
      `<span class="ch-avatar" id="ch-avatar" aria-hidden="true"></span>` +
      `<span class="ch-account-text"><strong id="ch-account-name"></strong><span id="ch-account-role"></span></span>` +
      `</button>` +
      `<div class="ch-account-menu" id="ch-account-menu" role="dialog" aria-modal="false" aria-label="Account" hidden>` +
      `<div class="ch-usage" id="ch-usage">` +
      usageHtml +
      `<div class="ch-usage-meta"><span class="ch-usage-count" id="ch-usage-text">—</span><span class="ch-usage-reset">Resets at midnight UTC</span></div>` +
      `<p class="ch-usage-note" id="ch-usage-note" hidden></p>` +
      `</div>` +
      `<div class="ch-menu-sep"></div>` +
      menuItemsHtml +
      `</div>`;
    // FOR-28 G1: only the middle of the rail scrolls. Recents, the nav and the pin row move into one
    // scroller; the brand header, New and Search stay above it and the account chip stays pinned below it, in the
    // expanded rail, the collapsed rail and the mobile drawer alike. Same nodes (ids, listeners) — only reparented.
    const scroller = document.createElement("div");
    scroller.className = "ch-rail-scroll";
    scroller.id = "ch-rail-scroll";
    rail.insertBefore(scroller, recents);
    scroller.appendChild(recents);
    scroller.appendChild(nav);
    const railFoot = $(".rail-foot", rail);
    if (railFoot) scroller.appendChild(railFoot);
    rail.appendChild(foot);

    els = {
      head, newChat, searchRow, searchBtn, recents, scroller,
      recentsList: $("#ch-recents-list", recents), recentsMore: $("#ch-recents-more", recents),
      recentsToggle: $("#ch-recents-toggle", recents), recentsWrap: $("#ch-recents-wrap", recents),
      collapseBtn: $("#ch-collapse-btn", head),
      accountFoot: foot, accountBtn: $("#ch-account-btn", foot), accountMenu: $("#ch-account-menu", foot),
      avatar: $("#ch-avatar", foot), accountName: $("#ch-account-name", foot), accountRole: $("#ch-account-role", foot),
      usageBar: $("#ch-usage-bar", foot), usageFill: $("#ch-usage-fill", foot), usageText: $("#ch-usage-text", foot),
      usageNote: $("#ch-usage-note", foot), settingsLink: $("#ch-settings-link", foot),
      importLink: $("#ch-import-link", foot),
      themeBlock: $("#ch-theme-block", foot)
    };
    reparentShellChrome();
    wireSkeleton();
    syncThemeUI();
  }

  // Move Create into the main pane and the rail toggle into a floating mobile opener. Elements stay in the DOM so
  // client.js / search.js / ai-assistant.js bindings keep working; the emptied .topbar is display:none in CSS.
  // LEGACY_FEATURES=chat-topbar: leave Create / rail-toggle / Ask AI / theme in the visible topbar (no reparent/hide).
  function reparentShellChrome() {
    if (chatTopbarOn()) return;
    const main = $(".main");
    const qc = $("#qc-wrap");
    if (main && qc && qc.parentElement !== main) {
      qc.classList.add("ch-qc-float");
      main.insertBefore(qc, main.firstChild);
    }
    const toggle = $("#rail-toggle");
    const shell = $("#shell");
    if (toggle && shell && toggle.parentElement !== document.body) {
      toggle.classList.add("ch-rail-float");
      document.body.insertBefore(toggle, shell);
    }
    // Keep Ask AI launcher in the DOM (hidden via CSS with the topbar); drawer/record buttons stay wired.
  }

  // ---------------- collapse (own localStorage key; never touches A.prefs.navPinned) ----------------
  const COLLAPSE_KEY = "iqsig-crm-chat-home-collapsed";
  const readCollapsed = () => { try { return localStorage.getItem(COLLAPSE_KEY) === "1"; } catch (e) { return false; } };
  const writeCollapsed = v => { try { localStorage.setItem(COLLAPSE_KEY, v ? "1" : "0"); } catch (e) { /* private mode */ } };
  function applyCollapsed(v) {
    const shell = $("#shell");
    if (shell) shell.classList.toggle("ch-collapsed", v);
    if (els && els.collapseBtn) {
      els.collapseBtn.setAttribute("aria-pressed", String(v));
      const label = v ? "Expand sidebar" : "Collapse sidebar";
      els.collapseBtn.setAttribute("aria-label", label);
      els.collapseBtn.title = label;
    }
  }

  // Reuse the existing off-canvas rail (#rail-toggle / #scrim) without touching client.js's setDrawer.
  function closeMobileDrawer() {
    const rail = $("#rail");
    if (!rail || !rail.classList.contains("drawer-open")) return;
    rail.classList.remove("drawer-open");
    const scrim = $("#scrim");
    if (scrim) scrim.hidden = true;
    const toggle = $("#rail-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", "false");
      const label = "Open navigation";
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    }
  }

  function goHome() {
    closeMobileDrawer();
    if (location.hash === "#/" || location.hash === "" || location.hash === "#") A.render();
    else location.hash = "#/";
  }

  function wireSkeleton() {
    applyCollapsed(readCollapsed());
    els.collapseBtn.addEventListener("click", () => {
      const next = !$("#shell").classList.contains("ch-collapsed");
      applyCollapsed(next);
      writeCollapsed(next);
    });
    $("#ch-brand-btn", els.head).addEventListener("click", goHome);
    els.newChat.addEventListener("click", goHome);

    els.recentsToggle.addEventListener("click", () => setRecentsExpanded(!recentsExpanded));
    els.recentsList.addEventListener("click", onRecentClick);
    els.recentsMore.addEventListener("click", onRecentClick);

    els.accountBtn.addEventListener("click", e => {
      e.stopPropagation();
      if (els.accountMenu.hidden) openAccountMenu(e.detail === 0); else closeAccountMenu(false);
    });
    els.accountBtn.addEventListener("keydown", e => {
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && els.accountMenu.hidden) { e.preventDefault(); openAccountMenu(true); }
    });
    // Do not stopPropagation here: the document [data-action=logout] listener must see the click.
    els.accountMenu.addEventListener("click", e => {
      const themeOpt = e.target.closest("[data-theme-pref]");
      if (themeOpt) {
        e.preventDefault();
        e.stopPropagation();
        pickTheme(themeOpt.getAttribute("data-theme-pref"));
        return;
      }
      const item = e.target.closest("[data-action], a.ch-menu-item");
      if (!item) return;
      // Buttons (Customize menu opens a dialog) hand focus back to the visible account chip first, so the dialog
      // restores focus there on close — same pattern client.js uses for Quick Create. Links move focus to the page.
      const isLink = item.matches("a");
      const drawer = isNarrow() && $("#rail") && $("#rail").classList.contains("drawer-open");
      closeAccountMenu(!isLink && !drawer);
      closeMobileDrawer();
      // Mobile: the chip just left the screen with the drawer, so the visible rail toggle takes focus instead.
      if (!isLink && drawer && $("#rail-toggle")) $("#rail-toggle").focus();
    });
    // Arrow keys move between the popover's controls; Tab out closes it (focus continues naturally).
    els.accountMenu.addEventListener("keydown", e => {
      const list = menuFocusables();
      const at = list.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!list.length) return;
        e.preventDefault();
        const next = e.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
        focusKeepingRail(list[next]);
      } else if (e.key === "Home" || e.key === "End") {
        if (!list.length) return;
        e.preventDefault();
        focusKeepingRail(list[e.key === "Home" ? 0 : list.length - 1]);
      } else if (e.key === "Tab") {
        if ((e.shiftKey && at === 0) || (!e.shiftKey && at === list.length - 1)) closeAccountMenu(false);
      }
    });
    els.accountMenu.addEventListener("focusout", e => {
      if (!els.accountMenu.hidden && e.relatedTarget && !els.accountFoot.contains(e.relatedTarget)) closeAccountMenu(false);
    });
    document.addEventListener("click", e => {
      if (els.accountMenu.hidden) return;
      if (els.accountBtn.contains(e.target) || els.accountMenu.contains(e.target)) return;
      closeAccountMenu(false);
    });
    // Capture phase: Escape closes only the innermost layer (this popover), before client.js's document-level
    // handler would also close the mobile drawer and pull focus to the rail toggle.
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && els.accountMenu && !els.accountMenu.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeAccountMenu(true);
      }
    }, true);

    // Search: collapsed-rail icon, plus "/" when search.js focused an input that is not visible (collapsed rail on
    // desktop, closed off-canvas drawer on mobile). search.js's own "/" listener and global results stay unchanged.
    // LEGACY_FEATURES=chat-topbar: search stays in the topbar — no rail search button.
    if (els.searchBtn) els.searchBtn.addEventListener("click", () => revealSearch());
    document.addEventListener("keydown", e => {
      if (e.key !== "/" || !e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && t.closest && t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog")) return;
      if (!searchVisible()) revealSearch();
    });

    // Leaving the page (search result, record link, chat) closes the account popover and the mobile drawer.
    window.addEventListener("hashchange", () => { closeAccountMenu(false); closeMobileDrawer(); });
    // Keep the fixed popover pinned to the chip when the viewport or the rail scroller moves.
    window.addEventListener("resize", positionAccountMenu, { passive: true });
    const railEl = $("#rail");
    if (railEl) railEl.addEventListener("scroll", positionAccountMenu, { passive: true });
    if (els.scroller) els.scroller.addEventListener("scroll", positionAccountMenu, { passive: true });
  }

  const isNarrow = () => !!(window.matchMedia && window.matchMedia("(max-width: 900px)").matches);
  const searchInput = () => $("#top-search-q");
  function searchVisible() {
    const input = searchInput();
    if (!input || !input.getClientRects().length) return false;
    const rail = $("#rail");
    return !(isNarrow() && rail && !rail.classList.contains("drawer-open"));
  }
  function revealSearch() {
    const shell = $("#shell");
    if (!isNarrow() && shell && shell.classList.contains("ch-collapsed")) {
      applyCollapsed(false);
      writeCollapsed(false);
    }
    const rail = $("#rail"), toggle = $("#rail-toggle");
    // client.js owns the drawer (setDrawer: scrim, focus trap, Escape); open it through its own toggle.
    if (isNarrow() && rail && toggle && !rail.classList.contains("drawer-open")) toggle.click();
    const input = searchInput();
    if (input) { input.focus(); if (input.select) input.select(); }
  }

  function menuFocusables() {
    return $$("a[href], button", els.accountMenu).filter(el => !el.hidden && !el.disabled && el.getClientRects().length > 0);
  }
  function closeAccountMenu(focusBtn) {
    if (!els || els.accountMenu.hidden) return;
    els.accountMenu.hidden = true;
    els.accountBtn.setAttribute("aria-expanded", "false");
    if (focusBtn) els.accountBtn.focus();
  }
  // byKeyboard: move focus into the popover (first control). A pointer click leaves focus on the chip, like Claude.
  // Focus inside the rail without scrolling it (the popover sits in the rail's scroller; a plain focus() would scroll
  // the rail and push the brand header off-screen). Restores rail.scrollTop for browsers without preventScroll.
  function focusKeepingRail(el) {
    if (!el) return;
    const rail = $("#rail");
    const keep = rail ? rail.scrollTop : 0;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    if (rail && rail.scrollTop !== keep) rail.scrollTop = keep;
  }
  // The popover stays in the account foot (focus order, focusout and the mobile drawer's Tab trap are unchanged) but is
  // position:fixed (chat-home.css) at viewport coordinates, so the rail's overflow scroller cannot clip it.
  function positionAccountMenu() {
    if (!els || els.accountMenu.hidden) return;
    const rail = $("#rail"), shell = $("#shell");
    const foot = els.accountFoot.getBoundingClientRect();
    const p = accountMenuPos({
      foot, rail: rail ? rail.getBoundingClientRect() : foot,
      vw: window.innerWidth || document.documentElement.clientWidth || 1024,
      vh: window.innerHeight || document.documentElement.clientHeight || 768,
      collapsed: !!(shell && shell.classList.contains("ch-collapsed")), narrow: isNarrow()
    });
    const s = els.accountMenu.style;
    s.top = "auto";
    s.right = "auto";
    s.left = p.left + "px";
    s.bottom = p.bottom + "px";
    s.width = p.width + "px";
    s.maxHeight = p.maxHeight + "px";
  }
  function openAccountMenu(byKeyboard) {
    const rail = $("#rail");
    const keep = rail ? rail.scrollTop : 0;
    els.accountMenu.hidden = false;
    els.accountBtn.setAttribute("aria-expanded", "true");
    positionAccountMenu();
    syncAccountChip();
    syncThemeUI();
    refreshUsage();
    if (byKeyboard) focusKeepingRail(menuFocusables()[0]);
    if (rail && rail.scrollTop !== keep) rail.scrollTop = keep;
  }

  // ---------------- theme UI + /api/me/prefs ----------------
  function syncThemeUI() {
    if (!els || !window.BDTheme) return;
    const pref = window.BDTheme.get();
    $$("[data-theme-pref]", els.themeBlock).forEach(btn => {
      const on = btn.getAttribute("data-theme-pref") === pref;
      btn.setAttribute("aria-checked", String(on));
      btn.classList.toggle("is-active", on);
    });
  }
  async function pickTheme(pref) {
    if (!window.BDTheme || !pref) return;
    themePicks++;
    window.BDTheme.set(pref);
    syncThemeUI();
    try {
      await A.api("PUT", "/api/me/prefs", { theme: pref });
    } catch (e) {
      if (A.toast) A.toast("Could not save theme preference");
    }
  }
  // Reconciles the server's saved theme once per page load. The local pref and pick count are captured before the
  // GET; the server value is applied only if neither changed meanwhile (a fresh Light/Dark/System click, or another
  // tab, wins). themeSynced is set only after a successful GET, so a failed one retries on the next navigation/focus.
  async function syncThemeFromServer() {
    if (!window.BDTheme || themeSynced || themeSyncing) return;
    themeSyncing = true;
    const localBefore = window.BDTheme.get();
    const picksBefore = themePicks;
    try {
      const prefs = await A.api("GET", "/api/me/prefs");
      themeSynced = true;
      const apply = serverThemeToApply(prefs && prefs.theme, localBefore, window.BDTheme.get(), picksBefore, themePicks);
      if (apply && apply !== window.BDTheme.get()) {
        window.BDTheme.set(apply);
        syncThemeUI();
      }
    } catch (e) {
      /* prefs endpoint may be briefly unavailable: leave themeSynced false so focus / navigation retries */
    } finally {
      themeSyncing = false;
    }
  }
  const retryThemeSync = () => { if (themeSyncArmed && !themeSynced) syncThemeFromServer(); };

  // ---------------- recents ----------------
  function setRecentsExpanded(on) {
    recentsExpanded = !!on;
    els.recentsWrap.classList.toggle("expanded", recentsExpanded);
    els.recentsMore.hidden = !recentsExpanded;
    els.recentsToggle.setAttribute("aria-expanded", String(recentsExpanded));
    els.recentsToggle.textContent = recentsExpanded ? "Show less" : "Show more";
  }
  function recentItemEl(c) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ch-recent-item";
    btn.dataset.chatId = c.id;
    if (currentChatId && currentChatId === c.id) btn.setAttribute("aria-current", "true");
    btn.innerHTML = icon("clock");
    const title = document.createElement("span");
    title.className = "ch-recent-title";
    title.textContent = c.title || "New chat";
    btn.appendChild(title);
    li.className = "ch-recent-row";
    li.appendChild(btn);
    li.appendChild(chatOptsButton(c.id));
    return li;
  }
  function renderRecents() {
    if (!els) return;
    const first = allChats.slice(0, 4), rest = allChats.slice(4);
    els.recentsList.innerHTML = "";
    if (!first.length) {
      const li = document.createElement("li");
      li.className = "ch-recents-empty";
      li.textContent = "No chats yet";
      els.recentsList.appendChild(li);
    } else {
      first.forEach(c => els.recentsList.appendChild(recentItemEl(c)));
    }
    els.recentsMore.innerHTML = "";
    rest.forEach(c => els.recentsMore.appendChild(recentItemEl(c)));
    els.recentsToggle.hidden = rest.length === 0;
    if (!rest.length) setRecentsExpanded(false);
  }
  function onRecentClick(e) {
    const opts = e.target.closest(".ch-chat-opts");
    if (opts) { toggleChatMenu(opts); return; }
    const btn = e.target.closest(".ch-recent-item");
    if (!btn || !btn.dataset.chatId) return;
    closeMobileDrawer();
    location.hash = `#/chat/${encodeURIComponent(btn.dataset.chatId)}`;
  }
  function bumpRecent(id, title) {
    const existing = allChats.find(c => c.id === id);
    const now = new Date().toISOString();
    const entry = existing ? Object.assign({}, existing, { title: title || existing.title, updatedAt: now }) : { id, title: title || "New chat", updatedAt: now };
    allChats = [entry, ...allChats.filter(c => c.id !== id)];
    renderRecents();
  }
  // ---------------- chat options (⋯) menu + delete own chat ----------------
  // One shared popover (role=menu) opened from a ⋯ button on each Recents row and in the open chat's header. Static
  // markup only; the chat id travels in data-chat-id and the request URL, never into HTML.
  const DELETE_TITLE = "Delete this chat?";
  const DELETE_BODY = "Delete this chat? This can't be undone.";
  const DELETED_MSG = "Chat deleted";
  const DELETE_FORBIDDEN_MSG = "You can only delete your own chats.";
  const DOTS_SVG = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>' +
    '<circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>';
  let chatMenu = null;
  let chatMenuOwner = null;

  function chatOptsButton(chatId, extraClass) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ch-chat-opts" + (extraClass ? " " + extraClass : "");
    b.dataset.chatId = chatId;
    b.setAttribute("aria-label", "Chat options");
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-expanded", "false");
    b.title = "Chat options";
    b.innerHTML = DOTS_SVG;
    return b;
  }
  function chatMenuItems() {
    return chatMenu ? $$('[role="menuitem"]', chatMenu).filter(el => !el.hidden && !el.disabled) : [];
  }
  function ensureChatMenu() {
    if (chatMenu) return chatMenu;
    chatMenu = document.createElement("div");
    chatMenu.className = "ch-chat-menu";
    chatMenu.id = "ch-chat-menu";
    chatMenu.setAttribute("role", "menu");
    chatMenu.setAttribute("aria-label", "Chat options");
    chatMenu.hidden = true;
    chatMenu.innerHTML =
      `<button type="button" class="ch-chat-menu-item" role="menuitem" tabindex="-1" data-chat-action="rename">` +
      `${icon("edit")}<span>Rename</span></button>` +
      `<button type="button" class="ch-chat-menu-item ch-danger" role="menuitem" tabindex="-1" data-chat-action="delete">` +
      `${icon("trash")}<span>Delete</span></button>`;
    chatMenu.addEventListener("click", e => {
      const item = e.target.closest("[data-chat-action]");
      if (!item || !chatMenuOwner) return;
      e.preventDefault();
      const id = chatMenuOwner.dataset.chatId;
      // Focus goes back to ⋯ first, so the confirm dialog restores focus there on Cancel.
      closeChatMenu(true);
      if (item.dataset.chatAction === "rename" && id) promptRenameChat(id);
      if (item.dataset.chatAction === "delete" && id) confirmDeleteChat(id);
    });
    chatMenu.addEventListener("keydown", e => {
      const list = chatMenuItems();
      if (!list.length) return;
      const at = list.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = e.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
        list[next].focus();
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        list[e.key === "Home" ? 0 : list.length - 1].focus();
      } else if (e.key === "Tab") {
        e.preventDefault();
        closeChatMenu(true);
      }
    });
    document.addEventListener("click", e => {
      if (!chatMenuOwner) return;
      if (chatMenu.contains(e.target) || chatMenuOwner.contains(e.target)) return;
      closeChatMenu(false);
    });
    // Capture phase, like the account popover: Escape closes only this menu (not the mobile drawer behind it).
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && chatMenuOwner) {
        e.preventDefault();
        e.stopPropagation();
        closeChatMenu(true);
      }
    }, true);
    window.addEventListener("resize", () => closeChatMenu(false), { passive: true });
    window.addEventListener("scroll", e => { if (chatMenuOwner && !chatMenu.contains(e.target)) closeChatMenu(false); }, { capture: true, passive: true });
    window.addEventListener("hashchange", () => closeChatMenu(false));
    return chatMenu;
  }
  function closeChatMenu(focusOwner) {
    if (!chatMenu || !chatMenuOwner) return;
    const owner = chatMenuOwner;
    chatMenuOwner = null;
    chatMenu.hidden = true;
    owner.setAttribute("aria-expanded", "false");
    owner.classList.remove("is-open");
    if (focusOwner && owner.isConnected) {
      if ($("#rail") && $("#rail").contains(owner)) focusKeepingRail(owner); else owner.focus();
    }
  }
  function openChatMenu(btn) {
    const menu = ensureChatMenu();
    // Inside the rail when the opener is (keeps the mobile drawer's Tab trap and stacking); fixed-positioned.
    const host = (btn.closest("#rail")) || document.body;
    if (menu.parentElement !== host) host.appendChild(menu);
    chatMenuOwner = btn;
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("is-open");
    menu.hidden = false;
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth || 160, h = menu.offsetHeight || 40;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh = window.innerHeight || document.documentElement.clientHeight || 768;
    const left = Math.max(8, Math.min(r.left, vw - w - 8));
    const top = r.bottom + 4 + h > vh - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4;
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    const first = chatMenuItems()[0];
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); } }
  }
  function toggleChatMenu(btn) {
    if (chatMenuOwner === btn) { closeChatMenu(true); return; }
    if (chatMenuOwner) closeChatMenu(false);
    closeAccountMenu(false);
    openChatMenu(btn);
  }

  function confirmDeleteChat(id) {
    if (typeof A.confirm === "function") {
      // DELETE_BODY is a static string (no server text); A.confirm escapes the title and Delete label itself.
      A.confirm({ title: DELETE_TITLE, message: DELETE_BODY, confirmLabel: "Delete", danger: true, onConfirm: () => deleteChat(id) });
    } else if (window.confirm(DELETE_BODY)) {
      deleteChat(id);
    }
  }
  function promptRenameChat(id) {
    const current = (allChats.find(c => c.id === id) || {}).title || "";
    if (typeof A.formDialog === "function") {
      A.formDialog({
        title: "Rename chat",
        submitLabel: "Save",
        draftKey: `chat-rename:${id}`,
        values: { title: current },
        fields: [{ name: "title", label: "Title", required: true, max: 120 }],
        validate: v => (!v.title ? { title: "Enter a title." } : null),
        onSubmit: async v => {
          const updated = await A.api("PATCH", `/api/chats/${encodeURIComponent(id)}`, { title: v.title });
          bumpRecent(id, updated.title);
          if (chatCache[id] && chatCache[id].chat) chatCache[id].chat.title = updated.title;
          if (A.toast) A.toast("Chat renamed");
        }
      });
      return;
    }
    const next = window.prompt("Rename chat", current);
    if (next == null) return;
    const title = String(next).trim();
    if (!title) { if (A.toast) A.toast("Enter a title."); return; }
    A.api("PATCH", `/api/chats/${encodeURIComponent(id)}`, { title }).then(updated => {
      bumpRecent(id, updated.title);
      if (chatCache[id] && chatCache[id].chat) chatCache[id].chat.title = updated.title;
      if (A.toast) A.toast("Chat renamed");
    }).catch(err => { if (A.toast) A.toast(friendlyErr(err)); });
  }
  const deleteErrMsg = err => {
    if (err && err.status === 403) return DELETE_FORBIDDEN_MSG;
    if (err && err.status === 404) return "This chat no longer exists.";
    if (err && err.status === 0) return safeMsg(err.message, "Could not reach the server. Try again.");
    return "Could not delete the chat. Try again.";
  };
  // Removes a deleted chat from Recents, the message cache and any pending reveal. Keyboard focus that sat on the
  // removed row moves to the row now in its place (or New chat) rather than falling to <body>.
  function forgetChat(id) {
    const rows = els ? $$(".ch-recent-row", els.recents) : [];
    const gone = rows.findIndex(li => { const b = $(".ch-recent-item", li); return b && b.dataset.chatId === id; });
    const hadFocus = gone !== -1 && rows[gone].contains(document.activeElement);
    allChats = allChats.filter(c => c.id !== id);
    delete chatCache[id];
    pendingReveal.delete(id);
    renderRecents();
    if (hadFocus && els) {
      const left = $$(".ch-recent-item", els.recents);
      focusKeepingRail(left[Math.min(gone, left.length - 1)] || els.newChat);
    }
  }
  async function deleteChat(id) {
    try {
      await A.api("DELETE", `/api/chats/${encodeURIComponent(id)}`);
    } catch (err) {
      if (A.toast) A.toast(deleteErrMsg(err));
      // 404: already gone (or not ours) — refresh Recents so a stale row does not linger.
      if (err && err.status === 404) loadRecents();
      return;
    }
    const wasOpen = currentChatId === id || (A.route && A.route() === "chat" && parseChatId() === id);
    forgetChat(id);
    if (A.toast) A.toast(DELETED_MSG);
    if (wasOpen) {
      currentChatId = null;
      location.hash = "#/";
    }
  }

  async function loadRecents() {
    if (!els) return;
    if (!canChat()) { allChats = []; renderRecents(); return; }
    try {
      const data = await A.api("GET", "/api/chats?limit=200");
      allChats = Array.isArray(data.chats) ? data.chats : [];
    } catch (e) { allChats = []; }
    renderRecents();
  }

  // ---------------- account chip + usage popover ----------------
  function syncAccountChip() {
    if (!els || !A.user) return;
    const name = A.user.name || "";
    els.avatar.textContent = A.initials ? A.initials(name) : (name.slice(0, 1) || "?").toUpperCase();
    els.accountName.textContent = name;
    els.accountRole.textContent = A.user.role || "";
    // Same rule client.js renderNav uses for the (now hidden) Admin > Settings rail item: the manageUsers capability.
    els.settingsLink.hidden = !canOpenSettings();
    if (els.importLink) {
      const showImport = !!(A.canSeeImportNav && A.canSeeImportNav());
      els.importLink.hidden = !showImport;
      if (showImport) els.importLink.innerHTML = `${icon("download")}Import data`;
    }
    // AI memory account link (injected by ai-memory.js when AI_MEMORY_ENABLED is on).
    if (A.aiMemory && typeof A.aiMemory.syncMenus === "function") A.aiMemory.syncMenus();
  }
  function showUsageRoleOff() {
    els.usageText.textContent = "Not available for your role";
    els.usageFill.style.width = "0%";
    els.usageNote.hidden = true;
  }
  async function refreshUsage() {
    if (!els) return;
    if (!canChat()) { showUsageRoleOff(); return; }
    try {
      const u = await A.api("GET", "/api/chats/usage");
      const used = Number(u.used) || 0, cap = Math.max(1, Number(u.cap) || 1);
      els.usageBar.setAttribute("aria-valuemax", String(cap));
      els.usageBar.setAttribute("aria-valuenow", String(used));
      els.usageFill.style.width = Math.min(100, (used / cap) * 100) + "%";
      els.usageText.textContent = `${used} of ${cap} today`;
      const near = used >= cap * 0.9;
      els.usageNote.hidden = !near;
      if (near) els.usageNote.textContent = `You're near today's AI limit (${used} of ${cap}).`;
    } catch (e) {
      // GET /api/chats/usage is role-gated like asking: a 403 (e.g. role changed since bootstrap) reads as role-off.
      if (e && e.status === 403) { showUsageRoleOff(); return; }
      els.usageText.textContent = "Usage unavailable";
      els.usageNote.hidden = true;
    }
  }

  // ---------------- shared composer ----------------
  function autosize(ta) {
    ta.style.height = "auto";
    ta.style.height = Math.min(Math.max(ta.scrollHeight, 56), 200) + "px";
  }
  function syncSendState(textarea, sendBtn, disabled) {
    const has = !!(textarea.value || "").trim();
    // LEGACY_FEATURES=chat-send: accent/enabled whenever AI is on (#49); empty text still no-ops on click.
    if (chatSendOn()) {
      sendBtn.disabled = !!disabled;
      sendBtn.classList.toggle("ch-send-ready", !disabled);
      return;
    }
    sendBtn.disabled = disabled || !has;
    sendBtn.classList.toggle("ch-send-ready", has && !disabled);
  }
  const ATTACH_LABEL = "Attach a pursuit or client";
  const MAX_PINS = 8;
  let openAttachPicker = null;
  let openDraftMenu = null;

  function closeDraftMenu(restoreFocus) {
    if (!openDraftMenu) return;
    const m = openDraftMenu;
    openDraftMenu = null;
    if (m.el && m.el.parentElement) m.el.parentElement.removeChild(m.el);
    if (m.btn) {
      m.btn.setAttribute("aria-expanded", "false");
      m.btn.classList.remove("is-open");
      if (restoreFocus && m.btn.isConnected) m.btn.focus();
    }
  }

  function clientsEnabled() {
    return !!(A.db && A.db.clientsEnabled);
  }
  function attachPayload(pins) {
    return (pins || []).map(p => ({ type: p.type, id: p.id }));
  }
  function closeAttachPicker() {
    if (!openAttachPicker) return;
    const p = openAttachPicker;
    openAttachPicker = null;
    if (p.el && p.el.parentElement) p.el.parentElement.removeChild(p.el);
    if (p.btn) {
      p.btn.setAttribute("aria-expanded", "false");
      p.btn.classList.remove("is-open");
    }
  }

  function buildComposer(opts) {
    const el = document.createElement("div");
    el.className = "ch-composer";
    const pins = [];
    const chips = document.createElement("div");
    chips.className = "ch-attach-chips";
    chips.hidden = true;
    const textarea = document.createElement("textarea");
    textarea.className = "ch-composer-input";
    textarea.rows = 1;
    textarea.placeholder = opts.placeholder || COMPOSER_PLACEHOLDER;
    textarea.setAttribute("aria-label", opts.placeholder || COMPOSER_PLACEHOLDER);
    textarea.disabled = !!opts.disabled;
    const row = document.createElement("div");
    row.className = "ch-composer-row";
    if (chatCopyOn()) {
      const disclaimer = document.createElement("span");
      disclaimer.className = "ch-composer-disclaimer";
      disclaimer.textContent = "Chat Home answers from CRM data you can see, and can be wrong.";
      row.appendChild(disclaimer);
    }
    const attachBtn = document.createElement("button");
    attachBtn.type = "button";
    attachBtn.className = "ch-attach-btn";
    attachBtn.setAttribute("aria-label", ATTACH_LABEL);
    attachBtn.setAttribute("aria-haspopup", "dialog");
    attachBtn.setAttribute("aria-expanded", "false");
    attachBtn.title = ATTACH_LABEL;
    attachBtn.innerHTML = icon("plus");
    attachBtn.disabled = !!opts.disabled;
    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "ch-send-btn";
    sendBtn.setAttribute("aria-label", "Send message");
    sendBtn.innerHTML = icon("arrowRight");
    sendBtn.disabled = chatSendOn() ? !!opts.disabled : true;
    if (chatSendOn() && !opts.disabled) sendBtn.classList.add("ch-send-ready");
    row.appendChild(attachBtn);
    // Pro proposal drafts: a "Draft a proposal" action beside attach (only when the flag is on and the caller can draft).
    let draftBtn = null;
    let hintEl = null;
    if (proposalProOn() && canDraftProposal() && typeof opts.onDraftProposal === "function") {
      draftBtn = document.createElement("button");
      draftBtn.type = "button";
      draftBtn.className = "ch-chip ch-draft-proposal";
      draftBtn.textContent = "Draft a proposal";
      draftBtn.title = "Draft a full proposal for the attached pursuit";
      draftBtn.disabled = !!opts.disabled;
      draftBtn.setAttribute("aria-haspopup", "menu");
      draftBtn.setAttribute("aria-expanded", "false");
      draftBtn.addEventListener("click", e => {
        e.preventDefault();
        if (openDraftMenu && openDraftMenu.btn === draftBtn) { closeDraftMenu(true); return; }
        openDraftMenuFor(0);
      });
      draftBtn.addEventListener("keydown", e => {
        // Enter opens the menu like Space does (explicitly, so it works even where the browser does not turn
        // Enter on a button into a click). preventDefault stops a native click from toggling it straight back shut.
        if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          if (draftBtn.disabled) return;
          if (openDraftMenu && openDraftMenu.btn === draftBtn) { closeDraftMenu(true); return; }
          openDraftMenuFor(0);
          return;
        }
        if (draftBtn.disabled || (openDraftMenu && openDraftMenu.btn === draftBtn)) return;
        if (e.key === "ArrowDown") { e.preventDefault(); openDraftMenuFor(0); }
        else if (e.key === "ArrowUp") { e.preventDefault(); openDraftMenuFor(-1); }
      });
      row.appendChild(draftBtn);
    }
    row.appendChild(sendBtn);
    const errorEl = document.createElement("p");
    errorEl.className = "ch-error";
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    el.appendChild(chips);
    el.appendChild(textarea);
    el.appendChild(row);
    // Live proposal-request hint.
    if (proposalProOn() && canDraftProposal() && typeof opts.onDraftProposal === "function") {
      const hintSlot = document.createElement("div");
      hintSlot.className = "ch-proposal-hint-slot";
      hintEl = document.createElement("p");
      hintEl.className = "ch-proposal-hint";
      hintEl.setAttribute("role", "status");
      hintEl.setAttribute("aria-live", "polite");
      hintEl.hidden = true;
      hintEl.textContent = "Looks like a proposal request. Attach a pursuit with + or name it, and I will draft it in full.";
      hintSlot.appendChild(hintEl);
      el.appendChild(hintSlot);
    }
    el.appendChild(errorEl);

    function renderChips() {
      chips.innerHTML = "";
      chips.hidden = !pins.length;
      pins.forEach((p, i) => {
        const chip = document.createElement("span");
        chip.className = "ch-attach-chip";
        const kind = document.createElement("span");
        kind.className = "ch-attach-chip-kind";
        kind.textContent = p.type === "client" ? "Client" : "Pursuit";
        const name = document.createElement("span");
        name.className = "ch-attach-chip-name";
        name.textContent = p.title;
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "ch-attach-chip-rm";
        rm.setAttribute("aria-label", `Remove ${p.title}`);
        rm.innerHTML = icon("x");
        rm.addEventListener("click", () => {
          pins.splice(i, 1);
          renderChips();
        });
        chip.appendChild(kind);
        chip.appendChild(name);
        chip.appendChild(rm);
        chips.appendChild(chip);
      });
    }

    function addPin(rec) {
      if (!rec || !rec.type || !rec.id) return;
      if (pins.some(p => p.type === rec.type && p.id === rec.id)) return;
      if (pins.length >= MAX_PINS) {
        if (A.toast) A.toast(`You can attach up to ${MAX_PINS} records.`);
        return;
      }
      pins.push({ type: rec.type, id: String(rec.id), title: rec.title || rec.id });
      renderChips();
    }

    function filterClients(q) {
      const list = (A.db && Array.isArray(A.db.clients)) ? A.db.clients : [];
      const needle = String(q || "").trim().toLowerCase();
      const rows = !needle ? list.slice(0, 8) : list.filter(c => String(c.name || "").toLowerCase().includes(needle)).slice(0, 8);
      return rows.map(c => ({ type: "client", id: String(c.id), title: c.name || String(c.id), sub: "Client" }));
    }

    async function searchAttach(q) {
      const query = String(q || "").trim();
      const out = [];
      if (query.length >= 2) {
        try {
          const pursuits = await A.api("GET", `/api/search?q=${encodeURIComponent(query)}&type=pursuits&limit=8`);
          const pGroup = (pursuits.groups || []).find(g => g.type === "pursuits");
          (pGroup && pGroup.items || []).forEach(it => {
            out.push({ type: "pursuit", id: String(it.id), title: it.title || it.id, sub: it.sub || "Pursuit" });
          });
        } catch (e) { /* picker shows empty; send still works without pins */ }
        if (clientsEnabled()) {
          try {
            const clients = await A.api("GET", `/api/search?q=${encodeURIComponent(query)}&type=clients&limit=8`);
            const cGroup = (clients.groups || []).find(g => g.type === "clients");
            (cGroup && cGroup.items || []).forEach(it => {
              out.push({ type: "client", id: String(it.id), title: it.title || it.id, sub: it.sub || "Client" });
            });
          } catch (e) {
            // Fallback to the bootstrap client list if search clients is unavailable.
            filterClients(query).forEach(c => out.push(c));
          }
        }
      } else {
        // Empty / short query: bootstrap cache suggestions (permission-filtered on the server already).
        const cached = (A.db && Array.isArray(A.db.pursuits)) ? A.db.pursuits : [];
        cached.slice(0, 6).forEach(p => {
          out.push({ type: "pursuit", id: String(p.id), title: p.title || p.id, sub: [p.agency, p.stage].filter(Boolean).join(" · ") || "Pursuit" });
        });
        if (clientsEnabled()) filterClients("").slice(0, 6).forEach(c => out.push(c));
      }
      return out;
    }

    function openDraftMenuFor(focusIdx) {
      if (!draftBtn || draftBtn.disabled) return;
      closeAttachPicker();
      closeDraftMenu(false);
      const menu = document.createElement("div");
      menu.className = "ch-draft-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "Draft a proposal");
      const defs = [
        { label: "Quick draft", sparkle: false },
        { label: "Full proposal", sparkle: true }
      ];
      const items = defs.map(d => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ch-draft-menu-item";
        b.setAttribute("role", "menuitem");
        b.setAttribute("tabindex", "-1");
        if (d.sparkle) b.innerHTML = icon("ai");
        const lbl = document.createElement("span");
        lbl.textContent = d.label;
        b.appendChild(lbl);
        b.addEventListener("click", () => {
          closeDraftMenu(false);
          draftFromPins("");
        });
        menu.appendChild(b);
        return b;
      });
      menu.addEventListener("keydown", e => {
        const i = items.indexOf(document.activeElement);
        const go = n => { e.preventDefault(); items[(n + items.length) % items.length].focus(); };
        if (e.key === "ArrowDown") go(i + 1);
        else if (e.key === "ArrowUp") go(i < 0 ? items.length - 1 : i - 1);
        else if (e.key === "Home") go(0);
        else if (e.key === "End") go(items.length - 1);
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDraftMenu(true); }
        else if (e.key === "Tab") closeDraftMenu(false);
        // Enter runs the focused item like Space / click (preventDefault avoids a second, native activation).
        else if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey) {
          const item = i >= 0 ? items[i] : (e.target && e.target.closest ? e.target.closest(".ch-draft-menu-item") : null);
          if (item) { e.preventDefault(); item.click(); }
        }
      });
      el.appendChild(menu);
      draftBtn.setAttribute("aria-expanded", "true");
      draftBtn.classList.add("is-open");
      openDraftMenu = { el: menu, btn: draftBtn };
      // Line the menu up with the chip's left edge, kept inside the composer (CSS left: 10px is the fallback).
      try {
        const cr = el.getBoundingClientRect(), br = draftBtn.getBoundingClientRect();
        if (cr && br && cr.width > 0) {
          const mw = menu.offsetWidth || 180;
          const maxLeft = Math.max(10, cr.width - mw - 10);
          menu.style.left = Math.round(Math.max(10, Math.min(br.left - cr.left, maxLeft))) + "px";
        }
      } catch (e) { /* keep the CSS fallback */ }
      const target = items[focusIdx < 0 ? items.length - 1 : focusIdx];
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    }

    function openPicker() {
      closeDraftMenu(false);
      if (attachBtn.disabled) return;
      if (openAttachPicker && openAttachPicker.btn === attachBtn) { closeAttachPicker(); return; }
      closeAttachPicker();
      const pop = document.createElement("div");
      pop.className = "ch-attach-picker";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", ATTACH_LABEL);
      const label = document.createElement("p");
      label.className = "ch-attach-picker-label";
      label.textContent = ATTACH_LABEL;
      const input = document.createElement("input");
      input.type = "search";
      input.className = "ch-attach-picker-q";
      input.placeholder = "Search pursuits or clients";
      input.setAttribute("aria-label", "Search pursuits or clients");
      input.autocomplete = "off";
      const list = document.createElement("div");
      list.className = "ch-attach-picker-list";
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Matching records");
      pop.appendChild(label);
      pop.appendChild(input);
      pop.appendChild(list);
      el.appendChild(pop);
      attachBtn.setAttribute("aria-expanded", "true");
      attachBtn.classList.add("is-open");
      openAttachPicker = { el: pop, btn: attachBtn };

      let seq = 0;
      async function refresh() {
        const mine = ++seq;
        list.textContent = "Searching…";
        const rows = await searchAttach(input.value);
        if (mine !== seq || !pop.isConnected) return;
        list.innerHTML = "";
        if (!rows.length) {
          const empty = document.createElement("p");
          empty.className = "ch-attach-picker-empty";
          empty.textContent = String(input.value || "").trim().length >= 2
            ? "No matching pursuits or clients."
            : "Type to search pursuits or clients.";
          list.appendChild(empty);
          return;
        }
        rows.forEach(rec => list.appendChild(resultBtn(rec)));
      }
      function resultBtn(rec) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ch-attach-picker-item";
        b.setAttribute("role", "option");
        const t = document.createElement("span");
        t.className = "ch-attach-picker-title";
        t.textContent = rec.title;
        const s = document.createElement("span");
        s.className = "ch-attach-picker-sub";
        s.textContent = rec.sub || (rec.type === "client" ? "Client" : "Pursuit");
        b.appendChild(t);
        b.appendChild(s);
        b.addEventListener("click", () => {
          addPin(rec);
          closeAttachPicker();
          textarea.focus();
        });
        return b;
      }
      let timer = 0;
      input.addEventListener("input", () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, 160);
      });
      input.addEventListener("keydown", e => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeAttachPicker(); attachBtn.focus(); }
      });
      refresh();
      try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
    }

    attachBtn.addEventListener("click", e => {
      e.preventDefault();
      openPicker();
    });

    function resetAfterSend() {
      textarea.value = "";
      pins.splice(0, pins.length);
      renderChips();
      closeAttachPicker();
      closeDraftMenu(false);
      autosize(textarea);
      syncSendState(textarea, sendBtn, !!opts.disabled);
    }
    // No pursuit attached → prompt to attach one (no network call); exactly one → hand off to onDraftProposal.
    function draftFromPins(question) {
      if (textarea.disabled) return;
      const pursuits = pins.filter(p => p.type === "pursuit");
      if (pursuits.length !== 1) {
        setErr(pursuits.length ? ONE_PURSUIT_MSG : ATTACH_PURSUIT_MSG);
        if (!pursuits.length) attachBtn.focus();
        return;
      }
      setErr("");
      const p = pursuits[0];
      opts.onDraftProposal({ id: p.id, title: p.title }, question);
      resetAfterSend();
    }
    function setErr(msg) { errorEl.textContent = msg || ""; errorEl.hidden = !msg; }
    function send() {
      if (textarea.disabled) return;
      const v = textarea.value.trim();
      if (!v) return;
      if (draftBtn && DRAFT_PROPOSAL_RE.test(v) && pins.filter(p => p.type === "pursuit").length === 1) {
        draftFromPins(v);
        return;
      }
      const attachments = attachPayload(pins);
      opts.onSend(v, attachments);
      resetAfterSend();
    }
    function syncProposalHint() {
      if (!hintEl) return;
      const show = PROPOSAL_HINT_RE.test(textarea.value);
      hintEl.hidden = !show;
    }
    sendBtn.addEventListener("click", send);
    textarea.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    textarea.addEventListener("input", () => {
      autosize(textarea);
      syncSendState(textarea, sendBtn, !!opts.disabled);
      syncProposalHint();
    });
    return {
      el, input: textarea, sendBtn, attachBtn, errorEl, hintEl,
      getAttachments: () => attachPayload(pins),
      setBusy(on) {
        const disabled = on || !!opts.disabled;
        textarea.disabled = disabled;
        attachBtn.disabled = disabled;
        if (draftBtn) draftBtn.disabled = disabled;
        if (disabled) { closeAttachPicker(); closeDraftMenu(false); }
        syncSendState(textarea, sendBtn, disabled);
      },
      setError(msg) { errorEl.textContent = msg || ""; errorEl.hidden = !msg; }
    };
  }

  // Close the attach picker on outside click / Escape / navigation (same idea as the chat ⋯ menu).
  document.addEventListener("click", e => {
    if (!openAttachPicker) return;
    const t = e.target;
    if (openAttachPicker.el.contains(t) || (openAttachPicker.btn && openAttachPicker.btn.contains(t))) return;
    closeAttachPicker();
  });
  document.addEventListener("click", e => {
    if (!openDraftMenu) return;
    const t = e.target;
    if (openDraftMenu.el.contains(t) || (openDraftMenu.btn && openDraftMenu.btn.contains(t))) return;
    closeDraftMenu(false);
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && openAttachPicker) {
      e.preventDefault();
      e.stopPropagation();
      const btn = openAttachPicker.btn;
      closeAttachPicker();
      if (btn && btn.isConnected) btn.focus();
    }
  }, true);
  window.addEventListener("hashchange", () => closeAttachPicker());

  // ---------------- message rendering (DOM-built; no innerHTML of server/user text) ----------------
  const MD = () => window.BDMarkdown;
  const prefersReducedMotion = () => {
    try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); }
    catch (e) { return false; }
  };
  const TYPE_ICON = {
    pursuit: "board", client: "user", partner: "partners", contact: "user", calendar: "calendar",
    followup: "pin", response: "doc", roadmap: "roadmap", financial: "chart", activity: "log", file: "doc"
  };

  // Renumber server sids → 1..n in first-citation / sources order for display chips + inline cites.
  function citeIndex(text, sources) {
    const list = Array.isArray(sources) ? sources : [];
    const bySid = new Map(list.map(s => [s.sid, s]));
    const order = [];
    const re = /\[S(\d+)\]/g;
    let m;
    const raw = String(text || "");
    while ((m = re.exec(raw))) {
      const sid = "S" + m[1];
      if (bySid.has(sid) && !order.includes(sid)) order.push(sid);
    }
    list.forEach(s => { if (s && s.sid && bySid.has(s.sid) && !order.includes(s.sid)) order.push(s.sid); });
    const sidToNum = Object.create(null);
    const numbered = order.map((sid, i) => {
      sidToNum[sid] = i + 1;
      return Object.assign({}, bySid.get(sid), { displayNum: i + 1 });
    });
    return { knownSids: new Set(order), sidToNum, numbered };
  }

  function sourceChip(s) {
    const a = document.createElement("a");
    a.className = "ch-source-chip";
    a.setAttribute("data-sid", s.sid || "");
    // Only in-app hash routes, absolute http(s) URLs, or the same-origin client file download route
    // (/api/client-files/<id>/download, optional ?query of safe chars) are ever linked; anything else (javascript:,
    // data:, vbscript:, "//host", backslashes, "..", other relative paths) degrades to an inert "#".
    const raw = typeof s.url === "string" ? s.url : "";
    const url = /^#\//.test(raw) ? raw
      : /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(raw) ? raw
      : /^\/api\/client-files\/[A-Za-z0-9_-]+\/download(\?[A-Za-z0-9_=&.%-]*)?$/.test(raw) ? raw
      : "#";
    a.setAttribute("href", url);
    a.setAttribute("title", s.title || "");
    if (url.charAt(0) !== "#") {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
    const num = document.createElement("span");
    num.className = "ch-src-num";
    num.textContent = String(s.displayNum || "");
    const type = document.createElement("span");
    type.className = "ch-src-type";
    const ic = TYPE_ICON[s.type] || "doc";
    type.innerHTML = icon(ic);
    const typeLbl = document.createElement("span");
    typeLbl.className = "ch-src-type-lbl";
    typeLbl.textContent = s.type || "source";
    type.appendChild(typeLbl);
    const title = document.createElement("span");
    title.className = "ch-src-title";
    title.textContent = s.title || "";
    a.appendChild(num);
    a.appendChild(type);
    a.appendChild(title);
    return a;
  }

  // Sources: one collapsed "Sources" pill on the answer-actions row; the chip grid stays hidden until expanded.
  // LEGACY_FEATURES=chat-sources: always-visible "Sources" heading + source-card grid (#49).
  let sourcesListSeq = 0;
  function sourceCard(s) {
    const a = document.createElement("a");
    a.className = "ch-source-card";
    a.setAttribute("data-sid", s.sid || "");
    const raw = typeof s.url === "string" ? s.url : "";
    const url = /^#\//.test(raw) ? raw
      : /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(raw) ? raw
      : /^\/api\/client-files\/[A-Za-z0-9_-]+\/download(\?[A-Za-z0-9_=&.%-]*)?$/.test(raw) ? raw
      : "#";
    a.setAttribute("href", url);
    a.setAttribute("title", s.title || "");
    if (url.charAt(0) !== "#") {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
    const badge = document.createElement("span");
    badge.className = "ch-src-badge";
    badge.textContent = s.type || "source";
    const title = document.createElement("span");
    title.className = "ch-src-title";
    title.textContent = s.title || "";
    a.appendChild(badge);
    a.appendChild(title);
    return a;
  }
  function buildLegacySources(numbered) {
    if (!numbered || !numbered.length) return null;
    const wrap = document.createElement("div");
    wrap.className = "ch-legacy-sources";
    const label = document.createElement("p");
    label.className = "ch-sources-label";
    label.textContent = "Sources";
    const cards = document.createElement("div");
    cards.className = "ch-source-cards";
    numbered.forEach(s => cards.appendChild(sourceCard(s)));
    wrap.appendChild(label);
    wrap.appendChild(cards);
    return wrap;
  }
  function buildSourcesControls(numbered) {
    if (!numbered || !numbered.length) return null;
    const listId = `ch-src-list-${++sourcesListSeq}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn ghost sm ch-sources-toggle";
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", listId);
    btn.innerHTML = icon("chevronDown");
    const chev = btn.querySelector("svg");
    if (chev) chev.classList.add("ch-sources-chevron");
    const lbl = document.createElement("span");
    lbl.textContent = "Sources";
    btn.appendChild(lbl);
    const list = document.createElement("div");
    list.id = listId;
    list.className = "ch-sources";
    list.hidden = true;
    numbered.forEach(s => list.appendChild(sourceChip(s)));
    function setOpen(open) {
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      list.hidden = !open;
      if (chev) chev.classList.toggle("is-open", !!open);
    }
    btn.addEventListener("click", () => setOpen(btn.getAttribute("aria-expanded") !== "true"));
    btn._chSetSourcesOpen = setOpen;
    return { btn, list, setOpen };
  }

  function renderMarkdownInto(container, text, idx) {
    const md = MD();
    if (md && typeof md.render === "function") {
      const frag = md.render(text, { knownSids: idx.knownSids, sidToNum: idx.sidToNum });
      container.appendChild(frag);
    } else {
      // Fallback if chat-home-md.js failed to load: plain text only.
      const p = document.createElement("p");
      p.textContent = String(text || "");
      container.appendChild(p);
    }
  }

  function renderAssistantBody(container, text, sources, opts) {
    const idx = citeIndex(text, sources);
    container.innerHTML = "";
    renderMarkdownInto(container, text, idx);
    if (opts && opts.live) container.setAttribute("aria-live", "polite");
    else container.removeAttribute("aria-live");
  }

  function scrollThread(thread) {
    if (!thread) return;
    thread.scrollTop = thread.scrollHeight;
  }

  function userBubble(text) {
    const row = document.createElement("div");
    row.className = "ch-msg-row ch-msg-row-user";
    const div = document.createElement("div");
    div.className = "ch-msg-user";
    div.textContent = text;
    row.appendChild(div);
    return row;
  }

  function assistantAvatar() {
    const av = document.createElement("div");
    av.className = "ch-msg-avatar";
    av.setAttribute("aria-hidden", "true");
    av.setAttribute("title", APP_NAME);
    av.innerHTML = icon("ai");
    return av;
  }

  function answerPlainText(content, sources) {
    const idx = citeIndex(content, sources);
    const md = MD();
    if (md && typeof md.plainText === "function") return md.plainText(content, { knownSids: idx.knownSids });
    return String(content || "").replace(/\[S\d+\]/g, "").replace(/\*\*|`/g, "").trim();
  }
  function copyAnswerText(text) {
    const done = () => { if (A.toast) A.toast("Copied"); };
    const fail = () => { if (A.toast) A.toast("Could not copy"); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, fail);
    } else {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        done();
      } catch (e) { fail(); }
    }
  }
  const proposalProOn = () => !!(A.db && A.db.proposalPro);
  // Same roles as the ai-draft route (aiRoleOk): Admins and Editors.
  const canDraftProposal = () => !!(A.user && (A.user.role === "Admin" || A.user.role === "Editor"));
  const DRAFT_PROPOSAL_RE = /^\s*draft (a |the )?(full )?proposal for\b/i;
  // Conservative client copy of the server proposal-intent regex (hint under the composer; FOR-27b B2).
  const PROPOSAL_HINT_RE =
    /\b(?:write|draft|create|make|prepare|put\s+together|generate|build)\s+(?:(?:me|us)\s+)?(?:(?:a|an|the|our)\s+)?(?:(?:full|complete|whole|new)\s+)?proposals?\b/i;
  const ATTACH_PURSUIT_MSG = "Attach a pursuit first (use +), then choose Draft a proposal.";
  const ONE_PURSUIT_MSG = "Attach exactly one pursuit to draft a proposal.";
  function proposalSourceOf(sources) {
    if (!proposalProOn() || !Array.isArray(sources)) return null;
    const prop = sources.find(s => s && s.type === "proposal" && s.id);
    const pursuit = sources.find(s => s && s.type === "pursuit" && s.id);
    return prop && pursuit ? { sectionId: String(prop.id), pursuitId: String(pursuit.id) } : null;
  }
  async function copyProposalDraft(src, btn) {
    btn.disabled = true;
    try {
      const data = await A.api("GET", `/api/pursuits/${encodeURIComponent(src.pursuitId)}/proposals`);
      const sec = (data.items || []).find(s => s.id === src.sectionId);
      if (sec && sec.body) copyAnswerText(sec.body);
      else if (A.toast) A.toast("That draft is no longer on the pursuit.");
    } catch (err) {
      if (A.toast) A.toast(safeMsg(err && err.message, "Could not load the draft."));
    }
    btn.disabled = false;
  }
  function answerActions(content, sources, opts) {
    const bar = document.createElement("div");
    bar.className = "ch-answer-actions";
    // Sources pill first (FOR-27b B4); only when this answer has sources.
    if (opts && opts.sourcesBtn) bar.appendChild(opts.sourcesBtn);
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn ghost sm ch-answer-copy";
    copyBtn.innerHTML = icon("copy");
    const copyLbl = document.createElement("span");
    copyLbl.textContent = "Copy";
    copyBtn.appendChild(copyLbl);
    copyBtn.addEventListener("click", () => copyAnswerText(answerPlainText(content, sources)));
    bar.appendChild(copyBtn);
    // AI memory (AI_MEMORY_ENABLED): Remember on assistant answers when the flag is on and this chat can extract.
    if (opts && opts.chatId && A.db && A.db.aiMemory && canChat() && A.aiMemory && typeof A.aiMemory.rememberChat === "function") {
      const remBtn = document.createElement("button");
      remBtn.type = "button";
      remBtn.className = "btn ghost sm ch-answer-remember";
      remBtn.innerHTML = icon("ai");
      const remLbl = document.createElement("span");
      remLbl.textContent = "Remember";
      remBtn.appendChild(remLbl);
      remBtn.addEventListener("click", async () => {
        remBtn.disabled = true;
        try {
          const msg = await A.aiMemory.rememberChat(opts.chatId);
          if (A.toast) A.toast(msg);
        } catch (err) {
          if (A.toast) A.toast((err && err.message) || "Could not save to memory.");
        }
        remBtn.disabled = false;
      });
      bar.appendChild(remBtn);
    }
    // Pro proposal drafts (bootstrap.proposalPro): a "Drafted a full proposal" message carries a proposal source; its
    // Copy draft button copies the section body from the pursuit (the draft itself never lives in the chat).
    const proposalSrc = proposalSourceOf(sources);
    if (proposalSrc) {
      const draftBtn = document.createElement("button");
      draftBtn.type = "button";
      draftBtn.className = "btn ghost sm ch-answer-copy-draft";
      draftBtn.innerHTML = icon("copy");
      const draftLbl = document.createElement("span");
      draftLbl.textContent = "Copy draft";
      draftBtn.appendChild(draftLbl);
      draftBtn.addEventListener("click", () => copyProposalDraft(proposalSrc, draftBtn));
      bar.appendChild(draftBtn);
    }
    if (opts && opts.onRetry && !proposalSrc) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn ghost sm ch-answer-retry";
      retryBtn.innerHTML = icon("reset");
      const retryLbl = document.createElement("span");
      retryLbl.textContent = "Retry";
      retryBtn.appendChild(retryLbl);
      retryBtn.addEventListener("click", () => opts.onRetry());
      bar.appendChild(retryBtn);
    }
    return bar;
  }
  function assistantBubble(content, sources, opts) {
    const row = document.createElement("div");
    row.className = "ch-msg-row ch-msg-row-assistant";
    row.appendChild(assistantAvatar());
    const stack = document.createElement("div");
    stack.className = "ch-msg-stack";
    const div = document.createElement("div");
    div.className = "ch-msg-assistant";
    renderAssistantBody(div, content, sources, opts);
    stack.appendChild(div);
    const idx = citeIndex(content, sources);
    // LEGACY_FEATURES=chat-sources: always-open cards (outside the body so word-reveal cannot wipe them).
    // Keep the markdown renderer either way (safer than swapping back to #49 plain line/bullet parse).
    if (chatSourcesOn()) {
      const legacy = buildLegacySources(idx.numbered);
      if (legacy) stack.appendChild(legacy);
      stack.appendChild(answerActions(content, sources, opts));
    } else {
      const srcCtrl = buildSourcesControls(idx.numbered);
      const actOpts = Object.assign({}, opts, srcCtrl ? { sourcesBtn: srcCtrl.btn } : null);
      stack.appendChild(answerActions(content, sources, actOpts));
      if (srcCtrl) stack.appendChild(srcCtrl.list);
    }
    row.appendChild(stack);
    return row;
  }

  function typingBubble() {
    const row = document.createElement("div");
    row.className = "ch-msg-row ch-msg-row-assistant";
    row.appendChild(assistantAvatar());
    const stack = document.createElement("div");
    stack.className = "ch-msg-stack";
    const div = document.createElement("div");
    div.className = "ch-msg-assistant";
    const dots = document.createElement("div");
    dots.className = "ch-typing";
    dots.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span"));
    div.appendChild(dots);
    const status = document.createElement("span");
    status.className = "sr-only";
    status.setAttribute("role", "status");
    status.textContent = `${APP_NAME} is typing`;
    div.appendChild(status);
    stack.appendChild(div);
    row.appendChild(stack);
    return row;
  }

  // Word-by-word plain-text reveal, then swap to final markdown. Never shows partial markers like a lone "**".
  function revealAssistantMessage(bodyEl, text, sources, thread, animate) {
    const idx = citeIndex(text, sources);
    const finish = () => {
      renderAssistantBody(bodyEl, text, sources, { live: false });
      scrollThread(thread);
      if (A.announce) A.announce(`${APP_NAME} replied.`);
    };
    if (!animate || prefersReducedMotion()) {
      finish();
      return;
    }
    const md = MD();
    const plain = md && typeof md.plainText === "function"
      ? md.plainText(text, { knownSids: idx.knownSids })
      : String(text || "").replace(/\*\*|`/g, "");
    const words = plain.split(/(\s+)/).filter(p => p.length);
    if (words.length < 2) { finish(); return; }
    const duration = Math.min(1800, Math.max(600, Math.round(words.filter(w => /\S/.test(w)).length * 45)));
    const started = performance.now();
    bodyEl.innerHTML = "";
    bodyEl.removeAttribute("aria-live");
    const p = document.createElement("p");
    p.className = "ch-msg-reveal";
    bodyEl.appendChild(p);
    let i = 0;
    function step(now) {
      if (!bodyEl.isConnected) return; // user navigated away; the cached message renders fully on return
      const t = Math.min(1, (now - started) / duration);
      const target = Math.max(1, Math.ceil(t * words.length));
      while (i < target && i < words.length) {
        p.appendChild(document.createTextNode(words[i]));
        i++;
      }
      scrollThread(thread);
      if (i < words.length) {
        requestAnimationFrame(step);
      } else {
        finish();
      }
    }
    requestAnimationFrame(step);
  }

  function wireThreadCites(thread) {
    if (!thread || thread.dataset.chCiteWired) return;
    thread.dataset.chCiteWired = "1";
    thread.addEventListener("click", e => {
      const cite = e.target.closest(".ch-cite");
      if (!cite || !thread.contains(cite)) return;
      e.preventDefault();
      const sid = cite.getAttribute("data-sid");
      if (!sid) return;
      const row = cite.closest(".ch-msg-row-assistant") || thread;
      const toggle = row.querySelector(".ch-sources-toggle");
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") {
        if (typeof toggle._chSetSourcesOpen === "function") toggle._chSetSourcesOpen(true);
        else toggle.click();
      }
      const sidSel = CSS.escape ? CSS.escape(sid) : sid;
      const chip = row.querySelector(`.ch-source-chip[data-sid="${sidSel}"], .ch-source-card[data-sid="${sidSel}"]`);
      if (!chip) return;
      $$(".ch-source-chip.is-hl, .ch-source-card.is-hl", thread).forEach(el => el.classList.remove("is-hl"));
      chip.classList.add("is-hl");
      chip.focus();
      try { chip.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" }); }
      catch (err) { chip.scrollIntoView(false); }
      window.setTimeout(() => chip.classList.remove("is-hl"), 1600);
    });
  }

  function noteEl(msg) {
    const p = document.createElement("p");
    p.className = "ch-note";
    p.innerHTML = icon("user");
    const span = document.createElement("span");
    span.textContent = msg;
    p.appendChild(span);
    return p;
  }

  // ---------------- #/ and #/home: landing ----------------
  const CHIPS = [
    "What's due this week?",
    "Summarize our busiest active account",
    "Draft a capability statement for our top pursuit",
    "What follow-ups are open for me?"
  ];
  function greetingWord() {
    const h = new Date().getHours();
    return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
  }
  function setActiveRecent(id) {
    if (!els) return;
    $$(".ch-recent-item", els.recents).forEach(btn => {
      if (id && btn.dataset.chatId === id) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
    });
  }

  // Chats whose newest answer has not been shown yet: the thread view reveals that one answer once, then forgets it,
  // so re-opening a chat later never re-animates.
  const pendingReveal = new Set();
  // Set when a home submit fails, so the re-rendered home view gets the question and error back.
  let homeRestore = null;

  // The first question switches straight to the conversation layout: the question as a user bubble and an assistant
  // bubble with typing dots while the server answers.
  function pendingThreadView(el, question) {
    el.innerHTML = "";
    const wrap = document.createElement("section");
    wrap.className = "ch-chat-wrap ch-chat-pending";
    const thread = document.createElement("div");
    thread.className = "ch-thread";
    thread.setAttribute("aria-busy", "true");
    thread.appendChild(userBubble(question));
    thread.appendChild(typingBubble());
    wrap.appendChild(thread);
    el.appendChild(wrap);
    return wrap;
  }

  async function submitHome(question, composerBox, el, attachments) {
    composerBox.setError("");
    composerBox.setBusy(true);
    const body = { question };
    if (attachments && attachments.length) body.attachments = attachments;
    // LEGACY_FEATURES=chat-bubbles: stay on the home composer until the reply lands, then navigate (#49).
    // Keep attach / draft extras; only the immediate pending-thread swap is skipped.
    if (chatBubblesOn()) {
      try {
        const res = await A.api("POST", "/api/chats", body);
        chatCache[res.chat.id] = { chat: res.chat, messages: res.messages };
        bumpRecent(res.chat.id, res.chat.title);
        refreshUsage();
        if (res.draft && res.draft.jobId) pendingDraftPoll = { chatId: res.chat.id, jobId: res.draft.jobId };
        pendingReveal.add(res.chat.id);
        location.hash = `#/chat/${encodeURIComponent(res.chat.id)}`;
      } catch (err) {
        composerBox.setBusy(false);
        composerBox.input.value = question;
        autosize(composerBox.input);
        syncSendState(composerBox.input, composerBox.sendBtn, false);
        composerBox.setError(friendlyErr(err));
      }
      return;
    }
    const pending = el ? pendingThreadView(el, question) : null;
    try {
      const res = await A.api("POST", "/api/chats", body);
      chatCache[res.chat.id] = { chat: res.chat, messages: res.messages };
      bumpRecent(res.chat.id, res.chat.title);
      refreshUsage();
      if (res.draft && res.draft.jobId) pendingDraftPoll = { chatId: res.chat.id, jobId: res.draft.jobId };
      // Only move to the thread if the user is still on this pending view; never pull them off a page they opened
      // meanwhile (the new chat is already in Recents).
      if (!pending || pending.isConnected) {
        pendingReveal.add(res.chat.id);
        location.hash = `#/chat/${encodeURIComponent(res.chat.id)}`;
      }
    } catch (err) {
      if (pending && !pending.isConnected) { if (A.toast) A.toast(friendlyErr(err)); return; }
      if (pending) {
        homeRestore = { question, error: friendlyErr(err) };
        A.views.home.render(el);
        return;
      }
      composerBox.setBusy(false);
      composerBox.input.value = question;
      autosize(composerBox.input);
      syncSendState(composerBox.input, composerBox.sendBtn, false);
      composerBox.setError(friendlyErr(err));
    }
  }

  // ---------------- pro proposal drafts (bootstrap.proposalPro) ----------------
  const draftQuestion = (pursuit, q) => (q && q.trim()) || `Draft a full proposal for ${pursuit.title || "this pursuit"}`;
  const PROPOSAL_POLL_MS = 2000;
  const PROPOSAL_POLL_MAX_MS = 15 * 60 * 1000;
  // One active poll at a time; cleared on view change / terminal status / 404 / timeout.
  let activeProposalPoll = null;
  let pendingDraftPoll = null; // { chatId, jobId } — start after navigating to the new chat

  function stopProposalPoll() {
    if (!activeProposalPoll) return;
    if (activeProposalPoll.timer) window.clearTimeout(activeProposalPoll.timer);
    activeProposalPoll = null;
  }
  function proposalProgressText(job) {
    if (!job || job.status === "running") {
      const step = Number(job && job.step) || 0;
      const total = Number(job && job.total) || 8;
      return step < 1 ? "Starting the proposal" : `Writing section ${step} of ${total}`;
    }
    return String((job && job.message) || "");
  }
  function setProposalProgressLine(thread, text) {
    if (!thread) return;
    const rows = $$(".ch-msg-row-assistant", thread);
    const last = rows[rows.length - 1];
    const body = last && $(".ch-msg-assistant", last);
    if (!body) return;
    let line = $(".ch-proposal-progress", body);
    if (!line) {
      body.innerHTML = "";
      line = document.createElement("p");
      line.className = "ch-proposal-progress";
      line.setAttribute("role", "status");
      line.setAttribute("aria-live", "polite");
      body.appendChild(line);
    }
    line.textContent = text;
  }
  async function refreshChatAfterJob(id, thread, composerBox) {
    try {
      const data = await A.api("GET", `/api/chats/${encodeURIComponent(id)}`);
      if (currentChatId !== id) return;
      chatCache[id] = data;
      renderThread(thread, data.messages, {
        onRetry: composerBox ? () => retryLastAnswer(id, thread, composerBox) : null,
        busy: !!(composerBox && composerBox.input && composerBox.input.disabled),
        chatId: id
      });
    } catch (err) {
      if (currentChatId !== id) return;
      setProposalProgressLine(thread, safeMsg(err && err.message, "Could not refresh the chat."));
    }
  }
  function startProposalJobPoll(id, jobId, thread, composerBox) {
    stopProposalPoll();
    const startedAt = Date.now();
    const state = { timer: null, jobId, chatId: id };
    activeProposalPoll = state;
    setProposalProgressLine(thread, "Starting the proposal");
    const schedule = (ms) => {
      if (activeProposalPoll !== state) return;
      state.timer = window.setTimeout(run, ms);
    };
    const run = async () => {
      if (activeProposalPoll !== state) return;
      if (currentChatId !== id || !thread.isConnected) { stopProposalPoll(); return; }
      if (Date.now() - startedAt > PROPOSAL_POLL_MAX_MS) { stopProposalPoll(); return; }
      try {
        const job = await A.api("GET", `/api/proposal-jobs/${encodeURIComponent(jobId)}`);
        if (activeProposalPoll !== state || currentChatId !== id || !thread.isConnected) { stopProposalPoll(); return; }
        if (!job || job.status !== "running") {
          stopProposalPoll();
          if (job && (job.status === "partial" || job.status === "failed")) {
            setProposalProgressLine(thread, proposalProgressText(job));
          }
          await refreshChatAfterJob(id, thread, composerBox);
          if (composerBox) {
            composerBox.setBusy(false);
            try { composerBox.input.focus(); } catch (e) { /* ignore */ }
          }
          return;
        }
        setProposalProgressLine(thread, proposalProgressText(job));
        schedule(PROPOSAL_POLL_MS);
      } catch (err) {
        if (activeProposalPoll !== state) return;
        if (err && err.status === 404) {
          stopProposalPoll();
          await refreshChatAfterJob(id, thread, composerBox);
          if (composerBox) composerBox.setBusy(false);
          return;
        }
        if (currentChatId !== id || !thread.isConnected) { stopProposalPoll(); return; }
        schedule(PROPOSAL_POLL_MS);
      }
    };
    schedule(0);
  }

  // Landing composer: POST /api/chats/draft-proposal creates the chat (like POST /api/chats does for a question).
  async function draftProposalHome(pursuit, q, composerBox, el) {
    const question = draftQuestion(pursuit, q);
    composerBox.setError("");
    composerBox.setBusy(true);
    const pending = el ? pendingThreadView(el, question) : null;
    try {
      const res = await A.api("POST", "/api/chats/draft-proposal", { pursuitId: pursuit.id, question, async: true });
      chatCache[res.chat.id] = { chat: res.chat, messages: res.messages };
      bumpRecent(res.chat.id, res.chat.title);
      refreshUsage();
      if (res.jobId) pendingDraftPoll = { chatId: res.chat.id, jobId: res.jobId };
      if (!pending || pending.isConnected) {
        pendingReveal.add(res.chat.id);
        location.hash = `#/chat/${encodeURIComponent(res.chat.id)}`;
      }
    } catch (err) {
      if (pending && !pending.isConnected) { if (A.toast) A.toast(friendlyErr(err)); return; }
      if (pending) {
        homeRestore = { question, error: friendlyErr(err) };
        A.views.home.render(el);
        return;
      }
      composerBox.setBusy(false);
      composerBox.setError(friendlyErr(err));
    }
  }

  // Open thread: POST /api/chats/:id/draft-proposal appends the user line and the short assistant link message.
  async function draftProposalContinue(id, pursuit, q, thread, composerBox) {
    const question = draftQuestion(pursuit, q);
    composerBox.setError("");
    wireThreadCites(thread);
    const userEl = userBubble(question);
    thread.appendChild(userEl);
    const typing = typingBubble();
    thread.appendChild(typing);
    scrollThread(thread);
    composerBox.setBusy(true);
    try {
      const res = await A.api("POST", `/api/chats/${encodeURIComponent(id)}/draft-proposal`, {
        pursuitId: pursuit.id, question, async: true
      });
      typing.remove();
      const cached = chatCache[id];
      if (cached) cached.messages.push({ role: "user", content: question, sources: [], createdAt: "" }, res.message);
      bumpRecent(id, (allChats.find(c => c.id === id) || {}).title);
      refreshUsage();
      renderThread(thread, (chatCache[id] && chatCache[id].messages) || [], { onRetry: null, chatId: id });
      if (res.jobId) startProposalJobPoll(id, res.jobId, thread, composerBox);
      else {
        composerBox.setBusy(false);
        refreshThreadActions(thread, id, composerBox);
        composerBox.input.focus();
      }
    } catch (err) {
      typing.remove();
      if (thread.lastChild === userEl) thread.removeChild(userEl);
      composerBox.setError(friendlyErr(err));
      composerBox.setBusy(false);
      refreshThreadActions(thread, id, composerBox);
      composerBox.input.focus();
    }
  }

  A.views.home = {
    title: "Chat Home",
    render(el) {
      stopProposalPoll();
      currentChatId = null;
      setActiveRecent(null);
      const firstName = ((A.user && A.user.name) || "").trim().split(/\s+/)[0] || "there";
      const reason = disabledReason();
      el.innerHTML = "";
      const wrap = document.createElement("section");
      wrap.className = "ch-home";

      const greet = document.createElement("div");
      greet.className = "ch-greeting";
      const glyph = document.createElement("span");
      glyph.className = "ch-greeting-glyph";
      glyph.innerHTML = icon("ai");
      const gtext = document.createElement("div");
      const h1 = document.createElement("h1");
      h1.textContent = `Good ${greetingWord()}, ${firstName}`;
      const sub = document.createElement("p");
      sub.className = "ch-sub";
      sub.textContent = "Ask about any pursuit, client, partner, contact, deadline or file you can already see.";
      gtext.appendChild(h1);
      gtext.appendChild(sub);
      greet.appendChild(glyph);
      greet.appendChild(gtext);
      wrap.appendChild(greet);

      if (reason) wrap.appendChild(noteEl(reason));

      // Batch 3 first-run checklist (first-run.js): only on a site with no clients and no pursuits, for people who can
      // add them; dismissible, compact, never a modal. A failure never breaks the chat.
      if (A.firstRun && typeof A.firstRun.mount === "function") { try { A.firstRun.mount(wrap); } catch (e) { /* chat still renders */ } }

      // Batch 3 Today (today.js): follow-ups, Respond-by and calendar items due now, above the chat. Collapsible; the
      // composer below stays the landing experience. A Today failure never breaks the chat.
      if (A.today && typeof A.today.mount === "function") { try { A.today.mount(wrap); } catch (e) { /* chat still renders */ } }

      const composerBox = buildComposer({
        disabled: !!reason,
        placeholder: composerPlaceholder("home"),
        onSend: (q, attachments) => submitHome(q, composerBox, el, attachments),
        onDraftProposal: proposalProOn() ? (pursuit, q) => draftProposalHome(pursuit, q, composerBox, el) : null
      });
      // The landing composer is focused on every visit, so Cmd/Ctrl+K may open the command bar from it while it is
      // still empty (nothing typed yet). Any other field, or this one with text in it, keeps the keys.
      composerBox.input.setAttribute("data-cmdk-ok", "");
      wrap.appendChild(composerBox.el);
      const restore = homeRestore;
      homeRestore = null;

      const chips = document.createElement("div");
      chips.className = "ch-chip-row";
      CHIPS.forEach(q => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ch-chip";
        b.textContent = q;
        b.disabled = !!reason;
        b.addEventListener("click", () => submitHome(q, composerBox, el, []));
        chips.appendChild(b);
      });
      wrap.appendChild(chips);

      el.appendChild(wrap);
      if (restore && !reason) {
        composerBox.input.value = restore.question;
        autosize(composerBox.input);
        syncSendState(composerBox.input, composerBox.sendBtn, false);
        composerBox.setError(restore.error);
      }
      if (!reason) composerBox.input.focus();
    }
  };

  // ---------------- #/chat/<id>: thread ----------------
  function parseChatId() {
    const raw = (location.hash.split("/")[2] || "").split("?")[0];
    try { return decodeURIComponent(raw); } catch (e) { return ""; }
  }
  function lastAssistantIndex(messages) {
    const list = messages || [];
    for (let i = list.length - 1; i >= 0; i--) if (list[i].role === "assistant") return i;
    return -1;
  }
  function renderThread(thread, messages, opts) {
    thread.innerHTML = "";
    wireThreadCites(thread);
    const list = messages || [];
    const lastAi = lastAssistantIndex(list);
    const canRetry = !!(opts && opts.onRetry && !opts.busy);
    const chatId = opts && opts.chatId ? opts.chatId : null;
    list.forEach((m, i) => {
      // Re-opening an existing chat: no reveal animation — only the newest live answer animates.
      if (m.role === "user") thread.appendChild(userBubble(m.content));
      else {
        const bubbleOpts = {
          onRetry: (canRetry && i === lastAi) ? opts.onRetry : null,
          chatId
        };
        thread.appendChild(assistantBubble(m.content, m.sources, bubbleOpts));
      }
    });
    scrollThread(thread);
  }
  // First open right after the home submit: earlier messages static, the newest assistant answer revealed once.
  function renderThreadRevealLast(thread, messages, opts) {
    const list = messages || [];
    const last = list[list.length - 1];
    if (!last || last.role === "user") { renderThread(thread, list, opts); return; }
    renderThread(thread, list.slice(0, -1), { onRetry: null, chatId: opts && opts.chatId });
    const row = assistantBubble(last.content, last.sources, {
      onRetry: opts && opts.onRetry ? opts.onRetry : null,
      chatId: opts && opts.chatId ? opts.chatId : null
    });
    // Replace body with typing, then reveal into the same bubble (keeps the actions bar).
    const bodyEl = $(".ch-msg-assistant", row);
    if (bodyEl) {
      bodyEl.innerHTML = "";
      const dots = document.createElement("div");
      dots.className = "ch-typing";
      dots.setAttribute("aria-hidden", "true");
      for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span"));
      bodyEl.appendChild(dots);
    }
    thread.appendChild(row);
    if (bodyEl) revealAssistantMessage(bodyEl, last.content, last.sources, thread, true);
  }
  function refreshThreadActions(thread, id, composerBox) {
    const cached = chatCache[id];
    if (!cached) return;
    renderThread(thread, cached.messages, {
      onRetry: () => retryLastAnswer(id, thread, composerBox),
      busy: !!(composerBox && composerBox.input && composerBox.input.disabled),
      chatId: id
    });
  }
  async function submitContinue(id, question, thread, composerBox, attachments) {
    composerBox.setError("");
    wireThreadCites(thread);
    const userEl = userBubble(question);
    thread.appendChild(userEl);
    // Typing dots: CSS keyframes honor prefers-reduced-motion (static dots when reduced).
    const typing = typingBubble();
    thread.appendChild(typing);
    scrollThread(thread);
    composerBox.setBusy(true);
    const body = { question };
    if (attachments && attachments.length) body.attachments = attachments;
    try {
      const res = await A.api("POST", `/api/chats/${encodeURIComponent(id)}/messages`, body);
      typing.remove();
      const cached = chatCache[id];
      if (cached) cached.messages.push({ role: "user", content: question, sources: [], createdAt: "" }, res.message);
      bumpRecent(id, (allChats.find(c => c.id === id) || {}).title);
      refreshUsage();
      // Re-render so Retry stays only on the newest answer; animate the new body.
      renderThread(thread, (chatCache[id] && chatCache[id].messages) || [], { onRetry: null, chatId: id });
      if (res.draft && res.draft.jobId) {
        startProposalJobPoll(id, res.draft.jobId, thread, composerBox);
        return;
      }
      const rows = $$(".ch-msg-row-assistant", thread);
      const lastRow = rows[rows.length - 1];
      const bodyEl = lastRow && $(".ch-msg-assistant", lastRow);
      if (bodyEl) {
        bodyEl.innerHTML = "";
        const dots = document.createElement("div");
        dots.className = "ch-typing";
        dots.setAttribute("aria-hidden", "true");
        for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span"));
        bodyEl.appendChild(dots);
        revealAssistantMessage(bodyEl, res.message.content, res.message.sources, thread, true);
      }
    } catch (err) {
      typing.remove();
      if (thread.lastChild === userEl) thread.removeChild(userEl);
      composerBox.setError(friendlyErr(err));
      composerBox.input.value = question;
      autosize(composerBox.input);
      syncSendState(composerBox.input, composerBox.sendBtn, false);
    } finally {
      if (!(activeProposalPoll && activeProposalPoll.chatId === id)) {
        composerBox.setBusy(false);
        refreshThreadActions(thread, id, composerBox);
        composerBox.input.focus();
      }
    }
  }
  async function retryLastAnswer(id, thread, composerBox) {
    if (!composerBox || composerBox.input.disabled) return;
    const cached = chatCache[id];
    if (!cached || !cached.messages || !cached.messages.length) return;
    const lastAi = lastAssistantIndex(cached.messages);
    if (lastAi < 1 || cached.messages[lastAi - 1].role !== "user") return;
    composerBox.setError("");
    composerBox.setBusy(true);
    // Show typing in place of the latest answer without adding another user bubble.
    renderThread(thread, cached.messages.slice(0, lastAi), { onRetry: null, chatId: id });
    const typing = typingBubble();
    thread.appendChild(typing);
    scrollThread(thread);
    try {
      const res = await A.api("POST", `/api/chats/${encodeURIComponent(id)}/retry`, {});
      cached.messages[lastAi] = res.message;
      bumpRecent(id, (allChats.find(c => c.id === id) || {}).title);
      refreshUsage();
      typing.remove();
      renderThread(thread, cached.messages, { onRetry: null, chatId: id });
      const rows = $$(".ch-msg-row-assistant", thread);
      const lastRow = rows[rows.length - 1];
      const bodyEl = lastRow && $(".ch-msg-assistant", lastRow);
      if (bodyEl) {
        bodyEl.innerHTML = "";
        const dots = document.createElement("div");
        dots.className = "ch-typing";
        dots.setAttribute("aria-hidden", "true");
        for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span"));
        bodyEl.appendChild(dots);
        revealAssistantMessage(bodyEl, res.message.content, res.message.sources, thread, true);
      }
    } catch (err) {
      typing.remove();
      composerBox.setError(friendlyErr(err));
    } finally {
      composerBox.setBusy(false);
      refreshThreadActions(thread, id, composerBox);
      composerBox.input.focus();
    }
  }

  A.views.chat = {
    title: "Chat",
    render(el) {
      const id = parseChatId();
      if (!id || currentChatId !== id) stopProposalPoll();
      currentChatId = id || null;
      setActiveRecent(currentChatId);
      el.innerHTML = "";
      const wrap = document.createElement("section");
      wrap.className = "ch-chat-wrap";

      const head = document.createElement("div");
      head.className = "ch-chat-head";
      const newBtn = document.createElement("button");
      newBtn.type = "button";
      newBtn.className = "btn ghost";
      newBtn.innerHTML = icon("plus");
      const newLbl = document.createElement("span");
      newLbl.textContent = newChatLabel();
      newBtn.appendChild(newLbl);
      newBtn.addEventListener("click", goHome);
      head.appendChild(newBtn);
      // Chat options (⋯ → Rename / Delete) at the right end of the thread header; only roles that can use Chat Home own chats.
      if (id && canChat()) {
        const opts = chatOptsButton(id, "ch-chat-head-opts");
        opts.addEventListener("click", () => toggleChatMenu(opts));
        head.appendChild(opts);
      }
      wrap.appendChild(head);

      const thread = document.createElement("div");
      thread.className = "ch-thread";
      wrap.appendChild(thread);

      const dock = document.createElement("div");
      dock.className = "ch-composer-dock";
      wrap.appendChild(dock);
      el.appendChild(wrap);

      if (!id) { thread.appendChild(noteEl("Chat not found.")); return; }

      let composerBox = null;
      const reason = disabledReason();
      if (reason) {
        dock.appendChild(noteEl(reason));
      } else {
        composerBox = buildComposer({
          disabled: false,
        placeholder: composerPlaceholder("thread"),
        onSend: (q, attachments) => submitContinue(id, q, thread, composerBox, attachments),
          onDraftProposal: proposalProOn() ? (pursuit, q) => draftProposalContinue(id, pursuit, q, thread, composerBox) : null
        });
        dock.appendChild(composerBox.el);
      }

      const threadOpts = {
        onRetry: composerBox ? () => retryLastAnswer(id, thread, composerBox) : null,
        chatId: id
      };

      const maybeStartPendingPoll = () => {
        if (!pendingDraftPoll || pendingDraftPoll.chatId !== id) return;
        const jobId = pendingDraftPoll.jobId;
        pendingDraftPoll = null;
        if (composerBox) composerBox.setBusy(true);
        startProposalJobPoll(id, jobId, thread, composerBox);
      };

      const cached = chatCache[id];
      if (cached) {
        // Skip the reveal animation when a draft job is about to drive progress text in this bubble.
        if (pendingDraftPoll && pendingDraftPoll.chatId === id) {
          pendingReveal.delete(id);
          renderThread(thread, cached.messages, threadOpts);
        } else if (pendingReveal.has(id)) {
          pendingReveal.delete(id);
          renderThreadRevealLast(thread, cached.messages, threadOpts);
        } else {
          renderThread(thread, cached.messages, threadOpts);
        }
        maybeStartPendingPoll();
        return;
      }

      const loading = document.createElement("p");
      loading.className = "muted small";
      loading.textContent = "Loading…";
      thread.appendChild(loading);

      A.api("GET", `/api/chats/${encodeURIComponent(id)}`).then(data => {
        if (currentChatId !== id) return;
        chatCache[id] = data;
        renderThread(thread, data.messages, threadOpts);
        maybeStartPendingPoll();
      }).catch(err => {
        if (currentChatId !== id) return;
        thread.innerHTML = "";
        thread.appendChild(noteEl(safeMsg(err && err.message, "Chat not found.")));
      });
    }
  };

  // ---------------- wire into the existing bootstrap/render lifecycle ----------------
  buildSkeleton();

  const prevAfterRefresh = A.afterRefresh;
  A.afterRefresh = function (db) {
    if (typeof prevAfterRefresh === "function") prevAfterRefresh(db);
    const newTxt = $(".ch-new-chat-text");
    if (newTxt) newTxt.textContent = newChatLabel();
    syncAccountChip();
    loadRecents();
    themeSyncArmed = true;
    syncThemeFromServer();
  };
  window.addEventListener("focus", retryThemeSync);
  window.addEventListener("hashchange", retryThemeSync);

  // Keeps the Recents "active" highlight in sync when the user leaves to any other page (A.views.home/.chat
  // already clear/set it themselves; every other existing view is otherwise untouched).
  const prevRender = A.render;
  A.render = function () {
    prevRender();
    if (A.route() !== "chat") setActiveRecent(null);
    syncNavActive();
  };
  // Saved searches re-render the rail through A.renderNav; keep the same active-state rule after those too.
  if (typeof A.renderNav === "function") {
    const prevRenderNav = A.renderNav;
    A.renderNav = function () {
      const out = prevRenderNav.apply(this, arguments);
      syncNavActive();
      return out;
    };
  }

  // Only the real current page is highlighted. On #/ (home) and #/chat/<id> no rail nav item is current: any stray
  // aria-current is dropped (client.js renderNav rebuilds the links, with the right one, on the next page), New is the
  // current item on home, and the open chat's Recents row is current in a thread (setActiveRecent).
  function syncNavActive() {
    if (!els || !A.db) return;
    const r = A.route();
    const onChat = isChatRoute(r);
    document.body.classList.toggle("ch-on-chat", onChat);
    const nav = $("#nav");
    if (onChat && nav) $$("a[aria-current]", nav).forEach(a => a.removeAttribute("aria-current"));
    if (r === "home") els.newChat.setAttribute("aria-current", "page");
    else els.newChat.removeAttribute("aria-current");
  }

  // ---------------- page polish on existing (flag-off) views, from here only ----------------
  // Runs after #view changes (batched per frame). Text edits use textContent on text nodes, never innerHTML; every step
  // is idempotent and a no-op when the markup differs from what it expects.
  function dedupePermIntro(view) {
    $$(".perm-intro", view).forEach(intro => {
      const sec = intro.closest(".set-sec");
      const help = sec && $(".set-help", sec);
      if (!help) return;
      const first = help.textContent || "";
      Array.from(intro.childNodes).forEach(n => {
        if (n.nodeType !== 3) return;
        const next = stripRepeatedSentence(first, n.textContent, OWNER_SENTENCE);
        if (next !== n.textContent) n.textContent = next;
      });
    });
  }
  // Client page KPI hints (e.g. "Contract Value × Target %") are one line with an ellipsis in CSS; the full text goes in
  // the tooltip.
  function titleKpiHints(view) {
    $$(".client-kpis .tile .hint", view).forEach(h => {
      const t = (h.textContent || "").trim();
      if (t && h.getAttribute("title") !== t) h.setAttribute("title", t);
    });
  }
  // Settings tabs are one scrollable row (chat-home.css); fade the edge that has more tabs and keep the current tab
  // in view on first paint (scrollLeft on the strip only, so the page itself never scrolls).
  function syncTabStrip(ul) {
    const max = ul.scrollWidth - ul.clientWidth;
    ul.classList.toggle("ch-fade-start", max > 1 && ul.scrollLeft > 1);
    ul.classList.toggle("ch-fade-end", max > 1 && ul.scrollLeft < max - 1);
  }
  function wireTabStrips(view) {
    $$(".set-tabs ul", view).forEach(ul => {
      if (!ul.dataset.chStrip) {
        ul.dataset.chStrip = "1";
        ul.addEventListener("scroll", () => syncTabStrip(ul), { passive: true });
        const cur = $('a[aria-current="page"]', ul);
        if (cur) {
          const over = cur.getBoundingClientRect().right - ul.getBoundingClientRect().right;
          if (over > 0) ul.scrollLeft += over + 32;
        }
      }
      syncTabStrip(ul);
    });
  }
  function polishView() {
    const view = $("#view");
    if (!view) return;
    dedupePermIntro(view);
    titleKpiHints(view);
    wireTabStrips(view);
  }
  let polishQueued = false;
  function queuePolish() {
    if (polishQueued) return;
    polishQueued = true;
    requestAnimationFrame(() => { polishQueued = false; polishView(); });
  }
  const viewEl = $("#view");
  if (viewEl && typeof MutationObserver === "function") {
    new MutationObserver(queuePolish).observe(viewEl, { childList: true, subtree: true });
  }
  window.addEventListener("resize", queuePolish, { passive: true });
})();
