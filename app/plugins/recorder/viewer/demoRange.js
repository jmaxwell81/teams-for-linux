"use strict";

// Range maths for the "Generate demo" dialog: parse and write times, keep the range inside the recording, move one end by mouse or
// keys, count the screenshots inside it. Pure (no DOM); also loaded by the unit tests.
(function (root) {
  const MIN_GAP = 1000; // the range is never shorter than this (ms), unless the whole recording is
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  /** "05:30" or "1:05:30" as milliseconds; anything else (empty, "5", "99:99", "1:2:3:4") is NaN. */
  function parseTime(value) {
    const m = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]?\d)$/.exec(String(value ?? "").trim());
    if (!m) return Number.NaN;
    if (m[1] !== undefined && Number(m[2]) > 59) return Number.NaN;
    return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000;
  }

  /** Milliseconds as "m:ss" or "h:mm:ss" (rounded down to the second). */
  function formatTime(ms) {
    const total = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
  }

  const gapFor = (durationMs) => Math.min(MIN_GAP, Math.max(durationMs, 0));

  /** A range with both ends inside 0..durationMs, start before end by at least the minimum gap. */
  function clampRange(range, durationMs) {
    const d = Math.max(Number(durationMs) || 0, 0);
    const gap = gapFor(d);
    let start = clamp(Number(range?.startMs) || 0, 0, d);
    let end = clamp(Number.isFinite(Number(range?.endMs)) ? Number(range.endMs) : d, 0, d);
    if (end - start < gap) {
      if (start + gap <= d) end = start + gap;
      else {
        end = d;
        start = Math.max(0, d - gap);
      }
    }
    return { startMs: Math.round(start), endMs: Math.round(end) };
  }

  /** The default range: exactly the first to the last screenshot (the plan's range when it has one), else the whole recording. */
  function defaultRange(plan) {
    const d = Number(plan?.durationMs) || 0;
    const shots = Array.isArray(plan?.shots) ? plan.shots : [];
    if (Number.isFinite(plan?.range?.startMs) && Number.isFinite(plan?.range?.endMs)) return clampRange(plan.range, d);
    if (shots.length > 0) return clampRange({ startMs: shots[0].timestampMs, endMs: shots[shots.length - 1].timestampMs }, d);
    return wholeRange(d);
  }

  const wholeRange = (durationMs) => ({ startMs: 0, endMs: Math.max(Number(durationMs) || 0, 0) });

  /** Move one end ("start" or "end") to `ms`; the other end stays, and they never cross. */
  function moveHandle(range, which, ms, durationMs) {
    const d = Math.max(Number(durationMs) || 0, 0);
    const gap = gapFor(d);
    if (which === "start") return { startMs: Math.round(clamp(ms, 0, Math.max(range.endMs - gap, 0))), endMs: range.endMs };
    return { startMs: range.startMs, endMs: Math.round(clamp(ms, Math.min(range.startMs + gap, d), d)) };
  }

  /** Arrows move 1 s (Shift 10 s), PageUp/PageDown 30 s, Home/End to the limit of that handle; null for any other key. */
  function keyTarget(range, which, key, shift, durationMs) {
    const cur = which === "start" ? range.startMs : range.endMs;
    const step = shift ? 10000 : 1000;
    const delta = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, PageDown: -30000, PageUp: 30000 }[key];
    if (delta !== undefined) return moveHandle(range, which, cur + delta, durationMs);
    if (key === "Home") return moveHandle(range, which, 0, durationMs);
    if (key === "End") return moveHandle(range, which, durationMs, durationMs);
    return null;
  }

  /** Position along the bar (0..1) for a time, and the time for a position. */
  const toFrac = (ms, durationMs) => (durationMs > 0 ? clamp(ms / durationMs, 0, 1) : 0);
  const fromFrac = (f, durationMs) => Math.round(clamp(f, 0, 1) * Math.max(durationMs, 0));

  /** The plan's screenshots that lie inside the range (ends included). */
  function shotsInside(shots, range) {
    return (Array.isArray(shots) ? shots : []).filter((s) => s.timestampMs >= range.startMs && s.timestampMs <= range.endMs);
  }

  /** The steps a run will make: one per screenshot, at most maxSteps. */
  const estimateSteps = (count, maxSteps) => Math.max(0, Math.min(count, Math.round(Number(maxSteps) || 0)));

  /** What the live line under the strip says. */
  function summarize(shots, range, maxSteps) {
    const inside = shotsInside(shots, range);
    const n = inside.length;
    const length = formatTime(range.endMs - range.startMs);
    if (n === 0) return { count: 0, steps: 0, warn: true, text: `No screenshots between ${formatTime(range.startMs)} and ${formatTime(range.endMs)}. Widen the range to make a demo.` };
    const steps = estimateSteps(n, maxSteps);
    return { count: n, steps, warn: false, text: `${n} screenshot${n === 1 ? "" : "s"}, about ${steps} step${steps === 1 ? "" : "s"}, ${length} long.` };
  }

  /** The first and the last screenshot inside the range (the thumbnails shown beside the fields), or nulls. */
  function edgeShots(shots, range) {
    const inside = shotsInside(shots, range);
    return { first: inside[0] ?? null, last: inside[inside.length - 1] ?? null };
  }

  const api = { MIN_GAP, parseTime, formatTime, clampRange, defaultRange, wholeRange, moveHandle, keyTarget, toFrac, fromFrac, shotsInside, estimateSteps, summarize, edgeShots };
  root.DemoRange = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window === "undefined" ? globalThis : window);
