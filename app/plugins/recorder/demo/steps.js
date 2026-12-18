"use strict";

const { SHOT_FILE } = require("../snap/entry");
const { listPackImages } = require("../meetingPack");
const { averageHash, hammingDistance } = require("../imageHash");
const { msToTimestamp } = require("../format");

// Demo steps: which screenshots of a recording become steps, and what was said around each. Pure; the picture hash is injected
// (the default decoder, which needs Electron's nativeImage, lives in hashFile below).

const HASH_SIZE = 16; // 16x16 average hash = 256 bits
const DUP_BITS = 6; // at most this many differing bits and two pictures count as the same step
const MAX_STEP_TEXT = 2500;
const MAX_OCR = 800;
const MIN_STEPS = 3;
const MAX_STEPS = 40;

/** Every screenshot of a recording, oldest first: { index, file, timestampMs, elapsed, auto }. Images of archived chats are left out. */
function listShots(meta) {
  return listPackImages(meta)
    .filter((i) => SHOT_FILE.test(i.file))
    .map((i, index) => ({ index, file: i.file, timestampMs: i.ms, elapsed: i.elapsed, auto: i.kind === "interval" }));
}

/** The default range: exactly the first and the last screenshot. */
function defaultRange(shots) {
  return shots.length === 0 ? { startMs: 0, endMs: 0 } : { startMs: shots[0].timestampMs, endMs: shots.at(-1).timestampMs };
}

/**
 * Check the range and the other numbers of a generate request.
 * @returns {{ok: true, range: {startMs: number, endMs: number}, maxSteps: number, title: string} | {ok: false, error: string}}
 */
function normalizeRequest(req, { durationMs, shots }) {
  const r = req && typeof req === "object" ? req : {};
  const { startMs, endMs } = r.range ?? {};
  if (!Number.isInteger(startMs) || !Number.isInteger(endMs) || startMs < 0 || endMs < startMs) return { ok: false, error: "The time range is not valid." };
  const limit = Math.max(Number(durationMs) || 0, shots.at(-1)?.timestampMs ?? 0) + 1000;
  if (endMs > limit) return { ok: false, error: "The time range reaches past the end of the recording." };
  if (!Number.isInteger(r.maxSteps) || r.maxSteps < MIN_STEPS || r.maxSteps > MAX_STEPS) return { ok: false, error: `Steps must be a number from ${MIN_STEPS} to ${MAX_STEPS}.` };
  if (r.title !== undefined && typeof r.title !== "string") return { ok: false, error: "The title is not valid." };
  const title = String(r.title ?? "").replaceAll(/\s+/g, " ").trim();
  if (title.length > 120) return { ok: false, error: "The title is longer than 120 characters." };
  if (!shots.some((s) => s.timestampMs >= startMs && s.timestampMs <= endMs)) return { ok: false, error: "There is no screenshot in that time range. Widen the range." };
  return { ok: true, range: { startMs, endMs }, maxSteps: r.maxSteps, title };
}

/** `n` indexes out of 0..total-1, evenly spread, the first and the last always among them. */
function spread(total, n) {
  if (n >= total) return Array.from({ length: total }, (_, i) => i);
  if (n <= 1) return [0];
  const out = new Set();
  for (let i = 0; i < n; i++) out.add(Math.round((i * (total - 1)) / (n - 1)));
  return [...out].sort((a, b) => a - b);
}

/**
 * Choose at most `maxSteps` key screenshots inside the range: the first and the last stay, a picture that looks like the one kept
 * before it is dropped, and when more remain than allowed they are spread evenly over the time.
 * @param {object} p
 * @param {{file: string, timestampMs: number}[]} p.shots - every screenshot, oldest first
 * @param {{startMs: number, endMs: number}} p.range
 * @param {number} p.maxSteps
 * @param {(file: string) => Promise<bigint|null>} p.hashOf - null: unreadable, treated as different from everything
 * @param {AbortSignal} [p.signal]
 */
async function selectSteps({ shots, range, maxSteps, hashOf, signal }) {
  const inRange = shots.filter((s) => s.timestampMs >= range.startMs && s.timestampMs <= range.endMs);
  if (inRange.length === 0) return [];
  const hashes = [];
  for (const s of inRange) {
    signal?.throwIfAborted();
    hashes.push(await hashOf(s.file).catch(() => null));
  }
  const same = (a, b) => a !== null && b !== null && hammingDistance(a, b) <= DUP_BITS;
  const kept = [0];
  for (let i = 1; i < inRange.length; i++) {
    const prev = kept.at(-1);
    const last = i === inRange.length - 1;
    if (!same(hashes[prev], hashes[i])) kept.push(i);
    else if (last && kept.length > 1) kept[kept.length - 1] = i; // the end state of the same picture stands in for its earlier look
  }
  return spread(kept.length, maxSteps).map((k) => inRange[kept[k]]);
}

const clean = (v) => String(v ?? "").replaceAll(/\p{Cc}/gu, " ").replaceAll(/\s+/g, " ").trim();

/**
 * Attach to every step the lines said or written from its time until the next step's time (the last one until the range ends):
 * spoken rows, notes and bookmarks, never other screenshots; about 2500 characters at most. Plus the text read from the picture.
 * @param {object} meta - meta.json
 * @param {object[]} steps - selected shots
 * @param {{startMs: number, endMs: number}} range
 * @returns {{file: string, timestampMs: number, elapsed: string, auto: boolean, lines: {elapsed: string, author: string, text: string, kind: string}[], text: string, ocr: string}[]}
 */
function gatherContext(meta, steps, range) {
  const rows = (Array.isArray(meta?.transcript) ? meta.transcript : []).filter((r) => r && Number.isFinite(r.timestamp));
  const ocrOf = new Map();
  for (const s of Array.isArray(meta?.shots) ? meta.shots : []) if (typeof s?.ocr === "string" && s.ocr.trim()) ocrOf.set(s.file, s.ocr);
  for (const r of rows) {
    if (r.source !== "shot" || typeof r.ocr !== "string" || !r.ocr.trim()) continue;
    for (const im of Array.isArray(r.images) ? r.images : []) if (typeof im?.file === "string") ocrOf.set(im.file, r.ocr);
  }
  const spoken = rows
    .filter((r) => r.source !== "shot")
    .map((r) => {
      const kind = r.source === "note" ? "note" : r.source === "mark" ? "bookmark" : "speech";
      return { timestampMs: r.timestamp, elapsed: clean(r.elapsed) || msToTimestamp(r.timestamp), author: clean(r.author), text: clean(r.text) || (kind === "bookmark" ? "(flagged this moment)" : ""), kind };
    })
    .filter((l) => l.text);
  return steps.map((step, i) => {
    const from = step.timestampMs;
    const until = i + 1 < steps.length ? steps[i + 1].timestampMs : Math.max(range.endMs + 1, from + 1);
    const lines = [];
    let used = 0;
    for (const l of spoken) {
      if (l.timestampMs < from || l.timestampMs >= until) continue;
      const room = MAX_STEP_TEXT - used;
      if (room < 20) break;
      const text = l.text.slice(0, room);
      lines.push({ elapsed: l.elapsed, author: l.author, text, kind: l.kind });
      used += text.length + l.author.length + 12;
    }
    const joined = lines.map((l) => `[${l.elapsed}] ${l.kind === "speech" ? (l.author ? `${l.author}: ` : "") : `(${l.kind}) `}${l.text}`).join("\n");
    return { file: step.file, timestampMs: step.timestampMs, elapsed: step.elapsed, auto: step.auto, lines, text: joined, ocr: clean(ocrOf.get(step.file)).slice(0, MAX_OCR) };
  });
}

/** The default picture hasher: a 16x16 average hash of the decoded image (Electron). */
function hashFile(file) {
  const { nativeImage } = require("electron");
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return Promise.resolve(null);
  const bmp = img.resize({ width: HASH_SIZE, height: HASH_SIZE, quality: "good" }).toBitmap();
  return Promise.resolve(averageHash(bmp, HASH_SIZE, HASH_SIZE));
}

module.exports = { listShots, defaultRange, normalizeRequest, selectSteps, gatherContext, hashFile, spread, MIN_STEPS, MAX_STEPS, MAX_STEP_TEXT, DUP_BITS };
