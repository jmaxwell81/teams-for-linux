"use strict";

// Calendar linking: Outlook II publishes calendar.event.current on AppBus; a recording that starts inside that event's
// window and has no real meeting name takes the event's subject as its title.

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
  #events = new Map(); // key -> { key, subject, start, end, attendees }

  /** An envelope from the bus; anything but a well-formed calendar.event.current is ignored. */
  onBusEvent(event) {
    if (event?.type !== "calendar.event.current") return false;
    const d = event.data ?? {};
    const subject = typeof d.subject === "string" ? d.subject.trim().slice(0, 200) : "";
    const start = toMs(d.start);
    const end = toMs(d.end);
    if (!subject || !start || !end || end <= start) return false;
    const attendees = (Array.isArray(d.attendees) ? d.attendees : []).filter((a) => typeof a === "string").slice(0, 100);
    const key = `${start}|${subject}`;
    this.#events.set(key, { key, subject, start, end, attendees });
    while (this.#events.size > MAX_EVENTS) this.#events.delete(this.#events.keys().next().value);
    return true;
  }

  /** The event whose window holds `at` (the closest start wins), or null. */
  at(at = Date.now()) {
    let best = null;
    for (const e of this.#events.values()) {
      if (at < e.start - LEAD_MS || at > e.end) continue;
      if (!best || Math.abs(at - e.start) < Math.abs(at - best.start)) best = e;
    }
    return best;
  }

  /**
   * The event to prepare for at `now`: it starts within `leadMs` (or has started and not ended); the nearest start wins. Outlook II
   * only publishes an event from 10 minutes before it starts (appbus-spec), so a lead above LEAD_MS changes nothing.
   * @returns {{key: string, subject: string, start: number, end: number, attendees: string[]}|null}
   */
  upcoming(now = Date.now(), leadMs = 5 * 60 * 1000) {
    let best = null;
    for (const e of this.#events.values()) {
      if (now < e.start - leadMs || now >= e.end) continue;
      if (!best || Math.abs(now - e.start) < Math.abs(now - best.start)) best = e;
    }
    return best;
  }

  /** The title for a recording started at `startedAt` whose Teams name is `name`: the subject when the name is generic, else null. */
  titleFor(startedAt, name) {
    return isGenericName(name) ? (this.at(startedAt)?.subject ?? null) : null;
  }
}

module.exports = { CalendarLink, isGenericName, LEAD_MS };
