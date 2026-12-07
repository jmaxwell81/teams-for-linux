"use strict";

const { toTicket, levelFor, changeSince } = require("./format");
const { UnauthenticatedError } = require("./api");
const { classifyFailure } = require("./errors");
const { groupListUrl } = require("./groups");

const HISTORY = 24;
const GROUP_CACHE_MS = 30 * 1000; // an expanded group is re-read at most this often; a poll also drops it
const BACKOFF_MAX_MS = 15 * 60 * 1000;
const RETRY_FLOOR_MS = 60 * 1000; // never retry a failing instance more often than once a minute
const DNS_MAX_TRIES = 5; // a host that does not resolve is almost always a typo; stop until Retry or a restart

/**
 * Polls every filter on an interval and keeps the state the panel shows: count,
 * change since the last poll, a short history for the sparkline, the ticket
 * list, and one of these overall states:
 *   "ok" | "signin" (not signed in) | "unreachable" | "misconfigured" (bad instance; the
 * panel offers Open settings) | "paused" (system idle)
 * It pauses while the system is idle and backs off while the instance cannot be
 * reached. Clock, timers and idle check are injected so it is testable.
 */
/** What the panel says when the instance wants a sign-in, by auth mode and why. */
function signinMessage(error, mode) {
  if (mode === "browser" || !mode) return "Sign in to ServiceNow to see your filters.";
  if (error.reason === "rejected") return `Credentials rejected (HTTP ${error.status || 401}). Check them in settings.`;
  if (error.reason === "redirect") return "The instance redirected to its sign-in page, so it did not accept these credentials. Check the sign-in method in settings.";
  return mode === "oauth" ? "Sign in needed. Use Sign in to connect with OAuth." : "Sign in needed. Enter a username and password in settings.";
}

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
  #stopped = false;
  #debug;
  #authMode;
  #groupCache = new Map(); // `${filterId}\0${groupKey}` -> {at, tickets}
  state = { status: "ok", error: "", reason: "", host: "", updatedAt: null, filters: [] };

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
  constructor({ client, filters, instance, pollSec, maxTickets, isIdle = () => false, debug = false, authMode = "browser", now = Date.now, onUpdate = () => {}, timers = globalThis }) {
    this.#client = client;
    this.#filters = filters;
    this.#instance = instance;
    this.#pollMs = pollSec * 1000;
    this.#limit = maxTickets;
    this.#isIdle = isIdle;
    this.#debug = debug;
    this.#authMode = authMode;
    this.#now = now;
    this.#onUpdate = onUpdate;
    this.timers = timers;
    this.state.filters = filters.map((f) => ({ id: f.id, name: f.name, table: f.table, thresholds: f.thresholds, count: null, level: "ok", change: { delta: 0, direction: "flat" }, history: [], tickets: [], error: "", groupBy: f.groupBy ?? [], alert: f.alert ?? null, alerting: false, badge: f.badge !== false, groups: [], listUrl: "" }));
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
    if (force) {
      this.#failures = 0;
      this.#stopped = false;
    }
    if (!force && this.#isIdle()) {
      this.#set({ status: "paused" });
      this.#schedule(this.#pollMs);
      return;
    }
    this.#running = true;
    if (force) this.#set({ refreshing: true });
    try {
      await this.#client.checkSession();
      for (const f of this.#filters) await this.#pollFilter(f);
      this.#failures = 0;
      this.#stopped = false;
      this.#set({ status: "ok", error: "", reason: "", host: "", updatedAt: this.#now() });
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        this.#set({ status: "signin", reason: error.reason, error: signinMessage(error, this.#authMode) });
      } else {
        const failure = classifyFailure(error, this.#instance);
        this.#failures++;
        this.#stopped = !failure.retry || (failure.dns && this.#failures >= DNS_MAX_TRIES);
        const note = this.#stopped ? " Stopped retrying; press Retry once it is fixed." : "";
        this.#set({ status: failure.status, reason: "", error: failure.error + (failure.status === "misconfigured" ? note : ""), host: failure.host });
      }
    } finally {
      this.#running = false;
      if (this.state.refreshing) this.#set({ refreshing: false });
      // Back off exponentially while unreachable, never faster than once a minute; a sign-in
      // prompt just waits for the user, and a bad instance stops until Retry or a restart.
      if (!this.#stopped) {
        const wait = this.#failures > 0 ? Math.max(RETRY_FLOOR_MS, Math.min(BACKOFF_MAX_MS, this.#pollMs * 2 ** Math.min(this.#failures, 6))) : this.#pollMs;
        this.#schedule(wait);
      }
    }
  }

  async #pollFilter(filter) {
    const entry = this.state.filters.find((e) => e.id === filter.id);
    try {
      // A grouped queue lists no tickets: one Stats call gives every group's real count (their sum is the queue's).
      const grouped = filter.groupBy?.length > 0;
      const { count, records, groups } = grouped ? { ...(await this.#client.fetchGroups(filter)), records: [] } : await this.#client.fetchFilter(filter, this.#limit);
      if (grouped) {
        entry.groups = groups.map((g) => ({ ...g, url: groupListUrl(this.#instance, filter.table, filter.query, g.values) }));
        entry.listUrl = groupListUrl(this.#instance, filter.table, filter.query);
        for (const k of [...this.#groupCache.keys()]) if (k.startsWith(`${filter.id}\0`)) this.#groupCache.delete(k);
      }
      const prev = entry.history.at(-1);
      entry.history = [...entry.history, count].slice(-HISTORY);
      this.#alert(entry, count, prev);
      entry.count = count;
      entry.level = levelFor(count, filter.thresholds);
      entry.change = changeSince(entry.history);
      entry.tickets = records.map((r) => toTicket(r, filter, this.#instance));
      entry.error = "";
      if (this.#debug) console.info(`[ServiceNow] poll ${filter.id}: count=${count} tickets=${records.length}`);
    } catch (error) {
      if (error instanceof UnauthenticatedError) throw error;
      // One bad filter (a typo in its query) must not blank the others.
      entry.error = error.message;
    }
  }

  // Tab alert: "new" turns on when the count rises and stays on until the panel is opened; the others follow the count.
  #alert(entry, count, prev) {
    const a = entry.alert;
    if (!a) return;
    if (a.when === "new") entry.alerting = entry.alerting || (typeof prev === "number" && count > prev);
    else entry.alerting = a.when === "any" ? count > 0 : count >= a.at;
  }

  /** The user looked: clear the "new" alerts. Returns true if any was on. */
  acknowledge() {
    let changed = false;
    for (const e of this.state.filters) if (e.alert?.when === "new" && e.alerting) { e.alerting = false; changed = true; }
    if (changed) this.#onUpdate();
    return changed;
  }

  /** The tickets of one group of a grouped queue (named by the key a poll produced), read now unless cached. null: no such group. */
  async groupTickets(filterId, key) {
    const filter = this.#filters.find((f) => f.id === filterId);
    const group = this.state.filters.find((f) => f.id === filterId)?.groups.find((g) => g.key === key);
    if (!filter || !group) return null;
    const cacheKey = `${filterId}\0${key}`;
    const hit = this.#groupCache.get(cacheKey);
    if (hit && this.#now() - hit.at < GROUP_CACHE_MS) return hit.tickets;
    const records = await this.#client.fetchGroupRecords(filter, group.values, this.#limit);
    const tickets = records.map((r) => toTicket(r, filter, this.#instance));
    this.#groupCache.set(cacheKey, { at: this.#now(), tickets });
    return tickets;
  }

  /** A ticket of a queue by number: from its list, or from a group that was opened. */
  findTicket(filterId, number) {
    const own = this.state.filters.find((f) => f.id === filterId)?.tickets.find((t) => t.number === number);
    if (own) return own;
    for (const [k, v] of this.#groupCache) if (k.startsWith(`${filterId}\0`)) { const t = v.tickets.find((x) => x.number === number); if (t) return t; }
    return undefined;
  }

  #set(patch) {
    Object.assign(this.state, patch);
    this.#onUpdate();
  }
}

module.exports = { Poller };
