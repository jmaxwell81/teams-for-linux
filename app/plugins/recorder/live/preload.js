const { contextBridge, ipcRenderer } = require("electron");

// The live transcript page (CSP-locked, no network) gets exactly these calls.
contextBridge.exposeInMainWorld("recorderLive", {
  getState: () => ipcRenderer.invoke("plugin:recorder:local-live-get-state"),
  onState: (callback) => ipcRenderer.on("plugin:recorder:local-live-state", (_event, state) => callback(state)),
  toggle: () => ipcRenderer.invoke("plugin:recorder:local-live-toggle"),
  startNew: () => ipcRenderer.invoke("plugin:recorder:local-live-new"),
  setOption: (key, value) => ipcRenderer.invoke("plugin:recorder:local-live-set-option", { key: String(key), value }),
  openFolder: () => ipcRenderer.invoke("plugin:recorder:local-live-open-folder"),
  catchUp: (seconds) => ipcRenderer.invoke("plugin:recorder:local-live-catch-up", Number(seconds)),
  ask: (question, scope) => ipcRenderer.invoke("plugin:recorder:local-live-ask", String(question ?? ""), scope === "all" ? "all" : "this"),
  cancelAsk: () => ipcRenderer.invoke("plugin:recorder:local-live-ask-cancel"),
  onAskStatus: (callback) => ipcRenderer.on("plugin:recorder:local-live-ask-status", (_event, status) => callback(status)),
  pullChat: () => ipcRenderer.invoke("plugin:recorder:local-live-pull-chat"),
  archiveChat: (range) => ipcRenderer.invoke("plugin:recorder:local-live-archive-chat", String(range)),
  pullNotes: () => ipcRenderer.invoke("plugin:recorder:local-live-pull-notes"),
  openPack: () => ipcRenderer.invoke("plugin:recorder:local-live-open-pack"),
  openTranscript: (index) => ipcRenderer.invoke("plugin:recorder:local-live-open-transcript", Number.isInteger(index) ? index : undefined),
  setPinned: (pinned) => ipcRenderer.invoke("plugin:recorder:local-live-set-pinned", pinned === true),
  setWidth: (width) => ipcRenderer.invoke("plugin:recorder:local-live-set-width", Number(width)),
  snap: (mode, caption) => ipcRenderer.invoke("plugin:recorder:local-live-snap", { mode: String(mode), caption: String(caption ?? "") }),
  chooseRegion: (edit) => ipcRenderer.invoke("plugin:recorder:local-live-choose-region", { edit: edit === true }),
  deleteShot: (uid) => ipcRenderer.invoke("plugin:recorder:local-live-delete-shot", String(uid ?? "")),
  edit: (uid, text) => ipcRenderer.invoke("plugin:recorder:local-live-edit", { uid: String(uid ?? ""), text }),
  vocabulary: (op, req) => ipcRenderer.invoke("plugin:recorder:local-live-vocabulary", String(op), req),
  cancelSummary: () => ipcRenderer.invoke("plugin:recorder:local-live-cancel-summary"),
  hide: () => ipcRenderer.invoke("plugin:recorder:local-live-hide"),
});
