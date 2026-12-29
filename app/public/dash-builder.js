// The widget builder for Home dashboards: pick what to show, how to split it, how to draw it and which pursuits count,
// and watch a live preview. It also holds the settings of the over-time chart (type "history").
// A.dashBuilder.open({ widget?, ctx, opener, onSave(widget) }): with `widget` it edits that one, without it adds a new one.
// Nothing is saved here: onSave gets a finished widget and the dashboard editor (dashboards.js) keeps it.
// Choices are radio groups, so arrow keys work without extra code. Loaded after dash-widgets.js, which draws the preview.
// All text goes through esc().
(function () {
  "use strict";
  const A = window.App;
  if (!A) return;
  const { esc } = A;

  const SHOW = [["weighted", "Weighted value"], ["value", "Total value"], ["count", "Number of pursuits"]];
  const SPLIT = [["stage", "Stage"], ["owner", "Owner"], ["agency", "Agency"], ["quarter", "Award quarter"], ["role", "Role"]];
  const AS = [["bars", "Bars"], ["columns", "Columns"], ["table", "Table"], ["groups", "Grouped list"], ["number", "Single number"]];
  const ONLY = [["all", "All pursuits"], ["prime", "Prime only"], ["sub", "Sub only"]];
  const HISTORY_SHOW = [["both", "Total and weighted value"], ["weighted", "Weighted value"], ["value", "Total value"], ["count", "Number of pursuits"]];
  const HISTORY_DAYS = [["30", "30 days"], ["90", "90 days"], ["365", "One year"]];
  const TITLE_MAX = 60;

  const has = (list, v) => list.some(([k]) => k === v);
  const nameOf = (list, v) => (list.find(([k]) => k === v) || ["", ""])[1];
  const pick = (list, v, fallback) => (has(list, String(v)) ? String(v) : fallback);

  /** The name a widget gets until the person types their own. */
  function autoTitle(o) {
    const what = nameOf(SHOW, o.show), by = o.split === "none" ? "" : ` by ${nameOf(SPLIT, o.split).toLowerCase()}`;
    const only = o.only === "all" ? "" : `, ${nameOf(ONLY, o.only).toLowerCase()}`;
    return `${o.as === "table" ? "Pursuits" : what}${by}${only}`;
  }

  /** Settings that always go together: a single number has no split, and everything else needs one. */
  function cleanOpts(raw, lastSplit) {
    const r = raw || {};
    const as = pick(AS, r.as, "bars");
    const split = as === "number" ? "none" : pick(SPLIT, r.split, pick(SPLIT, lastSplit, "stage"));
    const o = { title: "", show: pick(SHOW, r.show, "weighted"), split, as, only: pick(ONLY, r.only, "all") };
    o.title = String(r.title == null ? "" : r.title).trim().slice(0, TITLE_MAX).trim() || autoTitle(o);
    return o;
  }
  const cleanHistory = raw => ({ show: pick(HISTORY_SHOW, raw && raw.show, "both"), days: Number(pick(HISTORY_DAYS, raw && raw.days, "90")) });

  const newId = () => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  /** The finished widget. An existing width is kept unless it is now too narrow (a number turned into a chart). */
  function build(widget, type, opts) {
    const out = { id: (widget && widget.id) || newId(), type, w: 0, opts };
    const min = opts.as === "number" ? 3 : 6;
    const w = widget && [3, 4, 6, 8, 12].includes(widget.w) ? widget.w : 0;
    out.w = w ? Math.max(w, min) : min;
    return out;
  }

  // One question: a fieldset of radio buttons drawn as chips.
  const choices = (name, legend, list, value, first) => `<fieldset class="dash-b-set" data-set="${esc(name)}"><legend>${esc(legend)}</legend><div class="dash-b-opts">${
    list.map(([k, label]) => `<label class="dash-b-opt"><input type="radio" name="${esc(name)}" value="${esc(k)}"${k === String(value) ? ` checked${first ? " autofocus" : ""}` : ""}><span>${esc(label)}</span></label>`).join("")}</div></fieldset>`;

  function customForm(o) {
    return `${choices("show", "Show", SHOW, o.show, true)}
      ${choices("split", "Split by", SPLIT, o.split === "none" ? "stage" : o.split)}
      <p class="dash-b-note" data-split-note hidden>A single number has no split.</p>
      ${choices("as", "As", AS, o.as)}
      ${choices("only", "Only include", ONLY, o.only)}
      <label class="field dash-b-name"><span class="lbl">Name</span><input type="text" name="title" maxlength="${esc(TITLE_MAX)}" autocomplete="off" value="${esc(o.title)}"></label>`;
  }
  const historyForm = o => `${choices("show", "Show", HISTORY_SHOW, o.show, true)}
      ${choices("days", "Go back", HISTORY_DAYS, o.days)}
      <p class="dash-b-note">Phasewick saves the pipeline once a day, so the line grows as days go by.</p>`;

  function open(args) {
    const { widget = null, ctx = null, opener = null, onSave } = args || {};
    const isHistory = !!widget && widget.type === "history";
    const type = isHistory ? "history" : "custom";
    let opts = isHistory ? cleanHistory(widget.opts) : cleanOpts(widget && widget.opts);
    let lastSplit = opts.split === "none" ? "stage" : opts.split;
    // The name follows the choices until the person types their own; clearing it goes back to following.
    let auto = !isHistory && opts.title === autoTitle(opts);
    const fid = A.uid ? A.uid("dash-b") : "dash-b-form";

    // The dialog gives focus back to whatever had it when it opened (Safari does not focus a clicked button).
    if (opener && opener.focus) opener.focus();
    return A.openDialog({
      title: isHistory ? "Pipeline value over time" : widget ? "Edit widget" : "Build a widget",
      className: "dash-b-dialog",
      body: `<div class="dash-b"><form class="dash-b-form" id="${esc(fid)}" novalidate><p class="dash-b-lead">Pick what to show. The preview changes as you go.</p>${isHistory ? historyForm(opts) : customForm(opts)}</form>
        <div class="dash-b-side"><h3 class="dash-b-prev-h" id="${esc(fid)}-p">Preview</h3><div class="dash-b-prev" role="group" aria-labelledby="${esc(fid)}-p" data-preview></div></div></div>`,
      footer: `<button type="button" class="btn ghost" data-close>Cancel</button><button type="submit" class="btn" form="${esc(fid)}">${widget ? "Save widget" : "Add to dashboard"}</button>`,
      onMount: (dlg, api) => {
        const form = dlg.querySelector("form"), box = dlg.querySelector("[data-preview]");
        const titleIn = form.querySelector('input[name="title"]');
        const value = name => { const el = Array.from(form.querySelectorAll(`input[name="${name}"]`)).find(i => i.checked); return el ? el.value : ""; };

        // A new element every time, so a slow answer for an older choice lands in an element nobody sees.
        const paint = () => {
          const cell = document.createElement("div");
          cell.className = "dash-b-cell";
          const w = Object.assign(build(widget, type, opts), { id: "preview" });
          box.classList.toggle("is-number", opts.as === "number");
          try {
            const c = ctx || A.dashWidgets.context({});
            cell.innerHTML = A.dashWidgets.html(w, c);
            box.textContent = "";
            box.appendChild(cell);
            A.dashWidgets.mount(cell, w, c);
          } catch (e) {
            cell.innerHTML = `<p class="iq-empty">The preview could not be drawn. You can still save the widget.</p>`;
            box.textContent = "";
            box.appendChild(cell);
          }
        };
        const syncSplit = () => {
          const off = opts.as === "number", set = form.querySelector('[data-set="split"]');
          if (set) set.disabled = off;
          const note = form.querySelector("[data-split-note]");
          if (note) note.hidden = !off;
        };
        const read = () => {
          if (isHistory) { opts = cleanHistory({ show: value("show"), days: value("days") }); return; }
          if (value("split")) lastSplit = value("split");
          opts = cleanOpts({ title: auto ? "" : titleIn.value, show: value("show"), split: lastSplit, as: value("as"), only: value("only") }, lastSplit);
        };
        form.addEventListener("change", e => {
          if (e.target === titleIn) return;
          read();
          if (titleIn && auto) titleIn.value = opts.title;
          syncSplit();
          paint();
        });
        if (titleIn) {
          titleIn.addEventListener("input", () => {
            auto = !titleIn.value.trim();
            read();
            const h = box.querySelector("h1, h2, h3");
            if (h) h.textContent = opts.title; else paint();
          });
          titleIn.addEventListener("blur", () => { if (auto) titleIn.value = opts.title; });
        }
        let done = false;
        form.addEventListener("submit", e => {
          e.preventDefault();
          if (done) return;
          done = true;
          read();
          const saved = build(widget, type, opts);
          api.close();
          if (typeof onSave === "function") onSave(saved);
        });
        syncSplit();
        paint();
      }
    });
  }

  A.dashBuilder = { open, autoTitle, cleanOpts, cleanHistory, build };
})();
