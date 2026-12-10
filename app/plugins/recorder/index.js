const { globalShortcut, Notification, shell } = require("electron");
const { createIpcScope } = require("./ipcScope");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { RecorderSession } = require("./session");
const ScreenshotCapturer = require("./screenshots");
const summaryHistory = require("./summaryHistory");
const { listForUi: listTemplatesForUi } = require("./summaryTemplates");
const hub = require("../appbus/hub");
const busEvents = require("./busEvents");
const { CalendarLink, isGenericName } = require("./calendarLink");
const { summarizeFolder, summarizeMissing, catchUp } = require("./summarizer");
const CaptionMerger = require("./captionMerger");
const { VocabularyStore, suggestFromEdit } = require("./vocabulary");
const { captionHealth, describeStall, watchdogMinutes } = require("./captionWatchdog");
const { CallTracker, describeCall, DEFAULT_GRACE_MS } = require("./callState");
const { msToTimestamp } = require("./format");
const { windowRows, withShotSrc, throttle } = require("./liveSnapshot");
const ChatArchiveManager = require("./chatArchiveManager");
const { addToFinishedRecording, editInFinishedRecording } = require("./snap/store");
const { validateRegion, regionToPixels, describeRegion } = require("./snap/geometry");
const retention = require("./retention");
const { shouldSplitOnNameChange } = require("./naming");
const { normalizeEndpoint, windowHasCaptions, TranscriptionQueue } = require("./transcriber");

const CHECKPOINT_DELAY_MS = 2000;
// The renderer reads the captions one last time when told to stop; give that
// event a moment to arrive before the transcript is finalised.
const SUMMARY_RETRY_MS = 3 * 60 * 1000;
const SUMMARY_SWEEP_MS = 15 * 60 * 1000;
const RETENTION_FIRST_MS = 90 * 1000;
const RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;
const STOP_GRACE_MS = 400;
const PULL_TIMEOUT_MS = 120000; // a long chat is scrolled back in steps
const CHAT_BACKSCROLL_CUTOFF_MS = 60000; // chat older than this before the recording began belongs to an earlier meeting
const MAX_AUDIO_CHUNK_BYTES = 8 * 1024 * 1024;
const ASR_CHUNK_SEC = 30;
const CAPTION_CHECK_MS = 15000;
const ASR_DRAIN_TIMEOUT_MS = 60000;
const DEFAULT_SAVE_DIR = "~/Documents/Teams Recordings";

/**
 * Meeting Recorder Manager
 *
 * Owns the recorder state (idle / recording) and the on-disk session. Captions
 * arrive from the renderer tool (app/plugins/recorder/renderer/captionRecorder.js) over IPC;
 * this module writes them incrementally (RecorderSession.checkpoint), takes
 * screenshots, and tells the user about the state through a notification, the
 * tray tooltip and the Start/Stop menu item. See docs-site/docs/meeting-recorder.md.
 */
class RecorderManager {
  #config;
  #hooks;
  #recStart = 0;
  #state = "idle";
  #session = null;
  #senders = new Set();
  #activeSender = null;
  #stageRect = null;
  #checkpointTimer = null;
  #screenshots = null;
  #stopping = false;
  #asrQueue = null;
  #merger = new CaptionMerger();
  #vocab = null; // the saved names and terms (vocabulary.js), created with the first use
  #chatIndex = new Map(); // chat message id -> index in the session transcript
  #tracker = null;
  #callTimer = null;
  #initialized = false;
  #targetStatus = "";
  #callEvents = [];
  #archive = null;
  #chatButtonIpc = false;
  #ipc = createIpcScope();
  #shortcut = null;
  #lastFolder = null;
  #applied = { screenshots: false, interval: 5, audio: false, source: "teams" }; // what the running recording was started with
  #shotHint = ""; // why interval screenshots capture the Teams window instead of the chosen region
  #finished = null; // the live snapshot of the recording that just ended (the panel keeps showing it)
  #pullReplies = null;
  #summaryQueue = Promise.resolve();
  #summaryPending = 0;
  #summaryByFolder = new Map();
  #summaryRun = null; // { folder, controller } of the summary in flight, so Cancel can abort its request
  #summaryTemplate = new Map(); // folder -> template id chosen for the queued or running summary (by hand); absent means the recording's own or auto
  #summaryDropped = new Set(); // queued folders cancelled before their turn
  #summaryCancelled = new Set(); // folders the user cancelled: the sweep leaves them alone until Summarize is used by hand
  #sweepTimer = null;
  #retentionTimers = [];
  #consentReminder = false; // the recording in progress shows the "tell attendees" banner in the live panel
  #splitting = false; // a recording is being split on a meeting name change
  #calendar = new CalendarLink(); // the current calendar event Outlook II published on AppBus
  #onBusEvent = (event) => this.#calendar.onBusEvent(event);
  #calendarTitle = ""; // the calendar subject chosen when this recording started
  #pendingStart = null; // { auto } a start requested while a stop was still saving
  #selfName = ""; // the signed-in user, so an unnamed call is named after the other people
  #lastCaptionAt = 0; // when the last caption row arrived (caption watchdog)
  #callSince = 0; // when the call went live or resumed
  #captionWarning = ""; // shown in the live panel while captions have gone quiet in a live call; "" when healthy
  #captionTimer = null;
  #rendererCaptions = null; // what the Teams page last reported about its Live Captions panel
  #asrSegments = 0; // speech-to-text segments added to this recording
  #notifyLive = throttle(() => this.#hooks.onLive?.(this.getLiveState()));

  /**
   * @param {object} config - startup configuration (reads config.recorder)
   * @param {object} [hooks]
   * @param {(state: string) => void} [hooks.onStateChange]
   * @param {() => Electron.WebContents | null} [hooks.getMainWebContents]
   * @param {(text: string) => void} [hooks.setTrayStatus] - tooltip line
   * @param {(folder: string) => void} [hooks.onFinished] - a recording was saved
   * @param {(section: string) => void} [hooks.openSettings] - opens the settings window on a section
   * @param {(folder: string) => void} [hooks.onRecordingFinished] - like onFinished, for a recording only (not a chat archive); defaults to onFinished
   * @param {(folder: string) => void} [hooks.onShotAdded] - an image was added to a finished recording from outside the viewer
   * @param {(spec: string, opts: {silent?: boolean, strict?: boolean}) => Promise<{image: Electron.NativeImage}>} [hooks.grabDisplay] - one native-resolution grab of a monitor (SnapTool.grabDisplay), for interval screenshots of a region
   * @param {(live: object) => void} [hooks.onLive] - the transcript or state changed (at most once a second; see getLiveState)
   */
  constructor(config, hooks = {}) {
    this.#config = config?.recorder ?? {};
    this.#hooks = hooks;
    this.#archive = new ChatArchiveManager({
      config: this.#config,
      getSaveDir: () => this.getSaveDir(),
      getTarget: () => this.#hooks.getMainWebContents?.() ?? null,
      hooks: {
        setStatus: (text) => this.#hooks.setTrayStatus?.(text, "archive"),
        notify: (title, body) => this.#notify(title, body),
        onFinished: (dir) => this.#hooks.onFinished?.(dir),
        onChange: () => this.#hooks.onStateChange?.(this.#state),
        onState: (state) => this.#pushChatSaveState(state),
      },
    });
    const graceSec = Number(this.#config.endGraceSec);
    this.#tracker = new CallTracker({
      graceMs: Number.isFinite(graceSec) && graceSec >= 0 ? graceSec * 1000 : DEFAULT_GRACE_MS,
      onEvent: (event) => this.#onCallEvent(event),
    });
  }

  isEnabled() {
    return this.#config.enabled === true;
  }

  isRecording() {
    return this.#state === "recording";
  }

  /** Whether summaries are configured (recorder.summary.enabled). */
  isSummaryEnabled() {
    return this.#config.summary?.enabled === true;
  }

  /** Summarize a saved recording; resolves with { ok, text | error } and never throws. */
  summarize(folder, signal) {
    const templateId = this.#summaryTemplate.get(folder);
    return summarizeFolder(folder, this.#config.summary, {
      signal,
      vocabulary: this.isVocabularyEnabled() ? this.#vocabulary().promptNote() : "",
      templateId,
      autoTemplate: this.#config.summary?.autoTemplate === true,
      templatesFile: this.#hooks.summaryTemplatesFile,
    });
  }

  /** The templates the viewer's dropdown offers: built-in first, then the user's. */
  listSummaryTemplates() {
    return listTemplatesForUi(this.#hooks.summaryTemplatesFile);
  }

  /** recorder.vocabulary.enabled (default on): saved names and terms are applied, offered after an edit and given to the summary. */
  isVocabularyEnabled() {
    return this.#config.vocabulary?.enabled !== false;
  }

  #vocabulary() {
    this.#vocab ??= new VocabularyStore({ file: this.#hooks.vocabularyFile });
    return this.#vocab;
  }

  /**
   * The names-and-terms list for the panel and the viewer. `op` is list, add, update, remove or bulk; `req` has `entry`
   * ({from, to, wholeWord, caseSensitive} or {term}), `id` or `text` (bulk: one entry per line). Always answers with the whole list.
   * @returns {{ok: boolean, error?: string, entries: object[], enabled: boolean, added?: number, skipped?: number}}
   */
  vocabulary(op, req = {}) {
    const store = this.#vocabulary();
    let res = { ok: true };
    try {
      if (op === "add") res = store.add(req.entry);
      else if (op === "update") res = store.update(String(req.id ?? ""), req.entry);
      else if (op === "remove") res = store.remove(String(req.id ?? ""));
      else if (op === "bulk") res = store.bulkAdd(typeof req.text === "string" ? req.text.slice(0, 200000) : "");
      else if (op !== "list") res = { ok: false, error: "Unknown request." };
    } catch (error) {
      res = { ok: false, error: error.message };
    }
    return { ...res, entries: store.list(), enabled: this.isVocabularyEnabled() };
  }

  // What the user changed in a row, as offers to save: only replaced runs of a few words, and not what the list already covers.
  #suggestionsFor(before, after) {
    if (!this.isVocabularyEnabled() || typeof before !== "string") return [];
    const store = this.#vocabulary();
    return suggestFromEdit(before, after).filter((s) => !store.has(s));
  }

  /**
   * "Catch me up": summarize the last `seconds` of the running recording with the summary model. Resolves with
   * { ok, text | error } and never throws.
   */
  async catchUp(seconds) {
    const span = Math.max(10, Math.min(3600, Math.round(Number(seconds)) || 120));
    if (!this.#session) return { ok: false, error: "Not recording." };
    try {
      const from = Date.now() - this.#session.startTime - span * 1000;
      const rows = this.#session.merged().filter((e) => e.source !== "chat" && Number(e.timestamp) >= from);
      return { ok: true, text: await catchUp(rows, this.#config.summary, span), seconds: span };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** True while a call is live or ending in any window (see callState.js). */
  isInCall() {
    return this.#tracker.state !== "idle";
  }

  /** Archive the open chat over a range ("today" | "week" | "all"). */
  archiveChat(range) {
    if (!this.isEnabled()) return false;
    return this.#archive.start(range);
  }

  /** What the in-page Save chat button needs to know: the recorder switch and the button switch. */
  chatButtonConfig() {
    return { recorderEnabled: this.isEnabled(), buttonEnabled: this.#config.chatSaveButton !== false };
  }

  #pushChatSaveState(state) {
    const target = this.#hooks.getMainWebContents?.();
    if (target && !target.isDestroyed()) target.send("plugin:recorder:chat-save-state", state);
  }

  /** The in-page REC pill: on while recording, with the start time for its timer. */
  #pushRecState(target = this.#hooks.getMainWebContents?.()) {
    if (target && !target.isDestroyed()) target.send("plugin:recorder:rec-state", { recording: this.isRecording(), since: this.#recStart });
  }

  #pushChatButtonConfig(target = this.#hooks.getMainWebContents?.()) {
    if (target && !target.isDestroyed()) target.send("plugin:recorder:chat-button-config", this.chatButtonConfig());
  }

  /**
   * The in-page Save chat button's channels. Registered even when the recorder is off, because the
   * button then shows itself disabled. Starting needs recorder.enabled; opening acts only on the
   * folder this process saved, never on a path from the page.
   */
  registerChatButtonIpc() {
    if (this.#chatButtonIpc) return;
    this.#chatButtonIpc = true;
    const fromMain = (event) => event.sender === this.#hooks.getMainWebContents?.();
    // The button script is ready (or the page reloaded): send the current switches.
    this.#ipc.on("plugin:recorder:chat-button-ready", (event) => {
      if (!fromMain(event)) return;
      this.#pushChatButtonConfig(event.sender);
      this.#pushRecState(event.sender);
    });
    // Save the open chat over a range.
    this.#ipc.on("plugin:recorder:chat-save", (event, req) => {
      if (!fromMain(event) || !["today", "week", "all"].includes(req?.range)) return;
      if (!this.isEnabled() || !this.#archive.start(req.range, { interactive: true })) this.#pushChatSaveState({ phase: "failed", message: this.isEnabled() ? "Could not start (a save is already running?)." : "Recorder is off." });
    });
    // Cancel a running save; what was captured is still written.
    this.#ipc.on("plugin:recorder:chat-save-cancel", (event) => {
      if (fromMain(event)) this.#archive.cancel();
    });
    // Open the saved transcript, its folder, or the settings window.
    this.#ipc.on("plugin:recorder:chat-save-open", (event, req) => {
      if (!fromMain(event)) return;
      const dir = this.#archive.getLastDir();
      if (req?.action === "transcript" && dir) this.#hooks.onFinished?.(dir);
      else if (req?.action === "folder" && dir) shell.openPath(dir);
      else if (req?.action === "settings") this.#hooks.openSettings?.("recorder");
    });
  }

  cancelChatArchive() {
    return this.#archive.cancel();
  }

  isArchiving() {
    return this.#archive.isRunning();
  }

  /**
   * What the live transcript panel shows: the recording state, the last rows, and the switches that
   * can change during a recording. While idle it is the recording that just ended, or empty.
   */
  getLiveState() {
    const c = this.#config;
    const options = {
      screenshots: c.screenshots === true,
      screenshotIntervalSec: Math.max(1, Number(c.screenshotIntervalSec) || 5),
      screenshotSource: this.#shotSource(),
      screenshotsInline: c.screenshotsInline !== false,
      screenshotRegionText: describeRegion(c.screenshotRegion),
      screenshotHint: c.screenshots === true && this.#shotSource() === "region" ? this.#shotHint : "",
      audio: c.audio === true,
      captureMeetingChat: c.captureMeetingChat !== false,
      autoStartOnMeeting: c.autoStartOnMeeting === true,
    };
    const s = this.#session;
    options.captionWarning = this.isRecording() ? this.#captionWarning : "";
    options.summary = this.getSummaryStatus(s ? s.dir : this.#lastFolder);
    options.consentReminder = Boolean(s) && this.#consentReminder;
    if (s) {
      return { recording: true, title: s.title, startTime: s.startTime, elapsed: Date.now() - s.startTime, rows: withShotSrc(windowRows(s.merged()), s.dir), folder: s.dir, ...options };
    }
    const idle = { recording: false, title: "", startTime: 0, elapsed: 0, rows: [], folder: this.#lastFolder, ...this.#finished, ...options };
    return { ...idle, rows: withShotSrc(idle.rows, idle.folder) };
  }

  getLastFolder() {
    return this.#lastFolder;
  }

  /** The meeting stage rectangle (CSS px) the Teams page last reported, for cropping a Teams-window capture; null when unknown. */
  getStageRect() {
    return this.#stageRect;
  }

  /** A quiet desktop notification (the capture tool's confirmation and errors). */
  notify(title, body) {
    this.#notify(title, body);
  }

  /**
   * Add an image (PNG, JPEG or WebP bytes) to a recording, shown inline in its transcript. While recording it goes
   * into the running recording at the time elapsed so far; otherwise into `folder` (the one open in the viewer) or the
   * most recent finished recording, stamped with the time since that recording started so it sorts after the meeting.
   * @param {Buffer|Uint8Array} buffer
   * @param {{caption?: string, folder?: string|null, quiet?: boolean}} [o] quiet: the caller refreshes its own view
   * @returns {{ok: true, recording: boolean, elapsed: string, folder: string, title: string} | {ok: false, error: string}}
   */
  addManualShot(buffer, { caption = "", folder = null, quiet = false } = {}) {
    const s = this.#session;
    try {
      if (s && (!folder || folder === s.dir)) {
        const entry = s.addManualShot(buffer, { caption });
        s.checkpoint(); // rare and deliberate: write it now rather than after the debounce
        this.#notifyLive.flush();
        return { ok: true, recording: true, elapsed: entry.elapsed, folder: s.dir, title: s.title };
      }
      const target = folder ?? this.#lastFolder;
      if (!target) return { ok: false, error: "No recording to add this to. Start a recording, or open a saved one in the viewer." };
      const done = addToFinishedRecording({ folder: target, saveDir: this.getSaveDir(), buffer, caption });
      if (!done.ok) return done;
      if (target === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      if (!quiet) this.#hooks.onShotAdded?.(target);
      return { ok: true, recording: false, elapsed: done.entry.elapsed, folder: target, title: this.#finished && target === this.#lastFolder ? this.#finished.title : "" };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /**
   * Replace the text of one transcript row with what the user typed; the old text is not kept (see edit.js for the
   * rules). While recording, `folder` null or the running folder edits the live session (rows, caption merger and the
   * files on disk); otherwise the finished folder (`folder`, or the one just saved) is rewritten. summary.md is not regenerated.
   * @param {{uid?: string, index?: number, expected?: string, text: string}} req - the row by uid, or by index plus its current text (older recordings)
   * @param {{folder?: string|null}} [o]
   * @returns {{ok: true, recording: boolean, entry: object} | {ok: false, error: string}}
   */
  editEntry(req, { folder = null } = {}) {
    const s = this.#session;
    try {
      if (s && (!folder || folder === s.dir)) {
        const done = s.editEntry(req ?? {});
        if (!done.ok) return done;
        this.#merger.correct(done.entry.uid, done.entry.text); // its own copy of the rows: the page keeps re-sending the original words
        s.checkpoint(); // deliberate: write it now rather than after the debounce
        this.#notifyLive.flush();
        return { ok: true, recording: true, entry: done.entry, suggestions: this.#suggestionsFor(done.before, done.entry.text) };
      }
      const target = folder ?? this.#lastFolder;
      if (!target) return { ok: false, error: "No recording to edit." };
      const done = editInFinishedRecording({ folder: target, saveDir: this.getSaveDir(), ...req });
      if (!done.ok) return done;
      if (target === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      return { ok: true, recording: false, entry: done.entry, suggestions: this.#suggestionsFor(done.before, done.entry.text) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  // ── Retention (recorder.retention.*) ──────────────────────────────────────
  #retentionOptions() {
    const r = this.#config.retention ?? {};
    return {
      days: Math.max(0, Math.floor(Number(r.days)) || 0),
      scope: r.scope === "folder" ? "folder" : "media",
      keepAudio: r.keepAudio === true,
      keepStarred: r.keepStarred !== false,
      auto: r.auto === true,
    };
  }

  // The recording in progress, and one whose summary is queued, running or still to come, are never pruned.
  #isBusy(dir, meta) {
    if (this.#session?.dir === dir) return true;
    const phase = this.getSummaryStatus(dir).phase;
    if (phase === "queued" || phase === "running") return true;
    return this.isSummaryEnabled() && !meta.summary && !this.#summaryCancelled.has(dir);
  }

  /** What a prune would remove right now (nothing when recorder.retention.days is 0). */
  getRetentionPlan() {
    const o = this.#retentionOptions();
    const items = o.days > 0 ? retention.selectPrunable(retention.readRetentionRecords(this.getSaveDir(), (d, m) => this.#isBusy(d, m)), o) : [];
    return { ...o, items, count: items.length, bytes: items.reduce((n, i) => n + i.bytes, 0) };
  }

  /** Delete what getRetentionPlan lists, selected afresh now. */
  pruneNow() {
    const plan = this.getRetentionPlan();
    const done = retention.applyPrune(this.getSaveDir(), plan.items, plan);
    console.info(`[Recorder] Retention pruned ${done.pruned} recording${done.pruned === 1 ? "" : "s"}`);
    return done;
  }

  // Dry run unless recorder.retention.auto: it only logs how many recordings a prune would remove.
  #retentionSweep() {
    if (!this.isEnabled() || this.isRecording()) return;
    const plan = this.getRetentionPlan();
    if (plan.days <= 0 || plan.count === 0) return;
    if (plan.auto) {
      const done = this.pruneNow();
      if (done.pruned > 0) this.#notify("Old recordings pruned", `${done.pruned} recording${done.pruned === 1 ? "" : "s"} older than ${plan.days} days.`);
    } else {
      console.info(`[Recorder] Retention (dry run): ${plan.count} recording${plan.count === 1 ? "" : "s"} would be pruned`);
    }
  }

  /** Resolved save folder: a leading ~ expands to the home directory. */
  getSaveDir() {
    const dir = this.#config.saveDir || DEFAULT_SAVE_DIR;
    return dir === "~" || dir.startsWith("~/") ? path.join(os.homedir(), dir.slice(1)) : path.resolve(dir);
  }

  /**
   * The settings window changed recorder.*. Everything but enabled is read per
   * use; enabling registers the IPC handlers once, disabling stops a running
   * recording.
   */
  reconfigure() {
    this.#pushChatButtonConfig();
    if (this.isEnabled()) {
      this.initialize();
      if (this.isRecording() && !this.#stopping) this.#applyLiveOptions();
    } else if (this.isRecording()) {
      this.stop();
    }
    this.#hooks.onStateChange?.(this.#state);
    this.#notifyLive();
  }

  /** Hand an event to AppBus through the hub (a no-op when AppBus is off); recorder.publishToBus switches it off. Never throws. */
  #publish(msg) {
    if (this.#config.publishToBus === false) return;
    try {
      hub.emit("publish", msg);
    } catch (error) {
      console.warn("[Recorder] Bus publish failed:", error.message);
    }
  }

  /** "region" only when recorder.screenshotSource says so; anything else is the Teams window. */
  #shotSource() {
    return this.#config.screenshotSource === "region" ? "region" : "teams";
  }

  // Screenshots, their source, interval and audio take effect in the recording that is running, not at the next one.
  // Audio needs the page to have loaded with recorder.audio on (the page only taps media then).
  #applyLiveOptions() {
    const shots = this.#config.screenshots === true;
    const interval = Math.max(1, Number(this.#config.screenshotIntervalSec) || 5);
    if (!shots) {
      this.#screenshots?.stop();
      this.#screenshots = null;
    } else if (!this.#screenshots || interval !== this.#applied.interval || this.#shotSource() !== this.#applied.source) {
      this.#startScreenshots(interval);
    }
    const audio = this.#config.audio === true;
    if (audio !== this.#applied.audio) {
      this.#broadcast({ action: "audio", audio, startTime: this.#session.startTime, asrChunkSec: this.#asrChunkSec() });
      if (audio && !this.#asrQueue) this.#asrQueue = this.#createAsrQueue();
    }
    this.#applied = { screenshots: shots, interval, audio, source: this.#shotSource() };
  }

  /** Switch everything off: stop a running recording (it is saved), then drop the IPC listeners, the shortcut and every timer. */
  async dispose() {
    this.#pushChatButtonConfig(); // the in-page Save chat button greys itself out while the recorder is off
    if (this.isRecording() && !this.#stopping) await this.stop();
    if (this.#archive.isRunning()) this.#archive.cancel();
    this.#archive.dispose();
    this.#ipc.dispose();
    hub.off("event", this.#onBusEvent);
    if (this.#shortcut) globalShortcut.unregister(this.#shortcut);
    this.#shortcut = null;
    clearInterval(this.#callTimer);
    clearInterval(this.#sweepTimer);
    for (const t of this.#retentionTimers) clearTimeout(t);
    this.#retentionTimers = [];
    this.#callTimer = null;
    clearTimeout(this.#checkpointTimer);
    this.#checkpointTimer = null;
    this.#screenshots?.stop();
    this.#screenshots = null;
    this.#initialized = false;
    this.#chatButtonIpc = false;
    this.#hooks.setTrayStatus?.("", "recorder");
    this.#hooks.setTrayStatus?.("", "call");
  }

  initialize() {
    if (!this.isEnabled()) {
      console.info("[Recorder] Meeting recorder is disabled");
      return;
    }
    if (this.#initialized) return;
    this.#initialized = true;
    hub.on("event", this.#onBusEvent);
    this.#registerIpc();
    this.#archive.registerIpc();
    // The grace period runs on this clock; signals alone would never tick it over.
    this.#callTimer = setInterval(() => {
      this.#tracker.tick();
      this.#refreshCallStatus();
    }, 1000);
    this.#callTimer.unref?.();
    // Summaries missed because the model server was down or busy when a recording ended.
    if (this.isSummaryEnabled()) {
      const first = setTimeout(() => this.#sweepMissingSummaries(), 45000);
      first.unref?.();
      this.#sweepTimer = setInterval(() => this.#sweepMissingSummaries(), SUMMARY_SWEEP_MS);
      this.#sweepTimer.unref?.();
    }
    const firstRetention = setTimeout(() => this.#retentionSweep(), RETENTION_FIRST_MS);
    const dailyRetention = setInterval(() => this.#retentionSweep(), RETENTION_SWEEP_MS);
    this.#retentionTimers = [firstRetention, dailyRetention];
    for (const t of this.#retentionTimers) t.unref?.();
    const shortcut = this.#config.shortcut;
    if (shortcut) {
      const registered = globalShortcut.register(shortcut, () => this.toggle());
      if (registered) {
        this.#shortcut = shortcut;
        console.info("[Recorder] Global keyboard shortcut registered");
      } else {
        console.warn("[Recorder] Global shortcut not available (may be in use by another application)");
      }
    }
  }

  // The Teams window shares its JS world with the page, so any Teams page script
  // can send on these channels. They only ever append to the recording the user
  // started, and every field is bounded and re-validated by RecorderSession.
  #registerIpc() {
    // A renderer's captionRecorder tool is ready (the main window, a pop-out
    // meeting window, a page that just navigated). If a recording is running it
    // joins in; the merge state is in main, so nothing is duplicated.
    this.#ipc.on("plugin:recorder:register", (event) => {
      this.#trackSender(event.sender);
      if (this.isRecording()) this.#sendStart(event.sender, true);
    });

    // Caption rows seen by one webContents. Merged here, so rows seen by two
    // windows at once collapse into one line.
    this.#ipc.on("plugin:recorder:captions", (event, payload) => {
      if (!this.isRecording() || !this.#session || !Array.isArray(payload?.rows)) return;
      this.#activeSender = event.sender;
      const rows = payload.rows.slice(0, 200).filter((r) => typeof r?.author === "string" && typeof r?.text === "string");
      if (payload.seed === true) {
        this.#merger.seed(rows);
        return;
      }
      const elapsed = Date.now() - this.#session.startTime;
      for (const { author, text } of rows) {
        const change = this.#merger.ingest(author.slice(0, 200), text.slice(0, 20000), elapsed);
        if (change) this.#captionSeen();
        if (change && this.#session.apply(change)) this.#scheduleCheckpoint();
      }
    });

    // Whether a Teams window sees its Live Captions panel, and whether it tried to turn captions on (caption watchdog).
    this.#ipc.on("plugin:recorder:caption-status", (_event, status) => {
      this.#rendererCaptions = {
        panelFound: status?.panelFound === true,
        enableTried: status?.enableTried === true,
        enableClicked: status?.enableClicked === true,
      };
    });

    // Messages from the meeting's own chat pane (recorder.captureMeetingChat).
    // A pulled batch (the panel's "Pull chat") is wanted even with automatic chat capture off.
    this.#ipc.on("plugin:recorder:chat", (event, payload) => {
      const pulled = payload?.pulled === true;
      if (!this.isRecording() || !this.#session || (!pulled && this.#config.captureMeetingChat === false)) return;
      this.#activeSender = event.sender;
      for (const m of Array.isArray(payload?.messages) ? payload.messages.slice(0, 100) : []) this.#ingestChat(m, payload.threadId, pulled);
    });

    // One window finished a chat pull.
    this.#ipc.on("plugin:recorder:chat-pull-done", (_event, result) => this.#pullReplies?.(result));

    // Whether the chat reader is bound to the call's chat pane or waiting for it.
    this.#ipc.on("plugin:recorder:target-status", (_event, status) => {
      this.#targetStatus = status?.status === "waiting" ? "Meeting chat: waiting for the call's chat pane" : "";
      this.#refreshCallStatus();
    });

    // One window's view of the call (a live connection, the in-call marker).
    this.#ipc.on("plugin:recorder:call-signal", (event, signal) => {
      const sender = event.sender;
      this.#trackSender(sender);
      this.#tracker.report(sender.id, {
        kind: this.#hooks.getMainWebContents?.() === sender ? "main" : "window",
        inCall: signal?.inCall === true,
        connected: Math.max(0, Math.min(50, Number(signal?.connected) || 0)),
        closed: signal?.closed === true,
      });
      this.#refreshCallStatus();
    });

    // Meeting title and the stage rectangle used to crop screenshots.
    this.#ipc.on("plugin:recorder:meta", (event, meta) => {
      if (!this.isRecording() || !this.#session || this.#splitting) return;
      if (typeof meta?.meetingName === "string") {
        const name = meta.meetingName.slice(0, 200);
        if (shouldSplitOnNameChange({ enabled: this.#config.splitOnNameChange, current: this.#session.title, next: name })) {
          this.#splitOnNameChange(name).catch((error) => console.warn("[Recorder] Could not split the recording:", error.message));
          return;
        }
        this.#session.setTitle(this.#calendarTitle && isGenericName(meta.meetingName) ? this.#calendarTitle : name);
        this.#scheduleCheckpoint();
      }
      if (typeof meta?.selfName === "string") this.#selfName = meta.selfName.slice(0, 200);
      if ("stageRect" in (meta ?? {})) this.#stageRect = this.#validRect(meta.stageRect);
    });

    // A 5-second slice of the mixed meeting audio (recorder.audio), appended to audio.webm.
    this.#ipc.on("plugin:recorder:audio-chunk", (event, payload) => {
      if (!this.isRecording() || !this.#session || this.#config.audio !== true) return;
      const data = payload?.data;
      if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > MAX_AUDIO_CHUNK_BYTES) return;
      try {
        this.#session.appendAudio(data, { segment: Math.max(0, Number(payload.segment) || 0), startedAt: Number(payload.startedAt) });
        this.#scheduleCheckpoint();
      } catch (error) {
        console.warn("[Recorder] Could not save audio:", error.message);
      }
    });

    // A self-contained ~30s audio file for the speech-to-text endpoint (recorder.transcribe.endpoint).
    this.#ipc.on("plugin:recorder:asr-chunk", (event, payload) => {
      if (!this.isRecording() || !this.#session || !this.#asrQueue) return;
      const data = payload?.data;
      if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > MAX_AUDIO_CHUNK_BYTES) return;
      const t0 = this.#session.startTime;
      this.#asrQueue.push(data, Number(payload.startedAt) - t0, Number(payload.endedAt) - t0);
    });
  }

  // Chat rows are deduped by message id; an edited or deleted message updates its row.
  #ingestChat(m, threadId, pulled = false) {
    if (typeof m?.id !== "string" || typeof m.author !== "string") return;
    const ts = Number(m.ts);
    const start = this.#session.startTime;
    const elapsed = Number.isFinite(ts) && ts > 0 ? ts - start : Date.now() - start;
    if (!pulled && elapsed < -CHAT_BACKSCROLL_CUTOFF_MS) return; // backscroll from before this recording
    const clamped = Math.max(0, elapsed);
    const entry = {
      elapsed: msToTimestamp(clamped),
      timestamp: clamped,
      author: m.author.slice(0, 200),
      text: String(m.text ?? "").slice(0, 20000),
      source: "chat",
      sentAt: Number.isFinite(ts) && ts > 0 ? ts : Date.now(), // wall clock, so a line can be placed in the day
      pulled: pulled || undefined,
      id: m.id.slice(0, 100),
      threadId: String(m.threadId || threadId || "").slice(0, 200),
      edited: m.edited === true,
      deleted: m.deleted === true,
      attachments: Array.isArray(m.attachments) ? m.attachments.map((a) => String(a).slice(0, 300)) : [],
      replyTo: m.replyTo ? String(m.replyTo).slice(0, 300) : undefined,
      reactions: Array.isArray(m.reactions) ? m.reactions.slice(0, 10).map((r) => String(r).slice(0, 100)) : undefined,
      images: Array.isArray(m.images) ? m.images : undefined,
    };
    const known = this.#chatIndex.get(entry.id);
    if (known !== undefined) {
      // Same message again: record the edit or deletion in place, never a second line.
      const kept = this.#session.transcript[known];
      if (pulled && kept.text === entry.text && Boolean(kept.deleted) === entry.deleted) return; // already captured live
      entry.timestamp = kept.timestamp;
      entry.elapsed = kept.elapsed;
      entry.edited = entry.edited || m.revision === true;
      if (entry.deleted && !entry.text) entry.text = kept.text;
      if (this.#session.apply({ op: "update", index: known, entry })) this.#scheduleCheckpoint();
      return;
    }
    const change = this.#merger.addChat(entry);
    if (this.#session.apply(change)) {
      this.#chatIndex.set(entry.id, change.index);
      this.#scheduleCheckpoint();
    }
  }

  // Tray line: the call state, and the chat binding when it is waiting.
  #refreshCallStatus() {
    const call = this.#tracker.describe();
    const line = [describeCall(call), this.isRecording() ? this.#targetStatus : ""].filter(Boolean).join("\n");
    this.#hooks.setTrayStatus?.(this.isRecording() ? this.#recordingLine() : "", "recorder");
    this.#hooks.setTrayStatus?.(line, "call");
    this.#session?.setCall({ ...call, events: this.#callEvents });
  }

  #recordingLine() {
    return this.#config.audio === true ? "Recording meeting and audio" : "Recording meeting";
  }

  // The call, not a window, starts and ends a recording.
  #onCallEvent(event) {
    this.#callEvents.push({ at: new Date().toISOString(), event });
    if (event === "started" || event === "resumed") this.#callSince = Date.now();
    if (event === "started" && this.#config.autoStartOnMeeting === true && !this.isRecording()) {
      this.start({ auto: true });
    } else if (event === "ended" && this.isRecording()) {
      this.stop();
    }
  }

  #validRect(r) {
    if (!r || ![r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && n >= 0)) return null;
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  #trackSender(sender) {
    if (this.#senders.has(sender)) return;
    this.#senders.add(sender);
    const gone = () => {
      this.#senders.delete(sender);
      if (this.#activeSender === sender) this.#activeSender = null;
      this.#tracker.senderGone(sender.id);
      this.#refreshCallStatus();
    };
    sender.once("destroyed", gone);
    // A crashed renderer never emits "destroyed" until its window closes.
    sender.once("render-process-gone", gone);
  }

  #sendStart(sender, resume) {
    if (sender.isDestroyed()) return;
    sender.send("plugin:recorder:command", {
      action: "start",
      startTime: this.#session.startTime,
      resume,
      audio: this.#config.audio === true,
      asrChunkSec: this.#asrChunkSec(),
    });
  }

  // 0 unless a speech-to-text endpoint is configured (and audio is on).
  #asrChunkSec() {
    return this.#asrEndpoint() && this.#config.audio === true ? ASR_CHUNK_SEC : 0;
  }

  #asrEndpoint() {
    return normalizeEndpoint(this.#config.transcribe?.endpoint);
  }

  #broadcast(command) {
    for (const sender of this.#senders) {
      if (!sender.isDestroyed()) sender.send("plugin:recorder:command", command);
    }
  }

  toggle() {
    if (this.#stopping) return this.#queueStart(); // the button must not go dead while the last recording is being saved
    return this.isRecording() ? this.stop() : this.start();
  }

  /**
   * Back-to-back meetings: finish the recording in progress (its summary runs in the background) and begin a new one at
   * once. Without a recording in progress it just starts one.
   */
  async startNew({ auto = false, continued = false } = {}) {
    if (this.#stopping) return this.#queueStart(auto);
    if (this.isRecording()) await this.stop();
    return this.start({ auto, continued });
  }

  // recorder.splitOnNameChange: the meeting is now called something else (a breakout room), so what was said so far is saved as
  // one recording and the rest goes into a new one named for the new meeting.
  async #splitOnNameChange(name) {
    this.#splitting = true;
    try {
      await this.stop();
      if (this.start({ auto: true, continued: true })) {
        this.#session.setTitle(name);
        this.#scheduleCheckpoint();
        this.#notify("Meeting recording split", "The meeting name changed, so a new recording was started.");
      }
    } finally {
      this.#splitting = false;
    }
  }

  // A start asked for while a stop is still saving is remembered and run when the stop finishes, never dropped.
  #queueStart(auto = false) {
    if (!this.isEnabled()) return false;
    this.#pendingStart = { auto };
    return true;
  }

  /**
   * On demand: every Teams window reads its open chat back to the recording's start and sends the
   * messages in, stamped with the time they were sent and their author.
   * @returns {Promise<{ok: boolean, error?: string, captured?: number}>}
   */
  pullChat() {
    const targets = [...this.#senders].filter((s) => !s.isDestroyed());
    if (!this.isRecording() || !this.#session) return Promise.resolve({ ok: false, error: "Start a recording first." });
    if (targets.length === 0) return Promise.resolve({ ok: false, error: "No Teams window to read." });
    this.#pullReplies?.({ superseded: true });
    return new Promise((resolve) => {
      let waiting = targets.length;
      let captured = 0;
      let reason = "";
      const finish = (result) => {
        clearTimeout(timer);
        this.#pullReplies = null;
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, error: "Timed out reading the chat." }), PULL_TIMEOUT_MS);
      this.#pullReplies = (r) => {
        if (r?.superseded) return finish({ ok: false, error: "Superseded by another pull." });
        captured += Number(r?.captured) || 0;
        if (!reason || r?.reason !== "no-chat-open") reason = String(r?.reason ?? "");
        if (--waiting > 0) return;
        this.#scheduleCheckpoint();
        finish(captured > 0 || reason !== "no-chat-open" ? { ok: true, captured } : { ok: false, error: "Open the meeting chat first." });
      };
      this.#broadcast({ action: "pull-chat", sinceMs: this.#session.startTime });
    });
  }

  start({ auto = false, continued = false } = {}) {
    if (this.#stopping) return this.#queueStart(auto);
    if (!this.isEnabled() || this.isRecording()) return false;
    const interval = Math.max(1, Number(this.#config.screenshotIntervalSec) || 5);
    this.#selfName = "";
    this.#session = new RecorderSession({
      baseDir: this.getSaveDir(),
      vocabulary: { apply: (text) => (this.isVocabularyEnabled() ? this.#vocabulary().apply(text) : { text, changed: false }) },
      settings: {
        screenshots: this.#config.screenshots === true,
        screenshotIntervalSec: interval,
        autoStarted: auto,
      },
    });
    this.#stageRect = null;
    this.#finished = null;
    this.#calendarTitle = this.#calendar.titleFor(this.#session.startTime, "") ?? "";
    if (this.#calendarTitle) this.#session.setTitle(this.#calendarTitle);
    this.#applied = { screenshots: this.#config.screenshots === true, interval, audio: this.#config.audio === true, source: this.#shotSource() };
    this.#merger = new CaptionMerger();
    this.#chatIndex.clear();
    this.#callEvents = [];
    this.#asrQueue = this.#createAsrQueue();
    this.#resetCaptionWatchdog();
    this.#setState("recording");
    this.#notifyLive.flush();
    for (const sender of this.#senders) this.#sendStart(sender, false);
    if (this.#config.screenshots === true) this.#startScreenshots(interval);
    // recorder.consentReminder: once per meeting, so the new half of a split recording does not repeat it.
    this.#consentReminder = this.#config.consentReminder === true && !continued;
    if (this.#consentReminder) this.#notify("Recording started", "Remember to tell attendees this meeting is being recorded.");
    this.#publish(busEvents.recordingStarted({ title: this.#session.title, startedAt: this.#session.startTime }));
    this.#notify(
      "Meeting recording started",
      this.#config.audio === true
        ? "Audio is being recorded. Make sure Live Captions are on if you want a transcript."
        : "Make sure Live Captions are on in the meeting.",
    );
    return true;
  }

  async stop() {
    if (!this.isRecording() || this.#stopping) return false;
    this.#stopping = true;
    clearInterval(this.#captionTimer);
    this.#captionTimer = null;
    this.#captionWarning = "";
    this.#screenshots?.stop();
    this.#broadcast({ action: "stop" });
    await new Promise((resolve) => setTimeout(resolve, STOP_GRACE_MS));
    // Let a speech-to-text request that is already running finish, but never wait long.
    if (this.#asrQueue) {
      await Promise.race([this.#asrQueue.idle(), new Promise((r) => setTimeout(r, ASR_DRAIN_TIMEOUT_MS))]);
      this.#asrQueue = null;
    }
    clearTimeout(this.#checkpointTimer);
    this.#checkpointTimer = null;

    let folder = null;
    try {
      folder = this.#session.finalize({ selfName: this.#selfName });
    } catch (error) {
      console.error("[Recorder] Could not write the recording:", error.message);
    }
    const ended = this.#session;
    this.#finished = { title: ended.title, startTime: ended.startTime, elapsed: Date.now() - ended.startTime, rows: windowRows(ended.merged()) };
    this.#session = null;
    this.#screenshots = null;
    this.#stopping = false;
    this.#setState("idle");
    if (folder) this.#lastFolder = folder;
    this.#notifyLive.flush();

    if (folder) {
      console.info("[Recorder] Recording saved");
      this.#notify("Meeting recording saved", folder);
      const ended = busEvents.recordingEnded(folder);
      if (ended) this.#publish(ended);
      // The live panel, when it is showing, takes the place of the viewer window.
      (this.#hooks.onRecordingFinished ?? this.#hooks.onFinished)?.(folder);
      // After the transcript is safely on disk; a failure here changes nothing already saved.
      if (this.isSummaryEnabled()) this.#enqueueSummary(folder);
    } else {
      this.#notify("Meeting recording stopped", "Nothing was captured. Is Live Captions turned on?");
    }
    const pending = this.#pendingStart;
    this.#pendingStart = null;
    if (pending) this.start(pending);
    return true;
  }

  // Speech-to-text fallback: only when audio is on and an endpoint is configured.
  #createAsrQueue() {
    const endpoint = this.#asrEndpoint();
    if (!endpoint) return null;
    if (this.#config.audio !== true) {
      console.warn("[Recorder] recorder.transcribe.endpoint is set but recorder.audio is off; speech-to-text needs the audio");
      return null;
    }
    const session = this.#session;
    return new TranscriptionQueue({
      endpoint,
      model: this.#config.transcribe?.model,
      language: this.#config.transcribe?.language || undefined,
      skip: (startMs, endMs) => windowHasCaptions(session.transcript, startMs, endMs),
      onEntries: (entries) => {
        session.addAsr(entries);
        this.#asrSegments += entries.length;
        this.#scheduleCheckpoint();
      },
    });
  }

  // Summaries run on a local model and take a minute or two, so say that one has started, show it in the
  // tray and the live panel, and say how it ended: a silent wait looks like nothing happened.
  // One summary at a time, in order. The model server has a single slot, so two requests at once queue behind each other and
  // the later one can hit its timeout while it only waited; a recording started meanwhile must not matter either.
  #enqueueSummary(folder, attempt = 1, done = null) {
    this.#summaryPending++;
    this.#setFolderSummary(folder, { phase: "queued", attempt });
    this.#showSummaryQueue();
    this.#summaryQueue = this.#summaryQueue
      .then(() => (this.#summaryDropped.delete(folder) ? { ok: false, cancelled: true, error: "cancelled" } : this.#summarizeInBackground(folder, attempt)))
      .then((result) => {
        done?.(result);
        // A failure (server busy or restarting) is tried again twice, a few minutes apart, whatever is recording by then.
        // A summary someone asked for by hand (done) is not retried behind their back, and neither is a cancelled one.
        if (!result.ok && !result.cancelled && attempt < 3 && !done) {
          this.#setFolderSummary(folder, { phase: "failed", attempt, error: String(result.error ?? "").slice(0, 200), retrying: true });
          const retry = setTimeout(() => this.#enqueueSummary(folder, attempt + 1), SUMMARY_RETRY_MS);
          retry.unref?.();
        }
      })
      .catch((error) => console.warn("[Recorder] Summary queue error:", error.message))
      .finally(() => {
        this.#summaryPending--;
        this.#showSummaryQueue();
      });
  }

  // The summary state of each folder, the one source for the viewer window and the live panel (queued, running + startedAt/etaMs,
  // done, failed + error, cancelled).
  #setFolderSummary(folder, state) {
    this.#summaryByFolder.set(folder, state);
    this.#hooks.onSummaryState?.(folder);
    this.#notifyLive();
  }

  /** @returns {{phase: "idle"|"queued"|"running"|"done"|"failed"|"cancelled", attempt?: number, startedAt?: number, etaMs?: number|null, error?: string, retrying?: boolean}} */
  getSummaryStatus(folder) {
    return this.#summaryByFolder.get(folder) ?? { phase: "idle" };
  }

  /** A summary asked for by hand (the viewer's button): waits its turn behind running ones; resolves with { ok, text | error }. */
  summarizeQueued(folder, templateId = null) {
    if (!this.isSummaryEnabled()) return Promise.resolve({ ok: false, error: "Summaries are not enabled." });
    this.#summaryCancelled.delete(folder);
    if (templateId) this.#summaryTemplate.set(folder, templateId);
    else this.#summaryTemplate.delete(folder);
    return new Promise((resolve) => this.#enqueueSummary(folder, 1, resolve)).finally(() => this.#summaryTemplate.delete(folder));
  }

  /** Cancel the summary of `folder`: abort the request when it is running, drop it when it is queued. No retry follows. */
  cancelSummary(folder) {
    const phase = this.getSummaryStatus(folder).phase;
    if (phase !== "queued" && phase !== "running") return false;
    this.#summaryCancelled.add(folder);
    this.#setFolderSummary(folder, { phase: "cancelled" });
    if (this.#summaryRun?.folder === folder) this.#summaryRun.controller.abort();
    else this.#summaryDropped.add(folder);
    this.#showSummaryQueue();
    return true;
  }

  #showSummaryQueue() {
    const n = this.#summaryPending - this.#summaryDropped.size;
    this.#hooks.setTrayStatus?.(n > 0 ? `Summarizing meeting${n > 1 ? ` (${n} waiting)` : ""}...` : "", "summary");
  }

  // Finished recordings still without a summary (a failure that ran out of retries, or an app restart mid-summary).
  async #sweepMissingSummaries() {
    if (!this.isSummaryEnabled() || this.#summaryPending > 0) return;
    this.#summaryPending++;
    try {
      const n = await summarizeMissing(this.getSaveDir(), this.#config.summary, {
        shouldStop: () => this.#summaryPending > 1,
        skip: (folder) => this.#summaryCancelled.has(folder),
        summarize: (folder) => this.#summarizeInBackground(folder, 1, true),
      });
      if (n) this.#notify("Meeting summaries caught up", `${n} earlier recording${n === 1 ? "" : "s"} now ${n === 1 ? "has" : "have"} a summary.md.`);
    } finally {
      this.#summaryPending--;
    }
  }

  /** @returns {Promise<{ok: boolean, text?: string, error?: string, cancelled?: boolean}>} */
  async #summarizeInBackground(folder, attempt = 1, quiet = false) {
    console.info("[Recorder] Summarizing the recording");
    const startedAt = Date.now();
    const file = this.#hooks.summaryHistoryFile;
    let size = 0;
    try {
      size = fs.statSync(path.join(folder, "meta.json")).size;
    } catch {
      // the summarizer reports a missing meta.json
    }
    const etaMs = file ? summaryHistory.estimate(summaryHistory.load(file), size) : null;
    const controller = new AbortController();
    this.#summaryRun = { folder, controller };
    this.#setFolderSummary(folder, { phase: "running", attempt, startedAt, etaMs });
    if (!quiet) this.#notify("Summarizing the meeting", "summary.md will appear next to the transcript in a minute or two.");
    const result = await this.summarize(folder, controller.signal);
    this.#summaryRun = null;
    if (controller.signal.aborted) {
      console.info("[Recorder] Summary cancelled");
      return { ok: false, cancelled: true, error: "cancelled" };
    }
    if (result.ok) {
      console.info("[Recorder] Summary saved");
      if (file) summaryHistory.record(file, { ms: Math.max(1, Date.now() - startedAt), size });
      this.#setFolderSummary(folder, { phase: "done" });
      if (!quiet) this.#notify("Meeting summary saved", "summary.md is next to the transcript.");
      this.#hooks.onSummary?.(folder);
      this.#publish(busEvents.summaryReady(folder));
    } else {
      console.warn(`[Recorder] Summary failed: ${result.error}`);
      this.#setFolderSummary(folder, { phase: "failed", attempt, error: String(result.error ?? "").slice(0, 200), retrying: false });
      this.#publish(busEvents.summaryFailed(folder, result.error));
      this.#hooks.setTrayStatus?.("Summary failed, trying again later (or retry from the recordings viewer)", "summary");
      if (!quiet) this.#notify("Meeting summary failed", "The transcript was saved. Is the summary server (Strata) running? Retry from the recording viewer.");
    }
    this.#notifyLive.flush();
    return result;
  }

  // The saved region of its monitor at native size, for ScreenshotCapturer (source "region"). Read per tick, so choosing another
  // region or monitor applies at once. Unusable settings throw a fallbackError: that tick captures the Teams window.
  async #grabSavedRegion() {
    const region = validateRegion(this.#config.screenshotRegion);
    if (!region) throw ScreenshotCapturer.fallbackError("No region chosen yet: capturing the Teams window.");
    if (!this.#hooks.grabDisplay) throw ScreenshotCapturer.fallbackError("Region screenshots are not available: capturing the Teams window.");
    let grab;
    try {
      grab = await this.#hooks.grabDisplay(region.monitor, { silent: true, strict: true });
    } catch (error) {
      if (error?.code === "NO_MONITOR") throw ScreenshotCapturer.fallbackError("The chosen monitor was not found: capturing the Teams window.");
      throw error;
    }
    const rect = regionToPixels(region, grab.image.getSize());
    if (!rect) throw ScreenshotCapturer.fallbackError("The chosen region does not fit the monitor: capturing the Teams window.");
    return grab.image.crop(rect);
  }

  #startScreenshots(intervalSec) {
    this.#screenshots?.stop();
    this.#screenshots = new ScreenshotCapturer({
      grabRegion: () => this.#grabSavedRegion(),
      onHint: (text) => {
        this.#shotHint = text;
        this.#notifyLive();
      },
      getTarget: () => {
        const target = this.#activeSender && !this.#activeSender.isDestroyed() ? this.#activeSender : null;
        return target ?? this.#hooks.getMainWebContents?.() ?? null;
      },
      getCropRect: () => this.#stageRect,
      getElapsed: () => Date.now() - this.#session.startTime,
      onShot: (jpeg, elapsed) => {
        try {
          this.#session?.addShot(jpeg, elapsed, { inline: this.#config.screenshotsInline !== false });
          this.#scheduleCheckpoint();
        } catch (error) {
          console.warn("[Recorder] Could not save a screenshot:", error.message);
        }
      },
    });
    this.#shotHint = "";
    this.#screenshots.start(intervalSec, { source: this.#shotSource() });
  }

  // Caption watchdog: a recording in a live call that gets no caption rows for recorder.captionWatchdog.minutes shows a
  // warning in the live panel and fires one notification; the next caption row clears it. The decision is
  // captionHealth() in captionWatchdog.js.
  #resetCaptionWatchdog() {
    clearInterval(this.#captionTimer);
    this.#lastCaptionAt = 0;
    this.#captionWarning = "";
    this.#rendererCaptions = null;
    this.#asrSegments = 0;
    if (watchdogMinutes(this.#config.captionWatchdog?.minutes) <= 0) return;
    this.#captionTimer = setInterval(() => this.#checkCaptions(), CAPTION_CHECK_MS);
    this.#captionTimer.unref?.();
  }

  #captionSeen() {
    this.#lastCaptionAt = Date.now();
    if (!this.#captionWarning) return;
    this.#captionWarning = "";
    console.info("[Recorder] Captions resumed");
    this.#notifyLive();
  }

  #checkCaptions() {
    if (!this.#session) return;
    const { stalled, silentMs } = captionHealth({
      recording: this.isRecording(),
      callActive: this.#tracker.state === "in-call",
      minutes: this.#config.captionWatchdog?.minutes,
      now: Date.now(),
      recordingSince: this.#session.startTime,
      callSince: this.#callSince,
      lastCaptionAt: this.#lastCaptionAt,
    });
    if (!stalled) {
      if (this.#captionWarning) {
        this.#captionWarning = "";
        this.#notifyLive();
      }
      return;
    }
    const asr = { endpoint: this.#asrEndpoint(), audio: this.#config.audio === true, segments: this.#asrSegments };
    const text = describeStall({ silentMs, renderer: this.#rendererCaptions, asr });
    const first = !this.#captionWarning;
    this.#captionWarning = text;
    this.#notifyLive();
    if (first) {
      console.warn("[Recorder] No captions while the call is live", { silentSec: Math.round(silentMs / 1000), asrSegments: this.#asrSegments });
      this.#notify("Meeting recording: no captions", text);
    }
  }

  // Debounced so a burst of caption updates costs one write, not one each.
  #scheduleCheckpoint() {
    this.#notifyLive();
    if (this.#checkpointTimer) return;
    this.#checkpointTimer = setTimeout(() => {
      this.#checkpointTimer = null;
      try {
        this.#session?.checkpoint();
      } catch (error) {
        console.warn("[Recorder] Checkpoint failed:", error.message);
      }
    }, CHECKPOINT_DELAY_MS);
  }

  #notify(title, body) {
    try {
      if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
    } catch (error) {
      console.debug("[Recorder] Notification failed:", error.message);
    }
  }

  #setState(state) {
    this.#state = state;
    if (state === "recording") this.#recStart = Date.now();
    console.info(`[Recorder] State: ${state}`);
    this.#pushRecState();
    try {
      this.#hooks.setTrayStatus?.(state === "recording" ? this.#recordingLine() : "", "recorder");
      this.#hooks.onStateChange?.(state);
    } catch (error) {
      console.error("[Recorder] State change handler failed:", error.message);
    }
  }
}

module.exports = RecorderManager;
