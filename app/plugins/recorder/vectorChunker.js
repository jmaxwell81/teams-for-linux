"use strict";

const crypto = require("node:crypto");
const { parseActionItems } = require("./actionItems");

// Turns what one recording folder holds into passages for the search index (vectorIndex.js). Pure: it gets the parsed
// meta.json and the text of summary.md and notes.md and returns [{kind, row, startMs, text}]. Everything in a passage is
// untrusted text from a meeting; it is stored and compared as data and never interpreted.

/** The kinds a passage can have; the viewer's filter and the IPC allowlist use this list. */
const KINDS = ["transcript", "chat", "summary", "action", "notes", "brief", "shot"];
const KINDS = ["transcript", "chat", "summary", "action", "notes", "shot", "chapter"];

const MAX_CHARS = 1500; // one passage, cut here
const MIN_CHARS = 12; // shorter passages say nothing
const WINDOW_ROWS = 6; // transcript rows per passage
const WINDOW_STEP = 5; // so consecutive windows share one row
const NOTES_GROUP_CHARS = 800;
const MAX_PER_RECORDING = 4000;

const clean = (s) => String(s ?? "").replaceAll(/\s+/g, " ").trim();
const cap = (s) => (s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s);

/** A short stable hash of a passage's text (case and spacing do not matter). */
function textHash(text) {
  return crypto.createHash("sha1").update(clean(text).toLowerCase()).digest("hex").slice(0, 16);
}

function rowLine(e) {
  const who = e.author ? `${clean(e.author)}: ` : "";
  const files = Array.isArray(e.attachments) && e.attachments.length > 0 ? ` [attached: ${e.attachments.map(clean).join(", ")}]` : "";
  return `${who}${clean(e.text)}${files}`;
}

function startOf(meta, e) {
  const t = Number(e?.timestamp);
  const s = Number(meta.startTime);
  return Number.isFinite(t) && Number.isFinite(s) && t >= s ? Math.round(t - s) : 0;
}

/** Transcript rows (or chat messages) in windows of 6 rows with one row of overlap. `row` is the first row's index in meta.transcript. */
function transcriptPassages(meta, kind) {
  const lines = [];
  (meta.transcript ?? []).forEach((e, idx) => {
    if (!e || e.source === "shot") return;
    const line = rowLine(e);
    if (line.length > 0 && clean(e.text)) lines.push({ idx, line, startMs: startOf(meta, e) });
  });
  const out = [];
  for (let i = 0; i < lines.length; i += WINDOW_STEP) {
    const win = lines.slice(i, i + WINDOW_ROWS);
    out.push({ kind, row: win[0].idx, startMs: win[0].startMs, text: win.map((l) => l.line).join("\n") });
    if (i + WINDOW_ROWS >= lines.length) break;
  }
  return out;
}

/** summary.md: one passage per section (heading and its bullets); a long section is split into groups of whole bullets. Action Items has its own kind. */
function summaryPassages(markdown) {
  const out = [];
  let heading = "";
  let buf = [];
  const flush = () => {
    const body = buf.map(clean).filter(Boolean);
    buf = [];
    if (!body.length || /^action items?$/i.test(heading)) return;
    let group = [];
    let len = 0;
    const emit = () => {
      if (group.length) out.push({ kind: "summary", row: out.length, startMs: 0, text: `${heading ? `${heading}: ` : ""}${group.join(" ")}` });
      group = [];
      len = 0;
    };
    for (const line of body) {
      if (len + line.length > NOTES_GROUP_CHARS && group.length) emit();
      group.push(line);
      len += line.length;
    }
    emit();
  };
  for (const raw of String(markdown ?? "").split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(raw);
    if (h) {
      flush();
      heading = clean(h[1].replaceAll(/\*\*|__/g, ""));
    } else buf.push(raw.replace(/^\s*(?:[-*+•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, "").replaceAll(/\*\*|__/g, ""));
  }
  flush();
  return out;
}

/** One passage per action item, with owner and due date in the text. */
function actionPassages(markdown) {
  return parseActionItems(markdown).map((a, i) => ({
    kind: "action",
    row: i,
    startMs: 0,
    text: `Action item for ${a.owner}: ${a.task}${a.due ? ` (due ${a.due})` : ""}`,
  }));
}

/** notes.md: paragraphs grouped up to about 800 characters. */
function notesPassages(markdown) {
  const paras = String(markdown ?? "")
    .replace(/^# [^\n]*\n+/, "")
    .split(/\n\s*\n/)
    .map(clean)
    .filter(Boolean);
  const out = [];
  let group = [];
  let len = 0;
  const emit = () => {
    if (group.length) out.push({ kind: "notes", row: out.length, startMs: 0, text: group.join("\n") });
    group = [];
    len = 0;
  };
  for (const p of paras) {
    if (len + p.length > NOTES_GROUP_CHARS && group.length) emit();
    group.push(p);
    len += p.length;
  }
  emit();
  return out;
}

/** One passage per chapter title, at the chapter's start; `row` is the transcript row it opens at (-1 when there is none). */
function chapterPassages(meta, chapters) {
  const { chapterRow } = require("./chapters");
  return (Array.isArray(chapters) ? chapters : []).map((c) => ({ kind: "chapter", row: Math.max(0, chapterRow(meta, c.startMs)), startMs: c.startMs, text: `Chapter: ${c.title}` }));
}

/** Index of the transcript row nearest after `timestamp`, so a screenshot hit opens at the right line. */
function rowAt(meta, timestamp) {
  const rows = meta.transcript ?? [];
  let lo = 0;
  let hi = rows.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Number(rows[mid]?.timestamp) >= timestamp) (best = mid), (hi = mid - 1);
    else lo = mid + 1;
  }
  return best;
}

/** Screenshot captions and OCR text: from shot rows in the transcript (text, ocr), images attached to rows, and meta.shots entries (ocr, caption). */
function shotPassages(meta) {
  const out = [];
  const add = (row, startMs, parts) => {
    const text = parts.map(clean).filter(Boolean).join("\n");
    if (text) out.push({ kind: "shot", row, startMs, text });
  };
  (meta.transcript ?? []).forEach((e, idx) => {
    if (!e) return;
    if (e.source === "shot") add(idx, startOf(meta, e), [e.text, e.ocr]);
    for (const im of Array.isArray(e.images) ? e.images : []) add(idx, startOf(meta, e), [im?.caption, im?.ocr]);
  });
  for (const s of Array.isArray(meta.shots) ? meta.shots : []) {
    if (typeof s?.ocr !== "string" && typeof s?.caption !== "string") continue;
    const t = Number(s.timestamp);
    add(Number.isFinite(t) ? rowAt(meta, t) : -1, Number.isFinite(t) && Number.isFinite(Number(meta.startTime)) ? Math.max(0, Math.round(t - meta.startTime)) : 0, [s.caption, s.ocr]);
  }
  return out;
}

/**
 * All passages of one recording: capped to 1500 characters each, short and duplicate ones dropped (a passage whose text
 * repeats an earlier one in the same recording is kept once), at most 4000 per recording.
 *
 * @param {{meta: object, summary?: string, notes?: string, brief?: string}} input
 * @returns {Array<{kind: string, row: number, startMs: number, text: string, hash: string}>}
 */
function chunkRecording({ meta, summary = "", notes = "", brief = "" }) {
 * @param {{meta: object, summary?: string, notes?: string, chapters?: {startMs: number, title: string}[]}} input
 * @returns {Array<{kind: string, row: number, startMs: number, text: string, hash: string}>}
 */
function chunkRecording({ meta, summary = "", notes = "", chapters = [] }) {
  const m = meta && typeof meta === "object" ? meta : {};
  const all = [
    ...chapterPassages(m, chapters),
    ...summaryPassages(summary),
    ...actionPassages(summary),
    ...notesPassages(notes),
    ...notesPassages(brief).map((p) => ({ ...p, kind: "brief" })), // the pre-meeting brief (brief.md) is cut like notes
    ...transcriptPassages(m, m.kind === "chat" ? "chat" : "transcript"),
    ...shotPassages(m),
  ];
  const seen = new Set();
  const out = [];
  for (const p of all) {
    const text = cap(p.text.trim());
    if (clean(text).length < MIN_CHARS) continue;
    const hash = textHash(text);
    if (seen.has(hash)) continue;
    seen.add(hash);
    out.push({ kind: p.kind, row: p.row, startMs: p.startMs, text, hash });
    if (out.length >= MAX_PER_RECORDING) break;
  }
  return out;
}

module.exports = { chunkRecording, textHash, KINDS, MAX_CHARS, MIN_CHARS, MAX_PER_RECORDING, summaryPassages, actionPassages, notesPassages, transcriptPassages, shotPassages };
