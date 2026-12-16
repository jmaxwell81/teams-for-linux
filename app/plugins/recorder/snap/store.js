"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("../session");
const { buildMarkdown } = require("../markdown");
const { isInsideSaveDir } = require("../search");
const { checkImage } = require("./image");
const { shotEntry, nextManualName, SHOT_FILE } = require("./entry");
const { newUid, cleanEditText, findEntry } = require("../edit");

function insideReal(saveDir, folder) {
  try {
    return isInsideSaveDir(fs.realpathSync(saveDir), fs.realpathSync(folder));
  } catch {
    return false;
  }
}

/** Rewrite meta.json and transcript.md of a finished recording with `transcript`, each atomically. */
function writeTranscript(folder, meta, transcript, start) {
  let notes = "";
  try {
    notes = fs.readFileSync(path.join(folder, "notes.md"), "utf8").replace(/^# [^\n]*\n+/, ""); // pulled notes stay in the transcript after an edit
  } catch {
    // none pulled
  }
  writeFileAtomic(path.join(folder, "meta.json"), JSON.stringify({ ...meta, transcript }, null, 2));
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
    const clean = cleanEditText(text, { shot: entry.source === "shot" });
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

module.exports = { addToFinishedRecording, editInFinishedRecording, removeShotFromFinishedRecording };
