/* Phasewick app shell (IQ Sig layer). Loaded only by the iqsig build, after the shared view scripts.
   Marks the page as the Phasewick product UI (data-brand-ui on <html>). The tabs in the top bar (#top-tabs) and All pages
   (#nav) are drawn by the router in client.js, so this script adds no markup and makes no data calls. */
(function () {
  "use strict";
  const A = window.App;
  if (!A || typeof document === "undefined") return;
  document.documentElement.setAttribute("data-brand-ui", "iqsig");
})();
