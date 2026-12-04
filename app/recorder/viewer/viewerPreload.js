const { contextBridge, ipcRenderer } = require("electron");

// The viewer page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("recorderViewer", {
  load: () => ipcRenderer.invoke("recorder:viewer-load"),
  search: (query) => ipcRenderer.invoke("recorder:viewer-search", String(query ?? "")),
  open: (folder, index) => ipcRenderer.invoke("recorder:viewer-open", String(folder ?? ""), Number(index)),
  reveal: () => ipcRenderer.invoke("recorder:viewer-reveal"),
  summarize: () => ipcRenderer.invoke("recorder:viewer-summarize"),
});
