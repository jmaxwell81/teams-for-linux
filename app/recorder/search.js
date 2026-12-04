"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MAX_HITS = 200;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function readTitleAndDate(dir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
    return { title: meta.title || "", date: meta.recordedAt || "" };
  } catch {
    return { title: "", date: "" };
  }
}

/**
 * Case-insensitive search of transcript.md in every recording folder under
 * saveDir. Each hit carries the folder, meeting title/date, and `index`: the
 * ordinal of the transcript row (rows start with "**[mm:ss]**") that the viewer
 * can scroll to.
 *
 * @param {string} saveDir
 * @param {string} query
 * @returns {Array<{dir: string, folder: string, title: string, date: string, index: number, line: string}>}
 */
function searchRecordings(saveDir, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (needle.length < 2) return [];
  let folders;
  try {
    folders = fs.readdirSync(saveDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  folders.sort((a, b) => b.name.localeCompare(a.name)); // names start with the date: newest first

  const hits = [];
  for (const folder of folders) {
    const dir = path.join(saveDir, folder.name);
    const file = path.join(dir, "transcript.md");
    let text;
    try {
      if (fs.statSync(file).size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue; // not a recording folder
    }
    let info = null;
    let row = -1;
    for (const line of text.split("\n")) {
      if (/^\*\*\[/.test(line)) row++;
      if (row < 0 || !line.toLowerCase().includes(needle)) continue;
      info ??= readTitleAndDate(dir);
      hits.push({ dir, folder: folder.name, ...info, index: row, line: line.slice(0, 300) });
      if (hits.length >= MAX_HITS) return hits;
    }
  }
  return hits;
}

/** True when `candidate` is inside `saveDir` (after resolving), never the folder itself. */
function isInsideSaveDir(saveDir, candidate) {
  if (typeof candidate !== "string" || !candidate) return false;
  const rel = path.relative(path.resolve(saveDir), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

module.exports = { searchRecordings, isInsideSaveDir };
