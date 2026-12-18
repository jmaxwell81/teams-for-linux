"use strict";

const path = require("node:path");
const { PICKER_TITLE, movePicker } = require("./placement");
const { pickerRect, pickerMonitors } = require("./displays");

const CHANNELS = ["plugin:recorder:local-snap-init", "plugin:recorder:local-snap-monitor", "plugin:recorder:local-snap-done"];
const HIDE_SETTLE_MS = 250; // the compositor must have unmapped the picker before a screen grab, or the grab shows the picker
const PICK_TIMEOUT_MS = 120000;
const MOVE_DELAY_MS = 200; // the compositor must have mapped the window before it can be moved
const CHECK_DELAY_MS = 600;
const FILL_RATIO = 0.9; // a window under this share of its monitor's size gets one more fullscreen request

const finite = (n) => typeof n === "number" && Number.isFinite(n);

/** The picker page's answer, checked: a rect in window DIP, an optional preset (one of ours), and the window size it was drawn in. */
function validSelection(sel, presets) {
  if (!sel || ![sel.x, sel.y, sel.width, sel.height].every(finite) || sel.width < 1 || sel.height < 1) return null;
  const v = sel.viewport;
  if (!v || !finite(v.width) || !finite(v.height) || v.width < 1 || v.height < 1) return null;
  const preset = sel.preset && presets.find((p) => p.width === sel.preset.width && p.height === sel.preset.height);
  return { x: sel.x, y: sel.y, width: sel.width, height: sel.height, viewport: { width: v.width, height: v.height }, ...(preset ? { preset: { width: preset.width, height: preset.height } } : {}) };
}

/** True when the picker's content is clearly smaller than the monitor it should fill. */
function isTooSmall(content, display, ratio = FILL_RATIO) {
  return content.width < display.bounds.width * ratio || content.height < display.bounds.height * ratio;
}

/**
 * Show the frozen full-resolution grab in a frameless always-on-top window filling `display` (the picker monitor, which
 * may differ from the monitor the grab came from) and let the user drag a region or click to place a preset-size one
 * (page: picker.html / picker.js). With two or more `monitors` the page can switch to another one: the picker window hides
 * itself (so a grab never shows the picker), `switchMonitor(index)` grabs it, and the window comes back with the new picture.
 * Resolves with {selection (picture-frame DIP, validated), image, display} of the monitor showing when the user confirmed,
 * or null when cancelled.
 * @param {object} o
 * @param {object} o.electron - { BrowserWindow, ipcMain }
 * @param {Electron.Display} o.display - the monitor the picker sits on
 * @param {Electron.Display} [o.captureDisplay] - the monitor the grab shows (default: `display`)
 * @param {Electron.NativeImage} o.image - the grab
 * @param {Array<{width:number,height:number,label:string}>} o.presets - in image pixels
 * @param {Electron.Display[]} [o.monitors] - every monitor, in screen.getAllDisplays() order (the switcher is shown for two or more)
 * @param {(index: number) => Promise<{image: Electron.NativeImage, display: Electron.Display, teams: object|null}>} [o.switchMonitor] - grab monitor `index` (1-based)
 * @param {{x:number,y:number,width:number,height:number}|null} o.teams - the Teams window in DIP of the captured display, or null
 * @param {number} [o.sizePercent] - window size as a share of the monitor (30 to 100; 100 is fullscreen)
 * @param {{execFile: Function, tmpDir: string, env?: object, platform?: string}} [o.placement] - compositor tools for Wayland
 */
function openPicker({ electron, display, captureDisplay = display, image, presets, teams, placement, sizePercent = 100, initial = null, monitors = [], switchMonitor = null, settleMs = HIDE_SETTLE_MS }) {
  const { BrowserWindow, ipcMain } = electron;
  return new Promise((resolve) => {
    // Wayland ignores window positions: the window is moved after it is shown (placement.js) and bounds are not passed.
    const wayland = (placement?.env ?? process.env).XDG_SESSION_TYPE === "wayland";
    // Under 100 %: a normal-sized window centred on the monitor. Wayland clients choose their own size but not their place,
    // so the size is passed at creation and the compositor tool centres it afterwards.
    const rect = pickerRect(display.bounds, sizePercent);
    const win = new BrowserWindow({
      ...(rect ? (wayland ? { width: rect.width, height: rect.height } : rect) : wayland ? {} : display.bounds),
      title: PICKER_TITLE,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      fullscreen: !rect,
      backgroundColor: "#000000",
      webPreferences: { preload: path.join(__dirname, "pickerPreload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.on("page-title-updated", (e) => e.preventDefault()); // the compositor's caption stays unique: the KWin script matches on it
    let finished = false;
    const timer = setTimeout(() => finish(null), PICK_TIMEOUT_MS);
    const timers = [];
    const mine = (event) => !win.isDestroyed() && event.sender === win.webContents;
    let shown = { image, display: captureDisplay, teams }; // what the page shows now: the result follows the switch
    let switching = false;
    const finish = (selection) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const t of timers) clearTimeout(t);
      for (const channel of CHANNELS) ipcMain.removeHandler(channel);
      if (!win.isDestroyed()) win.destroy();
      resolve(selection ? { selection, image: shown.image, display: shown.display } : null);
    };
    // What the page draws for the monitor showing now.
    const frame = () => ({ image: `data:image/png;base64,${shown.image.toPNG().toString("base64")}`, imageSize: shown.image.getSize(), displaySize: { width: shown.display.bounds.width, height: shown.display.bounds.height }, teams: shown.teams, monitors: monitors.length > 1 && switchMonitor ? pickerMonitors(monitors, shown.display.id) : [] });
    // The picker page asks for the frozen picture and its settings.
    ipcMain.handle("plugin:recorder:local-snap-init", (event) => (mine(event) ? { ...frame(), presets, initial } : null));
    // The picker page asks for another monitor (1-based index): the window hides for the grab, then comes back with the new picture.
    ipcMain.handle("plugin:recorder:local-snap-monitor", async (event, index) => {
      if (!mine(event)) return { ok: false, error: "Not available." };
      if (!switchMonitor || !Number.isInteger(index) || index < 1 || index > monitors.length) return { ok: false, error: "That monitor is not available." };
      if (switching) return { ok: false, error: "Still capturing a monitor." };
      switching = true;
      try {
        win.hide();
        await new Promise((r) => setTimeout(r, settleMs));
        const next = await switchMonitor(index);
        shown = { image: next.image, display: next.display, teams: next.teams ?? null };
        return { ok: true, ...frame() };
      } catch (error) {
        return { ok: false, error: String(error?.message || "Could not capture that monitor.") };
      } finally {
        switching = false;
        if (!finished && !win.isDestroyed()) {
          win.show();
          win.focus();
          place();
        }
      }
    });
    // The picker page confirms a selection, or cancels with null.
    ipcMain.handle("plugin:recorder:local-snap-done", (event, sel) => {
      if (!mine(event)) return false;
      finish(sel === null ? null : validSelection(sel, presets));
      return true;
    });
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("closed", () => finish(null));
    // Wayland: move (and if needed enlarge) the window once the compositor has mapped it; also after it is shown again.
    const place = () => {
      if (!(wayland && placement)) return;
      const alive = () => !finished && !win.isDestroyed();
      timers.push(
        setTimeout(async () => {
          if (alive()) await movePicker({ ...placement, display, centre: Boolean(rect) });
        }, MOVE_DELAY_MS),
        setTimeout(async () => {
          if (!alive() || !isTooSmall(win.getContentBounds(), rect ? { bounds: rect } : display)) return;
          // Clearly smaller than asked for: ask again (fullscreen, or the requested size), then place it again.
          if (rect) win.setSize(rect.width, rect.height);
          else {
            win.setFullScreen(false);
            win.setFullScreen(true);
          }
          await movePicker({ ...placement, display, centre: Boolean(rect) });
        }, CHECK_DELAY_MS),
      );
    };
    win.once("ready-to-show", () => {
      win.setAlwaysOnTop(true, "screen-saver");
      win.show();
      win.focus();
      place();
    });
    win.loadFile(path.join(__dirname, "picker.html")).catch(() => finish(null));
  });
}

module.exports = { openPicker, validSelection, isTooSmall, CHANNELS };
