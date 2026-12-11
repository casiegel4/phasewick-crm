/* IQ Sig app shell (IQ Sig layer). Loaded only by the iqsig build, after client.js and before chat-home.js.
   Marks the page as the IQ Sig product UI and adds the workspace app bar above each page: the product pill, the page
   title and today's date. The bar follows the route; the chat home hides it (iq-shell.css). Uses only App helpers
   that every page already has; it adds no data calls. */
(function () {
  "use strict";
  const A = window.App;
  if (!A || typeof document === "undefined") return;
  const PRODUCT = (document.querySelector('meta[name="application-name"]') || {}).content || "Phasewick";

  document.documentElement.setAttribute("data-brand-ui", "iqsig");

  let bar = null;
  const titleOf = () => {
    // The router sets "<View> · <Product>"; record pages set "<Record> · <Product>".
    const t = String(document.title || "");
    const cut = t.lastIndexOf(" · ");
    return cut > 0 ? t.slice(0, cut) : t;
  };
  const build = () => {
    const main = document.querySelector(".main");
    const view = document.getElementById("view");
    if (!main || !view || document.getElementById("iq-appbar")) return;
    bar = document.createElement("div");
    bar.className = "iq-appbar";
    bar.id = "iq-appbar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Workspace");
    const crumb = document.createElement("div");
    crumb.className = "iq-appbar-crumb";
    const ws = document.createElement("span");
    ws.className = "iq-appbar-ws";
    ws.textContent = PRODUCT;
    const sep = document.createElement("span");
    sep.className = "iq-appbar-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "/";
    const title = document.createElement("span");
    title.className = "iq-appbar-title";
    title.id = "iq-appbar-title";
    crumb.append(ws, sep, title);
    const date = document.createElement("span");
    date.className = "iq-appbar-date";
    date.id = "iq-appbar-date";
    bar.append(crumb, date);
    main.insertBefore(bar, view);
  };
  const sync = () => {
    if (!bar) build();
    if (!bar) return;
    const title = document.getElementById("iq-appbar-title");
    if (title) title.textContent = titleOf();
    const date = document.getElementById("iq-appbar-date");
    if (date && A.TODAY && A.fmtLong) date.textContent = A.fmtLong(A.TODAY);
  };

  // The router writes document.title after each render; follow it rather than patching the router.
  const titleEl = document.querySelector("title");
  if (titleEl && typeof MutationObserver === "function") new MutationObserver(sync).observe(titleEl, { childList: true, characterData: true, subtree: true });
  window.addEventListener("hashchange", () => setTimeout(sync, 0));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", sync); else sync();
})();
