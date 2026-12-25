(function () {
  try {
    var saved = localStorage.getItem("sot_portal_theme");
    var t = saved === "light" || saved === "dark"
      ? saved
      : (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
    document.documentElement.setAttribute("data-theme", t);
    var dens = localStorage.getItem("sot_portal_density");
    if (dens === "compact" || dens === "spacious") {
      document.documentElement.setAttribute("data-density", dens);
    }
  } catch (e) {
    document.documentElement.setAttribute("data-theme", "dark");
  }
})();
