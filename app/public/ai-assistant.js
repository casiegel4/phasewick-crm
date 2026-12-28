/* "Ask AI" box: a small helper panel on client, pursuit, partner and contact pages, plus a top-bar button that opens
   the same box for questions about the whole visible pipeline. One text field and an Ask button; one plain-text answer
   with short numbered links to the records it used. Each question stands alone: no chats, history, memory or model
   picker, and clearing the field clears the answer. Gated on bootstrap.aiAssistant and the Admin/Editor/Manager role;
   the server checks the same role and only reads records the user can already see.
   CSP: script-src 'self'; no inline handlers, and every answer and label goes through textContent. */
(function () {
  "use strict";
  const A = window.App;
  const esc = s => A.esc(s);
  const icon = (n, cls) => (A.icon ? A.icon(n, cls) : "");

  const ASSISTANT_ROLES = new Set(["Admin", "Editor", "Manager"]);
  const NOUN = { __proto__: null, client: "client", pursuit: "pursuit", partner: "partner", contact: "contact", pipeline: "pipeline" };
  const IDEAS = ["What is due in the next 30 days?", "Which pursuits are high priority?", "Sum up my pipeline by stage"];
  let seq = 0;
  let pop = null; // { el, opener, onKey, onDown } for the top-bar box

  function enabled() {
    return !!(A.db && A.db.aiAssistant === true && A.user && ASSISTANT_ROLES.has(A.user.role));
  }

  const placeholder = type => type === "pipeline" ? "Ask about your pipeline..." : `Ask about this ${NOUN[type] || "record"}...`;

  /** Markup for one Ask AI box. `type` is client, pursuit, partner, contact or pipeline. */
  function boxHtml(type, id) {
    if (!enabled() || !NOUN[type]) return "";
    const n = ++seq;
    const whole = type === "pipeline", idAttr = whole ? "" : ` data-ai-id="${esc(id)}"`;
    const out = `<div class="ask-ai-out" data-ai-out aria-live="polite">` +
        `<p class="ask-ai-q" data-ai-q hidden></p>` +
        `<p class="ask-ai-msg" data-ai-msg hidden></p>` +
        `<p class="ask-ai-answer" data-ai-answer hidden></p>` +
        `<ol class="ask-ai-sources" data-ai-sources aria-label="Records used" hidden></ol>` +
      `</div>`;
    // The panel for the whole pipeline reads top to bottom: what it covers, ideas, the answer, then the field.
    const intro = `<p class="ask-ai-ctx"><span>${icon("board")}Context: your pipeline</span></p>` +
      `<div class="ask-ai-body"><div class="ask-ai-start"><strong>What do you need to know?</strong>` +
      `<p>Ask about your pursuits. Answers link to the records they came from, and each question stands alone.</p>` +
      `<div class="ask-ai-ideas">${IDEAS.map(q => `<button type="button" class="ask-ai-idea" data-ai-idea>${icon("ai")}<span>${esc(q)}</span></button>`).join("")}</div></div>${out}</div>`;
    return `<section class="ask-ai-box" data-ai-box data-ai-type="${esc(type)}"${idAttr} aria-labelledby="ask-ai-h-${esc(n)}">` +
      `<h2 class="ask-ai-h" id="ask-ai-h-${esc(n)}">${icon("ai")}<span>Ask AI</span></h2>` +
      (whole ? intro : "") +
      `<form class="ask-ai-form" data-ai-form novalidate>` +
        `<label class="sr-only" for="ask-ai-q-${esc(n)}">${esc(placeholder(type).replace(/\.\.\.$/, ""))}</label>` +
        `<input type="text" class="ask-ai-input" id="ask-ai-q-${esc(n)}" data-ai-input maxlength="2000" autocomplete="off" placeholder="${esc(placeholder(type))}">` +
        `<button type="submit" class="btn ask-ai-btn" data-ai-ask>Ask</button>` +
      `</form>` +
      (whole ? "" : out) +
      `<p class="ask-ai-note">Uses only records you can see. Answers can be wrong, so check the record.</p>` +
    `</section>`;
  }

  const sourceHref = s => {
    const id = encodeURIComponent(String(s.id));
    if (s.type === "client") return `#/clients/${id}`;
    if (s.type === "file") return s.clientId ? `#/clients/${encodeURIComponent(String(s.clientId))}/files` : "";
    if (s.type === "pursuit" || s.type === "partner" || s.type === "contact") return `#/${s.type}/${id}`;
    return "";
  };

  function clear(box) {
    const asked = box.querySelector("[data-ai-q]");
    if (asked) { asked.textContent = ""; asked.hidden = true; }
    const ans = box.querySelector("[data-ai-answer]"), list = box.querySelector("[data-ai-sources]"), msg = box.querySelector("[data-ai-msg]");
    if (ans) { ans.textContent = ""; ans.hidden = true; }
    if (list) { list.textContent = ""; list.hidden = true; }
    if (msg) { msg.textContent = ""; msg.hidden = true; msg.className = "ask-ai-msg"; }
  }

  function showMessage(box, text, tone) {
    const msg = box.querySelector("[data-ai-msg]");
    if (!msg) return;
    msg.className = `ask-ai-msg${tone ? ` is-${tone}` : ""}`;
    msg.textContent = text;
    msg.hidden = !text;
  }

  function showAnswer(box, res) {
    const ans = box.querySelector("[data-ai-answer]"), list = box.querySelector("[data-ai-sources]");
    if (ans) { ans.textContent = String(res.answer || "").trim() || "No answer came back. Try asking another way."; ans.hidden = false; }
    if (!list) return;
    list.textContent = "";
    const sources = Array.isArray(res.sources) ? res.sources : [];
    sources.forEach(s => {
      const href = sourceHref(s);
      const li = document.createElement("li");
      const num = document.createElement("span");
      num.className = "ask-ai-src-n";
      num.textContent = `[${s.n}]`;
      li.appendChild(num);
      const link = document.createElement(href ? "a" : "span");
      link.className = "ask-ai-src";
      if (href) link.setAttribute("href", href);
      link.textContent = String(s.label || "Record");
      li.appendChild(link);
      list.appendChild(li);
    });
    list.hidden = !sources.length;
    if (res.truncated) showMessage(box, "There was a lot of data, so only part of it was used.", "muted");
  }

  function setBusy(box, on) {
    box.dataset.busy = on ? "1" : "";
    const btn = box.querySelector("[data-ai-ask]");
    if (btn) {
      btn.disabled = on;
      btn.setAttribute("aria-busy", String(on));
      btn.textContent = on ? "Asking…" : "Ask";
    }
  }

  async function ask(box) {
    if (!box || box.dataset.busy === "1") return;
    const input = box.querySelector("[data-ai-input]");
    const q = String((input && input.value) || "").trim();
    clear(box);
    if (!q) { showMessage(box, "Type a question first.", "muted"); return; }
    const type = box.dataset.aiType;
    const context = type === "pipeline" ? { type: "pipeline" } : { type, id: type === "client" ? Number(box.dataset.aiId) : box.dataset.aiId };
    const asked = box.querySelector("[data-ai-q]");
    if (asked) { asked.textContent = q; asked.hidden = false; }
    setBusy(box, true);
    showMessage(box, "Looking at the records…", "muted");
    try {
      const res = await A.api("POST", "/api/ai/ask", { question: q, context });
      // The field may have been cleared while waiting: a cleared box stays clear.
      if (input && !String(input.value || "").trim()) { clear(box); return; }
      showMessage(box, "", "");
      showAnswer(box, res || {});
    } catch (err) {
      const code = err && (err.code || (err.data && err.data.code));
      const status = err && err.status;
      const text = (A.ui && A.ui.errorText ? A.ui.errorText(err) : (err && err.message)) || "";
      if (code === "ai_not_set_up" || status === 503) {
        showMessage(box, text || "AI isn't set up on this site yet. Ask an Admin to add an AI key.", "info");
      } else if (status === 429) {
        showMessage(box, text || "You're asking a little fast. Wait a minute and try again.", "info");
      } else {
        showMessage(box, text || "Couldn't get an answer. Try again.", "bad");
      }
    } finally {
      setBusy(box, false);
    }
  }

  // One set of listeners for every box on the page, so boxes rendered later need no wiring.
  document.addEventListener("submit", e => {
    const form = e.target && e.target.closest ? e.target.closest("[data-ai-form]") : null;
    if (!form) return;
    e.preventDefault();
    ask(form.closest("[data-ai-box]"));
  });
  document.addEventListener("input", e => {
    const input = e.target && e.target.closest ? e.target.closest("[data-ai-input]") : null;
    if (!input) return;
    const box = input.closest("[data-ai-box]");
    if (box && !String(input.value || "").trim()) clear(box);
  });

  // ---------- top-bar button: the same box for the whole visible pipeline ----------
  function syncTopButton() {
    const topRight = document.querySelector(".top-right");
    if (!topRight) return;
    let btn = document.getElementById("ask-ai-btn");
    if (!enabled()) {
      if (btn) btn.remove();
      if (pop) close(false);
      return;
    }
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = "ask-ai-btn";
      btn.className = "top-btn top-ai-btn";
      btn.dataset.action = "ask-ai";
      btn.setAttribute("aria-label", "Ask AI");
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-controls", "ask-ai-pop");
      btn.title = "Ask AI";
      btn.innerHTML = `${icon("ai")}<span class="top-ai-lbl">Ask AI</span>`;
      // Before Create, so the bar reads Ask AI, Create, account.
      const next = ["qc-wrap", "user-wrap"].map(id => document.getElementById(id)).find(n => n && n.parentNode === topRight);
      if (next) topRight.insertBefore(btn, next);
      else topRight.appendChild(btn);
    }
  }

  function close(restore) {
    if (!pop) return;
    const cur = pop;
    pop = null;
    document.removeEventListener("keydown", cur.onKey);
    document.removeEventListener("mousedown", cur.onDown);
    cur.el.remove();
    const btn = document.getElementById("ask-ai-btn");
    if (btn) btn.setAttribute("aria-expanded", "false");
    if (restore !== false && cur.opener && cur.opener.focus) cur.opener.focus();
  }

  function open(openerEl) {
    if (!enabled()) return null;
    if (pop) { const inp = pop.el.querySelector("[data-ai-input]"); if (inp) inp.focus(); return pop.el; }
    const el = document.createElement("div");
    el.className = "ask-ai-pop";
    el.id = "ask-ai-pop";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Ask AI");
    el.innerHTML = boxHtml("pipeline") +
      `<button type="button" class="icon-btn bare ask-ai-close" data-ai-close aria-label="Close Ask AI" title="Close">${icon("x")}</button>`;
    const onKey = e => {
      if (e.key === "Escape" && pop && !e.defaultPrevented) { e.preventDefault(); close(true); }
    };
    const onDown = e => {
      if (!pop) return;
      const t = e.target;
      if (t && pop.el.contains(t)) return;
      if (t && t.closest && t.closest("#ask-ai-btn")) return;
      close(false);
    };
    el.addEventListener("click", e => {
      const idea = e.target && e.target.closest ? e.target.closest("[data-ai-idea]") : null;
      if (idea) {
        const box = el.querySelector("[data-ai-box]"), input = box.querySelector("[data-ai-input]");
        input.value = idea.textContent;
        input.focus();
        ask(box);
        return;
      }
      if (e.target && e.target.closest && e.target.closest("[data-ai-close]")) close(true);
    });
    document.body.appendChild(el);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    pop = { el, opener: openerEl || document.activeElement, onKey, onDown };
    const btn = document.getElementById("ask-ai-btn");
    if (btn) btn.setAttribute("aria-expanded", "true");
    const inp = el.querySelector("[data-ai-input]");
    if (inp) inp.focus();
    return el;
  }

  document.addEventListener("click", e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-action="ask-ai"]') : null;
    if (!btn) return;
    e.preventDefault();
    if (pop) close(true);
    else open(btn);
  });

  A.aiAssistant = { enabled, boxHtml, syncTopButton, open, close, isOpen: () => !!pop };
})();
