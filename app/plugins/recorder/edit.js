"use strict";

const crypto = require("node:crypto");

const MAX_EDIT_TEXT = 20000;
const MAX_SHOT_CAPTION = 500;

/** A short id, unique within a recording for all practical purposes; rows keep it for life so an edit can name them. */
const newUid = () => crypto.randomBytes(6).toString("hex");

/**
 * Check the text a user typed over a transcript row. Text rows need 1..20000 characters after trimming (an empty
 * edit is refused, never a delete); a screenshot row only has a caption, which may be emptied (max 500).
 * Line breaks stay, but no line may start with "**[" because that is how transcript.md marks the start of a row.
 * @returns {{ok: true, text: string} | {ok: false, error: string}}
 */
function cleanEditText(text, { shot = false } = {}) {
  if (typeof text !== "string") return { ok: false, error: "The text must be a string." };
  const clean = text
    .replaceAll(/\r\n?/g, "\n")
    .replaceAll(/(?!\n)\p{Cc}/gu, " ")
    .trim()
    .replaceAll(/\n(?=\*\*\[)/g, "\n ");
  if (!shot && clean.length === 0) return { ok: false, error: "The line cannot be empty." };
  const max = shot ? MAX_SHOT_CAPTION : MAX_EDIT_TEXT;
  if (clean.length > max) return { ok: false, error: `The text is longer than ${max} characters.` };
  return { ok: true, text: clean };
}

/**
 * Find the row an edit names: by `uid`, or (recordings made before ids existed) by `index` when the row's text is
 * still `expected`. A stale index is refused rather than guessed.
 * @returns {{ok: true, index: number} | {ok: false, error: string}}
 */
function findEntry(rows, { uid, index, expected } = {}) {
  if (typeof uid === "string" && uid) {
    const i = rows.findIndex((e) => e?.uid === uid);
    return i >= 0 ? { ok: true, index: i } : { ok: false, error: "That line is no longer in the recording. Reopen the recording." };
  }
  const i = Number(index);
  if (Number.isInteger(i) && rows[i] && typeof expected === "string" && rows[i].text === expected) return { ok: true, index: i };
  return { ok: false, error: "The recording changed. Reopen it and try again." };
}

module.exports = { newUid, cleanEditText, findEntry, MAX_EDIT_TEXT, MAX_SHOT_CAPTION };
