"use strict";

// Calendar linking: Outlook II publishes calendar.event.current on AppBus; a recording that starts inside that event's
// window and has no real meeting name takes the event's subject as its title. calendar.agenda (agendaStore.js) adds the events of
// the next days with their join links; the two sources are merged here (an agenda event wins over the current-event copy of itself).

const { AgendaStore } = require("./agendaStore");
const { threadIdFromJoinUrl, seriesKeyOf, isJoinUrl, KEY_RE } = require("./meetingIdentity");

const LEAD_MS = 10 * 60 * 1000; // a recording may start this long before the event does
const MAX_EVENTS = 20;
const GENERIC = /^(call with\b|(microsoft teams )?(meeting|meet now|meet|call|chat)( now)?$|(instant|ad.?hoc) meeting$)/i;

/** A Teams meeting name that says nothing: empty, "Meeting", "Meet now", "Call with ...". */
const isGenericName = (name) => {
  const n = String(name ?? "").trim();
  return n === "" || GENERIC.test(n);
};

const toMs = (v) => {
  const n = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

class CalendarLink {
  #events = new Map(); // key -> { key, subject, start, end, attendees, joinUrl }
  #agenda;

  /** @param {{agendaFile?: string}} [o] - where the last calendar.agenda is kept across restarts */
  constructor({ agendaFile = "" } = {}) {
    this.#agenda = new AgendaStore({ file: agendaFile });
  }

  /** The agenda store (agenda(), upcoming(), eventAt(), byKey()). */
  get agendaStore() {
    return this.#agenda;
  }

  /** An envelope from the bus; anything but a well-formed calendar.event.current or calendar.agenda is ignored. */
  onBusEvent(event) {
    if (event?.type === "calendar.agenda") return this.#agenda.onBusEvent(event);
    if (event?.type !== "calendar.event.current") return false;
    const d = event.data ?? {};
    const subject = typeof d.subject === "string" ? d.subject.trim().slice(0, 200) : "";
    const start = toMs(d.start);
    const end = toMs(d.end);
    if (!subject || !start || !end || end <= start) return false;
    const attendees = (Array.isArray(d.attendees) ? d.attendees : []).filter((a) => typeof a === "string").slice(0, 100);
    const joinUrl = isJoinUrl(d.joinUrl) ? d.joinUrl : "";
    const key = typeof d.key === "string" && KEY_RE.test(d.key) ? d.key : `${start}|${subject}`;
    this.#events.delete(key);
    this.#events.set(key, { key, subject, start, end, attendees, joinUrl });
    while (this.#events.size > MAX_EVENTS) this.#events.delete(this.#events.keys().next().value);
    return true;
  }

  /** Every known event as { key, subject, start, end, attendees, joinUrl, threadId, seriesKey, ... }: agenda events plus current-event ones that the agenda does not hold. */
  #all() {
    const agenda = this.#agenda.agenda()?.events ?? [];
    const out = agenda.filter((e) => !e.allDay).map((e) => ({ ...e }));
    for (const c of this.#events.values()) {
      const twin = out.find((e) => e.key === c.key || (e.start === c.start && e.subject.toLowerCase() === c.subject.toLowerCase()));
      if (twin) {
        if (twin.attendees.length === 0 && c.attendees.length > 0) twin.attendees = c.attendees;
        continue;
      }
      out.push({ ...c, allDay: false, online: c.joinUrl !== "", threadId: threadIdFromJoinUrl(c.joinUrl), seriesKey: seriesKeyOf(c) });
    }
    return out;
  }

  /** The events whose window holds `at` (a recording may start LEAD_MS before the event), the closest start first. */
  #eventsAt(at) {
    return this.#all()
      .filter((e) => at >= e.start - LEAD_MS && at <= e.end)
      .sort((a, b) => Math.abs(at - a.start) - Math.abs(at - b.start));
  }

  /** The event whose window holds `at` (the closest start wins), or null. */
  at(at = Date.now()) {
    return this.#eventsAt(at)[0] ?? null;
  }

  /**
   * The event a recording that started at `at` belongs to. The closest start inside the window wins, except that an event whose
   * join link has the meeting chat thread the recording reported (`threads`) is preferred, also when it starts up to 3 hours away.
   */
  identify(at, threads = []) {
    const list = new Set((Array.isArray(threads) ? threads : []).filter((t) => typeof t === "string"));
    const inWindow = this.#eventsAt(at);
    if (list.size > 0) {
      const hit = inWindow.find((e) => e.threadId && list.has(e.threadId));
      if (hit) return hit;
      const near = this.#all()
        .filter((e) => e.threadId && list.has(e.threadId) && Math.abs(at - e.start) <= 3 * 60 * 60 * 1000)
        .sort((a, b) => Math.abs(at - a.start) - Math.abs(at - b.start))[0];
      if (near) return near;
    }
    return inWindow[0] ?? null;
  }

  /** The event with this key (agenda or current), or null. */
  byKey(key) {
    return this.#all().find((e) => e.key === key) ?? null;
  }

  /** The events that start within `leadMs` or are running, nearest start first. */
  upcomingList(now = Date.now(), leadMs = 5 * 60 * 1000) {
    return this.#all()
      .filter((e) => now >= e.start - leadMs && now < e.end)
      .sort((a, b) => Math.abs(now - a.start) - Math.abs(now - b.start));
  }

  /**
   * The event to prepare for at `now`: it starts within `leadMs` (or has started and not ended); the nearest start wins. A current
   * event only arrives from 10 minutes before it starts (appbus-spec); the agenda knows events days ahead.
   */
  upcoming(now = Date.now(), leadMs = 5 * 60 * 1000) {
    return this.upcomingList(now, leadMs)[0] ?? null;
  }

  /** Events that have not ended, in start order (the agenda tools). */
  ahead(now = Date.now()) {
    return this.#all().filter((e) => e.end > now).sort((a, b) => a.start - b.start);
  }

  /** The title for a recording started at `startedAt` whose Teams name is `name`: the subject when the name is generic, else null. */
  titleFor(startedAt, name) {
    return isGenericName(name) ? (this.at(startedAt)?.subject ?? null) : null;
  }
}

module.exports = { CalendarLink, isGenericName, LEAD_MS };
