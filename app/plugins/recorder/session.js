"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const dedup = require("./dedup");
const { buildMarkdown } = require("./markdown");
const { msToTimestamp, startAtLetter } = require("./format");
const { checkImage } = require("./snap/image");
const STAGE_VIEWS = new Set(["gallery", "share", "unknown"]);
const { shotEntry, autoShotEntry, nextManualName } = require("./snap/entry");
const { newUid, cleanEditText, findEntry } = require("./edit");
const { deriveTitle } = require("./naming");
const { cleanOcrText } = require("./ocr");
const { markEntry, bookmarksOf } = require("./bookmarks");
const { noteEntry, cleanNoteText, latestNoteMs } = require("./notes");
const { isThreadId } = require("./meetingIdentity");

const MAX_THREADS = 10; // meta.threads: a recording rarely has more than one meeting chat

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
 * untouched, then restore time order. A row the user corrected is kept as
 * written and is a barrier: captions on either side of it are never merged.
 */
function consolidateCaptions(transcript) {
  const captions = [];
  let run = [];
  for (const e of transcript.filter((row) => !row.source)) {
    if (e.corrected) {
      captions.push(...dedup.consolidateTranscript(run), e);
      run = [];
    } else {
      run.push(e);
    }
  }
  captions.push(...dedup.consolidateTranscript(run));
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
  #manual = []; // images the user added by hand (source "shot"), kept apart for the same reason
  #marks = []; // bookmarks (source "mark"), kept apart like the images so renderer indices stay valid
  #userNotes = []; // notes the user typed into the transcript (source "note"), kept apart for the same reason
  #shots = [];
  #skippedCameraShots = 0;
  #shotDigests = new Set();
  #endTime = null;
  #state = "recording";
  #dir = null;
  #hasAudio = false;
  #digestOf = new Map(); // interval screenshot file name -> its digest, so deleting it frees the picture to be taken again
  #notes = ""; // the meeting notes text last pulled from the Notes tab, written to notes.md
  #brief = ""; // the pre-meeting brief (preMeetingBrief.js), written to brief.md and shown at the top of transcript.md
  #audioOffsetMs = 0;
  #call = null;
  #summaryFile = null;
  #openedWithTitle = false;
  #noted = new Set(); // thread ids reported without a chat message (noteThread)
  #calendar = null; // the calendar event this recording belongs to: { key, subject, start, end, joinUrl, seriesKey }
  #vocabulary;

  /** @param {{apply: (text: string) => {text: string, changed: boolean}}} [o.vocabulary] - names and terms fixed in captions and speech-to-text as rows arrive (vocabulary.js) */
  constructor({ baseDir, startTime = Date.now(), settings = {}, vocabulary = null }) {
    this.#vocabulary = vocabulary;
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

  /** The meeting chat thread ids seen in this recording so far. */
  get threads() {
    return [...new Set([...this.#transcript.map((e) => e.threadId).filter(Boolean), ...this.#noted])].slice(0, MAX_THREADS);
  }

  /** Remember a thread id the Teams page or a join link reported, with or without a chat message. False when it is invalid or already known. */
  noteThread(id) {
    if (!isThreadId(id) || this.threads.includes(id) || this.#noted.size >= MAX_THREADS) return false;
    this.#noted.add(id);
    return true;
  }

  /** Fill the calendar identity's join link when it has none (a link the user opened to join). */
  setCalendarJoinUrl(url) {
    if (this.#calendar && !this.#calendar.joinUrl && typeof url === "string") this.#calendar = { ...this.#calendar, joinUrl: url.slice(0, 600) };
  }

  /** The calendar event this recording belongs to (null when none). */
  get calendar() {
    return this.#calendar;
  }

  /** Attach (or, with null, remove) the calendar identity written to meta.json; every field is clamped, an unusable one is dropped. */
  setCalendar(c) {
    if (!c || typeof c !== "object") {
      this.#calendar = null;
      return;
    }
    const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
    const iso = (v) => {
      const t = typeof v === "number" ? v : Date.parse(v);
      return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : "";
    };
    this.#calendar = { key: str(c.key, 64), subject: str(c.subject, 200).trim(), start: iso(c.start), end: iso(c.end), joinUrl: str(c.joinUrl, 600), seriesKey: str(c.seriesKey, 200) };
  }

  setTitle(title) {
    const clean = typeof title === "string" ? startAtLetter(title) : "";
    if (clean) this.#title = clean;
  }

  /** Apply an add/update event from the renderer. Returns false when rejected. */
  apply(event) {
    const e = event?.entry;
    if (!e || typeof e.text !== "string" || typeof e.author !== "string") return false;
    const idx = Number(event.index);
    const prev = event.op === "update" && Number.isInteger(idx) ? this.#transcript[idx] : null;
    const entry = {
      uid: prev?.uid ?? (typeof e.uid === "string" && e.uid ? e.uid.slice(0, 40) : newUid()),
      elapsed: String(e.elapsed ?? ""),
      timestamp: Number(e.timestamp) || 0,
      author: e.author.slice(0, 200),
      text: e.text.slice(0, 20000),
    };
    if (e.source === "chat" || e.source === "asr") entry.source = e.source;
    if (e.source === "chat") {
      // Where the message came from, so a message of another thread can be told apart.
      for (const key of ["id", "threadId"]) if (typeof e[key] === "string") entry[key] = e[key].slice(0, 200);
      if (Number.isFinite(e.sentAt)) entry.sentAt = e.sentAt;
      if (e.pulled === true) entry.pulled = true;
      if (e.edited === true) entry.edited = true;
      if (e.deleted === true) entry.deleted = true;
      if (Array.isArray(e.attachments) && e.attachments.length > 0) entry.attachments = e.attachments.slice(0, 20).map((a) => String(a).slice(0, 300));
      if (e.replyTo) entry.replyTo = String(e.replyTo).slice(0, 300);
      if (Array.isArray(e.reactions) && e.reactions.length > 0) entry.reactions = e.reactions.slice(0, 10).map((r) => String(r).slice(0, 100));
    }
    if (Array.isArray(e.images)) {
      entry.images = e.images
        .slice(0, 20)
        .map((im) => ({ src: String(im?.src ?? "").slice(0, 2000), alt: String(im?.alt ?? "").slice(0, 500) }));
    }
    if (!entry.source || entry.source === "asr") this.#fixWithVocabulary(entry);
    if (prev) {
      // The user's wording wins over anything the page or Teams sends later (other fields still update).
      if (prev.corrected) {
        Object.assign(entry, { text: prev.text, corrected: true });
        delete entry.vocab;
      }
      this.#transcript[idx] = entry;
    } else if (event.op === "add") {
      this.#transcript.push(entry);
    } else {
      return false;
    }
    return true;
  }

  /** Names and terms the user saved: fix a caption or speech-to-text row as it arrives. The wording heard is not kept; the row is flagged `vocab`. */
  #fixWithVocabulary(entry) {
    if (!this.#vocabulary) return;
    const fixed = this.#vocabulary.apply(entry.text);
    if (fixed.changed) Object.assign(entry, { text: fixed.text, vocab: true });
  }

  /** The call state (and which window carries it), recorded in meta.json. */
  setCall(call) {
    this.#call = call;
  }

  /** Add speech-to-text rows (source "asr"). */
  addAsr(entries) {
    const rows = entries.map((e) => (e.uid ? { ...e } : { ...e, uid: newUid() }));
    for (const row of rows) this.#fixWithVocabulary(row);
    this.#asr.push(...rows);
  }

  /**
   * Replace the text of one row (caption, chat, speech-to-text or screenshot caption) with what the user typed.
   * The old text is not kept anywhere. The row is flagged `corrected` so nothing rewrites it later.
   * @param {{uid?: string, index?: number, expected?: string, text: string}} req
   * @returns {{ok: true, entry: object, before: string} | {ok: false, error: string}} `before` is only for working out what the edit changed; it is not stored
   */
  editEntry(req) {
    const rows = this.merged();
    const found = findEntry(rows, req);
    if (!found.ok) return found;
    const entry = rows[found.index];
    const clean = entry.source === "note" ? cleanNoteText(req?.text) : cleanEditText(req?.text, { shot: entry.source === "shot" || entry.source === "mark" });
    if (!clean.ok) return clean;
    const before = entry.text;
    entry.text = clean.text;
    entry.corrected = true;
    delete entry.vocab;
    entry.uid ??= newUid();
    return { ok: true, entry, before };
  }

  /**
   * Add an image the user captured or pasted (PNG, JPEG or WebP, checked by its bytes) as manual-NNNN.<ext> beside the transcript,
   * with a transcript row (source "shot") at `timestamp` ms into the meeting (default: now). Kept out of #transcript like the
   * speech-to-text rows, so the caption merger's row indices stay valid; never deduplicated. Throws on a bad image.
   * @returns {object} the transcript row
   */
  addManualShot(buffer, { caption = "", timestamp = Date.now() - this.#startTime } = {}) {
    const info = checkImage(buffer);
    if (!info.ok) throw new Error(info.error);
    this.open();
    const file = nextManualName(this.#manual.map((e) => e.images[0].file), info.ext);
    writeFileAtomic(path.join(this.#dir, file), buffer);
    const entry = shotEntry({ file, caption, timestamp });
    this.#manual.push(entry);
    return entry;
  }

  /**
   * Delete one screenshot row of the running recording (by uid) with its image file and its meta.shots entry.
   * @returns {{ok: true} | {ok: false, error: string}}
   */
  removeShot(uid) {
    const at = typeof uid === "string" && uid ? this.#manual.findIndex((e) => e.uid === uid && e.source === "shot") : -1;
    if (at < 0) return { ok: false, error: "That screenshot is no longer in the recording." };
    const [entry] = this.#manual.splice(at, 1);
    const file = entry.images?.[0]?.file;
    if (typeof file === "string" && this.#dir) {
      this.#shots = this.#shots.filter((x) => x.file !== file);
      this.#shotDigests.delete(this.#digestOf.get(file)); // the same picture may be taken again
      this.#digestOf.delete(file);
      fs.rmSync(path.join(this.#dir, path.basename(file)), { force: true });
    }
    return { ok: true };
  }

  /**
   * Drop a bookmark at `timestamp` ms into the meeting (default: now) with an optional one-line label. Kept out of #transcript
   * like the images; the label can be edited later through editEntry.
   * @returns {object} the transcript row
   */
  addBookmark({ label = "", timestamp = Date.now() - this.#startTime } = {}) {
    const entry = markEntry({ label, timestamp });
    this.#marks.push(entry);
    return entry;
  }

  /** Delete one bookmark (by uid) of the running recording. @returns {{ok: true} | {ok: false, error: string}} */
  removeBookmark(uid) {
    const at = typeof uid === "string" && uid ? this.#marks.findIndex((e) => e.uid === uid) : -1;
    if (at < 0) return { ok: false, error: "That bookmark is no longer in the recording." };
    this.#marks.splice(at, 1);
    return { ok: true };
  }

  /**
   * Add a note (Markdown text the user typed) at `timestamp` ms into the meeting (default: now). A time later than what has been
   * recorded so far (plus 5 seconds) is refused. Kept out of #transcript like the images; the text can be edited through editEntry.
   * @returns {{ok: true, entry: object} | {ok: false, error: string}}
   */
  addNote({ text, author, timestamp } = {}) {
    const elapsed = Date.now() - this.#startTime;
    const at = timestamp === undefined || timestamp === null ? elapsed : Number(timestamp);
    if (!Number.isFinite(at) || at < 0) return { ok: false, error: "The time is not valid." };
    if (at > latestNoteMs(elapsed)) return { ok: false, error: "That time is later than the recording so far." };
    const made = noteEntry({ text, author, timestamp: at });
    if (!made.ok) return made;
    this.#userNotes.push(made.entry);
    return made;
  }

  /** Delete one note (by uid) of the running recording. @returns {{ok: true} | {ok: false, error: string}} */
  removeNote(uid) {
    const at = typeof uid === "string" && uid ? this.#userNotes.findIndex((e) => e.uid === uid) : -1;
    if (at < 0) return { ok: false, error: "That note is no longer in the recording." };
    this.#userNotes.splice(at, 1);
    return { ok: true };
  }

  /**
   * Attach the text read from a screenshot (ocr.js) to its row, by image file name. The text is tidied and capped again here
   * (never trusted); "" records that the image was read and held nothing, so it is not read twice. A row that was deleted
   * meanwhile is simply not found. A timed screenshot has a row only with recorder.screenshotsInline.
   * @returns {boolean} whether a row was found
   */
  setShotOcr(file, text, maxChars) {
    const entry = this.#manual.find((e) => e.source === "shot" && e.images?.[0]?.file === file);
    if (!entry) return false;
    entry.ocr = cleanOcrText(text, maxChars);
    return true;
  }

  /** Captions, chat, speech-to-text and manual image rows in time order, as written to disk. */
  merged() {
    return [...this.#transcript, ...this.#asr, ...this.#manual, ...this.#marks, ...this.#userNotes].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  }

  /** A timed screenshot was skipped because the stage showed the people grid (kept as meta.skippedCameraShots). */
  countSkippedCameraShot() {
    this.#skippedCameraShots++;
  }

  /**
   * Save a screenshot next to the transcript; returns its file name, or null when the same picture was already saved.
   * With `inline` it also gets a transcript row (source "shot", auto: true) at the same `timestamp` that meta.shots holds,
   * kept in #manual with the by-hand images. Only new screenshots get one; meta.shots stays as it always was.
   */
  addShot(jpegBuffer, timestamp, { inline = false, view } = {}) {
    const digest = crypto.createHash("sha1").update(jpegBuffer).digest("hex");
    if (this.#shotDigests.has(digest)) return null;
    this.open();
    const taken = Math.max(0, ...this.#shots.map((x) => Number(/(\d+)/.exec(String(x.file))?.[1]) || 0)); // not length + 1: a deleted one leaves a gap
    const file = `screenshot-${String(taken + 1).padStart(4, "0")}.jpg`;
    this.#digestOf.set(file, digest);
    fs.writeFileSync(path.join(this.#dir, file), jpegBuffer);
    this.#shotDigests.add(digest); // only once the file is on disk, so a failed write can be retried
    const seen = STAGE_VIEWS.has(view) ? { view } : {};
    this.#shots.push({ file: file.replaceAll("\\", "/"), elapsed: msToTimestamp(timestamp), timestamp, ...seen });
    if (inline) this.#manual.push({ ...autoShotEntry({ file, timestamp }), ...seen });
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
      ...(this.#skippedCameraShots > 0 ? { skippedCameraShots: this.#skippedCameraShots } : {}),
      bookmarks: bookmarksOf(this.#marks),
      hasAudio: this.#hasAudio,
      hasNotes: this.#notes !== "",
      hasBrief: this.#brief !== "",
      audioOffsetMs: this.#audioOffsetMs,
      summary: this.#summaryFile,
      hasAsr,
      call: this.#call,
      threads: this.threads,
      ...(this.#calendar ? { calendar: this.#calendar } : {}),
      transcript: this.merged(),
    };
  }

  /** The notes as last pulled. */
  get notes() {
    return this.#notes;
  }

  /** The meeting notes as pulled (replaces the last pull); saved as notes.md with the next checkpoint. */
  setNotes(text) {
    this.#notes = String(text ?? "").slice(0, 500000);
  }

  /** The pre-meeting brief text ("" when there is none). */
  get brief() {
    return this.#brief;
  }

  /** Add the pre-meeting brief at the top of this recording; saved as brief.md with the next checkpoint. */
  setBrief(text) {
    this.#brief = String(text ?? "").trim().slice(0, 20000);
  }

  checkpoint() {
    if (!this.#dir && this.#transcript.length === 0 && this.#asr.length === 0 && this.#manual.length === 0 && this.#marks.length === 0 && this.#userNotes.length === 0 && this.#shots.length === 0) return;
    this.open();
    writeFileAtomic(path.join(this.#dir, "transcript.md"), this.#markdown());
    if (this.#brief) writeFileAtomic(path.join(this.#dir, "brief.md"), `# Pre-meeting brief\n\n${this.#brief}\n`);
    if (this.#notes) writeFileAtomic(path.join(this.#dir, "notes.md"), `# Meeting notes\n\n${this.#notes}\n`);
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
      notes: this.#notes,
      brief: this.#brief,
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
      console.warn("[Recorder] Could not rename the recording folder", { code: error.code });
    }
  }

  /** A call nothing named (a 1:1 or ad-hoc call) is named after the others on it ("Call with Don McMullen"), else after its first words. */
  #nameFromParticipants(selfName) {
    if (this.#title) return;
    const rows = this.#transcript.filter((e) => e.source !== "asr");
    const firstText = rows.find((e) => !e.source && e.text)?.text;
    this.#title = deriveTitle({ participants: rows.map((e) => e.author), selfName, firstText });
  }

  /** Final cleanup pass (dedup) and the last write. Returns the folder, or null if nothing was recorded. */
  finalize({ selfName = "" } = {}) {
    this.#endTime = Date.now();
    this.#transcript = consolidateCaptions(this.#transcript);
    this.#nameFromParticipants(selfName);
    this.#state = "complete";
    this.#renameForLateTitle();
    if (!this.#dir && this.#transcript.length === 0 && this.#asr.length === 0 && this.#manual.length === 0 && this.#marks.length === 0 && this.#userNotes.length === 0 && this.#shots.length === 0) return null;
    this.checkpoint();
    return this.#dir;
  }
}

module.exports = { RecorderSession, sanitizeFileName, consolidateCaptions, writeFileAtomic, dateStamp };
