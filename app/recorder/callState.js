"use strict";

const DEFAULT_GRACE_MS = 20000;
// A renderer that stops reporting (hung, throttled) stops counting as a live signal after this long.
const SIGNAL_STALE_MS = 15000;
// Last resort: a call whose signals vanished without any end evidence is declared over after this long,
// so a recording can never be left running forever.
const LIMBO_MAX_MS = 5 * 60 * 1000;
// Every window still reporting, and every one of them saying "not in a call", is positive evidence the call
// is over even when no close event was seen or a left-over meeting window lingers: end after this long.
const ALL_IDLE_END_MS = 45 * 1000;

/**
 * One call-state object for the whole app, fed by EVERY webContents (the main
 * Teams window, a pop-out meeting window, document picture-in-picture).
 *
 * The call is not a window. Teams moves it between windows (click a
 * notification during a call and it shrinks into a small separate window), so
 * "this window stopped showing the call" proves nothing. The call is over only
 * when ALL of these hold for the grace period:
 *   1. no webContents reports an active call signal (a connected
 *      RTCPeerConnection or the in-call DOM marker),
 *   2. end evidence was seen: a connection closed/failed or the leave UI
 *      showed, since the call began, and
 *   3. no call window exists (a live pop-out that has shown the call).
 * A window being destroyed, resized, moved, hidden, re-parented or navigated,
 * or the caption panel vanishing while a connection is live, never ends it:
 * none of those clear condition 1, 2 or 3 by themselves.
 *
 * Pure logic with an injected clock; the caller drives tick().
 *
 * States: "idle" -> "in-call" -> "ending" -> "idle", and "ending" -> "in-call"
 * when the call resumes inside the grace period (a rejoin).
 */
class CallTracker {
  #now;
  #graceMs;
  #onEvent;
  #state = "idle";
  #endingSince = 0;
  #endEvidence = false;
  #senders = new Map(); // id -> { kind, inCall, connected, lastSeen, everInCall }
  #lastActiveId = null;

  /**
   * @param {object} o
   * @param {() => number} [o.now]
   * @param {number} [o.graceMs]
   * @param {(event: "started"|"resumed"|"ended") => void} o.onEvent
   */
  constructor({ now = Date.now, graceMs = DEFAULT_GRACE_MS, onEvent }) {
    this.#now = now;
    this.#graceMs = graceMs;
    this.#onEvent = onEvent;
  }

  /**
   * A webContents reports what it sees. Call whenever the signal changes and
   * as a heartbeat.
   * @param {number} id
   * @param {object} s
   * @param {"main"|"window"} s.kind - "window" for any webContents other than the main Teams window
   * @param {boolean} s.inCall - the in-call DOM/title marker is showing
   * @param {number} s.connected - RTCPeerConnections in a connected state
   * @param {boolean} [s.closed] - a connection closed/failed or the leave UI showed
   */
  report(id, { kind = "main", inCall = false, connected = 0, closed = false }) {
    const prev = this.#senders.get(id);
    const active = inCall || connected > 0;
    this.#senders.set(id, {
      kind,
      inCall,
      connected,
      lastSeen: this.#now(),
      everInCall: Boolean(prev?.everInCall) || active,
    });
    if (closed || (prev && prev.connected > 0 && connected === 0 && !inCall)) this.#endEvidence = true;
    if (active) this.#lastActiveId = id;
    this.tick();
  }

  /** A webContents went away (window destroyed, renderer crashed). */
  senderGone(id) {
    if (this.#senders.delete(id)) {
      // A connection that died with its renderer is a closed connection.
      this.#endEvidence = true;
    }
    this.tick();
  }

  #hasActiveSignal(now) {
    for (const s of this.#senders.values()) {
      if ((s.inCall || s.connected > 0) && now - s.lastSeen <= SIGNAL_STALE_MS) return true;
    }
    return false;
  }

  /** At least one window is reporting recently and none of them sees a call. */
  #allReportingIdle(now) {
    if (this.#senders.size === 0) return false;
    for (const s of this.#senders.values()) {
      if (now - s.lastSeen > SIGNAL_STALE_MS || s.inCall || s.connected > 0) return false;
    }
    return true;
  }

  #hasCallWindow() {
    for (const s of this.#senders.values()) if (s.kind === "window" && s.everInCall) return true;
    return false;
  }

  /** Advance the state machine. */
  tick() {
    const now = this.#now();
    const active = this.#hasActiveSignal(now);

    if (this.#state === "idle") {
      if (active) {
        this.#state = "in-call";
        this.#endEvidence = false;
        this.#onEvent("started");
      }
      return;
    }
    if (active) {
      if (this.#state === "ending") {
        this.#state = "in-call";
        this.#onEvent("resumed");
      }
      return;
    }
    if (this.#state === "in-call") {
      this.#state = "ending";
      this.#endingSince = now;
      return;
    }
    // "ending": nothing is active
    const waited = now - this.#endingSince;
    if (waited < this.#graceMs) return;
    const proven = this.#endEvidence && !this.#hasCallWindow();
    if (proven || waited >= LIMBO_MAX_MS || (waited >= ALL_IDLE_END_MS && this.#allReportingIdle(now))) {
      this.#state = "idle";
      this.#senders.forEach((s) => (s.everInCall = false));
      this.#onEvent("ended");
    }
  }

  /** @returns {{state: string, endingInSec: number|null, window: string|null}} */
  describe() {
    const now = this.#now();
    const endingInSec =
      this.#state === "ending" ? Math.max(0, Math.ceil((this.#endingSince + this.#graceMs - now) / 1000)) : null;
    let window = null;
    if (this.#state !== "idle") {
      const s = this.#senders.get(this.#lastActiveId);
      if (s) window = s.kind === "window" ? "meeting window" : "main window";
    }
    return { state: this.#state, endingInSec, window };
  }

  get state() {
    return this.#state;
  }
}

/** One line for the tray tooltip. */
function describeCall({ state, endingInSec, window }) {
  if (state === "idle") return "";
  if (state === "ending") return `Call ending in ${endingInSec}s`;
  return window ? `In a call (${window})` : "In a call";
}

module.exports = { CallTracker, describeCall, DEFAULT_GRACE_MS, SIGNAL_STALE_MS, LIMBO_MAX_MS };
