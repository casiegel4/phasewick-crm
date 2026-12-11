// Settings > Integrations (Admin): the SAM.gov opportunities feed and GovWin. Both stay off until their secrets are set on
// the server. Until then every control here is disabled and the SAM.gov routes are not even asked. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const actions = A.actions;
  const NOT_CONNECTED = "Not connected – add key";
  let current = null;

  const stamp = iso => A.fmtStamp(iso); // shared date-and-time format (core.js, FOR-28 G13)
  const off = title => ` disabled aria-disabled="true" title="${esc(title)}"`;
  const status = (label, tone) => `<div class="ai-status int-status"><span class="lbl">Status</span>${A.ui.tag(label, { tone })}</div>`;
  const setAsideName = code => { const s = ((current && current.sam.setAsides) || []).find(x => x.code === code); return s ? s.label : code; };

  const searchRows = (searches, on) => searches.length
    ? `<div class="table-wrap table-card"><table class="int-table"><caption class="sr-only">Saved SAM.gov searches</caption>
        <thead><tr><th scope="col">Search</th><th scope="col" class="int-naics">NAICS</th>${A.setAsidesOn() ? '<th scope="col" class="hide-sm">Set-aside</th>' : ""}<th scope="col" class="hide-sm">Posted within</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${searches.map(s => `<tr${s.active ? "" : ' class="closed"'}><td><strong>${esc(s.name)}</strong>${s.active ? "" : ` ${A.ui.tag("Paused", { tone: "neutral" })}`}${s.keywords ? `<div class="line2">${esc(`Title contains: ${s.keywords}`)}</div>` : ""}</td>
          <td class="mono small int-naics">${esc(s.naics.join(", ")) || '<span class="muted">Any</span>'}</td>${A.setAsidesOn() ? `<td class="hide-sm small">${s.setAside ? esc(setAsideName(s.setAside)) : '<span class="muted">Any</span>'}</td>` : ""}
          <td class="hide-sm small">${esc(A.plural(s.postedWithinDays, "day"))}</td>
          <td class="act"><div class="act-row"><button type="button" class="btn ghost sm" data-action="sam-search-edit" data-id="${esc(s.id)}"${on ? "" : off(NOT_CONNECTED)}>Edit</button><button type="button" class="btn ghost sm" data-action="sam-search-delete" data-id="${esc(s.id)}"${on ? "" : off(NOT_CONNECTED)}>Delete</button></div></td></tr>`).join("")}</tbody></table></div>`
    : `<p class="muted small">No saved searches yet.${on ? " Add one to choose which SAM.gov notices come into the pipeline." : ""}</p>`;

  const samBlock = (sam, searches) => {
    const on = !!sam.configured, last = sam.lastSync;
    return `<div class="bk-block int-block" data-int="sam"><h3>SAM.gov opportunities</h3>
      ${status(on ? "Connected" : NOT_CONNECTED, on ? "ok" : "neutral")}
      <p class="small muted">Pulls new notices from SAM.gov's public Opportunities API with the saved searches below, and adds each new one to the pipeline as a pursuit marked SAM.gov, with its notice link. Notices already imported are skipped. Every sync is recorded in the activity log.</p>
      ${on ? "" : `<p class="callout small">${icon("lock")}<span>${A.legacy && A.legacy("chat-copy") ? "Set the SAM_GOV_API_KEY secret on the server to connect. Until then nothing is sent to SAM.gov and these controls stay off. See docs/integrations.md." : "SAM.gov is not connected yet. Ask whoever runs the server to add the SAM.gov key. Until then nothing is sent to SAM.gov and these controls stay off."}</span></p>`}
      <dl class="kv">
        <dt>Schedule</dt><dd>${esc(sam.schedule || "Manual only")}${on ? "" : " (once connected)"}</dd>
        <dt>Each sync</dt><dd>${esc(`Up to ${A.plural(sam.maxRequests, "request")} to SAM.gov (one per NAICS code), ${sam.pageSize} notices each`)}</dd>
        <dt>Last sync</dt><dd>${last ? `${esc(stamp(last.at))}<span class="prop-more">${esc(last.summary)}</span>` : "Never"}</dd>
        <dt>Imported so far</dt><dd>${esc(A.plural(sam.importedNotices, "notice"))}</dd>
      </dl>
      <div class="int-head"><h4>Saved searches <span class="sub">${esc(`${sam.activeSearches} active of ${sam.searches}`)}</span></h4>
        <button type="button" class="btn ghost sm" data-action="sam-search-new"${on ? "" : off(NOT_CONNECTED)}>${icon("plus")}New search</button></div>
      ${searchRows(searches, on)}
      <div class="int-actions"><button type="button" class="btn" data-action="sam-sync"${on ? "" : off(NOT_CONNECTED)}>${icon("reset")}Sync now</button>
        <span class="small muted int-msg" role="status" aria-live="polite"></span></div></div>`;
  };

  const govwinBlock = g => `<div class="bk-block int-block" data-int="govwin"><h3>GovWin IQ</h3>
      ${status(g.configured ? "Keys found – not built yet" : "Not connected", g.configured ? "warn" : "neutral")}
      <p class="small muted">Deltek GovWin IQ is a paid subscription. This is a placeholder for a later phase: no GovWin calls are made, with or without keys.</p>
      ${g.missing && g.missing.length ? `<p class="small">${A.legacy && A.legacy("chat-copy") ? `Settings still missing on the server: ${g.missing.map(k => `<span class="mono">${esc(k)}</span>`).join(", ")}.` : `${esc(A.plural(g.missing.length, "setting"))} still missing on the server. Ask whoever runs the server to finish the setup.`}</p>` : ""}
      <div class="int-actions"><button type="button" class="btn ghost" data-action="govwin-test"${g.configured ? "" : off("Not connected")}>Test connection</button></div></div>`;

  A.integrationsSettings = async el => {
    const box = A.$("#int-results", el);
    if (!box) return;
    let st, searches = [];
    try {
      st = await A.api("GET", "/api/integrations");
      if (st.sam.configured) searches = await A.api("GET", "/api/integrations/sam/searches");
    } catch (err) { box.innerHTML = `<p class="small err-text">${esc(err.message)}</p>`; return; }
    if (!box.isConnected) return;
    current = { sam: st.sam, searches };
    box.innerHTML = samBlock(st.sam, searches) + govwinBlock(st.govwin);
  };

  // ---------- saved search form ----------
  const searchForm = rec => {
    if (!current || !current.sam.configured) return;
    A.formDialog({
      title: rec ? "Edit SAM.gov search" : "New SAM.gov search",
      submitLabel: rec ? "Save changes" : "Add search",
      values: rec ? Object.assign({}, rec, { naics: rec.naics.join(", "), postedWithinDays: String(rec.postedWithinDays), active: rec.active ? "yes" : "no" })
        : { name: "", naics: "", setAside: "", keywords: "", postedWithinDays: "7", active: "yes" },
      fields: [
        { name: "name", label: "Name", required: true, max: 80, full: true, placeholder: "e.g. IT services, small business" },
        { name: "naics", label: "NAICS codes", max: 80, inputmode: "numeric", placeholder: "541512, 541511", help: "Six-digit codes, separated by commas. Each code is one request to SAM.gov." },
        ...(A.setAsidesOn() ? [{ name: "setAside", label: "Set-aside", type: "select", empty: "Any set-aside", options: () => current.sam.setAsides.map(s => ({ value: s.code, label: s.label })) }] : []),
        { name: "keywords", label: "Title keywords", max: 200, help: "SAM.gov matches these against notice titles." },
        { name: "postedWithinDays", label: "Posted within (days)", required: true, max: 3, inputmode: "numeric" },
        { name: "active", label: "Status", type: "select", options: [{ value: "yes", label: "Active" }, { value: "no", label: "Paused" }] }
      ],
      validate: v => {
        const e = {}, codes = v.naics.split(/[\s,;]+/).filter(Boolean), n = Number(v.postedWithinDays);
        if (codes.some(c => !/^\d{6}$/.test(c))) e.naics = "NAICS codes are six digits each.";
        else if (codes.length > 10) e.naics = "Use at most 10 NAICS codes.";
        if (!/^\d+$/.test(v.postedWithinDays) || n < 1 || n > 365) e.postedWithinDays = "Use a whole number of days from 1 to 365.";
        return e;
      },
      onSubmit: v => {
        const body = { name: v.name, naics: v.naics.split(/[\s,;]+/).filter(Boolean), setAside: v.setAside, keywords: v.keywords, postedWithinDays: Number(v.postedWithinDays), active: v.active === "yes" };
        A.ui.save(rec ? A.api("PUT", `/api/integrations/sam/searches/${encodeURIComponent(rec.id)}`, body) : A.api("POST", "/api/integrations/sam/searches", body), rec ? "Search saved" : `Added "${v.name}"`);
        return false;
      }
    });
  };
  const searchOf = id => current && current.searches.find(s => s.id === id);
  actions["sam-search-new"] = () => searchForm(null);
  actions["sam-search-edit"] = id => { const s = searchOf(id); if (s) searchForm(s); };
  actions["sam-search-delete"] = id => {
    const s = searchOf(id);
    if (!s || !current.sam.configured) return;
    A.confirm({
      title: "Delete saved search?",
      message: `Delete <strong>${esc(s.name)}</strong>? Pursuits it already imported stay in the pipeline.`,
      onConfirm: () => A.ui.save(A.api("DELETE", `/api/integrations/sam/searches/${encodeURIComponent(id)}`), `Deleted "${s.name}"`)
    });
  };

  /** One readable line from a sync result. */
  const syncMessage = r => {
    const parts = [`${A.plural(r.imported, "new pursuit")} imported`, `${r.duplicates} already imported`];
    if (r.errors && r.errors.length) parts.push(`${A.plural(r.errors.length, "request")} failed: ${r.errors[0].message}`);
    if (r.skippedRequests) parts.push(`${A.plural(r.skippedRequests, "request")} left for the next sync`);
    if (!r.searches) return "No active saved searches, so nothing was requested from SAM.gov.";
    return parts.join("; ") + ".";
  };
  A.samSyncMessage = syncMessage;
  actions["sam-sync"] = async (id, btn) => {
    if (!current || !current.sam.configured || !btn) return;
    const msg = btn.parentNode && btn.parentNode.querySelector(".int-msg");
    btn.disabled = true;
    if (msg) msg.textContent = "Syncing with SAM.gov…";
    const out = await A.ui.save(A.api("POST", "/api/integrations/sam/sync"));
    if (out) { const text = syncMessage(out); A.toast(text); A.announce(text); return; }
    if (btn.isConnected) { btn.disabled = false; if (msg) msg.textContent = ""; }
  };
  actions["govwin-test"] = async () => {
    try { await A.api("POST", "/api/integrations/govwin/test"); } catch (err) { A.toast(err.message); }
  };
})();
