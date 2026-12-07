"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeZip } = require("../zip");

/**
 * The screenshots of a recording folder as zip entries, one per distinct picture (older recordings may hold
 * byte-identical copies). Names are the files' own base names, so the archive is flat.
 * @param {string} folder
 * @param {Array<{file: string}>} shots - meta.shots
 * @returns {Array<{name: string, data: Buffer}>}
 */
function collectShots(folder, shots) {
  const seen = new Set();
  const files = [];
  for (const s of shots) {
    const rel = String(s?.file ?? "");
    const full = path.resolve(folder, rel);
    if (!rel || path.relative(folder, full).startsWith("..")) continue; // never read outside the recording folder
    let data;
    try {
      data = fs.readFileSync(full);
    } catch {
      continue;
    }
    const digest = crypto.createHash("sha1").update(data).digest("hex");
    if (seen.has(digest)) continue;
    seen.add(digest);
    files.push({ name: path.basename(full), data });
  }
  return files;
}

/** Zip the distinct screenshots of a recording; returns {count, zip} (count 0: nothing to export). */
function buildShotsZip(folder, shots) {
  const files = collectShots(folder, shots);
  return { count: files.length, zip: files.length ? writeZip(files) : null };
}

module.exports = { collectShots, buildShotsZip };
