// n8n-style node-and-arrow FLOW VIEW for the Capability Roadmap page (#/roadmap), third layout alongside
// Timeline and Board. Pure graph/layout/render functions live here so they can run DOM-less in a bare `vm`
// context (loaded by roadmap.js which looks up window.App.roadmapFlow lazily at draw time).
// Pattern follows app/public/charts.js: self-hosted SVG, no external libs, CSP script-src 'self' safe.
(function () {
  "use strict";
  const esc = s => (typeof window !== "undefined" && window.App && window.App.esc)
    ? window.App.esc(s)
    : String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const DEFAULT_COCOM_ORDER = ["AFRICOM", "CENTCOM", "CYBERCOM", "EUCOM", "INDOPACOM", "NORTHCOM", "SOCOM", "SOUTHCOM", "SPACECOM", "STRATCOM", "TRANSCOM", "Other"];
  const DEFAULT_STATUS_TONE = { __proto__: null, Planned: "info", "In Progress": "warn", Fielded: "ok", "On Hold": "neutral", Completed: "done" };
  // Highest-priority status wins the node/edge color when several different statuses are aggregated.
  const STATUS_PRIORITY = ["In Progress", "Planned", "On Hold", "Fielded", "Completed"];

  const r1 = n => Math.round(n * 10) / 10;
  const r1z = n => Math.round(n * 100) / 100;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  // Only shows a pursuit title/agency when the item actually carries a pursuitId. Defends against a
  // malformed/forged item shape (pursuitId:"" with a non-empty pursuitTitle) ever leaking that text,
  // even though the real roadmap API only ever blanks both together.
  const safePursuitId = it => String((it && it.pursuitId) || "").trim();
  const safeTitle = it => (safePursuitId(it) ? String((it && it.pursuitTitle) || "").trim() : "");
  const safeAgency = it => (safePursuitId(it) ? String((it && it.pursuitAgency) || "").trim() : "");

  function pickStatus(statusCounts) {
    for (const s of STATUS_PRIORITY) if (statusCounts.has(s)) return s;
    const first = statusCounts.size ? Array.from(statusCounts)[0] : "Planned";
    return first;
  }

  /**
   * Pure graph builder: derives opportunity / platform / COCOM nodes and the edges between them from the
   * roadmap `items` array only (never looks anything up elsewhere, so a pursuit title the API hid from this
   * user can never leak back in). opts: { statusTone, cocomOrder }.
   */
  function buildGraph(items, opts) {
    const o = opts || {};
    const statusTone = o.statusTone || DEFAULT_STATUS_TONE;
    const cocomOrder = Array.isArray(o.cocomOrder) && o.cocomOrder.length ? o.cocomOrder : DEFAULT_COCOM_ORDER;
    const list = Array.isArray(items) ? items : [];

    const oppMap = new Map();
    const platMap = new Map();
    const cocMap = new Map();
    const oppPlatEdges = new Map();
    const platCocEdges = new Map();

    for (const raw of list) {
      const it = raw || {};
      const platformRaw = String(it.platform || "").trim();
      if (!platformRaw) continue; // nothing to anchor a platform/COCOM node on
      const platformKey = platformRaw.toLowerCase();
      const cocom = String(it.cocom || "Other").trim() || "Other";
      const status = String(it.status || "Planned");
      const pursuitId = safePursuitId(it);

      let plat = platMap.get(platformKey);
      if (!plat) { plat = { id: `plat:${platformKey}`, kind: "platform", key: platformKey, label: platformRaw, statuses: new Map(), itemIds: [] }; platMap.set(platformKey, plat); }
      plat.itemIds.push(String(it.id || ""));
      plat.statuses.set(status, (plat.statuses.get(status) || 0) + 1);

      let coc = cocMap.get(cocom);
      if (!coc) { coc = { id: `coc:${cocom}`, kind: "cocom", key: cocom, label: cocom, statuses: new Map(), itemIds: [], platformKeys: new Set() }; cocMap.set(cocom, coc); }
      coc.itemIds.push(String(it.id || ""));
      coc.statuses.set(status, (coc.statuses.get(status) || 0) + 1);
      coc.platformKeys.add(platformKey);

      const pcKey = `${plat.id}|${coc.id}`;
      let pcEdge = platCocEdges.get(pcKey);
      if (!pcEdge) { pcEdge = { id: pcKey, from: plat.id, to: coc.id, count: 0, statuses: new Map(), itemIds: [] }; platCocEdges.set(pcKey, pcEdge); }
      pcEdge.count++; pcEdge.statuses.set(status, (pcEdge.statuses.get(status) || 0) + 1); pcEdge.itemIds.push(String(it.id || ""));

      if (pursuitId) {
        let opp = oppMap.get(pursuitId);
        if (!opp) {
          opp = { id: `opp:${pursuitId}`, kind: "opportunity", key: pursuitId, pursuitId, label: safeTitle(it), sublabel: safeAgency(it), statuses: new Map(), itemIds: [] };
          oppMap.set(pursuitId, opp);
        }
        opp.itemIds.push(String(it.id || ""));
        opp.statuses.set(status, (opp.statuses.get(status) || 0) + 1);

        const opKey = `${opp.id}|${plat.id}`;
        let opEdge = oppPlatEdges.get(opKey);
        if (!opEdge) { opEdge = { id: opKey, from: opp.id, to: plat.id, count: 0, statuses: new Map(), itemIds: [] }; oppPlatEdges.set(opKey, opEdge); }
        opEdge.count++; opEdge.statuses.set(status, (opEdge.statuses.get(status) || 0) + 1); opEdge.itemIds.push(String(it.id || ""));
      }
    }

    const finalize = n => {
      const status = pickStatus(n.statuses);
      n.status = status;
      n.tone = statusTone[status] || "neutral";
      delete n.statuses;
      return n;
    };

    const opportunities = Array.from(oppMap.values()).map(finalize)
      .sort((a, b) => a.label.localeCompare(b.label) || a.pursuitId.localeCompare(b.pursuitId));

    const platforms = Array.from(platMap.values()).map(n => { finalize(n); n.sublabel = plural(n.itemIds.length, "item"); return n; })
      .sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));

    const knownCocoms = cocomOrder.filter(c => cocMap.has(c)).map(c => cocMap.get(c));
    const extraCocoms = Array.from(cocMap.keys()).filter(c => !cocomOrder.includes(c)).sort((a, b) => a.localeCompare(b)).map(c => cocMap.get(c));
    const cocoms = knownCocoms.concat(extraCocoms).map(n => {
      const platCount = n.platformKeys.size;
      delete n.platformKeys;
      finalize(n);
      n.sublabel = plural(platCount, "platform");
      return n;
    });

    const finalizeEdge = e => { e.status = pickStatus(e.statuses); e.tone = statusTone[e.status] || "neutral"; delete e.statuses; return e; };
    const oppPlatform = Array.from(oppPlatEdges.values()).map(finalizeEdge);
    const platCocom = Array.from(platCocEdges.values()).map(finalizeEdge);

    return { nodes: { opportunity: opportunities, platform: platforms, cocom: cocoms }, edges: { oppPlatform, platCocom } };
  }

  const NODE_W = 272, NODE_H = 60, ROW_GAP = 14, GROUP_GAP = 18, COL_GAP = 112, PAD = 32, HEADER_H = 44;

  /**
   * Pure layout: up to three left-to-right columns (Opportunities, Platforms, COCOMs). Order runs right to
   * left from the fixed COCOM order: platforms sort by the COCOMs they feed, opportunities by the platforms
   * they feed (ties broken by label), so each platform's opportunities sit together as one block.
   * The tallest column is stacked top to bottom (with a little extra space between blocks); every other
   * column lines each node up with the middle of the nodes it connects to, pushed down only to avoid
   * overlap. That keeps edges short and close to horizontal instead of fanning out from the middle of a
   * very tall column. Empty columns take no width. Deterministic; handles 0, 1 or many nodes.
   */
  function layoutGraph(graph) {
    const g = graph && graph.nodes ? graph : { nodes: { opportunity: [], platform: [], cocom: [] }, edges: { oppPlatform: [], platCocom: [] } };
    const opportunities = g.nodes.opportunity || [];
    const platforms = g.nodes.platform || [];
    const cocoms = g.nodes.cocom || [];
    const oppPlatform = (g.edges && g.edges.oppPlatform) || [];
    const platCocom = (g.edges && g.edges.platCocom) || [];

    const cocOrder = cocoms.slice(); // buildGraph already applies the COCOM order
    const cocIndex = new Map(cocOrder.map((n, i) => [n.id, i]));
    const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
    // Mean index of the nodes on the far side of `edges` (edge.from = this node). Infinity when unconnected.
    const rightBary = (nodeId, edges, indexOf) => {
      const idxs = edges.filter(e => e.from === nodeId).map(e => indexOf.get(e.to)).filter(i => i !== undefined);
      return idxs.length ? avg(idxs) : Infinity;
    };
    const orderBy = (nodes, edges, indexOf) => nodes
      .map(n => ({ n, b: rightBary(n.id, edges, indexOf) }))
      .sort((a, b) => (a.b === b.b ? 0 : a.b - b.b) || String(a.n.label).localeCompare(String(b.n.label)) || String(a.n.id).localeCompare(String(b.n.id)));

    const platRanked = orderBy(platforms, platCocom, cocIndex);
    const platOrder = platRanked.map(x => x.n);
    const platIndex = new Map(platOrder.map((n, i) => [n.id, i]));
    const oppRanked = orderBy(opportunities, oppPlatform, platIndex);
    const oppOrder = oppRanked.map(x => x.n);
    const groupKey = new Map(oppRanked.map(x => [x.n.id, x.b]).concat(platRanked.map(x => [x.n.id, x.b])));

    const columns = [
      { kind: "opportunity", label: "Opportunities", nodes: oppOrder },
      { kind: "platform", label: "Platforms", nodes: platOrder },
      { kind: "cocom", label: "COCOMs", nodes: cocOrder }
    ];

    // x: empty columns collapse so a roadmap with no linked pursuits doesn't open on a blank strip.
    let nextX = PAD;
    columns.forEach(col => { col.x = nextX; if (col.nodes.length) nextX += NODE_W + COL_GAP; });
    const usedCols = columns.filter(c => c.nodes.length).length;

    // y: stack the anchor (tallest) column, then align its neighbours outward from it.
    const top = HEADER_H + PAD;
    const ys = new Map();
    const anchor = columns.reduce((best, c, i) => (c.nodes.length > columns[best].nodes.length ? i : best), 0);
    let cursor = top;
    columns[anchor].nodes.forEach((n, ri) => {
      if (ri > 0) {
        const prev = columns[anchor].nodes[ri - 1];
        cursor += ROW_GAP + (groupKey.has(n.id) && groupKey.get(n.id) !== groupKey.get(prev.id) ? GROUP_GAP : 0);
      }
      ys.set(n.id, cursor);
      cursor += NODE_H;
    });
    const allEdges = oppPlatform.concat(platCocom);
    const placeAgainst = (ci, refCi) => {
      const refIds = new Set(columns[refCi].nodes.map(n => n.id));
      let floor = -Infinity;
      columns[ci].nodes.forEach(n => {
        const centers = allEdges
          .filter(e => (e.from === n.id && refIds.has(e.to)) || (e.to === n.id && refIds.has(e.from)))
          .map(e => ys.get(e.from === n.id ? e.to : e.from))
          .filter(y => y !== undefined)
          .map(y => y + NODE_H / 2);
        const want = centers.length ? avg(centers) - NODE_H / 2 : (floor === -Infinity ? top : floor);
        const y = Math.max(want, floor === -Infinity ? top : floor);
        ys.set(n.id, y);
        floor = y + NODE_H + ROW_GAP;
      });
    };
    for (let ci = anchor + 1; ci < columns.length; ci++) placeAgainst(ci, ci - 1);
    for (let ci = anchor - 1; ci >= 0; ci--) placeAgainst(ci, ci + 1);

    const positions = {};
    const flatNodes = [];
    let bottom = top;
    columns.forEach((col, ci) => {
      col.nodes.forEach(n => {
        const y = ys.get(n.id);
        const pos = { id: n.id, kind: n.kind, col: ci, x: r1(col.x), y: r1(y), w: NODE_W, h: NODE_H, node: n };
        positions[n.id] = pos;
        flatNodes.push(pos);
        bottom = Math.max(bottom, y + NODE_H);
      });
    });

    const width = r1(PAD * 2 + Math.max(1, usedCols) * NODE_W + Math.max(0, usedCols - 1) * COL_GAP);
    const height = r1(bottom + PAD);

    return { width, height, nodeWidth: NODE_W, nodeHeight: NODE_H, headerHeight: HEADER_H, columns, positions, nodes: flatNodes };
  }

  // ---------- pure pan/zoom helpers (DOM-less, so mountFlow's math is testable on its own) ----------
  // Transforms are in real screen pixels (the SVG has no viewBox), so scale 1 = 14px node labels.
  const ZOOM_MIN = 0.2, ZOOM_MAX = 3;
  // Fit never shrinks below this: a big roadmap opens readable at the top, and you pan or scroll for the rest.
  const FIT_MIN = 0.8, FIT_MAX = 1.25;
  const clampZoom = z => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(z) || ZOOM_MIN));
  function fitTransform(contentW, contentH, viewportW, viewportH, padding, minScale) {
    const pad = padding == null ? 24 : padding;
    const floor = minScale == null ? FIT_MIN : Number(minScale) || 0;
    const cw = Math.max(1, Number(contentW) || 1), ch = Math.max(1, Number(contentH) || 1);
    const vw = Math.max(1, Number(viewportW) || 1), vh = Math.max(1, Number(viewportH) || 1);
    const availW = Math.max(1, vw - pad * 2), availH = Math.max(1, vh - pad * 2);
    let fitted = Math.min(availW / cw, availH / ch, FIT_MAX);
    // Too tall to show whole at a readable size: fill the width instead (up to 100%) and start at the top.
    if (fitted < floor) fitted = Math.max(floor, Math.min(availW / cw, 1));
    const scale = clampZoom(fitted);
    // Centered when it fits; otherwise pinned to the top/left edge so the start of the graph is on screen.
    const x = cw * scale <= availW ? (vw - cw * scale) / 2 : pad;
    const y = ch * scale <= availH ? (vh - ch * scale) / 2 : pad;
    return { scale: r1z(scale), x: r1(x), y: r1(y) };
  }
  // Keep at least `keep` px of the graph on screen so a stray drag can't lose it entirely.
  function clampPan(tf, contentW, contentH, viewportW, viewportH, keep) {
    const k = keep == null ? 120 : keep;
    const w = Math.max(1, Number(contentW) || 1) * tf.scale, h = Math.max(1, Number(contentH) || 1) * tf.scale;
    const vw = Math.max(1, Number(viewportW) || 1), vh = Math.max(1, Number(viewportH) || 1);
    const kx = Math.min(k, w, vw), ky = Math.min(k, h, vh);
    const x = Math.min(vw - kx, Math.max(kx - w, Number(tf.x) || 0));
    const y = Math.min(vh - ky, Math.max(ky - h, Number(tf.y) || 0));
    return { scale: tf.scale, x, y };
  }

  // ---------- SVG rendering (pure string builder; no DOM access) ----------
  const GLYPHS = {
    opportunity: '<path d="M6 3v18" fill="none"/><path d="M6 4h12l-3 3.5L18 11H6" fill="none"/>',
    platform: '<path d="M12 3l9 5-9 5-9-5 9-5z" fill="none"/><path d="M3 12l9 5 9-5" fill="none"/><path d="M3 16l9 5 9-5" fill="none"/>',
    cocom: '<circle cx="12" cy="12" r="8.5" fill="none"/><path d="M3.5 12h17M12 3.5c2.4 2.5 3.5 5.3 3.5 8.5s-1.1 6-3.5 8.5c-2.4-2.5-3.5-5.3-3.5-8.5s1.1-6 3.5-8.5z" fill="none"/>'
  };

  // Rough estimate for how many characters fit at the given pixel width in the card's label/sublabel font.
  const charCap = (w, perChar) => Math.max(4, Math.floor(w / perChar));
  function truncate(s, cap) {
    const str = String(s || "");
    return str.length > cap ? `${str.slice(0, Math.max(1, cap - 1))}\u2026` : str;
  }

  function nodeMarkup(pos) {
    const n = pos.node;
    const w = pos.w, h = pos.h;
    const labelCap = charCap(w - 82, 7.3);
    const subCap = charCap(w - 82, 6.8);
    const label = truncate(n.label || (n.kind === "opportunity" ? "Untitled pursuit" : n.key || ""), labelCap);
    const sub = truncate(n.sublabel || "", subCap);
    const titleText = [n.label || n.key, n.sublabel].filter(Boolean).join(" \u00b7 ");
    const isOpp = n.kind === "opportunity";
    const role = isOpp ? "link" : "button";
    const extraAttrs = isOpp
      ? ` data-rmf-href="${esc(`#/pursuit/${encodeURIComponent(n.pursuitId)}`)}"`
      : ` aria-pressed="false"`;
    return `<g class="rmf-node rmf-node-${esc(n.kind)} rmf-tone-${esc(n.tone)}" data-rmf-node="${esc(n.id)}" data-kind="${esc(n.kind)}" data-item-ids="${esc(n.itemIds.join(","))}" tabindex="0" role="${esc(role)}"${extraAttrs} transform="${esc(`translate(${pos.x} ${pos.y})`)}">` +
      `<title>${esc(titleText || n.id)}</title>` +
      `<rect class="rmf-card" x="0" y="0" width="${esc(w)}" height="${esc(h)}" rx="14"/>` +
      `<circle class="rmf-port rmf-port-l" cx="0" cy="${esc(h / 2)}" r="4"/>` +
      `<circle class="rmf-port rmf-port-r" cx="${esc(w)}" cy="${esc(h / 2)}" r="4"/>` +
      `<circle class="rmf-badge" cx="28" cy="${esc(h / 2)}" r="14"/>` +
      `<svg x="18" y="${esc(h / 2 - 10)}" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="rmf-glyph">${GLYPHS[n.kind] || ""}</svg>` +
      `<text class="rmf-label" x="54" y="${esc(h / 2 - 4)}">${esc(label)}</text>` +
      `<text class="rmf-sublabel" x="54" y="${esc(h / 2 + 14)}">${esc(sub)}</text>` +
      `<circle class="rmf-status-dot rmf-tone-${esc(n.tone)}" cx="${esc(w - 14)}" cy="${esc(h / 2)}" r="5"><title>${esc(n.status)}</title></circle>` +
      `</g>`;
  }

  function edgeMarkup(edge, positions) {
    const from = positions[edge.from], to = positions[edge.to];
    if (!from || !to) return "";
    const x1 = from.x + from.w, y1 = r1(from.y + from.h / 2);
    const x2 = to.x, y2 = r1(to.y + to.h / 2);
    const dx = Math.max(24, r1((x2 - x1) / 2));
    const d = `M ${x1} ${y1} C ${r1(x1 + dx)} ${y1}, ${r1(x2 - dx)} ${y2}, ${x2} ${y2}`;
    const midX = r1((x1 + x2) / 2), midY = r1((y1 + y2) / 2);
    const pill = edge.count > 1
      ? `<g class="rmf-edge-pill rmf-tone-${esc(edge.tone)}" transform="${esc(`translate(${midX} ${midY})`)}"><rect x="-12" y="-8" width="24" height="16" rx="8"/><text text-anchor="middle" y="4">${esc(edge.count)}</text></g>`
      : "";
    return `<g class="rmf-edge" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}">` +
      `<path class="rmf-edge-path" d="${esc(d)}" fill="none"/>` +
      `<title>${esc(`${edge.count} item${edge.count === 1 ? "" : "s"} \u00b7 ${edge.status}`)}</title>` +
      `${pill}</g>`;
  }

  /** Visually-hidden data table mirroring roadmap.js's timeline, for screen readers. */
  function srTable(items) {
    const rows = items.map(raw => {
      const it = raw || {};
      const pursuit = safeTitle(it) || "None";
      const dates = `${it.startDate || ""} to ${it.endDate || ""}`;
      return `<tr><td>${esc(it.cocom || "Other")}</td><td>${esc(it.platform || "")}</td><td>${esc(pursuit)}</td><td>${esc(dates)}</td><td>${esc(it.status || "")}</td></tr>`;
    }).join("");
    return `<div class="sr-only"><table><caption>Capability roadmap flow diagram</caption><thead><tr><th scope="col">COCOM</th><th scope="col">Platform</th><th scope="col">Pursuit</th><th scope="col">Dates</th><th scope="col">Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  const STATUS_ORDER_FOR_LEGEND = ["Planned", "In Progress", "Fielded", "On Hold", "Completed"];

  function legendMarkup(statusTone) {
    const chips = STATUS_ORDER_FOR_LEGEND.map(s => `<span class="rmf-legend-item"><span class="rmf-legend-dot rmf-tone-${esc(statusTone[s] || "neutral")}"></span>${esc(s)}</span>`).join("");
    return `<div class="rmf-legend" aria-hidden="true">${chips}<span class="rmf-legend-hint">Drag or scroll to move \u00b7 Ctrl/\u2318 + scroll to zoom</span></div>`;
  }

  /**
   * Pure HTML string renderer. Must run with no DOM access: everything here is string building only.
   * opts: { editable, statusTone, cocomOrder }.
   */
  function renderFlow(items, opts) {
    const o = opts || {};
    const statusTone = o.statusTone || DEFAULT_STATUS_TONE;
    const cocomOrder = o.cocomOrder || DEFAULT_COCOM_ORDER;
    const list = Array.isArray(items) ? items : [];

    const graph = buildGraph(list, { statusTone, cocomOrder });
    const layout = layoutGraph(graph);

    const headers = layout.columns.filter(c => c.nodes.length).map(c => `<text class="rmf-col-head" x="${esc(c.x + layout.nodeWidth / 2)}" y="22" text-anchor="middle">${esc(c.label)}</text>`).join("");
    const nodesMarkup = layout.nodes.map(nodeMarkup).join("");
    const edgesMarkup = graph.edges.oppPlatform.concat(graph.edges.platCocom).map(e => edgeMarkup(e, layout.positions)).join("");

    // A minimal, privacy-safe index of items keyed by id, used by mountFlow to build the pin detail panel
    // without re-fetching anything or looking up data this module was never given.
    const itemIndex = {};
    for (const raw of list) {
      const it = raw || {};
      const id = String(it.id || "");
      if (!id) continue;
      itemIndex[id] = {
        id, platform: String(it.platform || ""), cocom: String(it.cocom || "Other"),
        pursuitId: safePursuitId(it), pursuitTitle: safeTitle(it),
        startDate: String(it.startDate || ""), endDate: String(it.endDate || ""), status: String(it.status || "Planned")
      };
    }

    const ariaLabel = `Roadmap flow diagram: ${graph.nodes.opportunity.length} opportunities, ${graph.nodes.platform.length} platforms, ${graph.nodes.cocom.length} COCOMs.`;

    return `<div class="card rmf-wrap" role="group" aria-label="Roadmap flow diagram" data-rmf-items="${esc(JSON.stringify(itemIndex))}">` +
      `<div class="rmf-toolbar">${legendMarkup(statusTone)}` +
      `<div class="rmf-zoom-controls" role="group" aria-label="Flow zoom and pan controls">` +
      `<button type="button" class="icon-btn sm" data-rmf-action="zoom-out" aria-label="Zoom out">\u2212</button>` +
      `<button type="button" class="btn ghost sm" data-rmf-action="fit" title="Fit to the canvas at a readable size">Fit</button>` +
      `<button type="button" class="btn ghost sm rmf-zoom-pct" data-rmf-action="reset" aria-label="Zoom to 100%" title="Zoom to 100%">100%</button>` +
      `<button type="button" class="icon-btn sm" data-rmf-action="zoom-in" aria-label="Zoom in">+</button>` +
      `</div></div>` +
      `<div class="rmf-stage"><div class="rmf-canvas" tabindex="0" data-rmf-canvas role="img" aria-label="${esc(ariaLabel)}">` +
      `<svg class="rmf-svg" data-rmf-w="${esc(layout.width)}" data-rmf-h="${esc(layout.height)}" aria-hidden="true" focusable="false">` +
      `<g class="rmf-viewport" data-rmf-viewport>${headers}${edgesMarkup}${nodesMarkup}</g>` +
      `</svg></div>` +
      `<aside class="rmf-detail" data-rmf-detail aria-label="Selected in the flow" hidden></aside></div>` +
      `${srTable(list)}</div>`;
  }

  // ---------- DOM mounting: pan/zoom/pin interactions. Only this function touches `document`. ----------
  function mountFlow(rootEl, opts) {
    const o = opts || {};
    const editable = !!o.editable;
    const win = typeof window !== "undefined" ? window : {};
    const App = win.App || {};
    const canvas = rootEl && rootEl.querySelector(".rmf-canvas");
    if (!rootEl || !canvas) return () => {};
    const viewport = canvas.querySelector("[data-rmf-viewport]");
    const svg = canvas.querySelector(".rmf-svg");
    const detail = rootEl.querySelector("[data-rmf-detail]");
    let itemIndex = {};
    const holder = rootEl.matches && rootEl.matches("[data-rmf-items]") ? rootEl : rootEl.querySelector("[data-rmf-items]");
    try { itemIndex = JSON.parse((holder && holder.getAttribute("data-rmf-items")) || "{}"); } catch (e) { itemIndex = {}; }

    // Content size comes from data attributes: the SVG deliberately has no viewBox, so the viewport
    // transform is in real screen pixels. (A viewBox here scaled the whole graph down a second time,
    // which is why Fit used to leave a sliver and full zoom-in still had tiny text.)
    const contentW = Number(svg && svg.getAttribute("data-rmf-w")) || 100;
    const contentH = Number(svg && svg.getAttribute("data-rmf-h")) || 100;
    const pctBtn = rootEl.querySelector(".rmf-zoom-pct");

    let tf = { scale: 1, x: 0, y: 0 };
    let pinnedId = null;
    let userMoved = false; // once they pan or zoom, a window resize stops re-fitting under them
    const listeners = []; // [el, type, fn]
    const on = (el, type, fn, opts2) => { el.addEventListener(type, fn, opts2); listeners.push([el, type, fn, opts2]); };

    const viewportSize = () => ({ w: canvas.clientWidth || contentW, h: canvas.clientHeight || contentH });
    const applyTransform = () => {
      const s = viewportSize();
      // Dragging stops while more than half the view still shows the graph, so it never ends on an empty canvas.
      tf = clampPan(tf, contentW, contentH, s.w, s.h, Math.max(120, Math.min(s.w, s.h) * 0.6));
      if (viewport) viewport.setAttribute("transform", `translate(${r1(tf.x)} ${r1(tf.y)}) scale(${r1z(tf.scale)})`);
      if (pctBtn) pctBtn.textContent = `${Math.round(tf.scale * 100)}%`;
    };
    const doFit = () => { const s = viewportSize(); tf = fitTransform(contentW, contentH, s.w, s.h, 24); applyTransform(); };
    const zoomTo = (next, cx, cy) => {
      const s = viewportSize();
      const anchorX = cx == null ? s.w / 2 : cx, anchorY = cy == null ? s.h / 2 : cy;
      const z = clampZoom(next);
      const wx = (anchorX - tf.x) / tf.scale, wy = (anchorY - tf.y) / tf.scale;
      tf = { scale: z, x: anchorX - wx * z, y: anchorY - wy * z };
      userMoved = true;
      applyTransform();
    };
    const zoomBy = (factor, cx, cy) => zoomTo(tf.scale * factor, cx, cy);
    // 100%: keep whatever is at the top-left corner of the view where it is, at real size.
    const doReset = () => zoomTo(1, 0, 0);
    const panBy = (dx, dy) => { tf = { scale: tf.scale, x: tf.x + dx, y: tf.y + dy }; userMoved = true; applyTransform(); };

    doFit();
    if (typeof win.ResizeObserver === "function") {
      const ro = new win.ResizeObserver(() => { if (!userMoved) doFit(); else applyTransform(); });
      ro.observe(canvas);
      listeners.push([{ removeEventListener: () => ro.disconnect() }, "resize", null]);
    }

    // ---------- toolbar buttons ----------
    rootEl.querySelectorAll("[data-rmf-action]").forEach(btn => {
      on(btn, "click", () => {
        const act = btn.getAttribute("data-rmf-action");
        if (act === "zoom-in") zoomBy(1.25);
        else if (act === "zoom-out") zoomBy(1 / 1.25);
        else if (act === "fit") { userMoved = false; doFit(); }
        else if (act === "reset") doReset();
      });
    });

    // ---------- pan (pointer drag) + click-through protection ----------
    let dragging = false, dragMoved = false, dragStart = null;
    const MOVE_THRESHOLD = 4;
    on(canvas, "pointerdown", e => {
      if (e.button != null && e.button !== 0) return;
      dragging = true; dragMoved = false;
      dragStart = { px: e.clientX, py: e.clientY, tx: tf.x, ty: tf.y };
    });
    on(canvas, "pointermove", e => {
      if (!dragging || !dragStart) return;
      const dx = e.clientX - dragStart.px, dy = e.clientY - dragStart.py;
      if (!dragMoved && Math.hypot(dx, dy) > MOVE_THRESHOLD) {
        dragMoved = true;
        // Captured only once it is a drag: capturing on press would send the click to the canvas instead of the node.
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      if (dragMoved) { tf = { scale: tf.scale, x: dragStart.tx + dx, y: dragStart.ty + dy }; userMoved = true; applyTransform(); canvas.classList.add("is-panning"); }
    });
    const endDrag = e => {
      if (!dragging) return;
      dragging = false;
      canvas.classList.remove("is-panning");
      try { if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    };
    on(canvas, "pointerup", endDrag);
    on(canvas, "pointercancel", endDrag);

    // Ctrl/Cmd + wheel (and trackpad pinch, which arrives as ctrl+wheel) zooms smoothly around the pointer.
    // A plain wheel moves the graph while there is more of it in that direction, then lets the page scroll.
    on(canvas, "wheel", e => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewportSize().h : 1;
      const rect = canvas.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const dy = Math.max(-60, Math.min(60, e.deltaY * unit));
        zoomBy(Math.exp(-dy * 0.006), e.clientX - rect.left, e.clientY - rect.top);
        return;
      }
      const s = viewportSize();
      let dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      const w = contentW * tf.scale, h = contentH * tf.scale, edge = 24;
      const canDown = tf.y + h > s.h - edge, canUp = tf.y < edge;
      const canRight = tf.x + w > s.w - edge, canLeft = tf.x < edge;
      const moveY = (dy > 0 && canDown) || (dy < 0 && canUp);
      const moveX = (dx > 0 && canRight) || (dx < 0 && canLeft);
      if (!moveX && !moveY) return; // nothing more to see that way: let the page scroll
      e.preventDefault();
      const nx = moveX ? Math.max(Math.min(tf.x - dx, edge), Math.min(tf.x, s.w - edge - w)) : tf.x;
      const ny = moveY ? Math.max(Math.min(tf.y - dy, edge), Math.min(tf.y, s.h - edge - h)) : tf.y;
      panBy(nx - tf.x, ny - tf.y);
    }, { passive: false });

    on(canvas, "keydown", e => {
      if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomBy(1.25); }
      else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomBy(1 / 1.25); }
      else if (e.key === "0") { e.preventDefault(); doReset(); }
      else if (e.key === "f" || e.key === "F") { e.preventDefault(); userMoved = false; doFit(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); panBy(60, 0); }
      else if (e.key === "ArrowRight") { e.preventDefault(); panBy(-60, 0); }
      else if (e.key === "ArrowUp") { e.preventDefault(); panBy(0, 60); }
      else if (e.key === "ArrowDown") { e.preventDefault(); panBy(0, -60); }
      else if (e.key === "Escape" && pinnedId) { unpin(); }
    });

    // ---------- node hover / focus / pin highlighting ----------
    const relatedIds = id => {
      const related = new Set([id]);
      viewport.querySelectorAll(".rmf-edge").forEach(edge => {
        const from = edge.getAttribute("data-from"), to = edge.getAttribute("data-to");
        if (from === id || to === id) { related.add(from); related.add(to); edge.classList.add("rmf-is-related"); }
        else edge.classList.remove("rmf-is-related");
      });
      return related;
    };
    const clearHighlight = () => {
      viewport.classList.remove("rmf-has-active");
      viewport.querySelectorAll(".rmf-is-related").forEach(x => x.classList.remove("rmf-is-related"));
    };
    const highlight = id => {
      const related = relatedIds(id);
      viewport.classList.add("rmf-has-active");
      viewport.querySelectorAll("[data-rmf-node]").forEach(n => n.classList.toggle("rmf-is-related", related.has(n.getAttribute("data-rmf-node"))));
    };

    function closeDetail() { if (detail) { detail.hidden = true; detail.innerHTML = ""; } }

    function unpin() {
      if (!pinnedId) return;
      const prev = viewport.querySelector(`[data-rmf-node="${cssEscape(pinnedId)}"]`);
      if (prev) prev.setAttribute("aria-pressed", "false");
      pinnedId = null;
      clearHighlight();
      closeDetail();
    }

    function cssEscape(s) {
      return String(s).replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`);
    }

    // App icons when the app is loaded; plain glyphs otherwise (tests run this file without the app).
    const glyph = (name, fallback) => (typeof App.icon === "function" ? App.icon(name) : fallback);

    function renderDetail(node) {
      if (!detail) return;
      const rows = (node.getAttribute("data-item-ids") || "").split(",").map(id => itemIndex[id]).filter(Boolean);
      const kind = node.getAttribute("data-kind"), tones = o.statusTone || DEFAULT_STATUS_TONE;
      const fmtDate = App.fmtDate || (d => d);
      const count = key => rows.reduce((m, it) => m.set(it[key], (m.get(it[key]) || 0) + 1), new Map());
      // A platform lists the COCOMs it serves; a COCOM lists the platforms that feed it.
      const other = Array.from(count(kind === "platform" ? "cocom" : "platform").keys());
      const title = kind === "platform" ? (rows[0] || {}).platform : (rows[0] || {}).cocom;
      const byStatus = count("status"), statuses = STATUS_ORDER_FOR_LEGEND.filter(s => byStatus.has(s));
      const list = rows.map(it => {
        const name = it.pursuitId ? it.pursuitTitle || "Linked pursuit" : it.platform;
        const main = it.pursuitId
          ? `<a class="rec-link" href="${esc(`#/pursuit/${encodeURIComponent(it.pursuitId)}`)}">${esc(name)}</a>`
          : `<button type="button" class="link-btn" data-rm-action="details" data-id="${esc(it.id)}">${esc(name)}</button>`;
        const acts = editable
          ? `<span class="rmf-detail-acts"><button type="button" class="icon-btn sm bare" data-rm-action="edit" data-id="${esc(it.id)}" aria-label="${esc(`Edit ${name}`)}" title="Edit">${glyph("edit", "\u270e")}</button><button type="button" class="icon-btn sm bare" data-rm-action="delete" data-id="${esc(it.id)}" aria-label="${esc(`Delete ${name}`)}" title="Delete">${glyph("trash", "\u2715")}</button></span>`
          : "";
        return `<li><span class="rmf-legend-dot rmf-tone-${esc(tones[it.status] || "neutral")}" title="${esc(it.status)}"></span><div>${main}<span class="rmf-detail-dates">${esc(fmtDate(it.startDate) || it.startDate)} \u2013 ${esc(fmtDate(it.endDate) || it.endDate)}</span></div>${acts}</li>`;
      }).join("");
      detail.innerHTML = `<div class="rmf-detail-head"><h3>${esc(title || "")}</h3><button type="button" class="icon-btn sm bare" data-rmf-action="close-detail" aria-label="Close details" title="Close">${glyph("x", "\u2715")}</button></div>` +
        `<p class="rmf-detail-sub">${esc(`${kind === "platform" ? "Platform" : "COCOM"} \u00b7 ${plural(rows.length, "item")}`)}</p>` +
        `<h4>${kind === "platform" ? "COCOMs" : "Platforms"}</h4><p>${esc(other.join(", "))}</p>` +
        `<h4>Status</h4><ul class="rmf-detail-status">${statuses.map(s => `<li><span class="rmf-legend-dot rmf-tone-${esc(tones[s] || "neutral")}"></span>${esc(s)}<strong>${esc(byStatus.get(s))}</strong></li>`).join("")}</ul>` +
        `<h4>Items</h4><ul class="rmf-detail-list">${list}</ul>`;
      detail.hidden = false;
      on(detail.querySelector("[data-rmf-action='close-detail']"), "click", () => { const n = pinnedId; unpin(); const back = n && viewport.querySelector(`[data-rmf-node="${cssEscape(n)}"]`); if (back && back.focus) back.focus(); });
    }

    function activateNode(node) {
      const kind = node.getAttribute("data-kind");
      const id = node.getAttribute("data-rmf-node");
      if (kind === "opportunity") {
        const href = node.getAttribute("data-rmf-href");
        if (href && win.location) win.location.hash = href.replace(/^#/, "");
        return;
      }
      if (pinnedId === id) { unpin(); return; }
      if (pinnedId) {
        const prev = viewport.querySelector(`[data-rmf-node="${cssEscape(pinnedId)}"]`);
        if (prev) prev.setAttribute("aria-pressed", "false");
      }
      pinnedId = id;
      node.setAttribute("aria-pressed", "true");
      highlight(id);
      renderDetail(node);
    }

    viewport.querySelectorAll("[data-rmf-node]").forEach(node => {
      on(node, "pointerenter", () => { if (!dragging) highlight(node.getAttribute("data-rmf-node")); });
      on(node, "pointerleave", () => { if (!pinnedId) clearHighlight(); else highlight(pinnedId); });
      on(node, "focus", () => highlight(node.getAttribute("data-rmf-node")));
      on(node, "blur", () => { if (!pinnedId) clearHighlight(); else highlight(pinnedId); });
      on(node, "click", () => { if (dragMoved) return; activateNode(node); });
      on(node, "keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activateNode(node); }
      });
    });

    return function destroy() {
      listeners.forEach(([el, type, fn, lopts]) => { try { el.removeEventListener(type, fn, lopts); } catch (e) { /* ignore */ } });
      listeners.length = 0;
    };
  }

  const api = { buildGraph, layoutGraph, renderFlow, mountFlow, clampZoom, fitTransform, clampPan };
  if (typeof window !== "undefined" && window.App) window.App.roadmapFlow = api;
  if (typeof globalThis !== "undefined") globalThis.__phasewickRoadmapFlow = api;
})();
