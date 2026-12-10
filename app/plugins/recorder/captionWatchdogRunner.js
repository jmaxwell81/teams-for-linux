const { captionHealth, describeStall, watchdogMinutes } = require("./captionWatchdog");

const CAPTION_CHECK_MS = 15000;

/**
 * Caption watchdog wiring: a recording in a live call that gets no caption rows for recorder.captionWatchdog.minutes shows a
 * warning in the live panel and fires one notification; the next caption row clears it. The decision is captionHealth() in
 * captionWatchdog.js; this class holds the state it needs and the timer that asks.
 */
class CaptionWatchdogRunner {
  #d;
  #lastCaptionAt = 0; // when the last caption row arrived
  #callSince = 0; // when the call went live or resumed
  #warning = ""; // shown in the live panel while captions have gone quiet in a live call; "" when healthy
  #timer = null;
  #rendererCaptions = null; // what the Teams page last reported about its Live Captions panel
  #asrSegments = 0; // speech-to-text segments added to this recording

  /**
   * @param {object} deps
   * @param {object} deps.config - the recorder config (read per use)
   * @param {() => object | null} deps.getSession - the running RecorderSession
   * @param {() => boolean} deps.isRecording
   * @param {() => boolean} deps.isCallActive - the call tracker is in "in-call"
   * @param {() => {endpoint: any, audio: boolean}} deps.getAsr - the speech-to-text settings
   * @param {(title: string, body: string) => void} deps.notify
   * @param {() => void} deps.notifyLive
   */
  constructor(deps) {
    this.#d = deps;
  }

  /** The text for the live panel; "" when captions are healthy. */
  get warning() {
    return this.#warning;
  }

  /** A new recording: forget the last one and start asking (unless recorder.captionWatchdog.minutes is 0). */
  reset() {
    clearInterval(this.#timer);
    this.#lastCaptionAt = 0;
    this.#warning = "";
    this.#rendererCaptions = null;
    this.#asrSegments = 0;
    if (watchdogMinutes(this.#d.config.captionWatchdog?.minutes) <= 0) return;
    this.#timer = setInterval(() => this.#check(), CAPTION_CHECK_MS);
    this.#timer.unref?.();
  }

  /** The recording ended: stop asking and clear the warning. */
  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
    this.#warning = "";
  }

  /** The call went live or resumed. */
  callLive() {
    this.#callSince = Date.now();
  }

  /** What the Teams page reported about its Live Captions panel. */
  setRendererStatus(status) {
    this.#rendererCaptions = status;
  }

  addAsrSegments(n) {
    this.#asrSegments += n;
  }

  /** A caption row arrived. */
  seen() {
    this.#lastCaptionAt = Date.now();
    if (!this.#warning) return;
    this.#warning = "";
    console.info("[Recorder] Captions resumed");
    this.#d.notifyLive();
  }

  #check() {
    const d = this.#d;
    const session = d.getSession();
    if (!session) return;
    const { stalled, silentMs } = captionHealth({
      recording: d.isRecording(),
      callActive: d.isCallActive(),
      minutes: d.config.captionWatchdog?.minutes,
      now: Date.now(),
      recordingSince: session.startTime,
      callSince: this.#callSince,
      lastCaptionAt: this.#lastCaptionAt,
    });
    if (!stalled) {
      if (this.#warning) {
        this.#warning = "";
        d.notifyLive();
      }
      return;
    }
    const asr = { ...d.getAsr(), segments: this.#asrSegments };
    const text = describeStall({ silentMs, renderer: this.#rendererCaptions, asr });
    const first = !this.#warning;
    this.#warning = text;
    d.notifyLive();
    if (first) {
      console.warn("[Recorder] No captions while the call is live", { silentSec: Math.round(silentMs / 1000), asrSegments: this.#asrSegments });
      d.notify("Meeting recording: no captions", text);
    }
  }
}

module.exports = CaptionWatchdogRunner;
