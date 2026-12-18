"use strict";

// Crop rectangle maths for the Crop screenshots dialog: a rectangle in fractions (0..1) of the image, moved and resized by
// mouse or keys, always kept inside the image and at least MIN of it on each side. Pure; also loaded by the unit tests.
(function (root) {
  const MIN = 0.05;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const PRESETS = {
    full: { x: 0, y: 0, w: 1, h: 1 },
    top: { x: 0, y: 0, w: 1, h: 0.5 },
    bottom: { x: 0, y: 0.5, w: 1, h: 0.5 },
    left: { x: 0, y: 0, w: 0.5, h: 1 },
    right: { x: 0.5, y: 0, w: 0.5, h: 1 },
    center: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
  };

  /** Move by (dx, dy) fractions, stopping at the image edge. */
  function moveRect(r, dx, dy) {
    return { ...r, x: clamp(r.x + dx, 0, 1 - r.w), y: clamp(r.y + dy, 0, 1 - r.h) };
  }

  /** Drag the edges named in `handle` ("n", "se", "w"...) by (dx, dy); the opposite edges stay put. */
  function resizeRect(r, handle, dx, dy) {
    let [l, t, rt, b] = [r.x, r.y, r.x + r.w, r.y + r.h];
    if (handle.includes("w")) l = clamp(l + dx, 0, rt - MIN);
    if (handle.includes("e")) rt = clamp(rt + dx, l + MIN, 1);
    if (handle.includes("n")) t = clamp(t + dy, 0, b - MIN);
    if (handle.includes("s")) b = clamp(b + dy, t + MIN, 1);
    return { x: l, y: t, w: rt - l, h: b - t };
  }

  /** Set one field ("x", "y", "w" or "h") from a typed value, keeping the rectangle valid. */
  function setField(r, field, value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return r;
    if (field === "x") return { ...r, x: clamp(v, 0, 1 - Math.min(r.w, 1)), w: r.w };
    if (field === "y") return { ...r, y: clamp(v, 0, 1 - r.h) };
    if (field === "w") return { ...r, w: clamp(v, MIN, 1 - r.x) };
    return { ...r, h: clamp(v, MIN, 1 - r.y) };
  }

  /** The size in whole pixels the crop gives on a width x height image (same rounding as the main process). */
  function resultSize(r, width, height) {
    const span = (a, b, size) => {
      const lo = Math.min(Math.max(Math.round(a * size), 0), size - 1);
      return Math.min(Math.max(Math.round(b * size), lo + 1), size) - lo;
    };
    return { width: span(r.x, r.x + r.w, width), height: span(r.y, r.y + r.h, height) };
  }

  const api = { MIN, PRESETS, clamp, moveRect, resizeRect, setField, resultSize };
  root.CropGeometry = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window === "undefined" ? globalThis : window);
