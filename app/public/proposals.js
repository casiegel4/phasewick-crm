// Proposal tab on pursuit record pages: lists proposal sections (RFI response, Market survey, White paper, Proposal),
// supports add/edit/delete (matching pursuit edit permissions), AI drafting (when /api/ai/status reports enabled and user
// is Admin/Editor), and company-wide proposal templates (managed by users with editProfile capability).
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
  let cachedAi = null;

  A.proposalTabHtml = function (p) {
    const skel = A.ui && A.ui.skeleton ? A.ui.skeleton("cards", { count: 2, label: "Loading proposal workspace…" }) : '<p class="muted small">Loading proposal workspace…</p>';
    return `<div id="rec-proposal-host" data-pursuit-id="${esc(p.id)}">${skel}</div>`;
  };

  function openSectionDialog(pursuitId, rec, onSaved) {
    const isEdit = !!rec;
    const vals = isEdit
      ? { kind: rec.kind, title: rec.title, status: rec.status, body: rec.body || "" }
      : { kind: "Proposal", title: "", status: "Draft", body: "" };
    A.formDialog({
      title: isEdit ? "Edit proposal section" : "Add proposal section",
      draftKey: `proposal-section:${pursuitId}:${isEdit ? rec.id : "new"}`,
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

  function openAiDraftDialog(pursuitId, sec, templates, onDone) {
    const fid = A.uid("paid");
    const list = templates || [];
    // Prefer the brand's seeded outline when the server names one (bootstrap.preferredProposalTemplateId, set by the
    // active brand layer) and it is still in the list; otherwise leave "No template" selected.
    const preferredId = (A.db && A.db.preferredProposalTemplateId) || "";
    const preferred = preferredId ? list.find(t => t.id === preferredId) : null;
    const opts = [`<option value="">No template (use pursuit details only)</option>`]
      .concat(list.map(t => `<option value="${esc(t.id)}"${preferred && t.id === preferred.id ? " selected" : ""}>${esc(t.name)} (${esc(A.fmtNum(t.body.length))} chars)</option>`))
      .join("");
    const bodyHtml = `<form class="form" id="${esc(fid)}-form" novalidate>
      <p class="small muted">AI will draft content for <strong>${esc(sec.title)}</strong> (${esc(sec.kind)}) using this pursuit's details and an optional template. The result is always saved as a <strong>Draft</strong> for your review.</p>
      <div class="field"><label class="lbl" for="${esc(fid)}-tpl">Template (optional)</label>
        <select id="${esc(fid)}-tpl" name="templateId">${opts}</select></div>
      <p class="small err-text" id="${esc(fid)}-err" role="alert"></p>
      <div class="actions">
        <button type="button" class="btn ghost" data-close-dialog>Cancel</button>
        <button type="submit" class="btn" id="${esc(fid)}-go">${icon("ai")}Generate AI draft</button>
      </div>
    </form>`;
    const dlg = A.ui.dialog({ title: "AI draft", bodyHtml });
    const form = $(`#${fid}-form`, dlg);
    const tplIn = $(`#${fid}-tpl`, dlg);
    const errEl = $(`#${fid}-err`, dlg);
    const goBtn = $(`#${fid}-go`, dlg);
    form.addEventListener("submit", async e => {
      e.preventDefault();
      errEl.textContent = "";
      goBtn.disabled = true;
      goBtn.textContent = "Drafting…";
      try {
        const res = await A.api("POST", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals/${encodeURIComponent(sec.id)}/ai-draft`, { templateId: tplIn.value });
        A.ui.closeTopDialog();
        const note = res.truncated ? "AI draft saved as Draft (long template was trimmed to fit the input limit)." : "AI draft saved as Draft for review.";
        A.toast(note); A.announce(note);
        if (onDone) onDone();
      } catch (err) {
        errEl.textContent = err.message || "AI draft failed.";
        goBtn.disabled = false;
        goBtn.innerHTML = `${icon("ai")}Generate AI draft`;
      }
    });
  }

  // ---------- pro drafts (bootstrap.proposalPro; absent → none of this UI renders) ----------
  const FULL_PROPOSAL_TITLE = "Full proposal";
  const proOn = () => !!(A.db && A.db.proposalPro);
  const PROPOSAL_POLL_MS = 2000;
  const PROPOSAL_POLL_MAX_MS = 15 * 60 * 1000;

  function proDraftUrl(pursuitId, secId) {
    return `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals/${encodeURIComponent(secId)}/ai-draft`;
  }
  function proDoneNote(res) {
    const base = res && res.draftNote ? res.draftNote : "Draft only: review and edit before marking In review or Final.";
    return res && res.truncated ? `Pro draft saved as Draft (some context was trimmed to fit the input limit). ${base}` : `Pro draft saved as Draft. ${base}`;
  }
  function proposalProgressText(job) {
    if (!job || job.status === "running") {
      const step = Number(job && job.step) || 0;
      const total = Number(job && job.total) || 8;
      return step < 1 ? "Starting the proposal" : `Writing section ${step} of ${total}`;
    }
    return String((job && job.message) || "");
  }
  /** Poll GET /api/proposal-jobs/:id every ~2s; updates labelEl via textContent. Resolves with the final job (or null on 404). */
  function pollProposalJob(jobId, labelEl) {
    const startedAt = Date.now();
    let timer = null;
    let stopped = false;
    const stop = () => { stopped = true; if (timer) { clearTimeout(timer); timer = null; } };
    if (labelEl) labelEl.textContent = "Starting the proposal";
    return new Promise(resolve => {
      const schedule = ms => { if (!stopped) timer = setTimeout(run, ms); };
      const run = async () => {
        if (stopped) return;
        if (Date.now() - startedAt > PROPOSAL_POLL_MAX_MS) { stop(); resolve(null); return; }
        try {
          const job = await A.api("GET", `/api/proposal-jobs/${encodeURIComponent(jobId)}`);
          if (stopped) return;
          if (!job || job.status !== "running") {
            stop();
            if (labelEl && job) labelEl.textContent = proposalProgressText(job);
            resolve(job || null);
            return;
          }
          if (labelEl) labelEl.textContent = proposalProgressText(job);
          schedule(PROPOSAL_POLL_MS);
        } catch (err) {
          if (stopped) return;
          if (err && err.status === 404) { stop(); resolve(null); return; }
          schedule(PROPOSAL_POLL_MS);
        }
      };
      schedule(0);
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

  // Same dialog shape as the AI draft dialog; posts style: "pro". Titles are set with textContent (never innerHTML).
  // Model picker: shown when GET /api/ai/pro-draft-options says unlocked; on fetch failure the dialog matches today (no picker).
  async function openProDraftDialog(pursuitId, sec, templates, onDone) {
    const fid = A.uid("ppro");
    const list = templates || [];
    let draftOpts = null;
    try { draftOpts = await A.api("GET", "/api/ai/pro-draft-options"); } catch (_) { draftOpts = null; }
    const showModel = !!(draftOpts && !draftOpts.locked && Array.isArray(draftOpts.options) && draftOpts.options.length);
    const modelField = showModel
      ? `<div class="field" id="${esc(fid)}-model-wrap"><label class="lbl" for="${esc(fid)}-model">Model</label>
        <select id="${esc(fid)}-model" name="model"></select>
        <p class="help" id="${esc(fid)}-model-help">Sonnet writes more polished drafts but costs more.</p></div>`
      : "";
    const bodyHtml = `<form class="form" id="${esc(fid)}-form" novalidate>
      <p class="small muted" id="${esc(fid)}-intro"></p>
      <div class="field"><label class="lbl" for="${esc(fid)}-tpl">Template (optional)</label>
        <select id="${esc(fid)}-tpl" name="templateId"><option value="">No template (use pursuit details and documents)</option></select></div>
      ${modelField}
      <p class="small muted" id="${esc(fid)}-note"></p>
      <p class="small err-text" id="${esc(fid)}-err" role="alert"></p>
      <div class="actions">
        <button type="button" class="btn ghost" data-close-dialog>Cancel</button>
        <button type="submit" class="btn" id="${esc(fid)}-go">${icon("ai")}Generate pro draft</button>
      </div>
    </form>`;
    const dlg = A.ui.dialog({ title: "Pro draft", bodyHtml });
    const intro = $(`#${fid}-intro`, dlg);
    intro.textContent = `AI will write a complete, sectioned proposal into "${sec.title}" (${sec.kind}) from this pursuit's details, its attached documents you can see, and the company profile. The result is always saved as a Draft for your review.`;
    $(`#${fid}-note`, dlg).textContent = "Draft only: review and edit before marking In review or Final.";
    const tplIn = $(`#${fid}-tpl`, dlg);
    list.forEach(t => {
      const o = document.createElement("option");
      o.value = t.id;
      o.textContent = `${t.name} (${A.fmtNum(t.body.length)} chars)`;
      tplIn.appendChild(o);
    });
    const modelIn = showModel ? $(`#${fid}-model`, dlg) : null;
    if (modelIn && draftOpts) {
      const pref = draftOpts.default || "";
      (draftOpts.options || []).forEach(opt => {
        const o = document.createElement("option");
        o.value = opt.id;
        o.textContent = opt.label;
        if (opt.id === pref) o.selected = true;
        modelIn.appendChild(o);
      });
    }
    const form = $(`#${fid}-form`, dlg);
    const errEl = $(`#${fid}-err`, dlg);
    const goBtn = $(`#${fid}-go`, dlg);
    form.addEventListener("submit", async e => {
      e.preventDefault();
      errEl.textContent = "";
      goBtn.disabled = true;
      goBtn.textContent = "Starting the proposal";
      try {
        const payload = { templateId: tplIn.value, style: "pro", async: true };
        if (modelIn) payload.model = modelIn.value;
        const res = await A.api("POST", proDraftUrl(pursuitId, sec.id), payload);
        A.ui.closeTopDialog();
        const rowBtn = document.querySelector(`[data-prop-act="pro-draft"][data-sec-id="${CSS.escape ? CSS.escape(sec.id) : sec.id}"]`);
        const labelEl = rowBtn || goBtn;
        if (rowBtn) rowBtn.disabled = true;
        const job = await pollProposalJob(res.jobId, labelEl);
        if (rowBtn) rowBtn.disabled = false;
        if (!job || job.status === "failed") {
          const msg = (job && job.message) || "Pro draft failed.";
          A.toast(msg); A.announce(msg);
        } else if (job.status === "partial") {
          A.toast(job.message || "Pro draft partly finished."); A.announce(job.message || "Pro draft partly finished.");
        } else {
          const note = proDoneNote({ draftNote: "Draft only: review and edit before marking In review or Final." });
          A.toast(note); A.announce(note);
        }
        if (onDone) onDone();
      } catch (err) {
        errEl.textContent = err.message || "Pro draft failed.";
        goBtn.disabled = false;
        goBtn.innerHTML = `${icon("ai")}Generate pro draft`;
      }
    });
  }

  // "New full proposal": create a Proposal section titled "Full proposal" via the existing route, then run the pro draft.
  // On draft failure, delete the still-empty section (same cleanup Chat Home's draft-proposal route does server-side).
  async function newFullProposal(pursuitId, btn, onDone) {
    if (btn) {
      if (btn.disabled) return;
      btn.disabled = true;
    }
    const prevHtml = btn ? btn.innerHTML : "";
    if (btn) btn.textContent = "Starting the proposal";
    A.toast("Drafting a full proposal…");
    let sec = null;
    try {
      sec = await A.api("POST", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals`, { kind: "Proposal", title: FULL_PROPOSAL_TITLE, status: "Draft", body: "" });
      const res = await A.api("POST", proDraftUrl(pursuitId, sec.id), { style: "pro", async: true });
      const job = await pollProposalJob(res.jobId, btn);
      if (job && job.status === "failed") {
        if (sec && sec.id) {
          try { await A.api("DELETE", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals/${encodeURIComponent(sec.id)}`); }
          catch (_) { /* best-effort cleanup */ }
          sec = null;
        }
        const msg = job.message || "Pro draft failed.";
        A.toast(msg); A.announce(msg);
      } else if (job && job.status === "partial") {
        A.toast(job.message || "Pro draft partly finished."); A.announce(job.message || "Pro draft partly finished.");
      } else if (job && job.status === "done") {
        const note = proDoneNote({ draftNote: "Draft only: review and edit before marking In review or Final." });
        A.toast(note); A.announce(note);
      } else {
        A.toast("The draft status could not be confirmed. Check the proposal section."); A.announce("The draft status could not be confirmed.");
      }
    } catch (err) {
      if (sec && sec.id && !(sec.body || "").trim()) {
        try { await A.api("DELETE", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals/${encodeURIComponent(sec.id)}`); }
        catch (_) { /* best-effort cleanup */ }
        sec = null;
      }
      const msg = sec
        ? `Added "${FULL_PROPOSAL_TITLE}" but the pro draft failed: ${err.message}`
        : (err.message || "Could not add the section.");
      A.toast(msg); A.announce(msg);
    }
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = prevHtml || `${icon("ai")}New full proposal`;
    }
    if (onDone) onDone();
  }

  A.loadPursuitProposals = async function (el, pursuit) {
    const host = $("#rec-proposal-host", el);
    if (!host) return;
    const pursuitId = pursuit.id;
    host.innerHTML = `<p class="muted small">Loading proposal sections…</p>`;
    try {
      const [secData, tplData, aiData] = await Promise.all([
        A.api("GET", `/api/pursuits/${encodeURIComponent(pursuitId)}/proposals`),
        A.api("GET", "/api/proposal-templates"),
        A.api("GET", "/api/ai/status")
      ]);
      if (!host.isConnected) return;
      cachedTemplates = tplData.templates || [];
      cachedCanManageTemplates = !!tplData.canManage;
      cachedAi = aiData || { enabled: false, canUse: false };
      renderWorkspace(host, el, pursuit, secData);
    } catch (err) {
      if (host.isConnected) host.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`;
    }
  };

  function renderWorkspace(host, el, pursuit, secData) {
    const items = secData.items || [];
    const canEdit = !!secData.canEdit;
    const aiOn = !!(cachedAi && cachedAi.enabled && cachedAi.canUse);
    const aiTip = !cachedAi || !cachedAi.enabled
      ? (cachedAi && cachedAi.reason) || "AI features are turned off. Ask an Admin to turn on AI."
      : !cachedAi.canUse
        ? "Only Admins and Editors can use AI help."
        : "Generate a Draft using pursuit fields and a template";
    const pro = proOn();
    const proTip = aiOn ? "Generate a complete, sectioned proposal Draft from the pursuit, its documents and the company profile" : aiTip;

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
            <button type="button" class="btn ghost sm" data-prop-act="ai-draft" data-sec-id="${esc(s.id)}" title="${esc(aiTip)}"${aiOn ? "" : " disabled"}>${icon("ai")}AI draft</button>
            ${pro ? `<button type="button" class="btn ghost sm" data-prop-act="pro-draft" data-sec-id="${esc(s.id)}" title="${esc(proTip)}"${aiOn ? "" : " disabled"}>${icon("ai")}Pro draft</button>
            <button type="button" class="btn ghost sm" data-prop-act="copy-sec" data-sec-id="${esc(s.id)}"${s.body ? "" : " disabled"}>Copy</button>` : ""}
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
      actionsHtml: canEdit
        ? (pro ? `<button type="button" class="btn ghost sm" data-prop-act="new-full" title="${esc(proTip)}"${aiOn ? "" : " disabled"}>${icon("ai")}New full proposal</button>` : "")
          + `<button type="button" class="btn sm" data-prop-act="add-sec">${icon("plus")}Add section</button>`
        : "",
      bodyHtml: secList
    });

    const tplRows = (cachedTemplates || []).length ? `<div class="table-wrap table-card"><table class="prop-tpl-table"><thead><tr><th scope="col">Template</th><th scope="col" class="num">Length</th>${cachedCanManageTemplates ? '<th scope="col" class="act"><span class="sr-only">Actions</span></th>' : ""}</tr></thead><tbody>
      ${cachedTemplates.map(t => `<tr><td><strong>${esc(t.name)}</strong></td><td class="num">${esc(A.fmtNum(t.body.length))} chars</td>
        ${cachedCanManageTemplates ? `<td class="act"><div class="row-actions">
          <button type="button" class="btn ghost sm" data-prop-act="edit-tpl" data-tpl-id="${esc(t.id)}">Edit</button>
          <button type="button" class="btn ghost sm danger" data-prop-act="del-tpl" data-tpl-id="${esc(t.id)}">Delete</button>
        </div></td>` : ""}</tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">No proposal templates saved yet.</p>`;

    const templatesCard = A.ui.card({
      id: "rec-prop-templates",
      title: "Proposal templates",
      sub: A.plural((cachedTemplates || []).length, "template"),
      collapsible: true,
      open: false,
      actionsHtml: cachedCanManageTemplates ? `<button type="button" class="btn ghost sm" data-prop-act="add-tpl">${icon("plus")}New template</button>` : "",
      bodyHtml: `<p class="small muted">Reusable text templates for AI drafting (paste or upload .txt/.md, up to 200,000 characters). Managed by roles with Edit match-score profile rights (Admins and Editors by default).</p>${tplRows}`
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
      } else if (act === "ai-draft") {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (s) openAiDraftDialog(pursuit.id, s, cachedTemplates, reload);
      } else if ((act === "pro-draft" || act === "new-full" || act === "copy-sec") && host.__propRender !== renderToken) {
        // Each reload re-renders into the same host and adds another listener; only the newest render handles pro actions.
        return;
      } else if (act === "pro-draft" && pro) {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (s) openProDraftDialog(pursuit.id, s, cachedTemplates, reload);
      } else if (act === "new-full" && pro) {
        newFullProposal(pursuit.id, btn, reload);
      } else if (act === "copy-sec" && pro) {
        const s = items.find(x => x.id === btn.dataset.secId);
        if (s && s.body) copyText(s.body);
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
