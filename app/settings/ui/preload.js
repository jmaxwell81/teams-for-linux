const { contextBridge, ipcRenderer } = require("electron");

// The settings page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("teams2Settings", {
  load: () => ipcRenderer.invoke("teams2-settings:load"),
  save: (changes) => ipcRenderer.invoke("teams2-settings:save", changes),
  importMonitor: (opts) => ipcRenderer.invoke("teams2-settings:import-monitor", opts),
  exportMonitor: (values) => ipcRenderer.invoke("teams2-settings:export-monitor", values),
  testInstance: (input) => ipcRenderer.invoke("teams2-settings:test-instance", String(input ?? "")),
  onGoto: (callback) => ipcRenderer.on("teams2-settings:goto", (_event, section) => callback(section)),
  restart: () => ipcRenderer.send("teams2-settings:restart"),
});
