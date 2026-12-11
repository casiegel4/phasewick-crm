/* In-app AI assistant ("Ask AI"): right-side drawer + top-bar & record-page launchers.
   Gated on bootstrap.aiAssistant and Admin/Editor/Manager role. Conversation lives only in memory for the open page.
   CSP: script-src 'self' — no inline handlers; all message text goes through textContent. */
(function () {
  "use strict";
  const A = window.App;
  const esc = s => A.esc(s);
  const icon = (n, cls) => (A.icon ? A.icon(n, cls) : "");

  const PIPELINE_STARTERS = [
    "What is due in the next 14 days?",
    "Which opportunities have no next step?",
    "Summarize the pipeline by stage"
  ];
  const recordStarters = type => [
    type === "pursuit" ? "Summarize this opportunity" : `Summarize this ${type}`,
    "What should the next step be?"
  ];

  const MAX_HISTORY = 6;
  const focusables = el => Array.from(
    el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
  ).filter(n => !n.hidden && n.offsetParent !== null);

  // In-memory conversation store keyed by "<type>:<id>" (never persisted).
  const convos = Object.create(null);
  let state = null; // { backdrop, el, opener, ctx, busy, onDocKey }

  const ctxKey = ctx => (ctx.type === "pipeline" ? "pipeline" : `${ctx.type}:${ctx.id}`);
  const getMessages = ctx => {
    const k = ctxKey(ctx);
    if (!convos[k]) convos[k] = [];
    return convos[k];
  };

  const ASSISTANT_ROLES = new Set(["Admin", "Editor", "Manager"]);

  function enabled() {
    return !!(A.db && A.db.aiAssistant === true && A.user && ASSISTANT_ROLES.has(A.user.role));
  }

  function syncTopButton() {
    const topRight = document.querySelector(".top-right");
    if (!topRight) return;
    let btn = document.getElementById("ask-ai-btn");
    if (!enabled()) {
      if (btn) btn.remove();
      if (state) close(false);
      return;
    }
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = "ask-ai-btn";
      btn.className = "top-btn top-ai-btn";
      btn.dataset.action = "ask-ai";
      btn.setAttribute("aria-label", "Ask AI");
      btn.title = "Ask AI";
      btn.innerHTML = `${icon("ai")}<span class="top-ai-lbl">Ask AI</span>`;
      const themeBtn = document.getElementById("theme-btn");
      if (themeBtn && themeBtn.parentNode === topRight) topRight.insertBefore(btn, themeBtn);
      else topRight.appendChild(btn);
    }
  }

  function recordButtonHtml(type, id, label, asBtn) {
    if (!enabled()) return "";
    if (asBtn) {
      return `<button type="button" class="btn ghost" data-action="ask-ai-record" data-ai-type="${esc(type)}" data-ai-id="${esc(id)}" data-ai-label="${esc(label || "")}">${icon("ai")}Ask AI</button>`;
    }
    return `<button type="button" class="rec-act" data-action="ask-ai-record" data-ai-type="${esc(type)}" data-ai-id="${esc(id)}" data-ai-label="${esc(label || "")}"><span class="rec-act-ic" aria-hidden="true">${icon("ai")}</span><span class="rec-act-lbl">Ask AI</span></button>`;
  }

  function setError(msg) {
    if (!state) return;
    const box = state.el.querySelector("[data-ai-error]");
    if (!box) return;
    box.textContent = msg || "";
    box.hidden = !msg;
  }

  function renderContextBar() {
    if (!state) return;
    const lbl = state.el.querySelector("[data-ai-ctx-text]");
    const sw = state.el.querySelector("[data-ai-use-pipeline]");
    if (lbl) lbl.textContent = state.ctx.type === "pipeline" ? "Whole pipeline" : (state.ctx.label || `${state.ctx.type} ${state.ctx.id}`);
    if (sw) sw.hidden = state.ctx.type === "pipeline";
  }

  function renderMessages() {
    if (!state) return;
    const list = state.el.querySelector("[data-ai-messages]");
    const clearBtn = state.el.querySelector("[data-ai-clear]");
    if (!list) return;
    const msgs = getMessages(state.ctx);
    if (clearBtn) clearBtn.hidden = msgs.length === 0;
    list.textContent = "";

    if (!msgs.length) {
      const wrap = document.createElement("div");
      wrap.className = "ai-empty";
      const intro = document.createElement("p");
      intro.className = "muted small ai-empty-lead";
      intro.textContent = state.ctx.type === "pipeline"
        ? "Ask a question about your visible pipeline, or try one of these:"
        : "Ask a question about this record, or try one of these:";
      wrap.appendChild(intro);

      const starters = document.createElement("div");
      starters.className = "ai-starters";
      const items = state.ctx.type === "pipeline" ? PIPELINE_STARTERS : recordStarters(state.ctx.type);
      items.forEach(q => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ai-starter";
        b.dataset.aiStarter = q;
        b.textContent = q;
        starters.appendChild(b);
      });
      wrap.appendChild(starters);
      list.appendChild(wrap);
      return;
    }

    msgs.forEach(m => {
      const row = document.createElement("div");
      row.className = `ai-msg ai-msg-${m.role}`;
      const bubble = document.createElement("div");
      bubble.className = "ai-bubble";
      bubble.textContent = m.text;
      row.appendChild(bubble);
      if (m.role === "assistant" && m.truncated) {
        const meta = document.createElement("div");
        meta.className = "ai-msg-meta muted small";
        meta.textContent = "Context was shortened to fit the input limit.";
        row.appendChild(meta);
      }
      list.appendChild(row);
    });
    list.scrollTop = list.scrollHeight;
  }

  function setBusy(on) {
    if (!state) return;
    state.busy = on;
    const btn = state.el.querySelector("[data-ai-send]");
    const input = state.el.querySelector("[data-ai-input]");
    if (btn) {
      btn.disabled = on;
      btn.setAttribute("aria-busy", String(on));
      btn.textContent = on ? "Thinking…" : "Send";
    }
    if (input) input.disabled = on;
  }

  async function submitQuestion(raw) {
    if (!state || state.busy) return;
    const q = String(raw || "").trim();
    if (!q) return;
    setError("");
    const msgs = getMessages(state.ctx);
    const history = msgs.slice(-MAX_HISTORY).map(m => ({ role: m.role, text: m.text }));
    const activeCtx = state.ctx;
    const ctxPayload = activeCtx.type === "pipeline"
      ? { type: "pipeline" }
      : { type: activeCtx.type, id: activeCtx.id };

    msgs.push({ role: "user", text: q });
    renderMessages();
    const input = state.el.querySelector("[data-ai-input]");
    if (input) input.value = "";
    setBusy(true);

    try {
      const res = await A.api("POST", "/api/ai/ask", {
        question: q,
        context: ctxPayload,
        history
      });
      msgs.push({ role: "assistant", text: String(res.answer || ""), truncated: !!res.truncated });
      if (state && state.ctx === activeCtx) {
        if (res.contextLabel && activeCtx.type !== "pipeline") activeCtx.label = res.contextLabel;
        renderContextBar();
        renderMessages();
      }
    } catch (err) {
      // Remove the unanswered user turn so history stays clean and put the text back for retry.
      msgs.pop();
      if (state && state.ctx === activeCtx) {
        renderMessages();
        if (input && !input.value) input.value = q;
        setError((err && err.message) || "Could not get an answer. Try again.");
      }
    } finally {
      if (state) {
        setBusy(false);
        const inp = state.el.querySelector("[data-ai-input]");
        if (inp) inp.focus();
      }
    }
  }

  function close(restore) {
    if (!state) return;
    const cur = state;
    state = null;
    document.removeEventListener("keydown", cur.onDocKey);
    cur.backdrop.remove();
    cur.el.remove();
    if (restore !== false) {
      if (A.restoreFocus) A.restoreFocus(cur.opener);
      else if (cur.opener && cur.opener.focus) cur.opener.focus();
    }
  }

  function open(ctxIn, openerEl) {
    if (!enabled()) return null;
    const ctx = ctxIn && ctxIn.type && ctxIn.type !== "pipeline"
      ? { type: ctxIn.type, id: ctxIn.id, label: ctxIn.label || "" }
      : { type: "pipeline", label: "Whole pipeline" };

    if (state) {
      state.ctx = ctx;
      setError("");
      renderContextBar();
      renderMessages();
      const inp = state.el.querySelector("[data-ai-input]");
      if (inp) inp.focus();
      return { el: state.el, close: () => close(true) };
    }

    const opener = openerEl || document.activeElement;
    const backdrop = document.createElement("div");
    backdrop.className = "ai-drawer-backdrop";
    backdrop.dataset.aiClose = "";

    const el = document.createElement("aside");
    el.className = "ai-drawer";
    el.id = "ai-drawer";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "ai-drawer-title");
    el.innerHTML =
      `<header class="ai-drawer-head">` +
        `<h2 id="ai-drawer-title" tabindex="-1">${icon("ai")}<span>Ask AI</span></h2>` +
        `<div class="ai-drawer-head-actions">` +
          `<button type="button" class="btn ghost sm" data-ai-clear hidden>Clear</button>` +
          `<button type="button" class="icon-btn bare" data-ai-close aria-label="Close Ask AI" title="Close">${icon("x")}</button>` +
        `</div>` +
      `</header>` +
      `<div class="ai-ctx-bar">` +
        `<span class="ai-ctx-label">About: <strong data-ai-ctx-text></strong></span>` +
        `<button type="button" class="link-btn small" data-ai-use-pipeline hidden>Use whole pipeline</button>` +
      `</div>` +
      `<div class="ai-messages" data-ai-messages role="log" aria-live="polite" aria-label="Conversation"></div>` +
      `<div class="ai-error" data-ai-error role="alert" hidden></div>` +
      `<form class="ai-composer" data-ai-form>` +
        `<textarea class="ai-input" data-ai-input rows="2" maxlength="2000" placeholder="Ask a question… (Enter to send, Shift+Enter for new line)" aria-label="Ask AI a question"></textarea>` +
        `<div class="ai-composer-foot">` +
          `<p class="ai-disclaimer muted small">AI answers can be wrong. Check the record before acting.</p>` +
          `<button type="submit" class="btn ai-send-btn" data-ai-send>Send</button>` +
        `</div>` +
      `</form>`;

    const onDocKey = e => {
      if (!state) return;
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        close(true);
        return;
      }
      if (e.key === "Tab") {
        const f = focusables(el);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1], act = document.activeElement;
        if (!el.contains(act)) { e.preventDefault(); first.focus(); return; }
        if (e.shiftKey && act === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && act === last) { e.preventDefault(); first.focus(); }
      }
    };

    backdrop.addEventListener("click", () => close(true));
    el.addEventListener("click", e => {
      const target = e.target;
      if (!target || !target.closest) return;
      if (target.closest("[data-ai-close]")) { close(true); return; }
      if (target.closest("[data-ai-use-pipeline]")) {
        if (!state || state.busy) return;
        state.ctx = { type: "pipeline", label: "Whole pipeline" };
        setError("");
        renderContextBar();
        renderMessages();
        return;
      }
      if (target.closest("[data-ai-clear]")) {
        if (!state || state.busy) return;
        convos[ctxKey(state.ctx)] = [];
        setError("");
        renderMessages();
        const inp = el.querySelector("[data-ai-input]");
        if (inp) inp.focus();
        return;
      }
      const starter = target.closest("[data-ai-starter]");
      if (starter) {
        submitQuestion(starter.dataset.aiStarter);
      }
    });

    const form = el.querySelector("[data-ai-form]");
    const input = el.querySelector("[data-ai-input]");
    form.addEventListener("submit", e => {
      e.preventDefault();
      submitQuestion(input.value);
    });
    input.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submitQuestion(input.value);
      }
    });

    document.body.appendChild(backdrop);
    document.body.appendChild(el);
    document.addEventListener("keydown", onDocKey);
    state = { backdrop, el, opener, ctx, busy: false, onDocKey };
    renderContextBar();
    renderMessages();
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(() => { if (state && state.el === el) el.classList.add("open"); });
    } else {
      el.classList.add("open");
    }
    input.focus();
    return { el, close: () => close(true) };
  }

  document.addEventListener("click", e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-action="ask-ai"], [data-action="ask-ai-record"]') : null;
    if (!btn) return;
    e.preventDefault();
    if (btn.dataset.action === "ask-ai-record") {
      open({ type: btn.dataset.aiType, id: btn.dataset.aiId, label: btn.dataset.aiLabel || "" }, btn);
    } else {
      open({ type: "pipeline", label: "Whole pipeline" }, btn);
    }
  });

  A.aiAssistant = {
    enabled,
    syncTopButton,
    recordButtonHtml,
    open,
    close,
    isOpen: () => !!state
  };
})();
