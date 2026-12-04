"use strict";

/**
 * Keep-alive state: should Teams be nudged right now? Pure logic with an
 * injected clock, modelled on the stay-awake tool (toggle, on, off, status, a
 * timed hold that releases itself) and the working-hours schedule of
 * teams-keepalive.
 *
 * Two ways to be on:
 *  - "explicit": you turned it on (toggle, on, a timed hold). It nudges
 *    whatever the time, like stay-awake.
 *  - "scheduled": keepAlive.startOnLaunch with keepAlive.schedule.enabled. It
 *    is on, but only nudges inside the working hours.
 * Off nudges never.
 */

/** days use 1 = Monday ... 7 = Sunday, like `date +%u`. */
function inSchedule(date, { days = [1, 2, 3, 4, 5], startHour = 8, endHour = 17 } = {}) {
  const dow = date.getDay() === 0 ? 7 : date.getDay();
  const hour = date.getHours() + date.getMinutes() / 60;
  const allowed = Array.isArray(days) ? days : [1, 2, 3, 4, 5];
  return allowed.includes(dow) && hour >= startHour && hour < endHour;
}

/** 5400000 -> "1h30m", 90000 -> "1m30s", 45000 -> "45s". */
function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h}h${m}m` : `${h}h`;
  if (m > 0) return s > 0 && m < 10 ? `${m}m${s}s` : `${m}m`;
  return `${s}s`;
}

class KeepAliveController {
  #now;
  #schedule;
  #onChange;
  #on = false;
  #until = null; // ms epoch of a timed hold's end
  #scheduled = false; // on because of the schedule, not because the user asked

  /**
   * @param {object} o
   * @param {() => number} [o.now]
   * @param {{enabled?: boolean, days?: number[], startHour?: number, endHour?: number}} [o.schedule]
   * @param {boolean} [o.startOnLaunch]
   * @param {() => void} [o.onChange]
   */
  constructor({ now = Date.now, schedule = {}, startOnLaunch = false, onChange = () => {} } = {}) {
    this.#now = now;
    this.#schedule = schedule ?? {};
    this.#onChange = onChange;
    if (startOnLaunch) {
      this.#on = true;
      this.#scheduled = this.#schedule.enabled === true;
    }
  }

  /** Release a timed hold whose time has run out. Call before reading state. */
  tick() {
    if (this.#until !== null && this.#now() >= this.#until) {
      this.#on = false;
      this.#until = null;
      this.#onChange();
    }
  }

  on() {
    this.#set(true, null, false);
  }

  off() {
    this.#set(false, null, false);
  }

  toggle() {
    this.tick();
    if (this.#on) this.off();
    else this.on();
  }

  /** On for a while, then it releases itself. */
  holdFor(ms) {
    if (!(ms > 0)) throw new RangeError("duration must be positive");
    this.#set(true, this.#now() + ms, false);
  }

  #set(on, until, scheduled) {
    const changed = on !== this.#on || until !== this.#until || scheduled !== this.#scheduled;
    this.#on = on;
    this.#until = until;
    this.#scheduled = scheduled;
    if (changed) this.#onChange();
  }

  /** True when a nudge should be sent now. */
  shouldNudge() {
    this.tick();
    if (!this.#on) return false;
    return !this.#scheduled || inSchedule(new Date(this.#now()), this.#schedule);
  }

  /** @returns {{on: boolean, remainingMs: number|null, scheduled: boolean, inSchedule: boolean|null}} */
  status() {
    this.tick();
    return {
      on: this.#on,
      remainingMs: this.#on && this.#until !== null ? Math.max(0, this.#until - this.#now()) : null,
      scheduled: this.#on && this.#scheduled,
      inSchedule: this.#on && this.#scheduled ? inSchedule(new Date(this.#now()), this.#schedule) : null,
    };
  }
}

/** The line `--keep-alive status` prints: "on", "off", "on (1h30m left)". */
function describeStatus({ on, remainingMs, scheduled, inSchedule: within }) {
  if (!on) return "off";
  const extras = [];
  if (remainingMs !== null) extras.push(`${formatRemaining(remainingMs)} left`);
  if (scheduled) extras.push(within ? "in working hours" : "waiting for working hours");
  return extras.length ? `on (${extras.join(", ")})` : "on";
}

/**
 * The status line from a status file written `at` ms ago: a timed hold keeps
 * counting down (and releases) while the writer is idle.
 */
function describeSavedStatus(saved, now = Date.now()) {
  const left = saved.remainingMs === null ? null : saved.remainingMs - (now - saved.at);
  if (left !== null && left <= 0) return "off";
  return describeStatus({ ...saved, remainingMs: left });
}

module.exports = { describeSavedStatus, KeepAliveController, inSchedule, formatRemaining, describeStatus };
