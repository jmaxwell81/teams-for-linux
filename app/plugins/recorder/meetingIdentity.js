"use strict";

const crypto = require("node:crypto");

// Who a meeting is: the Teams meeting chat thread id inside a join link, and a series key shared by every occurrence of a recurring
// meeting. Pure functions; the agenda store and the recorder session use them, and so does the brief's matching.

const MAX_JOIN_URL = 600;
const MEETING_THREAD = /^19:meeting_[A-Za-z0-9_-]+@thread\.[a-z0-9]+$/i;
const KEY_RE = /^[0-9a-f]{16}$/;

/** True for an https URL with no whitespace or control characters, at most 600 characters. */
function isJoinUrl(url) {
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_JOIN_URL || [...url].some((ch) => ch <= " " || ch === "\u007f" || /\s/.test(ch))) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** The meeting chat thread id of a Teams join link ("19:meeting_XXXX@thread.v2"), or "" when it is not a valid link. */
function threadIdFromJoinUrl(url) {
  if (!isJoinUrl(url)) return "";
  const m = /\/meetup-join\/([^/?#]+)/.exec(url);
  if (!m) return "";
  let id;
  try {
    id = decodeURIComponent(m[1]);
    if (id.includes("%")) id = decodeURIComponent(id); // a link encoded twice
  } catch {
    return "";
  }
  return MEETING_THREAD.test(id) ? id : "";
}

// Any Teams conversation id the page can report; the same shape as THREAD_ID_RE in renderer/captionRecorder.js, anchored and bounded.
const ANY_THREAD = /^19:[\w.-]+@(?:thread\.(?:v2|tacv2|skype)|unq\.gbl\.spaces)$/;
const isThreadId = (id) => typeof id === "string" && id.length <= 200 && ANY_THREAD.test(id);

/** A thread id as a recording stores it (meta.threads) is a meeting chat when it looks like one. */
const isMeetingThread = (id) => typeof id === "string" && id.length <= 200 && MEETING_THREAD.test(id);

/** The key every occurrence of a series shares: the thread id of its join link, else a hash of the normalized subject ("" when neither). */
function seriesKeyOf({ joinUrl, subject }) {
  const thread = threadIdFromJoinUrl(joinUrl);
  if (thread) return thread;
  const norm = require("./preMeetingBrief").normalizeTitle(subject); // loaded here: preMeetingBrief needs this module too
  return norm ? crypto.createHash("sha1").update(norm).digest("hex") : "";
}

module.exports = { isThreadId, threadIdFromJoinUrl, isMeetingThread, isJoinUrl, seriesKeyOf, KEY_RE, MAX_JOIN_URL };
