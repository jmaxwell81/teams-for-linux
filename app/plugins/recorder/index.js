const { globalShortcut, Notification } = require("electron");
const { createIpcScope } = require("./ipcScope");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { RecorderSession } = require("./session");
const { listForUi: listTemplatesForUi } = require("./summaryTemplates");
const hub = require("../appbus/hub");
const busEvents = require("./busEvents");
const { createBusPublisher } = require("./busPublisher");
const { CalendarLink } = require("./calendarLink");
const { BriefController } = require("./briefController");
const { summarizeFolder, catchUp, completeOnce } = require("./summarizer");
const chapters = require("./chapters");
const LlmGate = require("./llmGate");
const { buildInsertScript } = require("./composeInsert");
const { askMeetings, askErrorResult, liveDoc } = require("./askMeetings");
const CaptionMerger = require("./captionMerger");
const { VocabularyStore, suggestFromEdit } = require("./vocabulary");
const { CallTracker, describeCall, DEFAULT_GRACE_MS } = require("./callState");
const { windowRows, withShotSrc, throttle } = require("./liveSnapshot");
const ChatArchiveManager = require("./chatArchiveManager");
const { execFile } = require("node:child_process");
const { addToFinishedRecording, editInFinishedRecording, removeShotFromFinishedRecording, setOcrInFinishedRecording, addBookmarkToFinishedRecording, removeBookmarkFromFinishedRecording, addNoteToFinishedRecording, removeNoteFromFinishedRecording } = require("./snap/store");
const { cleanAuthor } = require("./notes");
const { createOcr, MISSING_HINT } = require("./ocr");
const { readRecordingScreenshots } = require("./ocrBatch");
const { describeRegion } = require("./snap/geometry");
const { normalizeEndpoint, windowHasCaptions, TranscriptionQueue } = require("./transcriber");
const SummaryQueue = require("./summaryQueue");
const ScreenshotAgent = require("./screenshotAgent");
const RetentionSweep = require("./retentionSweep");
const SearchIndexService = require("./vectorSearch");
const CaptionWatchdogRunner = require("./captionWatchdogRunner");
const { ingestChat, ChatPull } = require("./chatCapture");
const { JoinLinkMemory } = require("./joinLink");
const { isThreadId } = require("./meetingIdentity");
const { registerRecorderIpc } = require("./recorderIpc");
const { registerChatButtonIpc } = require("./chatButtonIpc");

const CHECKPOINT_DELAY_MS = 2000;
const STOP_GRACE_MS = 400;
const ASR_CHUNK_SEC = 30;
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
  #gate = new LlmGate(); // one model request at a time: summaries (priority 0), catch-up and questions (priority 1)
  #session = null;
  #senders = new Set();
  #activeSender = null;
  #stageRect = null;
  #stageView = "unknown"; // what the meeting stage shows: "gallery", "share" or "unknown" (renderer/stageView.js)
  #stageEvidence = null; // counts behind #stageView (renderer/stageView.js), for the live panel and the log
  #skippedCameraShots = 0; // timed screenshots skipped for the camera grid in this recording
  #checkpointTimer = null;
  #stopping = false;
  #paused = false; // pause(): nothing is recorded (captions, chat, audio, timed screenshots) until resume()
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
  #finished = null; // the live snapshot of the recording that just ended (the panel keeps showing it)
  #chatPull = new ChatPull();
  #consentReminder = false; // the recording in progress shows the "tell attendees" banner in the live panel
  #splitting = false; // a recording is being split on a meeting name change
  #calendar; // the calendar events Outlook II published on AppBus: calendar.event.current and calendar.agenda (calendarLink.js)
  #onBusEvent = (event) => this.#calendar.onBusEvent(event);
  #brief; // the pre-meeting brief card and what goes at the top of a recording (briefController.js)
  #briefTried = ""; // the title the running recording last looked for a brief with
  #joinLinks = new JoinLinkMemory(); // the meeting link the user opened last (in memory only)
  #callThreads = new Set(); // thread ids reported during this call, carried into the next half of a split recording
  #calendarTitle = ""; // the calendar subject chosen when this recording started
  #pendingStart = null; // { auto } a start requested while a stop was still saving
  #selfName = ""; // the signed-in user, so an unnamed call is named after the other people
  #notifyLive = throttle(() => this.#hooks.onLive?.(this.getLiveState()));
  #clickable = new Set(); // notifications with a click handler, kept alive until clicked or closed
  #publish; // hands an event to AppBus (busPublisher.js)
  #summary; // the summary queue and status (summaryQueue.js)
  #shots; // interval screenshots (screenshotAgent.js)
  #ocr; // reads the text on screenshots with tesseract (ocr.js)
  #ocrRuns = new Map(); // folder -> {controller, done, total, found}: "Read text from screenshots" runs of finished recordings
  #retention; // prune plan and sweep (retentionSweep.js)
  #search = null; // the semantic search index and its background sync (vectorSearch.js); null when the host gave no data folder
  #watchdog; // caption watchdog (captionWatchdogRunner.js)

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
   * @param {string} [hooks.agendaFile] - file that keeps the last calendar.agenda across restarts (the app's own data folder)
   * @param {string} [hooks.searchIndexDir] - folder for the recordings search index file (the app's own data folder, never a recording folder)
   * @param {(live: object) => void} [hooks.onLive] - the transcript or state changed (at most once a second; see getLiveState)
   */
  constructor(config, hooks = {}) {
    this.#config = config?.recorder ?? {};
    this.#hooks = hooks;
    this.#calendar = new CalendarLink({ agendaFile: hooks.agendaFile });
    this.#archive = new ChatArchiveManager({
      config: this.#config,
      getSaveDir: () => this.getSaveDir(),
      getTarget: () => this.#hooks.getMainWebContents?.() ?? null,
      hooks: {
        setStatus: (text) => this.#hooks.setTrayStatus?.(text, "archive"),
        notify: (title, body) => this.#notify(title, body),
        onFinished: (dir) => {
          this.#hooks.onFinished?.(dir);
          this.#search?.trigger();
        },
        onChange: () => this.#hooks.onStateChange?.(this.#state),
        onState: (state) => this.#pushChatSaveState(state),
      },
    });
    const graceSec = Number(this.#config.endGraceSec);
    this.#tracker = new CallTracker({
      graceMs: Number.isFinite(graceSec) && graceSec >= 0 ? graceSec * 1000 : DEFAULT_GRACE_MS,
      onEvent: (event) => this.#onCallEvent(event),
    });
    this.#publish = createBusPublisher(this.#config);
    this.#brief = new BriefController({
      getConfig: () => this.#config.brief,
      getSaveDir: () => this.getSaveDir(),
      calendar: this.#calendar,
      isRecording: () => this.isRecording(),
      isInCall: () => this.isInCall(),
      notify: (title, body) => this.#notify(title, body),
      onChange: () => this.#notifyLive.flush(),
      // The optional model pass waits its turn behind a summary (priority 0) and is only used with a summary model set up.
      getComplete: () => (this.isSummaryEnabled() ? (prompt) => completeOnce(prompt, this.#config.summary, { timeoutMs: 60000, fetchFn: this.#gate.wrapFetch(fetch, 0) }) : null),
    });
    if (hooks.searchIndexDir) {
      this.#search = new SearchIndexService({
        getConfig: () => this.#config.search,
        getSaveDir: () => this.getSaveDir(),
        dir: hooks.searchIndexDir,
        isLive: (dir) => this.#session?.dir === dir,
        log: { warn: (msg, data) => console.warn(msg, data) },
      });
    }
    this.#summary = new SummaryQueue({
      isEnabled: () => this.isSummaryEnabled(),
      getSummaryConfig: () => this.#config.summary,
      getSaveDir: () => this.getSaveDir(),
      // A saved summary changes what the search index holds for that recording.
      hooks: {
        ...this.#hooks,
        onSummary: (folder) => {
          this.#hooks.onSummary?.(folder);
          this.#search?.trigger();
        },
      },
      notify: (title, body) => this.#notify(title, body),
      publish: this.#publish,
      notifyLive: this.#notifyLive,
      summarize: (folder, signal) => this.summarize(folder, signal),
    });
    this.#ocr = createOcr({ execFile, config: this.#config, log: console });
    this.#shots = new ScreenshotAgent({
      config: this.#config,
      onShotSaved: (session, file) => this.#readShot(session, file),
      hooks: this.#hooks,
      getActiveSender: () => this.#activeSender,
      getStageRect: () => this.#stageRect,
      shouldSkip: () => this.#skippingCameraGrid(),
      getStageView: () => this.#stageView,
      onSkipped: () => {
        this.#skippedCameraShots++;
        this.#session?.countSkippedCameraShot();
        this.#notifyLive();
      },
      getSession: () => this.#session,
      scheduleCheckpoint: () => this.#scheduleCheckpoint(),
      notifyLive: this.#notifyLive,
    });
    this.#retention = new RetentionSweep({
      config: this.#config,
      getSaveDir: () => this.getSaveDir(),
      isBusy: (dir, meta) => this.#isBusy(dir, meta),
      isActive: () => this.isEnabled() && !this.isRecording(),
      notify: (title, body) => this.#notify(title, body),
      onPruned: () => this.#search?.trigger(),
    });
    this.#watchdog = new CaptionWatchdogRunner({
      config: this.#config,
      getSession: () => this.#session,
      isRecording: () => this.isRecording(),
      isCallActive: () => this.#tracker.state === "in-call",
      getAsr: () => ({ endpoint: this.#asrEndpoint(), audio: this.#config.audio === true }),
      notify: (title, body) => this.#notify(title, body),
      notifyLive: this.#notifyLive,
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
  async summarize(folder, signal) {
    const result = await this.#summarizeText(folder, signal);
    // Chapters follow a finished summary (recorder.chapters.auto, default on); a failure here never touches the summary result.
    if (result.ok && this.#config.chapters?.auto !== false) await this.generateChapters(folder, { signal });
    return result;
  }

  /**
   * Split a saved recording into titled chapters with the summary model (chapters.js). The user's edited chapters are kept unless
   * `force`. Resolves { ok, chapters } or { ok: false, error } and never throws; sends nothing when summaries are off.
   */
  async generateChapters(folder, { force = false, signal, priority = 0 } = {}) {
    if (!this.isSummaryEnabled()) return { ok: false, error: "No summary model is set up. Turn on the summary (recorder.summary.enabled) first." };
    const res = await chapters.generateChapters(folder, {
      force,
      signal,
      complete: (prompt, sig) => completeOnce(prompt, this.#config.summary, { timeoutMs: 120000, signal: sig, fetchFn: this.#gate.wrapFetch(fetch, priority) }),
    });
    if (res.ok && !res.kept) this.#search?.trigger();
    return res;
  }

  #summarizeText(folder, signal) {
    return summarizeFolder(folder, this.#config.summary, {
      signal,
      fetchFn: this.#gate.wrapFetch(fetch, 0),
      vocabulary: this.isVocabularyEnabled() ? this.#vocabulary().promptNote() : "",
      templateId: this.#summary.templateId(folder),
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
  /** recorder.catchUpSeconds: the default span of "Catch me up" (10-120, default 30). */
  catchUpSeconds() {
    return Math.max(10, Math.min(120, Math.round(Number(this.#config.catchUpSeconds)) || 30));
  }

  async catchUp(seconds) {
    const span = Math.max(10, Math.min(120, Math.round(Number(seconds)) || this.catchUpSeconds()));
    if (!this.#session) return { ok: false, error: "Not recording." };
    try {
      const from = Date.now() - this.#session.startTime - span * 1000;
      const rows = this.#session.merged().filter((e) => e.source !== "chat" && Number(e.timestamp) >= from);
      return { ok: true, text: await catchUp(rows, this.#config.summary, span, { fetchFn: this.#gate.wrapFetch(fetch, 1) }), seconds: span };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** A fetch that waits its turn at the model (priority 1: questions go before background summaries). */
  llmFetch(priority = 1, onQueued) {
    return this.#gate.wrapFetch(fetch, priority, onQueued);
  }

  /**
   * "Ask": answer `question` from this meeting and/or the saved recordings with the summary model. While recording, this meeting
   * is a copy of the rows in memory (captions, chat, notes, screenshot text); once stopped it is the saved folder. scope "this"
   * is that meeting only, "all" every recording. Never throws; sends nothing when summaries are off.
   * @returns {Promise<object>} { ok, answer, sources, live } or { ok: false, error }
   */
  async ask(question, scope, { signal, onQueued } = {}) {
    const c = this.#config;
    if (c.ask?.enabled === false) return { ok: false, error: "Ask is switched off (recorder.ask.enabled)." };
    if (!this.isSummaryEnabled()) return { ok: false, error: "No summary model is set up. Turn on the summary (recorder.summary.enabled) first; the question is not sent anywhere until then." };
    const s = this.#session;
    const folder = s ? s.dir : this.#lastFolder;
    if (scope === "this" && !folder) return { ok: false, error: "There is no meeting to ask about yet." };
    try {
      const extraDocs = s ? [liveDoc({ dir: s.dir, title: s.title, startTime: s.startTime, notes: s.notes }, s.merged())] : [];
      const res = await askMeetings(question, {
        saveDir: this.getSaveDir(),
        extraDocs,
        scopeDir: scope === "this" ? folder : null,
        maxChunks: Math.min(8, Math.round(Number(c.ask?.maxChunks)) || 8),
        budget: 8000,
        signal,
        semantic: scope === "this" && s ? null : (q, o) => this.semanticSearch(q, o), // the running meeting is not in the index
        complete: (prompt, sig) => completeOnce(prompt, c.summary, { timeoutMs: 60000, signal: sig, fetchFn: this.#gate.wrapFetch(fetch, 1, onQueued) }),
      });
      return { ...res, live: Boolean(s) };
    } catch (error) {
      console.warn("[Recorder] Live ask failed", { code: error.code, name: error.name });
      return askErrorResult(error, signal?.aborted === true);
    }
  }

  // Put the pre-meeting brief at the top of the running recording: the card's text, or one built from the recording's title and the
  // calendar event. Tried again when the title changes (Teams names the meeting after the recording starts); never throws.
  #ensureBrief() {
    const s = this.#session;
    if (!s) return;
    const event = this.#attachCalendar();
    const tried = `${s.title}|${event?.key ?? ""}|${s.threads.length > 0}`;
    if (s.brief || this.#briefTried === tried) return;
    this.#briefTried = tried;
    try {
      const markdown = this.#brief.forRecording({ title: s.title, startedAt: s.startTime, exclude: s.dir ?? "", event, threads: s.threads });
      if (markdown) s.setBrief(markdown);
    } catch (error) {
      console.warn("[Recorder] Pre-meeting brief failed", { code: error?.code });
    }
  }

  // Tie the running recording to its calendar event (saved as meta.calendar): the event whose window holds the start, the closest
  // start winning, or the one whose join link has the meeting chat thread the recording reported. Looked at again as threads
  // arrive; an event that left the agenda never removes what was attached. Returns the event or null.
  #attachCalendar() {
    const s = this.#session;
    if (!s) return null;
    try {
      const event = this.#calendar.identify(s.startTime, s.threads);
      if (event && s.calendar?.key !== event.key) s.setCalendar(event);
      this.#applyJoinLink();
      return event ?? null;
    } catch (error) {
      console.warn("[Recorder] Could not attach the calendar event", { code: error?.code });
      return null;
    }
  }

  /** A meeting chat thread id the Teams page reported (target-status or chat). Returns whether the recording learnt something new. */
  noteThread(id) {
    if (!isThreadId(id)) return false;
    this.#callThreads.add(id);
    const s = this.#session;
    if (!this.isRecording() || !s?.noteThread(id)) return false;
    this.#ensureBrief(); // the thread may now match an earlier recording or a calendar event
    this.#scheduleCheckpoint();
    return true;
  }

  /** The user opened a Teams meeting link (app event meeting-link-opened). A recording that starts within 15 minutes takes its thread id. */
  noteMeetingLink(url) {
    if (!this.#joinLinks.note(url)) return false;
    if (this.isRecording()) {
      this.#applyJoinLink();
      this.#ensureBrief();
      this.#scheduleCheckpoint();
    }
    return true;
  }

  // The recently opened join link gives the running recording its thread id and, when the calendar identity has none, its join link.
  #applyJoinLink() {
    const s = this.#session;
    const link = this.#joinLinks.recent();
    if (!s || !link) return;
    s.setCalendarJoinUrl(link.url);
    this.#callThreads.add(link.threadId);
    s.noteThread(link.threadId);
  }

  /** The user closed the brief card (the x): it stays closed for this meeting. */
  dismissBrief() {
    return this.#brief.dismiss();
  }

  /** True while the brief card waits for its meeting to start. */
  hasBriefCard() {
    return this.#brief.view()?.state === "card";
  }

  /**
   * Type `text` into the compose box of the chat open in a Teams window (main world, real editor input). Never sends.
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async insertIntoCompose(text) {
    const targets = [...this.#senders].filter((s) => !s.isDestroyed());
    if (targets.length === 0) return { ok: false, error: "No Teams window is open. Copy the text instead." };
    const script = buildInsertScript(text);
    for (const t of targets) {
      try {
        const res = await t.executeJavaScript(script);
        if (res?.ok === true) return { ok: true };
      } catch {
        // try the next window
      }
    }
    return { ok: false, error: "No chat compose box is open in Teams. Open a chat, or copy the text instead." };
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
    registerChatButtonIpc(this.#ipc, {
      hooks: this.#hooks,
      archive: this.#archive,
      isEnabled: () => this.isEnabled(),
      pushConfig: (target) => this.#pushChatButtonConfig(target),
      pushRecState: (target) => this.#pushRecState(target),
      pushSaveState: (state) => this.#pushChatSaveState(state),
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
      screenshotSource: this.#shots.source(),
      screenshotsInline: c.screenshotsInline !== false,
      screenshotDeleteOneClick: c.screenshotDeleteOneClick !== false,
      screenshotsSkipCameras: c.screenshotsSkipCameras === true,
      skippedCameraShots: this.#skippedCameraShots,
      cameraGridSkipping: this.#skippingCameraGrid(),
      stageView: this.#stageView,
      stageEvidence: this.#stageEvidence,
      ocr: this.#ocr.enabled(),
      ocrHint: this.#ocrHint(),
      screenshotRegionText: describeRegion(c.screenshotRegion),
      screenshotHint: c.screenshots === true && this.#shots.source() === "region" ? this.#shots.hint : "",
      audio: c.audio === true,
      captureMeetingChat: c.captureMeetingChat !== false,
      autoStartOnMeeting: c.autoStartOnMeeting === true,
    };
    const s = this.#session;
    options.catchUpSeconds = this.catchUpSeconds();
    options.noteAuthor = this.noteAuthor();
    options.inCall = this.isInCall();
    options.captionWarning = this.isRecording() ? this.#watchdog.warning : "";
    options.summary = this.getSummaryStatus(s ? s.dir : this.#lastFolder);
    options.consentReminder = Boolean(s) && this.#consentReminder;
    options.paused = Boolean(s) && this.#paused;
    options.brief = this.#brief.view();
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

  /** Hand an event (busEvents.js) to AppBus; a no-op when AppBus is off. */
  publishEvent(msg) {
    this.#publish(msg);
  }

  /** A quiet desktop notification (the capture tool's confirmation and errors). */
  notify(title, body, onClick) {
    this.#notify(title, body, onClick);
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
        this.#readShot(s, entry.images[0].file);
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

  /** One line for the live panel when text reading is on but tesseract is missing; "" otherwise. The probe runs once and refreshes the panel when it answers. */
  #ocrHint() {
    if (!this.#ocr.enabled()) return "";
    const known = this.#ocr.known();
    if (known === null) this.#ocr.available().then(() => this.#notifyLive());
    return known === false ? MISSING_HINT : "";
  }

  /**
   * Read the text of a screenshot just saved in `session` (recorder.ocr.enabled): queued behind any other, at low priority. When the
   * text arrives it goes on the row and is checkpointed; if the recording has ended meanwhile it is written into the saved folder.
   */
  #readShot(session, file) {
    if (!this.#ocr.enabled() || !session?.dir) return;
    const dir = session.dir;
    this.#ocr.recognize(path.join(dir, file)).then(
      ({ text }) => {
        const max = this.#ocr.maxChars();
        if (session === this.#session) {
          if (session.setShotOcr(file, text, max)) this.#scheduleCheckpoint();
        } else {
          setOcrInFinishedRecording({ folder: session.dir ?? dir, saveDir: this.getSaveDir(), results: [{ file, text }], maxChars: max });
        }
      },
      () => {}, // already logged by ocr.js (an error code only); the screenshot simply has no text
    );
  }

  /**
   * "Read text from screenshots" for a finished recording: reads every screenshot that has no text yet, one at a time, and saves as it goes.
   * Progress goes to `onProgress` ({phase, done, total, found}); the result of the whole run to the returned promise.
   * @returns {Promise<{ok: boolean, error?: string, read?: number, found?: number, failed?: number, cancelled?: boolean, total?: number}>}
   */
  async readTextFromScreenshots(folder, onProgress = () => {}) {
    if (this.#session?.dir === folder) return { ok: false, error: "Wait until the recording has ended." };
    if (this.#ocrRuns.has(folder)) return { ok: false, error: "Already reading this recording." };
    if (!(await this.#ocr.available())) return { ok: false, error: MISSING_HINT };
    const run = { controller: new AbortController(), done: 0, total: 0, found: 0 };
    this.#ocrRuns.set(folder, run);
    try {
      const result = await readRecordingScreenshots({
        folder,
        saveDir: this.getSaveDir(),
        ocr: this.#ocr,
        signal: run.controller.signal,
        onProgress: (p) => {
          Object.assign(run, p);
          onProgress({ phase: "running", ...p });
        },
      });
      return result;
    } finally {
      this.#ocrRuns.delete(folder);
    }
  }

  /** Stop the "Read text from screenshots" run of `folder`; what was read so far is kept. */
  cancelReadText(folder) {
    const run = this.#ocrRuns.get(folder);
    run?.controller.abort();
    return Boolean(run);
  }

  // recorder.screenshotsSkipCameras and the stage shows the people grid: the next timed screenshot is not taken.
  #skippingCameraGrid() {
    return ScreenshotAgent.skipsCameraGrid({ option: this.#config.screenshotsSkipCameras, recording: this.isRecording(), stageView: this.#stageView });
  }

  /** A manual screenshot starts (true) or ends (false): the timed ones wait, so the panel stepping aside is not recorded. */
  holdShots(on) {
    this.#shots.hold(on === true);
  }

  /**
   * Delete one screenshot row (and its image file) from the running recording, or from a finished one (`folder`, else the one
   * just saved). The panel offers it only on screenshot rows; nothing else can be deleted this way.
   * @returns {{ok: true, recording: boolean} | {ok: false, error: string}}
   */
  deleteShot(uid, { folder = null } = {}) {
    const s = this.#session;
    try {
      if (s && (!folder || folder === s.dir)) {
        const done = s.removeShot(uid);
        if (!done.ok) return done;
        s.checkpoint();
        this.#notifyLive.flush();
        return { ok: true, recording: true };
      }
      const target = folder ?? this.#lastFolder;
      if (!target) return { ok: false, error: "No recording to change." };
      const done = removeShotFromFinishedRecording({ folder: target, saveDir: this.getSaveDir(), uid });
      if (!done.ok) return done;
      if (target === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      return { ok: true, recording: false };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /**
   * Drop a bookmark with an optional label: into the running recording at the time elapsed so far, or (with `folder`, the one open in
   * the viewer, and `timestamp` ms into it) into a finished recording. Nothing is added when no recording is running and no folder is given.
   * @returns {{ok: true, recording: boolean, entry: object} | {ok: false, error: string}}
   */
  addBookmark({ label = "", folder = null, timestamp } = {}) {
    const s = this.#session;
    try {
      if (s && (!folder || folder === s.dir)) {
        const entry = s.addBookmark({ label, ...(Number.isFinite(timestamp) ? { timestamp } : {}) });
        s.checkpoint();
        this.#notifyLive.flush();
        return { ok: true, recording: true, entry };
      }
      if (!folder) return { ok: false, error: "No recording is running." };
      const done = addBookmarkToFinishedRecording({ folder, saveDir: this.getSaveDir(), label, timestamp });
      if (!done.ok) return done;
      if (folder === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      return { ok: true, recording: false, entry: done.entry };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** Delete one bookmark (by uid) from the running recording, or from a finished one (`folder`, else the one just saved). */
  deleteBookmark(uid, { folder = null } = {}) {
    const s = this.#session;
    try {
      if (s && (!folder || folder === s.dir)) {
        const done = s.removeBookmark(uid);
        if (!done.ok) return done;
        s.checkpoint();
        this.#notifyLive.flush();
        return { ok: true, recording: true };
      }
      const target = folder ?? this.#lastFolder;
      if (!target) return { ok: false, error: "No recording to change." };
      const done = removeBookmarkFromFinishedRecording({ folder: target, saveDir: this.getSaveDir(), uid });
      if (!done.ok) return done;
      if (target === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      return { ok: true, recording: false };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /**
   * Add a note (Markdown text the user typed) to the running recording, now or at `timestamp` ms into it, or (with `folder`, the
   * one open in the viewer) to a finished recording at `timestamp`. The text, the author label and the time are checked again
   * here (notes.js); a time later than what is recorded so far is refused. Nothing is added when no recording is running and no folder is given.
   * @returns {{ok: true, recording: boolean, entry: object} | {ok: false, error: string}}
   */
  addNote({ text, author, folder = null, timestamp } = {}) {
    const s = this.#session;
    const by = author ?? this.noteAuthor();
    try {
      if (s && (!folder || folder === s.dir)) {
        const done = s.addNote({ text, author: by, ...(Number.isFinite(timestamp) ? { timestamp } : {}) });
        if (!done.ok) return done;
        s.checkpoint();
        this.#notifyLive.flush();
        return { ok: true, recording: true, entry: done.entry };
      }
      if (!folder) return { ok: false, error: "No recording is running." };
      const done = addNoteToFinishedRecording({ folder, saveDir: this.getSaveDir(), text, author: by, timestamp: Number.isFinite(timestamp) ? timestamp : 0 });
      if (!done.ok) return done;
      if (folder === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      return { ok: true, recording: false, entry: done.entry };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** Delete one note (by uid) from the running recording, or from a finished one (`folder`, else the one just saved). */
  deleteNote(uid, { folder = null } = {}) {
    const s = this.#session;
    try {
      if (s && (!folder || folder === s.dir)) {
        const done = s.removeNote(uid);
        if (!done.ok) return done;
        s.checkpoint();
        this.#notifyLive.flush();
        return { ok: true, recording: true };
      }
      const target = folder ?? this.#lastFolder;
      if (!target) return { ok: false, error: "No recording to change." };
      const done = removeNoteFromFinishedRecording({ folder: target, saveDir: this.getSaveDir(), uid });
      if (!done.ok) return done;
      if (target === this.#lastFolder && this.#finished) {
        this.#finished = { ...this.#finished, rows: windowRows(done.transcript) };
        this.#notifyLive.flush();
      }
      return { ok: true, recording: false };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** recorder.notes.author: the label on notes typed into a transcript (default "Note"). */
  noteAuthor() {
    return cleanAuthor(this.#config.notes?.author);
  }

  // ── Retention (recorder.retention.*, see retentionSweep.js) ───────────────
  // The recording in progress, and one whose summary is queued, running or still to come, are never pruned.
  #isBusy(dir, meta) {
    if (this.#session?.dir === dir) return true;
    const phase = this.getSummaryStatus(dir).phase;
    if (phase === "queued" || phase === "running") return true;
    return this.isSummaryEnabled() && !meta.summary && !this.#summary.isCancelled(dir);
  }

  /** What a prune would remove right now (nothing when recorder.retention.days is 0). */
  getRetentionPlan() {
    return this.#retention.getPlan();
  }

  /** Delete what getRetentionPlan lists, selected afresh now. */
  pruneNow() {
    return this.#retention.pruneNow();
  }

  /** The search index service (vectorSearch.js) for the viewer, or null. */
  get searchIndex() {
    return this.#search;
  }

  /**
   * Passages across every recording that match `query` by meaning (or, in local mode, by fuzzy wording), best first. For the viewer and for
   * other code such as the MCP tools. Resolves { ok: true, hits: [{rec, title, kind, row, startMs, ts, text, score}] } or
   * { ok: false, reason: "off" | "not-ready" | "error" }; the caller then falls back to plain text search. Nothing is published on AppBus.
   *
   * @param {string} query
   * @param {{k?: number, kinds?: string[], rec?: string, since?: number, until?: number}} [opts]
   */
  async semanticSearch(query, opts = {}) {
    return this.#search ? this.#search.semanticSearch(query, opts) : { ok: false, reason: "off" };
  }

  /** Calendar events that have not ended (agenda and current event), in start order, for the MCP tools. */
  agendaEvents(now = Date.now()) {
    return this.#calendar.ahead(now);
  }

  /** One calendar event by its key, or null. */
  agendaEvent(key) {
    return this.#calendar.byKey(key);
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

  // Screenshots, their source, interval and audio take effect in the recording that is running, not at the next one.
  // Audio needs the page to have loaded with recorder.audio on (the page only taps media then).
  #applyLiveOptions() {
    if (this.#paused) return; // resume() applies the options again
    const shots = this.#config.screenshots === true;
    const interval = Math.max(1, Number(this.#config.screenshotIntervalSec) || 5);
    if (!shots) {
      this.#shots.stop();
    } else if (!this.#shots.active || interval !== this.#applied.interval || this.#shots.source() !== this.#applied.source) {
      this.#shots.start(interval);
    }
    const audio = this.#config.audio === true;
    if (audio !== this.#applied.audio) {
      this.#broadcast({ action: "audio", audio, startTime: this.#session.startTime, asrChunkSec: this.#asrChunkSec() });
      if (audio && !this.#asrQueue) this.#asrQueue = this.#createAsrQueue();
    }
    this.#applied = { screenshots: shots, interval, audio, source: this.#shots.source() };
  }

  /** Switch everything off: stop a running recording (it is saved), then drop the IPC listeners, the shortcut and every timer. */
  async dispose() {
    this.#pushChatButtonConfig(); // the in-page Save chat button greys itself out while the recorder is off
    if (this.isRecording() && !this.#stopping) await this.stop();
    if (this.#archive.isRunning()) this.#archive.cancel();
    this.#archive.dispose();
    this.#ipc.dispose();
    hub.off("event", this.#onBusEvent);
    this.#brief.stop();
    if (this.#shortcut) globalShortcut.unregister(this.#shortcut);
    this.#shortcut = null;
    clearInterval(this.#callTimer);
    this.#summary.dispose();
    this.#retention.dispose();
    this.#search?.dispose();
    this.#callTimer = null;
    clearTimeout(this.#checkpointTimer);
    this.#checkpointTimer = null;
    this.#shots.stop();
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
    this.#brief.start();
    this.#registerIpc();
    this.#archive.registerIpc();
    // The grace period runs on this clock; signals alone would never tick it over.
    this.#callTimer = setInterval(() => {
      this.#tracker.tick();
      this.#refreshCallStatus();
    }, 1000);
    this.#callTimer.unref?.();
    // Summaries missed because the model server was down or busy when a recording ended.
    if (this.isSummaryEnabled()) this.#summary.startSweeps();
    this.#retention.start();
    this.#search?.start();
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

  // The channels are in recorderIpc.js; it gets what it needs from here as functions.
  #registerIpc() {
    registerRecorderIpc(this.#ipc, {
      config: this.#config,
      hooks: this.#hooks,
      tracker: this.#tracker,
      isRecording: () => this.isRecording(),
      isPaused: () => this.#paused,
      getSession: () => this.#session,
      getMerger: () => this.#merger,
      getAsrQueue: () => this.#asrQueue,
      isSplitting: () => this.#splitting,
      getCalendarTitle: () => this.#calendarTitle,
      trackSender: (sender) => this.#trackSender(sender),
      sendStart: (sender, resume) => this.#sendStart(sender, resume),
      setActiveSender: (sender) => (this.#activeSender = sender),
      captionSeen: () => this.#watchdog.seen(),
      setRendererCaptions: (status) => this.#watchdog.setRendererStatus(status),
      ingestChat: (m, threadId, pulled) => this.#ingestChat(m, threadId, pulled),
      pullReply: (result) => this.#chatPull.reply(result),
      notesReply: (result, sender) => this.#notesReplies?.(result, sender),
      setTargetStatus: (text) => (this.#targetStatus = text),
      noteThread: (id) => this.noteThread(id),
      refreshCallStatus: () => this.#refreshCallStatus(),
      splitOnNameChange: (name) => this.#splitOnNameChange(name),
      setSelfName: (name) => (this.#selfName = name),
      setStageRect: (rect) => (this.#stageRect = rect),
      setStageEvidence: (evidence) => {
        if (JSON.stringify(evidence) === JSON.stringify(this.#stageEvidence)) return;
        this.#stageEvidence = evidence;
        this.#notifyLive();
      },
      setStageView: (view) => {
        if (view === this.#stageView) return;
        this.#stageView = view;
        const e = this.#stageEvidence;
        console.info(`[Recorder] Stage view: ${view}${e ? ` (tiles ${e.tiles}, videos ${e.videos}, grid ${e.gridTiles})` : ""}`);
        this.#notifyLive();
      },
      scheduleCheckpoint: () => this.#scheduleCheckpoint(),
    });
  }

  #ingestChat(m, threadId, pulled = false) {
    ingestChat(m, threadId, pulled, { session: this.#session, merger: this.#merger, chatIndex: this.#chatIndex, scheduleCheckpoint: () => this.#scheduleCheckpoint() });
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
    if (event === "started" || event === "resumed") this.#watchdog.callLive();
    if (event === "started" && this.#config.autoStartOnMeeting === true && !this.isRecording()) {
      this.start({ auto: true });
    } else if (event === "ended" && this.isRecording()) {
      this.stop();
    }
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
    return this.#chatPull.run({
      targets: targets.length,
      scheduleCheckpoint: () => this.#scheduleCheckpoint(),
      ask: () => this.#broadcast({ action: "pull-chat", sinceMs: this.#session.startTime }),
    });
  }

  #notesReplies = null;
  #notesPull = null; // the pull in flight: a second click gets the same answer instead of replacing its reply slot

  /**
   * On demand: every Teams window looks for an open Notes tab (the Loop notes of a meeting or chat) and sends its text; the
   * longest reply is kept as notes.md in the recording's folder.
   * @returns {Promise<{ok: boolean, error?: string, chars?: number}>}
   */
  pullNotes() {
    const targets = [...this.#senders].filter((s) => !s.isDestroyed());
    if (!this.isRecording() || !this.#session) return Promise.resolve({ ok: false, error: "Start a recording first." });
    if (targets.length === 0) return Promise.resolve({ ok: false, error: "No Teams window to read." });
    if (this.#notesPull) return this.#notesPull;
    this.#notesPull = new Promise((resolve) => {
      const waiting = new Set(targets);
      let best = "";
      let timer = null;
      const gone = []; // [window, its destroyed handler], removed when the pull ends so nothing piles up on the window
      const finish = (result) => {
        clearTimeout(timer);
        for (const [t, fn] of gone) t.removeListener?.("destroyed", fn);
        this.#notesReplies = null;
        this.#notesPull = null;
        resolve(result);
      };
      let over = false;
      const settle = () => {
        if (over) return;
        over = true;
        if (!best) return finish({ ok: false, error: "Timed out reading the notes." });
        this.#session?.setNotes(best); // a window that answered counts even when another one did not
        this.#scheduleCheckpoint();
        finish({ ok: true, chars: best.length });
      };
      timer = setTimeout(settle, 15000);
      for (const t of targets) {
        const fn = () => {
          // a window that closed will not answer: do not wait the full time for it
          if (waiting.delete(t) && waiting.size === 0) settle();
        };
        gone.push([t, fn]);
        t.once("destroyed", fn);
      }
      this.#notesReplies = (r, sender) => {
        if (!waiting.delete(sender)) return; // only a window that was asked, and once
        const text = typeof r?.text === "string" ? r.text.trim() : "";
        if (text.length > best.length) best = text;
        if (waiting.size > 0) return;
        if (!best) return finish({ ok: false, error: "Open the Notes tab of the meeting first." });
        settle();
      };
      this.#broadcast({ action: "pull-notes" });
    });
    return this.#notesPull;
  }

  start({ auto = false, continued = false } = {}) {
    if (this.#stopping) return this.#queueStart(auto);
    if (!this.isEnabled() || this.isRecording()) return false;
    this.#paused = false;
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
    this.#stageView = "unknown";
    this.#stageEvidence = null;
    this.#skippedCameraShots = 0;
    this.#finished = null;
    this.#calendarTitle = this.#calendar.titleFor(this.#session.startTime, "") ?? "";
    if (this.#calendarTitle) this.#session.setTitle(this.#calendarTitle);
    this.#applied = { screenshots: this.#config.screenshots === true, interval, audio: this.#config.audio === true, source: this.#shots.source() };
    this.#briefTried = "";
    if (!continued) this.#callThreads.clear();
    for (const id of this.#callThreads) this.#session.noteThread(id);
    this.#applyJoinLink();
    this.#ensureBrief();
    this.#merger = new CaptionMerger();
    this.#chatIndex.clear();
    this.#callEvents = [];
    this.#asrQueue = this.#createAsrQueue();
    this.#watchdog.reset();
    this.#setState("recording");
    this.#notifyLive.flush();
    for (const sender of this.#senders) this.#sendStart(sender, false);
    if (this.#config.screenshots === true) this.#shots.start(interval);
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

  isPaused() {
    return this.isRecording() && this.#paused;
  }

  /** Pause the recording in progress: no captions, chat, audio or timed screenshots until resume() (by-hand shots still work). */
  pause() {
    if (!this.isRecording() || this.#paused || this.#stopping) return false;
    this.#paused = true;
    this.#shots.stop();
    this.#watchdog.stop();
    if (this.#applied.audio) this.#broadcast({ action: "audio", audio: false });
    this.#callEvents.push({ at: new Date().toISOString(), event: "recording-paused" });
    this.#session.checkpoint();
    this.#hooks.setTrayStatus?.("Recording paused", "recorder");
    this.#notifyLive.flush();
    return true;
  }

  resume() {
    if (!this.isRecording() || !this.#paused) return false;
    this.#paused = false;
    this.#callEvents.push({ at: new Date().toISOString(), event: "recording-resumed" });
    this.#watchdog.reset();
    this.#applied = { ...this.#applied, audio: false }; // so #applyLiveOptions starts the audio again when it is on
    this.#applyLiveOptions();
    this.#hooks.setTrayStatus?.(this.#recordingLine(), "recorder");
    this.#notifyLive.flush();
    return true;
  }

  /**
   * Throw away everything recorded so far (transcript, audio, screenshots, notes: the folder is deleted) and start again from now, for
   * a meeting whose first minutes were small talk. The title carries over; the panel and the renderers see a fresh recording.
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async clearAndRestart() {
    if (!this.isRecording() || this.#stopping || this.#splitting) return { ok: false, error: "Nothing is being recorded." };
    this.#stopping = true;
    try {
      this.#watchdog.stop();
      this.#shots.stop();
      this.#broadcast({ action: "stop" });
      await new Promise((resolve) => setTimeout(resolve, STOP_GRACE_MS)); // late captions from the renderers are dropped with the rest
      if (this.#asrQueue) {
        await Promise.race([this.#asrQueue.idle(), new Promise((r) => setTimeout(r, ASR_DRAIN_TIMEOUT_MS))]);
        this.#asrQueue = null;
      }
      clearTimeout(this.#checkpointTimer);
      this.#checkpointTimer = null;
      const old = this.#session;
      const title = old.title;
      const rel = old.dir ? path.relative(this.getSaveDir(), old.dir) : "";
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) fs.rmSync(old.dir, { recursive: true, force: true });
      this.#session = null;
      this.#stopping = false;
      this.#setState("idle");
      const restarted = this.start({ auto: false, continued: true });
      if (restarted && title && !this.#calendarTitle) this.#session.setTitle(title);
      if (restarted) this.#scheduleCheckpoint();
      this.#search?.trigger();
      return restarted ? { ok: true } : { ok: false, error: "Could not start the new recording." };
    } finally {
      this.#stopping = false;
    }
  }

  async stop() {
    if (!this.isRecording() || this.#stopping) return false;
    this.#stopping = true;
    this.#watchdog.stop();
    this.#shots.stop();
    this.#stageView = "unknown";
    this.#stageEvidence = null;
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
      this.#ensureBrief(); // a title that came late may now match earlier recordings
      folder = this.#session.finalize({ selfName: this.#selfName });
    } catch (error) {
      console.error("[Recorder] Could not write the recording", { code: error.code });
    }
    const ended = this.#session;
    this.#brief.recordingEnded();
    this.#finished = { title: ended.title, startTime: ended.startTime, elapsed: Date.now() - ended.startTime, rows: windowRows(ended.merged()) };
    this.#session = null;
    this.#paused = false;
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
      if (this.isSummaryEnabled()) this.#summary.enqueue(folder);
      this.#search?.trigger();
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
        this.#watchdog.addAsrSegments(entries.length);
        this.#scheduleCheckpoint();
      },
    });
  }

  /** @returns {{phase: "idle"|"queued"|"running"|"done"|"failed"|"cancelled", attempt?: number, startedAt?: number, etaMs?: number|null, error?: string, retrying?: boolean}} */
  getSummaryStatus(folder) {
    return this.#summary.getStatus(folder);
  }

  /** A summary asked for by hand (the viewer's button): waits its turn behind running ones; resolves with { ok, text | error }. */
  summarizeQueued(folder, templateId = null) {
    return this.#summary.summarizeQueued(folder, templateId);
  }

  /** Cancel the summary of `folder`: abort the request when it is running, drop it when it is queued. No retry follows. */
  cancelSummary(folder) {
    return this.#summary.cancel(folder);
  }

  // Debounced so a burst of caption updates costs one write, not one each.
  #scheduleCheckpoint() {
    this.#notifyLive();
    if (this.#checkpointTimer) return;
    this.#checkpointTimer = setTimeout(() => {
      this.#checkpointTimer = null;
      try {
        this.#ensureBrief();
        this.#session?.checkpoint();
      } catch (error) {
        console.warn("[Recorder] Checkpoint failed", { code: error.code });
      }
    }, CHECKPOINT_DELAY_MS);
  }

  #notify(title, body, onClick) {
    try {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body, silent: true });
      if (typeof onClick === "function") {
        // Keep a reference until it is clicked or closed, or the notification can be collected before the click arrives.
        this.#clickable.add(n);
        n.on("click", () => {
          this.#clickable.delete(n);
          onClick();
        });
        n.on("close", () => this.#clickable.delete(n));
      }
      n.show();
    } catch (error) {
      console.debug("[Recorder] Notification failed", { code: error.code });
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
      console.error("[Recorder] State change handler failed", { code: error.code });
    }
  }
}

module.exports = RecorderManager;
