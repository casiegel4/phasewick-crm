// Self-hosted SVG chart helpers (no external library, CSP script-src 'self' safe).
// Loaded before client.js; attaches window.App.charts and globalThis.__phasewickCharts.
// Every chart emits role="img", aria-label, <title>, and a visually-hidden <table> with the exact data.
(function () {
  "use strict";
  const esc = s => (typeof window !== "undefined" && window.App && window.App.esc)
    ? window.App.esc(s)
    : String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const fmtMoney = n => (typeof window !== "undefined" && window.App && window.App.fmtMoney)
    ? window.App.fmtMoney(n)
    : "$" + String(Math.round(Number(n) || 0));

  const fmtNum = n => (typeof window !== "undefined" && window.App && window.App.fmtNum)
    ? window.App.fmtNum(n)
    : String(Number(n || 0));

  const shortDec = (n, wholeAt) => String(n >= wholeAt ? Math.round(n) : Math.round(n * 10) / 10);

  /** Compact axis/bar label for dollar amounts: $1.2M, $450K, $800. */
  function compactMoney(n) {
    const v = Number(n) || 0;
    const abs = Math.abs(v);
    const sign = v < 0 ? "-" : "";
    if (abs >= 1e9) return `${sign}$${shortDec(abs / 1e9, 10)}B`;
    if (abs >= 1e6) return `${sign}$${shortDec(abs / 1e6, 10)}M`;
    if (abs >= 1e3) return `${sign}$${shortDec(abs / 1e3, 10)}K`;
    return `${sign}$${Math.round(abs)}`;
  }

  const r1 = n => Math.round(n * 10) / 10;

  /**
   * Vertical grouped or single-series bar chart.
   * opts: {
   *   title: string,
   *   ariaLabel?: string,
   *   series: [{ label: string, cls?: string }],
   *   buckets: [{ label: string, values: number[], meta?: string }],
   *   formatValue?: (n: number) => string,
   *   formatAxis?: (n: number) => string,
   *   height?: number,
   *   compact?: boolean
   * }
   */
  function barChart(opts) {
    const title = String((opts && opts.title) || "Bar chart");
    const series = Array.isArray(opts && opts.series) && opts.series.length ? opts.series : [{ label: "Value", cls: "chart-bar-a" }];
    const buckets = Array.isArray(opts && opts.buckets) ? opts.buckets : [];
    const formatValue = (opts && opts.formatValue) || fmtMoney;
    const formatAxis = (opts && opts.formatAxis) || compactMoney;
    const compact = !!(opts && opts.compact);
    if (!buckets.length) {
      return `<p class="muted small chart-empty">No data to chart.</p>`;
    }

    const H = Number(opts && opts.height) || (compact ? 170 : 220);
    const padL = compact ? 52 : 64, padR = 16, padT = 18, padB = compact ? 34 : 42;
    const slotW = compact ? Math.max(46, Math.min(84, Math.floor(420 / buckets.length))) : Math.max(56, Math.min(96, Math.floor(620 / buckets.length)));
    const W = Math.max(compact ? 320 : 420, padL + padR + buckets.length * slotW);
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const allVals = buckets.flatMap(b => (b.values || []).map(v => Math.max(0, Number(v) || 0)));
    const maxVal = Math.max(1, ...allVals);
    const ticks = [0, 0.25, 0.5, 0.75, 1];

    const gridSvg = ticks.map(t => {
      const y = r1(padT + plotH - t * plotH);
      const val = maxVal * t;
      return `<line class="chart-grid" x1="${esc(padL)}" y1="${esc(y)}" x2="${esc(W - padR)}" y2="${esc(y)}"/>` +
        `<text class="chart-axis" x="${esc(padL - 8)}" y="${esc(r1(y + 4))}" text-anchor="end">${esc(formatAxis(val))}</text>`;
    }).join("");

    const nSeries = series.length;
    const barsSvg = buckets.map((b, bi) => {
      const slotX = padL + bi * (plotW / buckets.length);
      const cellW = plotW / buckets.length;
      const groupPad = Math.max(6, cellW * 0.16);
      const groupW = Math.max(10, cellW - groupPad * 2);
      const gap = nSeries > 1 ? 3 : 0;
      const barW = Math.max(6, (groupW - gap * (nSeries - 1)) / nSeries);
      const rects = series.map((s, si) => {
        const raw = Math.max(0, Number((b.values || [])[si]) || 0);
        const h = raw > 0 ? Math.max(2, (raw / maxVal) * plotH) : 0;
        const x = r1(slotX + groupPad + si * (barW + gap));
        const y = r1(padT + plotH - h);
        const cls = s.cls || (si === 0 ? "chart-bar-a" : "chart-bar-b");
        const tip = `${b.label} — ${s.label}: ${formatValue(raw)}`;
        const valStr = formatValue(raw);
        const tipAttrs = ` data-chart-tip-title="${esc(b.label)}" data-chart-tip-value="${esc(valStr)}" data-chart-tip-meta="${esc(s.label)}" data-chart-tip-swatch="${esc(cls)}" tabindex="0"`;
        return h > 0
          ? `<rect class="${esc(`${cls} chart-tip-target`)}" x="${esc(x)}" y="${esc(y)}" width="${esc(r1(barW))}" height="${esc(r1(h))}" rx="3"${tipAttrs}><title>${esc(tip)}</title></rect>`
          : `<rect class="chart-bar-zero chart-tip-target" x="${esc(x)}" y="${esc(r1(padT + plotH - 1))}" width="${esc(r1(barW))}" height="1"${tipAttrs}><title>${esc(tip)}</title></rect>`;
      }).join("");
      const cx = r1(slotX + cellW / 2);
      const shortLbl = String(b.label || "").length > 10 && buckets.length > 6 ? String(b.label).slice(0, 9) + "…" : String(b.label || "");
      return `${rects}<text class="chart-x" x="${esc(cx)}" y="${esc(r1(H - padB + 16))}" text-anchor="middle"><title>${esc(b.label)}</title>${esc(shortLbl)}</text>`;
    }).join("");

    const summary = buckets.map(b => `${b.label}: ${series.map((s, i) => `${s.label} ${formatValue((b.values || [])[i] || 0)}`).join(", ")}`).join("; ");
    const aria = String((opts && opts.ariaLabel) || `${title}. ${summary}`);

    const legend = series.length > 1
      ? `<div class="chart-legend" aria-hidden="true">${series.map((s, i) => `<span class="chart-leg-item"><span class="chart-swatch ${esc(s.cls || (i === 0 ? "chart-bar-a" : "chart-bar-b"))}"></span>${esc(s.label)}</span>`).join("")}</div>`
      : "";

    const srTable = `<div class="sr-only"><table><caption>${esc(title)}</caption><thead><tr><th scope="col">Period</th>${series.map(s => `<th scope="col">${esc(s.label)}</th>`).join("")}</tr></thead><tbody>` +
      buckets.map(b => `<tr><th scope="row">${esc(b.label)}</th>${series.map((_, i) => `<td>${esc(formatValue((b.values || [])[i] || 0))}</td>`).join("")}</tr>`).join("") +
      `</tbody></table></div>`;

    return `<figure class="chart-fig${compact ? " is-compact" : ""}">` +
      `${legend}` +
      `<div class="chart-scroll"><svg class="chart-svg" viewBox="${esc(`0 0 ${W} ${H}`)}" width="${esc(W)}" height="${esc(H)}" role="img" aria-label="${esc(aria)}">` +
      `<title>${esc(title)}</title>${gridSvg}<line class="chart-base" x1="${esc(padL)}" y1="${esc(r1(padT + plotH))}" x2="${esc(W - padR)}" y2="${esc(r1(padT + plotH))}"/>${barsSvg}</svg></div>` +
      `${srTable}</figure>`;
  }

  /**
   * Compact horizontal bar chart SVG.
   * opts: {
   *   title: string,
   *   ariaLabel?: string,
   *   items: [{ label: string, value: number, secondary?: string, muted?: boolean }],
   *   formatValue?: (n: number) => string,
   *   valueLabel?: string
   * }
   */
  function horizontalBarChart(opts) {
    const title = String((opts && opts.title) || "Horizontal bar chart");
    const items = Array.isArray(opts && opts.items) ? opts.items : [];
    const formatValue = (opts && opts.formatValue) || fmtNum;
    const valueLabel = String((opts && opts.valueLabel) || "Value");
    if (!items.length) return `<p class="muted small chart-empty">No data to chart.</p>`;

    const rowH = 26, padT = 8, padB = 8, labelW = 112, valW = 86, barAreaW = 240;
    const W = labelW + barAreaW + valW;
    const H = padT + padB + items.length * rowH;
    const maxVal = Math.max(1, ...items.map(it => Math.max(0, Number(it.value) || 0)));

    const rowsSvg = items.map((it, i) => {
      const y = padT + i * rowH;
      const v = Math.max(0, Number(it.value) || 0);
      const bw = v > 0 ? Math.max(3, r1((v / maxVal) * (barAreaW - 8))) : 0;
      const barCls = it.muted ? "chart-bar-muted" : "chart-bar-a";
      const valText = formatValue(v) + (it.secondary ? ` (${it.secondary})` : "");
      const metaText = it.secondary ? `${valueLabel} · ${it.secondary}` : valueLabel;
      const tipAttrs = ` data-chart-tip-title="${esc(it.label)}" data-chart-tip-value="${esc(formatValue(v))}" data-chart-tip-meta="${esc(metaText)}" data-chart-tip-swatch="${esc(barCls)}" tabindex="0"`;
      return `<g class="chart-hrow">` +
        `<text class="chart-axis" x="${esc(labelW - 8)}" y="${esc(y + 16)}" text-anchor="end">${esc(it.label)}</text>` +
        `<rect class="chart-track" x="${esc(labelW)}" y="${esc(y + 6)}" width="${esc(barAreaW - 8)}" height="12" rx="4"/>` +
        (bw > 0 ? `<rect class="${esc(`${barCls} chart-tip-target`)}" x="${esc(labelW)}" y="${esc(y + 6)}" width="${esc(bw)}" height="12" rx="4"${tipAttrs}><title>${esc(`${it.label}: ${valText}`)}</title></rect>` : "") +
        `<text class="chart-val" x="${esc(labelW + barAreaW)}" y="${esc(y + 16)}" text-anchor="start">${esc(formatValue(v))}</text>` +
        `</g>`;
    }).join("");

    const summary = items.map(it => `${it.label}: ${formatValue(it.value || 0)}`).join("; ");
    const aria = String((opts && opts.ariaLabel) || `${title}. ${summary}`);
    const srTable = `<div class="sr-only"><table><caption>${esc(title)}</caption><thead><tr><th scope="col">Category</th><th scope="col">${esc(valueLabel)}</th></tr></thead><tbody>` +
      items.map(it => `<tr><th scope="row">${esc(it.label)}</th><td>${esc(formatValue(it.value || 0))}${it.secondary ? ` (${esc(it.secondary)})` : ""}</td></tr>`).join("") +
      `</tbody></table></div>`;

    return `<figure class="chart-fig is-compact"><div class="chart-scroll">` +
      `<svg class="chart-svg" viewBox="${esc(`0 0 ${W} ${H}`)}" width="${esc(W)}" height="${esc(H)}" role="img" aria-label="${esc(aria)}">` +
      `<title>${esc(title)}</title>${rowsSvg}</svg></div>${srTable}</figure>`;
  }

  /**
   * Proportional radial match-score ring SVG.
   * opts: { score: number, max?: number, size?: number, stroke?: number, tone?: "ok"|"warn"|"muted"|"ai" }
   */
  function scoreRing(opts) {
    const max = Math.max(1, Number(opts && opts.max) || 100);
    const raw = Number(opts && opts.score);
    const val = Number.isFinite(raw) ? Math.max(0, Math.min(max, raw)) : 0;
    const size = Math.max(12, Math.round(Number(opts && opts.size) || 64));
    const stroke = Math.max(2, Math.min(size / 3, Number(opts && opts.stroke) || 6));
    const toneRaw = String((opts && opts.tone) || "muted");
    const tone = ["ok", "warn", "muted", "ai"].includes(toneRaw) ? toneRaw : "muted";
    const cx = r1(size / 2);
    const rad = r1((size - stroke) / 2);
    const circ = r1(2 * Math.PI * rad);
    const dash = val > 0 ? Math.max(r1(stroke * 0.5), r1((val / max) * circ)) : 0;
    const cls = `score-ring-svg score-ring-${tone}`;
    return `<svg class="${esc(cls)}" viewBox="${esc(`0 0 ${size} ${size}`)}" width="${esc(size)}" height="${esc(size)}" aria-hidden="true" focusable="false">` +
      `<circle class="score-ring-track" cx="${esc(cx)}" cy="${esc(cx)}" r="${esc(rad)}" stroke-width="${esc(stroke)}"/>` +
      (dash > 0
        ? `<circle class="score-ring-arc" cx="${esc(cx)}" cy="${esc(cx)}" r="${esc(rad)}" stroke-width="${esc(stroke)}" stroke-dasharray="${esc(`${dash} ${circ}`)}" transform="${esc(`rotate(-90 ${cx} ${cx})`)}"/>`
        : "") +
      `</svg>`;
  }

  /**
   * Pipeline stage funnel: centered tapered SVG funnel for open stages with counts, dollar values,
   * share of open pipeline, step-to-step ratio, custom hover popovers, and a closed outcomes summary.
   * opts: {
   *   title?: string,
   *   ariaLabel?: string,
   *   stages: [{ stage: string, count: number, value?: number, placeholders?: number, open?: boolean }],
   *   formatValue?: (n: number) => string,
   *   compact?: boolean
   * }
   */
  function pipelineFunnel(opts) {
    const title = String((opts && opts.title) || "Pipeline stage funnel");
    const allStages = Array.isArray(opts && opts.stages) ? opts.stages : [];
    const formatValue = (opts && opts.formatValue) || compactMoney;
    const compact = !!(opts && opts.compact);
    if (!allStages.length) return `<p class="muted small chart-empty">No pipeline stages to chart.</p>`;

    const open = allStages.filter(s => s && s.open !== false);
    const closed = allStages.filter(s => s && s.open === false);
    const rows = open.length ? open : allStages;
    const openTotal = rows.reduce((sum, s) => sum + Math.max(0, Number(s.count) || 0), 0);
    const maxCount = Math.max(1, ...rows.map(s => Math.max(0, Number(s.count) || 0)));

    const rowH = compact ? 30 : 34;
    const padT = 8, padB = 8;
    const labelW = 136, funnelW = 260, metaW = 168;
    const W = labelW + funnelW + metaW;
    const H = padT + padB + rows.length * rowH;
    const barH = compact ? 20 : 22;
    const barOffY = Math.round((rowH - barH) / 2);
    const minW = 28;
    const maxW = funnelW - 12;
    const centerX = labelW + funnelW / 2;

    // One indigo ramp (the Home dashboard's colors), darkest at the first stage and lighter down the funnel. Up to six
    // stages each get their own step; a longer funnel is spread across the six steps so it still runs dark to light.
    const RAMP = 6;
    const step = (i) => (rows.length <= RAMP ? i : Math.round((i * (RAMP - 1)) / (rows.length - 1))) + 1;

    const stageSvg = rows.map((s, i) => {
      const y = padT + i * rowH;
      const count = Math.max(0, Number(s.count) || 0);
      const val = Math.max(0, Number(s.value) || 0);
      const ph = Math.max(0, Number(s.placeholders) || 0);
      const share = openTotal > 0 ? Math.round((count / openTotal) * 100) : 0;
      const prevCount = i > 0 ? Math.max(0, Number(rows[i - 1].count) || 0) : 0;
      const convPct = i > 0 && prevCount > 0 && !s.other ? Math.round((count / prevCount) * 100) : null;

      const w = count > 0 ? r1(minW + ((count / maxCount) * (maxW - minW))) : 0;
      const nextCount = i + 1 < rows.length ? Math.max(0, Number(rows[i + 1].count) || 0) : count;
      const nextW = nextCount > 0 ? r1(minW + ((nextCount / maxCount) * (maxW - minW))) : Math.max(minW, r1(w * 0.72));
      const botW = count > 0 ? r1(w - (w - Math.min(w, nextW)) * 0.22) : 0;

      const x1 = r1(centerX - w / 2), x2 = r1(centerX + w / 2);
      const bx1 = r1(centerX - botW / 2), bx2 = r1(centerX + botW / 2);
      const y1 = y + barOffY, y2 = y1 + barH;
      const toneCls = `funnel-c${step(i)}`;
      const countTxt = `${fmtNum(count)} ${count === 1 ? "pursuit" : "pursuits"}`;
      const valTxt = val > 0 ? formatValue(val) : (ph > 0 ? `${fmtNum(ph)} × $1` : "$0");
      const metaParts = [`${share}% of open`];
      if (convPct !== null) metaParts.push(`${convPct}% of ${rows[i - 1].stage}`);
      if (ph > 0) metaParts.push(`${fmtNum(ph)} not valued`);
      const tipValue = `${countTxt} · ${valTxt}`;
      const tipMeta = metaParts.join(" · ");
      const tipPlain = `${s.stage}: ${tipValue} (${tipMeta})`;
      const tipAttrs = ` data-chart-tip-title="${esc(s.stage)}" data-chart-tip-value="${esc(tipValue)}" data-chart-tip-meta="${esc(tipMeta)}" data-chart-tip-swatch="${esc(toneCls)}" tabindex="0"`;

      const shortLbl = String(s.stage || "").length > 18 ? String(s.stage).slice(0, 17) + "…" : String(s.stage || "");
      const metaDisplay = `${fmtNum(count)} · ${valTxt}${convPct !== null && count > 0 ? ` (${convPct}%)` : ""}`;

      return `<g class="funnel-row">` +
        `<text class="funnel-stage-lbl" x="${esc(labelW - 10)}" y="${esc(r1(y + rowH / 2 + 4))}" text-anchor="end"><title>${esc(s.stage)}</title>${esc(shortLbl)}</text>` +
        `<rect class="funnel-track" x="${esc(r1(labelW + 6))}" y="${esc(y1)}" width="${esc(maxW)}" height="${esc(barH)}" rx="5"/>` +
        (count > 0
          ? `<polygon class="${esc(`funnel-stage-bar ${toneCls} chart-tip-target`)}" points="${esc(`${x1},${y1} ${x2},${y1} ${bx2},${y2} ${bx1},${y2}`)}"${tipAttrs}><title>${esc(tipPlain)}</title></polygon>` +
            (w >= 44 ? `<text class="${esc(`funnel-bar-num funnel-on-c${step(i)}`)}" x="${esc(r1(centerX))}" y="${esc(r1(y1 + barH / 2 + 4))}" text-anchor="middle" aria-hidden="true">${esc(fmtNum(count))}</text>` : "")
          : `<rect class="funnel-empty-bar chart-tip-target" x="${esc(r1(centerX - 10))}" y="${esc(r1(y1 + barH / 2 - 1))}" width="20" height="2" rx="1"${tipAttrs}><title>${esc(tipPlain)}</title></rect>`) +
        `<text class="funnel-stage-val" x="${esc(labelW + funnelW + 8)}" y="${esc(r1(y + rowH / 2 + 4))}" text-anchor="start">${esc(metaDisplay)}</text>` +
        `</g>`;
    }).join("");

    let closedHtml = "";
    const closedWithData = closed.filter(s => (Number(s.count) || 0) > 0);
    if (closedWithData.length) {
      const won = closed.find(s => /^won$/i.test(String(s.stage || "")));
      const lost = closed.find(s => /^lost$/i.test(String(s.stage || "")));
      const wonN = Number(won && won.count) || 0;
      const lostN = Number(lost && lost.count) || 0;
      const winRate = (wonN + lostN) > 0 ? Math.round((wonN / (wonN + lostN)) * 100) : null;
      closedHtml = `<div class="funnel-closed-strip" aria-label="Closed outcomes">` +
        closedWithData.map(s => {
          const st = String(s.stage || "");
          const cls = /^won$/i.test(st) ? "funnel-outcome-ok" : /^lost$/i.test(st) ? "funnel-outcome-bad" : "funnel-outcome-muted";
          const vStr = (Number(s.value) || 0) > 0 ? ` · ${formatValue(s.value)}` : "";
          return `<span class="${esc(`funnel-outcome ${cls}`)}"><strong>${esc(st)}</strong> ${esc(fmtNum(s.count || 0))}${esc(vStr)}</span>`;
        }).join("") +
        (winRate !== null ? `<span class="funnel-outcome funnel-outcome-rate"><strong>Win rate</strong> ${esc(`${winRate}%`)}</span>` : "") +
        `</div>`;
    }

    const summary = rows.map(s => `${s.stage}: ${fmtNum(s.count || 0)} (${formatValue(s.value || 0)})`).join("; ");
    const aria = String((opts && opts.ariaLabel) || `${title}. ${summary}`);
    const srTable = `<div class="sr-only"><table><caption>${esc(title)}</caption><thead><tr><th scope="col">Stage</th><th scope="col">Pursuits</th><th scope="col">Value</th><th scope="col">Share</th></tr></thead><tbody>` +
      allStages.map(s => {
        const count = Math.max(0, Number(s.count) || 0);
        const share = s.open !== false && openTotal > 0 ? `${Math.round((count / openTotal) * 100)}%` : "Closed";
        return `<tr><th scope="row">${esc(s.stage)}</th><td>${esc(fmtNum(count))}</td><td>${esc(formatValue(s.value || 0))}</td><td>${esc(share)}</td></tr>`;
      }).join("") +
      `</tbody></table></div>`;

    return `<figure class="chart-fig funnel-fig${compact ? " is-compact" : ""}"><div class="chart-scroll">` +
      `<svg class="chart-svg funnel-svg" viewBox="${esc(`0 0 ${W} ${H}`)}" width="${esc(W)}" height="${esc(H)}" role="img" aria-label="${esc(aria)}">` +
      `<title>${esc(title)}</title>${stageSvg}</svg></div>${closedHtml}${srTable}</figure>`;
  }

  /**
   * Funnel bucket for open pursuits whose stage is not in the current mode's stage list (for example data carried
   * over from another focus mode). Returns null when there are none, so the row only appears when it has pursuits.
   * pursuits: [{ stage, valuation? }], knownStages / closedStages: string[].
   */
  function funnelOtherStages(pursuits, knownStages, closedStages) {
    const known = new Set(Array.isArray(knownStages) ? knownStages : []);
    const closedSet = new Set(Array.isArray(closedStages) ? closedStages : []);
    let count = 0, value = 0, placeholders = 0;
    for (const p of Array.isArray(pursuits) ? pursuits : []) {
      if (!p || known.has(p.stage) || closedSet.has(p.stage)) continue;
      count++;
      const v = p.valuation;
      if (v && v.placeholder) placeholders++;
      else if (v && Number.isFinite(Number(v.value))) value += Number(v.value);
    }
    return count > 0 ? { stage: "Other stages", open: true, other: true, count, value, placeholders } : null;
  }

  // ---------- Delegated custom chart hover / focus popover (CSP safe, textContent only) ----------
  let popBound = false;
  let popEl = null;
  let popTarget = null;

  function ensurePopover(doc) {
    if (popEl && popEl.isConnected !== false) return popEl;
    if (!doc || !doc.createElement || !doc.body) return null;
    const el = doc.createElement("div");
    el.className = "chart-popover";
    el.setAttribute("role", "tooltip");
    el.hidden = true;
    const head = doc.createElement("div");
    head.className = "chart-popover-head";
    const swatch = doc.createElement("span");
    swatch.className = "chart-popover-swatch";
    swatch.setAttribute("aria-hidden", "true");
    const titleEl = doc.createElement("span");
    titleEl.className = "chart-popover-title";
    head.appendChild(swatch);
    head.appendChild(titleEl);
    const valEl = doc.createElement("div");
    valEl.className = "chart-popover-val";
    const metaEl = doc.createElement("div");
    metaEl.className = "chart-popover-meta";
    el.appendChild(head);
    el.appendChild(valEl);
    el.appendChild(metaEl);
    doc.body.appendChild(el);
    popEl = el;
    el._refs = { swatch, titleEl, valEl, metaEl };
    return el;
  }

  function hidePopover() {
    popTarget = null;
    if (popEl) {
      popEl.hidden = true;
      popEl.classList.remove("is-open");
    }
  }

  function positionPopover(el, anchor, ptrX, ptrY, win) {
    const w = win || (typeof window !== "undefined" ? window : { innerWidth: 1024, innerHeight: 768 });
    const vw = Number(w.innerWidth) || 1024;
    const vh = Number(w.innerHeight) || 768;
    const M = 10, GAP = 10;
    const rect = anchor && typeof anchor.getBoundingClientRect === "function" ? anchor.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    const pw = el.offsetWidth || 180;
    const ph = el.offsetHeight || 56;
    const cx = Number.isFinite(ptrX) ? ptrX : (rect.left + rect.width / 2);
    const anchorTop = Number.isFinite(ptrY) ? ptrY : rect.top;
    const anchorBot = Number.isFinite(ptrY) ? ptrY + 14 : rect.bottom;
    let left = Math.round(cx - pw / 2);
    left = Math.max(M, Math.min(left, vw - pw - M));
    let top = Math.round(anchorTop - ph - GAP);
    if (top < M) top = Math.min(vh - ph - M, Math.round(anchorBot + GAP));
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(M, top)}px`;
  }

  function showPopoverFor(target, ptrX, ptrY, doc, win) {
    const el = ensurePopover(doc);
    if (!el || !target) return;
    const title = target.getAttribute("data-chart-tip-title") || "";
    const value = target.getAttribute("data-chart-tip-value") || "";
    const meta = target.getAttribute("data-chart-tip-meta") || "";
    const swatchCls = target.getAttribute("data-chart-tip-swatch") || "";
    if (!title && !value) { hidePopover(); return; }
    popTarget = target;
    const refs = el._refs;
    refs.titleEl.textContent = title;
    refs.valEl.textContent = value;
    refs.valEl.hidden = !value;
    refs.metaEl.textContent = meta;
    refs.metaEl.hidden = !meta;
    refs.swatch.className = swatchCls ? `chart-popover-swatch ${swatchCls}` : "chart-popover-swatch";
    refs.swatch.hidden = !swatchCls;
    el.hidden = false;
    el.classList.add("is-open");
    positionPopover(el, target, ptrX, ptrY, win);
  }

  function findTipTarget(node) {
    if (!node || typeof node.closest !== "function") return null;
    return node.closest("[data-chart-tip-title]");
  }

  function bindPopovers(doc, win) {
    const d = doc || (typeof document !== "undefined" ? document : null);
    const w = win || (typeof window !== "undefined" ? window : null);
    if (!d || typeof d.addEventListener !== "function") return;
    if (d === (typeof document !== "undefined" ? document : null)) {
      if (popBound) return;
      popBound = true;
    }
    d.addEventListener("pointerover", e => {
      const t = findTipTarget(e && e.target);
      if (t) showPopoverFor(t, e.clientX, e.clientY, d, w);
    });
    d.addEventListener("pointermove", e => {
      if (!popTarget || !popEl || popEl.hidden) return;
      const t = findTipTarget(e && e.target);
      if (t === popTarget) positionPopover(popEl, t, e.clientX, e.clientY, w);
    });
    d.addEventListener("pointerout", e => {
      if (!popTarget) return;
      const next = findTipTarget(e && e.relatedTarget);
      if (next !== popTarget) hidePopover();
    });
    d.addEventListener("focusin", e => {
      const t = findTipTarget(e && e.target);
      if (t) showPopoverFor(t, NaN, NaN, d, w);
    });
    d.addEventListener("focusout", e => {
      if (!popTarget) return;
      const next = findTipTarget(e && e.relatedTarget);
      if (next !== popTarget) hidePopover();
    });
    d.addEventListener("keydown", e => {
      if (e && e.key === "Escape" && popTarget) hidePopover();
    });
    if (w && typeof w.addEventListener === "function") {
      w.addEventListener("scroll", hidePopover, { capture: true, passive: true });
      w.addEventListener("resize", hidePopover, { passive: true });
    }
  }

  if (typeof document !== "undefined") bindPopovers(document, typeof window !== "undefined" ? window : undefined);

  /* ---------- timelines (Roadmap, the Pursuits timeline): one scale, one row per item ---------- */
  const DAY = 864e5, MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  /**
   * A time scale from minMs to maxMs (UTC). Ticks fall on the first of a month, quarter, half year or year, whichever
   * gives a readable number of them; January carries the year and the first tick always does.
   * @returns {{ pct: (ms: number) => number, ticks: { left: number, label: string, year: boolean }[], minMs: number, maxMs: number }}
   */
  function timeScale(minMs, maxMs) {
    const span = Math.max(30 * DAY, maxMs - minMs), end = minMs + span, months = span / (30.44 * DAY);
    const pct = ms => Math.max(0, Math.min(100, Math.round(((ms - minMs) / span) * 10000) / 100));
    const step = months <= 14 ? 1 : months <= 48 ? 3 : months <= 96 ? 6 : 12;
    const from = new Date(minMs), ticks = [];
    let y = from.getUTCFullYear(), m = Math.ceil((from.getUTCMonth() + (from.getUTCDate() > 1 ? 1 : 0)) / step) * step;
    for (let ms = Date.UTC(y, m, 1); ms < end; m += step, ms = Date.UTC(y, m, 1)) {
      const d = new Date(ms), jan = d.getUTCMonth() === 0;
      ticks.push({ left: pct(ms), label: jan ? String(d.getUTCFullYear()) : ticks.length ? MONTHS[d.getUTCMonth()] : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`, year: jan });
    }
    // The first label is long; drop it when the next one starts too close to it.
    if (ticks.length > 1 && ticks[1].left - ticks[0].left < 5 && !ticks[0].year) ticks[0].label = ticks[0].label.slice(0, 3);
    return { pct, ticks, minMs, maxMs: end };
  }
  /** "Dec 2026 to Mar 2027", or "Dec 2 to Dec 30" when both days are in one year and close together. */
  function monthRange(aMs, bMs) {
    const a = new Date(aMs), b = new Date(bMs), sameYear = a.getUTCFullYear() === b.getUTCFullYear();
    if (sameYear && bMs - aMs < 60 * DAY) return `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()} to ${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}`;
    return `${MONTHS[a.getUTCMonth()]}${sameYear ? "" : ` ${a.getUTCFullYear()}`} to ${MONTHS[b.getUTCMonth()]} ${b.getUTCFullYear()}`;
  }
  /**
   * The timeline's frame: a heading row with the ticks and Today, gridlines behind every row, then the groups. Each row
   * is a name on the left, one short fact, and its own track. Callers escape labelHtml, metaHtml and trackHtml.
   * @param {{ scale: object, todayMs: number, label: string, meta: string, caption: string,
   *   groups: { name?: string, note?: string, rows: { labelHtml: string, metaHtml?: string, trackHtml: string, cls?: string }[] }[] }} o
   */
  function timeline(o) {
    const today = o.todayMs >= o.scale.minMs && o.todayMs <= o.scale.maxMs ? o.scale.pct(o.todayMs) : null;
    const line = t => `<span class="${esc(`gt-line${t.year ? " is-year" : ""}`)}" style="left:${esc(t.left)}%"></span>`;
    const head = `<div class="gt-head" aria-hidden="true"><span class="gt-h">${esc(o.label)}</span><span class="gt-h gt-h-meta">${esc(o.meta || "")}</span><span class="gt-ticks">${
      o.scale.ticks.map((t, i) => `<span class="${esc(`gt-tick${t.year ? " is-year" : ""}${i % 2 ? " is-odd" : ""}${!t.year && o.scale.ticks[i + 1] && o.scale.ticks[i + 1].year ? " is-pre" : ""}${t.left > 97 ? " is-end" : ""}${today !== null && !t.year && t.left > today - 5 && t.left < today + 3.5 ? " is-near" : ""}`)}" style="left:${esc(t.left)}%">${esc(t.label)}</span>`).join("")}${today === null ? "" : `<span class="${esc(`gt-today-lbl${today > 95 ? " is-end" : ""}`)}" style="left:${esc(today)}%">Today</span>`}</span></div>`;
    // A group with a fold key gets a heading that opens and closes its rows; the page handles the click.
    const heading = g => !g.name ? "" : g.fold
      ? `<h3 class="gt-group-h"><button type="button" class="gt-fold" data-gt-fold="${esc(g.fold)}" aria-expanded="${esc(String(!g.closed))}">${o.foldIcon || ""}<span class="gt-group-t">${esc(g.name)}</span><span class="gt-group-n">${esc(g.note || "")}</span></button></h3>`
      : `<h3 class="gt-group-h">${esc(g.name)}<span class="gt-group-n">${esc(g.note || "")}</span></h3>`;
    const groups = o.groups.map(g => `<section class="gt-group"${g.name ? ` aria-label="${esc(g.name)}"` : ""}>${heading(g)}<div class="gt-rows"${g.closed ? " hidden" : ""}>${
      g.rows.map(x => `<div class="${esc(`gt-row${x.cls ? ` ${x.cls}` : ""}`)}"><div class="gt-name">${x.labelHtml}</div><div class="gt-meta">${x.metaHtml || ""}</div><div class="gt-track">${x.trackHtml}</div></div>`).join("")}</div></section>`).join("");
    return `<div class="gt" role="group" aria-label="${esc(o.caption)}">${head}<div class="gt-body"><div class="gt-grid" aria-hidden="true">${o.scale.ticks.map(line).join("")}${
      today === null ? "" : `<span class="gt-today" style="left:${esc(today)}%"></span>`}</div>${groups}</div></div>`;
  }

  const api = { timeScale, monthRange, timeline, barChart, horizontalBarChart, scoreRing, pipelineFunnel, funnelOtherStages, compactMoney, bindPopovers, hidePopover };
  if (typeof window !== "undefined" && window.App) window.App.charts = api;
  if (typeof globalThis !== "undefined") globalThis.__phasewickCharts = api;
})();
