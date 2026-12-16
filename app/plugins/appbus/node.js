"use strict";

// The AppBus node: one local socket server plus a client for every peer found (spec section 1). Brokerless.
// Event text is never logged. Trust is the OS user: directory 0700, socket 0600, never TCP.

const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MAX_LINE_BYTES, SeenIds, decodeLine, prepareSend, ulid } = require("./protocol");

const APP_RE = /^[a-z][a-z0-9-]{1,31}$/;
const HELLO_TIMEOUT_MS = 5000;

/** Where this OS keeps the nodes: { dir, endpoint(app) } for Unix sockets, plus the Windows pipe registry. */
function locations({ platform = process.platform, env = process.env, dir } = {}) {
  if (platform === "win32") {
    const user = env.USERNAME || os.userInfo().username;
    const registry = dir ?? path.join(env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "appbus");
    return { windows: true, dir: registry, endpoint: (app) => `\\\\.\\pipe\\appbus-${app}-${user}`, registryFile: (app) => path.join(registry, `${app}.json`) };
  }
  const base = dir ?? path.join(env.XDG_RUNTIME_DIR || path.join(os.homedir(), ".cache"), "appbus");
  return { windows: false, dir: base, endpoint: (app) => path.join(base, `${app}.sock`) };
}

/** True when the unix socket path belongs to a live process: it accepts, or is too busy to answer in half a second. */
function answers(endpoint) {
  return new Promise((resolve) => {
    const probe = net.connect(endpoint);
    const done = (value) => {
      clearTimeout(timer);
      probe.destroy();
      resolve(value);
    };
    // Only a refusal or a missing or non-socket file proves nobody is there: a slow answer is a busy instance, still alive.
    const timer = setTimeout(() => done(true), 500);
    probe.once("connect", () => done(true));
    probe.once("error", (error) => done(!["ECONNREFUSED", "ENOENT", "ENOTSOCK"].includes(error.code)));
  });
}

class AppBusNode {
  #o;
  #loc;
  #server = null;
  #timer = null;
  #seen = new SeenIds();
  #conns = new Set(); // { socket, initiator, peer, types, version, buf, dead }
  #dialing = new Set();
  #known = new Set();
  #stopped = true;
  counters = { received: 0, delivered: 0, sent: 0, dropped: { duplicate: 0, loop: 0, version: 0, oversize: 0, invalid: 0 } };

  /**
   * @param {object} o
   * @param {string} o.app - this node's name
   * @param {string} o.version - app version, sent in peer.hello
   * @param {string[]} [o.types] - subscriptions sent in peer.hello (default ["notification.*"])
   * @param {(event: object, from: string) => void} o.onEvent - a received, accepted event
   * @param {() => void} [o.onPeers] - connections changed
   * @param {object} [o.log]
   * @param {string} [o.dir] - registry directory (tests)
   * @param {number} [o.rescanMs]
   */
  constructor(o) {
    if (!APP_RE.test(o.app)) throw new Error("bad app name");
    this.#o = { types: ["notification.*"], rescanMs: 5000, log: console, onPeers: () => {}, ...o };
    this.#loc = locations({ platform: o.platform, dir: o.dir, env: o.env });
  }

  get app() {
    return this.#o.app;
  }

  async start() {
    this.#stopped = false;
    const { dir, windows } = this.#loc;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!windows) fs.chmodSync(dir, 0o700);
    const endpoint = this.#loc.endpoint(this.#o.app);
    if (!windows) {
      // A socket that still answers belongs to a running instance with this name: never take it over (a second Teams II whose
      // name fell back to the main one would otherwise steal the main instance's bus). A dead one, left by a crash, is removed.
      // A quick quit and relaunch can meet the old process still closing: ask again a few times before giving up.
      let live = await answers(endpoint);
      for (let i = 0; live && i < 3; i++) {
        await new Promise((r) => setTimeout(r, 300));
        live = await answers(endpoint);
      }
      if (live) throw Object.assign(new Error(`AppBus name "${this.#o.app}" is in use by another running instance`), { code: "EADDRINUSE" });
      fs.rmSync(endpoint, { force: true });
    }
    this.#server = net.createServer((socket) => this.#attach(socket, false));
    this.#server.on("error", (error) => this.#o.log.warn?.("[appbus] server error", { code: error.code }));
    await new Promise((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(endpoint, () => {
        this.#server.removeListener("error", reject);
        resolve();
      });
    });
    if (windows) fs.writeFileSync(this.#loc.registryFile(this.#o.app), JSON.stringify({ app: this.#o.app, pipe: endpoint, pid: process.pid }), { mode: 0o600 });
    else fs.chmodSync(endpoint, 0o600);
    this.#timer = setInterval(() => this.rescan(), this.#o.rescanMs);
    this.#timer.unref?.();
    this.rescan();
  }

  async stop() {
    this.#stopped = true;
    clearInterval(this.#timer);
    for (const c of this.#conns) c.socket.destroy();
    this.#conns.clear();
    const owned = this.#server !== null; // a node that never started (its name was in use) must not remove the socket of the one that did
    await new Promise((resolve) => (this.#server ? this.#server.close(resolve) : resolve()));
    this.#server = null;
    const endpoint = this.#loc.endpoint(this.#o.app);
    if (!owned) return;
    try {
      fs.rmSync(this.#loc.windows ? this.#loc.registryFile(this.#o.app) : endpoint, { force: true });
    } catch {
      // already gone
    }
  }

  /** Another instance of the same app (family "teams-ii": teams-ii, teams-ii-work, ...): it shows its own notifications, so it is not a peer. */
  #sibling(name) {
    const family = this.#o.family;
    return Boolean(family) && (name === family || name.startsWith(`${family}-`));
  }

  /** Other nodes found in the registry. */
  #discover() {
    let names;
    try {
      names = fs.readdirSync(this.#loc.dir);
    } catch {
      return [];
    }
    const ext = this.#loc.windows ? ".json" : ".sock";
    return names.filter((n) => n.endsWith(ext)).map((n) => n.slice(0, -ext.length)).filter((a) => APP_RE.test(a) && a !== this.#o.app && !this.#sibling(a));
  }

  #endpointOf(app) {
    if (!this.#loc.windows) return this.#loc.endpoint(app);
    try {
      const pipe = JSON.parse(fs.readFileSync(this.#loc.registryFile(app), "utf8")).pipe;
      return typeof pipe === "string" && pipe.startsWith("\\\\.\\pipe\\appbus-") ? pipe : null;
    } catch {
      return null;
    }
  }

  /** Look for peers and dial the ones that sort after this node's name (the other side dials us); every 5 s and after a failed send. */
  rescan() {
    if (this.#stopped) return;
    const found = this.#discover();
    this.#known = new Set(found);
    for (const app of found) {
      if (app < this.#o.app || this.#dialing.has(app) || this.#connFor(app)) continue;
      const endpoint = this.#endpointOf(app);
      if (!endpoint) continue;
      this.#dialing.add(app);
      const socket = net.connect(endpoint);
      socket.once("connect", () => {
        this.#dialing.delete(app);
        this.#attach(socket, true);
      });
      socket.once("error", (error) => {
        this.#dialing.delete(app);
        // A socket file nobody listens on is stale.
        if (error.code === "ECONNREFUSED" && !this.#loc.windows) fs.rm(endpoint, { force: true }, () => {});
      });
    }
  }

  #connFor(app) {
    for (const c of this.#conns) if (c.peer === app && !c.dead) return c;
    return null;
  }

  #write(c, event) {
    if (c.dead) return false;
    c.socket.write(`${JSON.stringify(event)}\n`);
    return true;
  }

  #hello() {
    return { v: 1, id: ulid(), ts: Date.now(), origin: this.#o.app, hops: [this.#o.app], type: "peer.hello", data: { app: this.#o.app, version: this.#o.version, types: this.#o.types }, corr: null };
  }

  #attach(socket, initiator) {
    const c = { socket, initiator, peer: null, types: [], version: "", buf: "", dead: false };
    this.#conns.add(c);
    socket.setEncoding("utf8");
    const helloTimer = setTimeout(() => !c.peer && socket.destroy(), HELLO_TIMEOUT_MS);
    helloTimer.unref?.();
    const drop = () => {
      clearTimeout(helloTimer);
      if (c.dead) return;
      c.dead = true;
      this.#conns.delete(c);
      this.#o.onPeers();
    };
    socket.on("error", drop);
    socket.on("close", drop);
    socket.on("data", (chunk) => {
      c.buf += chunk;
      let nl;
      while ((nl = c.buf.indexOf("\n")) >= 0) {
        const line = c.buf.slice(0, nl);
        c.buf = c.buf.slice(nl + 1);
        if (line.trim() !== "") this.#line(c, line);
      }
      if (c.buf.length > MAX_LINE_BYTES) {
        this.counters.dropped.oversize++;
        socket.destroy();
      }
    });
    this.#write(c, this.#hello());
  }

  #line(c, line) {
    this.counters.received++;
    const res = decodeLine(line, { self: this.#o.app, seen: this.#seen });
    if (!res.ok) {
      this.counters.dropped[res.reason]++;
      return;
    }
    const { event } = res;
    if (event.type === "peer.hello") {
      const app = event.data?.app;
      if (typeof app !== "string" || !APP_RE.test(app) || app === this.#o.app) return c.socket.destroy();
      // One connection per pair: keep the one whose dialer sorts first. A peer that dials everyone gets its duplicate closed.
      const other = this.#connFor(app);
      if (other && other !== c) {
        const keepNew = (c.initiator ? this.#o.app : app) < (c.initiator ? app : this.#o.app);
        if (!keepNew) return c.socket.destroy();
        other.socket.destroy();
        other.dead = true;
        this.#conns.delete(other);
      }
      c.peer = app;
      c.types = Array.isArray(event.data.types) ? event.data.types.filter((t) => typeof t === "string").slice(0, 50) : [];
      c.version = String(event.data.version ?? "").slice(0, 40);
      this.#o.onPeers();
      return;
    }
    if (!c.peer) return c.socket.destroy();
    this.#seen.add(event.id);
    this.counters.delivered++;
    try {
      this.#o.onEvent(event, c.peer);
    } catch (error) {
      this.#o.log.warn?.("[appbus] event handler failed", { message: error.message });
    }
  }

  /** Peers that are connected plus the ones seen in the registry that are not. */
  peers() {
    const live = [...this.#conns].filter((c) => c.peer && !c.dead);
    const list = live.map((c) => ({ app: c.peer, connected: true, version: c.version, types: c.types }));
    for (const app of this.#known) if (!live.some((c) => c.peer === app)) list.push({ app, connected: false, version: "", types: [] });
    return list.sort((a, b) => a.app.localeCompare(b.app));
  }

  /**
   * Send an event to peers (all, or the named apps) that subscribe to its type and are not already in its hops.
   * @returns {string[]} the apps it was written to
   */
  send(event, to = ["*"]) {
    const live = [...this.#conns].filter((c) => c.peer && !c.dead);
    const plan = prepareSend(event, { self: this.#o.app, peers: live.map((c) => ({ app: c.peer, types: c.types })), to });
    const sent = [];
    for (const app of plan.to) {
      const c = this.#connFor(app);
      if (c && this.#write(c, plan.event)) sent.push(app);
    }
    this.counters.sent += sent.length;
    if (sent.length < (to.includes("*") ? this.#known.size : to.length)) setImmediate(() => this.rescan());
    return sent;
  }
}

module.exports = { AppBusNode, locations };
