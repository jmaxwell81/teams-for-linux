"use strict";

const { msToTimestamp } = require("./format");

const MAX_ROWS = 200;
const MAX_TEXT = 2000;
const THROTTLE_MS = 1000;

/** The last `max` transcript rows in the shape the live panel shows: text cut to `maxText`, source "caption" | "chat" | "asr". */
function windowRows(transcript, max = MAX_ROWS, maxText = MAX_TEXT) {
  return transcript.slice(-max).map((e) => ({
    ...(e.uid ? { uid: e.uid } : {}),
    ...(e.corrected === true ? { corrected: true } : {}),
    ...(String(e.text ?? "").length > maxText ? { cut: true } : {}), // shown shortened, so the panel must not offer to edit it
    elapsed: e.elapsed || msToTimestamp(e.timestamp),
    author: String(e.author ?? "").slice(0, 200),
    text: String(e.text ?? "").slice(0, maxText),
    source: e.source || "caption",
    ...(Array.isArray(e.attachments) && e.attachments.length > 0 ? { attachments: e.attachments.slice(0, 20) } : {}),
    ...(Number.isFinite(e.sentAt) ? { sentAt: e.sentAt } : {}),
    ...(e.replyTo ? { replyTo: String(e.replyTo).slice(0, 300) } : {}),
  }));
}

/**
 * Calls fn at most once per `ms`: at once when idle, otherwise once more at the end of the window with
 * the latest call. flush() fires pending work now (a stop must not wait for the timer).
 */
function throttle(fn, ms = THROTTLE_MS, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let last = -Infinity;
  let timer = null;
  const run = () => {
    clearTimer(timer);
    timer = null;
    last = now();
    fn();
  };
  const call = () => {
    if (timer) return;
    const wait = last + ms - now();
    if (wait <= 0) run();
    else timer = setTimer(run, wait);
    timer?.unref?.();
  };
  call.flush = run;
  call.cancel = () => {
    clearTimer(timer);
    timer = null;
  };
  return call;
}

module.exports = { windowRows, throttle, MAX_ROWS, MAX_TEXT };
