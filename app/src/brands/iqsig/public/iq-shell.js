/* Phasewick app shell (IQ Sig layer). Loaded only by the iqsig build, after the shared view scripts.
   Marks the page as the Phasewick product UI (data-brand-ui on <html>). The areas in the top bar (#areas) and the row of
   pages under it (#subnav) are drawn by the router in client.js, so this script adds no markup and makes no data calls. */
(function () {
  "use strict";
  const A = window.App;
  if (!A || typeof document === "undefined") return;
  document.documentElement.setAttribute("data-brand-ui", "iqsig");
})();
