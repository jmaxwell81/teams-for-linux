const { contextBridge, ipcRenderer } = require("electron");

// The edge handle (CSP-locked, no network) can only report that it is ready and ask to open the panel.
contextBridge.exposeInMainWorld("recHandle", {
  onState: (callback) => ipcRenderer.on("recorder-live:handle-state", (_event, state) => callback(state)),
  ready: () => ipcRenderer.invoke("recorder-live:handle-ready"),
  open: () => ipcRenderer.invoke("recorder-live:handle-open"),
});
