// Proposal tab on pursuit record pages: lists proposal sections (RFI response, Market survey, White paper, Proposal),
// supports add/edit/delete and Copy (matching pursuit edit permissions), and company-wide proposal templates (managed by
// users with editProfile capability). Sections are written by hand; there is no AI drafting.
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
  function openSectionDialog(pursuitId, rec, onSaved, fromTpl) {
    const isEdit = !!rec;
    const vals = isEdit
      ? { kind: rec.kind, title: rec.title, status: rec.status, body: rec.body || "" }
      : { kind: "Proposal", title: fromTpl ? fromTpl.name : "", status: "Draft", body: fromTpl ? fromTpl.body.slice(0, MAX_CHARS) : "" };
    A.formDialog({
      title: isEdit ? "Edit proposal section" : "Add proposal section",
      draftKey: `proposal-section:${pursuitId}:${isEdit ? rec.id : fromTpl ? `tpl-${fromTpl.id}` : "new"}`,
      submitLabel: isEdit ? "Save changes" : "Add section",
      values: vals,
      fields: [
        { name: "kind", label: "Section type", type: "select", required: true, options: KINDS },
        { name: "status", label: "Status", type: "select", required: true, options: STATUSES },
        { name: "title", label: "Section title", required: true, max: 200, full: true, placeholder: "e.g. Executive Summary" },
        { name: "body", label: "Content", type: "textarea", max: MAX_CHARS, full: true, rows: 10, placeholder: "Draft section text…" }
      ],
      onSubmit: async x => {
        try {
          if (isEdit) await A.api("PUT", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals/${encodeURIComponent(rec.id)}`, x);
          else await A.api("POST", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals`, x);
          A.ui.closeTopDialog();
          const msg = isEdit ? `Saved "${x.title}"` : `Added "${x.title}"`;
          A.toast(msg); A.announce(msg);
          if (onSaved) onSaved();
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

  A.loadPursuitProposals = async function (el, pursuit) {
    const host = $("#rec-proposal-host", el);
    if (!host) return;
    const pursuitId = pursuit.id;
    host.innerHTML = `<p class="muted small">Loading proposal sections…</p>`;
    try {
      const [secData, tplData] = await Promise.all([
        A.api("GET", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals`),
        A.api("GET", "/api/proposal-templates")
      ]);
      if (!host.isConnected) return;
      cachedTemplates = tplData.templates || [];
      cachedCanManageTemplates = !!tplData.canManage;
      renderWorkspace(host, el, pursuit, secData);
    } catch (err) {
      if (host.isConnected) host.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`;
    }
  };

  function renderWorkspace(host, el, pursuit, secData) {
    const items = secData.items || [];
    const canEdit = !!secData.canEdit;

    const secList = items.length ? `<ul class="prop-sec-list">${items.map(s => {
      const tone = STATUS_TONE[s.status] || "neutral";
      const preview = s.body ? (s.body.length > 500 ? s.body.slice(0, 500) + "…" : s.body) : "";
      return `<li class="prop-sec-item" data-section-id="${esc(s.id)}">
        <div class="prop-sec-head">
          <div class="grow">
            <div class="prop-sec-title"><strong>${esc(s.title)}</strong> ${A.ui.tag(s.kind, { plain: true })} ${A.ui.tag(s.status, { tone })}</div>
            <div class="line2">Updated ${esc(A.fmtDate ? A.fmtDate((s.updatedAt || "").slice(0, 10)) || s.updatedAt : s.updatedAt)}</div>
          </div>
          ${canEdit ? `<div class="row-actions">
            <button type="button" class="btn ghost sm" data-prop-act="copy-sec" data-sec-id="${esc(s.id)}"${s.body ? "" : " disabled"}>Copy</button>
            <button type="button" class="btn ghost sm" data-prop-act="edit-sec" data-sec-id="${esc(s.id)}">Edit</button>
            <button type="button" class="btn ghost sm danger" data-prop-act="del-sec" data-sec-id="${esc(s.id)}">Delete</button>
          </div>` : ""}
        </div>
        ${preview ? `<div class="prop-sec-body">${esc(preview)}</div>` : `<p class="muted small prop-sec-empty">No content yet.</p>`}
      </li>`;
    }).join("")}</ul>` : `<p class="muted small">No proposal sections yet.${canEdit ? " Add an RFI response, market survey, white paper, or proposal section." : ""}</p>`;

    const sectionsCard = A.ui.card({
      id: "rec-prop-sections",
      title: "Proposal sections",
      sub: A.plural(items.length, "section"),
      actionsHtml: canEdit ? `<button type="button" class="btn sm" data-prop-act="add-sec">${icon("plus")}Add section</button>` : "",
      bodyHtml: secList
    });

    const tplActs = cachedCanManageTemplates || canEdit;
    const tplRows = (cachedTemplates || []).length ? `<div class="table-wrap table-card"><table class="prop-tpl-table"><thead><tr><th scope="col">Template</th><th scope="col" class="num">Length</th>${tplActs ? '<th scope="col" class="act"><span class="sr-only">Actions</span></th>' : ""}</tr></thead><tbody>
      ${cachedTemplates.map(t => `<tr><td><strong>${esc(t.name)}</strong></td><td class="num">${esc(A.fmtNum(t.body.length))} chars</td>
        ${tplActs ? `<td class="act"><div class="row-actions">
          ${canEdit ? `<button type="button" class="btn ghost sm" data-prop-act="use-tpl" data-tpl-id="${esc(t.id)}">Start a section<span class="sr-only"> from ${esc(t.name)}</span></button>` : ""}
          ${cachedCanManageTemplates ? `<button type="button" class="btn ghost sm" data-prop-act="edit-tpl" data-tpl-id="${esc(t.id)}">Edit</button>
          <button type="button" class="btn ghost sm danger" data-prop-act="del-tpl" data-tpl-id="${esc(t.id)}">Delete</button>` : ""}
        </div></td>` : ""}</tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">No proposal templates saved yet.</p>`;

    const templatesCard = A.ui.card({
      id: "rec-prop-templates",
      title: "Proposal templates",
      sub: A.plural((cachedTemplates || []).length, "template"),
      collapsible: true,
      open: false,
      actionsHtml: cachedCanManageTemplates ? `<button type="button" class="btn ghost sm" data-prop-act="add-tpl">${icon("plus")}New template</button>` : "",
      bodyHtml: `<p class="small muted">Reusable text templates to start a section from (paste or upload .txt/.md, up to 200,000 characters). Managed by roles with Edit match-score profile rights (Admins and Editors by default).</p>${tplRows}`
    });

    host.innerHTML = sectionsCard + templatesCard;
    A.ui.bindCards(host);

    const reload = () => A.loadPursuitProposals(el, pursuit);
    const renderToken = {};
    host.__propRender = renderToken;
    host.addEventListener("click", e => {
      const btn = e.target && e.target.closest ? e.target.closest("[data-prop-act]") : null;
      if (!btn || btn.disabled) return;
      const act = btn.dataset.propAct;
      if (act === "add-sec") openSectionDialog(pursuit.id, null, reload);
      else if (act === "edit-sec") {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (s) openSectionDialog(pursuit.id, s, reload);
      } else if (act === "del-sec") {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (!s) return;
        A.confirm({
          title: "Delete proposal section?",
          message: `Delete <strong>${esc(s.title)}</strong> (${esc(s.kind)})?`,
          confirmLabel: "Delete",
          onConfirm: async () => {
            try {
              await A.api("DELETE", `/api/pursuits/${encodeURIComponent(pursuit.id)}/proposals/${encodeURIComponent(s.id)}`);
              A.toast(`Deleted "${s.title}"`);
              reload();
            } catch (err) { A.toast(err.message); }
          }
        });
      } else if (act === "copy-sec" && host.__propRender !== renderToken) {
        // Each reload re-renders into the same host and adds another listener; only the newest render handles Copy.
        return;
      } else if (act === "copy-sec") {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (s && s.body) copyText(s.body);
      } else if (act === "use-tpl") {
        const t = (cachedTemplates || []).find(x => x.id === btn.dataset.tplId);
        if (t && canEdit) openSectionDialog(pursuit.id, null, reload, t);
      } else if (act === "add-tpl") {
        openTemplateDialog(null, reload);
      } else if (act === "edit-tpl") {
        const t = (cachedTemplates || []).find(x => x.id === btn.dataset.tplId);
        if (t) openTemplateDialog(t, reload);
      } else if (act === "del-tpl") {
        const t = (cachedTemplates || []).find(x => x.id === btn.dataset.tplId);
        if (!t) return;
        A.confirm({
          title: "Delete proposal template?",
          message: `Delete template <strong>${esc(t.name)}</strong>?`,
          confirmLabel: "Delete",
          onConfirm: async () => {
            try {
              await A.api("DELETE", `/api/proposal-templates/${encodeURIComponent(t.id)}`);
              A.toast(`Deleted template "${t.name}"`);
              reload();
            } catch (err) { A.toast(err.message); }
          }
        });
      }
    });
  }
})();
