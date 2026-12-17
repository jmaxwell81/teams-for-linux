const { app, ipcMain, Notification } = require("electron");
const hub = require("../appbus/hub");
const { ReminderScheduler, classifyNotification, EVENTS } = require("./scheduler");

const TICK_MS = 1000;
const TITLES = {
  meetingStarted: "Meeting started",
  meetingReminder: "Meeting reminder",
  incomingCall: "Incoming call",
  mention: "You were mentioned",
};

/**
 * Extra reminders for Teams toasts that are easy to lose (meeting started,
 * meeting reminder, incoming call, mention): the notification is shown again
 * every reminders.repeatEverySec until a stop condition, at most maxRepeats
 * times. Each repeat closes the previous one first, so they replace each other
 * instead of stacking. Notification text is never logged.
 */
class Reminders {
  #config;
  #scheduler;
  #getWindow;
  #onChange;
  #timer = null;
  #shown = new Map(); // key -> Notification
  #events;
  #initialized = false;
  #actionsSubscribed = false;
  #undo = [];

  /**
   * @param {object} o
   * @param {object} o.config - config.reminders
   * @param {() => Electron.BrowserWindow | null} o.getWindow - the Teams window (focus is a stop condition)
   * @param {() => void} [o.onChange]
   */
  constructor({ config, getWindow, onChange = () => {} }) {
    this.#config = config ?? {};
    this.#getWindow = getWindow;
    this.#onChange = onChange;
    this.#scheduler = new ReminderScheduler({
      repeatEverySec: this.#config.repeatEverySec,
      maxRepeats: this.#config.maxRepeats,
      stopWhen: this.#config.stopWhen,
    });
    this.#events = new Set((Array.isArray(this.#config.events) ? this.#config.events : []).filter((e) => EVENTS.includes(e)));
  }

  isEnabled() {
    return this.#config.enabled !== false && this.#events.size > 0;
  }

  /** True when meetingStarted reminders need the renderer's meeting-start detector. */
  wantsMeetingStart() {
    return this.isEnabled() && this.#events.has("meetingStarted");
  }

  initialize() {
    this.#subscribeActionItems();
    // Listeners are registered whenever any event is configured, even with
    // enabled=false, so the settings window can switch reminders on at runtime;
    // #raise checks isEnabled() on every toast.
    if (this.#initialized || this.#events.size === 0) return;
    this.#initialized = true;
    // The renderer saw a "meeting started" banner.
    this.#sub(ipcMain, "meeting-started", () => this.#raise("meetingStarted", "meetingStarted"));
    this.#sub(app, "teams-incoming-call-started", (details) => {
      const caller = typeof details?.caller === "string" ? details.caller : "";
      this.#raise("incomingCall", "incomingCall", caller ? `${caller} is calling` : "Someone is calling");
    });
    this.#sub(app, "teams-incoming-call-ended", () => {
      this.#scheduler.cancelEvent("incomingCall");
      this.#closeAll("incomingCall");
    });
    // Notifications Teams raised: reminders and mentions are recognised by their wording.
    this.#sub(app, "teams-notification", (n) => {
      const event = classifyNotification(n, this.#config.patterns);
      if (event) this.#raise(`${event}:${String(n.title).slice(0, 80)}`, event, n.body, n.title);
    });
    this.#sub(app, "teams-call-connected", () => this.#stop("join"));
    this.#sub(app, "teams-call-disconnected", () => {
      this.#stop("end");
      this.#scheduler.resetSilence();
    });
    const win = this.#getWindow();
    if (win) this.#sub(win, "focus", () => this.#stop("focus"));
    this.#timer = setInterval(() => this.#tick(), TICK_MS);
    this.#timer.unref?.();
    console.info("[Reminders] Ready");
  }

  /**
   * The recorder announces overdue and due-today action items as `recorder.actions.due` ({overdue, today, open}) on the hub, once a day,
   * only when recorder.actions.remind is on. Shown once (never repeated), counts only, whatever reminders.events lists.
   */
  #subscribeActionItems() {
    if (this.#actionsSubscribed) return;
    this.#actionsSubscribed = true;
    this.#sub(hub, "recorder.actions.due", (counts) => {
      if (this.#config.enabled === false) return;
      const n = (v) => Math.max(0, Math.min(99999, Math.floor(Number(v)) || 0));
      const parts = [n(counts?.overdue) && `${n(counts.overdue)} overdue`, n(counts?.today) && `${n(counts.today)} due today`].filter(Boolean);
      if (parts.length === 0) return;
      this.#show({ key: "actionItemsDue", title: "Action items need attention", body: parts.join(", "), repeat: 1 });
    });
  }

  #sub(emitter, event, fn) {
    emitter.on(event, fn);
    this.#undo.push(() => emitter.removeListener(event, fn));
  }

  /** Remove every listener and the timer, and close what is showing (the plugin is being switched off). */
  dispose() {
    while (this.#undo.length) this.#undo.pop()();
    clearInterval(this.#timer);
    this.#timer = null;
    for (const event of EVENTS) {
      this.#scheduler.cancelEvent(event);
      this.#closeAll(event);
    }
    this.#close("actionItemsDue");
    this.#initialized = false;
    this.#actionsSubscribed = false;
  }

  /** The settings window changed reminders.enabled/urgency/sound: arm on first enable, drop live reminders on disable. */
  reconfigure() {
    if (this.#config.enabled === false) {
      this.#close("actionItemsDue");
      for (const event of EVENTS) {
        this.#scheduler.cancelEvent(event);
        this.#closeAll(event);
      }
    } else {
      this.initialize();
    }
    this.#onChange();
  }

  /** Tray item "Silence reminders". */
  silence() {
    const keys = this.#scheduler.silence();
    for (const k of keys) this.#close(k);
    this.#onChange();
    return keys.length;
  }

  hasActive() {
    return this.#scheduler.activeCount > 0;
  }

  #raise(key, event, body = "", title = TITLES[event]) {
    if (!this.#isConfigured(event)) return;
    if (this.#scheduler.start(key, { event, title: title || TITLES[event], body })) this.#onChange();
  }

  #isConfigured(event) {
    return this.isEnabled() && this.#events.has(event);
  }

  #stop(kind) {
    const keys = this.#scheduler.signal(kind);
    for (const k of keys) this.#close(k);
    if (keys.length > 0) this.#onChange();
  }

  #tick() {
    for (const r of this.#scheduler.tick()) this.#show(r);
  }

  #show({ key, title, body, repeat }) {
    try {
      this.#close(key); // replace, never stack
      const n = new Notification({
        title,
        body: body || `Reminder ${repeat}`,
        urgency: ["low", "normal", "critical"].includes(this.#config.urgency) ? this.#config.urgency : "critical",
        silent: this.#config.sound === false,
      });
      // Clicking or dismissing a reminder is a stop condition ("click").
      n.on("click", () => {
        this.#shown.delete(key);
        this.#getWindow()?.show();
        this.#stop("click");
      });
      n.on("close", () => {
        if (this.#shown.get(key) === n) {
          this.#shown.delete(key);
          this.#stop("click");
        }
      });
      this.#shown.set(key, n);
      n.show();
    } catch (error) {
      console.warn("[Reminders] Could not show a reminder:", error.message);
    }
  }

  #close(key) {
    const n = this.#shown.get(key);
    this.#shown.delete(key);
    try {
      n?.close();
    } catch {
      // already closed
    }
  }

  #closeAll(event) {
    for (const key of [...this.#shown.keys()]) if (key.startsWith(event)) this.#close(key);
  }
}

module.exports = Reminders;
