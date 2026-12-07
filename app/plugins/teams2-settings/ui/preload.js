const { contextBridge, ipcRenderer } = require("electron");

// The settings page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("teams2Settings", {
  load: () => ipcRenderer.invoke("plugin:teams2-settings:local-load"),
  save: (changes) => ipcRenderer.invoke("plugin:teams2-settings:local-save", changes),
  importMonitor: (opts) => ipcRenderer.invoke("plugin:teams2-settings:local-import-monitor", opts),
  exportMonitor: (values) => ipcRenderer.invoke("plugin:teams2-settings:local-export-monitor", values),
  testInstance: (input) => ipcRenderer.invoke("plugin:teams2-settings:local-test-instance", String(input ?? "")),
  authStatus: () => ipcRenderer.invoke("plugin:teams2-settings:local-auth-status"),
  setSecret: (name, value) => ipcRenderer.invoke("plugin:teams2-settings:local-secret-set", { name: String(name), value: String(value) }),
  clearSecret: (name) => ipcRenderer.invoke("plugin:teams2-settings:local-secret-clear", String(name)),
  oauthSignIn: () => ipcRenderer.invoke("plugin:teams2-settings:local-oauth-signin"),
  oauthSignOut: () => ipcRenderer.invoke("plugin:teams2-settings:local-oauth-signout"),
  testAuth: () => ipcRenderer.invoke("plugin:teams2-settings:local-test-auth"),
  pluginsList: () => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-list"),
  pluginsSetEnabled: (id, enabled, grant) => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-set-enabled", { id: String(id), enabled: enabled === true, grant: grant === true }),
  pluginsStage: (kind, value) => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-stage", { kind: String(kind), value: String(value ?? "") }),
  pluginsCommit: (token, grant, enable) => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-commit", { token: String(token), grant: grant === true, enable: enable === true }),
  pluginsCancel: (token) => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-cancel", String(token)),
  pluginsRemove: (id, keepData) => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-remove", { id: String(id), keepData: keepData !== false }),
  pluginsReveal: (id) => ipcRenderer.invoke("plugin:teams2-settings:local-plugins-reveal", String(id)),
  onGoto: (callback) => ipcRenderer.on("plugin:teams2-settings:local-goto", (_event, section) => callback(section)),
  restart: () => ipcRenderer.send("plugin:teams2-settings:local-restart"),
});
