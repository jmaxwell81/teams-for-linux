const { contextBridge, ipcRenderer } = require("electron");

// The picker page (CSP-locked, no network) gets exactly these two calls.
contextBridge.exposeInMainWorld("snapPicker", {
  init: () => ipcRenderer.invoke("plugin:recorder:local-snap-init"),
  done: (selection) => ipcRenderer.invoke("plugin:recorder:local-snap-done", selection),
});
