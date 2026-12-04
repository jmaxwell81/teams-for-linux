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
