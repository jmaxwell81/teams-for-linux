"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { msToTimestamp } = require("./format");

const MAX_ROWS = 200;
const MAX_TEXT = 2000;
const MAX_NOTE_TEXT = 8000; // a note is shown whole: the panel offers to edit it
const THROTTLE_MS = 1000;

const { SHOT_FILE } = require("./snap/entry");

/** The manual image of a "shot" row, only when its name is one this recorder writes (meta.json is not trusted). */
function shotFileOf(e) {
  const file = e?.source === "shot" ? e.images?.[0]?.file : null;
  return typeof file === "string" && SHOT_FILE.test(file) ? file : null;
}

/** Rows with a `shot` name get a file:// `src` inside `dir` (the recording's CURRENT folder, so a rename is followed). */
function withShotSrc(rows, dir) {
  if (!dir) return rows.map((r) => { const c = { ...r }; delete c.shot; return c; });
  return rows.map((r) => (r.shot ? { ...r, src: pathToFileURL(path.join(dir, r.shot)).href } : r));
}

/** The last `max` transcript rows in the shape the live panel shows: text cut to `maxText`, source "caption" | "chat" | "asr". */
function windowRows(transcript, max = MAX_ROWS, maxText = MAX_TEXT) {
  return transcript.slice(-max).map((e) => {
    const cap = e.source === "note" ? Math.max(maxText, MAX_NOTE_TEXT) : maxText;
    return {
      ...(e.uid ? { uid: e.uid } : {}),
      ...(e.corrected === true ? { corrected: true } : {}),
      ...(String(e.text ?? "").length > cap ? { cut: true } : {}), // shown shortened, so the panel must not offer to edit it
      elapsed: e.elapsed || msToTimestamp(e.timestamp),
      author: String(e.author ?? "").slice(0, 200),
      text: String(e.text ?? "").slice(0, cap),
      source: e.source || "caption",
      ...(shotFileOf(e) ? { shot: shotFileOf(e) } : {}),
      ...(e.auto === true && e.source === "shot" ? { auto: true } : {}),
      ...(Array.isArray(e.attachments) && e.attachments.length > 0 ? { attachments: e.attachments.slice(0, 20) } : {}),
      ...(Number.isFinite(e.sentAt) ? { sentAt: e.sentAt } : {}),
      ...(e.replyTo ? { replyTo: String(e.replyTo).slice(0, 300) } : {}),
    };
  });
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

module.exports = { windowRows, withShotSrc, shotFileOf, throttle, MAX_ROWS, MAX_TEXT };
