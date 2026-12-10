"use strict";

// Caption-health watchdog, pure decision logic (no timers, no Electron). RecorderManager feeds it the clock and what
// it last saw; it says whether captions have gone quiet in a call that is still live, and words the warning.

const DEFAULT_MINUTES = 3;
const MAX_MINUTES = 120;

/** recorder.captionWatchdog.minutes as a number of minutes; 0 means off, a bad value falls back to the default. */
function watchdogMinutes(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_MINUTES;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MINUTES;
  return Math.min(MAX_MINUTES, n);
}

/**
 * @param {object} o
 * @param {boolean} o.recording - a recording is running
 * @param {boolean} o.callActive - the call tracker says a call is live
 * @param {number} o.minutes - recorder.captionWatchdog.minutes (0 = off)
 * @param {number} o.now
 * @param {number} o.recordingSince - when the recording started
 * @param {number} o.callSince - when the call went live (or resumed); 0 when unknown
 * @param {number} o.lastCaptionAt - when the last caption row arrived; 0 when none has
 * @returns {{stalled: boolean, silentMs: number}} silentMs counts from the latest of the three reference points, so a
 *   recording started mid-call, or a call that just resumed, gets the full allowance before it is called stalled.
 */
function captionHealth({ recording, callActive, minutes, now, recordingSince, callSince = 0, lastCaptionAt = 0 }) {
  const silentMs = Math.max(0, now - Math.max(recordingSince || 0, callSince || 0, lastCaptionAt || 0));
  const limit = watchdogMinutes(minutes) * 60000;
  return { stalled: limit > 0 && recording === true && callActive === true && silentMs >= limit, silentMs };
}

/**
 * What the speech-to-text fallback is doing, in words.
 * @param {{endpoint: string|null, audio: boolean, segments: number}} asr
 */
function describeAsr({ endpoint, audio, segments }) {
  if (!endpoint) return "Speech-to-text fallback is not configured.";
  if (!audio) return "Speech-to-text fallback is configured but recorder.audio is off, so it is not running.";
  if (segments > 0) return `Speech-to-text fallback is running (${segments} segment${segments === 1 ? "" : "s"} transcribed).`;
  return "Speech-to-text fallback is on but has not produced any text yet.";
}

/**
 * The warning shown in the live panel and used for the notification.
 * @param {object} o
 * @param {number} o.silentMs
 * @param {{panelFound: boolean|null, enableTried: boolean, enableClicked: boolean}|null} o.renderer - what the Teams
 *   page reported about the captions panel; null when no page has reported
 * @param {{endpoint: string|null, audio: boolean, segments: number}} o.asr
 */
function describeStall({ silentMs, renderer, asr }) {
  const mins = Math.max(1, Math.round(silentMs / 60000));
  const parts = [`No captions for ${mins} min while the call is live.`];
  if (renderer?.panelFound === false) {
    parts.push(
      renderer.enableClicked
        ? "The Live Captions panel was not found; the recorder tried to turn captions on."
        : "The Live Captions panel was not found in Teams. Turn on Live Captions (More > Language and speech).",
    );
  } else if (renderer?.panelFound === true) {
    parts.push("The Live Captions panel is open but no one is being captioned; check that captions are on and the spoken language is right.");
  } else {
    parts.push("No Teams window has reported its captions; reload the Teams page (Ctrl+R) if this persists.");
  }
  parts.push(describeAsr(asr));
  return parts.join(" ");
}

module.exports = { captionHealth, describeStall, describeAsr, watchdogMinutes, DEFAULT_MINUTES, MAX_MINUTES };
