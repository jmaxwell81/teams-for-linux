const { shell } = require("electron");

/**
 * The in-page Save chat button's channels. Registered even when the recorder is off, because the
 * button then shows itself disabled. Starting needs recorder.enabled; opening acts only on the
 * folder this process saved, never on a path from the page.
 * @param {{on: Function}} ipc - an ipcScope
 * @param {object} h
 * @param {object} h.hooks - getMainWebContents, onFinished, openSettings
 * @param {object} h.archive - the ChatArchiveManager
 * @param {() => boolean} h.isEnabled
 * @param {(target: object) => void} h.pushConfig - send the button switches
 * @param {(target: object) => void} h.pushRecState - send the REC pill state
 * @param {(state: object) => void} h.pushSaveState - send a save state to the main window
 */
function registerChatButtonIpc(ipc, h) {
  const fromMain = (event) => event.sender === h.hooks.getMainWebContents?.();
  // The button script is ready (or the page reloaded): send the current switches.
  ipc.on("plugin:recorder:chat-button-ready", (event) => {
    if (!fromMain(event)) return;
    h.pushConfig(event.sender);
    h.pushRecState(event.sender);
  });
  // Save the open chat over a range.
  ipc.on("plugin:recorder:chat-save", (event, req) => {
    if (!fromMain(event) || !["today", "week", "all"].includes(req?.range)) return;
    if (!h.isEnabled() || !h.archive.start(req.range, { interactive: true })) h.pushSaveState({ phase: "failed", message: h.isEnabled() ? "Could not start (a save is already running?)." : "Recorder is off." });
  });
  // Cancel a running save; what was captured is still written.
  ipc.on("plugin:recorder:chat-save-cancel", (event) => {
    if (fromMain(event)) h.archive.cancel();
  });
  // Open the saved transcript, its folder, or the settings window.
  ipc.on("plugin:recorder:chat-save-open", (event, req) => {
    if (!fromMain(event)) return;
    const dir = h.archive.getLastDir();
    if (req?.action === "transcript" && dir) h.hooks.onFinished?.(dir);
    else if (req?.action === "folder" && dir) shell.openPath(dir);
    else if (req?.action === "settings") h.hooks.openSettings?.("recorder");
  });
}

module.exports = { registerChatButtonIpc };
