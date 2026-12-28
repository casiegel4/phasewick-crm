// Clients feature UI: #/clients (list), #/clients/<id> (home + custom board + settings),
// #/clients/report (All clients report), and main-pipeline client helpers.
// Active only when bootstrap clientsEnabled is true. Loaded after client.js and layout-dnd.js.
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;
  const ui = A.ui || {};
  const actions = A.actions || {};

  const CLIENT_STATUSES = ["Active", "Inactive", "Archived"];
  const ORGANIZE_GOALS = [
    { value: "by_client", label: "By client" },
    { value: "by_stage", label: "By stage" },
    { value: "by_due", label: "By due date" },
    { value: "by_priority", label: "By priority" },
    { value: "summary", label: "Summary only" }
  ];
  const ORGANIZE_DISCLOSURE = "Sends each pursuit's title, client, stage, due date, value range and target % to Anthropic or OpenRouter. Nothing is changed unless you apply it.";
  const clientsOn = () => !!(A.db && A.db.clientsEnabled);
  const canEditClient = c => A.can("edit", { createdBy: c.owner_user_id === (A.user && A.user.id) || c.created_by === (A.user && A.user.id) ? A.user.id : c.created_by });
  const canDeleteClient = c => A.can("delete", { createdBy: c.owner_user_id === (A.user && A.user.id) || c.created_by === (A.user && A.user.id) ? A.user.id : c.created_by });
  const aiState = () => {
    const ai = (A.db && A.db.ai) || {};
    return { enabled: !!ai.enabled, canUse: !!ai.canUse, reason: ai.reason || "" };
  };
  /** Button markup for Organize with AI: hidden when role cannot use AI; disabled when AI needs setup. */
  const organizeAiButtonHtml = (extraClass) => {
    if (!clientsOn()) return "";
    const st = aiState();
    if (!st.canUse) return "";
    const cls = ("btn ghost" + (extraClass ? " " + extraClass : "")).trim();
    if (!st.enabled) {
      const tip = "AI needs setup by an admin";
      const adminHint = A.user && A.user.role === "Admin"
        ? ` <a class="small" href="#/settings/ai">${esc("Open AI settings")}</a>`
        : "";
      return `<span class="cr-ai-btn-wrap" title="${esc(tip)}"><button type="button" class="${esc(cls)}" data-cr-organize disabled aria-disabled="true">${icon("ai")}Organize with AI</button><span class="sr-only">${esc(tip)}</span>${adminHint}</span>`;
    }
    return `<button type="button" class="${esc(cls)}" data-cr-organize>${icon("ai")}Organize with AI</button>`;
  };

  const listState = { q: "", status: "" };
  const clientTabState = Object.create(null);
  let mainBoardOrderCache = null; // Map<string, number> of pursuit_id -> index in column from GET /api/board?scope=main

  function renderOrganizeResultHtml(result, titleById) {
    const groups = Array.isArray(result.groups) ? result.groups : [];
    const highlights = Array.isArray(result.highlights) ? result.highlights : [];
    const groupHtml = groups.length
      ? `<ul class="cr-ai-groups">${groups.map((g, i) => {
          const ids = Array.isArray(g.pursuitIds) ? g.pursuitIds : [];
          const items = ids.map(id => {
            const t = titleById.get(String(id)) || String(id);
            return `<li><a class="rec-link" href="#/pursuit/${esc(encodeURIComponent(id))}">${esc(t)}</a></li>`;
          }).join("");
          return `<li><details class="cr-ai-group"${i === 0 ? " open" : ""}><summary>${esc(g.title || "Group")}${g.reason ? ` <span class="cr-ai-reason">${esc(g.reason)}</span>` : ""} <span class="muted small">(${esc(A.fmtNum(ids.length))})</span></summary><ul>${items || `<li class="muted small">No pursuits in this group.</li>`}</ul></details></li>`;
        }).join("")}</ul>`
      : "";
    const hlHtml = highlights.length
      ? `<ul class="cr-ai-highlights" aria-label="Highlights">${highlights.map(h => {
          const t = titleById.get(String(h.pursuitId)) || String(h.pursuitId);
          return `<li><a class="rec-link" href="#/pursuit/${esc(encodeURIComponent(h.pursuitId))}">${esc(t)}</a> — ${esc(h.note || "")}</li>`;
        }).join("")}</ul>`
      : "";
    return `<section class="card cr-ai-card" aria-labelledby="cr-ai-h">
      <header class="card-head"><h2 class="card-title" id="cr-ai-h">Organized view</h2>${A.ui.tag("AI-suggested", { ai: true, title: "Suggested by AI" })}</header>
      <p class="cr-ai-summary">${esc(result.summary || "")}</p>
      ${result.truncated ? `<p class="small muted">Based on the first ${esc(A.fmtNum(result.rowCount))} pursuits (sorted by due date).</p>` : ""}
      ${groupHtml}${hlHtml}
      <div class="cr-ai-acts no-print">
        <button type="button" class="btn sm" data-cr-ai-apply>Apply as view</button>
        <button type="button" class="btn ghost sm" data-cr-ai-dismiss>Dismiss</button>
      </div>
    </section>`;
  }

  function openOrganizeDialog(scope, onResult) {
    const st = aiState();
    if (!st.canUse || !st.enabled) return;
    A.openDialog({
      title: "Organize with AI",
      className: "modal-sm",
      body: `<p class="muted small dlg-lead">Choose how to group the pursuits on this report.</p>
        <label class="field cr-ai-goal"><span class="lbl">Grouping</span>
          <select class="ui-select" data-cr-ai-goal autofocus>${ORGANIZE_GOALS.map(g => `<option value="${esc(g.value)}">${esc(g.label)}</option>`).join("")}</select>
        </label>
        <p class="small muted ai-note cr-ai-note">${esc(ORGANIZE_DISCLOSURE)}</p>
        <p class="small err-text" data-cr-ai-err hidden></p>`,
      footer: `<button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn" data-cr-ai-run>${icon("ai")}Run</button>`,
      onMount: (dlg, api) => {
        const runBtn = dlg.querySelector("[data-cr-ai-run]");
        const errEl = dlg.querySelector("[data-cr-ai-err]");
        const setErr = msg => {
          if (!errEl) return;
          if (msg) { errEl.hidden = false; errEl.textContent = msg; }
          else { errEl.hidden = true; errEl.textContent = ""; }
        };
        runBtn.addEventListener("click", async () => {
          const goal = (dlg.querySelector("[data-cr-ai-goal]") || {}).value || "by_client";
          runBtn.disabled = true;
          runBtn.setAttribute("aria-busy", "true");
          runBtn.textContent = "Organizing…";
          setErr("");
          try {
            const result = await A.api("POST", "/api/clients/report/organize", { scope, goal });
            api.close();
            if (onResult) onResult(result);
          } catch (err) {
            setErr((err && err.message) || "Could not organize this report.");
            runBtn.disabled = false;
            runBtn.removeAttribute("aria-busy");
            runBtn.innerHTML = `${icon("ai")}Run`;
          }
        });
      }
    });
  }

  const hashParts = () => String(location.hash || "").replace(/^#\/?/, "").split(/[?]/)[0].split("/");
  const subPath = () => hashParts()[1] || "";

  // Batch 3: summary + tabs Pursuits / Files / People / Activity (+ Overview for settings).
  // Batch 2 C1/C2 kept: one Pursuits tab (Board/List) and one Files tab. Old tab names in a link
  // (#/clients/<id>/<tab>[/<view>] or ?tab=<tab>) still land on the merged tab with the matching view.
  const CLIENT_TABS_MAIN = ["pursuits", "files", "people", "activity", "overview"];
  const CLIENT_TABS = () => CLIENT_TABS_MAIN;
  // "pursuits" is the live tab key, so it is not an alias — bare #/.../pursuits (no /board|/list) is the old table tab.
  const TAB_ALIAS_MAIN = {
    __proto__: null,
    pipeline: ["pursuits", "board"], board: ["pursuits", "board"], list: ["pursuits", "list"],
    documents: ["files"], docs: ["files"],
    contacts: ["people"], followups: ["people"], partners: ["people"], team: ["people"],
    settings: ["overview"], more: ["overview"]
  };
  // Deep-link focus inside People (old contacts/followups/partners hashes) or Overview (settings).
  const PEOPLE_FOCUS = { __proto__: null, contacts: "contacts", followups: "followups", partners: "partners", team: "contacts" };
  const normalizeClientTab = (raw, view) => {
    const key = String(raw || "").toLowerCase();
    const tabs = CLIENT_TABS();
    const alias = TAB_ALIAS_MAIN[key];
    const tab = alias ? alias[0] : (tabs.includes(key) ? key : "");
    if (!tab) return null;
    const v = String(view || "").toLowerCase();
    // The pursuits tab accepts board/list.
    const pview = tab === "pursuits"
      ? (v === "board" || v === "list" ? v : (alias && alias[1]) || "")
      : "";
    const focus = tab === "people" ? (PEOPLE_FOCUS[key] || (v && PEOPLE_FOCUS[v]) || "") : "";
    return { tab, view: pview, focus };
  };
  const clientTabFromHash = () => {
    const parts = hashParts();
    if (parts[2]) {
      const raw = String(parts[2] || "").toLowerCase();
      // Old deep link #/clients/<id>/pursuits was the table tab; with /board or /list prefer that view.
      if (raw === "pursuits" && !parts[3]) return { tab: "pursuits", view: "list" };
      return normalizeClientTab(parts[2], parts[3]);
    }
    const h = String(location.hash || "");
    const qi = h.indexOf("?");
    if (qi < 0 || typeof URLSearchParams === "undefined") return null;
    const q = new URLSearchParams(h.slice(qi + 1));
    if (!q.get("tab")) return null;
    const t = String(q.get("tab") || "").toLowerCase();
    if (t === "pursuits" && !q.get("view")) return { tab: "pursuits", view: "list" };
    return normalizeClientTab(q.get("tab"), q.get("view"));
  };
  const CP_MODE_KEY = "clientPursuitsMode";
  const clientPursuitsMode = () => (A.prefs && A.prefs[CP_MODE_KEY] === "list" ? "list" : "board");
  const saveClientPursuitsMode = mode => {
    if (!A.prefs) return;
    A.prefs[CP_MODE_KEY] = mode === "list" ? "list" : "board";
    if (A.savePrefs) A.savePrefs();
  };
  // Keeps the address bar on the tab being shown, so reloads, Back and shared links reopen it.
  const writeClientTabHash = (clientId, tab, view) => {
    const viewBit = (tab === "pursuits" && view) ? `/${view}` : "";
    const next = `#/clients/${encodeURIComponent(clientId)}/${tab}${viewBit}`;
    if (location.hash !== next && typeof history !== "undefined" && history.replaceState) {
      try { history.replaceState(null, "", next); } catch (e) { /* ignore */ }
    }
  };

  const statusTone = st => (st === "Active" ? "ok" : st === "Inactive" ? "warn" : "neutral");

  const miniStageBar = (byStage, total) => {
    if (!total || !byStage) return `<div class="client-stage-bar is-empty" role="img" aria-label="No pursuits yet"></div>`;
    const entries = Object.entries(byStage).filter(([, n]) => n > 0);
    if (!entries.length) return `<div class="client-stage-bar is-empty" role="img" aria-label="No pursuits yet"></div>`;
    const summary = entries.map(([s, n]) => `${s}: ${n}`).join(", ");
    return `<div class="client-stage-bar" role="img" aria-label="${esc(`Stages: ${summary}`)}" title="${esc(summary)}">${entries.map(([s, n]) => {
      const pct = Math.max(4, Math.round((n / total) * 1000) / 10);
      const col = (A.STAGE_COLOR && A.STAGE_COLOR[s]) || "var(--c1)";
      return `<span class="csb-seg" style="width:${esc(pct)}%;background:${esc(col)}"></span>`;
    }).join("")}</div>`;
  };

  // Initials in a small tile. The tint comes from the name, so a client or person keeps the same one everywhere.
  const tint = name => [...String(name || "")].reduce((n, ch) => (n * 31 + ch.codePointAt(0)) % 997, 7) % 4;
  const iniTile = (name, square) => `<span class="avatar${square ? " sq" : ""} tint-${esc(tint(name))}" aria-hidden="true">${esc(A.initials ? A.initials(name || "?") : "")}</span>`;

  // ---------- Client CRUD dialogs ----------

  function confirmDeleteClient(client, pursuitCount, el, editApi) {
    // FOR-28 G12: a client with pursuits cannot be deleted (the server answers 409), so the dialog says why up front,
    // keeps Delete disabled and offers a way to the pursuits, instead of letting the click fail.
    // editApi: when Delete is opened from Edit client, keep that dialog open until delete succeeds or the person leaves.
    if (pursuitCount > 0) {
      const n = A.plural(pursuitCount, "pursuit");
      A.openDialog({
        title: "Delete client?", className: "modal-sm client-delete-blocked",
        body: `<p class="confirm-msg" id="client-del-why">You can't delete <strong>${esc(client.name)}</strong> yet. Unassign its ${esc(n)} first, then delete the client.</p>`,
        footer: `<button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn ghost" data-client-del-show autofocus>Show pursuits</button><button type="button" class="btn danger" disabled aria-disabled="true" aria-describedby="client-del-why">Delete</button>`,
        onMount: (dlg, api) => {
          dlg.querySelector("[data-client-del-show]").addEventListener("click", () => {
            api.close();
            if (editApi) editApi.close();
            if (el) {
              const tab = el.querySelector('#client-tabs [data-tab="pursuits"]');
              if (tab) { tab.click(); tab.focus(); }
            } else {
              location.hash = `#/clients/${encodeURIComponent(client.id)}`;
            }
          });
        }
      });
      return;
    }
    A.confirm({
      title: "Delete client?",
      message: `Delete <strong>${esc(client.name)}</strong>? Clients with assigned pursuits cannot be deleted until pursuits are unassigned. This client's contacts are kept and return to the global Contacts page.`,
      // G11: the client leaves the list at once and the DELETE waits for the Undo toast to time out or be dismissed.
      // Only clients with no pursuits get here; if the server still refuses (409), the client comes back with the reason.
      onConfirm: () => A.undoableDelete({
        kind: "client", id: client.id, url: `/api/clients/${encodeURIComponent(client.id)}`, coll: "clients",
        message: `Client "${client.name}" deleted`, restoredMessage: `Client "${client.name}" restored`,
        hide: () => {
          if (editApi) editApi.close();
          if (location.hash === "#/clients") A.render(); else location.hash = "#/clients";
        },
        restore: () => A.render(),
        after: async () => { await A.refresh(); A.render(); },
        onError: err => {
          const msg = err && err.status === 409 ? `${client.name} still has pursuits assigned. Unassign them first, then delete the client.` : (err && err.message) || "Could not delete client.";
          if (A.toast) A.toast(msg);
          if (err && err.status === 409 && el && el.isConnected) renderClientHome(el, client.id);
        }
      })
    });
  }

  function openClientForm(rec, onDone, opts = {}) {
    const deletable = !!(rec && opts.deletable);
    A.formDialog({
      title: rec ? "Edit client" : "New client",
      draftKey: rec ? `client:${rec.id}` : "client:new",
      submitLabel: rec ? "Save changes" : "Add client",
      values: rec ? { name: rec.name, status: rec.status || "Active", description: rec.description || "" } : { name: "", status: "Active", description: "" },
      fields: [
        { name: "name", label: "Client name", required: true, max: 120, full: true },
        { name: "status", label: "Status", type: "select", options: CLIENT_STATUSES },
        { name: "description", label: "Description", type: "textarea", max: 2000, full: true }
      ],
      // FOR-28 C5: Delete lives inside Edit client (still confirmed), not as a red header button.
      afterMount: (dlg, form, api) => {
        if (!deletable) return;
        const foot = dlg.querySelector(".modal-foot");
        if (!foot || foot.querySelector("[data-client-delete]")) return;
        const spacer = document.createElement("span");
        spacer.className = "spacer";
        const del = document.createElement("button");
        del.type = "button";
        del.className = "btn ghost danger";
        del.setAttribute("data-client-delete", "");
        del.innerHTML = `${icon("trash")}Delete`;
        del.addEventListener("click", () => {
          // Keep Edit open (and its dirty guard) until delete succeeds or is cancelled — do not api.close() here.
          confirmDeleteClient(rec, opts.pursuitCount || 0, opts.homeEl || null, api);
        });
        foot.insertBefore(spacer, foot.firstChild);
        foot.insertBefore(del, spacer.nextSibling);
      },
      onSubmit: async x => {
        try {
          const out = rec
            ? await A.api("PUT", `/api/clients/${encodeURIComponent(rec.id)}`, x)
            : await A.api("POST", "/api/clients", x);
          await A.refresh();
          if (ui.closeTopDialog) ui.closeTopDialog();
          const msg = rec ? "Client saved" : `Added client ${x.name}`;
          if (A.toast) A.toast(msg);
          if (A.announce) A.announce(msg);
          if (onDone) onDone(out);
          else A.render();
        } catch (err) {
          if (A.toast) A.toast((ui.errorText ? ui.errorText(err) : err.message) || "Could not save client.");
        }
        return false;
      }
    });
  }

  actions["new-client"] = () => {
    if (!clientsOn() || !A.can("create")) return;
    openClientForm(null);
  };

  actions["new-client-pursuit"] = (id, el) => {
    if (!clientsOn() || !A.can("create")) return;
    const cid = (el && el.dataset && el.dataset.clientId) || id;
    if (A.openPursuitForm) A.openPursuitForm(null, { client_id: cid ? Number(cid) : "" });
  };

  // ---------- Main pipeline helpers (called by client.js only when clientsEnabled) ----------

  async function fetchMainBoardOrder() {
    if (!clientsOn()) return null;
    try {
      const board = await A.api("GET", "/api/board?scope=main");
      const map = new Map();
      (board.columns || []).forEach(col => {
        (col.cards || []).forEach((c, idx) => map.set(c.id, idx));
      });
      mainBoardOrderCache = map;
      return map;
    } catch (e) {
      return null;
    }
  }

  function sortMainColumn(stage, cards) {
    if (!mainBoardOrderCache) return cards.slice().sort(A.byDate("due"));
    return cards.slice().sort((a, b) => {
      const pa = mainBoardOrderCache.has(a.id) ? mainBoardOrderCache.get(a.id) : Infinity;
      const pb = mainBoardOrderCache.has(b.id) ? mainBoardOrderCache.get(b.id) : Infinity;
      if (pa !== pb) return pa - pb;
      return A.byDate("due")(a, b);
    });
  }

  function renderSwimlanes(stages, list, filtered, pcard, laneDaysLeft) {
    const clients = (A.db && A.db.clients) || [];
    const groups = [];
    const byId = new Map();
    for (const c of clients) {
      const arr = list.filter(p => p.client_id === c.id);
      if (arr.length) {
        groups.push({ id: c.id, name: c.name, pursuits: arr });
        byId.set(c.id, true);
      }
    }
    const unassigned = list.filter(p => p.client_id == null || !byId.has(p.client_id));
    if (unassigned.length) groups.push({ id: null, name: "Unassigned", pursuits: unassigned });

    if (!groups.length) {
      return `<div class="card">${ui.empty("filter", "No pursuits match", "Try clearing a filter or the search.")}</div>`;
    }
    return `<div class="swimlanes">${groups.map(g => `
      <section class="swimlane" aria-label="${esc(g.name)}">
        <header class="swimlane-head">
          <h2 class="swimlane-title">${g.id != null ? `<a class="rec-link" href="#/clients/${esc(g.id)}">${esc(g.name)}</a>` : esc(g.name)}</h2>
          <span class="tag neutral plain">${esc(A.plural(g.pursuits.length, "pursuit"))}</span>
        </header>
        <div class="board-wrap"><div class="board">${stages.map(s => {
          const cards = sortMainColumn(s, g.pursuits.filter(p => p.stage === s));
          const head = { name: s, count: cards.length, due: A.OPEN.includes(s) ? A.ui.dueSoon(cards, laneDaysLeft) : null };
          return `<section class="col lane" data-stage="${esc(s)}" style="--stage:${esc(A.STAGE_COLOR[s])}" aria-label="${esc(A.ui.laneLabel(head))}">
            ${A.ui.laneHead(head)}
            <div class="col-body lane-body">${cards.map(pcard).join("") || `<div class="col-empty">${filtered ? "No matches" : "Empty"}</div>`}</div>
          </section>`;
        }).join("")}</div></div>
      </section>`).join("")}</div>`;
  }

  /** Computes before_id / after_id from drop Y coordinate inside a column body. */
  function dropNeighbors(colBody, clientY, draggedId) {
    const cards = Array.from(colBody.querySelectorAll(".pcard[data-id]")).filter(c => c.dataset.id !== draggedId);
    for (let i = 0; i < cards.length; i++) {
      const rect = cards[i].getBoundingClientRect ? cards[i].getBoundingClientRect() : { top: 0, height: 0 };
      if (clientY < rect.top + rect.height / 2) {
        return {
          before_id: cards[i].dataset.id,
          after_id: i > 0 ? cards[i - 1].dataset.id : null
        };
      }
    }
    return {
      before_id: null,
      after_id: cards.length ? cards[cards.length - 1].dataset.id : null
    };
  }

  function bindBoardDnD(box, opts) {
    const cols = Array.from(box.querySelectorAll(".col"));
    let draggedId = "";

    Array.from(box.querySelectorAll(".pcard[draggable]")).forEach(c => {
      c.addEventListener("dragstart", e => {
        draggedId = c.dataset.id || "";
        if (e.dataTransfer) {
          e.dataTransfer.setData("text/plain", draggedId);
          e.dataTransfer.effectAllowed = "move";
        }
        c.classList.add("dragging");
      });
      c.addEventListener("dragend", () => {
        draggedId = "";
        c.classList.remove("dragging");
        cols.forEach(x => x.classList.remove("drop-ok"));
      });
    });

    cols.forEach(col => {
      col.addEventListener("dragover", e => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        col.classList.add("drop-ok");
      });
      col.addEventListener("dragleave", e => {
        if (!col.contains(e.relatedTarget)) col.classList.remove("drop-ok");
      });
      col.addEventListener("drop", async e => {
        e.preventDefault();
        col.classList.remove("drop-ok");
        const id = (e.dataTransfer && e.dataTransfer.getData("text/plain")) || draggedId;
        if (!id) return;
        const body = col.querySelector(".col-body") || col;
        const { before_id, after_id } = dropNeighbors(body, e.clientY || 0, id);
        await opts.onDrop({ id, col, before_id, after_id });
      });
    });
  }

  function bindMainBoardDnD(box, hideBoardHint) {
    bindBoardDnD(box, {
      onDrop: async ({ id, col, before_id, after_id }) => {
        const p = A.get("pursuit", id);
        if (!p) return;
        const stage = col.dataset.stage;
        const payload = { pursuit_id: id, scope: "main", stage };
        if (before_id) payload.before_id = before_id;
        if (after_id) payload.after_id = after_id;
        try {
          await A.api("POST", "/api/board/move", payload);
          await fetchMainBoardOrder();
          await A.refresh();
          if (hideBoardHint) hideBoardHint();
          A.render();
          const msg = p.stage !== stage ? `Moved "${p.title}" to ${stage}` : `Reordered "${p.title}" in ${stage}`;
          if (A.toast) A.toast(msg);
          if (A.announce) A.announce(msg);
        } catch (err) {
          if (A.toast) A.toast((ui.errorText ? ui.errorText(err) : err.message) || "Could not move pursuit.");
        }
      }
    });
  }

  // ---------- Pursuit record client selector ----------

  function pursuitClientControl(p, canEdit) {
    if (!clientsOn()) return "";
    const clients = (A.db && A.db.clients) || [];
    if (!canEdit) {
      if (p.client_id && p.client_name) {
        return `<a class="rec-link" href="#/clients/${esc(p.client_id)}">${esc(p.client_name)}</a>`;
      }
      return `<span class="muted">Unassigned</span>`;
    }
    return `<div class="pursuit-client-ctl"><select class="ui-select sm pursuit-client-select" data-pursuit-client="${esc(p.id)}" aria-label="Client">
      <option value="">Unassigned</option>
      ${clients.map(c => `<option value="${esc(c.id)}"${String(c.id) === String(p.client_id || "") ? " selected" : ""}>${esc(c.name)}</option>`).join("")}
    </select>${p.client_id && p.client_name ? ` <a class="small rec-link" href="#/clients/${esc(p.client_id)}">Open client</a>` : ""}</div>`;
  }

  function bindPursuitClientControl(el) {
    if (!clientsOn() || !el) return;
    const sel = el.querySelector("[data-pursuit-client]");
    if (!sel) return;
    sel.addEventListener("change", async () => {
      const pid = sel.dataset.pursuitClient;
      const cid = sel.value ? Number(sel.value) : null;
      sel.disabled = true;
      try {
        await A.api("PUT", `/api/pursuits/${encodeURIComponent(pid)}/client`, { client_id: cid });
        await A.refresh();
        A.render();
        const msg = cid ? "Client assigned" : "Client unassigned";
        if (A.toast) A.toast(msg);
        if (A.announce) A.announce(msg);
      } catch (err) {
        sel.disabled = false;
        if (A.toast) A.toast((ui.errorText ? ui.errorText(err) : err.message) || "Could not update client.");
      }
    });
  }

  // ---------- View 1: Clients list (#/clients) ----------

  async function renderClientsList(el) {
    el.innerHTML = `<div class="page-head"><div><h1>Clients</h1><p id="clients-sub">Accounts, their pursuits and files</p></div>
        <div class="actions">
          <a class="btn ghost" href="#/clients/report">${icon("doc")}All clients report</a>
          ${A.can("create") ? `<button type="button" class="btn" data-action="new-client">${icon("plus")}New client</button>` : ""}
        </div></div>
      ${ui.readOnlyNote ? ui.readOnlyNote() : ""}
      <div class="toolbar">
        <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search clients" placeholder="Search clients by name or description" value="${esc(listState.q)}"></div>
        ${ui.filterChip ? ui.filterChip("status", "Status", CLIENT_STATUSES, listState.status, "All statuses") : ""}
        <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
        <span class="result-count" id="clients-count" aria-live="polite"></span>
      </div>
      <div id="clients-list-body"><div class="card"><p class="muted small">Loading clients…</p></div></div>`;

    let rows = [];
    try {
      rows = (await A.api("GET", "/api/clients")).filter(c => !(A.isPendingDelete && A.isPendingDelete("client", c.id)));
    } catch (err) {
      const body = el.querySelector("#clients-list-body");
      if (body) body.innerHTML = ui.errorCard ? ui.errorCard(err.message) : `<p class="err-text">${esc(err.message)}</p>`;
      return;
    }
    if (!el.isConnected) return;

    const sum = (list, k) => list.reduce((n, c) => n + (Number((c.rollups || {})[k]) || 0), 0);
    const subEl = el.querySelector("#clients-sub");
    if (subEl && rows.length) subEl.textContent = `${A.plural(rows.length, "account")}, ${A.plural(sum(rows, "openCount"), "open pursuit")}`;
    // People linked to a client in Contacts, by name. No contact is marked as the main one, so the column is just "Contacts".
    const people = new Map();
    ((A.db && A.db.contacts) || []).filter(k => k.client_id != null).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .forEach(k => people.set(String(k.client_id), (people.get(String(k.client_id)) || []).concat(k)));
    const contactCell = c => {
      const list = people.get(String(c.id)) || [], k = list[0];
      if (!k) return `<span class="muted">None yet</span>`;
      return `<div class="cell-main">${iniTile(k.name)}<div><a class="rec-link" href="#/contact/${esc(encodeURIComponent(k.id))}">${esc(k.name)}</a>${k.role || list.length > 1 ? `<div class="line2">${esc([k.role, list.length > 1 ? `${A.fmtNum(list.length - 1)} more` : ""].filter(Boolean).join(" · "))}</div>` : ""}</div></div>`;
    };
    const draw = () => {
      const box = el.querySelector("#clients-list-body");
      const countEl = el.querySelector("#clients-count");
      if (!box) return;
      const filtered = rows.filter(c =>
        (!listState.status || c.status === listState.status) &&
        A.matches(listState.q, c.name, c.description, c.status)
      );
      if (countEl) countEl.textContent = ui.countLabel ? ui.countLabel(filtered.length, rows.length, "client") : `${filtered.length} clients`;
      if (!rows.length) {
        box.innerHTML = `<div class="card">${ui.empty("partners", "No clients yet", "Create your first client to organize pursuits and customize pipelines.", A.can("create") ? `<button type="button" class="btn" data-action="new-client">${icon("plus")}New client</button>` : "")}</div>`;
        return;
      }
      if (!filtered.length) {
        box.innerHTML = `<div class="card">${ui.empty("filter", "No clients match", "Try clearing a filter or the search.")}</div>`;
        return;
      }
      const money = n => (n ? esc(A.fmtMoney(n)) : `<span class="muted">Not valued</span>`);
      box.innerHTML = `<div class="table-wrap table-card"><table class="list-table clients-table"><caption class="sr-only">Clients with their open pursuits, value and contacts</caption>
        <thead><tr><th scope="col">Client</th><th scope="col">Status</th><th scope="col" class="num">Open pursuits</th><th scope="col">Stages</th><th scope="col" class="num">${esc(A.valueLabel())}</th><th scope="col" class="num">Target $</th><th scope="col">Next due</th><th scope="col">Contacts</th></tr></thead>
        <tbody>${filtered.map(c => {
        const r = c.rollups || { pursuitCount: 0, openCount: 0, tcvSum: 0, targetSum: 0, byStage: {}, nextDue: null };
        return `<tr data-client-id="${esc(c.id)}">
          <td><div class="cell-main">${iniTile(c.name, true)}<div><a class="rec-link" href="#/clients/${esc(c.id)}">${esc(c.name)}</a>${c.description ? `<div class="line2 client-row-desc">${esc(c.description)}</div>` : ""}</div></div></td>
          <td data-label="Status">${A.ui.tag(c.status || "Active", { tone: statusTone(c.status) })}</td>
          <td class="num" data-label="Open pursuits">${esc(A.fmtNum(r.openCount))}<div class="line2">of ${esc(A.fmtNum(r.pursuitCount))}</div></td>
          <td data-label="Stages">${miniStageBar(r.byStage, r.pursuitCount)}</td>
          <td class="num" data-label="${esc(A.valueLabel())}">${money(r.tcvSum)}</td>
          <td class="num" data-label="Target $">${money(r.targetSum)}</td>
          <td data-label="Next due">${r.nextDue ? esc(A.fmtDate(r.nextDue)) : '<span class="muted">None</span>'}</td>
          <td data-label="Contacts">${contactCell(c)}</td>
        </tr>`;
      }).join("")}</tbody>
        <tfoot><tr><th scope="row">Total</th><td></td><td class="num" data-label="Open pursuits">${esc(A.fmtNum(sum(filtered, "openCount")))}</td><td></td><td class="num" data-label="${esc(A.valueLabel())}">${esc(A.fmtMoney(sum(filtered, "tcvSum")))}</td><td class="num" data-label="Target $">${esc(A.fmtMoney(sum(filtered, "targetSum")))}</td><td></td><td></td></tr></tfoot></table></div>`;
    };

    const toolbar = el.querySelector(".toolbar");
    if (toolbar && ui.bindFilters) ui.bindFilters(toolbar, listState, draw);
    if (toolbar && A.ui && A.ui.bindChips) A.ui.bindChips(toolbar);
    draw();
  }

  // ---------- View 2: Client home (#/clients/<id>) ----------

  // Side cards on a client: its first contacts, and what is due next on its open pursuits and follow-ups.
  function clientContactsCard(client) {
    const list = (client.contacts || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const rows = list.slice(0, 3).map(c => `<li>${iniTile(c.name)}<div class="grow"><a class="rec-link" href="#/contact/${esc(encodeURIComponent(c.id))}">${esc(c.name)}</a>
      ${c.role ? `<div class="line2">${esc(c.role)}</div>` : ""}${c.email ? `<div class="line2"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></div>` : ""}${c.phone ? `<div class="line2">${esc(c.phone)}</div>` : ""}</div></li>`).join("");
    const more = list.length > 3 ? `<p class="small client-side-more"><a href="#/clients/${esc(encodeURIComponent(client.id))}/people">All ${esc(A.fmtNum(list.length))} contacts</a></p>` : "";
    return `<section class="card client-side-contacts" aria-labelledby="client-side-c"><header class="card-head"><h2 class="card-title" id="client-side-c">Contacts</h2></header>${rows ? `<ul class="rows mini-rows">${rows}</ul>${more}` : `<p class="muted small">No contacts yet.</p>`}</section>`;
  }
  function clientDatesCard(client) {
    const responded = A.RESPONDED || [], iso = v => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
    const items = (client.pursuits || []).filter(p => A.isOpen(p) && !responded.includes(p.stage) && iso(p.due)).map(p => ({ due: p.due, text: p.title, href: `#/pursuit/${encodeURIComponent(p.id)}`, kind: "Response due" }))
      .concat((client.followups || []).filter(f => !f.done && iso(f.due)).map(f => ({ due: f.due, text: f.text, href: f.pursuit ? `#/pursuit/${encodeURIComponent(f.pursuit)}` : f.contact ? `#/contact/${encodeURIComponent(f.contact)}` : "", kind: "Follow-up" })))
      .sort((a, b) => a.due.localeCompare(b.due)).slice(0, 5);
    const body = items.length ? `<ul class="rows client-dates">${items.map(i => `<li>${ui.when ? ui.when(i.due) : `<span class="when">${esc(A.fmtDate(i.due))}</span>`}<div class="grow">${i.href ? `<a class="rec-link" href="${esc(i.href)}">${esc(i.text)}</a>` : esc(i.text)}<div class="line2">${esc(i.kind)}</div></div></li>`).join("")}</ul>` : `<p class="muted small">Nothing due.</p>`;
    return `<section class="card" aria-labelledby="client-side-d"><header class="card-head"><h2 class="card-title" id="client-side-d">Next dates</h2></header>${body}</section>`;
  }

  async function renderClientHome(el, clientId) {
    el.innerHTML = `<div class="card"><p class="muted small">Loading client…</p></div>`;
    let client;
    try {
      client = await A.api("GET", `/api/clients/${encodeURIComponent(clientId)}`);
    } catch (err) {
      el.innerHTML = `<div class="page-head"><div><a class="rec-back" href="#/clients">${icon("back")}Clients</a><h1>Client not found</h1></div></div>
        <div class="card">${ui.empty("partners", "We could not find that client", err.message || "It may have been deleted or you may not have access.", `<a class="btn ghost" href="#/clients">${icon("back")}Back to Clients</a>`)}</div>`;
      return;
    }
    if (!el.isConnected) return;

    const r = client.rollups || { pursuitCount: 0, openCount: 0, tcvSum: 0, targetSum: 0, byStage: {}, nextDue: null };
    const editable = canEditClient(client);
    const deletable = canDeleteClient(client);
    const fromHash = clientTabFromHash();
    const saved = normalizeClientTab(clientTabState[client.id]);
    const canActivity = A.can("viewActivity");
    const defaultTab = "pursuits";
    let activeTab = (fromHash && fromHash.tab) || (saved && saved.tab) || defaultTab;
    if (activeTab === "activity" && !canActivity) activeTab = defaultTab;
    if (!CLIENT_TABS().includes(activeTab) || (activeTab === "activity" && !canActivity)) activeTab = defaultTab;
    let pursuitsView = (fromHash && fromHash.view) || clientPursuitsMode();
    let peopleFocus = (fromHash && fromHash.focus) || "";
    const peopleCount = (client.contacts || []).length;
    const activityCount = (client.recentActivity || []).length;

    const tabDefs = [
      { key: "pursuits", label: "Pursuits", count: r.pursuitCount },
      { key: "files", label: "Files" },
      { key: "people", label: "People", count: peopleCount },
      ...(canActivity ? [{ key: "activity", label: "Activity", count: activityCount }] : []),
      { key: "overview", label: "Overview" }
    ];
    if (!tabDefs.some(t => t.key === activeTab)) activeTab = defaultTab;

    el.innerHTML = `
      <section class="card rec-title client-summary" aria-labelledby="client-name">
        <a class="rec-back" href="#/clients">${icon("back")}<span class="sr-only">Back to </span>Clients</a>
        <div class="rec-top">
          <div class="rec-head grow"><span class="avatar sq lg" aria-hidden="true">${esc(A.initials ? A.initials(client.name) : "")}</span><div class="grow">
            <h1 class="rec-name" id="client-name">${esc(client.name)}</h1>
            <div class="badges rec-tags">${A.ui.tag(client.status || "Active", { tone: statusTone(client.status) })}<span class="tag neutral plain">${esc(A.plural(r.openCount, "open pursuit"))}</span></div></div></div>
          <div class="rec-actions" role="group" aria-label="Client actions">
            ${A.db && A.db.financialsByClient ? `<a class="btn ghost" href="#/financial?clientId=${esc(encodeURIComponent(client.id))}">${icon("external")}View in Financials</a>` : ""}
            ${editable ? `<button type="button" class="btn ghost" data-client-edit>${icon("edit")}Edit client</button>` : ""}
            ${A.can("create") ? `<button type="button" class="btn" data-action="new-client-pursuit" data-client-id="${esc(client.id)}">${icon("plus")}New pursuit</button>` : ""}
          </div>
        </div>
        ${client.description ? `<p class="client-home-desc">${esc(client.description)}</p>` : ""}
        <dl class="rec-nums" aria-label="Client summary">
          <div><dt>Pursuits</dt><dd>${esc(A.fmtNum(r.pursuitCount))}</dd><dd class="rec-num-hint">${esc(A.plural(r.openCount, "open", "open"))}</dd></div>
          <div><dt>${esc(A.valueLabel() === "TCV" ? "Valued TCV" : `${A.valueLabel()} (valued)`)}</dt><dd>${esc(A.fmtMoney(r.tcvSum))}</dd><dd class="rec-num-hint" title="Unvalued pursuits (no value, IDIQ, GWAC or unfunded) are not included in this total">valued only</dd></div>
          <div><dt>Target $</dt><dd>${esc(A.fmtMoney(r.targetSum))}</dd><dd class="rec-num-hint">${esc(A.valueLabel())} × Target %</dd></div>
          <div><dt>Next due</dt><dd>${r.nextDue ? esc(A.fmtDate(r.nextDue)) : "None"}</dd><dd class="rec-num-hint">${r.nextDue ? esc(A.fmtLong(r.nextDue)) : "No upcoming deadline"}</dd></div>
        </dl>
      </section>
      <div class="tabs-row">
        ${A.ui.tabs({
          id: "client-tabs",
          label: "Client sections",
          selected: activeTab,
          panel: "client-tab-panel",
          tabs: tabDefs
        })}
      </div>
      <div class="client-body" data-client-body>
      <div id="client-tab-panel" role="tabpanel" aria-labelledby="client-tabs-${esc(activeTab)}"></div>
      <aside class="client-side" aria-label="Summary">${clientContactsCard(client)}${clientDatesCard(client)}
      ${A.aiAssistant && typeof A.aiAssistant.boxHtml === "function" ? `<div class="client-ask-ai">${A.aiAssistant.boxHtml("client", client.id)}</div>` : ""}</aside></div>`;

    const editBtn = el.querySelector("[data-client-edit]");
    if (editBtn) editBtn.addEventListener("click", () => openClientForm(client, () => renderClientHome(el, client.id), {
      deletable, pursuitCount: r.pursuitCount || 0, homeEl: el
    }));

    const panel = el.querySelector("#client-tab-panel");
    const bodyEl = el.querySelector("[data-client-body]");
    // The board needs the whole width, so the side cards go under it.
    const setWide = on => { if (bodyEl) bodyEl.classList.toggle("is-wide", on); };
    const setPursuitsView = mode => {
      pursuitsView = mode === "list" ? "list" : "board";
      setWide(pursuitsView === "board");
      saveClientPursuitsMode(pursuitsView);
      writeClientTabHash(client.id, "pursuits", pursuitsView);
    };
    const renderTab = (rawKey, _tab, fromUser) => {
      // Tab clicks pass the live key; aliases only matter for deep links.
      // Do not re-apply alias views here — that would force List every time the Pursuits tab is selected.
      const norm = normalizeClientTab(rawKey) || { tab: defaultTab, view: "", focus: "" };
      let key = norm.tab;
      if (key === "activity" && !canActivity) key = defaultTab;
      clientTabState[client.id] = key;
      if (fromUser) {
        peopleFocus = "";
        writeClientTabHash(client.id, key, key === "pursuits" ? pursuitsView : "");
      } else if (norm.focus) {
        peopleFocus = norm.focus;
      }
      setWide(key === "pursuits" && pursuitsView !== "list");
      if (bodyEl) bodyEl.setAttribute("data-tab", key);
      if (key === "pursuits") renderClientPursuitsTab(panel, client, pursuitsView, setPursuitsView);
      else if (key === "files") renderClientFilesTab(panel, client, el, editable);
      else if (key === "people") renderClientPeople(panel, client, peopleFocus);
      else if (key === "activity") renderClientActivity(panel, client);
      else if (key === "overview") renderClientOverview(panel, client, editable, () => renderClientHome(el, client.id));
    };

    const tabList = el.querySelector("#client-tabs");
    if (tabList) A.ui.bindTabs(tabList, (key, tab) => renderTab(key, tab, true));
    renderTab(activeTab);
  }

  // ---------- Pursuits tab: one tab, Board/List toggle (Batch 2 C2) ----------

  function renderClientPursuitsTab(panel, client, mode, onMode) {
    const view = mode === "list" ? "list" : "board";
    const n = (client.pursuits || []).length || (client.rollups && client.rollups.pursuitCount) || 0;
    panel.innerHTML = `<div class="client-pursuits-bar no-print">
        <div class="seg" role="group" aria-label="Pursuits layout">
          <button type="button" data-cpmode="board" aria-pressed="${view === "board"}">${icon("board")}Board</button>
          <button type="button" data-cpmode="list" aria-pressed="${view === "list"}">${icon("list")}List</button>
        </div>
        <span class="result-count" data-cp-count>${esc(A.plural(n, "pursuit"))}</span>
      </div>
      <div data-cp-body data-cp-view="${esc(view)}"></div>`;
    let body = panel.querySelector("[data-cp-body]");
    if (!body) { body = document.createElement("div"); body.setAttribute("data-cp-body", ""); body.setAttribute("data-cp-view", view); panel.appendChild(body); }
    if (view === "list") renderClientPursuits(body, client);
    else renderClientBoard(body, client);
    panel.querySelectorAll("[data-cpmode]").forEach(btn => btn.addEventListener("click", () => {
      const next = btn.dataset.cpmode === "list" ? "list" : "board";
      if (next === view) return;
      if (onMode) onMode(next);
      renderClientPursuitsTab(panel, client, next, onMode);
      const again = panel.querySelector(`[data-cpmode="${next}"]`);
      if (again && again.focus) again.focus();
      if (A.announce) A.announce(next === "list" ? "Showing pursuits as a list" : "Showing pursuits as a board");
    }));
  }

  // ---------- Files tab: uploads, plus the LinkedIn slot when linkedinImport is on (Batch 2 C1) ----------

  const linkedinImportOn = () => !!(A.db && A.db.linkedinImport);
  const isLinkedinHttpsUrl = url => {
    try {
      const u = new URL(String(url || ""));
      if (u.protocol !== "https:") return false;
      const host = u.hostname.toLowerCase();
      return host === "linkedin.com" || host.endsWith(".linkedin.com");
    } catch { return false; }
  };
  // Client payload contacts omit linkedinUrl/connectedOn; bootstrap A.db.contacts has them when the flag is on.
  const clientLinkedinContacts = client => {
    const cid = client && client.id;
    const fromDb = ((A.db && A.db.contacts) || []).filter(c => c.client_id != null && String(c.client_id) === String(cid));
    const base = fromDb.length ? fromDb : (client.contacts || []);
    return base.filter(c => !!(c.linkedinUrl || c.connectedOn))
      .slice()
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  };

  function linkedinSectionHtml(client) {
    const rows = clientLinkedinContacts(client);
    const canImport = !!(A.can && A.can("import"));
    const importBtn = canImport
      ? `<a class="btn ghost sm" href="#/import?kind=linkedin">${icon("download")}Import LinkedIn connections</a>`
      : "";
    if (!rows.length) {
      return `<section class="client-li-sec" aria-labelledby="client-li-h"><h2 class="sec-title" id="client-li-h">LinkedIn</h2><p class="small muted">No LinkedIn connections linked to this client yet.</p>${importBtn ? `<div class="client-li-acts">${importBtn}</div>` : ""}</section>`;
    }
    const list = rows.map(c => {
      const sub = [c.role, c.org].filter(Boolean).join(" · ");
      const connected = c.connectedOn
        ? `<div class="small muted">Connected ${esc(A.isISO && A.isISO(c.connectedOn) && A.fmtDate ? A.fmtDate(c.connectedOn) : c.connectedOn)}</div>`
        : "";
      const liLink = isLinkedinHttpsUrl(c.linkedinUrl)
        ? `<a class="btn ghost sm" href="${esc(c.linkedinUrl)}" target="_blank" rel="noopener noreferrer">${icon("external")}View on LinkedIn</a>`
        : "";
      return `<li class="li-conn-row client-li-row">
        <div class="grow">
          <div class="li-conn-name"><a class="rec-link" href="#/contact/${esc(c.id)}">${esc(c.name)}</a></div>
          ${sub ? `<div class="small muted">${esc(sub)}</div>` : ""}${connected}
        </div>
        <div class="li-conn-acts">${liLink}</div>
      </li>`;
    }).join("");
    return `<section class="client-li-sec" aria-labelledby="client-li-h"><h2 class="sec-title" id="client-li-h">LinkedIn <span class="muted small">(${esc(A.fmtNum ? A.fmtNum(rows.length) : rows.length)})</span></h2><ul class="rows li-conn-list">${list}</ul>${importBtn ? `<div class="client-li-acts">${importBtn}</div>` : ""}</section>`;
  }

  /** Slot under uploads: LinkedIn when import is on, else nothing. */
  function filesSlotHtml(client, filesOn) {
    if (linkedinImportOn()) return linkedinSectionHtml(client);
    if (!filesOn) return `<div class="card">${ui.empty("doc", "No files here yet", "Files for this client will show up here once file uploads are turned on for this site.")}</div>`;
    return "";
  }

  function renderClientFilesTab(panel, client, homeEl, editable) {
    const filesOn = !!(A.clientFiles && A.clientFiles.enabled && A.clientFiles.enabled());
    panel.innerHTML = `${filesOn ? `<div data-client-files-host></div>` : ""}${filesSlotHtml(client, filesOn)}`;

    const setTabCount = n => {
      const span = homeEl && homeEl.querySelector ? homeEl.querySelector("#client-tabs-files .n") : null;
      if (span) span.textContent = A.fmtNum ? A.fmtNum(n) : String(n);
    };
    const filesHost = panel.querySelector("[data-client-files-host]");
    let refreshFiles = null;
    if (filesHost && filesOn) {
      refreshFiles = async () => {
        if (!filesHost.isConnected) return;
        try {
          const data = await A.clientFiles.loadFiles(client.id);
          if (!filesHost.isConnected) return;
          // Stay in the folder that was open, so a file just uploaded there is in view.
          const open = filesHost.querySelector(".cf-folder-chip.is-active"), fid = open ? open.getAttribute("data-cf-folder") : "";
          const fileOpts = fid && ((data && data.folders) || []).some(f => String(f.id) === fid) ? { folderId: fid } : {};
          filesHost.innerHTML = A.clientFiles.filesSectionHtml(data, client, fileOpts);
          A.clientFiles.bindClientFiles(filesHost.querySelector("[data-client-files]"), client, refreshFiles, fileOpts);
          // The tab count covers uploaded files, so a new upload shows up in it.
          setTabCount(((data && data.files) || []).length);
        } catch (err) {
          filesHost.innerHTML = `<div class="card"><p class="err-text small">${esc(err.message || "Could not load files.")}</p></div>`;
        }
      };
      refreshFiles();
    }
  }

  async function renderClientBoard(panel, client) {
    panel.innerHTML = `<div class="card"><p class="muted small">Loading client board…</p></div>`;
    let board;
    try {
      board = await A.api("GET", `/api/board?scope=${encodeURIComponent(`client:${client.id}`)}`);
    } catch (err) {
      panel.innerHTML = ui.errorCard ? ui.errorCard(err.message) : `<p class="err-text">${esc(err.message)}</p>`;
      return;
    }
    if (!panel.isConnected) return;
    const cols = (board && board.columns) || [];
    const mappedStages = cols.filter(c => c.id != null);

    const cardHtml = (p, col, idx, total) => {
      const canEdit = A.can("edit", p);
      // The stage only when the column's own name does not already say it.
      const chips = `${p.stage !== col.name ? A.ui.stageTag(p.stage) : ""}${p.priority === "High" && A.isOpen(p) ? '<span class="badge b-red">High</span>' : ""}`;
      return `<article class="pcard bcard clickable-card${p.priority === "High" && A.isOpen(p) ? " prio-high" : ""}"${canEdit ? ' draggable="true"' : ""} data-id="${esc(p.id)}" data-col-key="${esc(col.key)}">
        <div class="pcard-top">${ui.matchCell ? ui.matchCell(p) : ""}<div class="pcard-id"><button type="button" class="title-btn card-open t" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button>
          <div class="agency">${esc(p.agency)}${p.solicitation ? " · " + esc(p.solicitation) : ""}</div></div></div>
        ${chips ? `<div class="badges">${chips}</div>` : ""}
        <div class="foot">
          <div class="left">${ui.dueCell ? ui.dueCell(p) : `<span class="when">${p.due ? esc(A.fmtDate(p.due)) : "No due date"}</span>`}</div>
          <div class="bcard-actions" data-stop-card>
            <button type="button" class="icon-btn sm bare" data-action="open-pursuit" data-id="${esc(p.id)}" aria-label="Preview ${esc(p.title)}" title="Preview">${icon("panelRight")}</button>
            ${canEdit ? `<button type="button" class="icon-btn sm bare" data-client-move="${esc(p.id)}" data-col-id="${esc(col.id == null ? "" : col.id)}" data-idx="${esc(idx)}" data-total="${esc(total)}" aria-label="Move ${esc(p.title)} to another column or position" title="Move to">${icon("move")}</button>` : ""}
          </div>
        </div>
      </article>`;
    };

    // FOR-28 C3: collapse empty stages (Move dialog still lists every mapped stage).
    const visibleCols = cols.filter(col => (col.cards || []).length > 0);
    const emptyBoard = !visibleCols.length;
    panel.innerHTML = emptyBoard
      ? `<div class="card">${ui.empty("board", "No pursuits on this board yet", "Create a pursuit or move one here. Empty stages stay hidden until they have a card — use Move on a card to reach any stage.", A.can("create") ? `<button type="button" class="btn" data-action="new-client-pursuit" data-client-id="${esc(client.id)}">${icon("plus")}New pursuit</button>` : "")}</div>`
      : `<p class="board-hint">Drag cards between stages or within a column, or press the ${icon("move")} button on a card to move it with the keyboard. Empty stages stay hidden; Move still lists every stage.</p>
      <div class="board-wrap client-board"><div class="board">${visibleCols.map(col => {
        const cards = col.cards || [];
        const head = { name: col.name, count: cards.length, due: null };
        const sub = col.maps_to && col.maps_to !== col.name ? `<div class="col-maps-to" title="${esc(`Rolls up as ${col.maps_to} on the main pipeline`)}">${esc(col.maps_to)}</div>` : "";
        return `<section class="col lane" data-stage="${esc(col.maps_to || col.name)}" data-col-key="${esc(col.key)}" data-client-stage-id="${esc(col.id == null ? "" : col.id)}" aria-label="${esc(A.ui.laneLabel(head))}">
          ${A.ui.laneHead(head)}${sub}
          <div class="col-body lane-body">${cards.map((p, i) => cardHtml(p, col, i, cards.length)).join("")}</div>
        </section>`;
      }).join("")}</div></div>`;
    if (emptyBoard) return;

    const scope = `client:${client.id}`;
    bindBoardDnD(panel, {
      onDrop: async ({ id, col, before_id, after_id }) => {
        const csid = col.dataset.clientStageId ? Number(col.dataset.clientStageId) : null;
        const payload = { pursuit_id: id, scope };
        if (csid != null) payload.client_stage_id = csid;
        if (before_id) payload.before_id = before_id;
        if (after_id) payload.after_id = after_id;
        try {
          await A.api("POST", "/api/board/move", payload);
          await A.refresh();
          renderClientBoard(panel, client);
          if (A.toast) A.toast("Board updated");
          if (A.announce) A.announce("Card moved on client board");
        } catch (err) {
          if (A.toast) A.toast(err.message || "Could not move card.");
        }
      }
    });

    // Keyboard "Move to" menu dialog on each card
    panel.addEventListener("click", e => {
      const btn = e.target.closest("[data-client-move]");
      if (!btn) return;
      const pid = btn.dataset.clientMove;
      const curColId = btn.dataset.colId ? Number(btn.dataset.colId) : null;
      const curCol = cols.find(c => (c.id == null ? null : c.id) === curColId);
      const curCards = (curCol && curCol.cards) || [];
      const curIdx = curCards.findIndex(c => c.id === pid);
      const p = curCards[curIdx] || A.get("pursuit", pid);
      if (!p) return;

      A.openDialog({
        title: "Move card",
        className: "modal-sm",
        body: `<p class="muted small dlg-lead">${esc(p.title)}</p>
          <div class="client-move-pos">
            <button type="button" class="btn ghost sm" data-cm-dir="up"${curIdx <= 0 ? " disabled" : ""}>Move up in column</button>
            <button type="button" class="btn ghost sm" data-cm-dir="down"${curIdx < 0 || curIdx >= curCards.length - 1 ? " disabled" : ""}>Move down in column</button>
          </div>
          <div class="stage-pick" role="group" aria-label="Move to stage">${mappedStages.map(st => `
            <button type="button" class="stage-opt" data-cm-stage="${esc(st.id)}"${st.id === curColId ? ' aria-current="true"' : ""}>
              ${esc(st.name)} <span class="muted small">(${esc(st.maps_to)})</span>
            </button>`).join("")}</div>`,
        onMount: (dlg, api) => {
          dlg.addEventListener("click", async ev => {
            const dirBtn = ev.target.closest("[data-cm-dir]");
            if (dirBtn) {
              const dir = dirBtn.dataset.cmDir;
              const payload = { pursuit_id: pid, scope };
              if (curColId != null) payload.client_stage_id = curColId;
              if (dir === "up" && curIdx > 0) payload.before_id = curCards[curIdx - 1].id;
              else if (dir === "down" && curIdx < curCards.length - 1) payload.after_id = curCards[curIdx + 1].id;
              else return;
              api.close();
              try {
                await A.api("POST", "/api/board/move", payload);
                await A.refresh();
                renderClientBoard(panel, client);
                if (A.announce) A.announce(`Moved ${p.title} ${dir}`);
              } catch (err) {
                if (A.toast) A.toast(err.message || "Could not reorder card.");
              }
              return;
            }
            const stBtn = ev.target.closest("[data-cm-stage]");
            if (stBtn) {
              const targetId = Number(stBtn.dataset.cmStage);
              api.close();
              if (targetId === curColId) return;
              try {
                await A.api("POST", "/api/board/move", { pursuit_id: pid, scope, client_stage_id: targetId });
                await A.refresh();
                renderClientBoard(panel, client);
                const target = mappedStages.find(s => s.id === targetId);
                const msg = `Moved "${p.title}" to ${target ? target.name : "stage"}`;
                if (A.toast) A.toast(msg);
                if (A.announce) A.announce(msg);
              } catch (err) {
                if (A.toast) A.toast(err.message || "Could not move card.");
              }
            }
          });
        }
      });
    });
  }

  function renderClientPursuits(panel, client) {
    const originalList = (client.pursuits || []).slice().sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || A.byDate("due")(a, b));
    if (!originalList.length) {
      panel.innerHTML = `<div class="client-pursuits-head no-print">${organizeAiButtonHtml("sm")}</div>
        <div class="card">${ui.empty("board", "No pursuits for this client yet", "Create a pursuit or assign an existing pursuit to this client.", A.can("create") ? `<button type="button" class="btn" data-action="new-client-pursuit" data-client-id="${esc(client.id)}">${icon("plus")}New pursuit</button>` : "")}</div>`;
      const emptyOrg = panel.querySelector("[data-cr-organize]");
      if (emptyOrg && !emptyOrg.disabled) {
        emptyOrg.addEventListener("click", () => openOrganizeDialog({ clientId: client.id }, () => {
          if (A.toast) A.toast("No pursuits to organize yet.");
        }));
      }
      return;
    }

    let viewList = originalList.slice();
    let aiResult = null;
    let aiViewApplied = false;
    const titleById = new Map(originalList.map(p => [String(p.id), p.title || ""]));

    const rowHtml = p => `<tr class="row-link" data-id="${esc(p.id)}">
        <td><button type="button" class="title-btn" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title)}</button><div class="line2">${esc(p.solicitation || "")}${p.owner ? ` · ${esc(A.member(p.owner).name)}` : ""}</div></td>
        <td data-label="Stage">${A.ui.stageDot(p.stage)}</td>
        <td class="hide-sm" data-label="Agency">${esc(p.agency || "")}</td>
        <td class="num" data-label="${esc(A.valueLabel())}">${p.valuation && p.valuation.placeholder ? "Not valued" : esc(A.fmtMoney(p.valuation ? p.valuation.value : 0))}</td>
        <td class="num hide-sm" data-label="Target $">${esc(A.fmtMoney(p.targetDollars || 0))}</td>
        <td data-label="Due">${ui.dueCell ? ui.dueCell(p) : p.due ? esc(A.fmtDate(p.due)) : '<span class="muted">No date</span>'}</td>
        <td data-label="Match">${ui.matchCell ? ui.matchCell(p) : ""}</td>
      </tr>`;

    const draw = () => {
      const byId = new Map(originalList.map(p => [String(p.id), p]));
      let tableBody;
      if (aiViewApplied && aiResult && Array.isArray(aiResult.groups) && aiResult.groups.length) {
        const used = new Set();
        const sections = [];
        for (const g of aiResult.groups) {
          const rows = [];
          for (const id of g.pursuitIds || []) {
            const key = String(id);
            if (used.has(key) || !byId.has(key)) continue;
            used.add(key);
            rows.push(byId.get(key));
          }
          sections.push({ title: g.title || "Group", rows });
        }
        const leftover = originalList.filter(p => !used.has(String(p.id)));
        if (leftover.length) sections.push({ title: "Other", rows: leftover });
        tableBody = sections.map(sec =>
          `<tr class="cr-group-head"><th scope="colgroup" colspan="7">${esc(sec.title)} <span class="muted small">(${esc(A.plural(sec.rows.length, "pursuit"))})</span></th></tr>` +
          sec.rows.map(rowHtml).join("")
        ).join("");
      } else {
        tableBody = viewList.map(rowHtml).join("");
      }

      panel.innerHTML = `<div class="client-pursuits-head no-print">
          ${organizeAiButtonHtml("sm")}
          ${aiViewApplied ? `<button type="button" class="chip link-btn" data-cr-ai-reset>${icon("reset")}Reset view</button>` : ""}
        </div>
        <div id="cr-ai-host" class="cr-ai-host no-print"${aiResult ? "" : " hidden"}>${aiResult ? renderOrganizeResultHtml(aiResult, titleById) : ""}</div>
        <div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Pursuits for ${esc(client.name)}</caption>
          <thead><tr><th scope="col">Pursuit</th><th scope="col">Stage</th><th scope="col" class="hide-sm">Agency</th><th scope="col" class="num">${esc(A.valueLabel())}</th><th scope="col" class="num hide-sm">Target $</th><th scope="col">Due</th><th scope="col">Match</th></tr></thead>
          <tbody>${tableBody}</tbody></table></div>`;

      if (ui.bindRowOpen) ui.bindRowOpen(panel, "open-pursuit");

      const orgBtn = panel.querySelector("[data-cr-organize]");
      if (orgBtn && !orgBtn.disabled) {
        orgBtn.addEventListener("click", () => openOrganizeDialog({ clientId: client.id }, result => {
          aiResult = result;
          aiViewApplied = false;
          draw();
          if (A.announce) A.announce("AI organization ready");
        }));
      }
      const host = panel.querySelector("#cr-ai-host");
      if (host) {
        host.addEventListener("click", e => {
          if (e.target.closest("[data-cr-ai-dismiss]")) {
            aiResult = null;
            aiViewApplied = false;
            viewList = originalList.slice();
            draw();
            return;
          }
          if (e.target.closest("[data-cr-ai-apply]")) {
            aiViewApplied = true;
            draw();
            if (A.toast) A.toast("Applied AI grouping to this view");
            if (A.announce) A.announce("Applied AI grouping");
          }
        });
      }
      const resetBtn = panel.querySelector("[data-cr-ai-reset]");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          aiViewApplied = false;
          viewList = originalList.slice();
          draw();
          if (A.announce) A.announce("Pursuits view reset");
        });
      }
    };

    draw();
  }

  // "Also on this client's pursuits": contacts referenced in this client's visible pursuits but untied to any client.
  function pursuitContactsHtml(pursuitContacts, pursuitsById) {
    if (!pursuitContacts || !pursuitContacts.length) return "";
    const rows = pursuitContacts.map(c => {
      const links = (c.pursuitIds || []).map(pid => {
        const p = pursuitsById.get(String(pid));
        return p ? `<a class="rec-link" href="#/pursuit/${esc(p.id)}">${esc(p.title)}</a>` : "";
      }).filter(Boolean).join(", ");
      const meta = [c.role, c.org].filter(Boolean).map(v => esc(v)).join(" · ");
      return `<li><a class="rec-link" href="#/contact/${esc(c.id)}">${esc(c.name)}</a><div class="line2">${meta}${meta && links ? " · " : ""}${links}</div></li>`;
    }).join("");
    return `<section class="card client-pursuit-contacts-card" aria-labelledby="cpc-h">
      <header class="card-head"><h2 class="card-title" id="cpc-h">Also on this client's pursuits</h2></header>
      <ul class="rows mini-rows">${rows}</ul>
    </section>`;
  }

  // Batch 3: People tab merges Contacts, Follow-ups and Partners (old tabs stay as hash aliases).
  function renderClientPeople(panel, client, focus) {
    const want = focus === "followups" || focus === "partners" || focus === "contacts" ? focus : "";
    const fill = (into, render) => {
      const host = document.createElement("div");
      render(host);
      if (into) into.innerHTML = host.innerHTML;
      return host.innerHTML;
    };
    const sectionHtml = (id, title, bodyHtml) =>
      `<section class="client-people-sec${want === id ? " is-focus" : ""}" id="client-people-${esc(id)}" aria-labelledby="client-people-${esc(id)}-h">
        <header class="client-people-head"><h2 class="client-people-title" id="client-people-${esc(id)}-h">${esc(title)}</h2></header>
        <div class="client-people-body" data-people-body="${esc(id)}">${bodyHtml}</div>
      </section>`;
    // Build each section's markup first (also works when FakeEl cannot parse innerHTML into nodes).
    const contactsHtml = fill(null, h => renderClientContacts(h, client));
    const fuHtml = fill(null, h => renderClientFollowups(h, client));
    const partnersHtml = fill(null, h => renderClientPartners(h, client));
    panel.innerHTML = `<div class="client-people">${sectionHtml("contacts", "Contacts", contactsHtml)}${sectionHtml("followups", "Follow-ups", fuHtml)}${sectionHtml("partners", "Partners", partnersHtml)}</div>`;
    // Real DOM: re-render into the live bodies so Add / Assign / Edit buttons keep their listeners.
    const bodyOf = id => panel.querySelector(`[data-people-body="${id}"]`);
    const contactsBody = bodyOf("contacts"), fuBody = bodyOf("followups"), partnersBody = bodyOf("partners");
    if (contactsBody) renderClientContacts(contactsBody, client);
    if (fuBody) renderClientFollowups(fuBody, client);
    if (partnersBody) renderClientPartners(partnersBody, client);
    if (want) {
      const target = panel.querySelector(`#client-people-${want}`);
      if (target && typeof target.scrollIntoView === "function") {
        try { target.scrollIntoView({ block: "start", behavior: (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) ? "auto" : "smooth" }); } catch (e) { try { target.scrollIntoView(true); } catch (e2) { /* ignore */ } }
      }
    }
  }

  function renderClientOverview(panel, client, editable, onSaved) {
    const tmp = document.createElement("div");
    renderClientSettings(tmp, client, editable, onSaved);
    panel.innerHTML = `<div class="client-overview">
      <p class="small muted client-overview-lead">Pipeline stages and other client setup. Financials open from the summary actions when that report is on.</p>
      <div data-client-overview-settings>${tmp.innerHTML}</div>
    </div>`;
    const host = panel.querySelector("[data-client-overview-settings]");
    if (host) renderClientSettings(host, client, editable, onSaved);
  }

  function renderClientContacts(panel, client) {
    const contacts = client.contacts || [];
    const pursuitsById = new Map((client.pursuits || []).map(p => [String(p.id), p]));
    // Assign an existing contact that is not tied to any client yet (it then leaves the "No client" group on Contacts).
    const assignable = ((A.db && A.db.contacts) || []).filter(c => c.client_id == null && A.can("edit", c)).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const assignCtl = assignable.length ? `<span class="cc-assign"><label class="sr-only" for="cc-assign-${esc(client.id)}">Assign an existing contact</label><select id="cc-assign-${esc(client.id)}" class="ui-select sm" data-cc-assign-pick><option value="">Assign existing contact…</option>${assignable.map(c => `<option value="${esc(c.id)}">${esc(c.name)}${c.org ? ` (${esc(c.org)})` : ""}</option>`).join("")}</select><button type="button" class="btn ghost sm" data-cc-assign>Assign</button></span>` : "";
    const addBtn = (A.can("create") ? `<button type="button" class="btn sm" data-cc-add>${icon("plus")}Add contact</button>` : "") + assignCtl;
    const extra = pursuitContactsHtml(client.pursuitContacts, pursuitsById);
    // FOR-28 C5: empty state shows one set of buttons (inside the empty card), not a duplicate toolbar.
    if (!contacts.length) {
      panel.innerHTML = `<div class="card">${ui.empty("user", "No contacts for this client yet", "Add a contact or assign an existing contact to this client.", addBtn)}</div>
        ${extra}`;
    } else {
      const sorted = contacts.slice().sort((a, b) => a.name.localeCompare(b.name));
      const rows = sorted.map(c => `<tr>
          <td><div class="cell-main">${iniTile(c.name)}<a class="rec-link" href="#/contact/${esc(c.id)}">${esc(c.name)}</a></div></td>
          <td data-label="Role">${esc(c.role || "")}</td>
          <td class="hide-sm" data-label="Organization">${esc(c.org || "")}</td>
          <td class="hide-sm" data-label="Email">${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""}</td>
          <td class="hide-sm nowrap" data-label="Phone">${esc(c.phone || "")}</td>
          <td class="hide-sm" data-label="Owner">${c.owner ? esc(A.member(c.owner).name) : ""}</td>
          <td class="act">
            ${A.can("edit", c) ? `<button type="button" class="icon-btn sm bare" data-action="edit-contact" data-id="${esc(c.id)}" aria-label="Edit ${esc(c.name)}" title="Edit">${icon("edit")}</button>` : ""}
            ${A.can("edit", c) ? `<button type="button" class="icon-btn sm bare" data-cc-remove data-id="${esc(c.id)}" data-name="${esc(c.name)}" aria-label="Remove ${esc(c.name)} from this client" title="Remove from client">${icon("x")}</button>` : ""}
          </td>
        </tr>`).join("");
      panel.innerHTML = `<div class="client-contacts-head no-print">${addBtn}</div>
        <div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Contacts for ${esc(client.name)}</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col" class="hide-sm">Organization</th><th scope="col" class="hide-sm">Email</th><th scope="col" class="hide-sm">Phone</th><th scope="col" class="hide-sm">Owner</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        ${extra}`;
    }
    const add = panel.querySelector("[data-cc-add]");
    if (add && A.openContactForm) add.addEventListener("click", () => A.openContactForm(null, { client_id: client.id }));
    panel.querySelectorAll("[data-cc-assign]").forEach(btn => btn.addEventListener("click", async () => {
      const pick = btn.parentElement && btn.parentElement.querySelector("[data-cc-assign-pick]");
      const id = pick && pick.value;
      if (!id) { if (A.toast) A.toast("Choose a contact to assign."); return; }
      const ct = ((A.db && A.db.contacts) || []).find(c => String(c.id) === String(id));
      const name = ct ? ct.name : "Contact";
      try {
        await A.api("PUT", `/api/contacts/${encodeURIComponent(id)}`, { client_id: client.id });
        await A.refresh();
        A.render();
        if (A.toast) A.toast(`Assigned ${name} to ${client.name}`);
        if (A.announce) A.announce(`Assigned ${name} to ${client.name}`);
      } catch (err) {
        if (A.toast) A.toast(err.message || "Could not assign contact.");
      }
    }));
    panel.querySelectorAll("[data-cc-remove]").forEach(btn => btn.addEventListener("click", () => {
      const id = btn.dataset.id, name = btn.dataset.name;
      A.confirm({
        title: "Remove from client?",
        message: `Remove <strong>${esc(name)}</strong> from ${esc(client.name)}? The contact stays on the global Contacts page.`,
        confirmLabel: "Remove", danger: false,
        onConfirm: async () => {
          try {
            await A.api("PUT", `/api/contacts/${encodeURIComponent(id)}`, { client_id: null });
            await A.refresh();
            A.render();
            if (A.toast) A.toast(`Removed ${name} from ${client.name}`);
            if (A.announce) A.announce(`Removed ${name} from ${client.name}`);
          } catch (err) {
            if (A.toast) A.toast(err.message || "Could not remove contact.");
          }
        }
      });
    }));
  }

  function renderClientFollowups(panel, client) {
    const followups = client.followups || [];
    const pursuits = client.pursuits || [];
    const contactById = new Map((client.contacts || []).map(c => [String(c.id), c]));
    const pursuitById = new Map(pursuits.map(p => [String(p.id), p]));
    const presetAttr = pursuits.length === 1 ? ` data-pursuit="${esc(pursuits[0].id)}"` : "";
    const addBtn = A.can("create") ? `<button type="button" class="btn sm" data-action="fu-new"${presetAttr}>${icon("plus")}Add follow-up</button>` : "";
    // FOR-28 C5: empty state shows one Add button (inside the empty card).
    if (!followups.length) {
      panel.innerHTML = `<div class="card">${ui.empty("check", "No follow-ups for this client yet", "Add a follow-up linked to one of this client's pursuits or contacts.", addBtn)}</div>`;
      return;
    }
    const rows = followups.map(f => {
      const pursuit = f.pursuit ? pursuitById.get(String(f.pursuit)) : null;
      const contact = f.contact ? contactById.get(String(f.contact)) : null;
      const bits = [esc(f.type)];
      if (contact) bits.push(`<a class="rec-link" href="#/contact/${esc(contact.id)}">${esc(contact.name)}</a>`);
      if (pursuit) bits.push(`<a class="rec-link" href="#/pursuit/${esc(pursuit.id)}">${esc(pursuit.title)}</a>`);
      bits.push(esc(f.ownerName || (f.owner ? A.member(f.owner).name : "")));
      const mod = A.can("edit", A.fuCompleteRec ? A.fuCompleteRec(f) : f);
      const edit = A.can("edit", f);
      return `<tr class="${f.done ? "done" : ""}">
          <td><button type="button" class="check-btn" data-action="toggle-followup" data-id="${esc(f.id)}" aria-pressed="${esc(f.done)}" aria-label="${f.done ? "Mark not done" : "Mark done"}: ${esc(f.text)}"${mod ? "" : ' disabled title="Read-only for your role"'}>${icon("check")}</button></td>
          <td data-label="Follow-up">${esc(f.text)}<div class="line2">${bits.join(" · ")}</div></td>
          <td data-label="Due">${f.done ? `Done ${esc(A.fmtDate(f.doneOn || f.due) || "")}` : f.due ? (ui.when ? ui.when(f.due) : esc(A.fmtDate(f.due))) : ""}</td>
          <td class="act">${edit ? `<button type="button" class="icon-btn sm bare" data-action="fu-edit" data-id="${esc(f.id)}" aria-label="Edit follow-up: ${esc(f.text)}" title="Edit">${icon("edit")}</button>` : ""}</td>
        </tr>`;
    }).join("");
    panel.innerHTML = `<div class="client-fu-head no-print">${addBtn}</div>
      <div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Follow-ups for ${esc(client.name)}</caption>
        <thead><tr><th scope="col"><span class="sr-only">Done</span></th><th scope="col">Follow-up</th><th scope="col">Due</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
  }

  function renderClientPartners(panel, client) {
    const partners = client.partners || [];
    if (!partners.length) {
      panel.innerHTML = `<div class="card">${ui.empty("partners", "No partners yet", "Partners referenced as prime or in the partner list of this client's pursuits will show up here.")}</div>`;
      return;
    }
    const pursuitById = new Map((client.pursuits || []).map(p => [String(p.id), p]));
    const rows = partners.map(p => {
      const links = (p.pursuitIds || []).map(pid => {
        const pur = pursuitById.get(String(pid));
        return pur ? `<a class="rec-link" href="#/pursuit/${esc(pur.id)}">${esc(pur.title)}</a>` : "";
      }).filter(Boolean).join(", ");
      return `<tr><td><div class="cell-main">${iniTile(p.name, true)}<a class="rec-link" href="#/partner/${esc(p.id)}">${esc(p.name)}</a></div></td><td data-label="Type">${A.ui.tag(p.type, { plain: true })}</td><td data-label="Pursuits">${links}</td></tr>`;
    }).join("");
    panel.innerHTML = `<div class="table-wrap table-card"><table class="list-table"><caption class="sr-only">Partners on ${esc(client.name)}'s pursuits</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Pursuits</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  function renderClientActivity(panel, client) {
    const rows = client.recentActivity || [];
    const items = rows.map(r => ({
      date: r.at,
      text: r.summary,
      by: r.user_email || "",
      type: r.action === "create" ? "create" : r.action === "delete" ? "delete" : "edit"
    }));
    panel.innerHTML = `<div class="card">${A.ui.timeline(items, { id: "client-act-tl", days: true, empty: "No activity for this client yet." })}</div>`;
    A.ui.bindTimeline(panel);
  }

  function renderClientSettings(panel, client, editable, onSaved) {
    let stages = (client.stages || []).map(s => ({ id: s.id, name: s.name, maps_to: s.maps_to, color: s.color || "" }));
    const mainStages = A.STAGES && A.STAGES.length ? A.STAGES : ["Identified", "Qualifying", "Capture", "Proposal", "Submitted", "Pending Award", "Won", "Lost", "No-bid"];
    const grip = (A.layoutDnd && A.layoutDnd.GRIP_SVG) || "";

    const draw = () => {
      panel.innerHTML = `<section class="card client-settings-card" aria-labelledby="cs-h">
        <header class="card-head">
          <div>
            <h2 class="card-title" id="cs-h">Client pipeline stages</h2>
            <p class="small muted">Customize stage names and order for ${esc(client.name)}. Each stage maps to a main pipeline stage for rollups and reports.</p>
          </div>
          ${editable ? `<button type="button" class="btn ghost sm" data-cs-add>${icon("plus")}Add stage</button>` : ""}
        </header>
        ${editable ? "" : `<p class="callout small">${icon("lock")}<span>Read-only for your role.</span></p>`}
        <ul class="cs-stage-list" id="cs-stage-list">
          ${stages.map((s, i) => `<li class="cs-stage-row dnd-item" data-stage-idx="${esc(i)}"${editable ? ' draggable="true"' : ""}>
            ${editable ? `<button type="button" class="dnd-handle dnd-handle-row" aria-label="Reorder ${esc(s.name || `stage ${i + 1}`)} (use arrow keys or drag)" title="Drag or use arrow keys to reorder">${grip}</button>` : ""}
            ${editable ? `<span class="cs-order-btns">
              <button type="button" class="icon-btn sm bare" data-cs-move="${esc(i)}" data-dir="-1" aria-label="Move ${esc(s.name || `stage ${i + 1}`)} up"${i === 0 ? " disabled" : ""}>${icon("arrowUp")}</button>
              <button type="button" class="icon-btn sm bare" data-cs-move="${esc(i)}" data-dir="1" aria-label="Move ${esc(s.name || `stage ${i + 1}`)} down"${i === stages.length - 1 ? " disabled" : ""}>${icon("arrowDown")}</button>
            </span>` : ""}
            <label class="cs-field">
              <span class="sr-only">Stage name</span>
              <input type="text" class="cs-name" data-cs-name="${esc(i)}" value="${esc(s.name)}" maxlength="80" placeholder="Stage name"${editable ? "" : " disabled"}>
            </label>
            <label class="cs-field cs-maps">
              <span class="small muted">Counts as</span>
              <select class="ui-select sm" data-cs-maps="${esc(i)}" aria-label="Main stage for ${esc(s.name || `stage ${i + 1}`)}"${editable ? "" : " disabled"}>
                ${mainStages.map(ms => `<option value="${esc(ms)}"${ms === s.maps_to ? " selected" : ""}>${esc(ms)}</option>`).join("")}
              </select>
            </label>
            ${editable ? `<button type="button" class="icon-btn sm bare danger" data-cs-del="${esc(i)}" aria-label="Remove ${esc(s.name || `stage ${i + 1}`)}" title="Remove stage"${stages.length <= 1 ? " disabled" : ""}>${icon("trash")}</button>` : ""}
          </li>`).join("")}
        </ul>
        <p class="small muted cs-note">Removing a stage never deletes pursuits; they fall back to the first remaining stage with the same main stage (or Unmapped).</p>
        ${editable ? `<div class="actions cs-actions"><button type="button" class="btn" data-cs-save>${icon("check")}Save stages</button></div>` : ""}
      </section>`;

      if (!editable) return;

      const listEl = panel.querySelector("#cs-stage-list");
      const syncFromInputs = () => {
        Array.from(listEl.querySelectorAll(".cs-stage-row")).forEach(row => {
          const i = Number(row.dataset.stageIdx);
          const nameIn = row.querySelector("[data-cs-name]");
          const mapsSel = row.querySelector("[data-cs-maps]");
          if (stages[i]) {
            if (nameIn) stages[i].name = nameIn.value;
            if (mapsSel) stages[i].maps_to = mapsSel.value;
          }
        });
      };

      if (listEl && A.layoutDnd && A.layoutDnd.makeSortable) {
        A.layoutDnd.makeSortable(listEl, {
          itemSelector: ".cs-stage-row",
          getId: li => li.dataset.stageIdx,
          getLabel: li => {
            const inp = li.querySelector(".cs-name");
            return (inp && inp.value.trim()) || "Stage";
          },
          onReorder: order => {
            syncFromInputs();
            stages = order.map(idx => stages[Number(idx)]).filter(Boolean);
            draw();
          }
        });
      }

      const addBtn = panel.querySelector("[data-cs-add]");
      if (addBtn) addBtn.addEventListener("click", () => {
        syncFromInputs();
        stages.push({ id: null, name: "", maps_to: mainStages[0] || "Identified", color: "" });
        draw();
        const inputs = panel.querySelectorAll(".cs-name");
        if (inputs.length) inputs[inputs.length - 1].focus();
      });

      if (listEl) listEl.addEventListener("click", e => {
        const mv = e.target.closest("[data-cs-move]");
        if (mv) {
          syncFromInputs();
          const idx = Number(mv.dataset.csMove);
          const dir = Number(mv.dataset.dir);
          const to = idx + dir;
          if (to >= 0 && to < stages.length) {
            const [item] = stages.splice(idx, 1);
            stages.splice(to, 0, item);
            draw();
            if (A.announce) A.announce(`Moved ${item.name || "stage"} to position ${to + 1} of ${stages.length}`);
          }
          return;
        }
        const del = e.target.closest("[data-cs-del]");
        if (del && stages.length > 1) {
          syncFromInputs();
          const idx = Number(del.dataset.csDel);
          const name = (stages[idx] && String(stages[idx].name || "").trim()) || `stage ${idx + 1}`;
          // G11: removing a stage now asks first; Cancel leaves it in place. Nothing is saved until Save stages.
          A.confirm({
            title: "Remove this stage?", confirmLabel: "Remove stage",
            message: `Remove <strong>${esc(name)}</strong>? Pursuits in it are never deleted; they move to the first remaining stage with the same main stage (or Unmapped) when you save.`,
            onConfirm: () => {
              if (!stages[idx]) return;
              stages.splice(idx, 1);
              draw();
              if (A.announce) A.announce(`Removed ${name}. Press Save stages to keep the change.`);
            }
          });
        }
      });

      const saveBtn = panel.querySelector("[data-cs-save]");
      if (saveBtn) saveBtn.addEventListener("click", async () => {
        syncFromInputs();
        const cleaned = stages.map(s => ({
          ...(s.id != null ? { id: s.id } : {}),
          name: String(s.name || "").trim(),
          maps_to: s.maps_to
        }));
        if (cleaned.some(s => !s.name)) {
          if (A.toast) A.toast("Every stage needs a name.");
          return;
        }
        try {
          await A.api("PUT", `/api/clients/${encodeURIComponent(client.id)}/stages`, { stages: cleaned });
          await A.refresh();
          if (A.toast) A.toast("Client stages saved");
          if (A.announce) A.announce("Client stages saved");
          if (onSaved) onSaved();
        } catch (err) {
          if (A.toast) A.toast(err.message || "Could not save stages.");
        }
      });
    };

    draw();
  }

  // ---------- View 3: All clients report (#/clients/report) ----------

  async function renderClientsReport(el) {
    el.innerHTML = `<div class="page-head cr-report-head"><div>
        <a class="rec-back no-print" href="#/clients">${icon("back")}Clients</a>
        <h1>All clients report</h1>
        <p>Pursuits grouped by client with subtotals, stage summary matrix, and grand totals.</p>
      </div>
      <div class="actions no-print">
        ${organizeAiButtonHtml()}
        <button type="button" class="btn ghost" data-cr-cols-toggle aria-expanded="false" aria-controls="cr-col-panel">${icon("sliders")}Columns</button>
        <button type="button" class="btn ghost" data-cr-print>${icon("print")}Print</button>
        ${A.can("export") ? `<a class="btn ghost" href="/api/clients/report.csv" download>${icon("download")}Download CSV</a>
        <a class="btn ghost" href="/api/clients/report.xlsx" download>${icon("download")}Download Excel</a>` : ""}
      </div></div>
      <div id="cr-ai-host" class="cr-ai-host no-print" hidden></div>
      <div id="cr-col-panel" class="card cr-col-panel no-print" hidden></div>
      <div id="cr-body"><div class="card"><p class="muted small">Loading report…</p></div></div>`;

    const printBtn = el.querySelector("[data-cr-print]");
    if (printBtn) printBtn.addEventListener("click", () => { if (window.print) window.print(); });

    let report, savedLayout;
    try {
      [report, savedLayout] = await Promise.all([
        A.api("GET", "/api/clients/report"),
        A.api("GET", "/api/layouts/client-report").catch(() => null)
      ]);
    } catch (err) {
      const body = el.querySelector("#cr-body");
      if (body) body.innerHTML = ui.errorCard ? ui.errorCard(err.message) : `<p class="err-text">${esc(err.message)}</p>`;
      return;
    }
    if (!el.isConnected) return;

    const baseCols = Array.isArray(report.columns) ? report.columns : [];
    const applyOrder = (A.layoutDnd && A.layoutDnd.applyOrder) || (arr => arr.slice());
    let colOrder = (savedLayout && savedLayout.layout && Array.isArray(savedLayout.layout.order))
      ? savedLayout.layout.order.slice()
      : baseCols.map(c => c.key);
    let hiddenSet = new Set((savedLayout && savedLayout.layout && Array.isArray(savedLayout.layout.hidden)) ? savedLayout.layout.hidden : []);
    let aiResult = null;
    let aiViewApplied = false;
    const originalGroups = (report.groups || []).map(g => ({
      clientId: g.clientId,
      clientName: g.clientName,
      rows: (g.rows || []).slice(),
      subtotal: g.subtotal
    }));
    const titleById = new Map();
    for (const g of originalGroups) for (const r of g.rows) titleById.set(String(r.pursuitId), r.title || "");

    let saveTimer = null;
    const persistCols = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        A.api("PUT", "/api/layouts/client-report", {
          layout: { order: colOrder, hidden: Array.from(hiddenSet) }
        }).catch(() => {});
      }, 350);
    };

    const orderedCols = () => applyOrder(baseCols, colOrder, c => c.key);

    const colPanel = el.querySelector("#cr-col-panel");
    const colToggle = el.querySelector("[data-cr-cols-toggle]");
    if (colToggle && colPanel) {
      colToggle.addEventListener("click", () => {
        const open = colPanel.hidden;
        colPanel.hidden = !open;
        colToggle.setAttribute("aria-expanded", String(open));
      });
    }

    const DATE_COLS = new Set(["due"]);

    const fmtCell = (row, key) => {
      const v = row[key];
      if (key === "title") return `<a class="rec-link" href="#/pursuit/${esc(encodeURIComponent(row.pursuitId))}">${esc(v)}</a>`;
      if (key === "stage") return A.ui.stageTag(v);
      if (key === "tcv" || key === "targetDollars") return esc(A.fmtMoney(v || 0));
      if (key === "targetPct") return v ? esc(`${v}%`) : "";
      if (DATE_COLS.has(key)) return v && A.isISO(v) ? esc(A.fmtDate(v)) : esc(v || "");
      if (key === "updatedAt") return v ? esc(String(v).slice(0, 10)) : "";
      return esc(v == null ? "" : v);
    };
    const isNumCol = key => key === "tcv" || key === "targetDollars" || key === "targetPct";
    const colCls = key => {
      if (key === "title") return "cr-col-title";
      if (isNumCol(key)) return "num";
      return "";
    };

    const drawAiHost = () => {
      const host = el.querySelector("#cr-ai-host");
      if (!host) return;
      if (!aiResult) { host.hidden = true; host.innerHTML = ""; return; }
      host.hidden = false;
      host.innerHTML = (aiViewApplied
        ? `<div class="cr-ai-toolbar"><button type="button" class="chip link-btn" data-cr-ai-reset>${icon("reset")}Reset view</button></div>`
        : "") + renderOrganizeResultHtml(aiResult, titleById);
    };

    const applyAiGroupsToReport = () => {
      if (!aiResult || !Array.isArray(aiResult.groups)) return;
      const byId = new Map();
      for (const g of originalGroups) for (const r of g.rows) byId.set(String(r.pursuitId), r);
      const used = new Set();
      const groups = [];
      for (const ag of aiResult.groups) {
        const rows = [];
        for (const id of ag.pursuitIds || []) {
          const key = String(id);
          if (used.has(key) || !byId.has(key)) continue;
          used.add(key);
          rows.push(byId.get(key));
        }
        let tcv = 0, targetDollars = 0;
        for (const r of rows) { tcv += Number(r.tcv) || 0; targetDollars += Number(r.targetDollars) || 0; }
        groups.push({
          clientId: null,
          clientName: ag.title || "Group",
          rows,
          subtotal: { count: rows.length, tcv: Math.round(tcv * 100) / 100, targetDollars: Math.round(targetDollars * 100) / 100 }
        });
      }
      const leftover = [];
      for (const g of originalGroups) for (const r of g.rows) if (!used.has(String(r.pursuitId))) leftover.push(r);
      if (leftover.length) {
        let tcv = 0, targetDollars = 0;
        for (const r of leftover) { tcv += Number(r.tcv) || 0; targetDollars += Number(r.targetDollars) || 0; }
        groups.push({
          clientId: null,
          clientName: "Other",
          rows: leftover,
          subtotal: { count: leftover.length, tcv: Math.round(tcv * 100) / 100, targetDollars: Math.round(targetDollars * 100) / 100 }
        });
      }
      report.groups = groups;
      aiViewApplied = true;
    };

    const resetAiView = () => {
      report.groups = originalGroups.map(g => ({
        clientId: g.clientId,
        clientName: g.clientName,
        rows: g.rows.slice(),
        subtotal: g.subtotal
      }));
      aiViewApplied = false;
    };

    const orgBtn = el.querySelector("[data-cr-organize]");
    if (orgBtn && !orgBtn.disabled) {
      orgBtn.addEventListener("click", () => openOrganizeDialog("all", result => {
        aiResult = result;
        aiViewApplied = false;
        drawAiHost();
        if (A.announce) A.announce("AI organization ready");
      }));
    }

    const aiHost = el.querySelector("#cr-ai-host");
    if (aiHost) {
      aiHost.addEventListener("click", e => {
        if (e.target.closest("[data-cr-ai-dismiss]")) {
          aiResult = null;
          if (aiViewApplied) { resetAiView(); drawReport(); }
          drawAiHost();
          return;
        }
        if (e.target.closest("[data-cr-ai-apply]")) {
          applyAiGroupsToReport();
          drawAiHost();
          drawReport();
          if (A.toast) A.toast("Applied AI grouping to this view");
          if (A.announce) A.announce("Applied AI grouping");
          return;
        }
        if (e.target.closest("[data-cr-ai-reset]")) {
          resetAiView();
          drawAiHost();
          drawReport();
          if (A.announce) A.announce("Report view reset");
        }
      });
    }

    const drawColPanel = () => {
      if (!colPanel) return;
      const cols = orderedCols();
      const visibleCount = cols.filter(c => !hiddenSet.has(c.key)).length;
      const grip = (A.layoutDnd && A.layoutDnd.GRIP_SVG) || "";
      colPanel.innerHTML = `<div class="cr-col-head">
          <strong>Show and reorder columns</strong>
          <button type="button" class="btn ghost sm" data-cr-col-reset>${icon("reset")}Reset columns</button>
        </div>
        <ul class="cr-col-list" id="cr-col-list">${cols.map((c, i) => {
          const shown = !hiddenSet.has(c.key);
          return `<li class="cr-col-item dnd-item" data-col-key="${esc(c.key)}" draggable="true">
            <button type="button" class="dnd-handle dnd-handle-row" aria-label="Reorder column ${esc(c.label)} (use arrow keys or drag)">${grip}</button>
            <label class="cr-col-chk"><input type="checkbox" data-cr-vis="${esc(c.key)}"${shown ? " checked" : ""}${shown && visibleCount <= 1 ? " disabled" : ""}><span>${esc(c.label)}</span></label>
            <span class="cs-order-btns">
              <button type="button" class="icon-btn sm bare" data-cr-mv="${esc(i)}" data-dir="-1" aria-label="Move ${esc(c.label)} left"${i === 0 ? " disabled" : ""}>${icon("arrowUp")}</button>
              <button type="button" class="icon-btn sm bare" data-cr-mv="${esc(i)}" data-dir="1" aria-label="Move ${esc(c.label)} right"${i === cols.length - 1 ? " disabled" : ""}>${icon("arrowDown")}</button>
            </span>
          </li>`;
        }).join("")}</ul>`;

      const listEl = colPanel.querySelector("#cr-col-list");
      if (listEl && A.layoutDnd && A.layoutDnd.makeSortable) {
        A.layoutDnd.makeSortable(listEl, {
          itemSelector: ".cr-col-item",
          getId: li => li.dataset.colKey,
          getLabel: li => (li.querySelector("span") && li.querySelector("span").textContent) || "Column",
          onReorder: order => {
            colOrder = order;
            persistCols();
            drawColPanel();
            drawReport();
          }
        });
      }

      colPanel.querySelector("[data-cr-col-reset]").addEventListener("click", () => {
        colOrder = baseCols.map(c => c.key);
        hiddenSet = new Set();
        persistCols();
        drawColPanel();
        drawReport();
      });

      listEl.addEventListener("change", e => {
        const chk = e.target.closest("[data-cr-vis]");
        if (!chk) return;
        const k = chk.dataset.crVis;
        if (chk.checked) hiddenSet.delete(k);
        else hiddenSet.add(k);
        persistCols();
        drawColPanel();
        drawReport();
      });

      listEl.addEventListener("click", e => {
        const mv = e.target.closest("[data-cr-mv]");
        if (!mv) return;
        const idx = Number(mv.dataset.crMv);
        const dir = Number(mv.dataset.dir);
        const colsNow = orderedCols().map(c => c.key);
        const to = idx + dir;
        if (to < 0 || to >= colsNow.length) return;
        const [moved] = colsNow.splice(idx, 1);
        colsNow.splice(to, 0, moved);
        colOrder = colsNow;
        persistCols();
        drawColPanel();
        drawReport();
      });
    };

    const drawReport = () => {
      const body = el.querySelector("#cr-body");
      if (!body) return;
      const cols = orderedCols().filter(c => !hiddenSet.has(c.key));
      const groups = report.groups || [];
      const matrix = report.stageMatrix || { stages: [], rows: [] };
      const grand = report.grandTotal || { count: 0, tcv: 0, targetDollars: 0 };

      const stageTotals = matrix.stages.map(s => matrix.rows.reduce((acc, r) => acc + (r.counts[s] || 0), 0));

      const matrixHtml = aiViewApplied ? "" : `<section class="card cr-matrix-card" aria-labelledby="cr-mat-h">
        <header class="card-head"><h2 class="card-title" id="cr-mat-h">Summary by client and stage</h2></header>
        <div class="table-wrap cr-scroll"><table class="cr-table cr-matrix-table">
          <thead><tr>
            <th scope="col">Client</th>
            <th scope="col" class="num">Count</th>
            <th scope="col" class="num">${esc(A.valueLabel())}</th>
            <th scope="col" class="num">Target $</th>
            ${matrix.stages.map(s => `<th scope="col" class="num">${esc(s)}</th>`).join("")}
          </tr></thead>
          <tbody>${(originalGroups).map((g, i) => {
            const m = matrix.rows[i] || { counts: {}, total: 0 };
            return `<tr>
              <th scope="row">${g.clientId != null ? `<a class="rec-link" href="#/clients/${esc(g.clientId)}">${esc(g.clientName)}</a>` : esc(g.clientName)}</th>
              <td class="num">${esc(A.fmtNum(g.subtotal.count))}</td>
              <td class="num">${esc(A.fmtMoney(g.subtotal.tcv))}</td>
              <td class="num">${esc(A.fmtMoney(g.subtotal.targetDollars))}</td>
              ${matrix.stages.map(s => `<td class="num">${esc(A.fmtNum(m.counts[s] || 0))}</td>`).join("")}
            </tr>`;
          }).join("")}</tbody>
          <tfoot><tr class="cr-grand-total">
            <th scope="row">Grand Total</th>
            <td class="num">${esc(A.fmtNum(grand.count))}</td>
            <td class="num">${esc(A.fmtMoney(grand.tcv))}</td>
            <td class="num">${esc(A.fmtMoney(grand.targetDollars))}</td>
            ${stageTotals.map(n => `<td class="num">${esc(A.fmtNum(n))}</td>`).join("")}
          </tr></tfoot>
        </table></div>
      </section>`;

      const subtotalCells = (label, sub) => cols.map((c, idx) => {
        if (idx === 0) return `<th scope="row">${esc(label)}</th>`;
        if (c.key === "tcv") return `<td class="num">${esc(A.fmtMoney(sub.tcv))}</td>`;
        if (c.key === "targetDollars") return `<td class="num">${esc(A.fmtMoney(sub.targetDollars))}</td>`;
        return `<td></td>`;
      }).join("");

      const detailRows = groups.map(g => {
        const headLabel = g.clientId != null
          ? `<a class="rec-link" href="#/clients/${esc(g.clientId)}">${esc(g.clientName)}</a>`
          : esc(g.clientName);
        const groupHead = `<tr class="cr-group-head"><th scope="colgroup" colspan="${esc(cols.length)}">${headLabel} <span class="muted small">(${esc(A.plural(g.subtotal.count, "pursuit"))})</span></th></tr>`;
        const dataRows = g.rows.length
          ? g.rows.map(r => `<tr>${cols.map(c => { const cls = colCls(c.key); return `<td${cls ? ` class="${esc(cls)}"` : ""}>${fmtCell(r, c.key)}</td>`; }).join("")}</tr>`).join("")
          : `<tr><td colspan="${esc(cols.length)}" class="muted small">No pursuits assigned.</td></tr>`;
        const subRow = `<tr class="cr-subtotal">${subtotalCells(`Subtotal — ${g.clientName} (${A.fmtNum(g.subtotal.count)})`, g.subtotal)}</tr>`;
        return groupHead + dataRows + subRow;
      }).join("");

      const detailHtml = `<section class="card cr-detail-card" aria-labelledby="cr-det-h">
        <header class="card-head"><h2 class="card-title" id="cr-det-h">${aiViewApplied ? "Pursuits (AI grouping)" : "Pursuits by client"}</h2></header>
        <div class="table-wrap cr-scroll"><table class="cr-table cr-detail-table">
          <thead><tr>${cols.map(c => { const cls = colCls(c.key); return `<th scope="col"${cls ? ` class="${esc(cls)}"` : ""}>${esc(c.label)}</th>`; }).join("")}</tr></thead>
          <tbody>${detailRows || `<tr><td colspan="${esc(cols.length)}" class="muted small">No data yet.</td></tr>`}</tbody>
          <tfoot><tr class="cr-grand-total">${subtotalCells(`Grand Total (${A.fmtNum(grand.count)})`, grand)}</tr></tfoot>
        </table></div>
      </section>`;

      body.innerHTML = matrixHtml + detailHtml;
    };

    drawColPanel();
    drawReport();
  }

  // ---------- View registration ----------

  A.views.clients = {
    title: "Clients",
    render(el) {
      if (!clientsOn()) {
        el.innerHTML = `<div class="card">${ui.empty("partners", "Clients view is not enabled", "Ask your administrator to enable the Clients feature.", `<a class="btn ghost" href="#/dashboard">Back to Dashboard</a>`)}</div>`;
        return;
      }
      const sub = subPath();
      if (sub === "report") return renderClientsReport(el);
      if (/^\d+$/.test(sub)) return renderClientHome(el, Number(sub));
      return renderClientsList(el);
    }
  };

  A.clients = {
    fetchMainBoardOrder,
    sortMainColumn,
    renderSwimlanes,
    bindMainBoardDnD,
    pursuitClientControl,
    bindPursuitClientControl,
    miniStageBar
  };
})();
