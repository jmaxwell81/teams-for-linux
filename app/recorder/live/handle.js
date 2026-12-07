"use strict";

const tab = document.getElementById("tab");
let hover = false;
window.recHandle.onState((s) => {
  hover = s.openOnHover === true;
  tab.textContent = s.label;
  tab.title = s.title;
  tab.style.setProperty("--c", s.color);
});
tab.addEventListener("click", () => window.recHandle.open());
tab.addEventListener("mouseenter", () => { if (hover) window.recHandle.open(); });
window.recHandle.ready();
