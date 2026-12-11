// Batch 3 first-run checklist: a short, dismissible "Get started" list on the home page (Chat Home, or the Dashboard
// when Chat Home is off) for a site that has no clients and no pursuits yet. Four items, each opening the flow that
// already exists: New client, New pursuit, New follow-up, and the match-score profile (Our profile, where NAICS codes
// live; no new store). An item is checked off from bootstrap data on the next render, so saving any of those flows
// (which refreshes and re-renders) ticks it.
//   - Only items the person can do are listed (create for the three records; editProfile for NAICS; New client only when
//     clients are on). Someone who cannot create records never sees the checklist.
//   - It starts only when the person first lands on a site with no clients and no pursuits. After that it stays until
//     every listed item is done or they dismiss it, so adding the first client does not make it vanish mid-way.
//   - State is kept per user in this browser (localStorage), so there is no server write or migration.
// Loaded after client.js / followups.js / clients.js; home views call A.firstRun.mount(container, before).
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;

  const key = () => (A.user && A.user.id != null ? `bd-first-run:${A.user.id}` : "");
  const readState = () => {
    const k = key();
    if (!k) return {};
    try {
      const v = JSON.parse(localStorage.getItem(k) || "null");
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch (e) { return {}; }
  };
  const writeState = patch => {
    const k = key();
    if (!k) return;
    try { localStorage.setItem(k, JSON.stringify(Object.assign(readState(), patch, { v: 1 }))); } catch (e) { /* private mode */ }
  };

  const hasAction = id => !!(A.actions && Object.prototype.hasOwnProperty.call(A.actions, id));
  const can = cap => !!(A.can && A.can(cap));

  /** The checklist items this person can act on, each with whether it is already done. */
  function items() {
    const db = A.db || {};
    const out = [];
    if (can("create")) {
      if (db.clientsEnabled && hasAction("new-client")) {
        out.push({ key: "client", label: "Add a client", hint: "Group pursuits and files by customer.", action: "new-client", done: (db.clients || []).length > 0 });
      }
      if (hasAction("new-pursuit")) {
        out.push({ key: "pursuit", label: "Add a pursuit", hint: "An opportunity you are tracking or bidding.", action: "new-pursuit", done: (db.pursuits || []).length > 0 });
      }
      if (hasAction("fu-new")) {
        out.push({ key: "followup", label: "Add a follow-up", hint: "A call, email or task with a due date.", action: "fu-new", done: (db.followups || []).length > 0 });
      }
    }
    if (can("editProfile") && hasAction("edit-profile")) {
      const pr = db.profile || {};
      out.push({ key: "naics", label: "Set your NAICS codes", hint: "Match scores use them to rate fit.", action: "edit-profile", done: !!(pr.naics && pr.naics.length) });
    }
    return out;
  }

  const siteEmpty = () => {
    const db = A.db || {};
    return !(db.clients || []).length && !(db.pursuits || []).length;
  };

  /** Whether the checklist shows now. Starts (and remembers that it started) only on an empty site. */
  function shouldShow() {
    if (!key() || !can("create")) return false;
    const list = items();
    if (!list.length) return false;
    const st = readState();
    if (st.dismissed || st.finished) return false;
    if (list.every(i => i.done)) {
      if (st.started) writeState({ finished: Date.now() });
      return false;
    }
    if (!st.started) {
      if (!siteEmpty()) return false;
      writeState({ started: Date.now() });
    }
    return true;
  }

  function html(list) {
    const done = list.filter(i => i.done).length;
    const rows = list.map(i => i.done
      ? `<li class="fr-item is-done" data-fr="${esc(i.key)}"><span class="fr-mark" aria-hidden="true">${icon("check")}</span><span class="fr-text"><span class="fr-label"><span class="sr-only">Done: </span>${esc(i.label)}</span></span></li>`
      : `<li class="fr-item" data-fr="${esc(i.key)}"><span class="fr-mark" aria-hidden="true"></span><span class="fr-text"><button type="button" class="link-btn fr-open" data-action="${esc(i.action)}" aria-describedby="fr-hint-${esc(i.key)}">${esc(i.label)}</button><span class="fr-hint small muted" id="fr-hint-${esc(i.key)}">${esc(i.hint)}</span></span></li>`).join("");
    return `<div class="fr-head"><h2 class="fr-title" id="fr-h">Get started</h2><span class="fr-count small muted">${esc(A.fmtNum(done))} of ${esc(A.fmtNum(list.length))} done</span>
        <button type="button" class="icon-btn sm bare fr-dismiss" aria-label="Hide the Get started checklist" title="Hide">${icon("x")}</button></div>
      <ol class="fr-list">${rows}</ol>`;
  }

  /** Renders the checklist into `container` (before `before` when given). Returns the section, or null when hidden. */
  function mount(container, before) {
    if (!container || !shouldShow()) return null;
    const sec = document.createElement("section");
    sec.className = "first-run";
    sec.setAttribute("aria-labelledby", "fr-h");
    sec.innerHTML = html(items());
    const dismiss = sec.querySelector(".fr-dismiss");
    dismiss.addEventListener("click", () => {
      writeState({ dismissed: Date.now() });
      const next = sec.nextElementSibling || null;
      sec.remove();
      if (A.announce) A.announce("Get started checklist hidden.");
      const FOCUSABLE = "button, a[href], textarea, input";
      const target = next && (next.matches && next.matches(FOCUSABLE) ? next : next.querySelector ? next.querySelector(FOCUSABLE) : null);
      if (target && target.focus) target.focus();
      else { const view = document.getElementById("view"); if (view && view.focus) view.focus(); }
    });
    if (before && before.parentElement === container) container.insertBefore(sec, before);
    else container.appendChild(sec);
    return sec;
  }

  A.firstRun = { items, shouldShow, mount, storageKey: key };
})();
