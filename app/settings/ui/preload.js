const { contextBridge, ipcRenderer } = require("electron");

// The settings page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("teams2Settings", {
  load: () => ipcRenderer.invoke("teams2-settings:load"),
  save: (changes) => ipcRenderer.invoke("teams2-settings:save", changes),
  importMonitor: (opts) => ipcRenderer.invoke("teams2-settings:import-monitor", opts),
  exportMonitor: (values) => ipcRenderer.invoke("teams2-settings:export-monitor", values),
  testInstance: (input) => ipcRenderer.invoke("teams2-settings:test-instance", String(input ?? "")),
  authStatus: () => ipcRenderer.invoke("teams2-settings:auth-status"),
  setSecret: (name, value) => ipcRenderer.invoke("teams2-settings:secret-set", { name: String(name), value: String(value) }),
  clearSecret: (name) => ipcRenderer.invoke("teams2-settings:secret-clear", String(name)),
  oauthSignIn: () => ipcRenderer.invoke("teams2-settings:oauth-signin"),
  oauthSignOut: () => ipcRenderer.invoke("teams2-settings:oauth-signout"),
  testAuth: () => ipcRenderer.invoke("teams2-settings:test-auth"),
  onGoto: (callback) => ipcRenderer.on("teams2-settings:goto", (_event, section) => callback(section)),
  restart: () => ipcRenderer.send("teams2-settings:restart"),
});
