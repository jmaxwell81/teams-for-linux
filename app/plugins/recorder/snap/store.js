"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("../session");
const { buildMarkdown } = require("../markdown");
const { isInsideSaveDir } = require("../search");
const { checkImage } = require("./image");
const { shotEntry, nextManualName, SHOT_FILE } = require("./entry");
const { newUid, cleanEditText, findEntry } = require("../edit");
const { cleanOcrText } = require("../ocr");
const { markEntry, bookmarksOf } = require("../bookmarks");
const { noteEntry, cleanNoteText, latestNoteMs } = require("../notes");

function insideReal(saveDir, folder) {
  try {
    return isInsideSaveDir(fs.realpathSync(saveDir), fs.realpathSync(folder));
  } catch {
    return false;
  }
}

/** Rewrite meta.json and transcript.md of a finished recording with `transcript`, each atomically. */
function writeTranscript(folder, meta, transcript, start) {
  let brief = "";
  try {
    brief = fs.readFileSync(path.join(folder, "brief.md"), "utf8").replace(/^# [^\n]*\n+/, ""); // the pre-meeting brief stays at the top after an edit
  } catch {
    // no brief
  }
  let notes = "";
  try {
    notes = fs.readFileSync(path.join(folder, "notes.md"), "utf8").replace(/^# [^\n]*\n+/, ""); // pulled notes stay in the transcript after an edit
  } catch {
    // none pulled
  }
  writeFileAtomic(path.join(folder, "meta.json"), JSON.stringify({ ...meta, bookmarks: bookmarksOf(transcript), transcript }, null, 2));
  writeFileAtomic(
    path.join(folder, "transcript.md"),
    buildMarkdown({
      transcript,
      title: meta.title,
      duration: meta.duration,
      recordedAt: Number.isFinite(start) ? start : meta.recordedAt,
      shotCount: Array.isArray(meta.shots) ? meta.shots.length : 0,
      screenshotIntervalSec: meta.settings?.screenshotIntervalSec,
      notes,
      brief,
    }),
  );
}

/** True when `file` exists and is a link: a rewrite must never go through one. */
function isLink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Replace the text of one row of a FINISHED recording (see edit.js for how the row is found and the text is checked)
 * and rewrite meta.json and transcript.md. The old text is not kept. summary.md is not touched. Refuses a folder
 * outside the save dir (also through a link), a running recording, chat archives and files that are links.
 * @returns {{ok: true, entry: object, transcript: object[]} | {ok: false, error: string}}
 */
function editInFinishedRecording({ folder, saveDir, uid, index, expected, text }) {
  if (!isInsideSaveDir(saveDir, folder) || !insideReal(saveDir, folder)) return { ok: false, error: "That recording is not in the recordings folder." };
  try {
    const metaFile = path.join(folder, "meta.json");
    if (["meta.json", "meta.json.tmp", "transcript.md", "transcript.md.tmp"].some((f) => isLink(path.join(folder, f)))) return { ok: false, error: "That recording cannot be edited." };
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    if (!Array.isArray(meta.transcript)) return { ok: false, error: "meta.json has no transcript." };
    if (meta.state === "recording") return { ok: false, error: "This recording is still in progress." };
    if (meta.kind === "chat") return { ok: false, error: "Chat archives cannot be edited." };
    const found = findEntry(meta.transcript, { uid, index, expected });
    if (!found.ok) return found;
    const entry = meta.transcript[found.index];
    const clean = entry.source === "note" ? cleanNoteText(text) : cleanEditText(text, { shot: entry.source === "shot" || entry.source === "mark" });
    if (!clean.ok) return clean;
    const before = entry.text;
    entry.text = clean.text;
    entry.corrected = true;
    delete entry.vocab;
    entry.uid ??= newUid();
    const start = Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt);
    writeTranscript(folder, meta, meta.transcript, start);
    return { ok: true, entry, transcript: meta.transcript, before };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Add an image to a FINISHED recording: write manual-NNNN.<ext> beside the transcript, append the row to meta.json
 * (kept in time order) and rebuild transcript.md. The row's time is `now` minus the recording's start, so it sorts after
 * the meeting. Refuses a folder outside the save dir, a running recording and chat archives; nothing existing is dropped.
 * @returns {{ok: true, file: string, entry: object, transcript: object[]} | {ok: false, error: string}}
 */
function addToFinishedRecording({ folder, saveDir, buffer, caption = "", now = Date.now() }) {
  if (!isInsideSaveDir(saveDir, folder) || !insideReal(saveDir, folder)) return { ok: false, error: "That recording is not in the recordings folder." };
  const info = checkImage(buffer);
  if (!info.ok) return info;
  try {
    const metaFile = path.join(folder, "meta.json");
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    if (!Array.isArray(meta.transcript)) return { ok: false, error: "meta.json has no transcript." };
    if (meta.state === "recording") return { ok: false, error: "This recording is still in progress." };
    if (meta.kind === "chat") return { ok: false, error: "Images can be added to meeting recordings, not chat archives." };
    const start = Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt);
    const taken = [...fs.readdirSync(folder), ...meta.transcript.flatMap((e) => (Array.isArray(e.images) ? e.images.map((i) => i?.file) : []))];
    const file = nextManualName(taken.filter(Boolean), info.ext);
    if (!SHOT_FILE.test(file)) return { ok: false, error: "Could not name the image." };
    const entry = shotEntry({ file, caption, timestamp: now - (Number.isFinite(start) ? start : now) });
    writeFileAtomic(path.join(folder, file), buffer);
    const transcript = [...meta.transcript, entry].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    writeTranscript(folder, meta, transcript, start);
    return { ok: true, file, entry, transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Remove one screenshot row (by uid) of a FINISHED recording: the row, its entry in meta.shots and the image file
 * (only a name this recorder writes, never through a link). Same folder rules as editInFinishedRecording.
 * @returns {{ok: true, transcript: object[]} | {ok: false, error: string}}
 */
function removeShotFromFinishedRecording({ folder, saveDir, uid }) {
  if (!isInsideSaveDir(saveDir, folder) || !insideReal(saveDir, folder)) return { ok: false, error: "That recording is not in the recordings folder." };
  try {
    if (["meta.json", "meta.json.tmp", "transcript.md", "transcript.md.tmp"].some((f) => isLink(path.join(folder, f)))) return { ok: false, error: "That recording cannot be edited." };
    const meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
    if (!Array.isArray(meta.transcript)) return { ok: false, error: "meta.json has no transcript." };
    if (meta.state === "recording") return { ok: false, error: "This recording is still in progress." };
    if (meta.kind === "chat") return { ok: false, error: "Chat archives cannot be edited." };
    const at = typeof uid === "string" && uid ? meta.transcript.findIndex((e) => e?.uid === uid && e.source === "shot") : -1;
    if (at < 0) return { ok: false, error: "That screenshot is no longer in the recording." };
    const file = meta.transcript[at].images?.[0]?.file;
    const transcript = meta.transcript.filter((_, i) => i !== at);
    if (typeof file === "string" && SHOT_FILE.test(file)) {
      if (Array.isArray(meta.shots)) meta.shots = meta.shots.filter((x) => x?.file !== file);
      const target = path.join(folder, file);
      if (!isLink(target)) fs.rmSync(target, { force: true });
    }
    const start = Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt);
    writeTranscript(folder, meta, transcript, start);
    return { ok: true, transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Add a bookmark to a FINISHED recording at `timestamp` ms into it (the viewer passes the playhead); rows stay in time order.
 * Same folder rules as the other edits. @returns {{ok: true, entry: object, transcript: object[]} | {ok: false, error: string}}
 */
function addBookmarkToFinishedRecording({ folder, saveDir, label = "", timestamp = 0 }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const { meta } = got;
    const entry = markEntry({ label, timestamp });
    const transcript = [...meta.transcript, entry].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    writeTranscript(folder, meta, transcript, Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt));
    return { ok: true, entry, transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Remove one bookmark (by uid) of a FINISHED recording. @returns {{ok: true, transcript: object[]} | {ok: false, error: string}} */
function removeBookmarkFromFinishedRecording({ folder, saveDir, uid }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const { meta } = got;
    const at = typeof uid === "string" && uid ? meta.transcript.findIndex((e) => e?.uid === uid && e.source === "mark") : -1;
    if (at < 0) return { ok: false, error: "That bookmark is no longer in the recording." };
    const transcript = meta.transcript.filter((_, i) => i !== at);
    writeTranscript(folder, meta, transcript, Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt));
    return { ok: true, transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Add a note (Markdown text) to a FINISHED recording at `timestamp` ms into it. The row goes after every row with the same or an
 * earlier time (stable order). A time later than the recording's length plus 5 seconds is refused. Same folder rules as the other edits.
 * @returns {{ok: true, entry: object, transcript: object[]} | {ok: false, error: string}}
 */
function addNoteToFinishedRecording({ folder, saveDir, text, author, timestamp = 0 }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const { meta } = got;
    const at = Number(timestamp);
    if (!Number.isFinite(at) || at < 0) return { ok: false, error: "The time is not valid." };
    if (Number.isFinite(meta.duration) && at > latestNoteMs(meta.duration)) return { ok: false, error: "That time is later than the recording." };
    const made = noteEntry({ text, author, timestamp: at });
    if (!made.ok) return made;
    const transcript = [...meta.transcript, made.entry].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    writeTranscript(folder, meta, transcript, Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt));
    return { ok: true, entry: made.entry, transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Remove one note (by uid) of a FINISHED recording. @returns {{ok: true, transcript: object[]} | {ok: false, error: string}} */
function removeNoteFromFinishedRecording({ folder, saveDir, uid }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const { meta } = got;
    const at = typeof uid === "string" && uid ? meta.transcript.findIndex((e) => e?.uid === uid && e.source === "note") : -1;
    if (at < 0) return { ok: false, error: "That note is no longer in the recording." };
    const transcript = meta.transcript.filter((_, i) => i !== at);
    writeTranscript(folder, meta, transcript, Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt));
    return { ok: true, transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** meta.json of a FINISHED meeting recording inside the save dir (also through a link), or why not. Used by the OCR functions below. */
function readFinishedMeta({ folder, saveDir }) {
  if (!isInsideSaveDir(saveDir, folder) || !insideReal(saveDir, folder)) return { ok: false, error: "That recording is not in the recordings folder." };
  if (["meta.json", "meta.json.tmp", "transcript.md", "transcript.md.tmp"].some((f) => isLink(path.join(folder, f)))) return { ok: false, error: "That recording cannot be edited." };
  const meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
  if (!Array.isArray(meta.transcript)) return { ok: false, error: "meta.json has no transcript." };
  if (meta.state === "recording") return { ok: false, error: "This recording is still in progress." };
  if (meta.kind === "chat") return { ok: false, error: "Chat archives have no screenshots." };
  return { ok: true, meta };
}

/** The image of a screenshot row when it is a name this recorder writes, exists in `folder` and is not a link; else null. */
function shotImageFile(folder, entry) {
  const file = entry?.source === "shot" ? entry.images?.[0]?.file : null;
  if (typeof file !== "string" || !SHOT_FILE.test(file)) return null;
  const target = path.join(folder, file);
  return fs.existsSync(target) && !isLink(target) ? file : null;
}

/**
 * The screenshots of a FINISHED recording that have not been read yet (no `ocr` field; "" counts as read). Same folder rules as the edits.
 * @returns {{ok: true, files: string[], total: number} | {ok: false, error: string}} `total` is every screenshot with an image
 */
function listUnreadScreenshots({ folder, saveDir }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const rows = got.meta.transcript.filter((e) => shotImageFile(folder, e));
    return { ok: true, files: rows.filter((e) => typeof e.ocr !== "string").map((e) => e.images[0].file), total: rows.length };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Store text read from screenshots (ocr.js) of a FINISHED recording: re-reads meta.json, sets `ocr` on the rows that own each image
 * file (tidied and capped again here), and rewrites meta.json and transcript.md. A row deleted meanwhile is skipped, and rows edited
 * meanwhile are kept because the file is read fresh.
 * @param {{folder: string, saveDir: string, results: {file: string, text: string}[], maxChars?: number}} req
 * @returns {{ok: true, changed: number, transcript: object[]} | {ok: false, error: string}}
 */
function setOcrInFinishedRecording({ folder, saveDir, results, maxChars }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const { meta } = got;
    let changed = 0;
    for (const { file, text } of Array.isArray(results) ? results : []) {
      const entry = meta.transcript.find((e) => e?.source === "shot" && e.images?.[0]?.file === file);
      if (!entry || !SHOT_FILE.test(file)) continue;
      entry.ocr = cleanOcrText(text, maxChars);
      changed++;
    }
    if (changed > 0) writeTranscript(folder, meta, meta.transcript, Number.isFinite(meta.startTime) ? meta.startTime : Date.parse(meta.recordedAt));
    return { ok: true, changed, transcript: meta.transcript };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = { readFinishedMeta, writeTranscript, addBookmarkToFinishedRecording, removeBookmarkFromFinishedRecording, addNoteToFinishedRecording, removeNoteFromFinishedRecording, addToFinishedRecording, editInFinishedRecording, removeShotFromFinishedRecording, listUnreadScreenshots, setOcrInFinishedRecording };
