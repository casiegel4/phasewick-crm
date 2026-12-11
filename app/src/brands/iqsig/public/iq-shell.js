/* Phasewick app shell (IQ Sig layer). Loaded only by the iqsig build, after the shared view scripts.
   Marks the page as the Phasewick product UI (data-brand-ui on <html>). The top bar's breadcrumbs are drawn by the
   shared router in client.js (#crumbs), so this script adds no markup and makes no data calls. */
(function () {
  "use strict";
  const A = window.App;
  if (!A || typeof document === "undefined") return;
  document.documentElement.setAttribute("data-brand-ui", "iqsig");
})();
