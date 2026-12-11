/* Chat Home early theme bootstrap (CHAT_HOME_ENABLED only), loaded in <head> after theme.js.
   Default is dark. Pref key is separate from iqsig-crm-prefs so Chat Home owns its theme.
   Runs before first paint, so the page never flashes the old light/system theme. core.js's App.applyTheme (called by
   client.js before chat-home.js has loaded) would otherwise write the iqsig-crm-prefs / OS theme back onto <html>; a
   MutationObserver puts BDTheme's value back in the same microtask checkpoint, i.e. before the browser can paint. */
(function () {
  "use strict";
  var KEY = "bd-theme-pref";
  var VALID = { light: 1, dark: 1, system: 1 };
  var root = document.documentElement;

  function get() {
    try {
      var v = localStorage.getItem(KEY);
      if (v && VALID[v]) return v;
    } catch (e) { /* private mode */ }
    return "dark";
  }

  function resolve(pref) {
    var p = pref && VALID[pref] ? pref : get();
    if (p === "system") {
      try {
        return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      } catch (e) {
        return "dark";
      }
    }
    return p;
  }

  function apply(pref) {
    var t = resolve(pref);
    if (root.dataset.theme !== t) root.dataset.theme = t;
  }

  function set(pref) {
    var p = VALID[pref] ? pref : "dark";
    try { localStorage.setItem(KEY, p); } catch (e) { /* private mode */ }
    apply(p);
    return p;
  }

  apply(get());

  // Guard: anything else that rewrites data-theme (core.js applyTheme, the hidden legacy theme button) is reverted.
  try {
    if (typeof MutationObserver === "function") {
      new MutationObserver(function () { apply(get()); })
        .observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    }
  } catch (e) { /* observer unavailable: chat-home.js still re-applies after load */ }

  try {
    var mq = matchMedia("(prefers-color-scheme: dark)");
    var onChange = function () { if (get() === "system") apply("system"); };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (e) { /* matchMedia unavailable */ }

  // Another tab changed the pref: follow it (storage events only fire in other tabs).
  try {
    window.addEventListener("storage", function (e) { if (e.key === KEY) apply(get()); });
  } catch (e) { /* no window events */ }

  window.BDTheme = { get: get, set: set, resolve: resolve, apply: apply, VALID: VALID };
})();
