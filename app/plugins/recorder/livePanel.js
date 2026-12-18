"use strict";

const { guardNavigation } = require("./guardNavigation");
const { ipcMain, shell } = require("electron");
const path = require("node:path");
const { PanelHost } = require("../panelHost");
const { validMonitorSpec, validPickerPercent } = require("./snap/displays");
const { validateRegion, describeRegion } = require("./snap/geometry");
const { MAX_NOTE_CHARS } = require("./notes");

const PAGE_DIR = path.join(__dirname, "live");
// Every channel #registerIpc handles; a test keeps this list honest.
const CHANNELS = ["plugin:recorder:local-live-get-state", "plugin:recorder:local-live-toggle", "plugin:recorder:local-live-new", "plugin:recorder:local-live-set-option", "plugin:recorder:local-live-open-folder", "plugin:recorder:local-live-open-transcript", "plugin:recorder:local-live-open-pack", "plugin:recorder:local-live-catch-up", "plugin:recorder:local-live-pull-chat", "plugin:recorder:local-live-pull-notes", "plugin:recorder:local-live-clear", "plugin:recorder:local-live-pause", "plugin:recorder:local-live-archive-chat", "plugin:recorder:local-live-set-pinned", "plugin:recorder:local-live-set-width", "plugin:recorder:local-live-hide", "plugin:recorder:local-live-handle-ready", "plugin:recorder:local-live-handle-open", "plugin:recorder:local-live-snap", "plugin:recorder:local-live-choose-region", "plugin:recorder:local-live-cancel-summary", "plugin:recorder:local-live-edit", "plugin:recorder:local-live-delete-shot", "plugin:recorder:local-live-vocabulary", "plugin:recorder:local-live-ask", "plugin:recorder:local-live-ask-cancel", "plugin:recorder:local-live-add-bookmark", "plugin:recorder:local-live-delete-bookmark", "plugin:recorder:local-live-add-note", "plugin:recorder:local-live-delete-note", "plugin:recorder:local-live-brief-dismiss", "plugin:recorder:local-live-open-followup"];
const HIDE_SETTLE_MS = 250; // the panel must be off screen before a grab
const SNAP_MODES = new Set(["region", "full", "teams", "clipboard", "saved"]);
// The switches the panel may change, with the settings path each one writes and how its value is checked.
const OPTIONS = {
  screenshots: { path: "recorder.screenshots", valid: (v) => typeof v === "boolean" },
  audio: { path: "recorder.audio", valid: (v) => typeof v === "boolean" },
  captureMeetingChat: { path: "recorder.captureMeetingChat", valid: (v) => typeof v === "boolean" },
  autoStartOnMeeting: { path: "recorder.autoStartOnMeeting", valid: (v) => typeof v === "boolean" },
  pickerMonitor: { path: "recorder.snap.pickerMonitor", valid: validMonitorSpec },
  pickerSizePercent: { path: "recorder.snap.pickerSizePercent", valid: validPickerPercent },
  captureMonitor: { path: "recorder.snap.captureMonitor", valid: validMonitorSpec },
  screenshotSource: { path: "recorder.screenshotSource", valid: (v) => v === "teams" || v === "region" },
  screenshotsInline: { path: "recorder.screenshotsInline", valid: (v) => typeof v === "boolean" },
  screenshotsSkipCameras: { path: "recorder.screenshotsSkipCameras", valid: (v) => typeof v === "boolean" },
  ocr: { path: "recorder.ocr.enabled", valid: (v) => typeof v === "boolean" },
  screenshotIntervalSec: { path: "recorder.screenshotIntervalSec", valid: (v) => Number.isInteger(v) && v >= 1 && v <= 3600 },
};

/**
 * The live transcript of a recording, in a panel docked on the right edge of the Teams window (PanelHost:
 * edge handle, pin, width, shortcut). The recorder is not a plugin, so this owns its PanelHost the way the
 * ServiceNow controller does. The page only names an option or a button; the transcript, the folder and
 * every setting write stay here, and settings go through the same store as the Settings window.
 */
class RecorderLivePanel {
  #recorder;
  #getConfig;
  #getWindow;
  #getTeams;
  #stateFile;
  #onChange;
  #save;
  #openViewer;
  #askAbort = null;
  #openSettings;
  #reservedShortcuts;
  #snap;
  #host = null;
  #ipc = false;
  #wasRecording = false;
  #hadBriefCard = false;
  #sticky = false; // a recording ran in this panel: it stays until closed, so "Saved" is not lost to a click elsewhere

  /**
   * @param {object} o
   * @param {object} o.recorder - the RecorderManager
   * @param {() => object} o.getConfig - config.recorder (read on every use, so settings changes show at once)
   * @param {() => Electron.BrowserWindow | null} o.getWindow
   * @param {() => Electron.WebContents | null} o.getTeams
   * @param {string} o.stateFile - where pin state and width are remembered
   * @param {(changes: Record<string, unknown>) => {ok: boolean}} o.save - the settings store (validates, writes config.json, applies live)
   * @param {(folder: string | null, arg?: {pack?: boolean} | number) => void} o.openViewer - opens the full transcript viewer window on a folder (null: its list); the argument is a row index to focus or { pack: true } to open the Share pack dialog
   * @param {() => void} [o.onChange] - menu refresh
   * @param {() => string[]} [o.reservedShortcuts]
   * @param {object|null} [o.snap] - the SnapTool: isEnabled(), capture(mode, {caption})
   */
  constructor({ recorder, getConfig, getWindow, getTeams, stateFile, save, openViewer, openSettings = () => {}, onChange = () => {}, reservedShortcuts = () => [], snap = null }) {
    this.#recorder = recorder;
    this.#getConfig = getConfig;
    this.#getWindow = getWindow;
    this.#getTeams = getTeams;
    this.#stateFile = stateFile;
    this.#save = save;
    this.#openViewer = openViewer;
    this.#openSettings = openSettings;
    this.#onChange = onChange;
    this.#reservedShortcuts = reservedShortcuts;
    this.#snap = snap;
  }

  get #config() {
    return this.#getConfig()?.livePanel ?? {};
  }

  /** On when the recorder is on and recorder.livePanel.enabled is not false. */
  isEnabled() {
    return this.#recorder.isEnabled() && this.#config.enabled !== false;
  }
  isVisible() {
    return this.#host?.isVisible() === true;
  }
  /** The panel's rectangle on the screen while it shows (null otherwise): the screenshot tool never captures it. */
  excludedRect() {
    return this.#host?.screenBounds() ?? null;
  }
  isPinned() {
    return this.#host?.isPinned() === true;
  }

  initialize() {
    if (!this.isEnabled() || this.#host) return;
    this.#host = new PanelHost({
      title: "Recorder",
      getWindow: this.#getWindow,
      getTeams: this.#getTeams,
      stateFile: this.#stateFile,
      onChange: () => {
        if (!this.#host?.isVisible()) this.#sticky = false;
        this.#onChange();
      },
      openSettings: () => this.#openSettings(),
      webPreferences: { preload: path.join(PAGE_DIR, "preload.js") },
      loadPage: (wc) => (guardNavigation(wc), wc.loadFile(path.join(PAGE_DIR, "panel.html"))),
      handle: { webPreferences: { preload: path.join(PAGE_DIR, "handlePreload.js") }, load: (wc) => wc.loadFile(path.join(PAGE_DIR, "handle.html")) },
      handleEvent: "plugin:recorder:local-live-handle-state",
      getHandleState: () => this.#handleState(),
      stateEvent: "plugin:recorder:local-live-state",
      getPageState: () => this.#snapshot(),
      shortcut: this.#config.shortcut,
      reservedShortcuts: this.#reservedShortcuts,
      getPanelConfig: () => ({ handle: this.#config.handle }),
      isEnabled: () => this.isEnabled(),
      // A running recording (and its "Saved" state afterwards) stays in view while you click in Teams.
      keepOpen: () => this.#recorder.isRecording() || this.#sticky || this.#recorder.hasBriefCard?.() === true,
      onShortcutProblem: (reason) => console.warn(`[Recorder] Live panel shortcut ${reason === "reserved" ? "is used by another Teams II feature" : "not available (in use by another application, or not a valid shortcut)"}; use the menu or the edge handle`),
    });
    this.#registerIpc();
    this.#host.start();
  }

  /** recorder.* or recorder.livePanel.* changed live: create or remove the panel, refresh the handle and the page. */
  reconfigure() {
    if (this.isEnabled()) {
      this.initialize();
      this.#host?.syncHandle();
      this.#host?.pushState();
    } else if (this.#host) {
      this.#host.dispose();
      this.#host = null;
    }
  }

  /**
   * Pick the part of a monitor the interval screenshots capture, on the same picker as the Region screenshot, and save it as
   * recorder.screenshotRegion (fractions of the monitor, checked here again) with recorder.screenshotSource "region", through
   * the Settings store so it applies to a running recording. The panel steps aside while the monitor is grabbed.
   * @returns {Promise<{ok: true, message: string} | {ok: false, canceled?: boolean, error?: string}>}
   */
  async chooseRegion({ edit = false } = {}) {
    if (!this.#snap?.chooseRegion) return { ok: false, error: "Screenshots are not available." };
    const hide = this.isVisible();
    if (hide) {
      this.#recorder.holdShots?.(true); // the panel stepping aside must not be taken as a timed screenshot
      this.hide();
      await new Promise((resolve) => setTimeout(resolve, HIDE_SETTLE_MS));
    }
    try {
      const picked = await this.#snap.chooseRegion({ edit: edit ? this.#getConfig()?.screenshotRegion : null });
      if (!picked.ok) return picked;
      const region = validateRegion(picked.region);
      if (!region) return { ok: false, error: "The chosen region was not valid." };
      const saved = this.#save({ "recorder.screenshotRegion": region, "recorder.screenshotSource": "region" });
      return saved?.ok === true ? { ok: true, message: `Screenshot region saved: ${describeRegion(region)}.` } : { ok: false, error: "The region could not be saved." };
    } finally {
      if (hide) {
        this.show();
        this.#recorder.holdShots?.(false);
      }
      this.#host?.pushState();
    }
  }

  show() {
    if (!this.isEnabled()) return;
    this.initialize();
    this.#host?.show();
  }
  hide() {
    this.#host?.hide();
  }
  toggle() {
    if (this.isVisible()) this.hide();
    else this.show();
  }
  setPinned(pinned) {
    this.#host?.setPinned(pinned);
  }

  /** From RecorderManager's onLive: refresh the page (or only the handle while it is closed) and open on a start. */
  onLive(live) {
    if (!this.#host) return;
    if (live.recording && !this.#wasRecording && this.#config.autoShow !== false) {
      this.#host.show();
      // show() focuses the panel; hand the keyboard back to Teams, the call is what the user is in.
      this.#getTeams()?.focus();
    }
    this.#wasRecording = live.recording;
    // A pre-meeting brief card opens the panel once, as a recording does; it stays until the meeting starts or the user closes it.
    const card = live.brief?.state === "card";
    if (card && !this.#hadBriefCard && this.#config.autoShow !== false) {
      this.#host.show();
      this.#getTeams()?.focus();
    }
    this.#hadBriefCard = card;
    if (live.recording && this.#host.isVisible()) this.#sticky = true;
    if (this.#host.isVisible()) this.#host.pushState();
    else this.#host.pushHandle();
  }

  /** A recording was saved: true when the panel is showing it, so the viewer window should stay closed. */
  showsRecording() {
    return this.isVisible();
  }

  #snapshot() {
    return { live: this.#recorder.getLiveState(), pinned: this.#host?.isPinned() === true, width: this.#host?.width, dark: this.#host?.theme().dark !== false, shortcut: this.#config.shortcut ?? "", snap: this.#snap?.isEnabled() === true, monitors: this.#snap?.isEnabled() === true ? this.#snap.monitorChoices?.() ?? null : null };
  }

  #handleState() {
    const recording = this.#recorder.isRecording();
    return { label: recording ? "REC" : "TXT", title: recording ? "Live transcript (recording)" : "Live transcript", color: recording ? "#c4372b" : "#5b5fc7" };
  }

  #registerIpc() {
    if (this.#ipc) return;
    this.#ipc = true;
    const mine = (event) => this.#host?.owns(event.sender) === true;
    // The panel page asks for the current state.
    ipcMain.handle("plugin:recorder:local-live-get-state", (event) => (mine(event) ? this.#snapshot() : null));
    // Start or stop the recording.
    ipcMain.handle("plugin:recorder:local-live-toggle", async (event) => mine(event) && (await this.#recorder.toggle(), true));
    // Finish the running recording (it is saved and summarized in the background) and start a new one at once.
    ipcMain.handle("plugin:recorder:local-live-new", async (event) => mine(event) && (await this.#recorder.startNew(), true));
    // Change one switch; it is written to config.json by the Settings store and takes effect in the running recording.
    ipcMain.handle("plugin:recorder:local-live-set-option", (event, req) => {
      const option = Object.hasOwn(OPTIONS, req?.key) ? OPTIONS[req.key] : null;
      if (!mine(event) || !option || !option.valid(req.value)) return false;
      const result = this.#save({ [option.path]: req.value });
      this.#host?.pushState();
      return result?.ok === true;
    });
    // Open the recording's folder in the file manager (only the folder this process is recording to or just saved).
    ipcMain.handle("plugin:recorder:local-live-open-folder", (event) => {
      const folder = this.#recorder.getLiveState().folder;
      if (!mine(event) || !folder) return false;
      shell.openPath(folder);
      return true;
    });
    // Open the recording (running or just saved) in the viewer window; with none, the viewer's list.
    ipcMain.handle("plugin:recorder:local-live-open-transcript", (event, index) => {
      if (!mine(event)) return false;
      this.#openViewer(this.#recorder.getLiveState().folder ?? null, Number.isInteger(index) && index >= 0 ? index : undefined);
      return true;
    });
    // Open the just-saved recording in the viewer with the Share pack dialog showing (nothing while a recording is running or none is saved).
    ipcMain.handle("plugin:recorder:local-live-open-pack", (event) => {
      const state = this.#recorder.getLiveState();
      if (!mine(event) || state.recording || !state.folder) return false;
      this.#openViewer(state.folder, { pack: true });
      return true;
    });
    // Open the just-saved recording in the viewer with the Follow-up dialog showing (nothing while a recording is running or none is saved).
    ipcMain.handle("plugin:recorder:local-live-open-followup", (event) => {
      const state = this.#recorder.getLiveState();
      if (!mine(event) || state.recording || !state.folder) return false;
      this.#openViewer(state.folder, { follow: true });
      return true;
    });
    // Stop the summary of the recording the panel shows (running or waiting).
    ipcMain.handle("plugin:recorder:local-live-cancel-summary", (event) => mine(event) && this.#recorder.cancelSummary(this.#recorder.getLiveState().folder));
    // Summarize the last N seconds of the running recording with the configured summary model.
    ipcMain.handle("plugin:recorder:local-live-catch-up", (event, seconds) => (mine(event) ? this.#recorder.catchUp(seconds) : { ok: false, error: "denied" }));
    // Ask a question (max 500 characters) about this meeting (scope "this": the running recording from memory, or the one just saved)
    // or about all recordings (scope "all"), answered by the summary model. Waits its turn behind a model request already running and
    // says so on local-live-ask-status. A new question cancels the one still running.
    ipcMain.handle("plugin:recorder:local-live-ask", async (event, question, scope) => {
      if (!mine(event)) return { ok: false, error: "denied" };
      if (typeof question !== "string" || !question.trim() || question.length > 500 || !["this", "all"].includes(scope)) return { ok: false, error: "Type a question of up to 500 characters." };
      this.#askAbort?.abort();
      const controller = new AbortController();
      this.#askAbort = controller;
      try {
        return await this.#recorder.ask(question, scope, { signal: controller.signal, onQueued: () => event.sender.isDestroyed() || event.sender.send("plugin:recorder:local-live-ask-status", "waiting") });
      } finally {
        if (this.#askAbort === controller) this.#askAbort = null;
      }
    });
    // Cancel the question being answered.
    ipcMain.handle("plugin:recorder:local-live-ask-cancel", (event) => {
      if (!mine(event) || !this.#askAbort) return false;
      this.#askAbort.abort();
      return true;
    });
    // Read the open meeting chat now and add its messages (time sent, author) to the running recording.
    ipcMain.handle("plugin:recorder:local-live-pull-chat", (event) => (mine(event) ? this.#recorder.pullChat() : { ok: false, error: "denied" }));
    // Save the open chat (pictures included) as a transcript folder: the panel's "Record this chat".
    ipcMain.handle("plugin:recorder:local-live-archive-chat", (event, range) => {
      if (!mine(event) || !["today", "week", "all"].includes(range)) return { ok: false, error: "denied" };
      return this.#recorder.archiveChat(range) ? { ok: true } : { ok: false, error: this.#recorder.isEnabled() ? "Open a chat first, or wait for the running save to finish." : "Turn on the recorder first." };
    });
    // Read the open Notes tab now and save it as notes.md in the running recording's folder.
    ipcMain.handle("plugin:recorder:local-live-pull-notes", (event) => (mine(event) ? this.#recorder.pullNotes() : { ok: false, error: "denied" }));
    // Pause or resume the recording (captions, chat, audio and timed screenshots).
    ipcMain.handle("plugin:recorder:local-live-pause", (event) => mine(event) && (this.#recorder.isPaused() ? this.#recorder.resume() : this.#recorder.pause()));
    // Discard everything recorded so far and start the recording again from now (the first minutes were small talk).
    ipcMain.handle("plugin:recorder:local-live-clear", (event) => (mine(event) ? this.#recorder.clearAndRestart() : { ok: false, error: "denied" }));
    // Close the pre-meeting brief card (its x); it stays closed for this meeting.
    ipcMain.handle("plugin:recorder:local-live-brief-dismiss", (event) => mine(event) && (this.#recorder.dismissBrief(), true));
    ipcMain.handle("plugin:recorder:local-live-set-pinned", (event, pinned) => mine(event) && (this.setPinned(pinned === true), true));
    ipcMain.handle("plugin:recorder:local-live-set-width", (event, width) => mine(event) && this.#host.setWidth(width));
    ipcMain.handle("plugin:recorder:local-live-hide", (event) => mine(event) && (this.hide(), true));
    // The edge handle: ready for its first state, or asks to open the panel.
    ipcMain.handle("plugin:recorder:local-live-handle-ready", (event) => this.#host?.ownsHandle(event.sender) === true && (this.#host.pushHandle(), true));
    // Take a screenshot by hand (region, full screen, Teams window, the clipboard image or the saved interval region) and add it to the recording.
    // The panel steps aside first for the grabs that would otherwise contain it.
    ipcMain.handle("plugin:recorder:local-live-snap", async (event, req) => {
      if (!mine(event) || !this.#snap || !SNAP_MODES.has(req?.mode)) return { ok: false, error: "denied" };
      const hide = (req.mode === "region" || req.mode === "full" || req.mode === "saved") && this.isVisible();
      // Timed screenshots wait from before the panel hides until after it is back and Teams has settled.
      if (hide) this.#recorder.holdShots?.(true);
      try {
        if (hide) {
          this.hide();
          await new Promise((resolve) => setTimeout(resolve, HIDE_SETTLE_MS));
        }
        return await this.#snap.capture(req.mode, { caption: String(req.caption ?? "").slice(0, 500), region: this.#getConfig()?.screenshotRegion });
      } finally {
        if (hide) {
          this.show();
          this.#recorder.holdShots?.(false);
        }
      }
    });
    // Choose the part of a monitor the interval screenshots capture (opens the region picker) and save it in the settings.
    ipcMain.handle("plugin:recorder:local-live-choose-region", (event, req) => (mine(event) ? this.chooseRegion({ edit: req?.edit === true }) : { ok: false, error: "denied" }));
    // Replace the text of one transcript row (named by its uid) with what the user typed; the old text is not kept.
    ipcMain.handle("plugin:recorder:local-live-edit", (event, req) => {
      if (!mine(event) || typeof req?.uid !== "string" || req.uid.length === 0 || req.uid.length > 64 || typeof req.text !== "string") return { ok: false, error: "denied" };
      const done = this.#recorder.editEntry({ uid: req.uid, text: req.text });
      return done.ok ? { ok: true, corrected: true, text: done.entry.text, suggestions: done.suggestions ?? [] } : done;
    });
    // Delete one screenshot row (named by its uid) with its image file, from the running or the just-saved recording.
    ipcMain.handle("plugin:recorder:local-live-delete-shot", (event, uid) => {
      if (!mine(event) || typeof uid !== "string" || uid.length === 0 || uid.length > 64) return { ok: false, error: "denied" };
      return this.#recorder.deleteShot(uid);
    });
    // Flag the current moment of the running recording with an optional one-line label (the Mark button).
    ipcMain.handle("plugin:recorder:local-live-add-bookmark", (event, label) => {
      if (!mine(event)) return { ok: false, error: "denied" };
      if (!this.#recorder.isRecording()) return { ok: false, error: "No recording is running." };
      const done = this.#recorder.addBookmark({ label: String(label ?? "").slice(0, 500) });
      return done.ok ? { ok: true, elapsed: done.entry.elapsed, uid: done.entry.uid } : done;
    });
    // Delete one bookmark row (named by its uid) from the running or the just-saved recording.
    ipcMain.handle("plugin:recorder:local-live-delete-bookmark", (event, uid) => {
      if (!mine(event) || typeof uid !== "string" || uid.length === 0 || uid.length > 64) return { ok: false, error: "denied" };
      return this.#recorder.deleteBookmark(uid);
    });
    // Add a note (Markdown text) to the running recording, now (no `at`) or at `at` ms into it. The manager checks the text, the author and the time again.
    ipcMain.handle("plugin:recorder:local-live-add-note", (event, req) => {
      if (!mine(event)) return { ok: false, error: "denied" };
      if (typeof req?.text !== "string" || req.text.length > MAX_NOTE_CHARS * 2 || (req.author !== undefined && (typeof req.author !== "string" || req.author.length > 200))) return { ok: false, error: "denied" };
      if (req.at !== undefined && req.at !== null && (!Number.isFinite(req.at) || req.at < 0)) return { ok: false, error: "The time is not valid." };
      if (!this.#recorder.isRecording()) return { ok: false, error: "No recording is running." };
      const done = this.#recorder.addNote({ text: req.text, author: req.author, ...(Number.isFinite(req.at) ? { timestamp: req.at } : {}) });
      return done.ok ? { ok: true, elapsed: done.entry.elapsed, uid: done.entry.uid } : done;
    });
    // Delete one note row (named by its uid) from the running or the just-saved recording.
    ipcMain.handle("plugin:recorder:local-live-delete-note", (event, uid) => {
      if (!mine(event) || typeof uid !== "string" || uid.length === 0 || uid.length > 64) return { ok: false, error: "denied" };
      return this.#recorder.deleteNote(uid);
    });
    // The names-and-terms list: op is list, add, update, remove or bulk (see RecorderManager.vocabulary).
    ipcMain.handle("plugin:recorder:local-live-vocabulary", (event, op, req) => {
      if (!mine(event) || typeof op !== "string") return { ok: false, error: "denied", entries: [] };
      return this.#recorder.vocabulary(op, req && typeof req === "object" ? req : {});
    });
    ipcMain.handle("plugin:recorder:local-live-handle-open", (event) => this.#host?.ownsHandle(event.sender) === true && (this.show(), true));
  }

  dispose() {
    this.#askAbort?.abort();
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
    this.#ipc = false;
    this.#host?.dispose();
    this.#host = null;
  }
}

module.exports = RecorderLivePanel;
module.exports.CHANNELS = CHANNELS;
module.exports.OPTIONS = OPTIONS;
