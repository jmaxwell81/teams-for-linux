const { contextBridge, ipcRenderer } = require("electron");

// The live transcript page (CSP-locked, no network) gets exactly these calls.
contextBridge.exposeInMainWorld("recorderLive", {
  getState: () => ipcRenderer.invoke("recorder-live:get-state"),
  onState: (callback) => ipcRenderer.on("recorder-live:state", (_event, state) => callback(state)),
  toggle: () => ipcRenderer.invoke("recorder-live:toggle"),
  setOption: (key, value) => ipcRenderer.invoke("recorder-live:set-option", { key: String(key), value }),
  openFolder: () => ipcRenderer.invoke("recorder-live:open-folder"),
  catchUp: (seconds) => ipcRenderer.invoke("recorder-live:catch-up", Number(seconds)),
  openTranscript: () => ipcRenderer.invoke("recorder-live:open-transcript"),
  setPinned: (pinned) => ipcRenderer.invoke("recorder-live:set-pinned", pinned === true),
  setWidth: (width) => ipcRenderer.invoke("recorder-live:set-width", Number(width)),
  hide: () => ipcRenderer.invoke("recorder-live:hide"),
});
