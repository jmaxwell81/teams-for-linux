"use strict";

/** ipcMain listeners and handlers that can all be removed together (a plugin being switched off must leave none behind). */
function createIpcScope() {
  const undo = [];
  const ipc = () => require("electron").ipcMain; // looked up per call so a test can swap electron
  return {
    on(channel, fn) {
      const main = ipc();
      main.on(channel, fn);
      undo.push(() => main.removeListener(channel, fn));
    },
    handle(channel, fn) {
      const main = ipc();
      main.handle(channel, fn);
      undo.push(() => main.removeHandler?.(channel));
    },
    dispose() {
      while (undo.length) undo.pop()();
    },
  };
}

module.exports = { createIpcScope };
