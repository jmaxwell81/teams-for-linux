const { isGenericName } = require("./calendarLink");
const { shouldSplitOnNameChange } = require("./naming");
const { isThreadId } = require("./meetingIdentity");

const MAX_AUDIO_CHUNK_BYTES = 8 * 1024 * 1024;

const validRect = (r) => {
  if (!r || ![r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && n >= 0)) return null;
  return { x: r.x, y: r.y, width: r.width, height: r.height };
};

// What the meeting stage shows (renderer/stageView.js); anything else is "unknown", which is captured.
// Counts the Teams page may report about the stage; anything else is dropped. Percentages 0..100, flags 0..1, counts 0..999.
const STAGE_EVIDENCE_KEYS = { stage: 1, stageFallback: 1, tiles: 999, videos: 999, canvases: 999, nameTags: 999, largestMediaPct: 100, gridTiles: 999, gridCoveragePct: 100, shareContent: 999, shareControl: 999 };
const validStageEvidence = (e) => {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  const out = {};
  for (const [key, max] of Object.entries(STAGE_EVIDENCE_KEYS)) {
    out[key] = Number.isInteger(e[key]) && e[key] >= 0 && e[key] <= max ? e[key] : 0;
  }
  return out;
};
const validStageView = (v) => (v === "gallery" || v === "share" ? v : "unknown");

/**
 * The channels the Teams page's captionRecorder tool talks to. The Teams window shares its JS world with the page, so any
 * Teams page script can send on these channels. They only ever append to the recording the user
 * started, and every field is bounded and re-validated by RecorderSession.
 * @param {{on: Function}} ipc - an ipcScope
 * @param {object} h - what the handlers need from the RecorderManager (it passes functions, never its private fields)
 * @param {object} h.config - the recorder config (read per use)
 * @param {object} h.hooks - getMainWebContents
 * @param {object} h.tracker - the CallTracker
 * @param {() => boolean} h.isRecording
 * @param {() => boolean} h.isPaused - recording is paused: captions, chat, audio and speech-to-text are dropped
 * @param {() => object | null} h.getSession
 * @param {() => object} h.getMerger
 * @param {() => object | null} h.getAsrQueue
 * @param {() => boolean} h.isSplitting
 * @param {() => string} h.getCalendarTitle
 * @param {(sender: object) => void} h.trackSender
 * @param {(sender: object, resume: boolean) => void} h.sendStart
 * @param {(sender: object) => void} h.setActiveSender
 * @param {() => void} h.captionSeen
 * @param {(status: object) => void} h.setRendererCaptions
 * @param {(m: object, threadId: string, pulled: boolean) => void} h.ingestChat
 * @param {(result: object) => void} h.pullReply
 * @param {(result: object, sender: object) => void} h.notesReply
 * @param {(text: string) => void} h.setTargetStatus
 * @param {() => void} h.refreshCallStatus
 * @param {(name: string) => Promise<void>} h.splitOnNameChange
 * @param {(name: string) => void} h.setSelfName
 * @param {(rect: object | null) => void} h.setStageRect
 * @param {() => void} h.scheduleCheckpoint
 * @param {(threadId: string) => boolean} h.noteThread - the meeting chat thread id a window reported (already validated)
 */
function registerRecorderIpc(ipc, h) {
  // A renderer's captionRecorder tool is ready (the main window, a pop-out
  // meeting window, a page that just navigated). If a recording is running it
  // joins in; the merge state is in main, so nothing is duplicated.
  ipc.on("plugin:recorder:register", (event) => {
    h.trackSender(event.sender);
    if (h.isRecording()) h.sendStart(event.sender, true);
  });

  // Caption rows seen by one webContents. Merged here, so rows seen by two
  // windows at once collapse into one line.
  ipc.on("plugin:recorder:captions", (event, payload) => {
    const session = h.getSession();
    if (!h.isRecording() || h.isPaused() || !session || !Array.isArray(payload?.rows)) return;
    h.setActiveSender(event.sender);
    const rows = payload.rows.slice(0, 200).filter((r) => typeof r?.author === "string" && typeof r?.text === "string");
    if (payload.seed === true) {
      h.getMerger().seed(rows);
      return;
    }
    const elapsed = Date.now() - session.startTime;
    for (const { author, text } of rows) {
      const change = h.getMerger().ingest(author.slice(0, 200), text.slice(0, 20000), elapsed);
      if (change) h.captionSeen();
      if (change && session.apply(change)) h.scheduleCheckpoint();
    }
  });

  // Whether a Teams window sees its Live Captions panel, and whether it tried to turn captions on (caption watchdog).
  ipc.on("plugin:recorder:caption-status", (_event, status) => {
    h.setRendererCaptions({
      panelFound: status?.panelFound === true,
      enableTried: status?.enableTried === true,
      enableClicked: status?.enableClicked === true,
    });
  });

  // Messages from the meeting's own chat pane (recorder.captureMeetingChat).
  // A pulled batch (the panel's "Pull chat") is wanted even with automatic chat capture off.
  ipc.on("plugin:recorder:chat", (event, payload) => {
    const pulled = payload?.pulled === true;
    if (!h.isRecording() || (h.isPaused() && !pulled) || !h.getSession() || (!pulled && h.config.captureMeetingChat === false)) return;
    h.setActiveSender(event.sender);
    if (isThreadId(payload?.threadId)) h.noteThread(payload.threadId);
    for (const m of Array.isArray(payload?.messages) ? payload.messages.slice(0, 100) : []) h.ingestChat(m, payload.threadId, pulled);
  });

  // One window finished a chat pull.
  ipc.on("plugin:recorder:chat-pull-done", (_event, result) => h.pullReply(result));

  // One window read the Notes tab (text is empty when it found none).
  ipc.on("plugin:recorder:notes-pull-done", (event, result) => h.notesReply(result, event.sender));

  // Whether the chat reader is bound to the call's chat pane or waiting for it.
  ipc.on("plugin:recorder:target-status", (_event, status) => {
    h.setTargetStatus(status?.status === "waiting" ? "Meeting chat: waiting for the call's chat pane" : "");
    if (isThreadId(status?.threadId)) h.noteThread(status.threadId); // the call's meeting chat thread, learnt without needing a message
    h.refreshCallStatus();
  });

  // One window's view of the call (a live connection, the in-call marker).
  ipc.on("plugin:recorder:call-signal", (event, signal) => {
    const sender = event.sender;
    h.trackSender(sender);
    h.tracker.report(sender.id, {
      kind: h.hooks.getMainWebContents?.() === sender ? "main" : "window",
      inCall: signal?.inCall === true,
      connected: Math.max(0, Math.min(50, Number(signal?.connected) || 0)),
      closed: signal?.closed === true,
    });
    h.refreshCallStatus();
  });

  // Meeting title, the stage rectangle used to crop screenshots and the stage view (people grid or shared content).
  ipc.on("plugin:recorder:meta", (event, meta) => {
    const session = h.getSession();
    if (!h.isRecording() || !session || h.isSplitting()) return;
    if (typeof meta?.meetingName === "string") {
      const name = meta.meetingName.slice(0, 200);
      if (shouldSplitOnNameChange({ enabled: h.config.splitOnNameChange, current: session.title, next: name })) {
        h.splitOnNameChange(name).catch((error) => console.warn("[Recorder] Could not split the recording", { code: error.code }));
        return;
      }
      const calendarTitle = h.getCalendarTitle();
      session.setTitle(calendarTitle && isGenericName(meta.meetingName) ? calendarTitle : name);
      h.scheduleCheckpoint();
    }
    if (typeof meta?.selfName === "string") h.setSelfName(meta.selfName.slice(0, 200));
    if ("stageRect" in (meta ?? {})) h.setStageRect(validRect(meta.stageRect));
    if ("stageEvidence" in (meta ?? {})) h.setStageEvidence?.(validStageEvidence(meta.stageEvidence));
    if ("stageView" in (meta ?? {})) h.setStageView?.(validStageView(meta.stageView));
  });

  // A 5-second slice of the mixed meeting audio (recorder.audio), appended to audio.webm.
  ipc.on("plugin:recorder:audio-chunk", (event, payload) => {
    const session = h.getSession();
    if (!h.isRecording() || h.isPaused() || !session || h.config.audio !== true) return;
    const data = payload?.data;
    if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > MAX_AUDIO_CHUNK_BYTES) return;
    try {
      session.appendAudio(data, { segment: Math.max(0, Number(payload.segment) || 0), startedAt: Number(payload.startedAt) });
      h.scheduleCheckpoint();
    } catch (error) {
      console.warn("[Recorder] Could not save audio", { code: error.code });
    }
  });

  // A self-contained ~30s audio file for the speech-to-text endpoint (recorder.transcribe.endpoint).
  ipc.on("plugin:recorder:asr-chunk", (event, payload) => {
    const session = h.getSession();
    const queue = h.getAsrQueue();
    if (!h.isRecording() || h.isPaused() || !session || !queue) return;
    const data = payload?.data;
    if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > MAX_AUDIO_CHUNK_BYTES) return;
    const t0 = session.startTime;
    queue.push(data, Number(payload.startedAt) - t0, Number(payload.endedAt) - t0);
  });
}

module.exports = { registerRecorderIpc, validStageView, validStageEvidence };
