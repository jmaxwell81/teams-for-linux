"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./session");

const DAY_MS = 86400000;
const AUDIO = /^audio(-\d+)?\.webm$/;
const SHOT = /^screenshot-\d+\.(jpg|jpeg|png|webp)$/;

/** Bytes in a recording folder: all of it, and the audio and interval screenshots that a media prune removes. */
function folderUsage(dir) {
  const use = { totalBytes: 0, audioBytes: 0, screenshotBytes: 0 };
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return use;
  }
  for (const name of names) {
    let size;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (!st.isFile()) continue;
      size = st.size;
    } catch {
      continue;
    }
    use.totalBytes += size;
    if (AUDIO.test(name)) use.audioBytes += size;
    else if (SHOT.test(name)) use.screenshotBytes += size;
  }
  return use;
}

/**
 * Which recordings a prune would touch. Pure: `records` are
 * {dir, state, startTime, endTime, starred, busy, totalBytes, audioBytes, screenshotBytes}; `busy` is true for the recording in
 * progress and for one whose summary is queued, running or still to come.
 * Never selected: days <= 0 (keep forever), state other than "complete", busy, starred when keepStarred, a recording with no
 * known date, one younger than `days`, and (media scope) one with no media left to remove.
 * @param {object[]} records
 * @param {{days: number, scope?: "media"|"folder", keepAudio?: boolean, keepStarred?: boolean, now?: number}} o
 * @returns {Array<{dir: string, action: "media"|"folder", bytes: number}>}
 */
function selectPrunable(records, { days, scope = "media", keepAudio = false, keepStarred = true, now = Date.now() }) {
  const maxAge = Number(days) * DAY_MS;
  if (!(maxAge > 0)) return [];
  const out = [];
  for (const r of records) {
    if (r.state !== "complete" || r.busy) continue;
    if (keepStarred && r.starred) continue;
    const when = Number(r.endTime) || Number(r.startTime);
    if (!when || now - when < maxAge) continue;
    if (scope === "folder") {
      out.push({ dir: r.dir, action: "folder", bytes: r.totalBytes || 0 });
      continue;
    }
    const bytes = (r.screenshotBytes || 0) + (keepAudio ? 0 : r.audioBytes || 0);
    if (bytes > 0) out.push({ dir: r.dir, action: "media", bytes });
  }
  return out;
}

/**
 * Every recording under saveDir as selectPrunable wants it. `isBusy(dir, meta)` says whether the folder is being recorded or
 * summarized (or waits for a summary).
 */
function readRetentionRecords(saveDir, isBusy = () => false) {
  let folders;
  try {
    folders = fs.readdirSync(saveDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  const out = [];
  for (const f of folders) {
    const dir = path.join(saveDir, f.name);
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
      const startTime = Number(meta.startTime) || Date.parse(meta.recordedAt) || 0;
      out.push({ dir, state: meta.state, startTime, endTime: Number(meta.endTime) || 0, starred: meta.starred === true, busy: Boolean(isBusy(dir, meta)), ...folderUsage(dir) });
    } catch {
      // not a recording folder
    }
  }
  return out;
}

/** Whole save folder and each recording's size, for the viewer. */
function totalUsage(saveDir) {
  const records = readRetentionRecords(saveDir);
  return { count: records.length, bytes: records.reduce((n, r) => n + r.totalBytes, 0) };
}

/**
 * Delete what `items` (from selectPrunable) name. Each folder is a direct child of saveDir with a meta.json, and is read again
 * here: one that is not "complete" is left alone. A media prune keeps transcript, summary and the images added by hand, and
 * records `prunedAt` in meta.json.
 * @returns {{pruned: number, bytes: number}}
 */
function applyPrune(saveDir, items, { keepAudio = false } = {}) {
  const root = path.resolve(saveDir);
  let pruned = 0;
  let bytes = 0;
  for (const item of items) {
    const dir = path.resolve(item.dir);
    if (path.dirname(dir) !== root) continue;
    try {
      const metaFile = path.join(dir, "meta.json");
      const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
      if (meta.state !== "complete") continue;
      if (item.action === "folder") {
        fs.rmSync(dir, { recursive: true, force: true });
      } else {
        for (const name of fs.readdirSync(dir)) {
          if (SHOT.test(name) || (!keepAudio && AUDIO.test(name))) fs.rmSync(path.join(dir, name), { force: true });
        }
        meta.shots = [];
        if (!keepAudio) meta.hasAudio = false;
        meta.prunedAt = new Date().toISOString();
        writeFileAtomic(metaFile, JSON.stringify(meta, null, 2));
      }
      pruned++;
      bytes += item.bytes || 0;
    } catch (error) {
      console.warn("[Recorder] Retention could not prune a recording", { code: error.code });
    }
  }
  return { pruned, bytes };
}

/** Star (pin) a finished recording so keepStarred exempts it. A recording in progress is refused. */
function setStarred(dir, starred) {
  try {
    const file = path.join(dir, "meta.json");
    const meta = JSON.parse(fs.readFileSync(file, "utf8"));
    if (meta.state === "recording") return { ok: false, error: "This recording is still in progress." };
    if (starred) meta.starred = true;
    else delete meta.starred;
    writeFileAtomic(file, JSON.stringify(meta, null, 2));
    return { ok: true, starred: Boolean(starred) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = { selectPrunable, readRetentionRecords, folderUsage, totalUsage, applyPrune, setStarred };
