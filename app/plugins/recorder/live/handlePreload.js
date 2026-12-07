const { contextBridge, ipcRenderer } = require("electron");

// The edge handle (CSP-locked, no network) can only report that it is ready and ask to open the panel.
contextBridge.exposeInMainWorld("recHandle", {
  onState: (callback) => ipcRenderer.on("plugin:recorder:local-live-handle-state", (_event, state) => callback(state)),
  ready: () => ipcRenderer.invoke("plugin:recorder:local-live-handle-ready"),
  open: () => ipcRenderer.invoke("plugin:recorder:local-live-handle-open"),
});
