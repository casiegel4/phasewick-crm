// Dashboard widgets (App.dashWidgets): every block a Home dashboard can hold, the ready-made dashboards built from them,
// the filters, and the grouping behind widgets people build themselves (dash-builder.js previews through the same code).
// Records come from the data the page already has (App.db). Three widgets ask the server once they are on the page: the
// value history (GET /api/pipeline-history), the roadmap (GET /api/roadmap) and recent activity (GET /api/dashboard).
// Pursuits without a counted value ($1 placeholders) are never added to a money figure; the widget says how many there are.
// Loaded after home.js, whose list and table pieces (App.homeParts) are reused. All server and user text goes through esc().
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc, icon } = A;

  const WIDTHS = [[3, "Quarter"], [4, "Third"], [6, "Half"], [8, "Two thirds"], [12, "Full"]];
  const GROUPS = ["Numbers", "Charts", "Lists", "Groups", "Roadmap", "Financials"];
  const n0 = v => Number(v) || 0;
  const num = v => (A.fmtNum ? A.fmtNum(n0(v)) : String(n0(v)));
  const money = v => (A.charts && A.charts.compactMoney ? A.charts.compactMoney(n0(v)) : `$${Math.round(n0(v))}`);
  const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
  const day = iso => (A.fmtDate ? A.fmtDate(iso, { year: undefined }) : iso) || iso;
  const isISO = s => !!(A.isISO ? A.isISO(s) : /^\d{4}-\d{2}-\d{2}$/.test(s || ""));

  // ---------- records and filters ----------
  const CLOSED = () => A.CLOSED || ["Won", "Lost", "No-bid"];
  const isOpen = p => (A.isOpen ? A.isOpen(p) : !CLOSED().includes(p.stage));
  const responded = p => (A.RESPONDED || []).includes(p.stage);
  const valued = p => !!(p.valuation && !p.valuation.placeholder);
  const valueOf = p => (valued(p) ? n0(p.valuation.value) : 0);
  const weightedOf = p => (valued(p) ? n0(p.weightedValue) : 0);
  const scoreOf = p => n0(p.score && p.score.total);
  const sum = (list, f) => list.reduce((t, p) => t + f(p), 0);
  const forecast = p => { const d = (p.forecast && p.forecast.date) || p.awardDate || p.due || ""; return isISO(d) ? d : ""; };
  // Federal fiscal quarter of a day: { fy, q, n } where n counts quarters so neighbors differ by one.
  const fq = iso => {
    const y = +iso.slice(0, 4), m = +iso.slice(5, 7), fy = m >= 10 ? y + 1 : y, q = Math.floor(((m + 2) % 12) / 3) + 1;
    return { fy, q, n: fy * 4 + q - 1 };
  };
  const fqLabel = n => `Q${(n % 4) + 1} FY${String(Math.floor(n / 4)).slice(2)}`;
  const inPeriod = (iso, period) => {
    if (!period) return true;
    if (!iso) return false;
    const a = fq(iso), now = fq(A.TODAY);
    if (period === "fy") return a.fy === now.fy;
    if (period === "nextfy") return a.fy === now.fy + 1;
    if (period === "fq") return a.n === now.n;
    if (period === "90d") { const d = A.daysFrom(iso); return d >= 0 && d <= 90; }
    return true;
  };
  const ownerKey = id => (A.ownerKey ? A.ownerKey(id) : String(id == null ? "" : id));
  function filters(list, f = {}) {
    return (list || []).filter(p => (!f.owner || ownerKey(p.owner) === ownerKey(f.owner)) && (!f.role || p.role === f.role)
      && (!f.client || String(p.client_id == null ? "" : p.client_id) === String(f.client)) && inPeriod(f.period ? forecast(p) : "", f.period));
  }
  function filterOptions() {
    const db = A.db || {};
    const byLabel = (a, b) => a.label.localeCompare(b.label);
    return {
      owner: A.ownerOpts ? A.ownerOpts() : (db.team || []).map(m => ({ value: String(m.id), label: String(m.name) })).sort(byLabel),
      role: [{ value: "Prime", label: "Prime" }, { value: "Sub", label: "Sub" }],
      period: [{ value: "fy", label: "This fiscal year" }, { value: "nextfy", label: "Next fiscal year" }, { value: "fq", label: "This fiscal quarter" }, { value: "90d", label: "Next 90 days" }],
      client: db.clientsEnabled ? (db.clients || []).map(c => ({ value: String(c.id), label: String(c.name) })).sort(byLabel) : []
    };
  }
  // `history` keeps every filter but the period: a period is about future award dates, so it would empty "won in the last
  // 12 months" and "closed each week".
  function context(f) {
    const flt = {};
    for (const k of ["owner", "role", "period", "client"]) if (f && f[k]) flt[k] = f[k];
    const all = ((A.db && A.db.pursuits) || []).filter(p => !p.archivedAt);
    const pursuits = filters(all, flt);
    return { pursuits, open: pursuits.filter(isOpen), history: filters(all, { ...flt, period: "" }), filters: flt, team: !A.can || !!A.can("viewTeam") };
  }
  // Follow-ups, replies, contracts and roadmap items follow the pursuit they belong to; a follow-up or reply has its own owner.
  function linked(list, key, ctx, ownOwner) {
    const f = ctx.filters, byPursuit = !!(f.role || f.period || f.client || (f.owner && !ownOwner));
    const ids = byPursuit ? new Set(ctx.pursuits.map(p => String(p.id))) : null;
    return (list || []).filter(r => (!ownOwner || !f.owner || ownerKey(r.ownerUser != null ? r.ownerUser : r.owner) === ownerKey(f.owner)) && (!ids || ids.has(String(r[key] || ""))));
  }
  // The same counts GET /api/dashboard makes, from the filtered records.
  function counts(ctx) {
    const db = A.db || {}, due30 = ctx.open.filter(p => !responded(p) && isISO(p.due) && A.daysFrom(p.due) >= 0 && A.daysFrom(p.due) <= 30);
    const fus = linked(db.followups, "pursuit", ctx, true).filter(x => !x.done);
    const rbs = linked(db.responses, "pursuit", ctx, true).filter(r => r.status !== "Sent" && r.status !== "Skipped");
    const yearAgo = A.addDays(A.TODAY, -365), ended = ctx.history.filter(p => (p.stage === "Won" || p.stage === "Lost") && (p.closed || "") >= yearAgo);
    const won = ended.filter(p => p.stage === "Won").length;
    return {
      openPursuits: ctx.open.length, prime: ctx.open.filter(p => p.role === "Prime").length, sub: ctx.open.filter(p => p.role === "Sub").length,
      due30: due30.length, dueThisWeek: due30.filter(p => A.daysFrom(p.due) <= 7).length,
      followupsOverdue: fus.filter(x => isISO(x.due) && x.due < A.TODAY).length, followupsOpen: fus.length,
      respondOpen: rbs.length, respondUrgent: rbs.filter(r => ["late", "soon"].includes(A.respondCountdown ? A.respondCountdown(r).level : "")).length,
      won, lost: ended.length - won, winRate: ended.length ? Math.round((won / ended.length) * 100) : null
    };
  }
  const stageRows = open => {
    const names = (A.OPEN || []).slice();
    open.forEach(p => { if (!names.includes(p.stage)) names.push(p.stage); });
    return names.map(stage => { const l = open.filter(p => p.stage === stage); return { stage, open: true, count: l.length, value: sum(l, valueOf) }; });
  };

  // ---------- pieces ----------
  let seq = 0;
  const link = (href, text) => `<a class="iq-link" href="${esc(href)}">${esc(text)}</a>`;
  const empty = (title, text) => `<div class="iq-empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;
  const noOpen = ctx => empty("No open pursuits here", Object.keys(ctx.filters).length ? "Try clearing a filter." : ctx.team ? "Add a pursuit to fill this in." : "Your role shows only pursuits you created or are assigned to.");
  const loading = what => `<p class="iq-empty dash-loading" role="status">Loading ${esc(what)}…</p>`;
  const note = text => (text ? `<p class="dash-note">${esc(text)}</p>` : "");
  const notValued = list => { const n = list.filter(p => !valued(p)).length; return n ? `${num(n)} not valued` : ""; };
  function card(cls, title, sub, body, act, flush) {
    const id = `dash-t${++seq}`;
    return `<section class="iq-card dash-card ${esc(cls)}" aria-labelledby="${esc(id)}"><div class="iq-card-head"><div><h2 class="iq-card-title" id="${esc(id)}">${esc(title)}</h2>${sub ? `<p class="iq-card-sub">${esc(sub)}</p>` : ""}</div>${act ? `<div class="iq-card-actions">${act}</div>` : ""}</div><div class="iq-card-body${flush ? " flush" : ""}" data-dash-body>${body}</div></section>`;
  }
  function numberCard(title, value, hint, href, late) {
    const id = `dash-t${++seq}`;
    return `<section class="${esc(`iq-card dash-card dash-num${late ? " is-late" : ""}`)}" aria-labelledby="${esc(id)}"><h2 id="${esc(id)}">${href ? `<a href="${esc(href)}">${esc(title)}</a>` : esc(title)}</h2>${late ? `<span class="dash-num-i" aria-hidden="true">${icon("timer")}</span>` : ""}<p class="dash-num-v">${esc(value)}</p><p class="dash-num-h">${esc(hint)}</p></section>`;
  }
  const pursuitBtn = p => `<button type="button" class="iq-cell-title" data-action="open-pursuit" data-id="${esc(p.id)}">${esc(p.title || "Untitled pursuit")}</button>`;
  const ownerName = id => (id && A.member ? A.member(id).name : "") || "No owner";
  const tip = (title, value, meta, cls) => `data-chart-tip-title="${esc(title)}" data-chart-tip-value="${esc(value)}" data-chart-tip-meta="${esc(meta)}" data-chart-tip-swatch="${esc(cls)}"`;
  const legend = items => `<ul class="dash-legend">${items.map(([label, cls]) => `<li><span class="${esc(`dash-sw ${cls}`)}" aria-hidden="true"></span>${esc(label)}</li>`).join("")}</ul>`;
  const srTable = (caption, heads, rows) => `<div class="sr-only"><table><caption>${esc(caption)}</caption><thead><tr>${heads.map(h => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => (i ? `<td>${esc(c)}</td>` : `<th scope="row">${esc(c)}</th>`)).join("")}</tr>`).join("")}</tbody></table></div>`;
  // Round axis steps: four or five lines from zero, whole numbers for counts.
  function ticks(max, whole) {
    const top = max > 0 ? max : 1, raw = top / 4, mag = 10 ** Math.floor(Math.log10(raw));
    let step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw * 0.999);
    if (whole) step = Math.max(1, Math.ceil(step));
    const out = [0];
    while (out[out.length - 1] < top * 0.999) out.push(out[out.length - 1] + step);
    return out;
  }
  const axis = (ts, fmt) => { const top = ts[ts.length - 1]; return {
    labels: `<div class="dash-y" aria-hidden="true">${ts.map(t => `<span style="bottom:${esc((t / top) * 100)}%">${esc(fmt(t))}</span>`).join("")}</div>`,
    lines: ts.map(t => `<span class="${t ? "dash-gl" : "dash-gl is-base"}" style="bottom:${esc((t / top) * 100)}%"></span>`).join(""), top }; };

  // Columns. series: [{ label, cls, values }]. The value is printed over each column (over the first, tallest series only on a phone).
  function columns({ caption, labels, series, fmt, whole, first }) {
    const ax = axis(ticks(Math.max(...series.flatMap(s => s.values)), whole), fmt);
    const groups = labels.map((l, i) => `<div class="dash-col">${series.map((s, si) => {
      const v = s.values[i];
      return `<span class="${esc(`dash-bar ${v ? s.cls : "is-zero"}`)}" style="height:${esc(Math.max(0, (v / ax.top) * 100))}%" tabindex="0" role="img" aria-label="${esc(`${l}, ${s.label}: ${fmt(v)}`)}" ${tip(l, fmt(v), s.label, s.cls)}><span class="${esc(`dash-bar-v${si ? " is-extra" : ""}`)}" aria-hidden="true">${esc(v || series.length === 1 ? fmt(v) : "")}</span></span>`;
    }).join("")}</div>`).join("");
    return `${series.length > 1 ? legend(series.map(s => [s.label, s.cls])) : ""}<div class="${esc(`dash-cols${labels.some(l => l.length > 8) ? " is-long" : labels.length > 6 ? " is-many" : ""}`)}"><div class="dash-plot-row">${ax.labels}<div class="dash-plot">${ax.lines}<div class="dash-col-row">${groups}</div></div></div><div class="dash-x" aria-hidden="true">${labels.map(l => `<span title="${esc(l)}">${esc(l)}</span>`).join("")}</div></div>${srTable(caption, [first || "Group", ...series.map(s => s.label)], labels.map((l, i) => [l, ...series.map(s => fmt(s.values[i]))]))}`;
  }
  // Horizontal bars, one color, with the value beside each.
  function bars({ caption, rows, fmt, cls = "dash-c-main", first, value }) {
    const max = Math.max(1e-9, ...rows.map(r => r.value));
    return `<ul class="dash-hbars">${rows.map(r => `<li><span class="dash-hb-k">${esc(r.label)}</span><span class="dash-hb-t" tabindex="0" role="img" aria-label="${esc(`${r.label}: ${fmt(r.value)}`)}" ${tip(r.label, fmt(r.value), plural(r.count, "pursuit"), cls)}><span class="${esc(cls)}" style="width:${esc(r.value > 0 ? Math.max(1, (r.value / max) * 100) : 0)}%"></span></span><span class="dash-hb-v" aria-hidden="true">${esc(fmt(r.value))}</span></li>`).join("")}</ul>${srTable(caption, [first, value], rows.map(r => [r.label, fmt(r.value)]))}`;
  }
  // Lines over time. points: [{ x: 0..1, label, values }]. Hovering anywhere shows the nearest point; dots only when they fit.
  function lines({ caption, points, series, fmt, whole, xLabels }) {
    const ax = axis(ticks(Math.max(...points.flatMap(p => p.values)), whole), fmt);
    const y = v => 100 - (v / ax.top) * 100, few = points.length <= 14;
    const path = si => points.map(p => `${Math.round(p.x * 1e4) / 100},${Math.round(y(p.values[si]) * 100) / 100}`).join(" ");
    const svg = points.length > 1 ? `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${series.map((s, si) => `<polyline class="${esc(`dash-line ${s.cls}`)}" points="${esc(path(si))}"/>`).join("")}</svg>` : "";
    const dots = (few ? points : points.slice(-1)).map(p => series.map((s, si) => `<span class="${esc(`dash-dot ${s.cls}${points.length === 1 ? " is-only" : ""}`)}" style="left:${esc(p.x * 100)}%;top:${esc(y(p.values[si]))}%"></span>`).join("")).join("");
    const hits = points.map((p, i) => {
      const a = i ? (points[i - 1].x + p.x) / 2 : 0, b = i < points.length - 1 ? (p.x + points[i + 1].x) / 2 : 1;
      const text = series.map((s, si) => `${s.label} ${fmt(p.values[si])}`).join(", ");
      return `<span class="dash-hit" style="left:${esc(a * 100)}%;width:${esc((b - a) * 100)}%"${few ? ` tabindex="0" role="img" aria-label="${esc(`${p.label}: ${text}`)}"` : ""} ${tip(p.label, text, "", "")}></span>`;
    }).join("");
    return `${series.length > 1 ? legend(series.map(s => [s.legend || s.label, s.cls])) : ""}<div class="dash-cols"><div class="dash-plot-row">${ax.labels}<div class="dash-plot is-line">${ax.lines}${svg}${dots}${hits}</div></div><div class="dash-x is-line" aria-hidden="true">${xLabels.map(l => `<span class="${l.x <= 0.02 ? "is-start" : l.x >= 0.98 ? "is-end" : ""}" style="left:${esc(l.x * 100)}%">${esc(l.label)}</span>`).join("")}</div></div>${srTable(caption, ["Date", ...series.map(s => s.label)], points.map(p => [p.label, ...p.values.map(fmt)]))}`;
  }
  const part = (name, ...args) => {
    const f = A.homeParts && A.homeParts[name];
    return typeof f === "function" ? f(...args) : empty("This could not load", "Reload the page to try again.");
  };

  // The six-week board reads App.db.pursuits itself, so it is handed the filtered list for the length of the call.
  function weeks(ctx) {
    const db = A.db;
    A.db = { ...db, pursuits: ctx.open };
    try { return part("weekBoard"); } finally { A.db = db; }
  }

  // ---------- grouping (also the builder's preview) ----------
  const SHOW = { __proto__: null, weighted: "Weighted value", value: "Total value", count: "Number of pursuits" };
  const SPLIT = { __proto__: null, stage: "Stage", owner: "Owner", agency: "Agency", quarter: "Award quarter", role: "Role", none: "" };
  const SHOW_CLS = { __proto__: null, weighted: "dash-c-weighted", value: "dash-c-total", count: "dash-c-main" };
  const measure = { __proto__: null, weighted: weightedOf, value: valueOf, count: () => 1 };
  function custom(opts, ctx) {
    const o = opts || {}, show = SHOW[o.show] ? o.show : "count", split = o.split in SPLIT ? o.split : "none";
    const list = ctx.open.filter(p => o.only === "prime" ? p.role === "Prime" : o.only === "sub" ? p.role === "Sub" : true);
    const keyOf = p => {
      if (split === "stage") return [p.stage, p.stage || "No stage"];
      if (split === "owner") return [ownerKey(p.owner), ownerName(p.owner)];
      if (split === "agency") return [p.agency || "", p.agency || "No agency"];
      if (split === "role") return [p.role || "", p.role || "No role"];
      if (split === "quarter") { const d = forecast(p); return d ? [String(fq(d).n), fqLabel(fq(d).n)] : ["", "No date"]; }
      return ["all", "All pursuits"];
    };
    const map = new Map();
    for (const p of list) { const [key, label] = keyOf(p); if (!map.has(key)) map.set(key, { key, label, value: 0, count: 0, items: [] }); map.get(key).items.push(p); }
    const rows = [...map.values()];
    rows.forEach(r => { r.count = r.items.length; r.value = sum(r.items, measure[show]); const by = show === "weighted" ? weightedOf : valueOf; r.items.sort((a, b) => by(b) - by(a) || String(a.title).localeCompare(String(b.title))); });
    const stages = A.OPEN || [], at = k => { const i = stages.indexOf(k); return i < 0 ? 99 : i; };
    rows.sort(split === "stage" ? (a, b) => at(a.key) - at(b.key) : split === "quarter" ? (a, b) => (a.key ? +a.key : Infinity) - (b.key ? +b.key : Infinity)
      : (a, b) => b.value - a.value || b.count - a.count || a.label.localeCompare(b.label));
    return { rows, total: sum(rows, r => r.value), format: show === "count" ? num : money, show, split, notValued: show === "count" ? 0 : list.filter(p => !valued(p)).length };
  }
  // Past `max` groups the rest become one "Other" row, so a chart stays readable.
  function capRows(rows, max) {
    if (rows.length <= max) return rows;
    const rest = rows.slice(max - 1);
    return rows.slice(0, max - 1).concat({ key: "__other", label: `${num(rest.length)} others`, value: sum(rest, r => r.value), count: sum(rest, r => r.count), items: rest.flatMap(r => r.items) });
  }
  const PER_GROUP = 5;
  function groupList(rows, format, avatar, of = valueOf) {
    return `<div class="dash-groups">${rows.map(r => `<div class="dash-group"><h3>${avatar && r.key ? `<span class="avatar" aria-hidden="true">${esc(A.initials ? A.initials(r.label) : "")}</span>` : ""}<span class="grow">${esc(r.label)}</span><span class="dash-count">${esc(num(r.count))}<span class="sr-only"> ${r.count === 1 ? "pursuit" : "pursuits"}</span></span></h3>${format ? `<p class="dash-group-v">${esc(format(r.value))}</p>` : ""}<ul>${r.items.slice(0, PER_GROUP).map(p => `<li>${pursuitBtn(p)}<span class="dash-row-sub"><span>${esc(p.stage)}</span><span>${esc(valued(p) ? money(of(p)) : "Not valued")}</span></span></li>`).join("")}</ul>${r.count > PER_GROUP ? `<p class="dash-more">${link("#/pursuits", `${num(r.count - PER_GROUP)} more in Pursuits`)}</p>` : ""}</div>`).join("")}</div>`;
  }
  function customHtml(w, ctx) {
    const o = w.opts || {}, d = custom(o, ctx), title = o.title || "Your widget";
    const what = [SHOW[d.show], o.as !== "number" && SPLIT[d.split] ? `by ${SPLIT[d.split].toLowerCase()}` : "", o.only === "prime" ? "prime only" : o.only === "sub" ? "sub only" : ""].filter(Boolean).join(", ");
    const missing = d.notValued ? `${num(d.notValued)} not valued` : "";
    const n = sum(d.rows, r => r.count);
    if (o.as === "number") return numberCard(title, d.format(d.total), [what, missing].filter(Boolean).join(", "), "");
    let body;
    if (!d.rows.length) body = noOpen(ctx);
    else if (d.show !== "count" && !d.total && o.as !== "groups") body = empty("No counted value yet", `${plural(n, "open pursuit")}, none with a value. Add values to fill this in.`);
    else if (o.as === "groups") body = groupList(d.rows, d.show === "count" ? null : d.format, d.split === "owner", d.show === "weighted" ? weightedOf : valueOf) + note(missing);
    else if (o.as === "table") body = `<div class="iq-table-wrap"><table class="iq-table"><caption class="sr-only">${esc(title)}</caption><thead><tr><th scope="col">${esc(SPLIT[d.split] || "Group")}</th><th scope="col" class="num">Pursuits</th>${d.show === "count" ? "" : `<th scope="col" class="num">${esc(SHOW[d.show])}</th>`}</tr></thead><tbody>${d.rows.map(r => `<tr><th scope="row">${esc(r.label)}</th><td class="num">${esc(num(r.count))}</td>${d.show === "count" ? "" : `<td class="num">${esc(d.format(r.value))}</td>`}</tr>`).join("")}</tbody><tfoot><tr><th scope="row">Total</th><td class="num">${esc(num(n))}</td>${d.show === "count" ? "" : `<td class="num">${esc(d.format(d.total))}</td>`}</tr></tfoot></table></div>${missing ? `<div class="dash-pad">${note(missing)}</div>` : ""}`;
    else {
      const rows = capRows(d.rows, 8), cls = SHOW_CLS[d.show];
      body = (o.as === "columns" ? columns({ caption: title, first: SPLIT[d.split], labels: rows.map(r => r.label), series: [{ label: SHOW[d.show], cls, values: rows.map(r => r.value) }], fmt: d.format, whole: d.show === "count" })
        : bars({ caption: title, rows, fmt: d.format, cls, first: SPLIT[d.split], value: SHOW[d.show] })) + note(missing);
    }
    return card("dash-custom", title, what, body, "", o.as === "table" && d.rows.length && (d.show === "count" || d.total));
  }

  // ---------- the widgets ----------
  const weekStart = iso => { const wd = new Date(A.utc(iso)).getUTCDay(); return A.addDays(iso, -((wd + 6) % 7)); };
  const R = { __proto__: null };
  R.numbers = ctx => `<section class="dash-card dash-strip" aria-label="Key numbers"><ul class="home-kpis">${part("kpiStrip", { counts: counts(ctx), pipelineByStage: stageRows(ctx.open) })}</ul></section>`;
  R["kpi-open"] = ctx => { const c = counts(ctx); return numberCard("Open pursuits", num(c.openPursuits), `${num(c.prime)} prime, ${num(c.sub)} sub`, "#/pursuits"); };
  R["kpi-value"] = ctx => numberCard("Total value", money(sum(ctx.open, valueOf)), notValued(ctx.open) || `All ${plural(ctx.open.length, "open pursuit")}`, "#/financial");
  R["kpi-weighted"] = ctx => numberCard("Weighted value", money(sum(ctx.open, weightedOf)), ["Value × Pwin × Pgo", notValued(ctx.open)].filter(Boolean).join(", "), "#/financial");
  R["kpi-due30"] = ctx => { const c = counts(ctx); return numberCard("Due in 30 days", num(c.due30), `${num(c.dueThisWeek)} in the next 7 days`, "#/calendar"); };
  R["kpi-urgent"] = ctx => { const c = counts(ctx); return numberCard("Urgent replies", num(c.respondUrgent), `${num(c.respondOpen)} open in Respond-by`, "#/respond", c.respondUrgent > 0); };
  R["kpi-followups"] = ctx => { const c = counts(ctx); return numberCard("Overdue follow-ups", num(c.followupsOverdue), `${num(c.followupsOpen)} open`, "#/followups", c.followupsOverdue > 0); };
  R["kpi-winrate"] = ctx => { const c = counts(ctx); return numberCard("Win rate", c.winRate === null ? "–" : `${num(c.winRate)}%`, c.winRate === null ? "Nothing won or lost in 12 months" : `${num(c.won)} won, ${num(c.lost)} lost in 12 months`, "#/pursuits"); };
  R["kpi-avgmatch"] = ctx => numberCard("Average match score", ctx.open.length ? num(Math.round(sum(ctx.open, scoreOf) / ctx.open.length)) : "–", `Out of 100, ${plural(ctx.open.length, "open pursuit")}`, "#/pursuits");

  R.funnel = ctx => card("dash-funnel", "Pipeline by stage", "count in the bar, total value beside it", ctx.open.length ? part("stageTable", stageRows(ctx.open)) + (notValued(ctx.open) ? `<div class="dash-pad">${note(notValued(ctx.open))}</div>` : "") : noOpen(ctx), link("#/pursuits", "All pursuits"), true);
  R["value-quarter"] = ctx => {
    const dated = ctx.open.filter(p => valued(p) && forecast(p)), sub = "by expected award date", act = link("#/financial", "Financials");
    if (!dated.length) return card("dash-quarter", "Value by fiscal quarter", sub, ctx.open.length ? empty("No counted value yet", "Add values and award dates to pursuits to see this.") : noOpen(ctx), act);
    const at = p => fq(forecast(p)).n, ns = dated.map(at), lo = Math.min(...ns), hi = Math.max(...ns);
    const span = hi - lo + 1, all = span <= 8 ? Array.from({ length: Math.max(span, 1) }, (_, i) => lo + i) : [...new Set(ns)].sort((a, b) => a - b), qs = all.slice(0, 8);
    const of = (n, f) => sum(dated.filter(p => at(p) === n), f);
    const undated = ctx.open.filter(p => valued(p) && !forecast(p)).length, later = dated.filter(p => at(p) > qs[qs.length - 1]).length;
    return card("dash-quarter", "Value by fiscal quarter", sub, columns({ caption: "Value by fiscal quarter", first: "Fiscal quarter", labels: qs.map(fqLabel), fmt: money,
      series: [{ label: "Total value", cls: "dash-c-total", values: qs.map(n => of(n, valueOf)) }, { label: "Weighted by Pwin and Pgo", cls: "dash-c-weighted", values: qs.map(n => of(n, weightedOf)) }] })
      + note([notValued(ctx.open), undated ? `${num(undated)} with no date` : "", later ? `${num(later)} later than shown` : ""].filter(Boolean).join(", ")), act);
  };
  R["value-fy"] = ctx => {
    const map = new Map();
    ctx.open.filter(p => forecast(p)).forEach(p => { const k = fq(forecast(p)).fy; map.set(k, (map.get(k) || 0) + valueOf(p)); });
    return card("dash-fy", "Value by fiscal year", "total value of open pursuits", part("fyBars", [...map].sort((a, b) => a[0] - b[0]).map(([k, v]) => ({ label: `FY${k}`, tcv: v }))) + (notValued(ctx.open) ? `<div class="dash-pad">${note(notValued(ctx.open))}</div>` : ""), link("#/financial", "Financials"), true);
  };
  const upcoming = ctx => ctx.open.filter(p => !responded(p) && isISO(p.due) && p.due >= A.TODAY);
  R["due-weeks"] = ctx => {
    const start = weekStart(A.TODAY), weeks = Array.from({ length: 6 }, (_, i) => A.addDays(start, i * 7)), list = upcoming(ctx);
    const values = weeks.map((w, i) => list.filter(p => p.due >= w && p.due < A.addDays(start, (i + 1) * 7)).length);
    return card("dash-due", "Responses due by week", "open pursuits, week starting", sum(values, v => v) ? columns({ caption: "Responses due by week", first: "Week starting", labels: weeks.map(day), series: [{ label: "Responses due", cls: "dash-c-main", values }], fmt: num, whole: true })
      : empty("Nothing due in the next six weeks", "Pursuits with a response due date show up here."), link("#/calendar", "Calendar"));
  };
  R["agency-bars"] = ctx => {
    const d = custom({ show: "value", split: "agency" }, ctx), rows = capRows(d.rows.filter(r => r.value > 0), 7);
    return card("dash-agency", "Value by agency", "total value of open pursuits", rows.length ? bars({ caption: "Value by agency", rows, fmt: money, first: "Agency", value: "Total value" }) + note(notValued(ctx.open))
      : ctx.open.length ? empty("No counted value yet", "Add values to pursuits to compare agencies.") : noOpen(ctx));
  };
  R["role-share"] = ctx => {
    const of = (role, f) => sum(ctx.open.filter(p => p.role === role), f), np = of("Prime", () => 1), ns = of("Sub", () => 1);
    const block = (title, f, fmt) => {
      const a = of("Prime", f), b = of("Sub", f), t = a + b;
      if (!t) return `<div class="dash-share"><h3>${esc(title)}</h3><p class="dash-note">No counted value yet</p></div>`;
      const seg = (label, v, cls) => (v ? `<span class="${esc(`dash-seg ${cls}`)}" style="flex:${esc(v / t)} 1 0" ${tip(label, fmt(v), title, cls)}>${esc(v / t >= 0.12 ? `${Math.round((v / t) * 100)}%` : "")}</span>` : "");
      return `<div class="dash-share"><h3>${esc(title)}</h3><div class="dash-segs" role="img" aria-label="${esc(`${title}: prime ${fmt(a)}, sub ${fmt(b)}`)}">${seg("Prime", a, "dash-c-weighted")}${seg("Sub", b, "dash-c-total")}</div><dl><dt>Prime</dt><dd>${esc(fmt(a))}</dd><dt>Sub</dt><dd>${esc(fmt(b))}</dd></dl></div>`;
    };
    return card("dash-role", "Prime and sub", "share of open pursuits", np + ns ? legend([[`Prime, ${plural(np, "pursuit")}`, "dash-c-weighted"], [`Sub, ${plural(ns, "pursuit")}`, "dash-c-total"]]) + block("Pursuits", () => 1, num) + block("Total value", valueOf, money) + block("Weighted value", weightedOf, money) + note(notValued(ctx.open)) : noOpen(ctx));
  };
  R["added-closed"] = ctx => {
    const start = A.addDays(weekStart(A.TODAY), -49), weeks = Array.from({ length: 8 }, (_, i) => A.addDays(start, i * 7));
    const per = (key, ok) => weeks.map(w => ctx.history.filter(p => ok(p) && (p[key] || "") >= w && p[key] < A.addDays(w, 7)).length);
    const a = per("created", () => true), c = per("closed", p => p.stage === "Won" || p.stage === "Lost");
    return card("dash-flow", "Added and closed each week", "pursuits, last 8 weeks", sum(a, v => v) + sum(c, v => v) ? lines({ caption: "Pursuits added and closed each week", fmt: num, whole: true,
      series: [{ label: "Added", cls: "dash-c-main" }, { label: "Closed", legend: "Won or lost", cls: "dash-c-line2" }],
      points: weeks.map((w, i) => ({ x: i / 7, label: `Week of ${day(w)}`, values: [a[i], c[i]] })), xLabels: weeks.map((w, i) => ({ x: i / 7, label: day(w) })).filter((_, i) => i % 2 === 1) })
      : empty("Nothing added or closed in 8 weeks", "New and finished pursuits show up here."));
  };
  R.history = () => card("dash-history", "Pipeline value over time", "open pursuits, recorded daily", loading("the value history"), link("#/financial", "Financials"));

  R.today = () => `<section class="iq-card dash-card dash-today" aria-label="What needs you today"><div data-dash-body></div></section>`;
  R.best = ctx => card("dash-best", "Best matches", "open pursuits by match score", ctx.open.length ? part("bestList", ctx.open.slice().sort((a, b) => scoreOf(b) - scoreOf(a) || (a.due || "9999").localeCompare(b.due || "9999")).slice(0, 5)) : noOpen(ctx), "", true);
  R.largest = ctx => {
    const rows = ctx.open.filter(valued).sort((a, b) => valueOf(b) - valueOf(a)).slice(0, 6);
    const body = rows.length ? `<div class="iq-table-wrap"><table class="iq-table dash-largest"><caption class="sr-only">Largest open pursuits by total value</caption><thead><tr><th scope="col">Pursuit</th><th scope="col">Stage</th><th scope="col" class="num">Total value</th><th scope="col" class="num">Pwin</th><th scope="col" class="num">Weighted</th></tr></thead><tbody>${rows.map(p => `<tr><td>${pursuitBtn(p)}</td><td>${esc(p.stage)}</td><td class="num">${esc(money(valueOf(p)))}</td><td class="num">${esc(p.probability ? `${num(p.probability.pwin)}%` : "–")}</td><td class="num">${esc(money(weightedOf(p)))}</td></tr>`).join("")}</tbody><tfoot><tr><th scope="row" colspan="2">Top ${esc(num(rows.length))} of ${esc(num(ctx.open.length))}</th><td class="num">${esc(money(sum(rows, valueOf)))}</td><td></td><td class="num">${esc(money(sum(rows, weightedOf)))}</td></tr></tfoot></table></div>${notValued(ctx.open) ? `<div class="dash-pad">${note(notValued(ctx.open))}</div>` : ""}`
      : ctx.open.length ? empty("No counted value yet", "Add values to pursuits to rank them.") : noOpen(ctx);
    return card("dash-largest-card", "Largest open pursuits", "by total value", body, link("#/pursuits", "Pursuits"), true);
  };
  R.activity = () => card("dash-activity", "Recent activity", "", loading("recent activity"), A.can && A.can("viewActivity") ? link("#/activity", "Activity log") : "", true);
  R["next-weeks"] = ctx => card("dash-weeks", "Next six weeks", "responses due", weeks(ctx), link("#/calendar", "Calendar"), true);
  R["by-owner"] = ctx => card("dash-by", "Open pursuits by owner", "largest first", ctx.open.length ? groupList(custom({ show: "value", split: "owner" }, ctx).rows, null, true) : noOpen(ctx), link("#/pursuits", "Pursuits"));
  R["by-client"] = ctx => {
    const on = !!(A.db && A.db.clientsEnabled), map = new Map();
    for (const p of ctx.open) { const k = String(p.client_id == null ? "" : p.client_id); if (!map.has(k)) map.set(k, { key: k, label: k ? p.client_name || "Client" : "No client", items: [] }); map.get(k).items.push(p); }
    const rows = [...map.values()].map(r => ({ ...r, count: r.items.length, value: 0, items: r.items.sort((a, b) => valueOf(b) - valueOf(a)) })).sort((a, b) => !a.key - !b.key || b.count - a.count || a.label.localeCompare(b.label));
    return card("dash-by", "Open pursuits by client", "largest first", !on ? empty("Clients are off", "This site does not use clients.") : rows.length ? groupList(rows, null, false) : noOpen(ctx), on ? link("#/clients", "Clients") : "");
  };
  R.roadmap = () => card("dash-roadmap", "Capability roadmap", "company roadmap by platform", loading("the roadmap"), link("#/roadmap", "Roadmap"));

  const expiry = iso => { const n = A.daysFrom(iso), lead = n0(A.db && A.db.agreements && A.db.agreements.reminderDays) || 60; return n < 0 ? [`Expired ${day(iso)}`, "bad"] : [`Ends ${A.fmtDate ? A.fmtDate(iso) : iso}`, n <= lead ? "warn" : "neutral"]; };
  const endList = rows => `<ul class="iq-list dash-ends">${rows.slice(0, 6).map(r => { const [text, tone] = expiry(r.date); return `<li><div class="grow"><a class="iq-cell-title" href="${esc(r.href)}">${esc(r.title)}</a><span class="iq-cell-sub">${esc(r.sub)}</span></div><span class="${esc(`dash-pill is-${tone}`)}">${esc(text)}</span></li>`; }).join("")}</ul>`;
  R.agreements = () => {
    const rows = ((A.db && A.db.partners) || []).flatMap(p => [["Teaming agreement", p.taExpires], ["NDA", p.ndaExpires]].filter(x => isISO(x[1])).map(([k, d]) => ({ title: p.name || "Partner", sub: k, date: d, href: `#/partner/${encodeURIComponent(p.id)}` }))).sort((a, b) => a.date.localeCompare(b.date));
    return card("dash-agree", "Partner agreements to renew", "teaming agreements and NDAs", rows.length ? endList(rows) : empty("No agreement dates yet", "Add an expiration date to a partner to see it here."), link("#/partners", "Partners"), true);
  };
  R["contracts-ending"] = ctx => {
    const get = (coll, id) => ((A.db && A.db[coll]) || []).find(x => String(x.id) === String(id));
    const rows = linked(A.db && A.db.contracts, "pursuit", ctx, false).filter(c => isISO(c.popEnd) && !["Completed", "Terminated"].includes(c.status)).sort((a, b) => a.popEnd.localeCompare(b.popEnd)).map(c => {
      const p = c.pursuit && get("pursuits", c.pursuit), q = c.partner && get("partners", c.partner);
      return { title: (p && p.title) || c.number || c.vehicle || "Contract", sub: [p ? c.number : "", q && q.name, c.status].filter(Boolean).join(" · "), date: c.popEnd, href: p ? `#/pursuit/${encodeURIComponent(p.id)}` : q ? `#/partner/${encodeURIComponent(q.id)}` : "#/financial" };
    });
    return card("dash-contracts", "Contracts ending", "soonest first", rows.length ? endList(rows) : empty("No contracts with an end date", "Current contracts show up here as they near their end."), link("#/financial", "Financials"), true);
  };
  R["weighted-hero"] = ctx => {
    const c = counts(ctx), wait = ctx.open.filter(responded).length;
    const rows = [["Win rate, last 12 months", c.winRate === null ? "–" : `${num(c.winRate)}%`], ["Bids waiting on award", num(wait)], ["Responses due in 30 days", num(c.due30)]];
    return card("dash-hero", "Weighted pipeline", "", `<p class="dash-hero-v">${esc(money(sum(ctx.open, weightedOf)))}</p><p class="dash-hero-h">${esc(`of ${money(sum(ctx.open, valueOf))} total value, ${plural(ctx.open.length, "open pursuit")}${notValued(ctx.open) ? `, ${notValued(ctx.open)}` : ""}`)}</p><dl class="dash-hero-l">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`, link("#/financial", "Financials"));
  };

  // ---------- widgets that ask the server ----------
  const waiting = new Map(); // one request per address at a time, shared by every widget that wants it
  function fetchOnce(url) {
    if (!waiting.has(url)) {
      const p = Promise.resolve().then(() => A.api("GET", url));
      waiting.set(url, p);
      const done = () => waiting.delete(url);
      p.then(done, done);
    }
    return waiting.get(url);
  }
  const TEAM_ONLY = () => empty("Your role shows only your own pursuits", "The history covers the whole team. An Admin can turn on “See everyone's pursuits” for your role in Settings.");
  function historyBody(d, opts, ctx) {
    const o = opts || {}, show = ["weighted", "value", "count"].includes(o.show) ? o.show : "both", days = (d && Array.isArray(d.days) ? d.days : []).filter(x => isISO(x.day));
    if (!days.length) return empty("Nothing recorded yet", "The first day's totals appear after tonight's recording.");
    const keep = g => !ctx.filters.role || g.role === ctx.filters.role;
    const tot = (x, k) => sum((x.groups || []).filter(keep), g => n0(g[k]));
    const S = show === "both" ? [["value", "Total value", "dash-c-total"], ["weighted", "Weighted value", "dash-c-weighted"]] : [[show, show === "count" ? "Open pursuits" : SHOW[show], SHOW_CLS[show]]];
    const fmt = show === "count" ? num : money, last = days[days.length - 1];
    // The line starts at the left edge; with under a week recorded the rest of the week stays open for it to grow into.
    const t0 = A.utc(days[0].day), span = Math.max(7, Math.round((A.utc(last.day) - t0) / 864e5)), x = iso => Math.round((A.utc(iso) - t0) / 864e5) / span;
    const marks = days.length === 1 ? [days[0].day] : span <= 7 ? [days[0].day, last.day] : [0, 1 / 3, 2 / 3, 1].map(f => A.addDays(days[0].day, Math.round(span * f)));
    const started = isISO(d.since) ? d.since : days[0].day;
    const scope = ctx.filters.owner || ctx.filters.client || ctx.filters.period ? "Only the Role filter applies to the history." : "";
    return `${lines({ caption: "Pipeline value over time", fmt, whole: show === "count", series: S.map(([k, label, cls]) => ({ label, legend: `${label}, ${fmt(tot(last, k))} now`, cls })),
      points: days.map(p => ({ x: x(p.day), label: day(p.day), values: S.map(([k]) => tot(p, k)) })), xLabels: marks.map(m => ({ x: x(m), label: day(m) })) })}${
      S.length === 1 ? note(`${S[0][1]} now: ${fmt(tot(last, S[0][0]))}`) : ""}${note([days.length < 8 ? `Recording started ${day(started)}. The line grows each day.` : "", scope].filter(Boolean).join(" "))}`;
  }
  const RM_TONE = { __proto__: null, Planned: "info", "In Progress": "warn", Fielded: "ok", "On Hold": "neutral", Completed: "done" };
  function roadmapBody(items, ctx) {
    const rows = linked(items, "pursuitId", ctx, false).filter(i => isISO(i.startDate) && isISO(i.endDate) && i.endDate >= i.startDate);
    if (!rows.length) return empty("No roadmap items here", Object.keys(ctx.filters).length ? "Try clearing a filter." : "Add items on the Roadmap page to see them here.");
    // Six fiscal quarters: the one just past, this one and the next four.
    const n = fq(A.TODAY).n - 1, startOf = k => { const fy = Math.floor(k / 4), q = k % 4; return `${q ? fy : fy - 1}-${["10", "01", "04", "07"][q]}-01`; };
    const from = A.utc(startOf(n)), to = A.utc(startOf(n + 6)), pct = ms => Math.max(0, Math.min(100, ((ms - from) / (to - from)) * 100));
    const shown = rows.filter(i => A.utc(i.endDate) >= from && A.utc(i.startDate) < to), hidden = rows.length - shown.length;
    if (!shown.length) return empty("Nothing in the next five quarters", "Open the Roadmap to see every date.");
    const names = [...new Set(shown.map(i => i.platform || "No platform"))].sort((a, b) => a.localeCompare(b)), lanes = names.slice(0, 6);
    const itemName = i => (i.pursuitId && i.pursuitTitle) || i.platform || "Roadmap item";
    const bar = i => {
      const l = pct(A.utc(i.startDate)), r = pct(A.utc(i.endDate) + 864e5), text = `${itemName(i)}, ${i.cocom ? `${i.cocom}, ` : ""}${day(i.startDate)} to ${A.fmtDate ? A.fmtDate(i.endDate) : i.endDate}, ${i.status}`;
      const at = `class="${esc(`dash-rm-bar rm-${RM_TONE[i.status] || "neutral"}`)}" style="left:${esc(l)}%;width:${esc(Math.max(1.5, r - l))}%" href="${esc(i.pursuitId ? `#/pursuit/${encodeURIComponent(i.pursuitId)}` : "#/roadmap")}" aria-label="${esc(text)}" title="${esc(text)}"`;
      return `<li><a ${at}><span>${esc(itemName(i))}</span></a></li>`;
    };
    const used = Object.keys(RM_TONE).filter(s => shown.some(i => lanes.includes(i.platform || "No platform") && i.status === s));
    return `<div class="dash-rm" tabindex="0" role="group" aria-label="Capability roadmap, scrolls sideways"><div class="dash-rm-in"><div class="dash-rm-head" aria-hidden="true"><span></span>${Array.from({ length: 6 }, (_, k) => `<span>${esc(fqLabel(n + k))}</span>`).join("")}</div>${lanes.map(name => `<div class="dash-rm-lane"><h3>${esc(name)}</h3><div class="dash-rm-track"><span class="dash-rm-now" style="left:${esc(pct(A.utc(A.TODAY)))}%" aria-hidden="true"></span><ul>${shown.filter(i => (i.platform || "No platform") === name).sort((a, b) => a.startDate.localeCompare(b.startDate)).map(bar).join("")}</ul></div></div>`).join("")}</div></div>
      <ul class="dash-legend">${used.map(s => `<li><span class="${esc(`dash-sw rm-${RM_TONE[s]}`)}" aria-hidden="true"></span>${esc(s)}</li>`).join("")}<li><span class="dash-sw is-now" aria-hidden="true"></span>Today</li></ul>${note([names.length > 6 ? `${num(names.length - 6)} more platforms on the Roadmap page` : "", hidden ? `${plural(hidden, "item")} outside these dates` : ""].filter(Boolean).join(", "))}`;
  }
  const calm = err => (err && err.status === 403 ? empty("Your role cannot see this", "Ask an Admin if you need it.") : empty("This could not load", "Reload the page to try again."));
  /** Fills in the parts that need the server or live buttons. Never throws; a failure leaves a calm note in the widget. */
  async function mount(el, w, ctx) {
    const box = el && el.querySelector ? el.querySelector("[data-dash-body]") : null;
    if (!box || !w) return;
    const put = html => { box.innerHTML = html; };
    try {
      if (w.type === "today") { put(""); if (A.today && A.today.mount) A.today.mount(box); }
      else if (w.type === "history") {
        if (!ctx.team) { put(TEAM_ONLY()); return; }
        const days = [30, 90, 365].includes(w.opts && w.opts.days) ? w.opts.days : 90;
        let d;
        try { d = await fetchOnce(`/api/pipeline-history?days=${days}`); } catch (err) { if (err && err.status === 403) { put(TEAM_ONLY()); return; } throw err; }
        put(historyBody(d, w.opts, ctx));
      } else if (w.type === "roadmap") put(roadmapBody(((await fetchOnce("/api/roadmap?scope=company")) || {}).items || [], ctx));
      else if (w.type === "activity") { const d = await fetchOnce("/api/dashboard"), r = (d && d.recentActivity) || {}; put(part("activityList", Array.isArray(r.items) ? r.items : [])); }
    } catch (err) { try { put(calm(err)); } catch (e) { /* the widget is gone */ } }
  }
  function html(w, ctx) {
    try {
      if (w && w.type === "custom") return customHtml(w, ctx);
      const f = w && R[w.type];
      return f ? f(ctx, w) : card("", "Unknown widget", "", empty("This widget is not available", "Remove it and add another."));
    } catch (err) { return card("", meta(w).label, "", empty("This could not load", "Reload the page to try again.")); }
  }

  // ---------- gallery and ready-made dashboards ----------
  // A small picture of a layout: one box per widget with a hint of what is in it. Colors come from iq-dash-widgets.css.
  const KIND = { __proto__: null, numbers: "s", funnel: "f", "value-quarter": "b", "value-fy": "h", "due-weeks": "b", "agency-bars": "h", "role-share": "p", "added-closed": "c", history: "c", today: "l", best: "l", largest: "l", activity: "l", "next-weeks": "g", "by-owner": "g", "by-client": "g", roadmap: "r", agreements: "l", "contracts-ending": "l", "weighted-hero": "n" };
  function glyph(k, x, y, w, h) {
    const r = (a, b, c, d, cls, rx = 2) => `<rect class="${esc(cls)}" x="${esc(Math.round(a * 10) / 10)}" y="${esc(Math.round(b * 10) / 10)}" width="${esc(Math.max(1, Math.round(c * 10) / 10))}" height="${esc(Math.max(1, Math.round(d * 10) / 10))}" rx="${esc(rx)}"/>`;
    if (k === "n") return r(x + 7, y + h / 2 - 4, Math.min(30, w * 0.5), 8, "t-ink");
    if (k === "s") return Array.from({ length: 6 }, (_, i) => r(x + 7 + (i * (w - 10)) / 6, y + h / 2 - 4, w / 6 - 10, 8, "t-ink")).join("");
    if (k === "b") return [0.5, 0.95, 0.7, 0.35, 0.55].map((v, i) => r(x + 10 + (i * (w - 16)) / 5, y + h - 6 - v * (h - 14), Math.min(12, w / 9), v * (h - 14), i % 2 ? "t-main" : "t-soft")).join("");
    if (k === "h") return [0.9, 0.6, 0.35].map((v, i) => r(x + 8, y + 8 + (i * (h - 12)) / 3, (w - 16) * v, Math.min(7, h / 5), "t-main")).join("");
    if (k === "f") return [1, 0.78, 0.55, 0.34].map((v, i) => r(x + w / 2 - ((w - 18) * v) / 2, y + 7 + (i * (h - 10)) / 4, (w - 18) * v, Math.min(8, h / 6), i < 2 ? "t-main" : "t-soft")).join("");
    if (k === "p") return r(x + 8, y + h / 2 - 5, (w - 18) * 0.6, 10, "t-main") + r(x + 10 + (w - 18) * 0.6, y + h / 2 - 5, (w - 18) * 0.4, 10, "t-soft");
    if (k === "c") return `<polyline class="t-line" points="${esc([0.75, 0.6, 0.66, 0.4, 0.45, 0.2].map((v, i) => `${Math.round(x + 9 + (i * (w - 18)) / 5)},${Math.round(y + 6 + v * (h - 12))}`).join(" "))}"/>`;
    if (k === "r") return [[0.04, 0.4, "t-main"], [0.26, 0.5, "t-soft"], [0.5, 0.42, "t-ink"]].map(([a, b, c], i) => r(x + a * w, y + 7 + (i * (h - 10)) / 3, b * w, Math.min(8, h / 5), c, 3)).join("");
    if (k === "g") return [0, 1, 2].map(c => [0, 1, 2].map(i => r(x + 8 + (c * (w - 10)) / 3, y + 8 + (i * (h - 10)) / 3, (w / 3 - 14) * (i ? 0.8 : 0.5), i ? 4 : 5, i ? "t-line2" : "t-ink")).join("")).join("");
    return [0.9, 0.7, 0.82, 0.6].filter((_, i) => 8 + i * 9 < h - 4).map((v, i) => r(x + 8, y + 8 + i * 9, (w - 16) * v, 4, "t-line2")).join("");
  }
  function thumb(layout) {
    const list = (layout && layout.widgets) || [], one = list.length === 1;
    let x = 10, y = 10, rowH = 0, out = "";
    for (const w of list) {
      const k = KIND[w.type] || "n", W = one ? 240 : 20 * w.w - 4, H = one ? 62 : k === "n" && w.type !== "weighted-hero" || k === "s" ? 20 : 38;
      if (x + W > 252) { x = 10; y += rowH + 5; rowH = 0; }
      if (y + H > 128) break;
      out += `<rect class="t-card" x="${esc(x)}" y="${esc(y)}" width="${esc(W)}" height="${esc(H)}" rx="4"/>${glyph(k, x, y, W, H)}`;
      x += W + 4; rowH = Math.max(rowH, H);
    }
    if (!list.length) out = `<rect class="t-dash" x="10" y="10" width="240" height="112" rx="6"/><path class="t-line" d="M130 56v20M120 66h20"/>`;
    return `<svg class="dash-thumb" aria-hidden="true" focusable="false" viewBox="${esc(`0 0 260 ${one ? 82 : 132}`)}">${out}</svg>`;
  }
  const CATALOG = Object.create(null);
  const add = (group, min, w, type, label, desc) => { CATALOG[type] = { type, label, group, desc, min, w, thumb: thumb({ widgets: [{ type, w }] }) }; };
  add("Numbers", 12, 12, "numbers", "Key numbers", "Six numbers in one row, each opening its page.");
  add("Numbers", 3, 3, "kpi-open", "Open pursuits", "How many are open, prime and sub.");
  add("Numbers", 3, 3, "kpi-value", "Total value", "Value of all open pursuits.");
  add("Numbers", 3, 3, "kpi-weighted", "Weighted value", "Value counted by the chance of winning.");
  add("Numbers", 3, 3, "kpi-due30", "Due in 30 days", "Responses due in the next month.");
  add("Numbers", 3, 3, "kpi-urgent", "Urgent replies", "Respond-by items late or due within a day.");
  add("Numbers", 3, 3, "kpi-followups", "Overdue follow-ups", "Follow-ups past their date.");
  add("Numbers", 3, 3, "kpi-winrate", "Win rate", "Won and lost in the last 12 months.");
  add("Numbers", 3, 3, "kpi-avgmatch", "Average match score", "How well open pursuits fit you.");
  add("Charts", 6, 6, "funnel", "Pipeline by stage", "Open pursuits and value in each stage.");
  add("Charts", 6, 6, "value-quarter", "Value by fiscal quarter", "Total and weighted value by award date.");
  add("Charts", 6, 6, "history", "Pipeline value over time", "Total and weighted value, recorded daily.");
  add("Charts", 6, 6, "added-closed", "Added and closed each week", "New and finished pursuits, last 8 weeks.");
  add("Charts", 6, 6, "due-weeks", "Responses due by week", "How busy the next six weeks are.");
  add("Charts", 6, 6, "agency-bars", "Value by agency", "Which agencies hold the most value.");
  add("Charts", 6, 6, "role-share", "Prime and sub", "How the pipeline splits by role.");
  add("Lists", 6, 6, "today", "What needs you today", "Your replies, follow-ups and deadlines.");
  add("Lists", 6, 6, "best", "Best matches", "Open pursuits with the highest scores.");
  add("Lists", 8, 12, "largest", "Largest open pursuits", "A table of value, Pwin and weighted value.");
  add("Lists", 6, 12, "next-weeks", "Next six weeks", "Responses due, week by week.");
  add("Lists", 6, 6, "activity", "Recent activity", "The latest changes.");
  add("Groups", 6, 12, "by-owner", "Open pursuits by owner", "Each person's pursuits side by side.");
  add("Groups", 6, 12, "by-client", "Open pursuits by client", "Each client's pursuits side by side.");
  add("Roadmap", 8, 12, "roadmap", "Capability roadmap", "Company roadmap by platform.");
  add("Roadmap", 6, 6, "agreements", "Partner agreements to renew", "Teaming agreements and NDAs by end date.");
  add("Financials", 6, 6, "weighted-hero", "Weighted pipeline", "The forecast in one big number.");
  add("Financials", 6, 6, "value-fy", "Value by fiscal year", "Total value for each federal fiscal year.");
  add("Financials", 6, 6, "contracts-ending", "Contracts ending", "Current contracts by end date.");
  function meta(w) {
    const o = (w && w.opts) || {};
    if (w && w.type === "custom") return { label: o.title || "Your widget", min: o.as === "number" ? 3 : 6 };
    const c = w && CATALOG[w.type];
    return c ? { label: c.label, min: c.min } : { label: "Unknown widget", min: 6 };
  }
  const T = (key, name, desc, list) => { const layout = { widgets: list.map(([type, w], i) => ({ id: `w${i + 1}`, type, w })) }; return { key, name, desc, layout, thumb: thumb(layout) }; };
  const TEMPLATES = {
    today: T("today", "Today", "Replies, follow-ups and deadlines", [["numbers", 12], ["today", 6], ["best", 6], ["next-weeks", 12], ["funnel", 6], ["activity", 6], ["value-fy", 12]]),
    pipeline: T("pipeline", "Pipeline", "Stages, owners and win rate", [["kpi-open", 3], ["kpi-value", 3], ["kpi-weighted", 3], ["kpi-winrate", 3], ["funnel", 6], ["added-closed", 6], ["history", 12], ["by-owner", 12]]),
    financials: T("financials", "Financials", "Value by quarter, agency and role", [["kpi-value", 4], ["kpi-weighted", 4], ["kpi-winrate", 4], ["value-quarter", 6], ["role-share", 6], ["history", 12], ["largest", 12], ["agency-bars", 6], ["contracts-ending", 6]]),
    leadership: T("leadership", "Leadership", "Forecast, roadmap and partners", [["weighted-hero", 6], ["value-quarter", 6], ["roadmap", 12], ["funnel", 6], ["agreements", 6]]),
    partners: T("partners", "Roadmap and partners", "Capabilities, agreements and contracts", [["roadmap", 12], ["agreements", 6], ["contracts-ending", 6]]),
    blank: T("blank", "Blank", "Start empty and add what you need", [])
  };

  A.dashWidgets = { CATALOG, GROUPS, WIDTHS, TEMPLATES, SHOW, SPLIT, meta, minWidth: w => meta(w).min, context, html, mount, custom, filters, filterOptions, thumb };
})();
