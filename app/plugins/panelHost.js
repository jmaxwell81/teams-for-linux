"use strict";

const { WebContentsView, globalShortcut, nativeTheme } = require("electron");
const fs = require("node:fs");
const { handleVisible, handleBounds, registerPanelShortcut } = require("./handle");

const MIN_WIDTH = 280;
const MAX_WIDTH = 720;
const DEFAULT_WIDTH = 380;

/**
 * A side panel docked on the right edge of the Teams window, with a pin, a remembered width, an edge
 * handle that opens it, and a global shortcut. Extracted from the ServiceNow panel so every plugin
 * gets the same behaviour. The page itself and its IPC are the caller's: this class only owns the
 * views, layout, persistence and shortcut.
 *
 * Unpinned: the panel hides when it loses focus. Pinned: it also makes room by shrinking the Teams page.
 */
// Every live panel shares the Teams window's right edge: one shows at a time and their handles stack.
const hosts = [];

class PanelHost {
  #o;
  #view = null;
  #handleView = null;
  #visible = false;
  #prefs = { pinned: false, width: DEFAULT_WIDTH };
  #cssKey = null;
  #badge = "";
  #handleOverride = null;
  #disposed = false;
  #listeners = [];

  /**
   * @param {object} o
   * @param {string} o.title
   * @param {() => Electron.BrowserWindow | null} o.getWindow
   * @param {() => Electron.WebContents | null} o.getTeams
   * @param {string} o.stateFile - remembers pin and width
   * @param {() => void} [o.onChange] - menu refresh
   * @param {object} o.webPreferences - preload, partition
   * @param {(wc: Electron.WebContents) => void} o.loadPage
   * @param {(wc: Electron.WebContents) => void} [o.setupPage] - extra hardening for a page (CSP session)
   * @param {{webPreferences: object, load: (wc: Electron.WebContents) => void}|false} [o.handle]
   * @param {() => object} [o.getHandleState] - what the handle shows; sent on o.handleEvent
   * @param {string} [o.stateEvent] - event the page gets with getPageState()
   * @param {() => object} [o.getPageState]
   * @param {string} [o.shortcut]
   * @param {() => string[]} [o.reservedShortcuts]
   * @param {() => {handle?: boolean, reserveSpace?: boolean, openOnHover?: boolean}} [o.getPanelConfig]
   * @param {() => boolean} [o.isEnabled]
   * @param {() => boolean} [o.keepOpen] - true while an unpinned panel must not hide on blur (a recording is running)
   * @param {(accelerator: string) => void} [o.onShortcutProblem]
   */
  constructor(o) {
    this.#o = { onChange: () => {}, reservedShortcuts: () => [], getPanelConfig: () => ({}), isEnabled: () => true, getHandleState: () => ({ label: this.#badge }), stateEvent: "state", handleEvent: "handle-state", ...o };
    hosts.push(this);
  }

  isVisible() {
    return this.#visible;
  }
  isPinned() {
    return this.#prefs.pinned;
  }
  isEnabled() {
    return this.#o.isEnabled();
  }
  /** True when `wc` is the panel page (the sender check for the plugin's IPC). */
  owns(wc) {
    return Boolean(this.#view) && wc === this.#view.webContents;
  }
  ownsHandle(wc) {
    return Boolean(this.#handleView) && wc === this.#handleView.webContents;
  }
  webContents() {
    return this.#view?.webContents ?? null;
  }

  /** Load remembered prefs, register the shortcut, show the handle, and reopen when pinned. */
  start() {
    this.#loadPrefs();
    const { shortcut } = this.#o;
    const registered = registerPanelShortcut({ globalShortcut, accelerator: shortcut, reserved: this.#o.reservedShortcuts(), onTrigger: () => this.toggle() });
    if (!registered.ok && registered.reason !== "disabled") this.#o.onShortcutProblem?.(registered.reason);
    this.#registeredShortcut = registered.ok ? shortcut : null;
    this.syncHandle();
    for (const other of hosts) if (other !== this) other.syncHandle(); // the handles re-stack for the new count
    if (this.#prefs.pinned) this.show();
  }
  #registeredShortcut = null;

  show() {
    const win = this.#o.getWindow();
    if (this.#disposed || !win || win.isDestroyed()) return;
    if (!this.#view) this.#createView(win);
    for (const other of hosts) if (other !== this && other.isVisible()) other.hide();
    this.#visible = true;
    this.#view.setVisible(true);
    this.#layout();
    this.#view.webContents.focus();
    this.syncHandle();
    this.#o.onChange();
  }

  /** Where the panel is on the screen (DIP) while it shows, else null: screenshots paint over it. */
  screenBounds() {
    const win = this.#o.getWindow();
    if (!this.#visible || !this.#view || !win || win.isDestroyed()) return null;
    const b = this.#view.getBounds();
    const c = win.getContentBounds();
    return { x: c.x + b.x, y: c.y + b.y, width: b.width, height: b.height };
  }

  hide() {
    if (!this.#view) return;
    this.#visible = false;
    this.#view.setVisible(false);
    this.#reserve(0);
    this.syncHandle();
    this.#o.onChange();
  }

  toggle() {
    if (this.#visible) this.hide();
    else this.show();
  }

  setPinned(pinned) {
    this.#prefs.pinned = pinned === true;
    this.#savePrefs();
    this.#layout();
    this.#o.onChange();
  }

  setWidth(width) {
    if (!Number.isFinite(width)) return false;
    this.#prefs.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
    this.#savePrefs();
    this.#layout();
    return true;
  }

  get width() {
    return this.#prefs.width;
  }

  /** Text on the edge handle (a short count or time). */
  setBadge(text) {
    this.#badge = String(text ?? "").slice(0, 4);
    this.pushHandle();
  }

  /** Text and colour a plugin's ctx.ui.text entry puts on the edge handle ({ text, color }); null gives control back. */
  setHandle(value) {
    this.#handleOverride = value ? { label: String(value.text ?? "").slice(0, 4), ...(value.color ? { color: value.color } : {}) } : null;
    this.pushHandle();
  }

  /** Send an event to the panel page (received by window.plugin.on). */
  send(event, data) {
    const wc = this.#view?.webContents;
    if (wc && !wc.isDestroyed()) wc.send("plugin-event", String(event), data);
  }

  /** Push the page's own state on its configured event (used by the ServiceNow panel's legacy channel). */
  pushState() {
    const wc = this.#view?.webContents;
    if (wc && !wc.isDestroyed() && this.#o.getPageState) wc.send(this.#o.stateEvent, this.#o.getPageState());
    this.pushHandle();
  }

  #createView(win) {
    this.#view = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, ...this.#o.webPreferences } });
    win.contentView.addChildView(this.#view);
    const wc = this.#view.webContents;
    this.#o.setupPage?.(wc);
    this.#o.loadPage(wc);
    wc.on("will-navigate", (e) => e.preventDefault());
    if (this.#o.openSettings) this.#addSettingsButton(wc);
    wc.setWindowOpenHandler(({ url }) => {
      this.#o.onOpenWindow?.(url);
      return { action: "deny" };
    });
    wc.on("blur", () => {
      if (!this.#prefs.pinned && !this.#o.keepOpen?.()) setTimeout(() => !this.#prefs.pinned && !this.#o.keepOpen?.() && this.#visible && !this.#view?.webContents.isFocused() && this.hide(), 150);
    });
    this.#on(win, "resize", () => this.#layout());
    this.#onTheme = () => {
      this.send("theme", this.theme());
      if (this.#o.getPageState) this.pushState();
    };
    nativeTheme.on("updated", this.#onTheme);
  }
  #onTheme = null;

  // Every panel gets a gear that opens its plugin's settings. The button is added to the page from here and reports a click
  // as a console message, so no panel preload has to carry it and a user plugin's panel gets it too.
  #addSettingsButton(wc) {
    const TAG = "t2:open-settings";
    wc.on("console-message", (event) => {
      if (event.message === TAG) this.#o.openSettings();
    });
    wc.on("dom-ready", () => {
      const script = `(() => {
        if (document.getElementById("t2-settings-gear")) return;
        const b = document.createElement("button");
        b.id = "t2-settings-gear"; b.type = "button"; b.textContent = "\u2699"; b.title = "Settings for this plugin"; b.setAttribute("aria-label", b.title);
        Object.assign(b.style, { position: "fixed", top: "6px", right: "40px", zIndex: "2147483647", width: "26px", height: "26px", border: "1px solid #8886", borderRadius: "4px", background: "#2b2b2bcc", color: "#fff", cursor: "pointer", padding: "0", font: "15px system-ui", opacity: "0.6" });
        b.addEventListener("click", () => console.debug(${JSON.stringify(TAG)}));
        document.body.append(b);
      })()`;
      wc.executeJavaScript(script).catch(() => {});
    });
  }

  #on(emitter, event, fn) {
    emitter.on(event, fn);
    this.#listeners.push([emitter, event, fn]);
  }

  /** Colours a plugin page can match. */
  theme() {
    const dark = nativeTheme.shouldUseDarkColors;
    return { dark, fg: dark ? "#e6e6e6" : "#1a1a1a", bg: dark ? "#1f1f1f" : "#ffffff", accent: "#6264a7" };
  }

  #layout() {
    const win = this.#o.getWindow();
    if (!this.#view || !win || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    const w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, this.#prefs.width), Math.max(MIN_WIDTH, width - 200));
    this.#view.setBounds({ x: width - w, y: 0, width: w, height });
    this.#reserve(this.#visible && this.#prefs.pinned && this.#o.getPanelConfig().reserveSpace !== false ? w : 0);
    this.pushState();
  }

  // Shrink the Teams page by the panel's width so a pinned panel docks instead of overlaying. Calls queue up
  // (layout runs on every resize), or two in flight both read the same key and one stylesheet is left behind,
  // which is the space an unpinned panel never gave back.
  #reserve(px) {
    this.#reserving = this.#reserving.then(() => this.#applyReserve(px)).catch(() => {});
    return this.#reserving;
  }
  #reserving = Promise.resolve();

  async #applyReserve(px) {
    const teams = this.#o.getTeams();
    if (!teams || teams.isDestroyed()) return;
    if (px === 0 && !this.#cssKey) return;
    try {
      const old = this.#cssKey;
      this.#cssKey = px > 0 ? await teams.insertCSS(`html { width: calc(100vw - ${px}px) !important; overflow-x: hidden !important; }`) : null;
      if (old) await teams.removeInsertedCSS(old);
    } catch (error) {
      console.debug(`[${this.#o.title}] Could not reserve space:`, error.message);
    }
  }

  // ── Edge handle ───────────────────────────────────────────────────────────

  syncHandle() {
    const win = this.#o.getWindow();
    if (this.#disposed || !win || win.isDestroyed() || this.#o.handle === false) return;
    const visible = !this.#handleDismissed && handleVisible({ enabled: this.isEnabled(), handle: this.#o.getPanelConfig().handle, panelVisible: this.#visible, windowKind: "main", windowVisible: win.isVisible() });
    if (!visible && !this.#handleView) return;
    if (!this.#handleView) this.#createHandle(win);
    // Handles dismissed with their x are not counted, so the ones left close up.
    const shown = hosts.filter((h) => !h.#handleDismissed);
    if (visible) this.#handleView.setBounds(handleBounds(win.getContentBounds(), Math.max(0, shown.indexOf(this)), shown.length));
    this.#handleView.setVisible(visible);
    if (visible) this.pushHandle();
  }

  // The x on the handle hides it until the app restarts (nothing is saved); the tray menu and the shortcut still open the panel.
  #handleDismissed = false;

  #addDismissButton(wc) {
    const TAG = "t2:dismiss-handle";
    wc.on("console-message", (event) => {
      if (event.message !== TAG) return;
      this.#handleDismissed = true;
      this.syncHandle();
      for (const other of hosts) if (other !== this) other.syncHandle();
    });
    wc.on("dom-ready", () => {
      const script = `(() => {
        if (document.getElementById("t2-dismiss")) return;
        const b = document.createElement("button");
        b.id = "t2-dismiss"; b.type = "button"; b.textContent = "\u00d7"; b.title = "Hide this tab until the app restarts"; b.setAttribute("aria-label", b.title);
        Object.assign(b.style, { position: "fixed", top: "2px", left: "3px", zIndex: "2147483647", width: "16px", height: "16px", border: "0", borderRadius: "8px", background: "#0006", color: "#fff", cursor: "pointer", padding: "0", font: "13px/16px system-ui", opacity: "0.55" });
        b.addEventListener("mouseenter", () => { b.style.opacity = "1"; });
        b.addEventListener("mouseleave", () => { b.style.opacity = "0.55"; });
        b.addEventListener("click", (e) => { e.stopPropagation(); console.debug(${JSON.stringify(TAG)}); });
        document.body.append(b);
      })()`;
      wc.executeJavaScript(script).catch(() => {});
    });
  }

  #createHandle(win) {
    const { handle } = this.#o;
    this.#handleView = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, ...handle.webPreferences } });
    win.contentView.addChildView(this.#handleView);
    const wc = this.#handleView.webContents;
    handle.load(wc);
    this.#addDismissButton(wc);
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    for (const event of ["resize", "show", "hide"]) this.#on(win, event, () => this.syncHandle());
  }

  pushHandle() {
    const wc = this.#handleView?.webContents;
    if (!wc || wc.isDestroyed()) return;
    wc.send(this.#o.handleEvent, { ...this.#o.getHandleState(), ...this.#handleOverride, openOnHover: this.#o.getPanelConfig().openOnHover === true });
  }

  /** Remove the views, listeners and shortcut. */
  dispose() {
    this.#disposed = true;
    const at = hosts.indexOf(this);
    if (at >= 0) hosts.splice(at, 1);
    for (const other of hosts) other.syncHandle();
    if (this.#registeredShortcut) {
      try {
        globalShortcut.unregister(this.#registeredShortcut);
      } catch {
        // already gone
      }
    }
    for (const [emitter, event, fn] of this.#listeners) emitter.removeListener?.(event, fn);
    if (this.#onTheme) nativeTheme.removeListener("updated", this.#onTheme);
    const win = this.#o.getWindow();
    for (const v of [this.#view, this.#handleView]) {
      if (!v) continue;
      try {
        win?.contentView.removeChildView(v);
        v.webContents.close?.();
      } catch {
        // window already closed
      }
    }
    this.#view = this.#handleView = null;
    this.#visible = false;
    this.#reserve(0);
  }

  #loadPrefs() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.#o.stateFile, "utf8"));
      this.#prefs = { pinned: saved.pinned === true, width: Number.isFinite(saved.width) ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, saved.width)) : DEFAULT_WIDTH };
    } catch {
      // first run
    }
  }

  #savePrefs() {
    try {
      fs.writeFileSync(this.#o.stateFile, JSON.stringify(this.#prefs));
    } catch (error) {
      console.debug(`[${this.#o.title}] Could not save panel state:`, error.message);
    }
  }
}

module.exports = { PanelHost, MIN_WIDTH, MAX_WIDTH, DEFAULT_WIDTH };
