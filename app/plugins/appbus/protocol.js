"use strict";

// AppBus wire rules (spec sections 1 and 2) as pure functions: ids, line decoding, loop guard, subscriptions.

const crypto = require("node:crypto");
const { matchType } = require("./evaluator");

const MAX_LINE_BYTES = 256 * 1024;
const SEEN_IDS = 2000;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 10 characters of millisecond time, 16 of randomness (Crockford base32). */
function ulid(now = Date.now()) {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = crypto.randomBytes(16);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD[bytes[i] % 32];
  return time + rand;
}

/** Last N ids seen; add() returns false for a repeat. */
class SeenIds {
  #ids = new Set();
  #max;
  constructor(max = SEEN_IDS) {
    this.#max = max;
  }
  add(id) {
    if (this.#ids.has(id)) return false;
    this.#ids.add(id);
    if (this.#ids.size > this.#max) this.#ids.delete(this.#ids.values().next().value);
    return true;
  }
  has(id) {
    return this.#ids.has(id);
  }
}

/**
 * Decide what to do with one received line. Does not record the id (the caller does that on delivery).
 * @returns {{ok: true, event: object} | {ok: false, reason: "oversize"|"invalid"|"version"|"loop"|"duplicate"}}
 */
function decodeLine(line, { self, seen }) {
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) return { ok: false, reason: "oversize" };
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!event || typeof event !== "object" || Array.isArray(event) || typeof event.id !== "string" || typeof event.type !== "string" || !Number.isInteger(event.v)) return { ok: false, reason: "invalid" };
  if (event.v > 1) return { ok: false, reason: "version" };
  if (!Array.isArray(event.hops)) event.hops = typeof event.origin === "string" ? [event.origin] : [];
  if (event.hops.includes(self)) return { ok: false, reason: "loop" };
  if (event.data === null || typeof event.data !== "object" || Array.isArray(event.data)) event.data = {};
  if (seen.has(event.id)) return { ok: false, reason: "duplicate" };
  return { ok: true, event };
}

/** Does one of a peer's `types` patterns match this event type. */
const subscribes = (types, type) => Array.isArray(types) && types.some((p) => matchType(p, type));

/** The copy of `event` to put on the wire (this node appended to hops) and the peers it goes to. */
function prepareSend(event, { self, peers, to = ["*"] }) {
  const hops = event.hops?.at(-1) === self ? [...event.hops] : [...(event.hops ?? []), self];
  const targets = peers.filter((p) => p.app !== self && !event.hops?.includes(p.app) && (to.includes("*") || to.includes(p.app)) && subscribes(p.types, event.type)).map((p) => p.app);
  return { event: { ...event, hops }, to: targets };
}

module.exports = { MAX_LINE_BYTES, ulid, SeenIds, decodeLine, subscribes, prepareSend };
