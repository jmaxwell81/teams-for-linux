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
  #events = new Map(); // key -> { subject, start, end, attendees }

  /** An envelope from the bus; anything but a well-formed calendar.event.current is ignored. */
  onBusEvent(event) {
    if (event?.type !== "calendar.event.current") return false;
    const d = event.data ?? {};
    const subject = typeof d.subject === "string" ? d.subject.trim().slice(0, 200) : "";
    const start = toMs(d.start);
    const end = toMs(d.end);
    if (!subject || !start || !end || end <= start) return false;
    const attendees = (Array.isArray(d.attendees) ? d.attendees : []).filter((a) => typeof a === "string").slice(0, 100);
    this.#events.set(`${start}|${subject}`, { subject, start, end, attendees });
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

  /** The title for a recording started at `startedAt` whose Teams name is `name`: the subject when the name is generic, else null. */
  titleFor(startedAt, name) {
    return isGenericName(name) ? (this.at(startedAt)?.subject ?? null) : null;
  }
}

module.exports = { CalendarLink, isGenericName, LEAD_MS };
