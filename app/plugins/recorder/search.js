"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { folderUsage } = require("./retention");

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

/**
 * The newest recordings with what the list shows: date, title, attendees, length. `query` (when given) is
 * matched against the title, attendees, folder name and date, so "stand-up", "Don" or "2026-12-07" all
 * find it; with a query the whole save folder is searched, without one only the newest `limit` are listed.
 *
 * @returns {Array<{dir: string, folder: string, title: string, date: string, minutes: number, participants: string[], lines: number, summary: boolean, kind: string, starred: boolean, bytes: number}>}
 */
function listRecordings(saveDir, { query = "", limit = 15 } = {}) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const max = Math.max(1, Math.min(500, Math.round(Number(limit)) || 15));
  let folders;
  try {
    folders = fs.readdirSync(saveDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  folders.sort((a, b) => b.name.localeCompare(a.name)); // names start with the date: newest first
  const out = [];
  for (const folder of folders) {
    const dir = path.join(saveDir, folder.name);
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
    } catch {
      continue; // not a recording folder
    }
    const date = meta.recordedAt || "";
    const when = date ? new Date(date) : null;
    const participants = Array.isArray(meta.participants) ? meta.participants.map(String) : [];
    if (words.length > 0) {
      const haystack = [meta.title, folder.name, participants.join(" "), when && !Number.isNaN(when.getTime()) ? `${when.toISOString().slice(0, 10)} ${when.toLocaleString()} ${when.toLocaleDateString(undefined, { weekday: "long", month: "long" })}` : ""].join(" ").toLowerCase();
      if (!words.every((w) => haystack.includes(w))) continue;
    }
    out.push({
      dir,
      folder: folder.name,
      title: meta.title || folder.name,
      date,
      minutes: Math.round((Number(meta.duration) || 0) / 60000),
      participants: participants.slice(0, 50),
      lines: Array.isArray(meta.transcript) ? meta.transcript.length : 0,
      summary: Boolean(meta.summary),
      kind: /\bchat\b/i.test(folder.name) ? "chat" : "meeting",
      starred: meta.starred === true,
      bytes: folderUsage(dir).totalBytes,
    });
    if (out.length >= (words.length > 0 ? MAX_HITS : max)) break;
  }
  return out;
}

/** True when `candidate` is inside `saveDir` (after resolving), never the folder itself. */
function isInsideSaveDir(saveDir, candidate) {
  if (typeof candidate !== "string" || !candidate) return false;
  const rel = path.relative(path.resolve(saveDir), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

module.exports = { listRecordings, searchRecordings, isInsideSaveDir };
