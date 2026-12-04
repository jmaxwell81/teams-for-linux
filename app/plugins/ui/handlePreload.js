"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// The generic edge handle: it can only say it is ready, ask to open the panel, and receive its label.
contextBridge.exposeInMainWorld("pluginHandle", {
  ready: () => ipcRenderer.invoke("plugin-handle:ready"),
  open: () => ipcRenderer.invoke("plugin-handle:open"),
  onState: (callback) => ipcRenderer.on("plugin-handle-state", (_event, state) => callback(state)),
});
