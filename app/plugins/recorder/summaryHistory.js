"use strict";

const fs = require("node:fs");
const { writeFileAtomic } = require("./session");

// How long recent successful summaries took ({ ms, size }: size is meta.json bytes), so a running one can show an estimate.
const KEEP = 10;

function load(file) {
  try {
    const all = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(all) ? all.filter((e) => e && e.ms > 0) : [];
  } catch {
    return [];
  }
}

function record(file, entry) {
  try {
    writeFileAtomic(file, JSON.stringify([...load(file), entry].slice(-KEEP)));
  } catch {
    // the estimate is a nicety; never fail a summary over it
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Typical duration in ms for a transcript of `size` bytes (scaled by size when the history has sizes), or null with no history. */
function estimate(history, size) {
  if (history.length === 0) return null;
  const sized = history.filter((e) => e.size > 0);
  if (size > 0 && sized.length > 0) return Math.round(median(sized.map((e) => e.ms / e.size)) * size);
  return Math.round(median(history.map((e) => e.ms)));
}

module.exports = { load, record, estimate };
