"use strict";

// Which monitor a spec names. Specs: "primary", "cursor", "teams", a 1-based number (position in screen.getAllDisplays()),
// or a connector/label such as "DP-1" (case-insensitive). Pure: the caller passes the display list and the points.

const KEYWORDS = new Set(["primary", "cursor", "teams"]);
const MAX_SPEC = 64;

const text = (spec) => (typeof spec === "string" ? spec.trim() : typeof spec === "number" ? String(spec) : "");

/** A spec the settings may hold: a keyword, a positive integer, or a short label without control characters. */
function validMonitorSpec(spec) {
  const s = text(spec);
  return s.length > 0 && s.length <= MAX_SPEC && ![...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
}

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const contains = (r, p) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;

function nearest(displays, p) {
  const dist = (r) => Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.width)), Math.max(r.y - p.y, 0, p.y - (r.y + r.height)));
  return displays.reduce((best, d) => (dist(d.bounds) < dist(best.bounds) ? d : best), displays[0]);
}

function atCursor(displays, cursorPoint, fallback) {
  if (!cursorPoint || !Number.isFinite(cursorPoint.x) || !Number.isFinite(cursorPoint.y)) return fallback;
  return displays.find((d) => contains(d.bounds, cursorPoint)) ?? nearest(displays, cursorPoint);
}

/**
 * The display a spec names. Never throws: an unknown spec gives the primary display (else the first), "teams" without a
 * visible Teams window gives the display under the cursor, and no displays at all gives null. With `strict` a number or
 * name that matches no display gives null too (a saved region must not silently move to another monitor).
 * @param {unknown} spec
 * @param {{displays: Array<{id:number,label?:string,bounds:{x:number,y:number,width:number,height:number}}>, primary?: object, cursorPoint?: {x:number,y:number}, teamsBounds?: object|null}} ctx
 */
function resolveDisplay(spec, { displays, primary, cursorPoint, teamsBounds } = {}, { strict = false } = {}) {
  if (!Array.isArray(displays) || displays.length === 0) return null;
  const main = displays.find((d) => d.id === primary?.id) ?? displays[0];
  const s = text(spec).toLowerCase();
  if (s === "cursor") return atCursor(displays, cursorPoint, main);
  if (s === "teams") {
    if (teamsBounds) {
      const best = displays.map((d) => ({ d, area: overlap(d.bounds, teamsBounds) })).sort((a, b) => b.area - a.area)[0];
      if (best.area > 0) return best.d;
    }
    return atCursor(displays, cursorPoint, main);
  }
  if (/^\d{1,3}$/.test(s)) return displays[Number(s) - 1] ?? (strict ? null : main);
  if (s && !KEYWORDS.has(s)) {
    const label = (d) => String(d.label ?? "").toLowerCase();
    return displays.find((d) => label(d) === s) ?? displays.find((d) => label(d).includes(s)) ?? (strict ? null : main);
  }
  return main;
}

/** The choices for the live panel's dropdowns: keywords first, then one entry per display with its label, size and "(primary)". */
function describeDisplays({ displays, primary }) {
  return (displays ?? []).map((d, i) => ({
    value: String(i + 1),
    label: `${i + 1}: ${d.label ? `${d.label} ` : ""}${d.bounds.width}x${d.bounds.height}${d.id === primary?.id ? " (primary)" : ""}`,
    connector: d.label ?? "",
  }));
}

/**
 * The picker's monitor buttons, in screen.getAllDisplays() order: 1-based `index`, a label such as "1 DP-3 2845x1600" (the
 * connector or model when Electron knows it, then the size in DIP) and `current` for the monitor the picker is showing.
 */
function pickerMonitors(displays, currentId) {
  return (displays ?? []).map((d, i) => ({ index: i + 1, label: `${i + 1}${d.label ? ` ${d.label}` : ""} ${d.bounds.width}x${d.bounds.height}`, current: d.id === currentId }));
}

const MIN_PERCENT = 30;
const MAX_PERCENT = 100;
const DEFAULT_PERCENT = 75;
const MIN_WIN = { width: 640, height: 400 };

/** recorder.snap.pickerSizePercent: an integer from 30 to 100. */
const validPickerPercent = (v) => Number.isInteger(v) && v >= MIN_PERCENT && v <= MAX_PERCENT;

/**
 * The picker window for a monitor: `percent` of its size in DIP (never under 640x400, never over the monitor), centred.
 * 100 (or an invalid value of 100 or more) gives null: the window is fullscreen. A bad value uses the default.
 * @returns {{x:number,y:number,width:number,height:number}|null}
 */
function pickerRect(bounds, percent = DEFAULT_PERCENT) {
  const p = validPickerPercent(percent) ? percent : DEFAULT_PERCENT;
  if (p >= MAX_PERCENT) return null;
  const width = Math.min(bounds.width, Math.max(MIN_WIN.width, Math.round((bounds.width * p) / 100)));
  const height = Math.min(bounds.height, Math.max(MIN_WIN.height, Math.round((bounds.height * p) / 100)));
  return { x: bounds.x + Math.floor((bounds.width - width) / 2), y: bounds.y + Math.floor((bounds.height - height) / 2), width, height };
}

/**
 * The KWin output (from `kscreen-doctor -j`: name, pos, size in mode pixels, scale) that is this display: same origin and
 * the same logical size (mode size / scale, within 2 px for rounding). Null when none matches.
 */
function matchOutput(bounds, outputs) {
  return (outputs ?? []).find((o) => o?.enabled !== false && o.pos?.x === bounds.x && o.pos?.y === bounds.y && o.scale > 0 && Math.abs(o.size.width / o.scale - bounds.width) <= 2 && Math.abs(o.size.height / o.scale - bounds.height) <= 2) ?? null;
}

module.exports = { resolveDisplay, validMonitorSpec, describeDisplays, pickerMonitors, validPickerPercent, pickerRect, matchOutput, MAX_SPEC, DEFAULT_PERCENT, MIN_PERCENT, MAX_PERCENT };
