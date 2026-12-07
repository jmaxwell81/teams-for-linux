"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const dedup = require("./dedup");
const { buildMarkdown } = require("./markdown");
const { msToTimestamp } = require("./format");

/** Safe as a folder name on Linux, macOS and Windows. */
function sanitizeFileName(name, maxLen = 60) {
  let s = String(name ?? "")
    .replaceAll(/[\\/:*?"<>|]/g, " ")
    .replaceAll(/\p{Cc}/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, maxLen)
    .replace(/[. ]+$/, "")
    .trim();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = "_" + s;
  return s;
}

const pad2 = (n) => String(n).padStart(2, "0");

/** "2026-12-04_0930" in local time. */
function dateStamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

/** Write via a temp file and rename so a crash never leaves a half-written file. */
function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/**
 * Consolidate caption rows (dedup.js) but leave meeting-chat and ASR rows
 * untouched, then restore time order.
 */
function consolidateCaptions(transcript) {
  const captions = dedup.consolidateTranscript(transcript.filter((e) => !e.source));
  const others = transcript.filter((e) => e.source);
  return [...captions, ...others].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

/**
 * One recording on disk: <saveDir>/<date-title>/{transcript.md, meta.json,
 * screenshot-NNNN.jpg, audio.webm, summary.md}. No Electron dependency, so the
 * on-disk format is unit-testable. checkpoint() rewrites transcript.md and
 * meta.json atomically; the manager calls it a couple of seconds after every
 * change, so a crash loses at most that window. meta.json carries
 * `state: "recording"` until finalize() flips it to "complete".
 */
class RecorderSession {
  #baseDir;
  #startTime;
  #title = "";
  #settings;
  #transcript = [];
  #asr = []; // speech-to-text rows, kept apart so renderer indices stay valid
  #shots = [];
  #shotDigests = new Set();
  #endTime = null;
  #state = "recording";
  #dir = null;
  #hasAudio = false;
  #audioOffsetMs = 0;
  #call = null;
  #summaryFile = null;
  #openedWithTitle = false;

  constructor({ baseDir, startTime = Date.now(), settings = {} }) {
    this.#baseDir = baseDir;
    this.#startTime = startTime;
    this.#settings = settings;
  }

  get dir() {
    return this.#dir;
  }
  get startTime() {
    return this.#startTime;
  }
  get transcript() {
    return this.#transcript;
  }
  get shotCount() {
    return this.#shots.length;
  }
  get title() {
    return this.#title;
  }

  /** Create the folder. Called lazily so a title found early names the folder. */
  open() {
    if (this.#dir) return this.#dir;
    const name = [dateStamp(this.#startTime), sanitizeFileName(this.#title)].filter(Boolean).join(" ");
    let dir = path.join(this.#baseDir, name);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(this.#baseDir, `${name} (${n})`);
    fs.mkdirSync(dir, { recursive: true });
    this.#dir = dir;
    this.#openedWithTitle = Boolean(this.#title);
    return dir;
  }

  setTitle(title) {
    if (typeof title === "string" && title.trim()) this.#title = title.trim();
  }

  /** Apply an add/update event from the renderer. Returns false when rejected. */
  apply(event) {
    const e = event?.entry;
    if (!e || typeof e.text !== "string" || typeof e.author !== "string") return false;
    const entry = {
      elapsed: String(e.elapsed ?? ""),
      timestamp: Number(e.timestamp) || 0,
      author: e.author.slice(0, 200),
      text: e.text.slice(0, 20000),
    };
    if (e.source === "chat" || e.source === "asr") entry.source = e.source;
    if (e.source === "chat") {
      // Where the message came from, so a message of another thread can be told apart.
      for (const key of ["id", "threadId"]) if (typeof e[key] === "string") entry[key] = e[key].slice(0, 200);
      if (e.edited === true) entry.edited = true;
      if (e.deleted === true) entry.deleted = true;
      if (Array.isArray(e.attachments) && e.attachments.length > 0) entry.attachments = e.attachments.slice(0, 20).map((a) => String(a).slice(0, 300));
    }
    if (Array.isArray(e.images)) {
      entry.images = e.images
        .slice(0, 20)
        .map((im) => ({ src: String(im?.src ?? "").slice(0, 2000), alt: String(im?.alt ?? "").slice(0, 500) }));
    }
    const idx = Number(event.index);
    if (event.op === "update" && Number.isInteger(idx) && this.#transcript[idx]) {
      this.#transcript[idx] = entry;
    } else if (event.op === "add") {
      this.#transcript.push(entry);
    } else {
      return false;
    }
    return true;
  }

  /** The call state (and which window carries it), recorded in meta.json. */
  setCall(call) {
    this.#call = call;
  }

  /** Add speech-to-text rows (source "asr"). */
  addAsr(entries) {
    this.#asr.push(...entries);
  }

  /** Captions, chat and speech-to-text rows in time order, as written to disk. */
  merged() {
    return [...this.#transcript, ...this.#asr].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  }

  /** Save a screenshot next to the transcript; returns its file name, or null when the same picture was already saved. */
  addShot(jpegBuffer, timestamp) {
    const digest = crypto.createHash("sha1").update(jpegBuffer).digest("hex");
    if (this.#shotDigests.has(digest)) return null;
    this.#shotDigests.add(digest);
    this.open();
    const file = `screenshot-${String(this.#shots.length + 1).padStart(4, "0")}.jpg`;
    fs.writeFileSync(path.join(this.#dir, file), jpegBuffer);
    this.#shots.push({ file: file.replaceAll("\\", "/"), elapsed: msToTimestamp(timestamp), timestamp });
    return file;
  }

  /**
   * Append an audio chunk (opus/webm) so a crash keeps what was recorded.
   * Segment 0 is audio.webm; a later segment (the page reloaded mid-meeting
   * and recording resumed) is audio-2.webm and so on, because a new WebM
   * header cannot simply be glued onto the end of the first file.
   * @param {Uint8Array|Buffer} chunk
   * @param {{segment?: number, startedAt?: number}} [info]
   */
  appendAudio(chunk, { segment = 0, startedAt } = {}) {
    this.open();
    const name = segment > 0 ? `audio-${segment + 1}.webm` : "audio.webm";
    fs.appendFileSync(path.join(this.#dir, name), chunk);
    if (segment === 0 && !this.#hasAudio && Number.isFinite(startedAt)) {
      // How long after the recording began the audio began: the viewer needs it to seek.
      this.#audioOffsetMs = Math.max(0, startedAt - this.#startTime);
    }
    this.#hasAudio = true;
  }

  writeSummary(markdown) {
    this.open();
    this.#summaryFile = "summary.md";
    writeFileAtomic(path.join(this.#dir, "summary.md"), markdown);
  }

  #duration() {
    return (this.#endTime ?? Date.now()) - this.#startTime;
  }

  #meta() {
    const participants = [
      ...new Set(this.#transcript.filter((e) => e.source !== "asr").map((e) => e.author)),
    ].filter(Boolean);
    const hasAsr = this.#asr.length > 0;
    return {
      version: 1,
      state: this.#state,
      title: this.#title,
      startTime: this.#startTime,
      endTime: this.#endTime,
      duration: this.#duration(),
      recordedAt: new Date(this.#startTime).toISOString(),
      settings: this.#settings,
      participants,
      shots: this.#shots,
      hasAudio: this.#hasAudio,
      audioOffsetMs: this.#audioOffsetMs,
      summary: this.#summaryFile,
      hasAsr,
      call: this.#call,
      threads: [...new Set(this.#transcript.map((e) => e.threadId).filter(Boolean))],
      transcript: this.merged(),
    };
  }

  checkpoint() {
    if (!this.#dir && this.#transcript.length === 0 && this.#asr.length === 0 && this.#shots.length === 0) return;
    this.open();
    writeFileAtomic(path.join(this.#dir, "transcript.md"), this.#markdown());
    writeFileAtomic(path.join(this.#dir, "meta.json"), JSON.stringify(this.#meta(), null, 2));
  }

  #markdown() {
    return buildMarkdown({
      transcript: this.merged(),
      title: this.#title,
      duration: this.#duration(),
      recordedAt: this.#startTime,
      shotCount: this.#shots.length,
      screenshotIntervalSec: this.#settings.screenshotIntervalSec,
    });
  }

  // The title can show up after the first file was written; name the folder after it once known.
  #renameForLateTitle() {
    if (!this.#dir || this.#openedWithTitle || !sanitizeFileName(this.#title)) return;
    const name = `${dateStamp(this.#startTime)} ${sanitizeFileName(this.#title)}`;
    let target = path.join(this.#baseDir, name);
    for (let n = 2; fs.existsSync(target); n++) target = path.join(this.#baseDir, `${name} (${n})`);
    try {
      fs.renameSync(this.#dir, target);
      this.#dir = target;
      this.#openedWithTitle = true;
    } catch (error) {
      console.warn("[Recorder] Could not rename the recording folder:", error.message);
    }
  }

  /** Final cleanup pass (dedup) and the last write. Returns the folder, or null if nothing was recorded. */
  finalize() {
    this.#endTime = Date.now();
    this.#transcript = consolidateCaptions(this.#transcript);
    this.#state = "complete";
    this.#renameForLateTitle();
    if (!this.#dir && this.#transcript.length === 0 && this.#asr.length === 0 && this.#shots.length === 0) return null;
    this.checkpoint();
    return this.#dir;
  }
}

module.exports = { RecorderSession, sanitizeFileName, consolidateCaptions, writeFileAtomic, dateStamp };
