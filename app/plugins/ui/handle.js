"use strict";

const button = document.getElementById("h");
const label = document.getElementById("label");
let hover = false;
button.addEventListener("click", () => window.pluginHandle.open());
button.addEventListener("mouseenter", () => hover && window.pluginHandle.open());
window.pluginHandle.onState((state) => {
  label.textContent = state.label || "☰";
  button.style.background = state.color || "";
  hover = state.openOnHover === true;
});
window.pluginHandle.ready();
