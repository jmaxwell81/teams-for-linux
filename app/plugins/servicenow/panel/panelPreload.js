const { contextBridge, ipcRenderer } = require("electron");

// The panel page (CSP-locked, no network) gets exactly these calls.
contextBridge.exposeInMainWorld("snPanel", {
  getState: () => ipcRenderer.invoke("servicenow:get-state"),
  onState: (callback) => ipcRenderer.on("servicenow:state", (_event, state) => callback(state)),
  refresh: () => ipcRenderer.invoke("servicenow:refresh"),
  signIn: () => ipcRenderer.invoke("servicenow:signin"),
  setPinned: (pinned) => ipcRenderer.invoke("servicenow:set-pinned", pinned === true),
  setWidth: (width) => ipcRenderer.invoke("servicenow:set-width", Number(width)),
  hide: () => ipcRenderer.invoke("servicenow:hide"),
  copy: (kind, filterId, number) => ipcRenderer.invoke("servicenow:copy", { kind, filterId, number }),
  insert: (kind, filterId, number) => ipcRenderer.invoke("servicenow:insert", { kind, filterId, number }),
  searchTeams: (number) => ipcRenderer.invoke("servicenow:search-teams", String(number)),
  search: (query) => ipcRenderer.invoke("servicenow:search", String(query)),
  openSettings: () => ipcRenderer.invoke("servicenow:open-settings"),
  groupTickets: (filterId, key) => ipcRenderer.invoke("servicenow:group-tickets", { filterId: String(filterId), key: String(key) }),
  open: (url) => ipcRenderer.invoke("servicenow:open", String(url)),
});
