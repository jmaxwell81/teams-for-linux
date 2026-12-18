"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./session");
const { SHOT_FILE } = require("./snap/entry");
const { sniffImage, MAX_IMAGE_BYTES } = require("./snap/image");
const { isInsideSaveDir } = require("./search");
const { readFinishedMeta, writeTranscript } = require("./snap/store");

/**
 * Bulk crop of the screenshots of a FINISHED recording (the viewer's "Crop screenshots" dialog). The crop is a rectangle in
 * FRACTIONS of the image (0..1) so one rectangle fits images of different sizes. File names never change, so transcript.md,
 * meta.json and packs keep working. Before an image is first changed its untouched original is copied to originals/<name>
 * (never overwritten); restoreOriginals copies it back. Image decoding is injected (Electron's nativeImage.createFromBuffer)
 * so everything here runs in plain node.
 */

const MIN_FRACTION = 0.05;
const MAX_LOG = 20;
const MAX_LOG_FILES = 2000;
const ORIGINALS = "originals";
const SCOPES = ["all", "timed", "manual", "selected", "time"];
const JPEG_QUALITY = 92;

/** @returns {{ok: true, rect: {x: number, y: number, w: number, h: number}} | {ok: false, error: string}} */
function validateRect(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const [x, y, w, h] = [r.x, r.y, r.w, r.h];
  if (![x, y, w, h].every((n) => typeof n === "number" && Number.isFinite(n))) return { ok: false, error: "The crop rectangle is not valid." };
  const eps = 1e-9;
  if (x < 0 || y < 0 || x > 1 || y > 1 || x + w > 1 + eps || y + h > 1 + eps) return { ok: false, error: "The crop rectangle must lie inside the image." };
  if (w < MIN_FRACTION - eps || h < MIN_FRACTION - eps) return { ok: false, error: "The crop rectangle must be at least 5% of the image on each side." };
  return { ok: true, rect: { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) } };
}

/** The fraction rectangle as whole pixels of a width x height image: edges rounded, clamped inside, at least 1 px. */
function fractionToPixelRect(rect, width, height) {
  const edge = (a, b, size) => {
    const lo = Math.min(Math.max(Math.round(a * size), 0), size - 1);
    const hi = Math.min(Math.max(Math.round(b * size), lo + 1), size);
    return [lo, hi - lo];
  };
  const [x, w] = edge(rect.x, rect.x + rect.w, width);
  const [y, h] = edge(rect.y, rect.y + rect.h, height);
  return { x, y, width: w, height: h };
}

/** The screenshot rows of a recording, in time order: { file, ms, elapsed, kind: "timed" | "manual" }. */
function listCropImages(meta) {
  const seen = new Map();
  for (const row of Array.isArray(meta?.transcript) ? meta.transcript : []) {
    const file = row?.source === "shot" ? row.images?.[0]?.file : null;
    if (typeof file !== "string" || !SHOT_FILE.test(file) || seen.has(file)) continue;
    seen.set(file, { file, ms: Math.max(0, Math.round(Number(row.timestamp) || 0)), elapsed: String(row.elapsed ?? ""), kind: row.auto === true || /^screenshot-/.test(file) ? "timed" : "manual" });
  }
  return [...seen.values()].sort((a, b) => a.ms - b.ms);
}

/**
 * The file names a scope covers. req: { scope, files (for "selected"), fromMs, toMs (for "time"; null is open) }.
 * @returns {{ok: true, files: string[]} | {ok: false, error: string}}
 */
function selectScope(images, req) {
  const r = req && typeof req === "object" ? req : {};
  if (!SCOPES.includes(r.scope)) return { ok: false, error: "Choose which screenshots to crop." };
  let list;
  if (r.scope === "all") list = images;
  else if (r.scope === "timed" || r.scope === "manual") list = images.filter((i) => i.kind === r.scope);
  else if (r.scope === "selected") {
    const asked = new Set(Array.isArray(r.files) ? r.files.filter((f) => typeof f === "string").slice(0, 5000) : []);
    list = images.filter((i) => asked.has(i.file));
  } else {
    const bound = (v) => (v === null || v === undefined ? null : Number.isFinite(v) && v >= 0 ? v : Number.NaN);
    const from = bound(r.fromMs);
    const to = bound(r.toMs);
    if (Number.isNaN(from) || Number.isNaN(to)) return { ok: false, error: "The time range is not valid." };
    list = images.filter((i) => (from === null || i.ms >= from) && (to === null || i.ms <= to));
  }
  return { ok: true, files: list.map((i) => i.file) };
}

/** Absolute path of image `name` inside `folder` when it is a plain name this recorder writes, a regular file (no link) within the size cap; else null. */
function resolveImagePath(folder, name, dir = "") {
  if (typeof name !== "string" || name !== path.basename(name) || !SHOT_FILE.test(name)) return null;
  try {
    const root = fs.realpathSync(folder);
    const base = dir ? path.join(root, dir) : root;
    if (dir && fs.lstatSync(base).isSymbolicLink()) return null;
    const file = path.join(base, name);
    const st = fs.lstatSync(file);
    return st.isFile() && st.size > 0 && st.size <= MAX_IMAGE_BYTES ? file : null;
  } catch {
    return null;
  }
}

/** Copy images/<name> to originals/<name> once; an existing backup is never touched. @returns {boolean} true when a new backup was made, false when one existed */
function backupOnce(folder, name, src) {
  const root = fs.realpathSync(folder);
  const dir = path.join(root, ORIGINALS);
  if (fs.existsSync(dir) ? fs.lstatSync(dir).isSymbolicLink() : false) throw new Error("originals is a link");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name);
  try {
    fs.lstatSync(dest);
    return false;
  } catch {
    // no backup yet
  }
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  return true;
}

/** Add `entry` to a cropLog, keeping the newest MAX_LOG entries. */
function boundCropLog(log, entry) {
  return [...(Array.isArray(log) ? log : []), entry].slice(-MAX_LOG);
}

/** Take `restored` file names out of a cropLog; an entry with no file left goes. */
function trimCropLog(log, restored) {
  const gone = new Set(restored);
  return (Array.isArray(log) ? log : []).flatMap((e) => {
    const files = Array.isArray(e?.files) ? e.files.filter((f) => !gone.has(f)) : [];
    return files.length > 0 ? [{ ...e, files }] : [];
  });
}

/** The file names that have a backup in originals/. */
function listBackups(folder) {
  try {
    const dir = path.join(fs.realpathSync(folder), ORIGINALS);
    if (fs.lstatSync(dir).isSymbolicLink()) return [];
    return fs.readdirSync(dir).filter((n) => SHOT_FILE.test(n) && resolveImagePath(folder, n, ORIGINALS));
  } catch {
    return [];
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function cropOne({ folder, name, rect, createFromBuffer }) {
  const file = resolveImagePath(folder, name);
  if (!file) return "skipped";
  const buf = fs.readFileSync(file);
  const kind = sniffImage(buf)?.type;
  if (kind !== "png" && kind !== "jpeg") return "skipped"; // webp cannot be written back by nativeImage
  const img = createFromBuffer(buf);
  if (!img || img.isEmpty()) return "failed";
  const { width, height } = img.getSize();
  const px = fractionToPixelRect(rect, width, height);
  if (px.width === width && px.height === height) return "skipped";
  const out = img.crop(px);
  const bytes = kind === "png" ? out.toPNG() : out.toJPEG(JPEG_QUALITY);
  if (!bytes || bytes.length === 0) return "failed";
  backupOnce(folder, name, file);
  writeFileAtomic(file, bytes);
  return "cropped";
}

/**
 * Crop every image of the scope. Writes meta.json (cropLog, `ocr` cleared on the cropped rows so the text can be read again) and
 * transcript.md through the shared writeTranscript. @returns {Promise<{ok: true, cropped: number, skipped: number, failed: number, files: string[]} | {ok: false, error: string}>}
 */
async function applyCrop({ folder, saveDir, req, createFromBuffer, now = Date.now }) {
  try {
    const checked = validateRect(req?.rect);
    if (!checked.ok) return checked;
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const scope = selectScope(listCropImages(got.meta), req);
    if (!scope.ok) return scope;
    if (scope.files.length === 0) return { ok: false, error: "No screenshots are in that selection." };
    const done = [];
    let skipped = 0;
    let failed = 0;
    for (const [i, name] of scope.files.entries()) {
      let result;
      try {
        result = cropOne({ folder, name, rect: checked.rect, createFromBuffer });
      } catch {
        result = "failed";
      }
      if (result === "cropped") done.push(name);
      else if (result === "skipped") skipped++;
      else failed++;
      if (i % 8 === 7) await tick();
    }
    if (done.length > 0) {
      const fresh = readFinishedMeta({ folder, saveDir }); // re-read: the row text may have been edited meanwhile
      if (!fresh.ok) return fresh;
      const set = new Set(done);
      for (const row of fresh.meta.transcript) if (row?.source === "shot" && set.has(row.images?.[0]?.file)) delete row.ocr;
      fresh.meta.cropLog = boundCropLog(fresh.meta.cropLog, { at: new Date(now()).toISOString(), scope: req.scope, rect: checked.rect, files: done.slice(0, MAX_LOG_FILES) });
      writeTranscript(folder, fresh.meta, fresh.meta.transcript, Number.isFinite(fresh.meta.startTime) ? fresh.meta.startTime : Date.parse(fresh.meta.recordedAt));
    }
    return { ok: true, cropped: done.length, skipped, failed, files: done };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Copy the backups of the scope back over the images (all of them for scope "all"). @returns {Promise<{ok: true, restored: number, skipped: number, failed: number} | {ok: false, error: string}>} */
async function restoreOriginals({ folder, saveDir, req }) {
  try {
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const scope = selectScope(listCropImages(got.meta), req);
    if (!scope.ok) return scope;
    const restored = [];
    let skipped = 0;
    let failed = 0;
    for (const [i, name] of scope.files.entries()) {
      const src = resolveImagePath(folder, name, ORIGINALS);
      const dest = resolveImagePath(folder, name);
      if (!src || !dest) {
        skipped++;
        continue;
      }
      try {
        writeFileAtomic(dest, fs.readFileSync(src));
        restored.push(name);
      } catch {
        failed++;
      }
      if (i % 8 === 7) await tick();
    }
    if (restored.length > 0) {
      const fresh = readFinishedMeta({ folder, saveDir });
      if (!fresh.ok) return fresh;
      const set = new Set(restored);
      for (const row of fresh.meta.transcript) if (row?.source === "shot" && set.has(row.images?.[0]?.file)) delete row.ocr;
      fresh.meta.cropLog = trimCropLog(fresh.meta.cropLog, restored);
      if (fresh.meta.cropLog.length === 0) delete fresh.meta.cropLog;
      writeTranscript(folder, fresh.meta, fresh.meta.transcript, Number.isFinite(fresh.meta.startTime) ? fresh.meta.startTime : Date.parse(fresh.meta.recordedAt));
    }
    return { ok: true, restored: restored.length, skipped, failed };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** What the dialog needs: the images (kind, time), which have a backup, and the number of logged crops. */
function cropInfo({ folder, saveDir }) {
  try {
    if (!isInsideSaveDir(saveDir, folder)) return { ok: false, error: "That recording is not in the recordings folder." };
    const got = readFinishedMeta({ folder, saveDir });
    if (!got.ok) return got;
    const backups = new Set(listBackups(folder));
    const images = listCropImages(got.meta).filter((i) => resolveImagePath(folder, i.file)).map((i) => ({ ...i, original: backups.has(i.file) }));
    return { ok: true, images, hasOriginals: images.some((i) => i.original), cropCount: Array.isArray(got.meta.cropLog) ? got.meta.cropLog.length : 0 };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = { MIN_FRACTION, MAX_LOG, SCOPES, validateRect, fractionToPixelRect, listCropImages, selectScope, resolveImagePath, backupOnce, boundCropLog, trimCropLog, listBackups, applyCrop, restoreOriginals, cropInfo };
