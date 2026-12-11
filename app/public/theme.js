try {
  var t = JSON.parse(localStorage.getItem("iqsig-crm-prefs") || "{}").theme;
  document.documentElement.dataset.theme = t || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
} catch (e) { /* storage unavailable */ }
