"use strict";

const { buildBrief, withLead } = require("./preMeetingBrief");
const { isMeetingThread } = require("./meetingIdentity");

const CHECK_MS = 30 * 1000;
const DEFAULT_LEAD_MIN = 5;
const MAX_HANDLED = 200;
const MAX_LEAD_MIN = 120;

/** What the brief matches on for a calendar event: its chat thread, series, join link and exact subject. */
const identityOf = (event, threads = []) => {
  const threadId = event?.threadId || (Array.isArray(threads) ? threads.find(isMeetingThread) : "") || "";
  return { threadId, seriesKey: event?.seriesKey || "", joinUrl: event?.joinUrl || "", subject: event?.subject || "" };
};

/**
 * The pre-meeting brief in the live panel. Every 30 seconds it looks for a calendar event (the calendar.agenda of the next days, or the current event) that starts within recorder.brief.leadMinutes (0 to 120);
 * when earlier recordings of the same meeting left something open it shows a card (and one desktop notification). The card has no
 * timeout: it stays until the recording starts or the call is joined (then it is a collapsed block for the rest of the meeting)
 * or the user closes it, and a closed brief stays closed for that meeting. A recording that starts without a card (the title
 * matches earlier recordings, or the card was never made) gets its brief from forRecording(). A meeting with no earlier recording
 * has no brief at all. Everything the outside world provides is injected, so the clock and the folder are testable.
 *
 * `view()` is { markdown, title, state: "card" | "collapsed" } or null; state "closed" and "none" are not shown.
 */
class BriefController {
  #d;
  #timer = null;
  #busy = false;
  #handled = new Map(); // event key -> "shown" | "none" | "closed": a meeting is prepared for once
  #current = null; // { key, title, markdown, state: "card" | "collapsed" | "closed", inCallAtShow }

  /**
   * @param {object} d
   * @param {() => object} d.getConfig - config.recorder.brief, read on every check
   * @param {() => string} d.getSaveDir
   * @param {{upcoming: Function, at: Function}} d.calendar - CalendarLink
   * @param {() => boolean} d.isRecording
   * @param {() => boolean} d.isInCall
   * @param {(title: string, body: string) => void} d.notify
   * @param {() => void} d.onChange - the card changed: refresh the live panel
   * @param {(() => ((prompt: string) => Promise<string>) | null)} [d.getComplete] - one gated model request, or null with no model configured
   * @param {() => number} [d.now]
   * @param {(o: object) => {markdown: string, sources: string[]}} [d.build]
   */
  constructor(d) {
    this.#d = { getComplete: () => null, now: Date.now, build: buildBrief, ...d };
  }

  get #config() {
    return this.#d.getConfig() ?? {};
  }

  /** On unless recorder.brief.enabled is false. */
  isEnabled() {
    return this.#config.enabled !== false;
  }

  start() {
    this.stop();
    this.#timer = setInterval(() => void this.check(), CHECK_MS);
    this.#timer.unref?.();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  /** What the panel shows, or null. */
  view() {
    const c = this.#current;
    return c && c.state !== "closed" && c.markdown ? { markdown: c.markdown, title: c.title, state: c.state } : null;
  }

  #leadMs() {
    const min = Number(this.#config.leadMinutes);
    return (Number.isFinite(min) && min >= 0 ? Math.min(min, MAX_LEAD_MIN) : DEFAULT_LEAD_MIN) * 60 * 1000;
  }

  #remember(key, value) {
    this.#handled.delete(key);
    this.#handled.set(key, value);
    while (this.#handled.size > MAX_HANDLED) this.#handled.delete(this.#handled.keys().next().value);
  }

  /** Look for an event to prepare for. Resolves true when a card was shown. */
  async check() {
    if (!this.isEnabled() || this.#busy) return false;
    const now = this.#d.now();
    this.#settle();
    // Every event inside the lead, nearest first: a meeting that was prepared for (or is still running) must not hide the next one.
    const list = this.#d.calendar.upcomingList?.(now, this.#leadMs()) ?? [this.#d.calendar.upcoming(now, this.#leadMs())].filter(Boolean);
    // A card that waits for its meeting stays; one card per occurrence.
    if (this.#current?.state === "card" && list.some((e) => e.key === this.#current.key)) return false;
    const event = list.find((e) => !this.#handled.has(e.key));
    if (!event) return false;
    this.#busy = true;
    try {
      const built = this.#d.build({ saveDir: this.#d.getSaveDir(), title: event.subject, attendees: event.attendees, calendar: identityOf(event), before: event.start });
      if (!built.markdown) {
        this.#remember(event.key, "none");
        return false;
      }
      // A recording that began while the brief was made already has its own: nothing to show.
      if (this.#d.isRecording() && this.#d.calendar.at(now)?.key === event.key) {
        this.#remember(event.key, "none");
        return false;
      }
      const complete = this.#d.getComplete?.() ?? null;
      const markdown = await withLead(built.markdown, event.subject, complete);
      this.#remember(event.key, "shown");
      this.#current = { key: event.key, title: event.subject, markdown, state: "card", inCallAtShow: this.#d.isInCall() };
      this.#d.notify("Pre-meeting brief", `${event.subject}: what was left open last time`);
      this.#d.onChange();
      return true;
    } catch (error) {
      this.#remember(event.key, "none");
      console.warn("[Recorder] Pre-meeting brief failed", { code: error?.code });
      return false;
    } finally {
      this.#busy = false;
    }
  }

  // The card turns into the collapsed block once the meeting has begun (a recording runs, or a call was joined after the card showed);
  // a card whose event is over goes away.
  #settle() {
    const c = this.#current;
    if (c?.state !== "card") return;
    if (this.#d.isRecording() || (this.#d.isInCall() && !c.inCallAtShow)) {
      c.state = "collapsed";
      this.#d.onChange();
    }
  }

  /** The user closed the card with the x. It stays closed for this meeting. */
  dismiss() {
    if (!this.#current || this.#current.state === "closed") return false;
    this.#current.state = "closed";
    this.#d.onChange();
    return true;
  }

  /**
   * A recording has started (or its title became known): the brief to put at the top of it, or "". Uses the card made for the
   * calendar event, else builds one from the title (and the event's attendees) the recording has. `exclude` is the recording's own folder.
   */
  forRecording({ title, startedAt, exclude = "", event: given = null, threads = [] }) {
    if (!this.isEnabled()) return "";
    const event = given ?? this.#d.calendar.at(startedAt);
    if (event && this.#current?.key === event.key && this.#current.markdown) {
      if (this.#current.state === "card") this.#current.state = "collapsed";
      this.#d.onChange();
      return this.#current.markdown;
    }
    let built;
    try {
      built = this.#d.build({ saveDir: this.#d.getSaveDir(), title: title || event?.subject || "", attendees: event?.attendees ?? [], calendar: identityOf(event, threads), before: startedAt, exclude });
    } catch {
      return "";
    }
    if (!built.markdown) return "";
    const markdown = built.markdown; // no model pass here: it is added to the recording at once
    // A brief the user closed before the recording started stays closed; this one is new (or the event had none).
    this.#current = { key: event?.key ?? `rec|${startedAt}`, title: title || event?.subject || "", markdown, state: "collapsed", inCallAtShow: true };
    this.#remember(this.#current.key, "shown");
    this.#d.onChange();
    return markdown;
  }

  /** The recording ended: the collapsed block goes; a card that is still waiting for its meeting stays. */
  recordingEnded() {
    if (this.#current && this.#current.state !== "card") {
      this.#current = null;
      this.#d.onChange();
    }
  }
}

module.exports = { identityOf, BriefController, DEFAULT_LEAD_MIN, CHECK_MS };
