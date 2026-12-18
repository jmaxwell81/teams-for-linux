"use strict";

// Pure helpers for the viewer's synchronised transcript / screenshot / audio
// timeline. Plain script (no modules) so the CSP-locked page can load it with a
// <script src>; also exported for node --test.
(function (root) {
  /** Index of the last entry whose timestamp is <= ms, or -1. O(log n). */
  function entryIndexAt(transcript, ms) {
    let lo = 0;
    let hi = transcript.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if ((transcript[mid].timestamp || 0) <= ms) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  /** Index of the screenshot closest in time to ms, or -1 when there are none. */
  function closestShotIndex(shots, ms) {
    let best = -1;
    let bestDist = Infinity;
    shots.forEach((s, i) => {
      const d = Math.abs((s.timestamp || 0) - ms);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  }

  /** Index of the last screenshot taken at or before ms (the frame on screen at that moment), or -1. */
  function shotIndexAt(shots, ms) {
    let found = -1;
    shots.forEach((s, i) => {
      if ((s.timestamp || 0) <= ms) found = i;
    });
    return found;
  }

  /** Seconds into audio.webm for a transcript timestamp; audioOffsetMs is when the audio started after the recording did. */
  function audioSeconds(timestampMs, audioOffsetMs) {
    return Math.max(0, ((timestampMs || 0) - (audioOffsetMs || 0)) / 1000);
  }

  /** Where a bookmark pin sits on the timeline bar: percent (0 to 100) of the recording's duration. */
  function pinPercent(timestampMs, durationMs) {
    if (!(durationMs > 0)) return 0;
    return Math.max(0, Math.min(100, ((timestampMs || 0) / durationMs) * 100));
  }

  /** Index of the chapter on air at ms (the last one that started at or before it), or -1 before the first. */
  function chapterIndexAt(chapters, ms) {
    let found = -1;
    chapters.forEach((c, i) => {
      if (c.startMs <= ms) found = i;
    });
    return found;
  }

  /** The length of each chapter in ms (the last one runs to the end of the recording, at least 1 so it stays visible), for the bar's proportions. */
  function chapterSpans(chapters, durationMs) {
    const end = Math.max(durationMs || 0, chapters.length ? chapters[chapters.length - 1].startMs + 1 : 0);
    return chapters.map((c, i) => Math.max(1, (i + 1 < chapters.length ? chapters[i + 1].startMs : end) - c.startMs));
  }

  /** The transcript row a chapter starting at ms opens on: the first spoken or typed row (not a screenshot) at or after it, else the last such row; -1 when there is none. */
  function chapterRowIndex(rows, ms) {
    let last = -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].source === "shot") continue;
      if ((rows[i].timestamp || 0) >= ms) return i;
      last = i;
    }
    return last;
  }

  const api = { chapterRowIndex, pinPercent, entryIndexAt, closestShotIndex, shotIndexAt, audioSeconds, chapterIndexAt, chapterSpans };
  root.RecorderTimeline = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window === "undefined" ? globalThis : window);
