const { contextBridge, ipcRenderer } = require("electron");

// The edge handle (CSP-locked, no network) can only report that it is ready and ask to open the panel.
contextBridge.exposeInMainWorld("snHandle", {
  onState: (callback) => ipcRenderer.on("servicenow:handle-state", (_event, state) => callback(state)),
  ready: () => ipcRenderer.invoke("servicenow:handle-ready"),
  open: () => ipcRenderer.invoke("servicenow:handle-open"),
});
