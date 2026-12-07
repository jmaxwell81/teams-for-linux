"use strict";

const EVENTS = ["meetingStarted", "meetingReminder", "incomingCall", "mention"];
const STOP_KINDS = ["focus", "join", "end", "click"];

/**
 * Repeat-reminder scheduling with an injected clock. A reminder is started when
 * Teams raises something easy to miss; it comes due every `repeatEverySec`
 * (the first repeat that long after the original toast), at most `maxRepeats`
 * times, and ends early when a stop condition is signalled.
 *
 * Pure logic: the caller drives tick() (once a second is plenty) and shows
 * what it returns. Starting a reminder whose key is already active, or was
 * silenced, does nothing, so Teams re-emitting the same toast does not
 * restart the count.
 */
class ReminderScheduler {
  #now;
  #repeatMs;
  #maxRepeats;
  #stopWhen;
  #active = new Map(); // key -> { key, event, title, body, sent, nextAt }
  #silenced = new Set();

  /**
   * @param {object} o
   * @param {() => number} [o.now]
   * @param {number} [o.repeatEverySec]
   * @param {number} [o.maxRepeats]
   * @param {string[]} [o.stopWhen] - any of focus, join, end, click
   */
  constructor({ now = Date.now, repeatEverySec = 60, maxRepeats = 5, stopWhen = STOP_KINDS } = {}) {
    this.#now = now;
    this.#repeatMs = Math.max(1, Number(repeatEverySec) || 60) * 1000;
    this.#maxRepeats = Math.max(0, Math.floor(Number(maxRepeats)));
    if (!Number.isFinite(this.#maxRepeats)) this.#maxRepeats = 5;
    this.#stopWhen = new Set(Array.isArray(stopWhen) ? stopWhen.filter((k) => STOP_KINDS.includes(k)) : STOP_KINDS);
  }

  /** @returns {boolean} true when a new reminder was scheduled */
  start(key, { event, title, body }) {
    if (this.#maxRepeats === 0 || this.#active.has(key) || this.#silenced.has(key)) return false;
    this.#active.set(key, { key, event, title, body, sent: 0, nextAt: this.#now() + this.#repeatMs });
    return true;
  }

  /** End one reminder (its own event ended, e.g. the call stopped ringing). */
  cancel(key) {
    return this.#active.delete(key);
  }

  /** End every reminder of one event type. */
  cancelEvent(event) {
    for (const [key, r] of this.#active) if (r.event === event) this.#active.delete(key);
  }

  /**
   * A stop condition happened: the Teams window got focus, the user joined,
   * the meeting ended, or a reminder was clicked or dismissed. Ends the active
   * reminders if that condition is one the user configured.
   * @returns {string[]} keys that were stopped
   */
  signal(kind) {
    if (!this.#stopWhen.has(kind)) return [];
    const keys = [...this.#active.keys()];
    this.#active.clear();
    return keys;
  }

  /** "Silence reminders" for the current meeting: stop what is active and ignore the same keys from now on. */
  silence() {
    const keys = [...this.#active.keys()];
    for (const k of keys) this.#silenced.add(k);
    this.#active.clear();
    return keys;
  }

  /** Forget silenced keys (a new meeting begins). */
  resetSilence() {
    this.#silenced.clear();
  }

  /** Reminders due now. Each is returned once per repeat and advances. */
  tick() {
    const now = this.#now();
    const due = [];
    for (const r of [...this.#active.values()]) {
      if (now < r.nextAt) continue;
      r.sent += 1;
      r.nextAt = now + this.#repeatMs;
      due.push({ key: r.key, event: r.event, title: r.title, body: r.body, repeat: r.sent, last: r.sent >= this.#maxRepeats });
      if (r.sent >= this.#maxRepeats) this.#active.delete(r.key);
    }
    return due;
  }

  get activeCount() {
    return this.#active.size;
  }
}

/** Which of the user's configured events a notification title/body matches, using the configured patterns. */
function classifyNotification({ title = "", body = "" }, patterns = {}) {
  const text = `${title}\n${body}`.slice(0, 1000);
  for (const event of ["meetingReminder", "mention"]) {
    for (const p of Array.isArray(patterns[event]) ? patterns[event] : []) {
      try {
        if (new RegExp(p, "i").test(text)) return event;
      } catch {
        // a bad user pattern is ignored
      }
    }
  }
  return null;
}

module.exports = { ReminderScheduler, classifyNotification, EVENTS, STOP_KINDS };
