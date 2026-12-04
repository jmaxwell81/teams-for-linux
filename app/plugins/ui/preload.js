"use strict";

// Preload for a plugin's panel page. Exposes ONLY window.plugin. The plugin id comes from the
// page's own origin (plugin://<id>/), which the protocol handler pins to that plugin's folder.
const { contextBridge, ipcRenderer } = require("electron");

const id = location.hostname;
const NAME = /^[a-z][a-z0-9-]{0,40}$/;
const listeners = new Map();
let theme = { dark: true, fg: "#e6e6e6", bg: "#1f1f1f", accent: "#6264a7" };

ipcRenderer.on("plugin-event", (_event, name, data) => {
  if (name === "theme") theme = data;
  for (const fn of listeners.get(String(name)) ?? []) {
    try {
      fn(data);
    } catch (error) {
      console.error("plugin event handler failed:", error.message);
    }
  }
});

// Pin and unpin belong to every panel, not to each plugin: a small button is added unless the page brings its own
// (an element with data-plugin-pin). It goes through the same setPinned the page API uses.
window.addEventListener("DOMContentLoaded", async () => {
  if (document.querySelector("[data-plugin-pin]")) return;
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = "\u{1F4CC}";
  Object.assign(b.style, { position: "fixed", top: "6px", right: "6px", zIndex: "2147483647", width: "26px", height: "26px", border: "1px solid #8886", borderRadius: "4px", background: "#2b2b2bcc", color: "#fff", cursor: "pointer", padding: "0", font: "14px system-ui" });
  const show = (pinned) => {
    b.setAttribute("aria-pressed", String(pinned));
    b.title = pinned ? "Unpin the panel (gives the space back)" : "Pin the panel (docks beside Teams)";
    b.style.opacity = pinned ? "1" : "0.6";
  };
  show(await ipcRenderer.invoke("plugin-panel:get-pinned").catch(() => false));
  b.addEventListener("click", async () => show(await ipcRenderer.invoke("plugin-panel:set-pinned", b.getAttribute("aria-pressed") !== "true")));
  document.body.append(b);
});

contextBridge.exposeInMainWorld("plugin", {
  id,
  invoke: (name, payload) => {
    if (typeof name !== "string" || !NAME.test(name)) return Promise.reject(new Error("bad call name"));
    return ipcRenderer.invoke(`plugin:${id}:${name}`, payload === undefined ? null : JSON.parse(JSON.stringify(payload)));
  },
  on: (event, fn) => {
    if (typeof fn !== "function") return;
    const set = listeners.get(String(event)) ?? new Set();
    set.add(fn);
    listeners.set(String(event), set);
  },
  off: (event, fn) => listeners.get(String(event))?.delete(fn),
  get theme() {
    return theme;
  },
  panel: {
    hide: () => ipcRenderer.invoke("plugin-panel:hide"),
    setPinned: (pinned) => ipcRenderer.invoke("plugin-panel:set-pinned", pinned === true),
    setWidth: (width) => ipcRenderer.invoke("plugin-panel:set-width", Number(width)),
  },
});
