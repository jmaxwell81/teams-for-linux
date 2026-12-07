const { contextBridge, ipcRenderer } = require("electron");

// The viewer page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("recorderViewer", {
  load: () => ipcRenderer.invoke("recorder:viewer-load"),
  search: (query) => ipcRenderer.invoke("recorder:viewer-search", String(query ?? "")),
  list: (query, limit) => ipcRenderer.invoke("recorder:viewer-list", String(query ?? ""), Number(limit) || 0),
  home: () => ipcRenderer.invoke("recorder:viewer-home"),
  open: (folder, index) => ipcRenderer.invoke("recorder:viewer-open", String(folder ?? ""), Number(index)),
  reveal: () => ipcRenderer.invoke("recorder:viewer-reveal"),
  summarize: () => ipcRenderer.invoke("recorder:viewer-summarize"),
});
