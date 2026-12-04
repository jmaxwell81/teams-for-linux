"use strict";

const show = (s) => {
  const d = new Date(s.now);
  document.getElementById("time").textContent = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: s.showSeconds ? "2-digit" : undefined, hour12: !s.format24h });
  document.getElementById("date").textContent = d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
};
const applyTheme = (t) => {
  document.body.style.background = t.bg;
  document.body.style.color = t.fg;
};
window.plugin.on("state", show);
window.plugin.on("theme", applyTheme);
applyTheme(window.plugin.theme);
window.plugin.invoke("get-state").then(show);
document.getElementById("close").addEventListener("click", () => window.plugin.panel.hide());
