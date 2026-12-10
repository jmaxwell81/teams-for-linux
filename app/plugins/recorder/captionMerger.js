"use strict";

const dedup = require("./dedup");
const { msToTimestamp } = require("./format");
const { newUid } = require("./edit");

// Recent entries to consider, within this much elapsed time. A Teams Room can
// interleave TWO speakers' captions under one author, so a single "last text per
// author" slot ping-pongs and never consolidates; scanning a bounded window of
// recent entries does.
const MERGE_LOOKBACK = 24;
const MERGE_WINDOW_MS = 30000;

/**
 * Folds the progressive captions Teams re-emits into one transcript row per
 * utterance. Pure data in, change events out: no DOM, no IPC. The renderer tool
 * feeds it caption rows and forwards the returned events to the main process.
 *
 * Event shape: { op: "add" | "update", index, entry }.
 */
class CaptionMerger {
  #transcript = [];
  #seen = new Set(); // `${author}|||${text}` of every row we hold
  #authorLastText = new Map(); // author -> last observed text
  #authorLastIdx = new Map(); // author -> last transcript index (O(1) lookup)
  #shadow = new Map(); // uid of a corrected row -> the caption text the page last sent for it (memory only, never saved)

  get transcript() {
    return this.#transcript;
  }

  /** Rebuild state from entries already recorded (re-attach after a reload). */
  restore(entries) {
    this.reset();
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!e || typeof e.text !== "string") continue;
      this.#transcript.push(e);
      this.#seen.add(`${e.author}|||${e.text}`);
      this.#authorLastText.set(e.author, e.text);
      this.#authorLastIdx.set(e.author, this.#transcript.length - 1);
    }
  }

  reset() {
    this.#transcript = [];
    this.#seen.clear();
    this.#authorLastText.clear();
    this.#authorLastIdx.clear();
    this.#shadow.clear();
  }

  /**
   * The user replaced the text of row `uid`. The row is frozen from now on: the page keeps sending the words Teams
   * heard, so what it sent is remembered here (in memory only) to recognise those captions and ignore them.
   * @returns {boolean} false when no row has that uid
   */
  correct(uid, text) {
    const e = this.#transcript.find((row) => row.uid === uid);
    if (!e) return false;
    if (!e.corrected) this.#shadow.set(uid, e.text);
    e.text = text;
    e.corrected = true;
    this.#seen.add(`${e.author}|||${text}`);
    return true;
  }

  /**
   * Mark rows as already seen without adding them. A second recording on the
   * same page must not scrape the previous meeting's still-visible captions.
   */
  seed(rows) {
    for (const { author, text } of rows) {
      if (!text) continue;
      this.#seen.add(`${author}|||${text}`);
      this.#authorLastText.set(author, text);
    }
  }

  /** Forget per-author partial state so the next caption starts a fresh row. */
  clearAuthorState() {
    this.#authorLastText.clear();
    this.#authorLastIdx.clear();
  }

  #findMergeTarget(author, text, nowElapsed) {
    const bN = dedup.tokenize(text).map((t) => t.norm);
    let scanned = 0;
    for (let i = this.#transcript.length - 1; i >= 0 && scanned < MERGE_LOOKBACK; i--, scanned++) {
      const e = this.#transcript[i];
      if (!e || e.author !== author || e.source === "chat") continue;
      if (nowElapsed - (e.timestamp || 0) > MERGE_WINDOW_MS) break; // too old to be the same utterance
      // A corrected row is compared by what the page last sent for it, not by the user's wording.
      const shown = e.corrected ? (this.#shadow.get(e.uid) ?? e.text) : e.text;
      if (text === shown) return { idx: i, mode: "same", better: shown };
      if (shown && text.startsWith(shown)) return { idx: i, mode: "extend", better: text };
      const aN = dedup.tokenize(shown).map((t) => t.norm);
      if (dedup.isContiguousSubsequence(bN, aN)) return { idx: i, mode: "extend", better: text }; // prev inside new
      if (dedup.isContiguousSubsequence(aN, bN)) return { idx: i, mode: "partial", better: shown }; // new inside prev
      if (dedup.isNearDuplicate(aN, bN)) {
        return { idx: i, mode: "near", better: dedup.pickBetterCaption(shown, text) };
      }
    }
    return null;
  }

  /**
   * @param {string} author
   * @param {string} text
   * @param {number} nowElapsed - ms since the recording started
   * @returns {{op: string, index: number, entry: object} | null} null when nothing changed
   */
  ingest(author, text, nowElapsed) {
    if (!text) return null;
    // Identical to this author's most-recent observed text: nothing changed.
    if ((this.#authorLastText.get(author) || "") === text) return null;

    const tgt = this.#findMergeTarget(author, text, nowElapsed);
    if (tgt) {
      this.#authorLastText.set(author, text);
      if (tgt.mode === "partial") return null; // a shorter piece of a fuller entry
      const e = this.#transcript[tgt.idx];
      this.#authorLastIdx.set(author, tgt.idx);
      if (e.corrected) {
        // Keep the user's wording; only follow what the page sends so its next caption is still recognised.
        this.#shadow.set(e.uid, tgt.better);
        this.#seen.add(`${author}|||${tgt.better}`);
        return null;
      }
      if (tgt.better === e.text) return null;
      this.#seen.delete(`${author}|||${e.text}`);
      e.text = tgt.better;
      this.#seen.add(`${author}|||${tgt.better}`);
      return { op: "update", index: tgt.idx, entry: e };
    }

    const key = `${author}|||${text}`;
    if (this.#seen.has(key)) return null;
    this.#seen.add(key);
    this.#authorLastText.set(author, text);

    const entry = { uid: newUid(), elapsed: msToTimestamp(nowElapsed), timestamp: nowElapsed, author, text };
    this.#transcript.push(entry);
    this.#authorLastIdx.set(author, this.#transcript.length - 1);
    return { op: "add", index: this.#transcript.length - 1, entry };
  }

  /** Meeting-chat message folded into the transcript (never merged). */
  addChat(entry) {
    entry.uid ??= newUid();
    this.#transcript.push(entry);
    this.#authorLastIdx.set(entry.author, this.#transcript.length - 1);
    return { op: "add", index: this.#transcript.length - 1, entry };
  }
}

module.exports = CaptionMerger;
