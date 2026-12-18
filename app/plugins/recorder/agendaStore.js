"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { threadIdFromJoinUrl, seriesKeyOf, isJoinUrl, KEY_RE } = require("./meetingIdentity");

// The calendar agenda Outlook II publishes on AppBus as `calendar.agenda` (appbus-spec.md): the next days of events with an exact
// subject, a join link and a stable key. The latest valid one is kept in memory and in one small file so a restart does not lose it.
// Anything that breaks the contract is ignored, never partly used (an event that breaks a rule is dropped, a bad envelope is dropped whole).

const MAX_EVENTS = 150;
const MAX_BYTES = 64 * 1024;
const MAX_SUBJECT = 200;
const MAX_LOCATION = 120;
const MAX_ATTENDEES = 50;
const MAX_NAME = 200;
const MAX_WINDOW_DAYS = 60;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

const isoMs = (v) => {
  if (typeof v !== "string" || v.length > 40 || !ISO_RE.test(v)) return 0;
  const n = Date.parse(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const optString = (v, max) => (v === undefined ? "" : typeof v === "string" && v.length <= max ? v.trim() : null);
const optBool = (v) => v === undefined || typeof v === "boolean";

/** One event of the contract as { key, subject, start, end (ms), ... }, or null when it breaks a rule. */
function validateEvent(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  if (typeof e.key !== "string" || !KEY_RE.test(e.key)) return null;
  if (typeof e.subject !== "string" || e.subject.trim() === "" || e.subject.length > MAX_SUBJECT) return null;
  const start = isoMs(e.start);
  const end = isoMs(e.end);
  if (!start || !end || end <= start) return null;
  if (!optBool(e.allDay) || !optBool(e.online) || !optBool(e.recurring)) return null;
  let joinUrl = "";
  if (e.joinUrl !== undefined) {
    if (!isJoinUrl(e.joinUrl)) return null;
    joinUrl = e.joinUrl;
  }
  const organizer = optString(e.organizer, MAX_NAME);
  const location = optString(e.location, MAX_LOCATION);
  if (organizer === null || location === null) return null;
  let attendees = [];
  if (e.attendees !== undefined) {
    if (!Array.isArray(e.attendees) || e.attendees.length > MAX_ATTENDEES || e.attendees.some((a) => typeof a !== "string" || a.length > MAX_NAME)) return null;
    attendees = e.attendees.map((a) => a.trim()).filter(Boolean);
  }
  const subject = e.subject.trim();
  return {
    key: e.key,
    subject,
    start,
    end,
    allDay: e.allDay === true,
    online: e.online === true || joinUrl !== "",
    joinUrl,
    threadId: threadIdFromJoinUrl(joinUrl),
    seriesKey: seriesKeyOf({ joinUrl, subject }),
    organizer,
    location,
    recurring: e.recurring === true,
    attendees,
  };
}

/**
 * The agenda data of a `calendar.agenda` event as { generatedAt (ms), windowDays, events }, or null when the envelope breaks the
 * contract: not an object, over 64 KB, a bad generatedAt or windowDays, more than 150 events. Events that break a rule are dropped.
 */
function validateAgenda(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.events) || data.events.length > MAX_EVENTS) return null;
  let size;
  try {
    size = JSON.stringify(data).length;
  } catch {
    return null;
  }
  if (size > MAX_BYTES) return null;
  const generatedAt = isoMs(data.generatedAt);
  if (!generatedAt) return null;
  const windowDays = data.windowDays === undefined ? 7 : data.windowDays;
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > MAX_WINDOW_DAYS) return null;
  const seen = new Set();
  const events = [];
  for (const raw of data.events) {
    const e = validateEvent(raw);
    if (!e || seen.has(e.key)) continue;
    seen.add(e.key);
    events.push(e);
  }
  events.sort((a, b) => a.start - b.start);
  return { generatedAt, windowDays, events };
}

/** The agenda as the latest valid `calendar.agenda`, with the lookups the recorder needs. */
class AgendaStore {
  #file;
  #agenda = null; // { generatedAt, windowDays, events }
  #raw = null; // the accepted data, as it is written to the file

  /** @param {{file?: string}} [o] - `file`: where the last agenda is kept (none: memory only) */
  constructor({ file = "" } = {}) {
    this.#file = file;
    this.#load();
  }

  #load() {
    if (!this.#file) return;
    try {
      if (fs.statSync(this.#file).size > MAX_BYTES + 1024) return;
      const raw = JSON.parse(fs.readFileSync(this.#file, "utf8"));
      const agenda = validateAgenda(raw);
      if (agenda) {
        this.#agenda = agenda;
        this.#raw = raw;
      }
    } catch {
      // no file yet, or a damaged one: start empty
    }
  }

  #save() {
    if (!this.#file || !this.#raw) return;
    const tmp = `${this.#file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.#raw), { mode: 0o600 });
      fs.renameSync(tmp, this.#file);
    } catch (error) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // nothing to clean
      }
      console.warn("[Recorder] Could not save the calendar agenda", { code: error?.code });
    }
  }

  /** An envelope from the bus: true when it was a valid `calendar.agenda` and replaced the agenda. */
  onBusEvent(event) {
    if (event?.type !== "calendar.agenda") return false;
    const agenda = validateAgenda(event.data);
    if (!agenda) {
      console.warn("[Recorder] Ignored an invalid calendar agenda");
      return false;
    }
    // An older publication never replaces a newer one (a republish after a reconnect can arrive late).
    if (this.#agenda && agenda.generatedAt < this.#agenda.generatedAt) return false;
    this.#agenda = agenda;
    this.#raw = JSON.parse(JSON.stringify(event.data));
    this.#save();
    return true;
  }

  /** The latest agenda ({ generatedAt, windowDays, events }) or null. */
  agenda() {
    return this.#agenda;
  }

  /** Events that are not all-day, with an optional filter. */
  #timed() {
    return (this.#agenda?.events ?? []).filter((e) => !e.allDay);
  }

  /** Events that start within `leadMs` or are running (not ended), nearest start first. */
  upcomingList(now = Date.now(), leadMs = 5 * 60 * 1000) {
    return this.#timed()
      .filter((e) => now >= e.start - leadMs && now < e.end)
      .sort((a, b) => Math.abs(now - a.start) - Math.abs(now - b.start));
  }

  /** The event to prepare for at `now`, or null. */
  upcoming(now = Date.now(), leadMs = 5 * 60 * 1000) {
    return this.upcomingList(now, leadMs)[0] ?? null;
  }

  /** Events whose window holds `ts` (a recording may start `leadMs` before the event), closest start first. */
  eventsAt(ts, leadMs = 10 * 60 * 1000) {
    return this.#timed()
      .filter((e) => ts >= e.start - leadMs && ts <= e.end)
      .sort((a, b) => Math.abs(ts - a.start) - Math.abs(ts - b.start));
  }

  /** The event whose window holds `ts` (the closest start wins), or null. */
  eventAt(ts, leadMs = 10 * 60 * 1000) {
    return this.eventsAt(ts, leadMs)[0] ?? null;
  }

  /** The event with this key, or null. */
  byKey(key) {
    return (this.#agenda?.events ?? []).find((e) => e.key === key) ?? null;
  }

  /** Events that have not ended yet (all-day ones too), in start order. */
  ahead(now = Date.now()) {
    return (this.#agenda?.events ?? []).filter((e) => e.end > now);
  }
}

module.exports = { AgendaStore, validateAgenda, validateEvent, MAX_EVENTS, MAX_BYTES };
