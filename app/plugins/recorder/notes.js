"use strict";

const { msToTimestamp } = require("./format");
const { newUid } = require("./edit");

// Notes: text (Markdown) the user adds to a transcript by hand, now or at a chosen time. Each is a transcript row with source "note"
// (uid, elapsed, timestamp, author, text), so it is edited through edit.js, sorts by time and reaches the viewer, the search index,
// the summary and the pack like any row. Kept apart from the caption rows in the session, like bookmarks and hand-added images.

const MAX_NOTE_CHARS = 8000;
const MAX_NOTE_LINE = 2000;
const MAX_AUTHOR = 60;
const DEFAULT_AUTHOR = "Note";
const SLACK_MS = 5000; // a note may be stamped this far past the end of what is recorded so far

/**
 * Check the text of a note: a string, line breaks kept, control characters (other than the line break) replaced by a space,
 * trimmed, 1..8000 characters and no line longer than 2000.
 * @returns {{ok: true, text: string} | {ok: false, error: string}}
 */
function cleanNoteText(text) {
  if (typeof text !== "string") return { ok: false, error: "The note must be text." };
  const clean = text.replaceAll(/\r\n?/g, "\n").replaceAll(/(?!\n)\p{Cc}/gu, " ").trim();
  if (clean.length === 0) return { ok: false, error: "The note cannot be empty." };
  if (clean.length > MAX_NOTE_CHARS) return { ok: false, error: `The note is longer than ${MAX_NOTE_CHARS} characters.` };
  if (clean.split("\n").some((l) => l.length > MAX_NOTE_LINE)) return { ok: false, error: `A line of the note is longer than ${MAX_NOTE_LINE} characters. Add line breaks.` };
  return { ok: true, text: clean };
}

/** The author label: one line, no Markdown or HTML marks, at most 60 characters; "Note" when nothing is left. */
function cleanAuthor(author) {
  const a = String(author ?? "").replaceAll(/\p{Cc}/gu, " ").replaceAll(/[*_`[\]<>|\\]/g, "").replaceAll(/\s+/g, " ").trim().slice(0, MAX_AUTHOR).trim();
  return a || DEFAULT_AUTHOR;
}

/** The latest time (ms into the recording) a note may be stamped with when `elapsedMs` has been recorded. */
const latestNoteMs = (elapsedMs) => Math.max(0, Math.round(Number(elapsedMs) || 0)) + SLACK_MS;

/**
 * A note row at `timestamp` ms into the meeting.
 * @returns {{ok: true, entry: object} | {ok: false, error: string}}
 */
function noteEntry({ text, author, timestamp = 0 } = {}) {
  const clean = cleanNoteText(text);
  if (!clean.ok) return clean;
  const ts = Math.max(0, Math.round(Number(timestamp) || 0));
  return { ok: true, entry: { uid: newUid(), elapsed: msToTimestamp(ts), timestamp: ts, author: cleanAuthor(author), text: clean.text, source: "note" } };
}

/** One line of the note as safe transcript.md text: no raw HTML, no image syntax. */
const safeLine = (l) => l.replaceAll("<", "&lt;").replaceAll("![", "!\\[").trimEnd();

/**
 * The transcript.md block of a note: `**[mm:ss]** 📝 **Note:** first line`, then every further line prefixed "> " (an empty line
 * as ">") so nothing the user typed can start a row, a heading or an image; the trailing newline leaves a blank line after it.
 */
function noteBlock(e) {
  const author = cleanAuthor(e.author);
  const label = author === DEFAULT_AUTHOR ? "Note" : `Note by ${author}`;
  const [first, ...rest] = String(e.text ?? "").replaceAll(/\r\n?/g, "\n").replaceAll(/(?!\n)\p{Cc}/gu, " ").trim().split("\n");
  const head = `**[${e.elapsed}]** 📝 **${label}:** ${safeLine(first ?? "")}`.trimEnd();
  if (rest.length === 0) return head;
  return `${head}\n${rest.map((l) => (l.trim() ? `> ${safeLine(l)}` : ">")).join("\n")}\n`;
}

module.exports = { MAX_NOTE_CHARS, MAX_NOTE_LINE, MAX_AUTHOR, DEFAULT_AUTHOR, SLACK_MS, cleanNoteText, cleanAuthor, latestNoteMs, noteEntry, noteBlock };
