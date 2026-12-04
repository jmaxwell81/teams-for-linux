const { globalShortcut } = require("electron");
const os = require("node:os");
const path = require("node:path");

/**
 * Meeting Recorder Manager
 *
 * Owns the recorder state (idle / recording). Captions arrive from the
 * renderer tool (app/browser/tools/captionRecorder.js) and are written to disk
 * by this module. See docs-site/docs/meeting-recorder.md.
 */
class RecorderManager {
  #config;
  #onStateChange;
  #state = "idle";

  /**
   * @param {object} config - startup configuration (reads config.recorder)
   * @param {{ onStateChange?: (state: string) => void }} [hooks]
   */
  constructor(config, hooks = {}) {
    this.#config = config?.recorder ?? {};
    this.#onStateChange = hooks.onStateChange ?? (() => {});
  }

  isEnabled() {
    return this.#config.enabled === true;
  }

  isRecording() {
    return this.#state === "recording";
  }

  /** Resolved save folder: a leading ~ expands to the home directory. */
  getSaveDir() {
    const dir = this.#config.saveDir || "~/Documents/Teams Recordings";
    return dir === "~" || dir.startsWith("~/")
      ? path.join(os.homedir(), dir.slice(1))
      : path.resolve(dir);
  }

  initialize() {
    if (!this.isEnabled()) {
      console.info("[Recorder] Meeting recorder is disabled");
      return;
    }
    const shortcut = this.#config.shortcut;
    if (shortcut) {
      const registered = globalShortcut.register(shortcut, () => this.toggle());
      if (registered) {
        console.info("[Recorder] Global keyboard shortcut registered");
      } else {
        console.warn("[Recorder] Global shortcut not available (may be in use by another application)");
      }
    }
  }

  toggle() {
    return this.isRecording() ? this.stop() : this.start();
  }

  start() {
    if (!this.isEnabled() || this.isRecording()) return false;
    this.#setState("recording");
    return true;
  }

  stop() {
    if (!this.isRecording()) return false;
    this.#setState("idle");
    return true;
  }

  #setState(state) {
    this.#state = state;
    console.info(`[Recorder] State: ${state}`);
    try {
      this.#onStateChange(state);
    } catch (error) {
      console.error("[Recorder] State change handler failed:", error.message);
    }
  }
}

module.exports = RecorderManager;
