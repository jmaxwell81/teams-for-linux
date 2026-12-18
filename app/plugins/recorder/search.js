"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { folderUsage } = require("./retention");
const { loadChapters, chapterRow } = require("./chapters");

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

/** The text of a file, or null when it is missing, unreadable or larger than MAX_FILE_BYTES. */
function readTextFile(file, fsApi = fs) {
  try {
    const st = (fsApi.lstatSync ?? fsApi.statSync).call(fsApi, file);
    if (st.isSymbolicLink?.() || st.size > MAX_FILE_BYTES) return null; // a link in a recording folder is never followed
    return fsApi.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The folder's date: meta.json recordedAt, else the YYYY-MM-DD the folder name starts with, else "". */
function folderDate(recordedAt, folderName) {
  if (recordedAt && !Number.isNaN(Date.parse(recordedAt))) return recordedAt;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(folderName);
  return m ? `${m[1]}T12:00:00` : "";
}

/**
 * Every recording folder as plain data for "Ask your meetings": title, date, kind (meeting or chat), the transcript rows
 * (index = the ordinal the viewer scrolls to, time = the [mm:ss] label, continuation lines joined on), and the text of
 * summary.md and notes.md. Newest first. `fsApi` is injectable for tests.
 *
 * @param {string} saveDir
 * @param {{fsApi?: object}} [opts]
 * @returns {Array<{dir: string, folder: string, title: string, date: string, kind: string, rows: Array<{index: number, time: string, text: string}>, summary: string, notes: string}>}
 */
const CORPUS_FILES = ["transcript.md", "summary.md", "notes.md", "brief.md", "meta.json"];
const MAX_CORPUS_FOLDERS = 600;
const corpusCache = new Map(); // folder path -> { sig, doc }: a recording is read again only when one of its files changed

/** A change signature of the folder's four files (mtime and size of each), "" when none can be read. */
function corpusSignature(dir, fsApi) {
  let sig = "";
  for (const name of CORPUS_FILES) {
    try {
      const st = (fsApi.lstatSync ?? fsApi.statSync).call(fsApi, path.join(dir, name));
      sig += `${name}:${st.mtimeMs}:${st.size};`;
    } catch {
      sig += `${name}:-;`;
    }
  }
  return sig;
}

function loadCorpus(saveDir, { fsApi = fs } = {}) {
  let folders;
  try {
    folders = fsApi.readdirSync(saveDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  folders.sort((a, b) => b.name.localeCompare(a.name));
  folders = folders.slice(0, MAX_CORPUS_FOLDERS); // the newest recordings; a question never reads an unbounded library
  const docs = [];
  const seen = new Set();
  for (const folder of folders) {
    const dir = path.join(saveDir, folder.name);
    seen.add(dir);
    const sig = fsApi === fs ? corpusSignature(dir, fsApi) : "";
    const cached = sig ? corpusCache.get(dir) : null;
    if (cached && cached.sig === sig) {
      if (cached.doc) docs.push(cached.doc);
      continue;
    }
    const doc = readCorpusDoc(dir, folder.name, fsApi);
    if (sig) corpusCache.set(dir, { sig, doc });
    if (doc) docs.push(doc);
  }
  if (fsApi === fs) for (const key of corpusCache.keys()) if (key.startsWith(saveDir) && !seen.has(key)) corpusCache.delete(key);
  return docs;
}

/** One recording folder as corpus data, or null when it holds no text. */
function readCorpusDoc(dir, folderName, fsApi) {
  const folder = { name: folderName };
  {
    const transcript = readTextFile(path.join(dir, "transcript.md"), fsApi);
    const summary = readTextFile(path.join(dir, "summary.md"), fsApi);
    const notes = readTextFile(path.join(dir, "notes.md"), fsApi);
    const brief = readTextFile(path.join(dir, "brief.md"), fsApi);
    if (transcript === null && summary === null && notes === null && brief === null) return null;
    let meta = {};
    try {
      meta = JSON.parse(fsApi.readFileSync(path.join(dir, "meta.json"), "utf8"));
    } catch {
      // a folder without meta.json is still readable
    }
    const rows = [];
    for (const line of (transcript ?? "").split("\n")) {
      const m = /^\*\*\[([^\]]*)\]\*\*\s*(.*)$/.exec(line);
      if (m) rows.push({ index: rows.length, time: m[1], text: m[2].replaceAll("**", "") });
      else if (rows.length > 0 && line.trim()) rows.at(-1).text += ` ${line.trim().replace(/^>\s?/, "")}`;
    }
    // Optional OCR text of screenshot rows (a feature that may not exist yet): searched as on-screen text.
    const ocr = [];
    if (Array.isArray(meta.transcript)) {
      meta.transcript.forEach((e, index) => {
        if (typeof e?.ocr === "string" && e.ocr.trim()) ocr.push({ index, uid: e.uid, time: e.elapsed || "", text: e.ocr.slice(0, 2000) });
      });
    }
    return {
      ocr,
      dir,
      folder: folder.name,
      title: meta.title || folder.name,
      date: folderDate(meta.recordedAt, folder.name),
      kind: /\bchat\b/i.test(folder.name) ? "chat" : "meeting",
      rows,
      summary: summary ?? "",
      notes: (notes ?? "").replace(/^# [^\n]*\n+/, ""),
      brief: (brief ?? "").replace(/^# [^\n]*\n+/, ""),
    };
  }
}

/**
 * Case-insensitive search of transcript.md, summary.md and notes.md in every recording folder under
 * saveDir. Each hit carries the folder, meeting title/date, and `index`: the
 * ordinal of the transcript row (rows start with "**[mm:ss]**") that the viewer
 * can scroll to (null for a summary.md or notes.md line); `source` says which file matched.
 *
 * @param {string} saveDir
 * @param {string} query
 * @returns {Array<{dir: string, folder: string, title: string, date: string, index: number|null, source: string, line: string}>}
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
    let info = null;
    let found = false;
    // transcript.md rows count from the first "**[" line; summary.md and notes.md are searched line by line and open the recording at its top.
    for (const [name, source] of [["transcript.md", "transcript"], ["summary.md", "summary"], ["notes.md", "notes"], ["brief.md", "brief"]]) {
      const text = readTextFile(path.join(dir, name));
      if (text === null) continue;
      found = true;
      let row = -1;
      for (const line of text.split("\n")) {
        if (source === "transcript" && /^\*\*\[/.test(line)) row++;
        if ((source === "transcript" && row < 0) || !line.toLowerCase().includes(needle)) continue;
        info ??= readTitleAndDate(dir);
        hits.push({ dir, folder: folder.name, ...info, index: source === "transcript" ? row : null, source, line: line.slice(0, 300) });
        if (hits.length >= MAX_HITS) return hits;
      }
    }
    if (!found) continue; // not a recording folder
    // Chapter titles are searched too; a hit opens the recording at the chapter's first row.
    const { chapters } = loadChapters(dir);
    for (const c of chapters.filter((x) => x.title.toLowerCase().includes(needle))) {
      info ??= readTitleAndDate(dir);
      let row = null;
      try {
        row = Math.max(0, chapterRow(JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")), c.startMs));
      } catch {
        // the recording opens at its top
      }
      hits.push({ dir, folder: folder.name, ...info, index: row, source: "chapter", line: `Chapter: ${c.title}` });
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

module.exports = { loadCorpus, listRecordings, searchRecordings, isInsideSaveDir };
