// Proposal tab on pursuit record pages: the sections (RFI response, Market survey, White paper, Proposal) in a rail, the
// open section's editor, and progress, checks and company-wide templates at the side. Adding, editing, deleting and
// copying follow the pursuit's edit permission; templates need the editProfile capability. Sections are written by hand; there is no AI drafting.
// Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, $, $$, icon } = A;

  const KINDS = ["RFI response", "Market survey", "White paper", "Solution brief", "Pitch deck outline", "Proposal"];
  const STATUSES = ["Draft", "In review", "Final"];
  const STATUS_TONE = { __proto__: null, Draft: "neutral", "In review": "warn", Final: "ok" };
  const MAX_CHARS = 200000;

  let cachedTemplates = null;
  let cachedCanManageTemplates = false;

  A.proposalTabHtml = function (p) {
    const skel = A.ui && A.ui.skeleton ? A.ui.skeleton("cards", { count: 2, label: "Loading proposal workspace…" }) : '<p class="muted small">Loading proposal workspace…</p>';
    return `<div id="rec-proposal-host" data-pursuit-id="${esc(p.id)}">${skel}</div>`;
  };

  // fromTpl (optional): a proposal template whose text starts a new section, so people can write from the outline.
  function openSectionDialog(pursuitId, onSaved, fromTpl) {
    const vals = { kind: "Proposal", title: fromTpl ? fromTpl.name : "", status: "Draft", body: fromTpl ? fromTpl.body.slice(0, MAX_CHARS) : "" };
    A.formDialog({
      title: "Add proposal section",
      draftKey: `proposal-section:${pursuitId}:${fromTpl ? `tpl-${fromTpl.id}` : "new"}`,
      submitLabel: "Add section",
      values: vals,
      fields: [
        { name: "kind", label: "Section type", type: "select", required: true, options: KINDS },
        { name: "status", label: "Status", type: "select", required: true, options: STATUSES },
        { name: "title", label: "Section title", required: true, max: 200, full: true, placeholder: "e.g. Executive Summary" },
        { name: "body", label: "Content", type: "textarea", max: MAX_CHARS, full: true, rows: 10, placeholder: "Draft section text…" }
      ],
      onSubmit: async x => {
        try {
          const saved = await A.api("POST", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals`, x);
          A.ui.closeTopDialog();
          const msg = `Added "${x.title}"`;
          A.toast(msg); A.announce(msg);
          if (onSaved) onSaved(saved);
        } catch (err) {
          A.toast(A.ui.errorText ? A.ui.errorText(err) : err.message);
        }
        return false;
      }
    });
  }

  function openTemplateDialog(tpl, onSaved) {
    const isEdit = !!tpl;
    const fid = A.uid("ptpl");
    const bodyHtml = `<form class="form" id="${esc(fid)}-form" novalidate>
      <div class="field"><label class="lbl" for="${esc(fid)}-name">Template name <span class="req" aria-hidden="true">*</span></label>
        <input id="${esc(fid)}-name" name="name" type="text" maxlength="120" required value="${esc(tpl ? tpl.name : "")}" placeholder="e.g. Standard RFI Response"></div>
      <div class="field"><label class="lbl" for="${esc(fid)}-file">Load from .txt or .md file (optional)</label>
        <input id="${esc(fid)}-file" type="file" accept=".txt,.md,text/plain,text/markdown" class="prop-tpl-file">
        <p class="help">Reads the file locally into the text box below (up to 200,000 characters).</p></div>
      <div class="field"><label class="lbl" for="${esc(fid)}-body">Template text</label>
        <textarea id="${esc(fid)}-body" name="body" rows="12" maxlength="${esc(MAX_CHARS)}" placeholder="Paste or upload reusable proposal template text…">${esc(tpl ? tpl.body : "")}</textarea></div>
      <p class="small err-text" id="${esc(fid)}-err" role="alert"></p>
      <div class="actions">
        <button type="button" class="btn ghost" data-close-dialog>Cancel</button>
        <button type="submit" class="btn">${isEdit ? "Save template" : "Add template"}</button>
      </div>
    </form>`;
    const dlg = A.ui.dialog({ title: isEdit ? "Edit proposal template" : "New proposal template", bodyHtml });
    const form = $(`#${fid}-form`, dlg);
    const nameIn = $(`#${fid}-name`, dlg);
    const fileIn = $(`#${fid}-file`, dlg);
    const bodyIn = $(`#${fid}-body`, dlg);
    const errEl = $(`#${fid}-err`, dlg);
    fileIn.addEventListener("change", () => {
      const f = fileIn.files && fileIn.files[0];
      if (!f) return;
      if (f.size > MAX_CHARS * 2) { errEl.textContent = "That file is too large (limit is 200,000 characters)."; return; }
      const r = new FileReader();
      r.onload = () => {
        const text = String(r.result || "");
        bodyIn.value = text.slice(0, MAX_CHARS);
        if (!nameIn.value.trim()) nameIn.value = f.name.replace(/\.(txt|md)$/i, "").slice(0, 120);
        errEl.textContent = text.length > MAX_CHARS ? "Loaded the first 200,000 characters." : "";
      };
      r.onerror = () => { errEl.textContent = "Could not read that file."; };
      r.readAsText(f);
    });
    form.addEventListener("submit", async e => {
      e.preventDefault();
      errEl.textContent = "";
      const payload = { name: nameIn.value.trim(), body: bodyIn.value };
      if (!payload.name) { errEl.textContent = "Template name is required."; nameIn.focus(); return; }
      try {
        if (isEdit) await A.api("PUT", `/api/proposal-templates/${encodeURIComponent(tpl.id)}`, payload);
        else await A.api("POST", "/api/proposal-templates", payload);
        A.ui.closeTopDialog();
        const msg = isEdit ? `Saved template "${payload.name}"` : `Added template "${payload.name}"`;
        A.toast(msg); A.announce(msg);
        if (onSaved) onSaved();
      } catch (err) {
        errEl.textContent = err.message || "Could not save template.";
      }
    });
  }

  function copyText(text) {
    const done = () => A.toast("Copied");
    const fail = () => A.toast("Could not copy");
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(done, fail); return; }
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
  A.proposalCopyText = copyText;

  // Square-bracket notes such as [Target response time] are parts still to be written. Links like [text](url) are not.
  const PLACEHOLDER = /\[[^\]\n]{2,}\](?!\()/;
  /** What is left to do before the proposal can go out, worked out from the saved sections. */
  A.proposalChecks = items => {
    const check = (list, ok, todo) => ({ ok: !list.length, title: list.length ? todo : ok, sections: list });
    return [
      check(items.filter(s => !String(s.body || "").trim()), "Every section has text", "Sections with no text"),
      check(items.filter(s => PLACEHOLDER.test(String(s.body || ""))), "No [bracketed] notes left", "[Bracketed] notes still to fill in"),
      check(items.filter(s => s.status !== "Final"), "Every section is final", "Sections not final yet")
    ];
  };

  const chosen = { __proto__: null }; // pursuit id -> the section last opened there
  const draftKeyFor = (pursuitId, id) => (A.formDraftKey ? A.formDraftKey(`proposal-section:${pursuitId}:${id}`) : "");
  const words = t => (String(t || "").match(/\S+/g) || []).length;
  const updated = s => { const d = String(s.updatedAt || "").slice(0, 10); return A.fmtDate ? A.fmtDate(d) || s.updatedAt : s.updatedAt; };

  A.loadPursuitProposals = async function (el, pursuit) {
    const host = $("#rec-proposal-host", el);
    if (!host) return;
    if (host.__prop) host.__prop.flush();
    else host.innerHTML = `<p class="muted small">Loading proposal sections…</p>`;
    try {
      const [secData, tplData] = await Promise.all([
        A.api("GET", `/api/pursuits/${encodeURIComponent(pursuit.id)}/proposals`),
        A.api("GET", "/api/proposal-templates")
      ]);
      if (!host.isConnected) return;
      cachedTemplates = tplData.templates || [];
      cachedCanManageTemplates = !!tplData.canManage;
      if (host.__prop) host.__prop.flush();
      else bindWorkspace(host, el, pursuit);
      host.__prop.show(secData);
    } catch (err) {
      if (host.isConnected) { host.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; }
    }
  };

  const MARK = { __proto__: null, Final: "is-done", "In review": "is-review", Draft: "is-draft" };
  const railHtml = (items, sel, canEdit) => `<h2 class="prop-h" id="prop-rail-h">Sections</h2>
      ${items.length ? `<ol class="prop-secs">${items.map(s => `<li><button type="button" class="prop-sec" data-prop-act="open-sec" data-sec-id="${esc(s.id)}"${s.id === sel ? ' aria-current="true"' : ""}><span class="${esc(`prop-mark ${MARK[s.status] || "is-draft"}`)}" aria-hidden="true">${s.status === "Final" ? icon("check") : ""}</span><span class="prop-sec-name">${esc(s.title)}<span class="sr-only">, ${esc(s.status)}</span></span></button></li>`).join("")}</ol>` : ""}
      ${canEdit ? `<button type="button" class="link-btn prop-add" data-prop-act="add-sec">${icon("plus")}Add section</button>` : ""}`;

  const pick = (id, label, name, options, value) => `<label class="prop-pick" for="${esc(id)}"><span class="sr-only">${esc(label)}</span><select id="${esc(id)}" name="${esc(name)}">${options.map(o => `<option value="${esc(o)}"${o === value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></label>`;
  // Saves with the same request and fields as the section form. Unsaved text is kept on this device until it is saved.
  const editorHtml = (s, v, restored) => `<form class="prop-edit" novalidate>
      <div class="prop-bar">${pick("prop-ed-kind", "Section type", "kind", KINDS, v.kind)}${pick("prop-ed-status", "Status", "status", STATUSES, v.status)}
        <span class="prop-state small" role="status" data-prop-state>${restored ? "Unsaved changes restored" : `Updated ${esc(updated(s))}`}</span>
        <button type="button" class="icon-btn sm bare" data-prop-act="copy-sec" aria-label="Copy section text" title="Copy section text">${icon("copy")}</button>
        <button type="button" class="icon-btn sm bare danger" data-prop-act="del-sec" data-sec-id="${esc(s.id)}" aria-label="Delete ${esc(s.title)}" title="Delete section">${icon("trash")}</button>
        <button type="button" class="btn ghost sm" data-prop-act="discard"${restored ? "" : " hidden"}>Discard changes</button>
        <button type="submit" class="btn sm">Save</button></div>
      <div class="prop-page"><p class="small err-text" role="alert" data-prop-err hidden></p>
        <label class="sr-only" for="prop-ed-title">Section title</label><input id="prop-ed-title" class="prop-title-in" name="title" type="text" maxlength="200" required placeholder="Section title" value="${esc(v.title)}">
        <label class="sr-only" for="prop-ed-body">Section text</label><textarea id="prop-ed-body" class="prop-body-in" name="body" maxlength="${esc(MAX_CHARS)}" rows="18" placeholder="Write the section here">${esc(v.body)}</textarea></div>
    </form>`;
  const readerHtml = s => `<div class="prop-bar">${A.ui.tag(s.kind, { plain: true })}${A.ui.tag(s.status, { tone: STATUS_TONE[s.status] || "neutral" })}<span class="prop-state small">Updated ${esc(updated(s))}</span></div>
      <div class="prop-page"><h2 class="prop-title-in">${esc(s.title)}</h2>${s.body ? `<div class="prop-sec-body">${esc(s.body)}</div>` : `<p class="muted small">No text yet.</p>`}</div>`;

  const sideHtml = (items, canEdit) => {
    const done = items.filter(s => String(s.body || "").trim()).length, checks = A.proposalChecks(items), left = checks.filter(c => !c.ok).length;
    const n = st => items.filter(s => s.status === st).length;
    const progress = items.length ? `<section class="card" aria-labelledby="prop-prog-h"><h2 class="prop-h" id="prop-prog-h">Progress</h2>
        <p class="prop-meter-l"><span>Sections written</span><strong>${esc(A.fmtNum(done))} of ${esc(A.fmtNum(items.length))}</strong></p>
        <div class="prop-meter" aria-hidden="true"><span style="width:${esc(Math.round((done / items.length) * 100))}%"></span></div>
        <p class="small muted">${esc(STATUSES.map(st => `${A.fmtNum(n(st))} ${st.toLowerCase()}`).join(", "))}. ${esc(A.plural(items.reduce((t, s) => t + words(s.body), 0), "word"))} in all.</p></section>
      <section class="card" aria-labelledby="prop-chk-h"><h2 class="prop-h" id="prop-chk-h">Checks ${left ? A.ui.tag(`${left} to fix`, { tone: "warn" }) : A.ui.tag("All clear", { tone: "ok" })}</h2>
        <ul class="prop-checks">${checks.map(c => `<li class="${c.ok ? "is-ok" : "is-todo"}">${icon(c.ok ? "checkCircle" : "info")}<div><strong>${esc(c.title)}</strong>${c.sections.length ? `<div class="prop-chk-secs">${c.sections.slice(0, 4).map(s => `<button type="button" class="link-btn small" data-prop-act="open-sec" data-sec-id="${esc(s.id)}">${esc(s.title)}</button>`).join("")}${c.sections.length > 4 ? `<span class="small muted">and ${esc(A.fmtNum(c.sections.length - 4))} more</span>` : ""}</div>` : ""}</div></li>`).join("")}</ul>
        <p class="small muted">Checked against the saved text.</p></section>` : "";
    const list = cachedTemplates || [];
    const tplRows = list.length ? `<ul class="prop-tpls">${list.map(t => `<li><strong>${esc(t.name)}</strong><span class="small muted">${esc(A.fmtNum(t.body.length))} characters</span>
        ${cachedCanManageTemplates || canEdit ? `<div class="prop-tpl-acts">${canEdit ? `<button type="button" class="btn ghost sm" data-prop-act="use-tpl" data-tpl-id="${esc(t.id)}">Start a section<span class="sr-only"> from ${esc(t.name)}</span></button>` : ""}${cachedCanManageTemplates ? `<button type="button" class="icon-btn sm bare" data-prop-act="edit-tpl" data-tpl-id="${esc(t.id)}" aria-label="Edit template: ${esc(t.name)}" title="Edit template">${icon("edit")}</button><button type="button" class="icon-btn sm bare danger" data-prop-act="del-tpl" data-tpl-id="${esc(t.id)}" aria-label="Delete template: ${esc(t.name)}" title="Delete template">${icon("trash")}</button>` : ""}</div>` : ""}</li>`).join("")}</ul>`
      : `<p class="muted small">No proposal templates saved yet.</p>`;
    return progress + A.ui.card({
      id: "rec-prop-templates", title: "Proposal templates", sub: A.plural(list.length, "template"), collapsible: true, open: !items.length,
      bodyHtml: `<p class="small muted">Text to start a section from. Admins and Editors manage these by default.</p>${tplRows}${cachedCanManageTemplates ? `<button type="button" class="btn ghost sm" data-prop-act="add-tpl">${icon("plus")}New template</button>` : ""}`
    });
  };

  // One set of listeners per host; show() redraws it with fresh data.
  function bindWorkspace(host, el, pursuit) {
    let items = [], canEdit = false, timer = 0;
    const current = () => items.find(s => s.id === chosen[pursuit.id]) || null;
    const form = () => $(".prop-edit", host);
    const typed = f => ({ kind: f.elements.kind.value, status: f.elements.status.value, title: f.elements.title.value, body: f.elements.body.value });
    const same = (v, s) => v.kind === s.kind && v.status === s.status && v.title === s.title && v.body.replace(/\r\n/g, "\n") === String(s.body || "").replace(/\r\n/g, "\n");
    const flush = () => {
      clearTimeout(timer);
      const f = form(), s = current();
      if (!f || !s || !canEdit) return;
      const v = typed(f), key = draftKeyFor(pursuit.id, s.id);
      if (same(v, s)) A.formDrafts.clear(key); else A.formDrafts.write(key, v);
    };
    const drawRail = () => {
      const rail = $(".prop-rail", host), at = rail.contains(document.activeElement) ? document.activeElement.dataset.secId : "";
      rail.innerHTML = railHtml(items, chosen[pursuit.id], canEdit);
      const again = at && $$(".prop-sec", rail).find(b => b.dataset.secId === at);
      if (again) again.focus();
    };
    const drawSide = () => { const side = $(".prop-side", host); side.innerHTML = sideHtml(items, canEdit); A.ui.bindCards(side); };
    const drawDoc = () => {
      const s = current(), box = $(".prop-doc", host);
      if (!s) {
        box.innerHTML = A.ui.empty("doc", "No proposal sections yet", canEdit ? "Add an RFI response, market survey, white paper or proposal section, or start one from a template." : "Sections show here once someone adds them.",
          canEdit ? `<button type="button" class="btn" data-prop-act="add-sec">${icon("plus")}Add section</button>` : "");
        return;
      }
      if (!canEdit) { box.innerHTML = readerHtml(s); return; }
      const base = { kind: s.kind, status: s.status, title: s.title, body: s.body || "" };
      const draft = A.formDrafts.read(draftKeyFor(pursuit.id, s.id)), v = Object.assign({}, base);
      if (draft) for (const k of Object.keys(v)) if (typeof draft[k] === "string") v[k] = draft[k];
      if (!KINDS.includes(v.kind)) v.kind = base.kind;
      if (!STATUSES.includes(v.status)) v.status = base.status;
      box.innerHTML = editorHtml(s, v, !same(v, s));
    };
    const mark = () => {
      const f = form(), s = current();
      if (!f || !s) return;
      const dirty = !same(typed(f), s);
      $("[data-prop-state]", f).textContent = dirty ? "Unsaved changes" : `Updated ${updated(s)}`;
      $('[data-prop-act="discard"]', f).hidden = !dirty;
    };
    const open = id => {
      flush();
      chosen[pursuit.id] = id;
      $$(".prop-sec", host).forEach(b => { if (b.dataset.secId === id) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); });
      drawDoc();
      const box = $(".prop-doc", host);
      // On a phone the editor sits below the section list, so bring it into view.
      if (box.getBoundingClientRect().top >= $(".prop-rail", host).getBoundingClientRect().bottom) box.scrollIntoView({ block: "start" });
    };
    const reload = rec => { if (rec && rec.id && rec.pursuitId) { flush(); chosen[pursuit.id] = rec.id; } A.loadPursuitProposals(el, pursuit); };
    const save = async f => {
      const s = current(), err = $("[data-prop-err]", f), btn = $('button[type="submit"]', f);
      const sent = typed(f), x = { kind: sent.kind, status: sent.status, title: sent.title.trim(), body: sent.body.trim() };
      err.hidden = !!x.title;
      if (!x.title) { err.textContent = "Section title is required."; f.elements.title.setAttribute("aria-invalid", "true"); f.elements.title.focus(); return; }
      f.elements.title.removeAttribute("aria-invalid");
      btn.disabled = true;
      try {
        await A.api("PUT", `/api/pursuits/${encodeURIComponent(pursuit.id)}/proposals/${encodeURIComponent(s.id)}`, x);
        Object.assign(s, x, { updatedAt: new Date().toISOString() });
        // Text typed while the save was on its way stays, and stays marked as unsaved.
        const now = typed(f), untouched = Object.keys(now).every(k => now[k] === sent[k]);
        if (untouched) { f.elements.title.value = x.title; f.elements.body.value = x.body; A.formDrafts.clear(draftKeyFor(pursuit.id, s.id)); }
        if (host.isConnected) { drawRail(); drawSide(); }
        if (f.isConnected) { mark(); if (!untouched) flush(); }
        A.toast(`Saved "${x.title}"`); A.announce(`Saved "${x.title}"`);
      } catch (e) {
        err.textContent = A.ui.errorText ? A.ui.errorText(e) : e.message;
        err.hidden = false;
      }
      btn.disabled = false;
    };
    const remove = (title, message, url, done, after) => A.confirm({
      title, message, confirmLabel: "Delete",
      onConfirm: async () => { try { await A.api("DELETE", url); if (after) after(); A.toast(done); reload(); } catch (err) { A.toast(err.message); } }
    });
    host.addEventListener("submit", e => { const f = e.target.closest(".prop-edit"); if (!f) return; e.preventDefault(); save(f); });
    host.addEventListener("input", e => {
      if (!e.target.closest(".prop-edit")) return;
      mark();
      clearTimeout(timer);
      timer = setTimeout(flush, 400);
    });
    host.addEventListener("click", e => {
      const btn = e.target && e.target.closest ? e.target.closest("[data-prop-act]") : null;
      if (!btn || btn.disabled) return;
      const act = btn.dataset.propAct, tpl = (cachedTemplates || []).find(t => t.id === btn.dataset.tplId);
      if (act === "add-sec") openSectionDialog(pursuit.id, reload);
      else if (act === "open-sec") open(btn.dataset.secId);
      else if (act === "discard") {
        A.confirm({ title: "Discard changes?", message: "Your unsaved changes to this section will be lost.", confirmLabel: "Discard", onConfirm: () => { clearTimeout(timer); A.formDrafts.clear(draftKeyFor(pursuit.id, chosen[pursuit.id])); drawDoc(); } });
      } else if (act === "copy-sec") {
        const f = form();
        if (f && f.elements.body.value) copyText(f.elements.body.value); else A.toast("Nothing to copy yet");
      } else if (act === "del-sec") {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (s) remove("Delete proposal section?", `Delete <strong>${esc(s.title)}</strong> (${esc(s.kind)})?`, `/api/pursuits/${encodeURIComponent(pursuit.id)}/proposals/${encodeURIComponent(s.id)}`, `Deleted "${s.title}"`, () => {
          clearTimeout(timer);
          items = items.filter(x => x !== s);
          A.formDrafts.clear(draftKeyFor(pursuit.id, s.id));
        });
      } else if (act === "use-tpl") { if (tpl && canEdit) openSectionDialog(pursuit.id, reload, tpl); }
      else if (act === "add-tpl") openTemplateDialog(null, reload);
      else if (act === "edit-tpl") { if (tpl) openTemplateDialog(tpl, reload); }
      else if (act === "del-tpl" && tpl) remove("Delete proposal template?", `Delete template <strong>${esc(tpl.name)}</strong>?`, `/api/proposal-templates/${encodeURIComponent(tpl.id)}`, `Deleted template "${tpl.name}"`);
    });
    host.__prop = {
      flush,
      show: data => {
        // The server lists newest first; a proposal reads in the order its sections were added.
        items = (data.items || []).slice().reverse();
        canEdit = !!data.canEdit;
        if (!current()) chosen[pursuit.id] = items.length ? items[0].id : "";
        host.innerHTML = `<div class="prop-ws"><nav class="card prop-rail" aria-labelledby="prop-rail-h"></nav><section class="card prop-doc" aria-label="Section text"></section><div class="prop-side"></div></div>`;
        drawRail(); drawDoc(); drawSide();
      }
    };
  }
})();
