"use strict";

const fs = require("node:fs");
const { execFile: nodeExecFile } = require("node:child_process");
const { registerPanelShortcut } = require("../../handle");
const { parsePresets, selectionToPixels, desktopCropPlan } = require("./geometry");
const { grabKwinScreen } = require("./kwinShot");
const { chooseBackends, grabWithTool, grabFirst } = require("./backends");
const { openPicker } = require("./pickerWindow");
const { resolveDisplay, validMonitorSpec, describeDisplays, validPickerPercent, DEFAULT_PERCENT } = require("./displays");

const MODES = new Set(["region", "full", "teams", "clipboard"]);

/**
 * Takes a screenshot by hand and hands the PNG to `deliver` (RecorderManager.addManualShot): the Teams window, the whole
 * screen under the cursor, a dragged or preset-size region (one grab, shown frozen in a picker window), or the clipboard image.
 * Full-screen grabs go through grim / spectacle / import where the platform has them (Electron's desktopCapturer needs a
 * portal prompt on Wayland) and fall back to desktopCapturer. Shortcuts are global, so they work from any application.
 */
class SnapTool {
  #o;
  #busy = false;
  #registered = [];

  /**
   * @param {object} o
   * @param {object} [o.electron] - { screen, desktopCapturer, BrowserWindow, clipboard, ipcMain, globalShortcut }, default: require("electron")
   * @param {() => object} o.getConfig - config.recorder.snap
   * @param {() => Electron.WebContents | null} o.getTeams
   * @param {() => object | null} o.getStageRect - meeting stage rectangle, CSS px
   * @param {() => Electron.Rectangle | null} o.getTeamsBounds - the Teams window, screen DIP
   * @param {string} o.tmpDir - private folder for the grab tools' output
   * @param {(png: Buffer, caption: string) => object} o.deliver - the recorder's addManualShot
   * @param {(title: string, body: string) => void} [o.notify]
   * @param {() => string[]} [o.reservedShortcuts]
   */
  constructor(o) {
    this.#o = { execFile: nodeExecFile, platform: process.platform, env: process.env, notify: () => {}, reservedShortcuts: () => [], ...o };
  }

  get #electron() {
    return (this.#o.electron ??= require("electron"));
  }

  get #config() {
    return this.#o.getConfig() ?? {};
  }

  isEnabled() {
    return this.#config.enabled !== false;
  }

  /** Register the global shortcuts (recorder.snap.shortcut: region picker, recorder.snap.fullShortcut: full screen at once). */
  registerShortcuts() {
    this.unregisterShortcuts();
    if (!this.isEnabled()) return;
    const reserved = this.#o.reservedShortcuts();
    for (const [key, mode] of [["shortcut", "region"], ["fullShortcut", "full"]]) {
      const accelerator = this.#config[key];
      const result = registerPanelShortcut({ globalShortcut: this.#electron.globalShortcut, accelerator, reserved: [...reserved, ...this.#registered], onTrigger: () => this.capture(mode) });
      if (result.ok) this.#registered.push(accelerator);
      else if (result.reason !== "disabled") console.warn(`[Recorder] Screenshot shortcut (${key}) not registered: ${result.reason}`);
    }
  }

  unregisterShortcuts() {
    for (const accelerator of this.#registered) this.#electron.globalShortcut.unregister(accelerator);
    this.#registered = [];
  }

  dispose() {
    this.unregisterShortcuts();
  }

  /**
   * Capture and add to the recording. Never throws; one capture at a time.
   * @param {"region"|"full"|"teams"|"clipboard"} mode
   * @returns {Promise<{ok: true, message: string} | {ok: false, error?: string, canceled?: boolean}>}
   */
  async capture(mode, { caption = "" } = {}) {
    if (!MODES.has(mode)) return { ok: false, error: "Unknown capture mode." };
    if (!this.isEnabled()) return { ok: false, error: "Screenshots are turned off (recorder.snap.enabled)." };
    if (this.#busy) return { ok: false, error: "A capture is already in progress." };
    this.#busy = true;
    try {
      const png = await this.#grab(mode);
      if (!png) return { ok: false, canceled: true };
      const added = await this.#o.deliver(png, caption);
      if (!added.ok) return this.#fail(added.error);
      const message = added.recording ? `Screenshot added to the recording at ${added.elapsed}.` : `Screenshot added to the last recording at ${added.elapsed}.`;
      this.#o.notify("Screenshot added", message);
      return { ok: true, message };
    } catch (error) {
      return this.#fail(error.message);
    } finally {
      this.#busy = false;
    }
  }

  #fail(error) {
    const text = String(error || "Capture failed.");
    console.warn(`[Recorder] Screenshot failed: ${text}`);
    this.#o.notify("Screenshot not added", text);
    return { ok: false, error: text };
  }

  async #grab(mode) {
    if (mode === "teams") return this.#grabTeams();
    if (mode === "clipboard") {
      const image = this.#electron.clipboard.readImage();
      if (image.isEmpty()) throw new Error("The clipboard has no image.");
      return image.toPNG();
    }
    const { image, display } = await this.#grabDisplay();
    if (mode === "full") return image.toPNG();
    const presets = parsePresets(this.#config.presets);
    const picker = this.#pickerDisplay();
    const selection = await openPicker({
      electron: this.#electron,
      display: picker,
      captureDisplay: display,
      image,
      presets,
      teams: this.#teamsOnDisplay(display),
      sizePercent: this.#config.pickerSizePercent,
      placement: { execFile: this.#o.execFile, tmpDir: this.#o.tmpDir, env: this.#o.env, platform: this.#o.platform },
    });
    if (!selection) return null;
    const rect = selectionToPixels(selection, selection.viewport, image.getSize());
    if (!rect) throw new Error("The selection was empty.");
    return image.crop(rect).toPNG();
  }

  #resolve(spec, fallback) {
    const { screen } = this.#electron;
    const displays = screen.getAllDisplays();
    return resolveDisplay(validMonitorSpec(spec) ? spec : fallback, { displays, primary: screen.getPrimaryDisplay(), cursorPoint: screen.getCursorScreenPoint(), teamsBounds: this.#o.getTeamsBounds() }) ?? screen.getPrimaryDisplay();
  }

  /** The monitor the picker fills (recorder.snap.pickerMonitor, default the primary one). */
  #pickerDisplay() {
    return this.#resolve(this.#config.pickerMonitor, "primary");
  }

  /** The monitor Region and Full screen grab (recorder.snap.captureMonitor, default the one with the Teams window). */
  #captureDisplay() {
    return this.#resolve(this.#config.captureMonitor, "teams");
  }

  /** What the live panel's two dropdowns show: the monitors, and the values now in force. */
  monitorChoices() {
    const { screen } = this.#electron;
    const c = this.#config;
    return { displays: describeDisplays({ displays: screen.getAllDisplays(), primary: screen.getPrimaryDisplay() }), pickerMonitor: validMonitorSpec(c.pickerMonitor) ? String(c.pickerMonitor) : "primary", captureMonitor: validMonitorSpec(c.captureMonitor) ? String(c.captureMonitor) : "teams", pickerSizePercent: validPickerPercent(c.pickerSizePercent) ? c.pickerSizePercent : DEFAULT_PERCENT };
  }

  async #grabTeams() {
    const wc = this.#o.getTeams();
    if (!wc || wc.isDestroyed()) throw new Error("The Teams window is not available.");
    const r = this.#o.getStageRect();
    const z = wc.getZoomFactor?.() || 1;
    const crop = r ? { x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) } : undefined;
    const image = await wc.capturePage(crop);
    if (image.isEmpty()) throw new Error("The Teams window is hidden or minimised.");
    return image.toPNG();
  }

  // The Teams window in the picker's coordinates (relative to the display), or null when it is not on that display.
  #teamsOnDisplay(display) {
    const t = this.#o.getTeamsBounds();
    if (!t) return null;
    const b = display.bounds;
    const x = Math.max(t.x, b.x);
    const y = Math.max(t.y, b.y);
    const w = Math.min(t.x + t.width, b.x + b.width) - x;
    const h = Math.min(t.y + t.height, b.y + b.height) - y;
    return w > 16 && h > 16 ? { x: x - b.x, y: y - b.y, width: w, height: h } : null;
  }

  /** One grab of the display the Teams window is on (else the one under the cursor), as a NativeImage, using the first backend that works. */
  async #grabDisplay() {
    const { screen, nativeImage } = this.#electron;
    const display = this.#captureDisplay();
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    fs.mkdirSync(this.#o.tmpDir, { recursive: true, mode: 0o700 });
    const names = chooseBackends({ platform: this.#o.platform, env: this.#o.env, setting: this.#config.backend || "auto" });
    const { backend, png } = await grabFirst(names, (name) => (name === "electron" ? this.#grabElectron(display) : name === "kwin" ? grabKwinScreen({ execFile: this.#o.execFile, tmpDir: this.#o.tmpDir, bounds: display.bounds }) : grabWithTool(name, { execFile: this.#o.execFile, tmpDir: this.#o.tmpDir, bounds: display.bounds, wholeDesktop: display.id !== cursorDisplay.id })));
    let image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) throw new Error("The screen grab was empty.");
    if (backend === "import" || (backend === "spectacle" && display.id !== cursorDisplay.id)) {
      // ImageMagick (and spectacle -f, used when the display is not the one under the cursor) grab every display: cut this one out.
      // The result is brought down to the monitor's native pixel size with the best resampler: a lossless crop of an
      // upscaled grab is only as sharp as that grab, so this keeps the file the size of the screen, not 2x of it.
      const plan = desktopCropPlan(display, screen.getAllDisplays().map((d) => d.bounds), image.getSize());
      if (plan) {
        image = image.crop(plan.rect);
        if (plan.target) image = image.resize({ ...plan.target, quality: "best" });
      }
    }
    return { image, display };
  }

  async #grabElectron(display) {
    const { desktopCapturer } = this.#electron;
    const scale = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: Math.round(display.bounds.width * scale), height: Math.round(display.bounds.height * scale) } });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error("no screen source (the portal prompt may have been declined)");
    return source.thumbnail.toPNG();
  }
}

SnapTool.MODES = MODES;

module.exports = SnapTool;
