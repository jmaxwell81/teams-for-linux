// dedup.js - transcript consolidation, ported from the Teams Meeting Documenter
// Chrome extension (dedup.js). It has no browser or Electron dependency, so
// the renderer tool (live merge) and the main-process builder (final cleanup)
// share it as a plain CommonJS module.
//
// Teams live captions re-emit the same utterance many times as words appear,
// and then "finalize" it as one or more re-punctuated sentences:
//
//   [09:16] Joey: Like what do you actually want us to do like this this isn't a meeting
//   [09:20] Joey: Like, what do you actually want us to do like this?
//   [09:20] Joey: This isn't a meeting to talk about planning stop calling it that
//   [09:23] Joey: This isn't a meeting to talk about planning.
//
// consolidateTranscript() merges consecutive same-author entries by comparing
// normalized word tokens (case- and punctuation-insensitive):
//   (a) new is wholly contained in the accumulated text  -> drop it (duplicate)
//   (b) accumulated is wholly contained in the new text   -> keep the longer one
//   (c) the tail of accumulated overlaps the head of new  -> append the remainder
//   (d) near-duplicate re-emit                            -> keep the better text
//
// It is conservative: different speakers never merge, and a boundary overlap
// must be at least MIN_BOUNDARY_OVERLAP words so unrelated sentences that share
// one common word are not glued together.

"use strict";

function tokenize(text) {
  return String(text == null ? "" : text)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, norm: raw.toLowerCase().replaceAll(/[^a-z0-9']/g, "") }))
    .filter((t) => t.norm.length > 0); // drop pure-punctuation tokens for comparison
}

// true if `needle` (array of norm strings) appears as a contiguous run in `hay`
function isContiguousSubsequence(hay, needle) {
  if (needle.length === 0) return true;
  if (needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

// Length of the longest common subsequence of two normalized-token arrays.
function lcsLen(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 0;
  let prev = new Array(n + 1).fill(0);
  let cur = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
    cur.fill(0);
  }
  return prev[n];
}

// Sorensen-Dice-style similarity over the LCS: 2*LCS / (|a|+|b|), in [0,1].
function similarityRatio(aNorm, bNorm) {
  if (!aNorm.length && !bNorm.length) return 1;
  if (!aNorm.length || !bNorm.length) return 0;
  return (2 * lcsLen(aNorm, bNorm)) / (aNorm.length + bNorm.length);
}

// True when two captions are the SAME utterance re-emitted with different
// casing / punctuation / contractions / number formatting. Very short
// utterances must match exactly so unrelated one-word lines ("Yeah" / "Okay")
// are never fuzzily merged.
function isNearDuplicate(aNorm, bNorm, threshold = 0.7) {
  const minLen = Math.min(aNorm.length, bNorm.length);
  if (minLen < 3) return aNorm.join(" ") === bNorm.join(" ");
  // Cheap exact upper bound on the Dice score (LCS <= minLen): skip the
  // O(m*n) LCS when even the best case cannot reach the threshold.
  if ((2 * minLen) / (aNorm.length + bNorm.length) < threshold) return false;
  return similarityRatio(aNorm, bNorm) >= threshold;
}

// "Quality" heuristic: the finalized caption has punctuation and capitalization.
function captionQuality(s) {
  const str = String(s == null ? "" : s);
  const punct = (str.match(/[.,?!;:]/g) || []).length;
  const upper = (str.match(/[A-Z]/g) || []).length;
  return punct * 2 + upper;
}

// Of two near-duplicate captions, return the more "finalized" one (more
// punctuation/capitalization; ties broken toward the longer / later text).
function pickBetterCaption(a, b) {
  const qa = captionQuality(a);
  const qb = captionQuality(b);
  if (qb > qa) return b;
  if (qa > qb) return a;
  return String(b).length >= String(a).length ? b : a;
}

// largest k such that the last k of `a` equal the first k of `b`
function boundaryOverlap(a, b) {
  const max = Math.min(a.length, b.length);
  for (let k = max; k >= 1; k--) {
    let ok = true;
    for (let j = 0; j < k; j++) {
      if (a[a.length - k + j] !== b[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return k;
  }
  return 0;
}

function consolidateTranscript(transcript, opts = {}) {
  const WINDOW_MS = opts.windowMs ?? 60000;
  const MIN_BOUNDARY_OVERLAP = opts.minOverlap ?? 2;
  if (!Array.isArray(transcript)) return [];

  const acc = []; // { elapsed, timestamp, author, tokens, lastTs }

  for (const entry of transcript) {
    if (!entry || typeof entry.text !== "string") continue;
    const author = entry.author || "Unknown";
    const tokens = tokenize(entry.text);
    if (!tokens.length) continue;

    const last = acc.length ? acc[acc.length - 1] : null;
    const ts = entry.timestamp;
    const sameAuthor = last && last.author === author;
    const withinWindow =
      last && (ts == null || last.lastTs == null || ts - last.lastTs <= WINDOW_MS);

    if (sameAuthor && withinWindow) {
      const aN = last.tokens.map((t) => t.norm);
      const bN = tokens.map((t) => t.norm);

      // (a) duplicate / partial repeat of what we already have
      if (isContiguousSubsequence(aN, bN)) {
        if (ts != null) last.lastTs = ts;
        continue;
      }
      // (b) the new caption is a strict superset: keep the fuller text
      if (isContiguousSubsequence(bN, aN)) {
        last.tokens = tokens;
        if (ts != null) last.lastTs = ts;
        continue;
      }
      // (c) continuation of the same utterance: append the non-overlapping tail
      const k = boundaryOverlap(aN, bN);
      if (k >= MIN_BOUNDARY_OVERLAP) {
        last.tokens = last.tokens.concat(tokens.slice(k));
        if (ts != null) last.lastTs = ts;
        continue;
      }
      // (d) re-emitted finalization: same utterance, re-cased / re-punctuated.
      // Keep the more finalized text and drop the interim.
      if (isNearDuplicate(aN, bN)) {
        const prevText = last.tokens.map((t) => t.raw).join(" ");
        last.tokens = tokenize(pickBetterCaption(prevText, entry.text));
        if (ts != null) last.lastTs = ts;
        continue;
      }
    }

    acc.push({
      uid: entry.uid,
      elapsed: entry.elapsed,
      timestamp: entry.timestamp,
      author,
      tokens,
      lastTs: ts == null ? null : ts,
    });
  }

  return acc.map((e) => ({
    ...(e.uid ? { uid: e.uid } : {}), // a merged row keeps the id of the first row of the run
    elapsed: e.elapsed,
    timestamp: e.timestamp,
    author: e.author,
    text: e.tokens.map((t) => t.raw).join(" "),
  }));
}

// Duplicate removal that also handles NON-adjacent repeats. consolidateTranscript
// only merges consecutive same-author entries; Teams sometimes re-emits the same
// finalized caption many times, interleaved with other speakers. This drops any
// entry whose normalized words are contained in a RECENT prior entry from the
// same author, and drops earlier partials that a fuller line supersedes.
function removeDuplicates(transcript, opts = {}) {
  const WINDOW_MS = opts.windowMs ?? 600000; // 10 min
  const LOOKBACK = opts.lookback ?? 150; // entries scanned back
  if (!Array.isArray(transcript)) return [];

  const kept = []; // { entry, author, norm, timestamp }

  for (const entry of transcript) {
    if (!entry || typeof entry.text !== "string") continue;
    const author = entry.author || "Unknown";
    const norm = tokenize(entry.text).map((t) => t.norm);
    if (!norm.length) continue;
    const ts = entry.timestamp;

    let redundant = false;
    for (let i = kept.length - 1, scanned = 0; i >= 0 && scanned < LOOKBACK; i--, scanned++) {
      const k = kept[i];
      if (ts != null && k.timestamp != null && ts - k.timestamp > WINDOW_MS) break;
      if (k.author !== author) continue;
      if (isContiguousSubsequence(k.norm, norm)) {
        redundant = true;
        break;
      }
      if (isNearDuplicate(k.norm, norm)) {
        const better = pickBetterCaption(k.entry.text, entry.text);
        if (better !== k.entry.text) {
          k.entry = { ...k.entry, text: better };
          k.norm = tokenize(better).map((t) => t.norm);
        }
        redundant = true;
        break;
      }
    }
    if (redundant) continue;

    // Drop earlier same-author partials that this fuller line now contains.
    for (let i = kept.length - 1, scanned = 0; i >= 0 && scanned < LOOKBACK; i--, scanned++) {
      const k = kept[i];
      if (ts != null && k.timestamp != null && ts - k.timestamp > WINDOW_MS) break;
      if (k.author !== author) continue;
      if (isContiguousSubsequence(norm, k.norm)) kept.splice(i, 1);
    }

    kept.push({ entry, author, norm, timestamp: ts });
  }

  return kept.map((k) => k.entry);
}

module.exports = {
  consolidateTranscript,
  removeDuplicates,
  tokenize,
  isContiguousSubsequence,
  boundaryOverlap,
  similarityRatio,
  isNearDuplicate,
  pickBetterCaption,
  captionQuality,
  lcsLen,
};
