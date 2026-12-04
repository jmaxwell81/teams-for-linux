const { globalShortcut, ipcMain, Notification } = require("electron");
const os = require("node:os");
const path = require("node:path");
const { RecorderSession } = require("./session");
const ScreenshotCapturer = require("./screenshots");
const { summarizeFolder } = require("./summarizer");
const { normalizeEndpoint, windowHasCaptions, TranscriptionQueue } = require("./transcriber");

const CHECKPOINT_DELAY_MS = 2000;
// The renderer reads the captions one last time when told to stop; give that
// event a moment to arrive before the transcript is finalised.
const STOP_GRACE_MS = 400;
const MAX_AUDIO_CHUNK_BYTES = 8 * 1024 * 1024;
const ASR_CHUNK_SEC = 30;
const ASR_DRAIN_TIMEOUT_MS = 60000;
const DEFAULT_SAVE_DIR = "~/Documents/Teams Recordings";

/**
 * Meeting Recorder Manager
 *
 * Owns the recorder state (idle / recording) and the on-disk session. Captions
 * arrive from the renderer tool (app/browser/tools/captionRecorder.js) over IPC;
 * this module writes them incrementally (RecorderSession.checkpoint), takes
 * screenshots, and tells the user about the state through a notification, the
 * tray tooltip and the Start/Stop menu item. See docs-site/docs/meeting-recorder.md.
 */
class RecorderManager {
  #config;
  #hooks;
  #state = "idle";
  #session = null;
  #senders = new Set();
  #activeSender = null;
  #stageRect = null;
  #checkpointTimer = null;
  #screenshots = null;
  #stopping = false;
  #asrQueue = null;
  #lastFolder = null;

  /**
   * @param {object} config - startup configuration (reads config.recorder)
   * @param {object} [hooks]
   * @param {(state: string) => void} [hooks.onStateChange]
   * @param {() => Electron.WebContents | null} [hooks.getMainWebContents]
   * @param {(text: string) => void} [hooks.setTrayStatus] - tooltip line
   * @param {(folder: string) => void} [hooks.onFinished] - a recording was saved
   */
  constructor(config, hooks = {}) {
    this.#config = config?.recorder ?? {};
    this.#hooks = hooks;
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
  summarize(folder) {
    return summarizeFolder(folder, this.#config.summary);
  }

  getLastFolder() {
    return this.#lastFolder;
  }

  /** Resolved save folder: a leading ~ expands to the home directory. */
  getSaveDir() {
    const dir = this.#config.saveDir || DEFAULT_SAVE_DIR;
    return dir === "~" || dir.startsWith("~/") ? path.join(os.homedir(), dir.slice(1)) : path.resolve(dir);
  }

  initialize() {
    if (!this.isEnabled()) {
      console.info("[Recorder] Meeting recorder is disabled");
      return;
    }
    this.#registerIpc();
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

  // The Teams window shares its JS world with the page, so any Teams page script
  // can send on these channels. They only ever append to the recording the user
  // started, and every field is bounded and re-validated by RecorderSession.
  #registerIpc() {
    // A renderer's captionRecorder tool is ready; if a recording is already
    // running (page reload) hand it the transcript so far and let it resume.
    ipcMain.on("recorder:register", (event) => {
      this.#trackSender(event.sender);
      if (this.isRecording()) this.#sendStart(event.sender, true);
    });

    // A caption/chat row was added or updated in the renderer's transcript.
    ipcMain.on("recorder:caption", (event, payload) => {
      if (!this.isRecording() || !this.#session) return;
      if (this.#session.apply(payload)) {
        this.#activeSender = event.sender;
        this.#scheduleCheckpoint();
      }
    });

    // Meeting title and the stage rectangle used to crop screenshots.
    ipcMain.on("recorder:meta", (event, meta) => {
      if (!this.isRecording() || !this.#session) return;
      if (typeof meta?.meetingName === "string") {
        this.#session.setTitle(meta.meetingName.slice(0, 200));
        this.#scheduleCheckpoint();
      }
      if ("stageRect" in (meta ?? {})) this.#stageRect = this.#validRect(meta.stageRect);
    });

    // A 5-second slice of the mixed meeting audio (recorder.audio), appended to audio.webm.
    ipcMain.on("recorder:audio-chunk", (event, payload) => {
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
    ipcMain.on("recorder:asr-chunk", (event, payload) => {
      if (!this.isRecording() || !this.#session || !this.#asrQueue) return;
      const data = payload?.data;
      if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > MAX_AUDIO_CHUNK_BYTES) return;
      const t0 = this.#session.startTime;
      this.#asrQueue.push(data, Number(payload.startedAt) - t0, Number(payload.endedAt) - t0);
    });

    // The renderer saw a call start or end (debounced); drives autoStartOnMeeting.
    ipcMain.on("recorder:meeting-state", (event, state) => {
      this.#trackSender(event.sender);
      if (state?.inMeeting === true && this.#config.autoStartOnMeeting === true && !this.isRecording()) {
        this.#activeSender = event.sender;
        this.start({ auto: true });
      } else if (state?.inMeeting === false && this.isRecording()) {
        this.stop();
      }
    });
  }

  #validRect(r) {
    if (!r || ![r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && n >= 0)) return null;
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  #trackSender(sender) {
    if (this.#senders.has(sender)) return;
    this.#senders.add(sender);
    sender.once("destroyed", () => {
      this.#senders.delete(sender);
      if (this.#activeSender === sender) this.#activeSender = null;
    });
  }

  #sendStart(sender, resume) {
    if (sender.isDestroyed()) return;
    sender.send("recorder:command", {
      action: "start",
      startTime: this.#session.startTime,
      transcript: this.#session.transcript,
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
      if (!sender.isDestroyed()) sender.send("recorder:command", command);
    }
  }

  toggle() {
    return this.isRecording() ? this.stop() : this.start();
  }

  start({ auto = false } = {}) {
    if (!this.isEnabled() || this.isRecording() || this.#stopping) return false;
    const interval = Math.max(1, Number(this.#config.screenshotIntervalSec) || 5);
    this.#session = new RecorderSession({
      baseDir: this.getSaveDir(),
      settings: {
        screenshots: this.#config.screenshots === true,
        screenshotIntervalSec: interval,
        autoStarted: auto,
      },
    });
    this.#stageRect = null;
    this.#asrQueue = this.#createAsrQueue();
    this.#setState("recording");
    for (const sender of this.#senders) this.#sendStart(sender, false);
    if (this.#config.screenshots === true) this.#startScreenshots(interval);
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
      folder = this.#session.finalize();
    } catch (error) {
      console.error("[Recorder] Could not write the recording:", error.message);
    }
    this.#session = null;
    this.#screenshots = null;
    this.#stopping = false;
    this.#setState("idle");

    if (folder) {
      this.#lastFolder = folder;
      console.info("[Recorder] Recording saved");
      this.#notify("Meeting recording saved", folder);
      this.#hooks.onFinished?.(folder);
      // After the transcript is safely on disk; a failure here changes nothing already saved.
      if (this.isSummaryEnabled()) this.#summarizeInBackground(folder);
    } else {
      this.#notify("Meeting recording stopped", "Nothing was captured. Is Live Captions turned on?");
    }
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
        this.#scheduleCheckpoint();
      },
    });
  }

  async #summarizeInBackground(folder) {
    const result = await this.summarize(folder);
    if (result.ok) {
      this.#notify("Meeting summary saved", "summary.md is next to the transcript.");
      this.#hooks.onSummary?.(folder);
    } else {
      this.#notify("Meeting summary failed", "The transcript was saved. Check the summary server in the log.");
    }
  }

  #startScreenshots(intervalSec) {
    this.#screenshots = new ScreenshotCapturer({
      getTarget: () => {
        const target = this.#activeSender && !this.#activeSender.isDestroyed() ? this.#activeSender : null;
        return target ?? this.#hooks.getMainWebContents?.() ?? null;
      },
      getCropRect: () => this.#stageRect,
      getElapsed: () => Date.now() - this.#session.startTime,
      onShot: (jpeg, elapsed) => {
        try {
          this.#session?.addShot(jpeg, elapsed);
          this.#scheduleCheckpoint();
        } catch (error) {
          console.warn("[Recorder] Could not save a screenshot:", error.message);
        }
      },
    });
    this.#screenshots.start(intervalSec);
  }

  // Debounced so a burst of caption updates costs one write, not one each.
  #scheduleCheckpoint() {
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
    console.info(`[Recorder] State: ${state}`);
    try {
      this.#hooks.setTrayStatus?.(state === "recording" ? (this.#config.audio === true ? "Recording meeting and audio" : "Recording meeting") : "");
      this.#hooks.onStateChange?.(state);
    } catch (error) {
      console.error("[Recorder] State change handler failed:", error.message);
    }
  }
}

module.exports = RecorderManager;
