"use strict";

const { toTicket, levelFor, changeSince } = require("./format");
const { UnauthenticatedError } = require("./api");

const HISTORY = 24;
const BACKOFF_MAX_MS = 15 * 60 * 1000;

/**
 * Polls every filter on an interval and keeps the state the panel shows: count,
 * change since the last poll, a short history for the sparkline, the ticket
 * list, and one of these overall states:
 *   "ok" | "signin" (not signed in) | "unreachable" | "paused" (system idle)
 * It pauses while the system is idle and backs off while the instance cannot be
 * reached. Clock, timers and idle check are injected so it is testable.
 */
class Poller {
  #client;
  #filters;
  #instance;
  #pollMs;
  #limit;
  #isIdle;
  #now;
  #onUpdate;
  #timer = null;
  #failures = 0;
  #running = false;
  state = { status: "ok", error: "", updatedAt: null, filters: [] };

  /**
   * @param {object} o
   * @param {ReturnType<import("./api").createClient>} o.client
   * @param {object[]} o.filters - resolved filters
   * @param {string} o.instance
   * @param {number} o.pollSec
   * @param {number} o.maxTickets
   * @param {() => boolean} [o.isIdle]
   * @param {() => number} [o.now]
   * @param {() => void} [o.onUpdate]
   * @param {{setTimeout: Function, clearTimeout: Function}} [o.timers]
   */
  constructor({ client, filters, instance, pollSec, maxTickets, isIdle = () => false, now = Date.now, onUpdate = () => {}, timers = globalThis }) {
    this.#client = client;
    this.#filters = filters;
    this.#instance = instance;
    this.#pollMs = pollSec * 1000;
    this.#limit = maxTickets;
    this.#isIdle = isIdle;
    this.#now = now;
    this.#onUpdate = onUpdate;
    this.timers = timers;
    this.state.filters = filters.map((f) => ({ id: f.id, name: f.name, table: f.table, thresholds: f.thresholds, count: null, level: "ok", change: { delta: 0, direction: "flat" }, history: [], tickets: [], error: "" }));
  }

  start() {
    this.stop();
    this.#schedule(0);
  }

  stop() {
    if (this.#timer !== null) this.timers.clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule(ms) {
    this.#timer = this.timers.setTimeout(() => this.refresh(), ms);
    this.#timer?.unref?.();
  }

  /** Poll now (also the "refresh" button). Never throws. */
  async refresh({ force = false } = {}) {
    if (this.#running) return;
    if (!force && this.#isIdle()) {
      this.#set({ status: "paused" });
      this.#schedule(this.#pollMs);
      return;
    }
    this.#running = true;
    try {
      await this.#client.checkSession();
      for (const f of this.#filters) await this.#pollFilter(f);
      this.#failures = 0;
      this.#set({ status: "ok", error: "", updatedAt: this.#now() });
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        this.#set({ status: "signin", error: "Sign in to ServiceNow to see your filters." });
      } else {
        this.#failures++;
        this.#set({ status: "unreachable", error: `ServiceNow is not reachable (${error.message}). Retrying.` });
      }
    } finally {
      this.#running = false;
      // Back off exponentially while unreachable; a sign-in prompt just waits for the user.
      const wait = this.#failures > 0 ? Math.min(BACKOFF_MAX_MS, this.#pollMs * 2 ** Math.min(this.#failures, 6)) : this.#pollMs;
      this.#schedule(wait);
    }
  }

  async #pollFilter(filter) {
    const entry = this.state.filters.find((e) => e.id === filter.id);
    try {
      const { count, records } = await this.#client.fetchFilter(filter, this.#limit);
      entry.history = [...entry.history, count].slice(-HISTORY);
      entry.count = count;
      entry.level = levelFor(count, filter.thresholds);
      entry.change = changeSince(entry.history);
      entry.tickets = records.map((r) => toTicket(r, filter, this.#instance));
      entry.error = "";
    } catch (error) {
      if (error instanceof UnauthenticatedError) throw error;
      // One bad filter (a typo in its query) must not blank the others.
      entry.error = error.message;
    }
  }

  #set(patch) {
    Object.assign(this.state, patch);
    this.#onUpdate();
  }
}

module.exports = { Poller };
