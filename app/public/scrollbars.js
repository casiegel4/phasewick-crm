/* Overlay scrollbars: show a slim thumb only while an area is scrolling, then fade out.
   Loaded on every HTML page after theme.js. Capture + passive so wheel/touch/keyboard still scroll. */
(function () {
  "use strict";
  var FADE_MS = 2500;
  var timers = typeof WeakMap === "function" ? new WeakMap() : null;

  function markScrolling(el) {
    if (!el || el === document || el === window) return;
    if (el.nodeType !== 1) return;
    el.classList.add("is-scrolling");
    if (!timers) return;
    var prev = timers.get(el);
    if (prev) clearTimeout(prev);
    timers.set(el, setTimeout(function () {
      el.classList.remove("is-scrolling");
      timers.delete(el);
    }, FADE_MS));
  }

  document.addEventListener("scroll", function (e) {
    markScrolling(e.target);
  }, { capture: true, passive: true });
})();
