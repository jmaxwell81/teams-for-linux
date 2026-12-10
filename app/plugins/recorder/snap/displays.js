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
 * visible Teams window gives the display under the cursor, and no displays at all gives null.
 * @param {unknown} spec
 * @param {{displays: Array<{id:number,label?:string,bounds:{x:number,y:number,width:number,height:number}}>, primary?: object, cursorPoint?: {x:number,y:number}, teamsBounds?: object|null}} ctx
 */
function resolveDisplay(spec, { displays, primary, cursorPoint, teamsBounds } = {}) {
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
  if (/^\d{1,3}$/.test(s)) return displays[Number(s) - 1] ?? main;
  if (s && !KEYWORDS.has(s)) {
    const label = (d) => String(d.label ?? "").toLowerCase();
    return displays.find((d) => label(d) === s) ?? displays.find((d) => label(d).includes(s)) ?? main;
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

module.exports = { resolveDisplay, validMonitorSpec, describeDisplays, MAX_SPEC };
