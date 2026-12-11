// Partners, contacts, follow-ups, contracts and reports. Loaded after app.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, $$, icon } = A;
  const S = A.state;
  const lines = s => String(s || "").split(/[\n,]/).map(x => x.trim()).filter(Boolean);
  const row = (k, v) => `<div><dt>${k}</dt><dd>${v || '<span class="muted">Not set</span>'}</dd></div>`;
  const removeRef = (arr, id) => (arr || []).filter(x => x !== id);

  // ================= follow-ups =================
  A.followupForm = (rec, preset = {}) => {
    const values = rec ? Object.assign({}, rec, { status: rec.done ? "Done" : "Open" })
      : Object.assign({ type: "Call", due: A.dayOffset(1), owner: A.actor(), contact: "", pursuit: "", status: "Open" }, preset);
    A.formDialog({
      title: rec ? "Edit follow-up" : "New follow-up",
      submitLabel: rec ? "Save changes" : "Add follow-up",
      values,
      fields: [
        { name: "text", label: "What needs to happen", required: true, full: true, max: 140, placeholder: "e.g. Ask whether orals are scheduled" },
        { name: "type", label: "Type", type: "select", options: A.FU_TYPES },
        { name: "due", label: "Due date", type: "date", required: true },
        { name: "owner", label: "Owner", type: "select", options: A.teamOpts },
        { name: "status", label: "Status", type: "select", options: ["Open", "Done"], showIf: () => !!rec },
        { name: "contact", label: "Contact", type: "select", empty: "No contact", options: () => A.contactOpts().map(o => ({ value: o.value, label: `${o.label} (${o.sub})` })) },
        { name: "pursuit", label: "Pursuit", type: "select", empty: "No pursuit", options: () => A.pursuitOpts().map(o => ({ value: o.value, label: o.label })) }
      ],
      onSubmit: v => {
        const done = v.status === "Done";
        delete v.status;
        if (rec) {
          A.commit("Follow-up updated", () => { Object.assign(rec, v); if (done !== rec.done) { rec.done = done; rec.doneOn = done ? A.TODAY : ""; } });
        } else {
          A.commit("Follow-up added", () => A.db.followups.push(Object.assign({ id: A.uid("f"), done: false, doneOn: "" }, v)));
        }
      }
    });
  };
  A.actions["new-followup"] = (id, b) => A.followupForm(null, Object.fromEntries([["contact", b.dataset.contact], ["pursuit", b.dataset.pursuit]].filter(x => x[1])));
  A.actions["edit-followup"] = id => {
    const f = A.get("followup", id);
    if (!f) return;
    A.followupForm(f);
  };
  A.actions["delete-followup"] = id => {
    const f = A.get("followup", id);
    if (!f) return;
    A.confirm({ title: "Delete follow-up?", message: `Delete <strong>${esc(f.text)}</strong>?`, onConfirm: () => A.commit("Follow-up deleted", () => { A.db.followups = A.db.followups.filter(x => x.id !== id); }) });
  };
  A.actions["toggle-followup"] = id => {
    const f = A.get("followup", id);
    if (!f) return;
    const done = !f.done;
    A.commit(done ? "Marked done" : "Marked not done", () => {
      f.done = done; f.doneOn = done ? A.TODAY : "";
      const c = A.get("contact", f.contact);
      if (done && c && ["Call", "Email", "Meeting"].includes(f.type)) (c.log = c.log || []).unshift({ id: A.uid("l"), d: A.TODAY, type: f.type, by: f.owner, text: f.text });
    }, { actions: done ? [{ label: "Add next", run: () => A.followupForm(null, { contact: f.contact, pursuit: f.pursuit, owner: f.owner, type: f.type }) }] : [] });
  };

  A.views.followups = {
    render(el) {
      const st = S.fu;
      if (st.owner === "" && !st._init) { st.owner = A.viewerIsAll() ? "" : A.prefs.viewer; st._init = true; }
      el.innerHTML = `
        <div class="page-head"><div><h1>Follow-ups</h1><p>Calls, emails, meetings and tasks, grouped by when they are due.</p></div>
          <div class="actions"><button type="button" class="btn" data-action="new-followup">${icon("plus")}New follow-up</button></div></div>
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search follow-ups" placeholder="Search follow-ups, contacts, pursuits" value="${esc(st.q)}"></div>
          ${A.filterSelect("owner", "Owner", A.teamOpts, st.owner, "Everyone")}
          ${A.filterSelect("type", "Type", A.FU_TYPES, st.type, "All types")}
          <label class="toggle"><input type="checkbox" data-filter="done"${st.done ? " checked" : ""}> Show completed</label>
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="fu-count" aria-live="polite"></span>
        </div>
        <div class="card" id="fu-results"></div>`;
      const update = () => this.results(el);
      A.bindFilters(el.querySelector(".toolbar"), st, update);
      update();
    },
    results(el) {
      const st = S.fu;
      const list = A.db.followups.filter(f =>
        (st.done || !f.done) && (!st.owner || f.owner === st.owner) && (!st.type || f.type === st.type) &&
        A.matches(st.q, f.text, A.contactName(f.contact), (A.get("pursuit", f.pursuit) || {}).title, A.member(f.owner).name));
      const open = list.filter(f => !f.done).sort(A.byDate("due"));
      const groups = [
        ["Overdue", open.filter(f => A.isISO(f.due) && A.daysFrom(f.due) < 0), "late"],
        ["Today", open.filter(f => A.isISO(f.due) && A.daysFrom(f.due) === 0)],
        ["Next 7 days", open.filter(f => A.isISO(f.due) && A.daysFrom(f.due) > 0 && A.daysFrom(f.due) <= 7)],
        ["Later", open.filter(f => !A.isISO(f.due) || A.daysFrom(f.due) > 7)],
        ["Completed", list.filter(f => f.done).sort((a, b) => (b.doneOn || b.due).localeCompare(a.doneOn || a.due))]
      ];
      el.querySelector("#fu-count").textContent = `${A.plural(open.length, "open follow-up")}`;
      const box = el.querySelector("#fu-results");
      if (!list.length) {
        box.innerHTML = A.db.followups.length
          ? A.empty("filter", st.q || st.type ? "No follow-ups match" : "Nothing open here", st.q || st.type ? "Try clearing a filter or the search." : "Everything assigned is done. Nice work.")
          : A.empty("checkCircle", "No follow-ups yet", "Add the next call, email or meeting so nothing slips.", `<button type="button" class="btn" data-action="new-followup">${icon("plus")}New follow-up</button>`);
        return;
      }
      box.innerHTML = groups.filter(g => g[1].length).map(([label, items, cls]) =>
        `<h2 class="group-label ${cls || ""}">${label} <span class="badge">${items.length}</span></h2>${A.fuRows(items, { owner: !st.owner })}`).join("");
    }
  };

  // ================= contacts =================
  A.contactForm = (rec, preset = {}) => {
    A.formDialog({
      title: rec ? "Edit contact" : "New contact",
      submitLabel: rec ? "Save changes" : "Add contact",
      intro: rec ? "" : "Use made-up details in this demo.",
      values: rec ? Object.assign({}, rec) : Object.assign({ kind: "Government", role: "Program manager", owner: A.actor() }, preset),
      fields: [
        { name: "name", label: "Full name", required: true, max: 60 },
        { name: "kind", label: "Contact type", type: "select", options: A.CONTACT_KINDS },
        { name: "role", label: "Role", type: "select", options: A.CONTACT_ROLES },
        { name: "org", label: "Organization", required: true, max: 80, list: () => A.agencies().concat(A.db.partners.map(p => p.name)), help: "An agency or a partner company." },
        { name: "email", label: "Email", type: "email", required: true, max: 80, placeholder: "name@example.gov", autocomplete: "off" },
        { name: "phone", label: "Phone", type: "tel", max: 20, placeholder: "(555) 010-0000" },
        { name: "owner", label: "Relationship owner", type: "select", options: A.teamOpts },
        { name: "notes", label: "Notes", type: "textarea", rows: 3, max: 600, full: true }
      ],
      validate: v => {
        const e = {};
        if (v.phone && v.phone.replace(/\D/g, "").length < 10) e.phone = "Enter a 10-digit phone number.";
        if (A.db.contacts.some(c => c.email.toLowerCase() === v.email.toLowerCase() && (!rec || c.id !== rec.id))) e.email = "Another contact already has this email.";
        return e;
      },
      onSubmit: v => {
        if (rec) A.commit("Contact updated", () => Object.assign(rec, v));
        else {
          const c = Object.assign({ id: A.uid("k"), log: [] }, v);
          A.commit(`Added ${c.name}`, () => A.db.contacts.push(c), { actions: [{ label: "Open", run: () => A.openDetail("contact", c.id) }] });
        }
      }
    });
  };
  A.actions["open-contact"] = id => A.openDetail("contact", id);
  A.actions["new-contact"] = () => A.contactForm(null);
  A.actions["edit-contact"] = id => A.contactForm(A.get("contact", id));
  A.actions["delete-contact"] = id => {
    const c = A.get("contact", id);
    if (!c) return;
    A.confirm({
      title: "Delete contact?",
      message: `Delete <strong>${esc(c.name)}</strong> and their activity log? Follow-ups stay but are unlinked.`,
      onConfirm: () => {
        if (A.detail && A.detail.id === id) A.closeDetail();
        A.commit(`Deleted ${c.name}`, () => {
          A.db.contacts = A.db.contacts.filter(x => x.id !== id);
          A.db.pursuits.forEach(p => { p.contacts = removeRef(p.contacts, id); });
          A.db.followups.forEach(f => { if (f.contact === id) f.contact = ""; });
          A.db.partners.forEach(p => { if (p.contact === id) p.contact = ""; });
        });
      }
    });
  };

  A.details.contact = c => {
    const pursuits = A.db.pursuits.filter(p => (p.contacts || []).includes(c.id));
    const partner = A.db.partners.find(p => p.name === c.org);
    const fus = A.db.followups.filter(f => f.contact === c.id).sort((a, b) => (a.done - b.done) || A.byDate("due")(a, b));
    const log = (c.log || []).slice().sort((a, b) => b.d.localeCompare(a.d));
    const body = `
      <div class="detail-top"><span class="badge ${c.kind === "Government" ? "b-blue" : "b-purple"}">${esc(c.kind)}</span><span class="badge">${esc(c.role)}</span></div>
      <dl class="detail-grid">
        ${row("Organization", partner ? `<button type="button" class="link-btn" data-action="open-partner" data-id="${partner.id}">${esc(c.org)}</button>` : esc(c.org))}
        ${row("Relationship owner", esc(A.member(c.owner).name))}
        ${row("Email", c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "")}
        ${row("Phone", c.phone ? `<a href="tel:${esc(c.phone.replace(/[^\d+]/g, ""))}">${esc(c.phone)}</a>` : "")}
        ${row("Last touch", A.lastTouch(c) ? esc(A.fmtDate(A.lastTouch(c))) : "")}
      </dl>
      ${c.notes ? A.section("Notes", `<p class="notes">${esc(c.notes)}</p>`) : ""}
      ${A.section("Pursuits", pursuits.length ? `<div class="chip-list">${pursuits.map(p => `<button type="button" class="chip link-btn" data-action="open-pursuit" data-id="${p.id}">${esc(p.title)} <span class="muted">· ${esc(p.stage)}</span></button>`).join("")}</div>` : `<p class="muted small">Not linked to any pursuit.</p>`)}
      ${A.section("Follow-ups", (A.fuRows(fus, { hide: "contact" }) || `<p class="muted small">No follow-ups yet.</p>`) + `<button type="button" class="btn ghost sm" style="margin-top:8px" data-action="new-followup" data-contact="${c.id}">${icon("plus")}Add follow-up</button>`)}
      ${A.section("Activity log", `
        <form class="inline-form" data-log="${c.id}" novalidate>
          <label class="sr-only" for="log-type-${c.id}">Activity type</label>
          <select id="log-type-${c.id}" name="type">${A.ACT_TYPES.map(t => `<option>${t}</option>`).join("")}</select>
          <label class="sr-only" for="log-text-${c.id}">What happened</label>
          <input id="log-text-${c.id}" name="text" maxlength="200" placeholder="What happened?" autocomplete="off" aria-describedby="log-err-${c.id}">
          <button type="submit" class="btn sm">Log</button>
        </form>
        <p class="err" id="log-err-${c.id}" hidden>Describe the activity before logging it.</p>
        ${log.length ? `<ul class="timeline" style="margin-top:12px">${log.map(l => `<li><span class="badge">${esc(l.type)}</span> ${esc(l.text)}<div class="meta">${esc(A.fmtDate(l.d))} · ${esc(A.member(l.by).name)}</div></li>`).join("")}</ul>` : `<p class="muted small" style="margin-top:10px">No activity logged yet.</p>`}`)}`;
    const footer = `<button type="button" class="btn danger-ghost spacer" data-action="delete-contact" data-id="${c.id}">${icon("trash")}Delete</button>
      <button type="button" class="btn" data-action="edit-contact" data-id="${c.id}">${icon("edit")}Edit</button>`;
    return { title: c.name, body, footer };
  };
  document.addEventListener("submit", e => {
    const form = e.target.closest("form[data-log]");
    if (!form) return;
    e.preventDefault();
    const c = A.get("contact", form.dataset.log);
    const text = form.elements.text.value.trim();
    const err = document.getElementById(`log-err-${c.id}`);
    if (!text) { err.hidden = false; form.elements.text.setAttribute("aria-invalid", "true"); form.elements.text.focus(); return; }
    const type = form.elements.type.value;
    A.commit(`${type} logged`, () => (c.log = c.log || []).unshift({ id: A.uid("l"), d: A.TODAY, type, by: A.actor(c), text }));
    const input = document.getElementById(`log-text-${c.id}`);
    if (input) input.focus();
  });

  A.views.contacts = {
    render(el) {
      const st = S.contacts;
      el.innerHTML = `
        <div class="page-head"><div><h1>Contacts</h1><p>Agency and partner contacts with last touch and next follow-up.</p></div>
          <div class="actions"><button type="button" class="btn" data-action="new-contact">${icon("plus")}New contact</button></div></div>
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search contacts" placeholder="Search name, organization, role" value="${esc(st.q)}"></div>
          ${A.filterSelect("kind", "Contact type", A.CONTACT_KINDS, st.kind, "Government and partner")}
          ${A.filterSelect("owner", "Relationship owner", A.teamOpts, st.owner, "All owners")}
          ${A.filterSelect("due", "Follow-up status", [{ value: "late", label: "Overdue follow-up" }, { value: "none", label: "No follow-up set" }], st.due, "Any follow-up status")}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="c-count" aria-live="polite"></span>
        </div>
        <div id="c-results"></div>`;
      const update = () => this.results(el);
      A.bindFilters(el.querySelector(".toolbar"), st, update);
      update();
    },
    results(el) {
      const st = S.contacts;
      const rows = A.db.contacts.map(c => ({ c, next: A.nextFollowup("contact", c.id), last: A.lastTouch(c) }))
        .filter(({ c, next }) => (!st.kind || c.kind === st.kind) && (!st.owner || c.owner === st.owner) &&
          (!st.due || (st.due === "late" ? next && A.isLate(next) : !next)) && A.matches(st.q, c.name, c.org, c.role, c.email))
        .sort((a, b) => (a.next ? A.utc(a.next.due) : Infinity) - (b.next ? A.utc(b.next.due) : Infinity) || a.c.name.localeCompare(b.c.name));
      el.querySelector("#c-count").textContent = A.countLabel(rows.length, A.db.contacts.length, "contact");
      const box = el.querySelector("#c-results");
      if (!rows.length) {
        box.innerHTML = `<div class="card">${A.db.contacts.length ? A.empty("filter", "No contacts match", "Try clearing a filter or the search.") : A.empty("user", "No contacts yet", "Add the contracting officers, program managers and partner leads you work with.", `<button type="button" class="btn" data-action="new-contact">${icon("plus")}New contact</button>`)}</div>`;
        return;
      }
      box.innerHTML = `<div class="table-wrap"><table><caption class="sr-only">Contacts</caption><thead><tr><th scope="col">Name</th><th scope="col" class="hide-sm">Organization</th><th scope="col" class="hide-sm">Owner</th><th scope="col" class="hide-sm">Last touch</th><th scope="col">Next follow-up</th></tr></thead><tbody>
        ${rows.map(({ c, next, last }) => `<tr><td><button type="button" class="title-btn" data-action="open-contact" data-id="${c.id}">${esc(c.name)}</button><div class="line2">${esc(c.role)}<span class="hide-sm"> · ${esc(c.kind)}</span></div></td>
          <td class="hide-sm">${esc(c.org)}</td><td class="hide-sm">${esc(A.member(c.owner).name)}</td>
          <td class="hide-sm">${last ? `<span class="when">${esc(A.fmtDate(last))}</span>` : '<span class="muted">Never</span>'}</td>
          <td>${next ? `${A.when(next.due)}<div class="line2">${esc(next.text)}</div>` : '<span class="muted small">None set</span>'}</td></tr>`).join("")}
        </tbody></table></div>`;
    }
  };

  // ================= partners =================
  A.partnerForm = rec => {
    const values = rec ? Object.assign({}, rec, { vehiclesText: (rec.vehicles || []).join("\n"), capsText: (rec.caps || []).join(", ") }) : { type: "Sub", ta: "Not started", nda: "Not started", contact: "" };
    A.formDialog({
      title: rec ? "Edit partner" : "New partner",
      submitLabel: rec ? "Save changes" : "Add partner",
      values,
      fields: [
        { name: "name", label: "Company name", required: true, max: 70 },
        { name: "type", label: "Relationship", type: "select", options: A.PARTNER_TYPES },
        { name: "uei", label: "UEI", max: 12, help: "12 letters or numbers. Fictional in this demo." },
        { name: "contact", label: "Main contact", type: "select", empty: "None", options: () => A.contactOpts().map(o => ({ value: o.value, label: `${o.label} (${o.sub})` })) },
        { name: "ta", label: "Teaming agreement", type: "select", options: A.TA },
        { name: "nda", label: "NDA", type: "select", options: A.NDA },
        { name: "vehiclesText", label: "Contract vehicles held", type: "textarea", rows: 3, full: true, max: 600, help: "One per line. These become choices on pursuits." },
        { name: "capsText", label: "Capabilities", full: true, max: 300, placeholder: "e.g. Service desk, Field installs", help: "Separate with commas." },
        { name: "notes", label: "Notes", type: "textarea", rows: 3, max: 600, full: true }
      ],
      validate: v => {
        const e = {};
        if (v.uei && !/^[A-Za-z0-9]{12}$/.test(v.uei)) e.uei = "A UEI is exactly 12 letters or numbers.";
        if (A.db.partners.some(p => p.name.toLowerCase() === v.name.toLowerCase() && (!rec || p.id !== rec.id))) e.name = "A partner with this name already exists.";
        return e;
      },
      onSubmit: v => {
        const data = { name: v.name, type: v.type, uei: v.uei.toUpperCase(), contact: v.contact, ta: v.ta, nda: v.nda,
          vehicles: String(v.vehiclesText || "").split("\n").map(s => s.trim()).filter(Boolean), caps: lines(v.capsText), notes: v.notes };
        if (rec) {
          A.commit("Partner updated", () => {
            const changed = [];
            if (rec.ta !== data.ta) changed.push(`Teaming agreement: ${data.ta}.`);
            if (rec.nda !== data.nda) changed.push(`NDA: ${data.nda}.`);
            if (rec.name !== data.name) A.db.contacts.forEach(c => { if (c.org === rec.name) c.org = data.name; });
            Object.assign(rec, data);
            (rec.history = rec.history || []).unshift({ d: A.TODAY, by: A.actor(), text: changed.join(" ") || "Details edited." });
          });
        } else {
          const p = Object.assign({ id: A.uid("p"), history: [{ d: A.TODAY, by: A.actor(), text: "Partner added." }] }, data);
          A.commit(`Added ${p.name}`, () => A.db.partners.push(p), { actions: [{ label: "Open", run: () => A.openDetail("partner", p.id) }] });
        }
      }
    });
  };
  A.actions["open-partner"] = id => A.openDetail("partner", id);
  A.actions["new-partner"] = () => A.partnerForm(null);
  A.actions["edit-partner"] = id => A.partnerForm(A.get("partner", id));
  A.actions["delete-partner"] = id => {
    const p = A.get("partner", id);
    if (!p) return;
    A.confirm({
      title: "Delete partner?",
      message: `Delete <strong>${esc(p.name)}</strong>? It is removed from any pursuits and contracts that reference it. Contacts at the company stay.`,
      onConfirm: () => {
        if (A.detail && A.detail.id === id) A.closeDetail();
        A.commit(`Deleted ${p.name}`, () => {
          A.db.partners = A.db.partners.filter(x => x.id !== id);
          A.db.pursuits.forEach(x => { x.partners = removeRef(x.partners, id); if (x.prime === id) x.prime = ""; });
          A.db.contracts.forEach(c => { if (c.prime === id) c.prime = ""; });
        });
      }
    });
  };
  // After a quick action the button disappears, so focus moves to the status it changed.
  const focusStatus = key => {
    const el = A.detail && A.detail.api.el.querySelector(`[data-status="${key}"]`);
    if (el) el.focus();
  };
  A.actions["partner-ta"] = id => {
    const p = A.get("partner", id);
    if (!p) return;
    A.commit("Teaming agreement marked signed", () => { p.ta = "Signed"; (p.history = p.history || []).unshift({ d: A.TODAY, by: A.actor(), text: "Teaming agreement signed." }); });
    focusStatus("ta");
  };
  A.actions["partner-nda"] = id => {
    const p = A.get("partner", id);
    if (!p) return;
    A.commit("NDA marked on file", () => { p.nda = "On file"; (p.history = p.history || []).unshift({ d: A.TODAY, by: A.actor(), text: "NDA on file." }); });
    focusStatus("nda");
  };

  const partnerPursuits = id => A.db.pursuits.filter(p => p.prime === id || (p.partners || []).includes(id));
  A.partnerPursuits = partnerPursuits;
  const TA_TONE = { Signed: "ok", "In draft": "warn", Expired: "bad" };
  const NDA_TONE = { "On file": "ok", Requested: "warn" };
  const statusBox = (key, label, value, tone, hint, action) => `
    <div class="status-box ${tone || "none"}" data-status="${key}" tabindex="-1">
      <div class="status-lbl">${esc(label)}</div>
      <div class="status-val"><span class="dot" aria-hidden="true"></span>${esc(value)}</div>
      <div class="status-hint">${hint}</div>
      ${action || ""}
    </div>`;
  A.details.partner = p => {
    const pursuits = partnerPursuits(p.id).sort((a, b) => (A.isOpen(b) - A.isOpen(a)) || A.byDate("due")(a, b));
    const contacts = A.db.contacts.filter(c => c.org === p.name || c.id === p.contact);
    const contracts = A.db.contracts.filter(c => c.prime === p.id).sort(A.byDate("end"));
    const main = A.get("contact", p.contact);
    const openN = pursuits.filter(A.isOpen).length, wonN = pursuits.filter(x => x.stage === "Won").length, lostN = pursuits.filter(x => x.stage === "Lost").length;
    const ready = p.ta === "Signed" && p.nda === "On file";
    const body = `
      <div class="detail-top"><span class="badge ${p.type === "Mentor" ? "b-accent" : p.type === "Prime" ? "b-blue" : p.type === "Consortium" ? "b-purple" : ""}">${esc(p.type)}${p.type === "Mentor" ? " (sample)" : ""}</span>${ready ? '<span class="badge b-green">Ready to team</span>' : '<span class="badge b-amber">Paperwork open</span>'}</div>
      <div class="status-panel" role="group" aria-label="Agreement status">
        ${statusBox("ta", "Teaming agreement", p.ta, TA_TONE[p.ta], p.ta === "Signed" ? "Counts toward partner coverage in match scores." : "Needed before this partner counts toward match scores.",
          p.ta !== "Signed" ? `<button type="button" class="btn ghost sm" data-action="partner-ta" data-id="${p.id}">${icon("check")}Mark agreement signed</button>` : "")}
        ${statusBox("nda", "NDA", p.nda, NDA_TONE[p.nda], p.nda === "On file" ? "On file for sharing bid material." : "Get one on file before sharing bid material.",
          p.nda !== "On file" ? `<button type="button" class="btn ghost sm" data-action="partner-nda" data-id="${p.id}">${icon("check")}Mark NDA on file</button>` : "")}
      </div>
      <dl class="mini-stats">
        <div><dt>Open pursuits</dt><dd>${openN}</dd></div>
        <div><dt>Won</dt><dd>${wonN}</dd></div>
        <div><dt>Lost</dt><dd>${lostN}</dd></div>
      </dl>
      <dl class="detail-grid">
        ${row("UEI", esc(p.uei))}${row("Main contact", main ? `<button type="button" class="link-btn" data-action="open-contact" data-id="${main.id}">${esc(main.name)}</button>` : "")}
      </dl>
      ${A.section("Opportunities with this partner", pursuits.length ? `<ul class="rows opp-rows">${pursuits.map(x => `<li${A.isOpen(x) ? "" : ' class="closed"'}>
          <div class="grow"><button type="button" class="title-btn line1" data-action="open-pursuit" data-id="${x.id}">${esc(x.title)}</button>
            <div class="line2">${x.prime === p.id ? "They are prime" : "Teaming partner"} · ${esc(x.agency)} · ${A.dueHTML(x)}</div></div>
          <span class="opp-badges">${A.scoreBadge(x)}${A.stageBadge(x.stage)}</span></li>`).join("")}</ul>` : `<p class="muted small">This partner is not on any pursuit yet.</p>`, ` <span class="h-count">${A.plural(pursuits.length, "pursuit")}</span>`)}
      ${A.section("Contracts under this partner", contracts.length ? `<ul class="rows">${contracts.map(c => {
          const ended = A.isISO(c.end) && A.daysFrom(c.end) < 0;
          return `<li><div class="grow"><button type="button" class="title-btn line1" data-action="open-contract" data-id="${c.id}">${esc(c.title)}</button><div class="line2">${esc(c.number)} · ${esc(c.vehicle || "Open market")}</div></div><span class="when">${ended ? "Ended" : "Ends"} ${esc(A.fmtDate(c.end))}</span></li>`;
        }).join("")}</ul>` : `<p class="muted small">No contracts under this partner.</p>`)}
      ${A.section("Vehicles held", (p.vehicles || []).length ? `<div class="chip-list">${p.vehicles.map(v => `<span class="chip">${esc(v)}</span>`).join("")}</div>` : `<p class="muted small">No vehicles recorded.</p>`)}
      ${A.section("Capabilities", (p.caps || []).length ? `<div class="chip-list">${p.caps.map(v => `<span class="chip">${esc(v)}</span>`).join("")}</div>` : `<p class="muted small">None recorded.</p>`)}
      ${p.notes ? A.section("Notes", `<p class="notes">${esc(p.notes)}</p>`) : ""}
      ${A.section("People", contacts.length ? `<div class="chip-list">${contacts.map(c => `<button type="button" class="chip link-btn" data-action="open-contact" data-id="${c.id}">${esc(c.name)} <span class="muted">· ${esc(c.role)}</span></button>`).join("")}</div>` : `<p class="muted small">No contacts at this company yet.</p>`)}
      ${A.section("History", (p.history || []).length ? `<ul class="timeline">${p.history.map(h => `<li>${esc(h.text)}<div class="meta">${esc(A.fmtDate(h.d))} · ${esc(A.member(h.by).name)}</div></li>`).join("")}</ul>` : `<p class="muted small">No history yet.</p>`)}`;
    const footer = `<button type="button" class="btn danger-ghost spacer" data-action="delete-partner" data-id="${p.id}">${icon("trash")}Delete</button>
      <button type="button" class="btn" data-action="edit-partner" data-id="${p.id}">${icon("edit")}Edit</button>`;
    return { title: p.name, body, footer };
  };

  A.views.partners = {
    render(el) {
      const st = S.partners;
      const ps = A.db.partners;
      const count = t => ps.filter(p => p.type === t).length;
      el.innerHTML = `
        <div class="page-head"><div><h1>Partners</h1><p>Primes, subs, mentors and consortia, the vehicles they hold, and agreement status.</p></div>
          <div class="actions"><button type="button" class="btn" data-action="new-partner">${icon("plus")}New partner</button></div></div>
        <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
          <div class="tile"><div class="label">Partners</div><div class="value">${ps.length}</div><div class="hint">${count("Prime")} primes · ${count("Sub")} subs</div></div>
          <div class="tile"><div class="label">Teaming agreements signed</div><div class="value">${ps.filter(p => p.ta === "Signed").length}</div><div class="hint">${ps.filter(p => p.ta === "In draft").length} in draft · ${ps.filter(p => p.ta === "Expired").length} expired</div></div>
          <div class="tile"><div class="label">Vehicles reachable</div><div class="value">${A.unique(ps.flatMap(p => p.vehicles || [])).length}</div><div class="hint">through partner primes</div></div>
          <div class="tile"><div class="label">NDAs on file</div><div class="value">${ps.filter(p => p.nda === "On file").length}</div><div class="hint">${ps.filter(p => p.nda === "Requested").length} requested</div></div>
        </div>
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search partners" placeholder="Search name, capability, vehicle" value="${esc(st.q)}"></div>
          ${A.filterSelect("type", "Relationship", A.PARTNER_TYPES, st.type, "All relationships")}
          ${A.filterSelect("ta", "Teaming agreement", A.TA, st.ta, "Any agreement status")}
          ${A.filterSelect("vehicle", "Vehicle held", A.unique(ps.flatMap(p => p.vehicles || [])), st.vehicle, "Any vehicle")}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="pt-count" aria-live="polite"></span>
        </div>
        <div id="pt-results"></div>`;
      const update = () => this.results(el);
      A.bindFilters(el.querySelector(".toolbar"), st, update);
      update();
    },
    results(el) {
      const st = S.partners;
      const list = A.db.partners.filter(p => (!st.type || p.type === st.type) && (!st.ta || p.ta === st.ta) && (!st.vehicle || (p.vehicles || []).includes(st.vehicle)) &&
        A.matches(st.q, p.name, p.caps, p.vehicles, p.type, p.notes)).sort((a, b) => a.name.localeCompare(b.name));
      el.querySelector("#pt-count").textContent = A.countLabel(list.length, A.db.partners.length, "partner");
      const box = el.querySelector("#pt-results");
      if (!list.length) {
        box.innerHTML = `<div class="card">${A.db.partners.length ? A.empty("filter", "No partners match", "Try clearing a filter or the search.") : A.empty("partners", "No partners yet", "Add the primes, subs and mentors you team with.", `<button type="button" class="btn" data-action="new-partner">${icon("plus")}New partner</button>`)}</div>`;
        return;
      }
      box.innerHTML = `<div class="pgrid">${list.map(p => {
        const mine = partnerPursuits(p.id);
        const open = mine.filter(A.isOpen).length, won = mine.filter(x => x.stage === "Won").length, lost = mine.filter(x => x.stage === "Lost").length;
        const main = A.get("contact", p.contact);
        return `<article class="card partner">
          <div class="ph"><div class="grow"><h2><button type="button" class="title-btn" data-action="open-partner" data-id="${p.id}">${esc(p.name)}</button></h2>
            <div class="badges" style="margin-top:6px"><span class="badge ${p.type === "Mentor" ? "b-accent" : p.type === "Prime" ? "b-blue" : p.type === "Consortium" ? "b-purple" : ""}">${esc(p.type)}</span>${A.taBadge(p.ta)}${A.ndaBadge(p.nda)}</div></div></div>
          <dl class="kv"><dt>Vehicles</dt><dd>${(p.vehicles || []).length ? p.vehicles.map(esc).join("<br>") : '<span class="muted">None</span>'}</dd>
            <dt>Capabilities</dt><dd>${(p.caps || []).map(esc).join(", ") || '<span class="muted">None</span>'}</dd></dl>
          <div class="foot"><span>${A.plural(open, "open pursuit")} · ${won} won · ${lost} lost</span><span>${main ? esc(main.name) : "No main contact"}</span></div>
        </article>`;
      }).join("")}</div>`;
    }
  };

  // ================= contracts & recompetes =================
  A.contractFromPursuit = p => ({ title: p.title, agency: p.agency, role: p.role, prime: p.prime, vehicle: p.vehicle, owner: p.owner, start: A.dayOffset(30), end: A.dayOffset(395), number: "" });
  A.contractForm = (rec, preset = {}) => {
    A.formDialog({
      title: rec ? "Edit contract" : "New contract or task order",
      submitLabel: rec ? "Save changes" : "Add contract",
      values: rec ? Object.assign({}, rec) : Object.assign({ role: "Sub", owner: A.actor(), start: A.TODAY, end: A.dayOffset(365), recompete: "" }, preset),
      fields: [
        { name: "title", label: "Title", required: true, full: true, max: 90 },
        { name: "number", label: "Contract or order number", required: true, max: 30, help: "Fictional in this demo, e.g. SAMPLE-TO-0110." },
        { name: "agency", label: "Agency", required: true, max: 80, list: A.agencies },
        { name: "role", label: "Our role", type: "select", options: A.ROLES },
        { name: "prime", label: "Prime partner", type: "select", empty: "Choose a prime", options: () => A.partnerOpts(), showIf: v => v.role === "Sub" },
        { name: "vehicle", label: "Parent vehicle", max: 80, list: A.vehicles, placeholder: "Open market if blank" },
        { name: "owner", label: "Owner", type: "select", options: A.teamOpts },
        { name: "start", label: "Period of performance start", type: "date", required: true },
        { name: "end", label: "Period of performance end", type: "date", required: true },
        { name: "recompete", label: "Recompete pursuit", type: "select", empty: "Not tracked yet", options: () => A.pursuitOpts().map(o => ({ value: o.value, label: o.label })), full: true },
        { name: "notes", label: "Notes", type: "textarea", rows: 2, max: 600, full: true }
      ],
      validate: v => {
        const e = {};
        if (A.isISO(v.start) && A.isISO(v.end) && A.utc(v.end) <= A.utc(v.start)) e.end = "End date must be after the start date.";
        if (A.db.contracts.some(c => c.number.toLowerCase() === v.number.toLowerCase() && (!rec || c.id !== rec.id))) e.number = "Another contract already uses this number.";
        return e;
      },
      onSubmit: v => {
        if (v.role !== "Sub") v.prime = "";
        if (rec) A.commit("Contract updated", () => Object.assign(rec, v));
        else A.commit(`Added ${v.number}`, () => A.db.contracts.push(Object.assign({ id: A.uid("c") }, v)));
      }
    });
  };
  A.actions["open-contract"] = id => A.openDetail("contract", id);
  A.actions["new-contract"] = () => A.contractForm(null);
  A.actions["edit-contract"] = id => A.contractForm(A.get("contract", id));
  A.actions["delete-contract"] = id => {
    const c = A.get("contract", id);
    if (!c) return;
    A.confirm({ title: "Delete contract?", message: `Delete <strong>${esc(c.title)}</strong> (${esc(c.number)})?`, onConfirm: () => { if (A.detail && A.detail.id === id) A.closeDetail(); A.commit(`Deleted ${c.number}`, () => { A.db.contracts = A.db.contracts.filter(x => x.id !== id); }); } });
  };
  A.actions["track-recompete"] = id => {
    const c = A.get("contract", id);
    if (!c) return;
    const p = {
      id: A.uid("o"), title: `${c.title} (recompete)`, agency: c.agency, solicitation: "", naics: "", type: "Sources Sought", setAside: "Small Business",
      role: c.role, route: c.vehicle ? "Partner vehicle" : "Open market", vehicle: c.vehicle, prime: c.prime, partners: c.prime ? [c.prime] : [], contacts: [],
      stage: "Identified", owner: c.owner, priority: "High", due: A.isISO(c.end) ? A.addDays(c.end, -90) : A.dayOffset(60), bid: "Pending", bidReason: "",
      incumbent: "Our team (current contract)", notes: `Recompete of ${c.number}.`, created: A.TODAY, closed: "", history: []
    };
    const nums = A.db.pursuits.map(x => (/^SAMPLE-(\d{4})$/.exec(x.solicitation || "") || [])[1]).filter(Boolean).map(Number);
    p.solicitation = "SAMPLE-" + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(4, "0");
    A.addHistory(p, `Created as the recompete for ${c.number}.`);
    A.commit("Recompete pursuit created", () => { A.db.pursuits.unshift(p); c.recompete = p.id; }, { actions: [{ label: "Open", run: () => A.openDetail("pursuit", p.id) }] });
  };

  const pop = c => {
    if (!A.isISO(c.start) || !A.isISO(c.end)) return 0;
    const total = A.utc(c.end) - A.utc(c.start), done = A.utc(A.TODAY) - A.utc(c.start);
    return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
  };
  const status = c => !A.isISO(c.end) ? "Unknown" : A.daysFrom(c.end) < 0 ? "Ended" : A.daysFrom(c.end) <= 365 ? "Ending within 12 months" : "Active";

  A.details.contract = c => {
    const prime = A.get("partner", c.prime), rp = A.get("pursuit", c.recompete);
    const left = A.isISO(c.end) ? A.daysFrom(c.end) : null;
    const body = `
      <div class="detail-top"><span class="badge ${c.role === "Prime" ? "b-blue" : "b-purple"}">${esc(c.role)}</span><span class="badge ${status(c) === "Ended" ? "" : status(c) === "Active" ? "b-green" : "b-amber"}">${esc(status(c))}</span></div>
      <dl class="detail-grid">
        ${row("Number", esc(c.number))}${row("Agency", esc(c.agency))}
        ${row("Parent vehicle", esc(c.vehicle) || "Open market")}${row("Prime", prime ? `<button type="button" class="link-btn" data-action="open-partner" data-id="${prime.id}">${esc(prime.name)}</button>` : c.role === "Prime" ? "We are prime" : "")}
        ${row("Period of performance", `${esc(A.fmtDate(c.start))} to ${esc(A.fmtDate(c.end))}`)}${row("Time left", left === null ? "" : left < 0 ? "Ended" : A.plural(left, "day"))}
        ${row("Owner", esc(A.member(c.owner).name))}
        ${row("Recompete", rp ? `<button type="button" class="link-btn" data-action="open-pursuit" data-id="${rp.id}">${esc(rp.title)}</button> · ${esc(rp.stage)}` : "Not tracked yet")}
      </dl>
      <div style="margin:10px 0 4px"><div class="small muted" style="margin-bottom:4px">${pop(c)}% of the period elapsed</div><div class="bar-track" aria-hidden="true"><span class="bar-fill" style="display:block;--w:${pop(c)}%;--bar:var(--c1)"></span></div></div>
      ${c.notes ? A.section("Notes", `<p class="notes">${esc(c.notes)}</p>`) : ""}`;
    const footer = `<button type="button" class="btn danger-ghost spacer" data-action="delete-contract" data-id="${c.id}">${icon("trash")}Delete</button>
      ${!rp && left !== null && left >= 0 ? `<button type="button" class="btn ghost" data-action="track-recompete" data-id="${c.id}">Track recompete</button>` : ""}
      <button type="button" class="btn" data-action="edit-contract" data-id="${c.id}">${icon("edit")}Edit</button>`;
    return { title: c.title, body, footer };
  };

  A.views.contracts = {
    render(el) {
      const st = S.contracts;
      const cs = A.db.contracts;
      const watch = cs.filter(c => status(c) === "Ending within 12 months").sort(A.byDate("end"));
      el.innerHTML = `
        <div class="page-head"><div><h1>Contracts &amp; recompetes</h1><p>Current task orders and contracts, with a 12-month recompete watch.</p></div>
          <div class="actions"><button type="button" class="btn" data-action="new-contract">${icon("plus")}New contract</button></div></div>
        <section class="card" style="margin-bottom:16px" aria-labelledby="rw"><div class="card-head"><h2 id="rw">Recompete watch <span class="sub">· ending in the next 12 months</span></h2><span class="sub">${A.plural(watch.length, "contract")}</span></div>
          ${watch.length ? `<ul class="rows">${watch.map(c => {
            const rp = A.get("pursuit", c.recompete);
            return `<li><div class="grow"><button type="button" class="title-btn line1" data-action="open-contract" data-id="${c.id}">${esc(c.title)}</button><div class="line2">${esc(c.number)} · ${esc(c.agency)} · ends ${esc(A.fmtDate(c.end))} (${A.plural(A.daysFrom(c.end), "day")})</div></div>
              ${rp ? `<button type="button" class="btn ghost sm" data-action="open-pursuit" data-id="${rp.id}">Recompete: ${esc(rp.stage)}</button>` : `<button type="button" class="btn sm" data-action="track-recompete" data-id="${c.id}">Track recompete</button>`}</li>`;
          }).join("")}</ul>` : A.empty("clock", "No recompetes coming up", "Nothing ends in the next 12 months.", "", true)}</section>
        <div class="toolbar">
          <div class="search-in">${icon("search")}<input type="search" data-filter="q" aria-label="Search contracts" placeholder="Search title, number, agency, vehicle" value="${esc(st.q)}"></div>
          ${A.filterSelect("status", "Status", ["Active", "Ending within 12 months", "Ended"], st.status, "Any status")}
          <button type="button" class="link-btn small" data-clear hidden>Clear filters</button>
          <span class="result-count" id="ct-count" aria-live="polite"></span>
        </div>
        <div id="ct-results"></div>`;
      const update = () => this.results(el);
      A.bindFilters(el.querySelector(".toolbar"), st, update);
      update();
    },
    results(el) {
      const st = S.contracts;
      const list = A.db.contracts.filter(c => (!st.status || status(c) === st.status) && A.matches(st.q, c.title, c.number, c.agency, c.vehicle, A.partnerName(c.prime))).sort(A.byDate("end"));
      el.querySelector("#ct-count").textContent = A.countLabel(list.length, A.db.contracts.length, "contract");
      const box = el.querySelector("#ct-results");
      if (!list.length) {
        box.innerHTML = `<div class="card">${A.db.contracts.length ? A.empty("filter", "No contracts match", "Try clearing a filter or the search.") : A.empty("doc", "No contracts yet", "Add the task orders and contracts the team is performing.", `<button type="button" class="btn" data-action="new-contract">${icon("plus")}New contract</button>`)}</div>`;
        return;
      }
      box.innerHTML = `<div class="table-wrap"><table><caption class="sr-only">Contracts</caption><thead><tr><th scope="col">Contract</th><th scope="col" class="hide-sm">Vehicle and role</th><th scope="col" class="hide-sm">Period of performance</th><th scope="col">Ends</th></tr></thead><tbody>
        ${list.map(c => `<tr><td><button type="button" class="title-btn" data-action="open-contract" data-id="${c.id}">${esc(c.title)}</button><div class="line2">${esc(c.number)} · ${esc(c.agency)}</div></td>
          <td class="hide-sm">${esc(c.vehicle || "Open market")}<div class="line2">${esc(c.role)}${c.prime ? " under " + esc(A.partnerName(c.prime)) : ""}</div></td>
          <td class="hide-sm" style="min-width:150px"><div class="bar-track" aria-hidden="true" style="height:8px"><span class="bar-fill" style="display:block;--w:${pop(c)}%;--bar:${status(c) === "Ended" ? "var(--c6)" : "var(--c1)"}"></span></div><div class="line2">${pop(c)}% elapsed</div></td>
          <td>${status(c) === "Ended" ? `<span class="badge">Ended</span>` : `<span class="when ${A.daysFrom(c.end) <= 180 ? "today" : ""}">${esc(A.fmtDate(c.end))}</span>`}<div class="line2">${status(c) === "Ended" ? esc(A.fmtDate(c.end)) : A.plural(A.daysFrom(c.end), "day") + " left"}</div></td></tr>`).join("")}
        </tbody></table></div>`;
    }
  };

  // ================= reports =================
  const stack = rows => {
    const total = rows.reduce((s, r) => s + r.v, 0);
    if (!total) return `<p class="muted small">No data yet.</p>`;
    return `<div class="stack" role="img" aria-label="${esc(rows.map(r => `${r.label}: ${r.v}`).join(", "))}">${rows.filter(r => r.v).map(r => `<span style="--w:${(r.v / total) * 100}%;--bar:${r.color}" title="${esc(r.label)}: ${r.v}"></span>`).join("")}</div>
      <div class="legend">${rows.map(r => `<span style="--bar:${r.color}">${esc(r.label)} <b>${r.v}</b></span>`).join("")}</div>`;
  };
  const columns = (rows, color) => {
    const max = Math.max(1, ...rows.map(r => r.v));
    return `<div role="img" aria-label="${esc(rows.map(r => `${r.label}: ${r.v}`).join(", "))}"><div class="cols-chart">${rows.map(r => `<div class="c"><b>${r.v}</b><i style="--h:${(r.v / max) * 100}%;--bar:${color}"></i></div>`).join("")}</div>
      <div class="cols-labels">${rows.map(r => `<span>${esc(r.label)}</span>`).join("")}</div></div>`;
  };
  const PALETTE = ["var(--c1)", "var(--c2)", "var(--c4)", "var(--c5)", "var(--c8)", "var(--c3)", "var(--c7)", "var(--c6)"];

  A.views.reports = {
    render(el) {
      const db = A.db;
      const open = db.pursuits.filter(A.isOpen);
      const closed = db.pursuits.filter(p => A.CLOSED.includes(p.stage));
      const won = closed.filter(p => p.stage === "Won").length, lost = closed.filter(p => p.stage === "Lost").length, nob = closed.filter(p => p.stage === "No-bid").length;
      const tot = won + lost + nob;
      const g1 = tot ? (won / tot) * 360 : 0, g2 = tot ? ((won + lost) / tot) * 360 : 0;
      const donut = tot ? `conic-gradient(var(--c5) 0 ${g1}deg, var(--c7) ${g1}deg ${g2}deg, var(--c6) ${g2}deg 360deg)` : "var(--surface-3)";
      const rate = won + lost ? Math.round((won / (won + lost)) * 100) : null;
      const byAgency = A.unique(open.map(p => p.agency)).map(a => ({ label: a, v: open.filter(p => p.agency === a).length })).sort((a, b) => b.v - a.v);
      const weeks = Array.from({ length: 8 }, (_, i) => {
        const from = i * 7, to = from + 6;
        return { label: i === 0 ? "This wk" : `+${i}w`, v: open.filter(p => p.stage !== "Submitted" && A.isISO(p.due) && A.daysFrom(p.due) >= from && A.daysFrom(p.due) <= to).length };
      });
      const quarters = (() => {
        const out = [];
        let fq = A.fiscalQuarter(A.TODAY);
        for (let i = 0; i < 8; i++) {
          const label = `FY${String(fq.fy).slice(2)} Q${fq.q}`;
          out.push({ label: `Q${fq.q} FY${String(fq.fy).slice(2)}`, v: db.contracts.filter(c => A.isISO(c.end) && A.daysFrom(c.end) >= 0 && A.fiscalQuarter(c.end).label === label).length });
          fq = fq.q === 4 ? { fy: fq.fy + 1, q: 1 } : { fy: fq.fy, q: fq.q + 1 };
        }
        return out;
      })();
      const since = A.dayOffset(-30);
      const people = db.team.map(m => {
        const mine = db.followups.filter(f => f.owner === m.id);
        const openN = mine.filter(f => !f.done).length, late = mine.filter(A.isLate).length;
        const done30 = mine.filter(f => f.done && (f.doneOn || f.due) >= since).length;
        const touches = db.contacts.reduce((s, c) => s + (c.log || []).filter(l => l.by === m.id && l.d >= since).length, 0);
        const onTime = openN + done30 ? Math.round(((openN - late + done30) / (openN + done30)) * 100) : 100;
        return { m, openN, late, done30, touches, onTime, pursuits: open.filter(p => p.owner === m.id).length };
      });

      el.innerHTML = `
        <div class="page-head"><div><h1>Reports</h1><p>Computed from the current sample records. Edits elsewhere update these charts.</p></div>
          <div class="actions"><button type="button" class="btn ghost" data-action="edit-profile">${icon("sliders")}Our profile (match scoring)</button><button type="button" class="btn ghost" id="print-btn">${icon("print")}Print</button></div></div>
        <div class="grid g2">
          <section class="card" aria-labelledby="r1"><div class="card-head"><h2 id="r1">Open pursuits by stage</h2><span class="sub">${open.length} open</span></div>
            ${open.length ? A.bars(A.OPEN.map(s => ({ label: s, v: open.filter(p => p.stage === s).length, color: A.STAGE_COLOR[s] }))) : `<p class="muted small">No open pursuits.</p>`}</section>
          <section class="card" aria-labelledby="r2"><div class="card-head"><h2 id="r2">Decisions and outcomes</h2><span class="sub">all closed pursuits</span></div>
            <div class="donut-wrap"><div class="donut" style="--g:${donut}" role="img" aria-label="Won ${won}, lost ${lost}, no-bid ${nob}"><b>${rate === null ? "–" : rate + "%"}<small>win rate</small></b></div>
              <div class="legend" style="flex-direction:column;margin:0"><span style="--bar:var(--c5)">Won <b>${won}</b></span><span style="--bar:var(--c7)">Lost <b>${lost}</b></span><span style="--bar:var(--c6)">No-bid <b>${nob}</b></span></div></div></section>
          <section class="card" aria-labelledby="r3"><div class="card-head"><h2 id="r3">Response deadlines, next 8 weeks</h2></div>${columns(weeks, "var(--c4)")}</section>
          <section class="card" aria-labelledby="r4"><div class="card-head"><h2 id="r4">Open pursuits by agency</h2></div>${byAgency.length ? A.bars(byAgency.map((r, i) => Object.assign(r, { color: PALETTE[i % PALETTE.length] }))) : `<p class="muted small">No open pursuits.</p>`}</section>
          <section class="card" aria-labelledby="r5"><div class="card-head"><h2 id="r5">How open pursuits reach the customer</h2></div>
            <p class="small muted" style="margin-bottom:6px">Route to market</p>${stack(A.ROUTES.map((r, i) => ({ label: r, v: open.filter(p => p.route === r).length, color: PALETTE[i] })))}
            <p class="small muted" style="margin:14px 0 6px">Prime or sub</p>${stack([{ label: "Prime", v: open.filter(p => p.role === "Prime").length, color: "var(--c1)" }, { label: "Sub", v: open.filter(p => p.role === "Sub").length, color: "var(--c8)" }])}
            <p class="small muted" style="margin:14px 0 6px">Set-aside</p>${stack(A.SET_ASIDES.map((s, i) => ({ label: s, v: open.filter(p => p.setAside === s).length, color: PALETTE[i % PALETTE.length] })).filter(r => r.v))}</section>
          <section class="card" aria-labelledby="r6"><div class="card-head"><h2 id="r6">Partner agreements</h2><span class="sub">${db.partners.length} partners</span></div>
            <p class="small muted" style="margin-bottom:6px">Teaming agreements</p>${stack([["Signed", "var(--c5)"], ["In draft", "var(--c4)"], ["Not started", "var(--c6)"], ["Expired", "var(--c7)"]].map(([t, c]) => ({ label: t, v: db.partners.filter(p => p.ta === t).length, color: c })))}
            <p class="small muted" style="margin:14px 0 6px">NDAs</p>${stack([["On file", "var(--c5)"], ["Requested", "var(--c4)"], ["Not started", "var(--c6)"]].map(([t, c]) => ({ label: t, v: db.partners.filter(p => p.nda === t).length, color: c })))}</section>
          <section class="card" aria-labelledby="r7"><div class="card-head"><h2 id="r7">Contracts ending by fiscal quarter</h2><span class="sub">federal FY, next 8 quarters</span></div>${columns(quarters, "var(--c1)")}</section>
          <section class="card" aria-labelledby="r8"><div class="card-head"><h2 id="r8">Team follow-through</h2><span class="sub">last 30 days</span></div>
            <div class="table-wrap" style="box-shadow:none"><table><caption class="sr-only">Follow-through by person</caption><thead><tr><th scope="col">Person</th><th scope="col" class="num">Open</th><th scope="col" class="num">Overdue</th><th scope="col" class="num">Done</th><th scope="col" class="num">Touches</th><th scope="col" class="num">On track</th></tr></thead><tbody>
              ${people.map(r => `<tr><td>${esc(r.m.name)}<div class="line2">${A.plural(r.pursuits, "open pursuit")}</div></td><td class="num">${r.openN}</td><td class="num">${r.late ? `<span class="when late">${r.late}</span>` : 0}</td><td class="num">${r.done30}</td><td class="num">${r.touches}</td><td class="num">${r.onTime}%</td></tr>`).join("")}
            </tbody></table></div></section>
        </div>`;
      el.querySelector("#print-btn").addEventListener("click", () => window.print());
    }
  };
})();
