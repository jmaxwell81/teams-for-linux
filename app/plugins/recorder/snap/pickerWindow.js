"use strict";

const path = require("node:path");

const CHANNELS = ["plugin:recorder:local-snap-init", "plugin:recorder:local-snap-done"];
const PICK_TIMEOUT_MS = 120000;

const finite = (n) => typeof n === "number" && Number.isFinite(n);

/** The picker page's answer, checked: a rect in window DIP, an optional preset (one of ours), and the window size it was drawn in. */
function validSelection(sel, presets) {
  if (!sel || ![sel.x, sel.y, sel.width, sel.height].every(finite) || sel.width < 1 || sel.height < 1) return null;
  const v = sel.viewport;
  if (!v || !finite(v.width) || !finite(v.height) || v.width < 1 || v.height < 1) return null;
  const preset = sel.preset && presets.find((p) => p.width === sel.preset.width && p.height === sel.preset.height);
  return { x: sel.x, y: sel.y, width: sel.width, height: sel.height, viewport: { width: v.width, height: v.height }, ...(preset ? { preset: { width: preset.width, height: preset.height } } : {}) };
}

/**
 * Show the frozen full-screen grab in a frameless always-on-top window on `display` and let the user drag a region or
 * click to place a preset-size one (page: picker.html / picker.js). Resolves with the validated selection (window DIP)
 * or null when cancelled.
 * @param {object} o
 * @param {object} o.electron - { BrowserWindow, ipcMain }
 * @param {Electron.Display} o.display
 * @param {Electron.NativeImage} o.image - the grab
 * @param {Array<{width:number,height:number,label:string}>} o.presets - in image pixels
 * @param {{x:number,y:number,width:number,height:number}|null} o.teams - the Teams window in picker DIP, or null
 */
function openPicker({ electron, display, image, presets, teams }) {
  const { BrowserWindow, ipcMain } = electron;
  return new Promise((resolve) => {
    // Wayland ignores window positions: a fullscreen window goes where the compositor puts it, so bounds are not passed.
    const wayland = process.env.XDG_SESSION_TYPE === "wayland";
    const win = new BrowserWindow({
      ...(wayland ? {} : display.bounds),
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreen: true,
      backgroundColor: "#000000",
      webPreferences: { preload: path.join(__dirname, "pickerPreload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    let finished = false;
    const timer = setTimeout(() => finish(null), PICK_TIMEOUT_MS);
    const mine = (event) => !win.isDestroyed() && event.sender === win.webContents;
    const finish = (selection) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const channel of CHANNELS) ipcMain.removeHandler(channel);
      if (!win.isDestroyed()) win.destroy();
      resolve(selection);
    };
    // The picker page asks for the frozen picture and its settings.
    ipcMain.handle("plugin:recorder:local-snap-init", (event) => (mine(event) ? { image: `data:image/jpeg;base64,${image.toJPEG(90).toString("base64")}`, imageSize: image.getSize(), displaySize: { width: display.bounds.width, height: display.bounds.height }, presets, teams } : null));
    // The picker page confirms a selection, or cancels with null.
    ipcMain.handle("plugin:recorder:local-snap-done", (event, sel) => {
      if (!mine(event)) return false;
      finish(sel === null ? null : validSelection(sel, presets));
      return true;
    });
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("closed", () => finish(null));
    win.once("ready-to-show", () => {
      win.setAlwaysOnTop(true, "screen-saver");
      win.show();
      win.focus();
    });
    win.loadFile(path.join(__dirname, "picker.html")).catch(() => finish(null));
  });
}

module.exports = { openPicker, validSelection, CHANNELS };
