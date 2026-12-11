/* Per-user AI memory UI (AI_MEMORY_ENABLED only). Injected by pages.ts when the flag is on.
   #/memory page, account-menu / Settings links, and Chat Home "Remember" helper.
   CSP: script-src 'self' — no inline handlers. Every memory string goes through textContent or App.esc —
   never innerHTML with user/server text. */
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { icon } = A;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const MEMORY_ROLES = new Set(["Admin", "Editor", "Manager"]);
  const MAX_TEXT = 500;
  const canUseMemory = () => !!(A.user && MEMORY_ROLES.has(A.user.role));
  const memoryOn = () => !!(A.db && A.db.aiMemory);

  const kindLabel = k => (k === "preference" ? "Preference" : "Fact");
  const sourceLabel = s => (s === "chat" ? "From chat" : "Added by you");
  const fmtDate = iso => {
    if (!iso) return "";
    const d = String(iso).slice(0, 10);
    return A.fmtDay ? A.fmtDay(d) : d;
  };

  function emptyState() {
    const wrap = document.createElement("div");
    wrap.className = "mem-empty empty";
    const h = document.createElement("h3");
    h.textContent = "Nothing saved yet";
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Memories are short facts and preferences the AI can use in Chat Home answers. They are private to you — other people on this account cannot see them.";
    wrap.appendChild(h);
    wrap.appendChild(p);
    return wrap;
  }

  function rowEl(m, reload) {
    const row = document.createElement("article");
    row.className = "mem-row";
    row.dataset.id = m.id;

    const head = document.createElement("div");
    head.className = "mem-row-head";

    const badges = document.createElement("div");
    badges.className = "mem-badges";
    const kind = document.createElement("span");
    kind.className = "tag" + (m.kind === "preference" ? " info" : " neutral");
    kind.textContent = kindLabel(m.kind);
    const src = document.createElement("span");
    src.className = "tag neutral";
    src.textContent = sourceLabel(m.source);
    badges.appendChild(kind);
    badges.appendChild(src);

    const when = document.createElement("time");
    when.className = "mem-date muted small";
    when.dateTime = String(m.updatedAt || m.createdAt || "").slice(0, 10);
    when.textContent = fmtDate(m.updatedAt || m.createdAt);

    head.appendChild(badges);
    head.appendChild(when);

    const body = document.createElement("div");
    body.className = "mem-body";
    const text = document.createElement("p");
    text.className = "mem-text";
    text.textContent = m.text;
    body.appendChild(text);

    const acts = document.createElement("div");
    acts.className = "mem-acts";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn ghost sm";
    editBtn.textContent = "Edit";
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn ghost sm danger-ghost";
    delBtn.textContent = "Delete";
    acts.appendChild(editBtn);
    acts.appendChild(delBtn);

    row.appendChild(head);
    row.appendChild(body);
    row.appendChild(acts);

    editBtn.addEventListener("click", () => {
      body.innerHTML = "";
      acts.innerHTML = "";
      const ta = document.createElement("textarea");
      ta.className = "mem-edit";
      ta.maxLength = MAX_TEXT;
      ta.rows = 3;
      ta.value = m.text;
      const counter = document.createElement("p");
      counter.className = "small muted mem-counter";
      const syncCount = () => { counter.textContent = `${ta.value.length} / ${MAX_TEXT}`; };
      syncCount();
      ta.addEventListener("input", syncCount);
      const save = document.createElement("button");
      save.type = "button";
      save.className = "btn sm";
      save.textContent = "Save";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "btn ghost sm";
      cancel.textContent = "Cancel";
      body.appendChild(ta);
      body.appendChild(counter);
      acts.appendChild(save);
      acts.appendChild(cancel);
      ta.focus();
      cancel.addEventListener("click", () => reload());
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          await A.api("PUT", `/api/me/memories/${encodeURIComponent(m.id)}`, { text: ta.value });
          if (A.toast) A.toast("Memory updated");
          reload();
        } catch (err) {
          if (A.toast) A.toast((err && err.message) || "Could not save memory.");
          save.disabled = false;
        }
      });
    });

    delBtn.addEventListener("click", () => {
      A.confirm({
        title: "Delete this memory?",
        message: "Remove this memory from what the AI remembers about you.",
        confirmLabel: "Delete",
        danger: true,
        onConfirm: async () => {
          try {
            await A.api("DELETE", `/api/me/memories/${encodeURIComponent(m.id)}`);
            if (A.toast) A.toast("Memory deleted");
            reload();
          } catch (err) {
            if (A.toast) A.toast((err && err.message) || "Could not delete memory.");
          }
        }
      });
    });

    return row;
  }

  async function paint(el) {
    const box = $("#mem-panel", el);
    if (!box) return;
    box.textContent = "";
    const loading = document.createElement("p");
    loading.className = "muted small";
    loading.textContent = "Loading…";
    box.appendChild(loading);

    let data;
    try {
      data = await A.api("GET", "/api/me/memories");
    } catch (err) {
      box.textContent = "";
      const errP = document.createElement("p");
      errP.className = "small err-text";
      errP.textContent = (err && err.message) || "Could not load memories.";
      box.appendChild(errP);
      return;
    }
    if (!box.isConnected) return;
    box.textContent = "";

    const settings = document.createElement("section");
    settings.className = "card mem-settings";
    const setHead = document.createElement("div");
    setHead.className = "card-head";
    const setH = document.createElement("h2");
    setH.textContent = "Memory";
    setHead.appendChild(setH);
    settings.appendChild(setHead);
    const toggleRow = document.createElement("label");
    toggleRow.className = "mem-toggle";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = data.enabled !== false;
    const toggleLbl = document.createElement("span");
    toggleLbl.textContent = "Let the AI remember things about me";
    toggleRow.appendChild(cb);
    toggleRow.appendChild(toggleLbl);
    settings.appendChild(toggleRow);
    const help = document.createElement("p");
    help.className = "small muted";
    help.textContent = "When on, Chat Home can save and use short memories that are private to you.";
    settings.appendChild(help);
    cb.addEventListener("change", async () => {
      cb.disabled = true;
      try {
        await A.api("PUT", "/api/me/memory-settings", { enabled: cb.checked });
        if (A.toast) A.toast(cb.checked ? "Memory is on" : "Memory is off");
      } catch (err) {
        cb.checked = !cb.checked;
        if (A.toast) A.toast((err && err.message) || "Could not update setting.");
      }
      cb.disabled = false;
    });
    box.appendChild(settings);

    const listCard = document.createElement("section");
    listCard.className = "card mem-list-card";
    const listHead = document.createElement("div");
    listHead.className = "card-head mem-list-head";
    const listH = document.createElement("h2");
    listH.textContent = "What the AI remembers";
    listHead.appendChild(listH);
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "btn ghost sm danger-ghost";
    forget.textContent = "Forget everything";
    forget.disabled = !(data.memories && data.memories.length);
    listHead.appendChild(forget);
    listCard.appendChild(listHead);

    const list = document.createElement("div");
    list.className = "mem-list";
    const memories = Array.isArray(data.memories) ? data.memories : [];
    if (!memories.length) {
      list.appendChild(emptyState());
    } else {
      const reload = () => paint(el);
      memories.forEach(m => list.appendChild(rowEl(m, reload)));
    }
    listCard.appendChild(list);

    forget.addEventListener("click", () => {
      A.confirm({
        title: "Forget everything?",
        message: "Delete every memory the AI has about you. This cannot be undone here.",
        confirmLabel: "Forget everything",
        danger: true,
        onConfirm: async () => {
          try {
            await A.api("DELETE", "/api/me/memories");
            if (A.toast) A.toast("All memories cleared");
            paint(el);
          } catch (err) {
            if (A.toast) A.toast((err && err.message) || "Could not clear memories.");
          }
        }
      });
    });
    box.appendChild(listCard);

    const addCard = document.createElement("section");
    addCard.className = "card mem-add-card";
    const addHead = document.createElement("div");
    addHead.className = "card-head";
    const addH = document.createElement("h2");
    addH.textContent = "Add a memory";
    addHead.appendChild(addH);
    addCard.appendChild(addHead);
    const form = document.createElement("form");
    form.className = "form mem-add-form";
    form.setAttribute("novalidate", "");
    const field = document.createElement("div");
    field.className = "field";
    const lbl = document.createElement("label");
    lbl.className = "lbl";
    lbl.htmlFor = "mem-add-text";
    lbl.textContent = "Memory text";
    const ta = document.createElement("textarea");
    ta.id = "mem-add-text";
    ta.name = "text";
    ta.rows = 3;
    ta.maxLength = MAX_TEXT;
    ta.required = true;
    ta.placeholder = "e.g. Prefers concise bullet answers";
    const counter = document.createElement("p");
    counter.className = "small muted mem-counter";
    const syncCount = () => { counter.textContent = `${ta.value.length} / ${MAX_TEXT}`; };
    syncCount();
    ta.addEventListener("input", syncCount);
    field.appendChild(lbl);
    field.appendChild(ta);
    field.appendChild(counter);
    const kindField = document.createElement("div");
    kindField.className = "field";
    const kindLbl = document.createElement("label");
    kindLbl.className = "lbl";
    kindLbl.htmlFor = "mem-add-kind";
    kindLbl.textContent = "Kind";
    const kindSel = document.createElement("select");
    kindSel.id = "mem-add-kind";
    kindSel.name = "kind";
    [["fact", "Fact"], ["preference", "Preference"]].forEach(([v, label]) => {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = label;
      kindSel.appendChild(opt);
    });
    kindField.appendChild(kindLbl);
    kindField.appendChild(kindSel);
    const actions = document.createElement("div");
    actions.className = "actions";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "btn";
    submit.textContent = "Add memory";
    actions.appendChild(submit);
    form.appendChild(field);
    form.appendChild(kindField);
    form.appendChild(actions);
    form.addEventListener("submit", async ev => {
      ev.preventDefault();
      submit.disabled = true;
      try {
        await A.api("POST", "/api/me/memories", { text: ta.value, kind: kindSel.value });
        if (A.toast) A.toast("Memory added");
        paint(el);
      } catch (err) {
        if (A.toast) A.toast((err && err.message) || "Could not add memory.");
        submit.disabled = false;
      }
    });
    addCard.appendChild(form);
    box.appendChild(addCard);
  }

  A.views.memory = {
    title: "What the AI remembers",
    async render(el) {
      if (!memoryOn() || !canUseMemory()) {
        el.textContent = "";
        const head = document.createElement("div");
        head.className = "page-head";
        const wrap = document.createElement("div");
        const h1 = document.createElement("h1");
        h1.textContent = "What the AI remembers";
        const p = document.createElement("p");
        p.className = "muted";
        p.textContent = !memoryOn()
          ? "AI memory is not available on this site."
          : "Only Admins, Editors and Managers can use AI memory.";
        wrap.appendChild(h1);
        wrap.appendChild(p);
        head.appendChild(wrap);
        el.appendChild(head);
        return;
      }
      el.textContent = "";
      const head = document.createElement("div");
      head.className = "page-head";
      const wrap = document.createElement("div");
      const h1 = document.createElement("h1");
      h1.textContent = "What the AI remembers";
      const p = document.createElement("p");
      p.textContent = "Facts and preferences the AI can use in your Chat Home answers. Private to you.";
      wrap.appendChild(h1);
      wrap.appendChild(p);
      head.appendChild(wrap);
      el.appendChild(head);
      const panel = document.createElement("div");
      panel.id = "mem-panel";
      panel.className = "mem-panel";
      el.appendChild(panel);
      await paint(el);
    }
  };

  /** POST /api/chats/:id/remember with no text (extract from latest exchange). Returns toast copy. */
  async function rememberChat(chatId) {
    const res = await A.api("POST", `/api/chats/${encodeURIComponent(chatId)}/remember`, {});
    const n = Number(res && res.added) || 0;
    return n > 0 ? "Saved to memory" : "Nothing new to remember";
  }

  function syncChatHomeMenu() {
    const menu = $("#ch-account-menu");
    if (!menu) return;
    let link = $("#ch-memory-link", menu);
    const show = memoryOn() && canUseMemory();
    if (!show) {
      if (link) link.hidden = true;
      return;
    }
    if (!link) {
      link = document.createElement("a");
      link.className = "ch-menu-item";
      link.href = "#/memory";
      link.id = "ch-memory-link";
      link.textContent = "What the AI remembers";
      const settings = $("#ch-settings-link", menu);
      const account = menu.querySelector('a[href="#/account"]');
      const before = settings && !settings.hidden ? settings.nextSibling : account;
      if (before) menu.insertBefore(link, before);
      else menu.insertBefore(link, menu.firstChild);
    }
    link.hidden = false;
  }

  function syncTopbarMenu() {
    const userMenu = $("#user-menu");
    if (!userMenu) return;
    let link = $("[data-memory-link]", userMenu);
    const show = memoryOn() && canUseMemory();
    if (!show) {
      if (link) link.remove();
      return;
    }
    if (!link) {
      link = document.createElement("a");
      link.className = "menu-item";
      link.setAttribute("role", "menuitem");
      link.tabIndex = -1;
      link.href = "#/memory";
      link.setAttribute("data-memory-link", "");
      const acct = $("[data-account-link]", userMenu);
      if (acct) userMenu.insertBefore(link, acct);
      else userMenu.insertBefore(link, $('[data-action="logout"]', userMenu));
    }
    link.innerHTML = `${icon("ai")}What the AI remembers`;
  }

  function syncSettingsAiLink(el) {
    const box = el && $("#ai-usage", el);
    if (!box || !memoryOn() || !canUseMemory()) return;
    if ($("[data-memory-settings-link]", box)) return;
    const p = document.createElement("p");
    p.className = "small muted ai-note";
    p.setAttribute("data-memory-settings-link", "");
    const a = document.createElement("a");
    a.href = "#/memory";
    a.textContent = "What the AI remembers";
    p.appendChild(document.createTextNode("Your personal AI memories: "));
    p.appendChild(a);
    p.appendChild(document.createTextNode("."));
    box.appendChild(p);
  }

  const prevAfterRefresh = A.afterRefresh;
  A.afterRefresh = function () {
    if (typeof prevAfterRefresh === "function") prevAfterRefresh.apply(this, arguments);
    syncChatHomeMenu();
    syncTopbarMenu();
  };

  // Patch Settings > AI assistance after it paints (Admin General tab).
  const settings = A.views && A.views.settings;
  if (settings && typeof settings.ai === "function") {
    const prevAi = settings.ai.bind(settings);
    settings.ai = async function (el) {
      await prevAi(el);
      syncSettingsAiLink(el);
    };
  }

  // Keep menu links in sync when Chat Home refreshes the account chip.
  const prevRender = A.render;
  if (typeof prevRender === "function") {
    A.render = function () {
      const r = prevRender.apply(this, arguments);
      syncChatHomeMenu();
      syncTopbarMenu();
      return r;
    };
  }

  A.aiMemory = {
    enabled: memoryOn,
    canUse: canUseMemory,
    rememberChat,
    syncMenus: () => { syncChatHomeMenu(); syncTopbarMenu(); }
  };

  // First paint after this script loads (boot may already have finished).
  syncChatHomeMenu();
  syncTopbarMenu();
})();
