"use strict";

const { msToTimestamp } = require("../format");
const { newUid } = require("../edit");

/** Names of the images in a recording folder (manual-NNNN by hand, screenshot-NNNN on an interval); never trusted from meta.json without this check. */
const SHOT_FILE = /^(manual|screenshot)-\d{4,}\.(png|jpg|webp)$/;
const MAX_CAPTION = 500;

function cleanCaption(caption) {
  return String(caption ?? "").replaceAll(/\s+/g, " ").trim().slice(0, MAX_CAPTION);
}

/** manual-0007.png: one past the highest number among `taken` file names. */
function nextManualName(taken, ext) {
  let max = 0;
  for (const name of taken) {
    const m = /^manual-(\d+)\./.exec(String(name));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `manual-${String(max + 1).padStart(4, "0")}.${ext}`;
}

/** The transcript row for an image the user added by hand; `file` is relative to the recording folder. */
function shotEntry({ file, caption, timestamp }) {
  const ts = Math.max(0, Math.round(Number(timestamp) || 0));
  return { uid: newUid(), elapsed: msToTimestamp(ts), timestamp: ts, author: "Screenshot", text: cleanCaption(caption), source: "shot", images: [{ file, alt: "Screenshot" }] };
}

/** The row of an interval screenshot (recorder.screenshotsInline): same shape as a manual one, flagged `auto`, no caption. */
function autoShotEntry({ file, timestamp }) {
  const ts = Math.max(0, Math.round(Number(timestamp) || 0));
  const elapsed = msToTimestamp(ts);
  return { uid: newUid(), source: "shot", auto: true, author: "Screenshot", text: "", elapsed, timestamp: ts, images: [{ file, alt: `Screenshot ${elapsed}` }] };
}

module.exports = { SHOT_FILE, shotEntry, autoShotEntry, nextManualName, cleanCaption };
