"use strict";

const { averageHash, hammingDistance } = require("./imageHash");

// The Teams window: small and cheap, one picture every few seconds.
const TEAMS = { maxWidth: 960, quality: 70 };
// A saved region of a monitor: native pixels, only brought down above 2560 px wide.
const REGION = { maxWidth: 2560, quality: 90 };
const REGION_MIN_INTERVAL_SEC = 3; // a grab runs an external tool (KWin, spectacle, grim); never stack them closer than this
// A screenshot whose 16x16 average hash differs from ANY already-saved one in this many bits or fewer (of 256) is the same
// picture and is dropped before it is saved, so a slide shown twice is kept once.
const HASH_SIZE = 16;
const DUPLICATE_HAMMING_MAX = 8;
const KEEP_HASHES = 400;
const WARN_EVERY_MS = 60000;
const SKIP = Symbol("skip");

/** The error a region grab throws when it cannot be used and the Teams window should be captured instead. */
const fallbackError = (message) => Object.assign(new Error(message), { code: "FALLBACK" });

/**
 * Takes a screenshot on a fixed interval and hands each JPEG to `onShot(buffer, elapsedMs)`.
 * Source "teams" captures the Teams window with webContents.capturePage(), resized to 960px wide.
 * Source "region" captures a saved part of a monitor through `grabRegion()` (native resolution, JPEG q90); when that has no
 * usable region or monitor it throws a `fallbackError` and that tick captures the Teams window instead, with a hint for the panel.
 * Skips frames while the window is hidden/minimised (capturePage then returns an empty image), an empty grab, a tick while
 * the previous one is still running, and any frame that matches one already saved.
 */
class ScreenshotCapturer {
  #getTarget;
  #getCropRect;
  #grabRegion;
  #onShot;
  #onHint;
  #shouldSkip;
  #onSkip;
  #getElapsed;
  #now;
  #timer = null;
  #busy = false;
  #source = "teams";
  #hashes = [];
  #lastWarn = -Infinity;
  #hint = "";
  #holds = 0; // manual captures in progress
  #quietUntil = 0;

  /**
   * @param {object} o
   * @param {() => Electron.WebContents | null} o.getTarget
   * @param {() => {x:number,y:number,width:number,height:number} | null} o.getCropRect - CSS px
   * @param {(jpeg: Buffer, elapsedMs: number) => void} o.onShot
   * @param {() => number} o.getElapsed
   * @param {() => Promise<Electron.NativeImage | null>} [o.grabRegion] - the saved region of its monitor; throws fallbackError when unusable
   * @param {(text: string) => void} [o.onHint] - why the Teams window is captured instead ("" when nothing is wrong)
   * @param {() => boolean} [o.shouldSkip] - asked before every timed capture; true skips this tick (recorder.screenshotsSkipCameras)
   * @param {() => void} [o.onSkip] - a tick was skipped because shouldSkip said so
   * @param {() => number} [o.now]
   */
  constructor({ getTarget, getCropRect = () => null, onShot, getElapsed, grabRegion = null, onHint = () => {}, shouldSkip = () => false, onSkip = () => {}, now = Date.now }) {
    this.#getTarget = getTarget;
    this.#getCropRect = getCropRect;
    this.#onShot = onShot;
    this.#getElapsed = getElapsed;
    this.#grabRegion = grabRegion;
    this.#onHint = onHint;
    this.#shouldSkip = shouldSkip;
    this.#onSkip = onSkip;
    this.#now = now;
  }

  /** The seconds between pictures that are really used: the setting, but never under 3 s for a region. */
  static effectiveIntervalSec(intervalSec, source) {
    const sec = Math.max(1, Number(intervalSec) || 5);
    return source === "region" ? Math.max(REGION_MIN_INTERVAL_SEC, sec) : sec;
  }

  start(intervalSec, { source = "teams" } = {}) {
    this.stop();
    this.#source = source === "region" ? "region" : "teams";
    this.#hashes = [];
    this.#setHint("");
    this.#timer = setInterval(() => this.captureOnce(), ScreenshotCapturer.effectiveIntervalSec(intervalSec, this.#source) * 1000);
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  /**
   * A manual screenshot is being taken (the live panel steps aside and Teams re-lays out, which would look like a new picture):
   * no timed screenshot is taken until it is released, plus a short quiet time after the last one so the page can settle.
   */
  hold(on, settleMs = 2000) {
    if (on) {
      this.#holds++;
      return;
    }
    this.#holds = Math.max(0, this.#holds - 1);
    this.#quietUntil = this.#now() + settleMs;
  }

  async captureOnce() {
    if (this.#holds > 0 || this.#now() < this.#quietUntil) return false; // a manual capture is under way or just ended
    if (this.#busy) return false; // a slow capture must not stack up
    try {
      if (this.#shouldSkip()) {
        this.#onSkip();
        return false; // the stage shows the people grid and the user asked not to capture it
      }
    } catch {
      // a failing check never stops a screenshot
    }
    this.#busy = true;
    try {
      const elapsed = this.#getElapsed(); // when the picture was asked for, not when a slow grab finished
      let frame;
      if (this.#source === "region" && this.#grabRegion) {
        frame = await this.#regionFrame();
        if (frame === null) frame = await this.#teamsFrame();
      } else {
        frame = await this.#teamsFrame();
      }
      if (frame === SKIP) return false;
      return this.#save(frame, elapsed);
    } catch (error) {
      this.#warn(error);
      return false;
    } finally {
      this.#busy = false;
    }
  }

  // null: use the Teams window this tick; SKIP: nothing to save this tick.
  async #regionFrame() {
    try {
      const image = await this.#grabRegion();
      this.#setHint("");
      return image && !image.isEmpty() ? { image, ...REGION } : SKIP;
    } catch (error) {
      if (error?.code !== "FALLBACK") throw error;
      this.#setHint(error.message);
      return null;
    }
  }

  async #teamsFrame() {
    const wc = this.#getTarget();
    if (!wc || wc.isDestroyed()) return SKIP;
    const image = await wc.capturePage(this.#cropFor(wc) ?? undefined);
    return image.isEmpty() ? SKIP : { image, ...TEAMS };
  }

  #save({ image, maxWidth, quality }, elapsed) {
    let picture = image;
    if (picture.getSize().width > maxWidth) picture = picture.resize({ width: maxWidth, quality: "best" });
    const hash = averageHash(picture.resize({ width: HASH_SIZE, height: HASH_SIZE, quality: "good" }).toBitmap(), HASH_SIZE, HASH_SIZE);
    if (this.#hashes.some((h) => hammingDistance(h, hash) <= DUPLICATE_HAMMING_MAX)) return false;
    this.#hashes = [...this.#hashes, hash].slice(-KEEP_HASHES);
    this.#onShot(picture.toJPEG(quality), elapsed);
    return true;
  }

  #setHint(text) {
    if (text === this.#hint) return;
    this.#hint = text;
    this.#onHint(text);
  }

  // At most one line a minute: a broken backend would otherwise fill the log every few seconds.
  #warn(error) {
    const t = this.#now();
    if (t - this.#lastWarn < WARN_EVERY_MS) return;
    this.#lastWarn = t;
    console.warn("[Recorder] Screenshot failed:", error?.message);
  }

  // capturePage takes DIP coordinates; the stage rect is in CSS px, which differ by the page zoom factor.
  #cropFor(wc) {
    const r = this.#getCropRect();
    if (!r) return null;
    const z = wc.getZoomFactor?.() || 1;
    return { x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) };
  }
}

ScreenshotCapturer.fallbackError = fallbackError;

module.exports = ScreenshotCapturer;
