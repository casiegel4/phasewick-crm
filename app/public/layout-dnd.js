// Draggable dashboard & Respond-next reordering (native HTML5 DnD + pointer fallback + keyboard).
// Active only when bootstrap clientsEnabled is true. Loaded after client.js and respond.js.
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const esc = A.esc;

  // ---------- pure ordering helpers ----------

  /**
   * Applies a saved id order to `items` while preserving the default slot of any item
   * not present in `savedOrder`, and ignoring any unknown/missing ids in `savedOrder`.
   */
  function applyOrder(items, savedOrder, getId) {
    if (!Array.isArray(items) || !items.length) return [];
    if (!Array.isArray(savedOrder) || !savedOrder.length) return items.slice();
    const byId = Object.create(null);
    const idOf = items.map(it => String(getId(it)));
    for (let i = 0; i < items.length; i++) byId[idOf[i]] = items[i];

    const seen = Object.create(null);
    const validOrder = [];
    for (let i = 0; i < savedOrder.length; i++) {
      const id = String(savedOrder[i] || "");
      if (id && Object.prototype.hasOwnProperty.call(byId, id) && !seen[id]) {
        seen[id] = true;
        validOrder.push(id);
      }
    }
    if (!validOrder.length) return items.slice();

    // Items in savedOrder occupy the same set of indices they originally held, in savedOrder sequence.
    // Items NOT in savedOrder remain at their exact default index.
    const out = items.slice();
    let k = 0;
    for (let i = 0; i < items.length; i++) {
      if (seen[idOf[i]]) {
        out[i] = byId[validOrder[k++]];
      }
    }
    return out;
  }

  function reorderArray(arr, fromIdx, toIdx) {
    const out = arr.slice();
    if (fromIdx < 0 || fromIdx >= out.length || toIdx < 0 || toIdx >= out.length || fromIdx === toIdx) return out;
    const [moved] = out.splice(fromIdx, 1);
    out.splice(toIdx, 0, moved);
    return out;
  }

  function debounce(fn, ms) {
    let t = null;
    const wrapped = (...args) => {
      if (t) clearTimeout(t);
      t = setTimeout(() => { t = null; fn(...args); }, ms);
    };
    wrapped.cancel = () => { if (t) { clearTimeout(t); t = null; } };
    return wrapped;
  }

  // ---------- grip SVG icon (inline, no external assets) ----------
  const GRIP_SVG = '<svg class="i dnd-grip-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none"/></svg>';

  // ---------- generic sortable (HTML5 DnD + touch pointer fallback + keyboard) ----------

  /**
   * Wires drag-and-drop, touch pointer fallback, and keyboard Arrow/Alt+Arrow reordering on a container.
   * opts: { itemSelector, handleSelector, getId, getLabel, onReorder, horizontal?, canDrag? }
   */
  function makeSortable(container, opts) {
    if (!container) return;
    const itemSel = opts.itemSelector;
    const handleSel = opts.handleSelector || ".dnd-handle";
    const getId = opts.getId || (el => el.dataset.layoutId || el.dataset.id || "");
    const getLabel = opts.getLabel || (el => el.dataset.layoutLabel || getId(el) || "Item");
    const canDrag = opts.canDrag || (() => true);
    const itemsOf = () => Array.from(container.children).filter(c => c.matches && c.matches(itemSel));

    let dragEl = null;

    const commitMove = (el, toIdx, announceMove, refocusHandle) => {
      const list = itemsOf();
      const fromIdx = list.indexOf(el);
      if (fromIdx < 0 || toIdx < 0 || toIdx >= list.length || fromIdx === toIdx) return false;
      const target = list[toIdx];
      if (fromIdx < toIdx) {
        container.insertBefore(el, target.nextSibling);
      } else {
        container.insertBefore(el, target);
      }
      if (refocusHandle) {
        const h = el.querySelector(handleSel);
        if (h && h.focus) h.focus();
      }
      const nextList = itemsOf();
      const pos = nextList.indexOf(el) + 1;
      if (announceMove && A.announce) {
        A.announce(`Moved ${getLabel(el)} to position ${pos} of ${nextList.length}`);
      }
      if (opts.onReorder) opts.onReorder(nextList.map(getId));
      return true;
    };

    // Keyboard reordering on drag handles (Arrow keys & Alt+Arrow, Alt+Home/End)
    container.addEventListener("keydown", e => {
      const handle = e.target && e.target.closest ? e.target.closest(handleSel) : null;
      if (!handle || !container.contains(handle)) return;
      const item = handle.closest(itemSel);
      if (!item || item.parentNode !== container) return;
      const list = itemsOf();
      const idx = list.indexOf(item);
      if (idx < 0) return;

      let toIdx = -1;
      if (e.key === "ArrowUp" || e.key === "ArrowLeft") toIdx = idx - 1;
      else if (e.key === "ArrowDown" || e.key === "ArrowRight") toIdx = idx + 1;
      else if (e.altKey && e.key === "Home") toIdx = 0;
      else if (e.altKey && e.key === "End") toIdx = list.length - 1;
      else return;

      e.preventDefault();
      e.stopPropagation();
      if (toIdx < 0 || toIdx >= list.length) {
        if (A.announce) A.announce(`${getLabel(item)} is already at the ${toIdx < 0 ? "start" : "end"}`);
        return;
      }
      commitMove(item, toIdx, true, true);
    });

    // Prevent handle clicks from triggering parent card/link navigation
    container.addEventListener("click", e => {
      const handle = e.target && e.target.closest ? e.target.closest(handleSel) : null;
      if (handle && container.contains(handle)) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    // HTML5 Drag and Drop
    container.addEventListener("dragstart", e => {
      if (!canDrag()) { e.preventDefault(); return; }
      const item = e.target && e.target.closest ? e.target.closest(itemSel) : null;
      if (!item || item.parentNode !== container) return;
      dragEl = item;
      item.classList.add("dnd-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", getId(item));
      }
    });

    container.addEventListener("dragover", e => {
      if (!dragEl || dragEl.parentNode !== container) return;
      const target = e.target && e.target.closest ? e.target.closest(itemSel) : null;
      if (!target || target.parentNode !== container || target === dragEl) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      itemsOf().forEach(x => x.classList.toggle("dnd-over", x === target));
    });

    container.addEventListener("dragleave", e => {
      const target = e.target && e.target.closest ? e.target.closest(itemSel) : null;
      if (target && !target.contains(e.relatedTarget)) target.classList.remove("dnd-over");
    });

    container.addEventListener("drop", e => {
      if (!dragEl || dragEl.parentNode !== container) return;
      e.preventDefault();
      const target = e.target && e.target.closest ? e.target.closest(itemSel) : null;
      itemsOf().forEach(x => x.classList.remove("dnd-over"));
      if (target && target.parentNode === container && target !== dragEl) {
        const list = itemsOf();
        const toIdx = list.indexOf(target);
        if (toIdx >= 0) commitMove(dragEl, toIdx, true, false);
      }
    });

    container.addEventListener("dragend", () => {
      if (dragEl) dragEl.classList.remove("dnd-dragging");
      dragEl = null;
      itemsOf().forEach(x => x.classList.remove("dnd-over"));
    });

    // Pointer fallback for touch / pen devices where HTML5 drag may not fire
    container.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" || !canDrag()) return;
      const handle = e.target && e.target.closest ? e.target.closest(handleSel) : null;
      if (!handle || !container.contains(handle)) return;
      const item = handle.closest(itemSel);
      if (!item || item.parentNode !== container) return;
      e.preventDefault();
      let overEl = null;
      item.classList.add("dnd-dragging");
      if (handle.setPointerCapture) {
        try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      const onMove = ev => {
        if (!document.elementFromPoint) return;
        const hit = document.elementFromPoint(ev.clientX, ev.clientY);
        const target = hit && hit.closest ? hit.closest(itemSel) : null;
        overEl = target && target.parentNode === container && target !== item ? target : null;
        itemsOf().forEach(x => x.classList.toggle("dnd-over", x === overEl));
      };
      const onUp = () => {
        item.classList.remove("dnd-dragging");
        itemsOf().forEach(x => x.classList.remove("dnd-over"));
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        if (overEl) {
          const list = itemsOf();
          const toIdx = list.indexOf(overEl);
          if (toIdx >= 0) commitMove(item, toIdx, true, false);
        }
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  }

  // ---------- Dashboard layout integration ----------

  const KPI_IDS = ["kpi:open", "kpi:due30", "kpi:respond", "kpi:followups", "kpi:winrate"];

  function cardIdFor(wrapper, index) {
    const sec = wrapper.querySelector("section.card");
    if (sec) {
      if (sec.id) return `card:${sec.id}`;
      const lbl = sec.getAttribute("aria-labelledby");
      if (lbl) return `card:${lbl}`;
    }
    return `card:slot-${index}`;
  }

  function cardLabelFor(wrapper) {
    const h = wrapper.querySelector("h2, .card-title");
    return h ? (h.textContent || "").trim().replace(/\s+/g, " ") : "Dashboard card";
  }

  function kpiLabelFor(tile) {
    const l = tile.querySelector(".label");
    return l ? (l.textContent || "").trim().replace(/\s+/g, " ") : "KPI tile";
  }

  function createHandle(label, kind) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dnd-handle dnd-handle-${kind}`;
    btn.setAttribute("aria-label", `Reorder ${label} (use arrow keys or drag)`);
    btn.title = "Drag or use arrow keys to reorder";
    btn.setAttribute("data-stop-card", "1");
    btn.innerHTML = GRIP_SVG;
    return btn;
  }

  function applyDomOrder(container, selector, savedOrder, getId) {
    if (!container) return;
    const kids = Array.from(container.children).filter(c => c.matches && c.matches(selector));
    if (!kids.length) return;
    const ordered = applyOrder(kids, savedOrder, getId);
    for (const node of ordered) container.appendChild(node);
  }

  function attachDashboardLayout(el) {
    if (!A.db || !A.db.clientsEnabled || !el) return;
    const headActions = el.querySelector(".page-head .actions");
    const kpiStrip = el.querySelector(".kpi-strip");
    const dashGrid = el.querySelector(".dash-grid");
    if (!headActions || !kpiStrip || !dashGrid) return;

    // 1. Tag KPI tiles and remember default order
    const kpiTiles = Array.from(kpiStrip.children).filter(c => c.classList && c.classList.contains("tile"));
    const defaultKpiOrder = [];
    kpiTiles.forEach((tile, i) => {
      const id = KPI_IDS[i] || `kpi:${i}`;
      const label = kpiLabelFor(tile);
      tile.dataset.layoutId = id;
      tile.dataset.layoutLabel = label;
      tile.classList.add("dnd-item");
      defaultKpiOrder.push(id);
      if (!tile.querySelector(".dnd-handle")) {
        tile.insertBefore(createHandle(label, "tile"), tile.firstChild);
      }
    });

    // 2. Tag dashboard cards and remember default order
    const cards = Array.from(dashGrid.children).filter(c => c.classList && c.classList.contains("dash-a"));
    const defaultCardOrder = [];
    cards.forEach((wrap, i) => {
      const id = cardIdFor(wrap, i);
      const label = cardLabelFor(wrap);
      wrap.dataset.layoutId = id;
      wrap.dataset.layoutLabel = label;
      wrap.classList.add("dnd-item");
      defaultCardOrder.push(id);
      const cardHead = wrap.querySelector(".card-head");
      if (cardHead && !cardHead.querySelector(".dnd-handle")) {
        cardHead.insertBefore(createHandle(label, "card"), cardHead.firstChild);
      }
    });

    // 3. Tag Respond-next list items and remember default order
    const rbList = el.querySelector("ol.rb-next");
    const defaultRespondOrder = [];
    if (rbList) {
      const rbItems = Array.from(rbList.children).filter(c => c.classList && c.classList.contains("rb-mini"));
      rbItems.forEach((li, i) => {
        const btn = li.querySelector("[data-id]");
        const id = (btn && btn.dataset.id) || `rb:${i}`;
        const label = (btn && btn.textContent ? btn.textContent.replace(/, open draft reply$/i, "").trim() : `Response item ${i + 1}`);
        li.dataset.respondId = id;
        li.dataset.layoutLabel = label;
        li.classList.add("dnd-item");
        defaultRespondOrder.push(id);
        const head = li.querySelector(".rb-head");
        if (head && !head.querySelector(".dnd-handle")) {
          head.insertBefore(createHandle(label, "mini"), head.firstChild);
        }
      });
    }

    // 4. FOR-28 D2: "Customize layout" lives in a … menu so the greeting row stays uncrowded.
    // LEGACY_FEATURES=dash-customize: show the button inline (no … menu), matching #49.
    let customizing = false;
    let currentLayoutRow = null;
    const legacyDash = !!(A.legacy && A.legacy("dash-customize"));
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "btn ghost";
    toggleBtn.setAttribute("data-dash-customize", "1");
    toggleBtn.setAttribute("aria-pressed", "false");
    if (!legacyDash) { toggleBtn.hidden = true; toggleBtn.tabIndex = -1; }
    toggleBtn.innerHTML = `${A.icon ? A.icon("sliders") : ""}Customize layout`;
    headActions.insertBefore(toggleBtn, headActions.firstChild);
    if (!legacyDash) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "btn ghost";
      moreBtn.setAttribute("data-dash-more", "1");
      moreBtn.setAttribute("aria-haspopup", "menu");
      moreBtn.setAttribute("aria-expanded", "false");
      moreBtn.setAttribute("aria-label", "More dashboard actions");
      moreBtn.innerHTML = `${A.icon ? A.icon("more") : "…"}<span class="sr-only">More</span>`;
      headActions.insertBefore(moreBtn, toggleBtn);
      moreBtn.addEventListener("click", e => {
        e.preventDefault();
        if (!A.ui || !A.ui.menu) { toggleBtn.click(); return; }
        A.ui.menu(moreBtn, [{
          label: customizing ? "Done customizing" : "Customize layout",
          icon: "sliders",
          onSelect: () => toggleBtn.click()
        }]);
      });
    }

    const bar = document.createElement("div");
    bar.className = "dash-layout-bar card";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Dashboard layout controls");
    bar.hidden = true;
    bar.innerHTML = `
      <div class="dash-lb-row">
        <span class="small muted dash-lb-hint">Drag handles or focus a handle and press Arrow keys to reorder tiles, cards, and Respond-next items.</span>
        <div class="dash-lb-controls">
          <button type="button" class="btn ghost sm" data-dash-reset>${A.icon ? A.icon("reset") : ""}Reset to default</button>
          <label class="dash-share-toggle">
            <input type="checkbox" data-dash-share>
            <span>Share my layout</span>
          </label>
          <input type="text" class="dash-name-in" data-dash-name maxlength="120" placeholder="Layout name" aria-label="Shared layout name">
          <div class="dash-shared-wrap">
            <label for="dash-shared-pick" class="sr-only">Use a shared layout</label>
            <select id="dash-shared-pick" class="ui-select sm" data-dash-shared aria-label="Use a shared layout">
              <option value="">Use a shared layout…</option>
            </select>
          </div>
        </div>
      </div>`;
    const pageHead = el.querySelector(".page-head");
    if (pageHead && pageHead.parentNode) {
      pageHead.parentNode.insertBefore(bar, pageHead.nextSibling);
    }

    const shareCheck = bar.querySelector("[data-dash-share]");
    const nameInput = bar.querySelector("[data-dash-name]");
    const sharedSelect = bar.querySelector("[data-dash-shared]");
    const resetBtn = bar.querySelector("[data-dash-reset]");

    const currentDashboardOrder = () => {
      const kOrder = Array.from(kpiStrip.children).filter(c => c.dataset && c.dataset.layoutId).map(c => c.dataset.layoutId);
      const cOrder = Array.from(dashGrid.children).filter(c => c.dataset && c.dataset.layoutId).map(c => c.dataset.layoutId);
      return kOrder.concat(cOrder);
    };

    const saveDashboard = debounce(async () => {
      if (!el.isConnected) return;
      try {
        currentLayoutRow = await A.api("PUT", "/api/layouts/dashboard", {
          layout: { order: currentDashboardOrder() },
          name: nameInput ? nameInput.value.trim() : ""
        });
      } catch (err) {
        if (A.toast) A.toast(err.message || "Could not save dashboard layout.");
      }
    }, 400);

    const saveRespond = debounce(async order => {
      if (!el.isConnected) return;
      try {
        await A.api("PUT", "/api/layouts/respond", { layout: { order } });
      } catch (err) {
        if (A.toast) A.toast(err.message || "Could not save Respond-next order.");
      }
    }, 400);

    const setCustomizing = on => {
      customizing = !!on;
      el.classList.toggle("is-customizing", customizing);
      bar.hidden = !customizing;
      toggleBtn.setAttribute("aria-pressed", String(customizing));
      el.querySelectorAll(".dnd-item").forEach(item => {
        if (customizing) item.setAttribute("draggable", "true");
        else item.removeAttribute("draggable");
      });
    };

    toggleBtn.addEventListener("click", () => {
      setCustomizing(!customizing);
      if (customizing) loadSharedList();
    });

    // Wire sortables
    makeSortable(kpiStrip, {
      itemSelector: ".tile",
      getId: n => n.dataset.layoutId,
      getLabel: n => n.dataset.layoutLabel || "KPI tile",
      canDrag: () => customizing,
      onReorder: () => saveDashboard()
    });

    makeSortable(dashGrid, {
      itemSelector: ".dash-a",
      getId: n => n.dataset.layoutId,
      getLabel: n => n.dataset.layoutLabel || "Dashboard card",
      canDrag: () => customizing,
      onReorder: () => saveDashboard()
    });

    if (rbList) {
      makeSortable(rbList, {
        itemSelector: ".rb-mini",
        getId: n => n.dataset.respondId,
        getLabel: n => n.dataset.layoutLabel || "Respond item",
        canDrag: () => customizing,
        onReorder: order => saveRespond(order)
      });
    }

    // Reset to default
    if (resetBtn) {
      resetBtn.addEventListener("click", async () => {
        saveDashboard.cancel();
        saveRespond.cancel();
        applyDomOrder(kpiStrip, ".tile", defaultKpiOrder, n => n.dataset.layoutId);
        applyDomOrder(dashGrid, ".dash-a", defaultCardOrder, n => n.dataset.layoutId);
        if (rbList) applyDomOrder(rbList, ".rb-mini", defaultRespondOrder, n => n.dataset.respondId);
        try {
          currentLayoutRow = await A.api("PUT", "/api/layouts/dashboard", { layout: { order: [] }, shared: false });
          await A.api("PUT", "/api/layouts/respond", { layout: { order: [] } });
          if (shareCheck) shareCheck.checked = false;
          if (A.toast) A.toast("Dashboard layout reset to default");
          if (A.announce) A.announce("Dashboard layout reset to default");
          loadSharedList();
        } catch (err) {
          if (A.toast) A.toast(err.message || "Could not reset layout.");
        }
      });
    }

    // Share my layout toggle
    if (shareCheck) {
      shareCheck.addEventListener("change", async () => {
        const wantShared = shareCheck.checked;
        const name = (nameInput && nameInput.value.trim()) || (A.user && A.user.name ? `${A.user.name}'s dashboard` : "My dashboard");
        try {
          if (!currentLayoutRow) {
            currentLayoutRow = await A.api("PUT", "/api/layouts/dashboard", {
              layout: { order: currentDashboardOrder() },
              name
            });
          }
          currentLayoutRow = await A.api("POST", "/api/layouts/dashboard/share", { shared: wantShared, name });
          if (nameInput && currentLayoutRow.name) nameInput.value = currentLayoutRow.name;
          const msg = wantShared ? "Layout shared with your team" : "Layout is now private";
          if (A.toast) A.toast(msg);
          if (A.announce) A.announce(msg);
          loadSharedList();
        } catch (err) {
          shareCheck.checked = !wantShared;
          if (A.toast) A.toast(err.message || "Could not update sharing.");
        }
      });
    }

    if (nameInput) {
      nameInput.addEventListener("change", () => {
        if (shareCheck && shareCheck.checked) {
          A.api("POST", "/api/layouts/dashboard/share", { shared: true, name: nameInput.value.trim() })
            .then(r => { currentLayoutRow = r; loadSharedList(); })
            .catch(() => {});
        }
      });
    }

    async function loadSharedList() {
      if (!sharedSelect) return;
      try {
        const list = await A.api("GET", "/api/layouts/dashboard/shared");
        if (!sharedSelect.isConnected) return;
        const items = Array.isArray(list) ? list : [];
        sharedSelect.innerHTML = `<option value="">${items.length ? "Use a shared layout…" : "No shared layouts yet"}</option>` +
          items.map(x => `<option value="${esc(x.id)}">${esc(x.name || "Untitled layout")} — ${esc(x.ownerName || "Team member")}</option>`).join("");
      } catch (e) { /* ignore */ }
    }

    if (sharedSelect) {
      sharedSelect.addEventListener("change", async () => {
        const id = sharedSelect.value;
        if (!id) return;
        try {
          const applied = await A.api("POST", `/api/layouts/dashboard/use/${encodeURIComponent(id)}`, {});
          currentLayoutRow = applied;
          const order = (applied && applied.layout && applied.layout.order) || [];
          applyDomOrder(kpiStrip, ".tile", order, n => n.dataset.layoutId);
          applyDomOrder(dashGrid, ".dash-a", order, n => n.dataset.layoutId);
          if (shareCheck) shareCheck.checked = !!applied.shared;
          if (nameInput) nameInput.value = applied.name || "";
          sharedSelect.value = "";
          if (A.toast) A.toast("Applied shared layout");
          if (A.announce) A.announce("Applied shared layout");
        } catch (err) {
          if (A.toast) A.toast(err.message || "Could not apply shared layout.");
        }
      });
    }

    // 5. Load saved dashboard and respond layouts on render
    Promise.all([
      A.api("GET", "/api/layouts/dashboard").catch(() => null),
      A.api("GET", "/api/layouts/respond").catch(() => null)
    ]).then(([dashLayout, respLayout]) => {
      if (!el.isConnected) return;
      if (dashLayout && dashLayout.layout) {
        currentLayoutRow = dashLayout;
        const order = dashLayout.layout.order;
        if (Array.isArray(order) && order.length) {
          applyDomOrder(kpiStrip, ".tile", order, n => n.dataset.layoutId);
          applyDomOrder(dashGrid, ".dash-a", order, n => n.dataset.layoutId);
          // UX batch 2 D1: the card fold (client.js foldDashboard) re-reads which cards now sit in the top row.
          if (typeof window.Event === "function") dashGrid.dispatchEvent(new window.Event("dash-layout-applied"));
        }
        if (shareCheck) shareCheck.checked = !!dashLayout.shared;
        if (nameInput) nameInput.value = dashLayout.name || "";
      }
      if (rbList && respLayout && respLayout.layout && Array.isArray(respLayout.layout.order) && respLayout.layout.order.length) {
        applyDomOrder(rbList, ".rb-mini", respLayout.layout.order, n => n.dataset.respondId);
      }
    });
  }

  A.layoutDnd = {
    applyOrder,
    reorderArray,
    makeSortable,
    attachDashboardLayout,
    GRIP_SVG
  };
})();
