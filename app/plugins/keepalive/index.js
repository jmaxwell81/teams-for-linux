const fs = require("node:fs");
const path = require("node:path");
const { KeepAliveController, describeStatus } = require("./controller");

const TICK_MS = 5000;
const CORNER_MARGIN = 4;
const SECOND_MOVE_OFFSET = 3;

/**
 * Keeps Teams from showing Away, without touching the real cursor or the
 * focus: every `nudgeIntervalSec` it sends two trusted mouseMove input events,
 * a few pixels apart in a corner of the Teams page, straight into the page with
 * webContents.sendInputEvent. Not powerSaveBlocker: that keeps the SCREEN awake,
 * a different thing.
 */
class KeepAlive {
  #config;
  #controller;
  #getTarget;
  #isCallActive;
  #statusFile;
  #onChange;
  #timer = null;
  #lastNudge = 0;

  /**
   * @param {object} o
   * @param {object} o.config - config.keepAlive
   * @param {() => Electron.WebContents | null} o.getTarget
   * @param {() => boolean} [o.isCallActive] - skip nudging while a call is live
   * @param {string} o.statusFile - where the state is mirrored so `--keep-alive status` can answer
   * @param {() => void} [o.onChange] - menu refresh
   */
  constructor({ config, getTarget, isCallActive = () => false, statusFile, onChange = () => {} }) {
    this.#config = config ?? {};
    this.#getTarget = getTarget;
    this.#isCallActive = isCallActive;
    this.#statusFile = statusFile;
    this.#onChange = onChange;
    this.#controller = new KeepAliveController({
      schedule: this.#config.schedule,
      startOnLaunch: this.#config.startOnLaunch === true,
      onChange: () => {
        this.#writeStatus();
        this.#onChange();
      },
    });
  }

  isEnabled() {
    return this.#config.enabled === true;
  }

  initialize() {
    if (!this.isEnabled() || this.#timer) return;
    this.#writeStatus();
    this.#timer = setInterval(() => this.#tick(), TICK_MS);
    this.#timer.unref?.();
    console.info(`[KeepAlive] Ready (${describeStatus(this.#controller.status())})`);
  }

  dispose() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  /** The settings window changed keepAlive.enabled: start or stop the timer. nudgeIntervalSec is read per tick. */
  reconfigure() {
    if (this.isEnabled()) {
      if (!this.#timer) this.initialize();
    } else {
      this.dispose();
    }
    this.#onChange();
  }

  /** @param {{action: "on"|"off"|"toggle"|"status"|"for", ms?: number}} command */
  handle(command) {
    if (!this.isEnabled()) return "disabled";
    switch (command.action) {
      case "on": this.#controller.on(); break;
      case "off": this.#controller.off(); break;
      case "toggle": this.#controller.toggle(); break;
      case "for": this.#controller.holdFor(command.ms); break;
      default: break;
    }
    return describeStatus(this.#controller.status());
  }

  isOn() {
    return this.#controller.status().on;
  }

  /** The controller's status object (on, remainingMs, scheduled, inSchedule). */
  rawStatus() {
    return this.#controller.status();
  }

  status() {
    return describeStatus(this.#controller.status());
  }

  #tick() {
    this.#controller.tick();
    const intervalMs = Math.max(5, Number(this.#config.nudgeIntervalSec) || 60) * 1000;
    if (Date.now() - this.#lastNudge < intervalMs || !this.#controller.shouldNudge()) return;
    // A call keeps Teams "In a call" by itself, and a moving pointer over the stage pops its controls up.
    if (this.#isCallActive()) return;
    this.#lastNudge = Date.now();
    this.nudge();
  }

  /** Two trusted mouse moves in the bottom-right corner of the page. Never moves the real cursor, never focuses. */
  nudge() {
    const wc = this.#getTarget();
    if (!wc || wc.isDestroyed()) return false;
    try {
      const win = wc.getOwnerBrowserWindow?.();
      const { width, height } = win ? win.getContentBounds() : { width: 400, height: 300 };
      const x = Math.max(1, width - CORNER_MARGIN);
      const y = Math.max(1, height - CORNER_MARGIN);
      wc.sendInputEvent({ type: "mouseMove", x, y });
      wc.sendInputEvent({ type: "mouseMove", x: Math.max(1, x - SECOND_MOVE_OFFSET), y: Math.max(1, y - SECOND_MOVE_OFFSET) });
      return true;
    } catch (error) {
      console.debug("[KeepAlive] Nudge failed:", error.message);
      return false;
    }
  }

  #writeStatus() {
    try {
      const s = this.#controller.status();
      fs.mkdirSync(path.dirname(this.#statusFile), { recursive: true });
      fs.writeFileSync(this.#statusFile, JSON.stringify({ ...s, at: Date.now() }));
    } catch (error) {
      console.debug("[KeepAlive] Could not write the status file:", error.message);
    }
  }
}

module.exports = KeepAlive;
