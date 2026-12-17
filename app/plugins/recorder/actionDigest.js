"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./session");
const { listOpenItems, countOpenItems, isoDay } = require("./openItems");

const FIRST_CHECK_MS = 30000;
const DEFAULT_TIME = "09:00";
const CHECK_MS = 60 * 1000;

/** "HH:MM" to minutes after midnight; anything else (a bad setting) falls back to 09:00. */
function parseDigestTime(value) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? "").trim());
  const [h, min] = (m ? [m[1], m[2]] : DEFAULT_TIME.split(":")).map(Number);
  return h * 60 + min;
}

/** True for a usable "HH:MM" (the setting is checked before it is saved). */
const isValidDigestTime = (value) => /^([01]?\d|2[0-3]):([0-5]\d)$/.test(String(value ?? "").trim());

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The notification text: counts only, never an item's words. */
function digestText({ open, overdue, today }) {
  const parts = [plural(open, "open action item")];
  if (overdue) parts.push(`${overdue} overdue`);
  if (today) parts.push(`${today} due today`);
  return parts.join(", ");
}

/**
 * Once a day, at recorder.actions.digestTime or the first check after it (a laptop that was asleep, or an app started later in
 * the day), count the open action items. recorder.actions.digest shows a desktop notification with the counts; recorder.actions.remind
 * emits `recorder.actions.due` ({overdue, today, open}) for other plugins (Reminders) when something is overdue or due today.
 * The last day done is kept in a small file, so a restart does not repeat it. The clock is injected for tests.
 */
class ActionDigest {
  #getConfig;
  #getSaveDir;
  #stateFile;
  #notify;
  #emit;
  #first = null;
  #now;
  #list;
  #timer = null;

  /**
   * @param {object} o
   * @param {() => object} o.getConfig - config.recorder.actions, read on every check
   * @param {() => string} o.getSaveDir
   * @param {string} o.stateFile - where the last digest day is kept
   * @param {(title: string, body: string) => void} o.notify
   * @param {(counts: {open: number, overdue: number, today: number}) => void} [o.emit]
   * @param {() => number} [o.now]
   * @param {(o: {saveDir: string}) => object[]} [o.list]
   */
  constructor({ getConfig, getSaveDir, stateFile, notify, emit = () => {}, now = Date.now, list = listOpenItems }) {
    this.#getConfig = getConfig;
    this.#getSaveDir = getSaveDir;
    this.#stateFile = stateFile;
    this.#notify = notify;
    this.#emit = emit;
    this.#now = now;
    this.#list = list;
  }

  /** Check now and then once a minute. */
  start() {
    this.stop();
    // The first check waits until every plugin has started: the Reminders plugin activates after this one and would otherwise miss
    // the day's recorder.actions.due event (the day is marked done as soon as it fires).
    this.#first = setTimeout(() => this.check(), FIRST_CHECK_MS);
    this.#first.unref?.();
    this.#timer = setInterval(() => this.check(), CHECK_MS);
    this.#timer.unref?.();
  }

  stop() {
    clearTimeout(this.#first);
    clearInterval(this.#timer);
    this.#timer = null;
  }

  #lastDay() {
    try {
      const day = JSON.parse(fs.readFileSync(this.#stateFile, "utf8"))?.lastDay;
      return typeof day === "string" ? day : "";
    } catch {
      return "";
    }
  }

  #saveDay(day) {
    try {
      fs.mkdirSync(path.dirname(this.#stateFile), { recursive: true });
      writeFileAtomic(this.#stateFile, JSON.stringify({ lastDay: day }));
    } catch (error) {
      console.warn("[Recorder] Could not save the digest day", { code: error.code });
    }
  }

  /**
   * @returns {{open: number, overdue: number, today: number}|null} the counts when a digest ran now, null when it is not due
   *   (switched off, before the time, or already done today)
   */
  check() {
    const cfg = this.#getConfig() ?? {};
    const digest = cfg.digest !== false;
    const remind = cfg.remind === true;
    if (!digest && !remind) return null;
    const ms = this.#now();
    const d = new Date(ms);
    if (d.getHours() * 60 + d.getMinutes() < parseDigestTime(cfg.digestTime)) return null;
    const day = isoDay(ms);
    if (this.#lastDay() === day) return null;
    this.#saveDay(day); // before anything is shown: a crash must not make it fire again
    let counts;
    try {
      counts = countOpenItems(this.#list({ saveDir: this.#getSaveDir() }), ms);
    } catch (error) {
      console.warn("[Recorder] Action item digest failed", { code: error.code });
      return null;
    }
    if (digest && counts.open > 0) this.#notify("Open action items", digestText(counts));
    if (remind && counts.overdue + counts.today > 0) {
      try {
        this.#emit(counts);
      } catch (error) {
        console.warn("[Recorder] Action item reminder failed", { code: error.code }); // a listener that throws must not escape the timer
      }
    }
    return counts;
  }
}

module.exports = { ActionDigest, parseDigestTime, isValidDigestTime, digestText, DEFAULT_TIME };
