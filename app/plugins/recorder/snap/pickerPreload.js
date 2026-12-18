const { contextBridge, ipcRenderer } = require("electron");

// The picker page (CSP-locked, no network) gets exactly these three calls.
contextBridge.exposeInMainWorld("snapPicker", {
  init: () => ipcRenderer.invoke("plugin:recorder:local-snap-init"),
  // Show another monitor: the 1-based index; answers { ok, ...picture and settings } or { ok: false, error }.
  switchMonitor: (index) => ipcRenderer.invoke("plugin:recorder:local-snap-monitor", index),
  done: (selection) => ipcRenderer.invoke("plugin:recorder:local-snap-done", selection),
});
