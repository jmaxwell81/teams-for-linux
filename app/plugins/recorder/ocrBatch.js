"use strict";

const path = require("node:path");
const { listUnreadScreenshots, setOcrInFinishedRecording } = require("./snap/store");

const SAVE_EVERY = 5;

/**
 * Read the text on the screenshots of a FINISHED recording that have none yet, one image at a time, saving every few images so
 * a cancel or a crash keeps what was read. A screenshot that held nothing readable is marked read (`ocr: ""`) and is not read again.
 * Never throws: failures are counted in the result.
 * @param {object} o
 * @param {string} o.folder
 * @param {string} o.saveDir
 * @param {{recognize: (file: string, o: {signal?: AbortSignal}) => Promise<{text: string}>, maxChars: () => number}} o.ocr
 * @param {AbortSignal} [o.signal]
 * @param {(p: {done: number, total: number, found: number}) => void} [o.onProgress]
 * @returns {Promise<{ok: true, read: number, found: number, failed: number, cancelled: boolean, total: number} | {ok: false, error: string}>}
 */
async function readRecordingScreenshots({ folder, saveDir, ocr, signal, onProgress = () => {} }) {
  const todo = listUnreadScreenshots({ folder, saveDir });
  if (!todo.ok) return todo;
  const total = todo.files.length;
  let batch = [];
  let found = 0;
  let failed = 0;
  let done = 0;
  let cancelled = false;
  const save = () => {
    if (batch.length === 0) return;
    setOcrInFinishedRecording({ folder, saveDir, results: batch, maxChars: ocr.maxChars() });
    batch = [];
  };
  for (const file of todo.files) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    try {
      const { text } = await ocr.recognize(path.join(folder, file), { signal });
      batch.push({ file, text });
      if (text) found++;
    } catch (error) {
      if (error.code === "CANCELLED") {
        cancelled = true;
        break;
      }
      if (error.code === "UNAVAILABLE") {
        save();
        return { ok: false, error: "tesseract is not installed." };
      }
      failed++; // a timeout or a bad image: left unread, so a later run tries it again
    }
    done++;
    if (batch.length >= SAVE_EVERY) save();
    onProgress({ done, total, found });
  }
  save();
  return { ok: true, read: done - failed, found, failed, cancelled, total };
}

module.exports = { readRecordingScreenshots };
