"use strict";

const { registerPanelShortcut } = require("../handle");

/**
 * The global bookmark shortcut (recorder.bookmarks.shortcut): drops an unlabelled bookmark into the running recording. Registered
 * the way the screenshot shortcuts are, and skipped when another Teams II feature or application already holds the accelerator.
 */
class BookmarkShortcut {
  #o;
  #registered = null;

  /**
   * @param {object} o
   * @param {object} [o.electron] - { globalShortcut }, default: require("electron")
   * @param {() => string} o.getShortcut - config.recorder.bookmarks.shortcut
   * @param {() => string[]} [o.reservedShortcuts]
   * @param {() => boolean} o.isRecording
   * @param {() => object} o.add - the recorder's addBookmark
   * @param {(title: string, body: string) => void} [o.notify]
   */
  constructor(o) {
    this.#o = { notify: () => {}, reservedShortcuts: () => [], ...o };
  }

  get #globalShortcut() {
    return (this.#o.electron ??= require("electron")).globalShortcut;
  }

  /** Drop a bookmark now; tells the user (quietly) what happened. */
  trigger() {
    if (!this.#o.isRecording()) return this.#o.notify("Bookmark not added", "No recording is running.");
    const done = this.#o.add();
    this.#o.notify(done.ok ? "Bookmark added" : "Bookmark not added", done.ok ? `Flagged ${done.entry.elapsed}.` : String(done.error || "Failed."));
  }

  register() {
    this.unregister();
    const accelerator = this.#o.getShortcut();
    const result = registerPanelShortcut({ globalShortcut: this.#globalShortcut, accelerator, reserved: this.#o.reservedShortcuts(), onTrigger: () => this.trigger() });
    if (result.ok) this.#registered = accelerator;
    else if (result.reason !== "disabled") console.warn(`[Recorder] Bookmark shortcut not registered: ${result.reason}`);
  }

  unregister() {
    if (this.#registered) this.#globalShortcut.unregister(this.#registered);
    this.#registered = null;
  }

  dispose() {
    this.unregister();
  }
}

module.exports = BookmarkShortcut;
