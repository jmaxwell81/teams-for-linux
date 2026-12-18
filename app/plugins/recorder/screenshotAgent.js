const ScreenshotCapturer = require("./screenshots");
const { validateRegion, regionToPixels } = require("./snap/geometry");

/**
 * The interval screenshots of a recording: owns the capturer, where it grabs from (the Teams window or the saved
 * region of a monitor) and the hint that says why it fell back to the Teams window.
 */
class ScreenshotAgent {
  #d;
  #capturer = null;
  #hint = ""; // why interval screenshots capture the Teams window instead of the chosen region

  /**
   * @param {object} deps
   * @param {object} deps.config - the recorder config (read per use)
   * @param {object} deps.hooks - grabDisplay, getMainWebContents
   * @param {() => Electron.WebContents | null} deps.getActiveSender - the window that last sent captions
   * @param {() => object | null} deps.getStageRect - crop rectangle for a Teams-window capture
   * @param {() => object | null} deps.getSession - the running RecorderSession
   * @param {() => void} deps.scheduleCheckpoint
   * @param {() => string} [deps.getStageView] - "gallery" | "share" | "unknown", stored on timed shots while the skip option is on
   * @param {() => boolean} [deps.shouldSkip] - true while timed shots are skipped (the camera grid is on the stage)
   * @param {() => void} [deps.onSkipped] - a timed shot was skipped
   * @param {() => void} deps.notifyLive
   * @param {(session: object, file: string) => void} [deps.onShotSaved] - a new screenshot (and its transcript row) was saved; the text on it can be read
   */
  constructor(deps) {
    this.#d = deps;
  }

  get active() {
    return this.#capturer !== null;
  }

  get hint() {
    return this.#hint;
  }

  /** "region" only when recorder.screenshotSource says so; anything else is the Teams window. */
  source() {
    return this.#d.config.screenshotSource === "region" ? "region" : "teams";
  }

  // The saved region of its monitor at native size, for ScreenshotCapturer (source "region"). Read per tick, so choosing another
  // region or monitor applies at once. Unusable settings throw a fallbackError: that tick captures the Teams window.
  async #grabSavedRegion() {
    const region = validateRegion(this.#d.config.screenshotRegion);
    if (!region) throw ScreenshotCapturer.fallbackError("No region chosen yet: capturing the Teams window.");
    if (!this.#d.hooks.grabDisplay) throw ScreenshotCapturer.fallbackError("Region screenshots are not available: capturing the Teams window.");
    let grab;
    try {
      grab = await this.#d.hooks.grabDisplay(region.monitor, { silent: true, strict: true });
    } catch (error) {
      if (error?.code === "NO_MONITOR") throw ScreenshotCapturer.fallbackError("The chosen monitor was not found: capturing the Teams window.");
      throw error;
    }
    const rect = regionToPixels(region, grab.image.getSize());
    if (!rect) throw ScreenshotCapturer.fallbackError("The chosen region does not fit the monitor: capturing the Teams window.");
    return grab.image.crop(rect);
  }

  start(intervalSec) {
    const d = this.#d;
    this.#capturer?.stop();
    this.#capturer = new ScreenshotCapturer({
      grabRegion: () => this.#grabSavedRegion(),
      onHint: (text) => {
        this.#hint = text;
        d.notifyLive();
      },
      getTarget: () => {
        const sender = d.getActiveSender();
        const target = sender && !sender.isDestroyed() ? sender : null;
        return target ?? d.hooks.getMainWebContents?.() ?? null;
      },
      getCropRect: () => d.getStageRect(),
      shouldSkip: () => d.shouldSkip?.() === true,
      onSkip: () => d.onSkipped?.(),
      getElapsed: () => Date.now() - d.getSession().startTime,
      onShot: (jpeg, elapsed) => {
        try {
          const session = d.getSession();
          const inline = d.config.screenshotsInline !== false;
          const view = d.config.screenshotsSkipCameras === true ? d.getStageView?.() : undefined; // what the stage showed, for diagnosis
          const file = session?.addShot(jpeg, elapsed, { inline, view });
          d.scheduleCheckpoint();
          if (file && inline) d.onShotSaved?.(session, file); // a screenshot without a transcript row has nowhere to keep text
        } catch (error) {
          console.warn("[Recorder] Could not save a screenshot", { code: error.code });
        }
      },
    });
    this.#hint = "";
    this.#capturer.start(intervalSec, { source: this.source() });
  }

  /** Pause (true) or release (false) the timed screenshots around a manual capture; see ScreenshotCapturer.hold. */
  hold(on) {
    this.#capturer?.hold(on);
  }

  stop() {
    this.#capturer?.stop();
    this.#capturer = null;
  }
}

/**
 * recorder.screenshotsSkipCameras: skip a TIMED capture while the stage shows the people grid. Only the interval path asks;
 * manual shots and the saved-region button never do. "unknown" and "share" are captured.
 */
ScreenshotAgent.skipsCameraGrid = ({ option, recording, stageView }) => option === true && recording === true && stageView === "gallery";

module.exports = ScreenshotAgent;
