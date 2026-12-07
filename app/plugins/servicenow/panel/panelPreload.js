const { contextBridge, ipcRenderer } = require("electron");

// The panel page (CSP-locked, no network) gets exactly these calls.
contextBridge.exposeInMainWorld("snPanel", {
  getState: () => ipcRenderer.invoke("plugin:servicenow:local-get-state"),
  onState: (callback) => ipcRenderer.on("plugin:servicenow:local-state", (_event, state) => callback(state)),
  refresh: () => ipcRenderer.invoke("plugin:servicenow:local-refresh"),
  signIn: () => ipcRenderer.invoke("plugin:servicenow:local-signin"),
  setPinned: (pinned) => ipcRenderer.invoke("plugin:servicenow:local-set-pinned", pinned === true),
  setWidth: (width) => ipcRenderer.invoke("plugin:servicenow:local-set-width", Number(width)),
  hide: () => ipcRenderer.invoke("plugin:servicenow:local-hide"),
  copy: (kind, filterId, number) => ipcRenderer.invoke("plugin:servicenow:local-copy", { kind, filterId, number }),
  insert: (kind, filterId, number) => ipcRenderer.invoke("plugin:servicenow:local-insert", { kind, filterId, number }),
  searchTeams: (number) => ipcRenderer.invoke("plugin:servicenow:local-search-teams", String(number)),
  search: (query) => ipcRenderer.invoke("plugin:servicenow:local-search", String(query)),
  openSettings: () => ipcRenderer.invoke("plugin:servicenow:local-open-settings"),
  groupTickets: (filterId, key) => ipcRenderer.invoke("plugin:servicenow:local-group-tickets", { filterId: String(filterId), key: String(key) }),
  open: (url) => ipcRenderer.invoke("plugin:servicenow:local-open", String(url)),
});
