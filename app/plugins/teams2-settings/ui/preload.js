const { contextBridge, ipcRenderer } = require("electron");

// The settings page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("teams2Settings", {
  load: () => ipcRenderer.invoke("plugin:teams2-settings:local-load"),
  save: (changes) => ipcRenderer.invoke("plugin:teams2-settings:local-save", changes),
  // Buttons of the plugins' settings widgets; main routes { id, name, payload } to that plugin's settings host.
  widgetCall: (id, name, payload) => ipcRenderer.invoke("plugin:teams2-settings:local-widget-call", { id: String(id), name: String(name), payload }),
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
