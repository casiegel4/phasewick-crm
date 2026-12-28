// Contracts and task orders, shown on pursuit and partner pages and in the Contracts tab of Financials. Data and permissions come from the server. A task order is
// part of its contract, so adding, editing or deleting one needs edit rights on the contract. Loaded after client.js.
(function () {
  "use strict";
  const A = window.App;
  const { esc, icon } = A;
  const { save } = A.ui;
  const actions = A.actions;

  const STATUSES = ["Pending award", "Active", "Option period", "Completed", "Terminated"];
  const TONE = { __proto__: null, "Pending award": "info", Active: "ok", "Option period": "warn", Completed: "neutral", Terminated: "bad" };
  const AMOUNT = /^\$?\s*[\d,]*\.?\d+$/;
  const contracts = () => (A.db && A.db.contracts) || [];
  // Shared formatters (core.js, FOR-28 G13): "$1,250,000" / "$1,250.50" and "Dec 5, 2026".
  const money = v => (v == null || v === "" || !isFinite(Number(v)) ? "" : A.fmtMoney(Number(v)));
  const day = iso => (A.isISO(iso) ? A.fmtDay(iso) : "");
  const span = (a, b) => (a || b ? `${day(a) || "Not set"} to ${day(b) || "Not set"}` : "");
  const byName = (list, label) => (list || []).slice().sort((a, b) => label(a).localeCompare(label(b)));
  const href = (kind, id) => `#/${kind}/${encodeURIComponent(id)}`;
  const dateOrder = (a, b, key) => (A.isISO(a) && A.isISO(b) && b < a ? { [key]: "The end date cannot be before the start date." } : {});
  const amountErr = v => (v && !AMOUNT.test(v) ? "Enter an amount, like 1,250,000." : "");

  // ---------- forms ----------
  const contractForm = (rec, link = {}) => {
    A.formDialog({
      title: rec ? "Edit contract" : "New contract",
      submitLabel: rec ? "Save changes" : "Add contract",
      intro: rec || !A.demoMode() ? "" : "Use made-up details only. This CRM holds fictional data in Phase 1.",
      values: rec ? Object.assign({}, rec, { value: rec.value == null ? "" : String(rec.value) })
        : Object.assign({ number: "", status: "Active", vehicle: "", value: "", popStart: "", popEnd: "", pursuit: "", partner: "", notes: "" }, link),
      fields: [
        { name: "number", label: "Contract number", required: true, max: 60, placeholder: A.demoMode() ? "e.g. SAMPLE-K-0101" : "e.g. K-0101" },
        { name: "status", label: "Status", type: "select", options: STATUSES },
        { name: "vehicle", label: "Contract vehicle", max: 160, list: () => A.unique(contracts().map(c => c.vehicle).concat((A.db.pursuits || []).map(p => p.vehicle))) },
        { name: "value", label: "Value (USD)", max: 24, inputmode: "decimal", placeholder: "1,250,000" },
        { name: "popStart", label: "Period of performance start", type: "date" },
        { name: "popEnd", label: "Period of performance end", type: "date" },
        { name: "pursuit", label: "Pursuit", type: "select", empty: "No pursuit", options: () => byName(A.db.pursuits, p => p.title).map(p => ({ value: p.id, label: p.title })) },
        { name: "partner", label: "Partner", type: "select", empty: "No partner", options: () => byName(A.db.partners, p => p.name).map(p => ({ value: p.id, label: p.name })) },
        { name: "notes", label: "Notes", type: "textarea", full: true, max: 2000 }
      ],
      validate: v => Object.assign(v.pursuit || v.partner ? {} : { pursuit: "Put the contract under a pursuit, a partner, or both." },
        amountErr(v.value) ? { value: amountErr(v.value) } : {}, dateOrder(v.popStart, v.popEnd, "popEnd")),
      onSubmit: v => {
        save(rec ? A.api("PUT", `/api/contracts/${encodeURIComponent(rec.id)}`, v) : A.api("POST", "/api/contracts", v), rec ? "Contract saved" : `Added ${v.number}`);
        return false;
      }
    });
  };

  const orderForm = (contract, rec) => {
    A.formDialog({
      title: rec ? "Edit task order" : `New task order on ${contract.number}`,
      submitLabel: rec ? "Save changes" : "Add task order",
      values: rec ? Object.assign({}, rec, { value: rec.value == null ? "" : String(rec.value) }) : { number: "", title: "", value: "", startDate: "", endDate: "" },
      fields: [
        { name: "number", label: "Task order number", required: true, max: 60, placeholder: A.demoMode() ? "e.g. SAMPLE-TO-0101" : "e.g. TO-0101" },
        { name: "value", label: "Value (USD)", max: 24, inputmode: "decimal", placeholder: "250,000" },
        { name: "title", label: "Title", full: true, max: 200 },
        { name: "startDate", label: "Start", type: "date" },
        { name: "endDate", label: "End", type: "date" }
      ],
      validate: v => Object.assign(amountErr(v.value) ? { value: amountErr(v.value) } : {}, dateOrder(v.startDate, v.endDate, "endDate")),
      onSubmit: v => {
        const base = `/api/contracts/${encodeURIComponent(contract.id)}/task-orders`;
        save(rec ? A.api("PUT", `${base}/${encodeURIComponent(rec.id)}`, v) : A.api("POST", base, v), rec ? "Task order saved" : `Added ${v.number}`);
        return false;
      }
    });
  };

  const findOrder = (contractId, id) => { const c = A.get("contract", contractId); return c ? [c, (c.taskOrders || []).find(o => o.id === id)] : [null, null]; };
  actions["contract-new"] = (id, el) => {
    const d = (el && el.dataset) || {}, link = {};
    for (const k of ["pursuit", "partner"]) if (d[k]) link[k] = d[k];
    contractForm(null, link);
  };
  actions["contract-edit"] = id => { const c = A.get("contract", id); if (c) contractForm(c); };
  actions["contract-delete"] = id => {
    const c = A.get("contract", id);
    if (!c) return;
    const n = (c.taskOrders || []).length;
    A.confirm({
      title: "Delete contract?",
      message: `Delete <strong>${esc(c.number)}</strong>${n ? ` and its ${esc(A.plural(n, "task order"))}` : ""}? This is recorded in the activity log.`,
      // G11: held behind an Undo toast (task orders go with it on commit).
      onConfirm: () => A.ui.deleteLater({ kind: "contract", id, url: `/api/contracts/${encodeURIComponent(id)}`, label: `Contract ${c.number}` })
    });
  };
  actions["to-new"] = id => { const c = A.get("contract", id); if (c) orderForm(c, null); };
  actions["to-edit"] = (id, el) => { const [c, o] = findOrder(el && el.dataset.contract, id); if (c && o) orderForm(c, o); };
  actions["to-delete"] = (id, el) => {
    const [c, o] = findOrder(el && el.dataset.contract, id);
    if (!c || !o) return;
    A.confirm({
      title: "Delete task order?",
      message: `Delete task order <strong>${esc(o.number)}</strong> from ${esc(c.number)}? This is recorded in the activity log.`,
      onConfirm: () => save(A.api("DELETE", `/api/contracts/${encodeURIComponent(c.id)}/task-orders/${encodeURIComponent(o.id)}`), `Deleted ${o.number}`)
    });
  };

  // ---------- record page card ----------
  const iconBtn = (action, id, ic, label, extra = "") => `<button type="button" class="icon-btn sm bare" data-action="${esc(action)}" data-id="${esc(id)}"${extra} aria-label="${esc(label)}" title="${esc(label.split(":")[0])}">${icon(ic)}</button>`;
  const ordersHTML = (c, canEdit) => {
    const list = (c.taskOrders || []).slice().sort(A.byDate("startDate"));
    if (!list.length) return `<p class="muted small ct-none">No task orders yet.</p>`;
    return `<div class="table-wrap ct-orders"><table class="to-table"><caption class="sr-only">${esc(`Task orders on ${c.number}`)}</caption>
      <thead><tr><th scope="col">Task order</th><th scope="col" class="num">Value</th><th scope="col" class="hide-sm">Dates</th>${canEdit ? '<th scope="col" class="act"><span class="sr-only">Actions</span></th>' : ""}</tr></thead>
      <tbody>${list.map(o => `<tr><td><span class="mono">${esc(o.number)}</span>${o.title ? `<div class="line2">${esc(o.title)}</div>` : ""}</td><td class="num">${esc(money(o.value))}</td>
        <td class="hide-sm small">${esc(span(o.startDate, o.endDate))}</td>
        ${canEdit ? `<td class="act"><div class="act-row">${iconBtn("to-edit", o.id, "edit", `Edit task order: ${o.number}`, ` data-contract="${esc(c.id)}"`)}${iconBtn("to-delete", o.id, "trash", `Delete task order: ${o.number}`, ` data-contract="${esc(c.id)}"`)}</div></td>` : ""}</tr>`).join("")}</tbody></table></div>`;
  };
  const itemHTML = (c, field) => {
    const canEdit = A.can("edit", c), canDel = A.can("delete", c);
    const other = field === "pursuit" ? A.get("partner", c.partner) : A.get("pursuit", c.pursuit);
    const otherLink = other ? `<div class="line2">${field === "pursuit" ? "Partner" : "Pursuit"}: <a href="${esc(href(field === "pursuit" ? "partner" : "pursuit", other.id))}">${esc(other.name || other.title)}</a></div>` : "";
    const total = (c.taskOrders || []).reduce((n, o) => n + (Number(o.value) || 0), 0);
    return `<li class="ct-item" data-id="${esc(c.id)}"><div class="grow">
        <div class="ct-head"><span class="line1 mono">${esc(c.number)}</span>${A.ui.tag(c.status, { tone: TONE[c.status], plain: !TONE[c.status] })}</div>
        <div class="line2">${esc([c.vehicle, money(c.value), span(c.popStart, c.popEnd) && `PoP ${span(c.popStart, c.popEnd)}`].filter(Boolean).join(" · ")) || '<span class="muted">No details yet</span>'}</div>
        ${otherLink}${c.notes ? `<div class="line2 ct-notes">${esc(c.notes)}</div>` : ""}
        ${ordersHTML(c, canEdit)}
        ${(c.taskOrders || []).length ? `<p class="small muted">${esc(`${A.plural(c.taskOrders.length, "task order")}, ${money(total) || "$0"} in total`)}</p>` : ""}
        ${canEdit ? `<button type="button" class="btn ghost sm" data-action="to-new" data-id="${esc(c.id)}">${icon("plus")}Add task order</button>` : ""}
      </div>
      <div class="act-row">${canEdit ? iconBtn("contract-edit", c.id, "edit", `Edit contract: ${c.number}`) : ""}${canDel ? iconBtn("contract-delete", c.id, "trash", `Delete contract: ${c.number}`) : ""}</div></li>`;
  };

  /** The "Contracts and task orders" card for a pursuit (field "pursuit") or partner (field "partner") page. */
  A.contractsCard = (field, rec) => {
    const list = contracts().filter(c => c[field] === rec.id).sort((a, b) => String(b.popEnd).localeCompare(String(a.popEnd)) || a.number.localeCompare(b.number));
    const add = A.can("create") ? `<button type="button" class="btn ghost sm ct-add" data-action="contract-new" data-${field}="${esc(rec.id)}">${icon("plus")}Add contract</button>` : "";
    const body = list.length ? `<ul class="rows ct-list">${list.map(c => itemHTML(c, field)).join("")}</ul>` : `<p class="muted small">No contracts for this ${esc(field)}.</p>`;
    return A.ui.card({ id: "rec-contracts", title: "Contracts and task orders", bodyHtml: body + add, collapsible: true, sub: A.plural(list.length, "contract") });
  };

  // ---------- Contracts tab on the Financials page ----------
  const isLive = c => c.status === "Active" || c.status === "Option period";
  const fullDay = iso => (A.isISO(iso) ? A.fmtDate(iso, { year: "numeric" }) || iso : "");
  /** Every contract: three number cards, then a table. Each opens on the pursuit or partner it belongs to. */
  A.contractsPage = () => {
    const list = contracts().slice().sort((a, b) => isLive(b) - isLive(a) || String(a.popEnd || "9999").localeCompare(String(b.popEnd || "9999")) || String(a.number).localeCompare(String(b.number)));
    const add = A.can("create") ? `<button type="button" class="btn ghost" data-action="contract-new">${icon("plus")}Add contract</button>` : "";
    if (!list.length) return `<div class="card">${A.ui.empty("doc", "No contracts yet", "Contracts you win or join as a sub show here with their task orders.", add)}</div>`;
    const live = list.filter(isLive), orders = list.reduce((n, c) => n + (c.taskOrders || []).length, 0);
    const next = live.filter(c => A.isISO(c.popEnd) && c.popEnd >= A.TODAY).sort((a, b) => a.popEnd.localeCompare(b.popEnd))[0];
    const tile = (label, value, hint) => `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="hint">${esc(hint)}</div></div>`;
    const link = (kind, rec) => `<a class="rec-link" href="${esc(href(kind, rec.id))}">${esc(rec.title || rec.name)}</a>`;
    const rows = list.map(c => {
      const pursuit = A.get("pursuit", c.pursuit), partner = A.get("partner", c.partner), n = (c.taskOrders || []).length;
      const home = pursuit ? href("pursuit", pursuit.id) : partner ? href("partner", partner.id) : "";
      const canEdit = A.can("edit", c), canDel = A.can("delete", c);
      return `<tr><td>${home ? `<a class="rec-link" href="${esc(home)}">${esc(c.number)}</a>` : `<strong>${esc(c.number)}</strong>`}<div class="line2">${esc([c.vehicle, A.plural(n, "task order")].filter(Boolean).join(" · "))}</div></td>
        <td data-label="Pursuit">${pursuit ? `${link("pursuit", pursuit)}${pursuit.agency ? `<div class="line2">${esc(pursuit.agency)}</div>` : ""}` : '<span class="muted">None</span>'}</td>
        <td data-label="Partner">${partner ? link("partner", partner) : '<span class="muted">None</span>'}</td>
        <td class="num" data-label="Value">${esc(money(c.value)) || '<span class="muted">Not set</span>'}</td>
        <td data-label="Period">${c.popStart || c.popEnd ? esc(`${fullDay(c.popStart) || "Not set"} to ${fullDay(c.popEnd) || "not set"}`) : '<span class="muted">Not set</span>'}</td>
        <td data-label="Status">${A.ui.tag(c.status, { tone: TONE[c.status], plain: !TONE[c.status] })}</td>
        <td class="act"><div class="act-row">${canEdit ? iconBtn("contract-edit", c.id, "edit", `Edit contract: ${c.number}`) : ""}${canDel ? iconBtn("contract-delete", c.id, "trash", `Delete contract: ${c.number}`) : ""}</div></td></tr>`;
    }).join("");
    return `<div class="tiles ct-tiles">${tile("Active contracts", A.fmtNum(live.length), `of ${A.plural(list.length, "contract")}`)}${tile("Task orders", A.fmtNum(orders), "across all contracts")}${tile("Next period ends", next ? fullDay(next.popEnd) : "None", next ? next.number : "No active contract has an end date ahead")}</div>
      <div class="table-wrap table-card"><table class="list-table ct-table"><caption class="sr-only">Contracts, active first, soonest end date first. Select a number to open its pursuit or partner.</caption>
        <thead><tr><th scope="col">Contract</th><th scope="col">Pursuit</th><th scope="col">Partner</th><th scope="col" class="num">Value</th><th scope="col">Period</th><th scope="col">Status</th><th scope="col" class="act"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>
      ${add ? `<div class="block-gap">${add}</div>` : ""}`;
  };
})();
