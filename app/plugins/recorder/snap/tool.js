"use strict";

const fs = require("node:fs");
const { execFile: nodeExecFile } = require("node:child_process");
const { kwinCursorPoint } = require("./kwinCursor");
const { registerPanelShortcut } = require("../../handle");
const { excludedPixels, maskImage, parsePresets, selectionToPixels, desktopCropPlan, rectToRegion, regionToPixels, validateRegion } = require("./geometry");
const { grabKwinScreen } = require("./kwinShot");
const { chooseBackends, grabWithTool, grabFirst, isWayland } = require("./backends");
const { openPicker } = require("./pickerWindow");
const { resolveDisplay, validMonitorSpec, describeDisplays, validPickerPercent, DEFAULT_PERCENT } = require("./displays");

const MODES = new Set(["region", "full", "teams", "clipboard", "saved"]);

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
   * @param {() => Electron.Rectangle | null} [o.getExcluded] - screen rectangle (DIP) never to capture: the live transcript panel while it is showing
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
   * @param {"region"|"full"|"teams"|"clipboard"|"saved"} mode ("saved": the region chosen for the interval screenshots, taken at once)
   * @returns {Promise<{ok: true, message: string} | {ok: false, error?: string, canceled?: boolean}>}
   */
  async capture(mode, { caption = "", region = null } = {}) {
    if (!MODES.has(mode)) return { ok: false, error: "Unknown capture mode." };
    if (!this.isEnabled()) return { ok: false, error: "Screenshots are turned off (recorder.snap.enabled)." };
    if (this.#busy) return { ok: false, error: "A capture is already in progress." };
    this.#busy = true;
    this.#o.holdShots?.(true);
    try {
      if (mode === "region" || mode === "full") await this.#readCursor(); // only these can follow the pointer
      const png = await this.#grab(mode, region);
      if (!png) return { ok: false, canceled: true };
      const added = await this.#o.deliver(png, caption);
      if (!added.ok) return this.#fail(added.error);
      const message = added.recording ? `Screenshot added to the recording at ${added.elapsed}.` : `Screenshot added to the last recording at ${added.elapsed}.`;
      this.#o.notify("Screenshot added", message);
      return { ok: true, message };
    } catch (error) {
      return this.#fail(error.message);
    } finally {
      this.#cursor = null; // a later capture (the interval screenshots) must not reuse this pointer position
      this.#o.holdShots?.(false);
      this.#busy = false;
    }
  }

  #fail(error) {
    const text = String(error || "Capture failed.");
    console.warn(`[Recorder] Screenshot failed: ${text}`);
    this.#o.notify("Screenshot not added", text);
    return { ok: false, error: text };
  }

  async #grab(mode, region = null) {
    if (mode === "teams") return this.#grabTeams();
    if (mode === "saved") {
      const saved = validateRegion(region);
      if (!saved) throw new Error("No region has been chosen yet. Use Choose region first.");
      const { image } = await this.#grabDisplay(saved.monitor);
      const rect = regionToPixels(saved, image.getSize());
      if (!rect) throw new Error("The saved region does not fit the monitor. Choose it again.");
      return image.crop(rect).toPNG();
    }
    if (mode === "clipboard") {
      const image = this.#electron.clipboard.readImage();
      if (image.isEmpty()) throw new Error("The clipboard has no image.");
      return image.toPNG();
    }
    const { image, display } = await this.#grabDisplay(this.#config.captureMonitor);
    if (mode === "full") return image.toPNG();
    const picked = await this.#pick(image, display);
    return picked ? picked.image.crop(picked.rect).toPNG() : null; // the picture showing at confirmation: the user may have switched monitors
  }

  /**
   * Show the grab in the picker (which can switch to another monitor); the confirmed selection as a pixel rect of the picture
   * that was showing, with that picture and its display, or null when it was cancelled.
   */
  async #pick(image, display, initial = null) {
    const presets = parsePresets(this.#config.presets);
    const picker = this.#pickerDisplay();
    const selection = await openPicker({
      electron: this.#electron,
      display: picker,
      captureDisplay: display,
      image,
      presets,
      teams: this.#teamsOnDisplay(display),
      monitors: this.#electron.screen.getAllDisplays(),
      switchMonitor: (index) => this.#switchTo(index),
      sizePercent: this.#config.pickerSizePercent,
      initial,
      placement: { execFile: this.#o.execFile, tmpDir: this.#o.tmpDir, env: this.#o.env, platform: this.#o.platform },
    });
    if (!selection) return null;
    const rect = selectionToPixels(selection.selection, selection.selection.viewport, selection.image.getSize());
    if (!rect) throw new Error("The selection was empty.");
    return { rect, image: selection.image, display: selection.display };
  }

  // The picker's monitor switch: a fresh grab of monitor `index` (1-based). The pointer is read again because the user has
  // moved it since the capture began, and the command-line backends that mean "the monitor under the pointer" need the real one.
  async #switchTo(index) {
    await this.#readCursor();
    const { image, display } = await this.#grabDisplay(String(index), { strict: true });
    return { image, display, teams: this.#teamsOnDisplay(display) };
  }

  /**
   * Pick the part of the capture monitor the interval screenshots (recorder.screenshotSource "region") take: the same picker as
   * Region, but the confirmed selection comes back as fractions of that monitor instead of an image. Never throws; one
   * capture at a time.
   * @returns {Promise<{ok: true, region: {monitor: string, x: number, y: number, width: number, height: number}} | {ok: false, error?: string, canceled?: boolean}>}
   */
  async chooseRegion({ edit = null } = {}) {
    if (this.#busy) return { ok: false, error: "A capture is already in progress." };
    this.#busy = true;
    try {
      await this.#readCursor();
      // Editing: the picker shows the monitor the saved region is on, with the region already selected.
      const saved = edit ? validateRegion(edit) : null;
      const spec = saved?.monitor ?? this.#config.captureMonitor;
      const keyword = validMonitorSpec(spec) ? String(spec).trim() : "cursor";
      const { image, display } = await this.#grabDisplay(keyword);
      const picked = await this.#pick(image, display, saved ? regionToPixels(saved, image.getSize()) : null);
      if (!picked) return { ok: false, canceled: true };
      // A keyword that follows the user ("cursor") would move the region around: keep teams/primary, pin the rest to the monitor's number.
      // A monitor chosen in the picker (not the one first shown) is always pinned to its number.
      const index = this.#electron.screen.getAllDisplays().findIndex((d) => d.id === picked.display.id);
      const monitor = (keyword.toLowerCase() === "cursor" || picked.display.id !== display.id) && index >= 0 ? String(index + 1) : keyword;
      const region = rectToRegion(picked.rect, picked.image.getSize(), monitor);
      if (!region) throw new Error("The selection was too small.");
      return { ok: true, region };
    } catch (error) {
      console.warn("[Recorder] Choosing the screenshot region failed", { code: error.code });
      return { ok: false, error: String(error.message || "Could not choose a region.") };
    } finally {
      this.#cursor = null;
      this.#busy = false;
    }
  }

  // Where the pointer is, read once at the start of a capture (KDE Wayland only; Electron's own answer is 0,0 there).
  #cursor = null;

  async #readCursor() {
    this.#cursor = await kwinCursorPoint({ execFile: this.#o.execFile, platform: this.#o.platform, env: this.#o.env });
  }

  #cursorPoint() {
    return this.#cursor ?? this.#electron.screen.getCursorScreenPoint();
  }

  #resolve(spec, fallback, strict = false) {
    const { screen } = this.#electron;
    const displays = screen.getAllDisplays();
    const ctx = { displays, primary: screen.getPrimaryDisplay(), cursorPoint: this.#cursorPoint(), teamsBounds: this.#o.getTeamsBounds() };
    return resolveDisplay(validMonitorSpec(spec) ? spec : fallback, ctx, { strict }) ?? (strict ? null : screen.getPrimaryDisplay());
  }

  /** The monitor the picker fills (recorder.snap.pickerMonitor, default the one the pointer is on). */
  #pickerDisplay() {
    return this.#resolve(this.#config.pickerMonitor, "cursor");
  }

  /** What the live panel's two dropdowns show: the monitors, and the values now in force. */
  monitorChoices() {
    const { screen } = this.#electron;
    const c = this.#config;
    return { displays: describeDisplays({ displays: screen.getAllDisplays(), primary: screen.getPrimaryDisplay() }), pickerMonitor: validMonitorSpec(c.pickerMonitor) ? String(c.pickerMonitor) : "cursor", captureMonitor: validMonitorSpec(c.captureMonitor) ? String(c.captureMonitor) : "cursor", pickerSizePercent: validPickerPercent(c.pickerSizePercent) ? c.pickerSizePercent : DEFAULT_PERCENT };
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

  /**
   * One grab of the monitor `spec` names (default recorder.snap.captureMonitor: the display the Teams window is on, else the
   * one under the cursor), as a NativeImage at the monitor's native size, using the first backend that works.
   * `silent` (interval screenshots): never a backend that asks the user (Electron's capture on Wayland needs a portal prompt).
   * `strict`: a number or name that matches no monitor throws an error with code "NO_MONITOR" instead of using the primary one.
   * @returns {Promise<{image: Electron.NativeImage, display: Electron.Display}>}
   */
  async grabDisplay(spec = this.#config.captureMonitor, { silent = false, strict = false } = {}) {
    return this.#grabDisplay(spec, { silent, strict });
  }

  async #grabDisplay(spec, { silent = false, strict = false } = {}) {
    const { screen, nativeImage } = this.#electron;
    const display = this.#resolve(spec, "cursor", strict);
    if (!display) throw Object.assign(new Error("The monitor was not found."), { code: "NO_MONITOR" });
    const cursorDisplay = screen.getDisplayNearestPoint(this.#cursorPoint());
    fs.mkdirSync(this.#o.tmpDir, { recursive: true, mode: 0o700 });
    let names = chooseBackends({ platform: this.#o.platform, env: this.#o.env, setting: this.#config.backend || "auto" });
    if (silent && this.#o.platform === "linux" && isWayland(this.#o.env)) names = names.filter((n) => n !== "electron");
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
    // The live transcript panel sits on the Teams window: whatever shows there is painted over, in the picker too, so it is never recorded.
    const hide = excludedPixels(this.#o.getExcluded?.(), display.bounds, image.getSize());
    if (hide) image = maskImage(image, hide, nativeImage);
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
