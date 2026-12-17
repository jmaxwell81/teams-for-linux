"use strict";

const { validMonitorSpec } = require("./displays");

const MIN_SIDE = 16;
const MAX_SIDE = 8000;
const MAX_PRESETS = 9;
const DEFAULT_PRESETS = ["1280x720", "1024x768", "800x600"];

/** "1280x720" strings -> [{ width, height, label }]; bad entries are dropped, none valid gives the defaults. */
function parsePresets(list) {
  const parse = (items) => {
    const out = [];
    for (const item of Array.isArray(items) ? items : []) {
      const m = /^\s*(\d{1,5})\s*[x×]\s*(\d{1,5})\s*$/i.exec(String(item));
      if (!m) continue;
      const width = Number(m[1]);
      const height = Number(m[2]);
      if (width < MIN_SIDE || height < MIN_SIDE || width > MAX_SIDE || height > MAX_SIDE) continue;
      if (!out.some((p) => p.width === width && p.height === height)) out.push({ width, height, label: `${width}x${height}` });
    }
    return out.slice(0, MAX_PRESETS);
  };
  const parsed = parse(list);
  return parsed.length > 0 ? parsed : parse(DEFAULT_PRESETS);
}

/** Fit a rect inside 0..size: shrink when it is larger than the image, else slide it back inside. Null for bad input. */
function clampRect(r, size) {
  if (!r || ![r.x, r.y, r.width, r.height, size?.width, size?.height].every(Number.isFinite)) return null;
  const width = Math.min(Math.max(1, Math.round(r.width)), size.width);
  const height = Math.min(Math.max(1, Math.round(r.height)), size.height);
  if (size.width < 1 || size.height < 1) return null;
  return { x: Math.min(Math.max(0, Math.round(r.x)), size.width - width), y: Math.min(Math.max(0, Math.round(r.y)), size.height - height), width, height };
}

/**
 * A selection the picker page made in window DIP -> a crop rect in the grabbed image's pixels.
 * The scale is image pixels per window DIP (the display's scale factor, read from the two sizes so a
 * fractional or odd scale cannot mis-crop). A preset keeps its exact pixel size, centred where it was placed.
 * @param {{x:number,y:number,width:number,height:number,preset?:{width:number,height:number}}} sel
 * @param {{width:number,height:number}} viewport - the picker window's content size in DIP
 * @param {{width:number,height:number}} imageSize - pixels
 */
function selectionToPixels(sel, viewport, imageSize) {
  if (!sel || !viewport?.width || !viewport?.height) return null;
  const sx = imageSize.width / viewport.width;
  const sy = imageSize.height / viewport.height;
  const p = sel.preset;
  if (p && Number.isFinite(p.width) && Number.isFinite(p.height)) {
    const cx = (sel.x + sel.width / 2) * sx;
    const cy = (sel.y + sel.height / 2) * sy;
    return clampRect({ x: cx - p.width / 2, y: cy - p.height / 2, width: p.width, height: p.height }, imageSize);
  }
  return clampRect({ x: sel.x * sx, y: sel.y * sy, width: sel.width * sx, height: sel.height * sy }, imageSize);
}

/**
 * Where a display sits inside a grab of the whole virtual desktop (X11 `import -window root`), in image pixels.
 * `displays` are the bounds of every display in DIP.
 */
function displayRectInDesktop(bounds, displays, imageSize) {
  const left = Math.min(...displays.map((d) => d.x));
  const top = Math.min(...displays.map((d) => d.y));
  const right = Math.max(...displays.map((d) => d.x + d.width));
  const bottom = Math.max(...displays.map((d) => d.y + d.height));
  const sx = imageSize.width / (right - left);
  const sy = imageSize.height / (bottom - top);
  return clampRect({ x: (bounds.x - left) * sx, y: (bounds.y - top) * sy, width: bounds.width * sx, height: bounds.height * sy }, imageSize);
}

/** A display's size in physical pixels: its DIP size times its scale factor. */
function nativeSize(display) {
  const k = display.scaleFactor > 0 ? display.scaleFactor : 1;
  return { width: Math.max(1, Math.round(display.bounds.width * k)), height: Math.max(1, Math.round(display.bounds.height * k)) };
}

/**
 * A grab of the whole desktop (spectacle -f is upscaled to the densest monitor, ~2x the layout) -> where the display sits
 * in it (`rect`) and the size that crop should be brought to (`target`, the display's native pixels). The crop is only ever
 * shrunk to the native size: a smaller one has no more detail to give, so it is left alone (`target` null).
 * @param {{bounds:object,scaleFactor?:number}} display
 * @param {Array<{x:number,y:number,width:number,height:number}>} allBounds
 * @param {{width:number,height:number}} imageSize
 */
function desktopCropPlan(display, allBounds, imageSize) {
  const rect = displayRectInDesktop(display.bounds, allBounds, imageSize);
  if (!rect) return null;
  const native = nativeSize(display);
  return { rect, target: rect.width > native.width || rect.height > native.height ? native : null };
}

// ── Saved region of a monitor (recorder.screenshotRegion), as fractions 0..1 so it survives a resolution change ──
const MIN_FRACTION = 0.02;
const EPSILON = 1e-6;
const round4 = (n) => Number(n.toFixed(4));

/** A saved region checked: { monitor, x, y, width, height } with fractions, or null. Never throws. */
function validateRegion(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const { x, y, width, height } = r;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (!validMonitorSpec(r.monitor)) return null;
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return null;
  if (width < MIN_FRACTION || height < MIN_FRACTION || x + width > 1 + EPSILON || y + height > 1 + EPSILON) return null;
  return { monitor: String(r.monitor).trim(), x, y, width, height };
}

/** A crop rect in the grabbed image's pixels -> the fractions of that image (4 decimals, inside 0..1), or null when it is empty. */
function rectToRegion(rect, imageSize, monitor) {
  if (!rect || !imageSize?.width || !imageSize?.height) return null;
  const x = round4(Math.min(Math.max(0, rect.x / imageSize.width), 1));
  const y = round4(Math.min(Math.max(0, rect.y / imageSize.height), 1));
  const width = Math.min(round4(rect.width / imageSize.width), round4(1 - x));
  const height = Math.min(round4(rect.height / imageSize.height), round4(1 - y));
  return validateRegion({ monitor, x, y, width, height });
}

/** The saved fractions -> a pixel rect inside `imageSize` (rounded, clamped, at least 1 px), or null for a bad region. */
function regionToPixels(region, imageSize) {
  const r = validateRegion(region);
  if (!r || !imageSize?.width || !imageSize?.height) return null;
  const x = Math.round(r.x * imageSize.width);
  const y = Math.round(r.y * imageSize.height);
  const right = Math.round((r.x + r.width) * imageSize.width);
  const bottom = Math.round((r.y + r.height) * imageSize.height);
  return clampRect({ x, y, width: right - x, height: bottom - y }, imageSize);
}

/** "62% x 41% of DP-2": what the panel and the settings page show for a saved region. */
function describeRegion(region) {
  const r = validateRegion(region);
  if (!r) return "";
  const m = r.monitor.toLowerCase();
  const where = m === "teams" ? "the Teams monitor" : m === "primary" ? "the primary monitor" : m === "cursor" ? "the monitor under the cursor" : /^\d{1,3}$/.test(m) ? `monitor ${m}` : r.monitor;
  return `${Math.round(r.width * 100)}% x ${Math.round(r.height * 100)}% of ${where}`;
}

const loupeMath = require("./loupeMath");

/**
 * The part of `excluded` (a screen rectangle in DIP, e.g. the live transcript panel) that lies on a display, as a pixel rect of a
 * grab of that display; null when they do not overlap.
 */
function excludedPixels(excluded, bounds, imageSize) {
  if (!excluded || !bounds || !imageSize || !(bounds.width > 0) || !(bounds.height > 0)) return null;
  const x0 = Math.max(excluded.x, bounds.x);
  const y0 = Math.max(excluded.y, bounds.y);
  const x1 = Math.min(excluded.x + excluded.width, bounds.x + bounds.width);
  const y1 = Math.min(excluded.y + excluded.height, bounds.y + bounds.height);
  if (!(x1 > x0) || !(y1 > y0)) return null;
  const kx = imageSize.width / bounds.width;
  const ky = imageSize.height / bounds.height;
  const x = Math.max(0, Math.floor((x0 - bounds.x) * kx));
  const y = Math.max(0, Math.floor((y0 - bounds.y) * ky));
  const width = Math.min(imageSize.width, Math.ceil((x1 - bounds.x) * kx)) - x;
  const height = Math.min(imageSize.height, Math.ceil((y1 - bounds.y) * ky)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** A copy of `image` with `rect` (pixels) painted a flat dark grey: what is under it never reaches a screenshot or the picker. */
function maskImage(image, rect, nativeImage) {
  const { width, height } = image.getSize();
  const bitmap = Buffer.from(image.toBitmap()); // BGRA
  if (bitmap.length < width * height * 4) return image;
  for (let row = rect.y; row < rect.y + rect.height; row++) {
    const start = (row * width + rect.x) * 4;
    for (let i = start; i < start + rect.width * 4; i += 4) {
      bitmap[i] = 0x2a;
      bitmap[i + 1] = 0x2a;
      bitmap[i + 2] = 0x2a;
      bitmap[i + 3] = 0xff;
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width, height });
}

module.exports = { excludedPixels, maskImage, validateRegion, rectToRegion, regionToPixels, describeRegion, MIN_FRACTION, loupeMath, parsePresets, clampRect, nativeSize, desktopCropPlan, selectionToPixels, displayRectInDesktop, DEFAULT_PRESETS, MIN_SIDE, MAX_SIDE };
