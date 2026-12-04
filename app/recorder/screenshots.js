"use strict";

const { averageHash, hammingDistance } = require("./imageHash");

const MAX_WIDTH = 960;
const JPEG_QUALITY = 70;
// Two screenshots whose 8x8 average hashes differ in this many bits or fewer
// are treated as the same picture and the newer one is dropped.
const DUPLICATE_HAMMING_MAX = 2;

/**
 * Captures the Teams window with webContents.capturePage(), resized to 960px
 * wide, on a fixed interval, and hands each JPEG to `onShot(buffer, elapsedMs)`.
 * Skips frames while the window is hidden/minimised (capturePage then returns an
 * empty image) and frames identical to the previous one.
 */
class ScreenshotCapturer {
  #getTarget;
  #getCropRect;
  #onShot;
  #getElapsed;
  #timer = null;
  #busy = false;
  #lastHash = null;

  /**
   * @param {object} o
   * @param {() => Electron.WebContents | null} o.getTarget
   * @param {() => {x:number,y:number,width:number,height:number} | null} o.getCropRect - CSS px
   * @param {(jpeg: Buffer, elapsedMs: number) => void} o.onShot
   * @param {() => number} o.getElapsed
   */
  constructor({ getTarget, getCropRect = () => null, onShot, getElapsed }) {
    this.#getTarget = getTarget;
    this.#getCropRect = getCropRect;
    this.#onShot = onShot;
    this.#getElapsed = getElapsed;
  }

  start(intervalSec) {
    this.stop();
    const ms = Math.max(1, Number(intervalSec) || 5) * 1000;
    this.#lastHash = null;
    this.#timer = setInterval(() => this.captureOnce(), ms);
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  async captureOnce() {
    if (this.#busy) return false; // a slow capture must not stack up
    const wc = this.#getTarget();
    if (!wc || wc.isDestroyed()) return false;
    this.#busy = true;
    try {
      const rect = this.#cropFor(wc);
      let image = await wc.capturePage(rect ?? undefined);
      if (image.isEmpty()) return false;
      if (image.getSize().width > MAX_WIDTH) image = image.resize({ width: MAX_WIDTH, quality: "good" });
      const hash = averageHash(image.resize({ width: 8, height: 8, quality: "good" }).toBitmap());
      if (this.#lastHash !== null && hammingDistance(this.#lastHash, hash) <= DUPLICATE_HAMMING_MAX) return false;
      this.#lastHash = hash;
      this.#onShot(image.toJPEG(JPEG_QUALITY), this.#getElapsed());
      return true;
    } catch (error) {
      console.warn("[Recorder] Screenshot failed:", error.message);
      return false;
    } finally {
      this.#busy = false;
    }
  }

  // capturePage takes DIP coordinates; the stage rect is in CSS px, which differ by the page zoom factor.
  #cropFor(wc) {
    const r = this.#getCropRect();
    if (!r) return null;
    const z = wc.getZoomFactor?.() || 1;
    return { x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) };
  }
}

module.exports = ScreenshotCapturer;
