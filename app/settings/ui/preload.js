const { contextBridge, ipcRenderer } = require("electron");

// The settings page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("teams2Settings", {
  load: () => ipcRenderer.invoke("teams2-settings:load"),
  save: (changes) => ipcRenderer.invoke("teams2-settings:save", changes),
  restart: () => ipcRenderer.send("teams2-settings:restart"),
});
