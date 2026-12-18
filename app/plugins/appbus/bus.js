"use strict";

// AppBus orchestration: the node, the rules file and the evaluator joined together, plus the public API other
// plugins (MCP) call. Notification text is never logged; the recent-event ring lives in memory only.

const { AppBusNode } = require("./node");
const { RulesStore } = require("./rulesStore");
const { evaluate, matchType } = require("./evaluator");
const { validateRules } = require("./validator");
const { ulid } = require("./protocol");

const TYPE_RE = /^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/;
const KINDS = ["message", "mail", "calendar", "call", "other"];
const MAX_EVENT_BYTES = 200 * 1024;
const CALL_RE = /\b(is calling|incoming call|calling you|missed call)\b/i;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Teams notification -> notification.<kind> event type and data. `classify` is the reminders classifier (meeting reminder,
 * mention) so both features read the same wording patterns.
 */
function mapTeamsNotification(n, { app = "teams-ii", classify = () => null } = {}) {
  const title = String(n?.title ?? "").slice(0, 300);
  const body = String(n?.body ?? "").slice(0, 4000);
  const hint = classify({ title, body });
  let kind = "other";
  if (CALL_RE.test(`${title}\n${body}`.slice(0, 1000))) kind = "call";
  else if (hint === "meetingReminder" || n?.type === "meeting-started") kind = "calendar";
  else if (hint === "mention" || n?.type === "new-message" || n?.type === undefined) kind = "message";
  const data = { title, body, app };
  if (typeof n?.sender === "string" && n.sender) data.sender = n.sender.slice(0, 300);
  if (kind === "call" || kind === "calendar") data.urgency = "critical";
  return { type: `notification.${kind}`, data };
}

class AppBus {
  #o;
  #node;
  #store;
  #ring = [];
  #conflicts = 0;
  #stats = { published: 0, ingressNotified: 0, ingressDropped: 0, egressDropped: 0 };

  /**
   * @param {object} o
   * @param {string} o.app
   * @param {string} o.version
   * @param {string} o.dataDir - where appbus-rules.json lives
   * @param {(n: {title: string, body: string}) => void} o.notify - desktop notification
   * @param {{ingress: string, egress: string}} o.defaults
   * @param {object[]} [o.seedRules] - rules a new rules file starts with
   * @param {number} [o.ringSize]
   * @param {string} [o.busDir] - socket directory (tests)
   * @param {number} [o.rescanMs]
   * @param {object} [o.log]
   * @param {string[]} [o.types] - subscriptions sent to peers (default notification.*, calendar.event.*, calendar.agenda and command.teams.chat)
   * @param {(event: object) => void} [o.onReceive] - an accepted event that is not a notification (after ingress rules)
   * @param {() => number} [o.now]
   */
  constructor(o) {
    this.#o = { ringSize: 500, log: console, now: Date.now, ...o };
    this.#node = new AppBusNode({
      app: o.app,
      family: o.family,
      version: o.version,
      dir: o.busDir,
      rescanMs: o.rescanMs,
      // command.teams.chat must be listed: peers only send an event to an app that subscribed to its type. The handler still refuses it unless appbus.allowChatCommands is on.
      types: o.types ?? ["notification.*", "calendar.event.*", "calendar.agenda", "command.teams.chat"],
      log: this.#o.log,
      onEvent: (event, from) => this.#incoming(event, from),
    });
    this.#store = new RulesStore({
      dir: o.dataDir,
      defaults: o.defaults,
      seedRules: o.seedRules,
      onChange: ({ version, hash }) => this.#rulesChanged(version, hash),
    });
  }

  async start() {
    this.#store.start();
    try {
      await this.#node.start();
    } catch (error) {
      this.#store.stop(); // do not leave the rules watcher running behind a node that did not start
      throw error;
    }
  }

  async stop() {
    this.#store.stop();
    await this.#node.stop();
  }

  setRingSize(n) {
    this.#o.ringSize = Math.max(0, Math.min(5000, Math.floor(Number(n)) || 0));
    this.#ring.splice(0, Math.max(0, this.#ring.length - this.#o.ringSize));
  }

  #record(entry) {
    if (this.#o.ringSize === 0) return;
    this.#ring.push(entry);
    if (this.#ring.length > this.#o.ringSize) this.#ring.shift();
  }

  #rulesChanged(version, hash) {
    if (version <= 1 && this.#store.doc.rules.length === 0) return;
    this.#publishRaw("rules.changed", { app: this.#o.app, version, hash });
  }

  /** Build an envelope as this app and send it to every subscribed peer (no rules: informational events). */
  #publishRaw(type, data) {
    try {
      this.#node.send(this.#envelope(type, data));
    } catch (error) {
      this.#o.log.warn?.("[appbus] publish failed", { message: error.message });
    }
  }

  #envelope(type, data, corr = null) {
    return { v: 1, id: ulid(this.#o.now()), ts: this.#o.now(), origin: this.#o.app, hops: [this.#o.app], type, data, corr };
  }

  // A notification from another app says which one it came from, first thing in the title: "outlook-ii: New mail" (same as Outlook II).
  #show(event) {
    const d = event.data;
    const title = String(d.title ?? event.type);
    this.#o.notify({ title: event.origin === this.#o.app ? title : `${event.origin}: ${title}`, body: String(d.body ?? "") });
  }

  // Ingress for an event that is not a notification: the default action (notify) must not show it, only a rule that asks
  // for notify does, and only a rule's drop stops it reaching plugins. Told apart by evaluating with each default.
  #ingressOther(event) {
    const doc = this.#store.doc;
    const quiet = evaluate({ ...doc, defaults: { ...doc.defaults, ingress: "drop" } }, "ingress", event);
    const loud = evaluate({ ...doc, defaults: { ...doc.defaults, ingress: "notify" } }, "ingress", event);
    const defaulted = quiet.actions[0]?.drop === true && loud.actions[0]?.notify !== undefined;
    return { res: quiet, dropped: !defaulted && quiet.actions[0]?.drop === true, shown: !defaulted && quiet.actions.some((a) => a.notify) };
  }

  #incoming(event, from) {
    const isNotification = event.type.startsWith("notification.");
    const other = isNotification ? null : this.#ingressOther(event);
    const res = other ? other.res : evaluate(this.#store.doc, "ingress", event);
    const actions = other ? (other.dropped ? ["drop"] : other.shown ? ["notify"] : []) : res.actions.map((a) => Object.keys(a)[0]);
    this.#record({ id: event.id, ts: event.ts, seenAt: this.#o.now(), direction: "in", from, origin: event.origin, type: event.type, data: res.event.data, actions });
    if (other) {
      if (other.dropped) this.#stats.ingressDropped++;
      else {
        if (other.shown) this.#showIngress(res.event);
        try {
          this.#o.onReceive?.(res.event);
        } catch (error) {
          this.#o.log.warn?.("[appbus] receive handler failed", { message: error.message });
        }
      }
      return;
    }
    for (const a of res.actions) {
      if (a.drop) this.#stats.ingressDropped++;
      else if (a.notify) this.#showIngress(res.event);
    }
  }

  #showIngress(event) {
    this.#stats.ingressNotified++;
    try {
      this.#show(event);
    } catch (error) {
      this.#o.log.warn?.("[appbus] notify failed", { message: error.message });
    }
  }

  /**
   * Publish an event as this app: egress rules decide whether it is shown here, forwarded or dropped.
   * @returns {{ok: true, id: string, actions: string[], sent: string[]} | {ok: false, message: string}}
   */
  publish({ type, data, corr = null } = {}) {
    if (typeof type !== "string" || !TYPE_RE.test(type) || type.length > 80) return { ok: false, message: "type must be dotted lowercase, e.g. notification.message" };
    if (!isObject(data)) return { ok: false, message: "data must be an object" };
    if (type.startsWith("notification.")) {
      if (!KINDS.includes(type.slice(13))) return { ok: false, message: `notification kind must be one of ${KINDS.join(", ")}` };
      if (typeof data.title !== "string" || data.title === "") return { ok: false, message: "data.title is required" };
      data = { ...data, title: data.title.slice(0, 300) };
      if (typeof data.body === "string") data.body = data.body.slice(0, 4000);
      data.app ??= this.#o.app;
      if (data.url !== undefined && !(typeof data.url === "string" && data.url.startsWith("https://"))) delete data.url;
    }
    if (Buffer.byteLength(JSON.stringify(data)) > MAX_EVENT_BYTES) return { ok: false, message: "data is too large" };
    const event = this.#envelope(type, data, typeof corr === "string" ? corr : null);
    const res = evaluate(this.#store.doc, "egress", event);
    const sent = [];
    const names = [];
    for (const a of res.actions) {
      if (a.drop) {
        this.#stats.egressDropped++;
        names.push("drop");
      } else if (a.notify) {
        if (type.startsWith("notification.")) this.#show(res.event);
        names.push("notify");
      } else if (a.forward) {
        sent.push(...this.#node.send(res.event, a.forward.to));
        names.push("forward");
      }
    }
    this.#stats.published++;
    this.#record({ id: event.id, ts: event.ts, seenAt: this.#o.now(), direction: "out", origin: this.#o.app, type, data: res.event.data, actions: names, sent });
    return { ok: true, id: event.id, actions: names, sent };
  }

  /** A Teams notification observed in the page (any method): map it and publish it. */
  publishTeamsNotification(n, classify) {
    const m = mapTeamsNotification(n, { app: this.#o.app, classify });
    return this.publish(m);
  }

  // ── public API (also reached by the MCP plugin through ctx.core.api("appbus")) ──

  status() {
    const r = this.#store.get();
    return {
      app: this.#o.app,
      version: this.#o.version,
      peers: this.#node.peers(),
      rules: { version: r.version, hash: r.hash, file: this.#store.file, error: r.error, count: r.doc.rules.length },
      counters: { ...this.#node.counters, ...this.#stats, recentEvents: this.#ring.length, versionConflicts: this.#conflicts },
    };
  }

  /** Newest first. Filters: type (pattern as in rules), origin, since (epoch ms), limit (default 50). */
  recentEvents({ limit = 50, type, origin, since } = {}) {
    const n = Math.max(1, Math.min(500, Math.floor(Number(limit)) || 50));
    return this.#ring.filter((e) => (!type || matchType(type, e.type)) && (!origin || e.origin === origin) && (!(Number(since) > 0) || e.seenAt >= Number(since))).slice(-n).reverse();
  }

  rulesGet() {
    const r = this.#store.get();
    return { rules: r.doc, version: r.version, hash: r.hash, error: r.error };
  }

  rulesValidate(doc) {
    return validateRules(doc);
  }

  /** Run evaluate on a sample event against `rules` (or the rules in force). Changes nothing. */
  rulesTest({ event, stage = "ingress", rules } = {}) {
    if (!["ingress", "egress"].includes(stage)) return { ok: false, message: "stage must be ingress or egress" };
    if (!isObject(event) || typeof event.type !== "string") return { ok: false, message: "event needs a type" };
    const doc = rules ?? this.#store.doc;
    const v = validateRules(doc);
    if (!v.ok) return { ok: false, message: "the rules are invalid", errors: v.errors };
    const sample = { v: 1, id: "test", ts: this.#o.now(), origin: this.#o.app, hops: [this.#o.app], data: {}, corr: null, ...event };
    return { ok: true, ...evaluate(doc, stage, sample) };
  }

  rulesSet(doc, expectedVersion) {
    const res = this.#store.set(doc, expectedVersion);
    if (!res.ok && res.code === "stale") this.#conflicts++;
    return res;
  }

  rulesHistory() {
    return this.#store.history();
  }

  rulesRollback(version, expectedVersion) {
    const res = this.#store.rollback(version, expectedVersion);
    if (!res.ok && res.code === "stale") this.#conflicts++;
    return res;
  }

  /** Test hooks. */
  get node() {
    return this.#node;
  }
  get store() {
    return this.#store;
  }
}

module.exports = { AppBus, mapTeamsNotification, TYPE_RE, KINDS };
