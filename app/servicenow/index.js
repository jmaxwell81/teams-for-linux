const { BrowserWindow, WebContentsView, clipboard, globalShortcut, ipcMain, nativeTheme, powerMonitor, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { resolveConfig, normalizeInstance } = require("./config");
const { createClient } = require("./api");
const { Poller } = require("./poller");
const { ConfigError, instanceProblem } = require("./errors");
const { authSettings, MODE_LABEL } = require("./auth");
const { guardedFetch } = require("./guard");
const { handleVisible, handleBounds, summarize, registerPanelShortcut } = require("./handle");
const { ticketText, ticketMarkdown, ticketHtml, ticketsTable, searchTickets } = require("./format");

const PARTITION = "persist:servicenow";
const PANEL_DIR = path.join(__dirname, "panel");
const MIN_WIDTH = 280;
const MAX_WIDTH = 720;
const DEFAULT_WIDTH = 380;
const IDLE_SECONDS = 300;
const CLIPBOARD_RESTORE_MS = 400;

/**
 * ServiceNow panel: a side panel docked on the right edge of the Teams window
 * showing live counts and tickets for the configured filters. READ-ONLY
 * against ServiceNow (GET only, see api.js). Sign-in is a normal window to the
 * instance, so SSO and MFA work, and its cookies live in their own session
 * partition. Optional basic and OAuth modes keep their credentials only
 * encrypted (secrets.js); see auth.js.
 *
 * Copy, insert and search act on data held here: the panel page only names a
 * ticket, it never supplies text to put on the clipboard.
 */
class ServiceNowPanel {
  #raw;
  #getWindow;
  #getTeams;
  #stateFile;
  #onChange;
  #openSettings;
  #reservedShortcuts;
  #handleView = null;
  #authService;
  #auth = authSettings(null);
  #cfg = null;
  #poller = null;
  #view = null;
  #visible = false;
  #prefs = { pinned: false, width: DEFAULT_WIDTH };
  #cssKey = null;
  #signin = null;

  /**
   * @param {object} o
   * @param {object} o.config - config.servicenow
   * @param {() => Electron.BrowserWindow | null} o.getWindow
   * @param {() => Electron.WebContents | null} o.getTeams - the Teams page (insert and search act on it)
   * @param {string} o.stateFile - where pin state and width are remembered
   * @param {() => void} [o.onChange] - menu refresh
   * @param {(section: string) => void} [o.openSettings] - opens the settings window on a section
   * @param {import("./authService").AuthService} [o.authService] - basic and OAuth credentials
   * @param {() => string[]} [o.reservedShortcuts] - accelerators other app features use; the panel shortcut skips them
   */
  constructor({ config, getWindow, getTeams, stateFile, onChange = () => {}, openSettings = () => {}, authService = null, reservedShortcuts = () => [] }) {
    this.#raw = config ?? {};
    this.#getWindow = getWindow;
    this.#getTeams = getTeams;
    this.#stateFile = stateFile;
    this.#onChange = onChange;
    this.#openSettings = openSettings;
    this.#authService = authService;
    this.#reservedShortcuts = reservedShortcuts;
  }

  isEnabled() {
    return this.#raw.enabled === true;
  }
  isPinned() {
    return this.#prefs.pinned;
  }
  isVisible() {
    return this.#visible;
  }

  initialize() {
    if (!this.isEnabled()) return;
    this.#loadPrefs();
    // Filters come from config.json only (a Ticket Monitor file is copied in once by settings/migrate.js).
    this.#cfg = resolveConfig(this.#raw, null);
    // A missing or invalid instance still gets a panel: it says what is wrong and opens the settings.
    const problem = instanceProblem(this.#raw.instance, this.#cfg.instance);
    if (problem) console.warn("[ServiceNow] servicenow.instance is not usable; the panel will ask for it to be fixed");
    const ses = session.fromPartition(PARTITION);
    this.#auth = authSettings(this.#raw);
    // Basic and OAuth need the auth service; without it the panel falls back to the browser session.
    const strict = this.#auth.mode !== "browser" && this.#authService !== null;
    if (!strict) this.#auth = { ...this.#auth, mode: "browser" };
    let client;
    if (problem) {
      client = { checkSession: async () => { throw new ConfigError(problem); }, fetchFn: async () => { throw new ConfigError(problem); } };
      client.fetchFilter = client.fetchFn;
    } else if (strict) {
      client = createClient({
        instance: this.#cfg.instance,
        fetchFn: this.#authService.fetchFor(this.#cfg.instance),
        auth: this.#authService.createAuth(this.#raw, this.#cfg.instance),
      });
    } else {
      client = createClient({
        instance: this.#cfg.instance,
        fetchFn: guardedFetch(this.#cfg.instance, (url, init) => ses.fetch(url, { ...init, credentials: "include" })),
      });
    }
    this.#poller = new Poller({
      client,
      filters: this.#cfg.filters,
      instance: this.#cfg.instance ?? "",
      debug: this.#cfg.debug,
      authMode: this.#auth.mode,
      pollSec: this.#cfg.pollSec,
      maxTickets: this.#cfg.maxTickets,
      isIdle: () => ["idle", "locked"].includes(powerMonitor.getSystemIdleState(IDLE_SECONDS)),
      onUpdate: () => this.#push(),
    });
    this.#registerIpc();
    const shortcut = this.#raw.panel?.shortcut;
    const registered = registerPanelShortcut({ globalShortcut, accelerator: shortcut, reserved: this.#reservedShortcuts(), onTrigger: () => this.toggle() });
    if (!registered.ok && registered.reason !== "disabled") {
      console.warn(`[ServiceNow] Panel shortcut ${registered.reason === "reserved" ? "is used by another Teams II feature" : "not available (in use by another application, or not a valid shortcut)"}; use the tray menu or the edge handle`);
    }
    this.#syncHandle();
    this.#poller.start();
    if (this.#prefs.pinned) this.show();
    console.info(`[ServiceNow] Ready (${this.#cfg.filters.length} filters)`);
  }

  // ── Visibility and layout ──────────────────────────────────────────────────

  show() {
    const win = this.#getWindow();
    if (!win || win.isDestroyed() || !this.#poller) return;
    if (!this.#view) this.#createView(win);
    this.#visible = true;
    this.#view.setVisible(true);
    this.#layout();
    this.#view.webContents.focus();
    this.#syncHandle();
    this.#onChange();
  }

  hide() {
    if (!this.#view) return;
    this.#visible = false;
    this.#view.setVisible(false);
    this.#reserve(0);
    this.#syncHandle();
    this.#onChange();
  }

  toggle() {
    if (this.#visible) this.hide();
    else this.show();
  }

  setPinned(pinned) {
    this.#prefs.pinned = pinned === true;
    this.#savePrefs();
    this.#layout();
    this.#onChange();
  }

  #createView(win) {
    this.#view = new WebContentsView({
      webPreferences: {
        preload: path.join(PANEL_DIR, "panelPreload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.contentView.addChildView(this.#view);
    this.#view.webContents.loadFile(path.join(PANEL_DIR, "panel.html"));
    this.#view.webContents.on("will-navigate", (e) => e.preventDefault());
    this.#view.webContents.setWindowOpenHandler(({ url }) => {
      if (this.#isTicketUrl(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    // Unpinned: the panel goes away when it loses focus.
    this.#view.webContents.on("blur", () => {
      if (!this.#prefs.pinned) setTimeout(() => !this.#prefs.pinned && this.#visible && !this.#view?.webContents.isFocused() && this.hide(), 150);
    });
    win.on("resize", () => this.#layout());
    nativeTheme.on("updated", () => this.#push());
  }

  #layout() {
    const win = this.#getWindow();
    if (!this.#view || !win || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    const w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, this.#prefs.width), Math.max(MIN_WIDTH, width - 200));
    this.#view.setBounds({ x: width - w, y: 0, width: w, height });
    // Pinned: also make room, so the panel does not cover Teams' own right-hand content.
    this.#reserve(this.#visible && this.#prefs.pinned && this.#raw.panel?.reserveSpace !== false ? w : 0);
    this.#push();
  }

  // Unverified against live Teams: shrink the page by the panel's width so it docks instead of overlaying.
  async #reserve(px) {
    const teams = this.#getTeams();
    if (!teams || teams.isDestroyed()) return;
    try {
      if (this.#cssKey) await teams.removeInsertedCSS(this.#cssKey);
      this.#cssKey = px > 0 ? await teams.insertCSS(`html { width: calc(100vw - ${px}px) !important; overflow-x: hidden !important; }`) : null;
    } catch (error) {
      console.debug("[ServiceNow] Could not reserve space:", error.message);
    }
  }

  // ── State to the panel ─────────────────────────────────────────────────────

  #snapshot() {
    return {
      instanceConfigured: Boolean(this.#cfg?.instance),
      host: this.#poller?.state.host ?? "",
      colors: this.#cfg?.colors ?? {},
      pinned: this.#prefs.pinned,
      width: this.#prefs.width,
      dark: nativeTheme.shouldUseDarkColors,
      status: this.#poller?.state.status ?? "ok",
      error: this.#poller?.state.error ?? "",
      reason: this.#poller?.state.reason ?? "",
      authMode: this.#auth.mode,
      authLabel: MODE_LABEL[this.#auth.mode],
      updatedAt: this.#poller?.state.updatedAt ?? null,
      filters: (this.#poller?.state.filters ?? []).map((f) => ({
        id: f.id, name: f.name, count: f.count, level: f.level, change: f.change, history: f.history, error: f.error,
        tickets: f.tickets.map(({ number, description, state, assignee, priority, openedMs, url }) => ({ number, description, state, assignee, priority, openedMs, url })),
      })),
    };
  }

  #push() {
    if (this.#view && !this.#view.webContents.isDestroyed()) this.#view.webContents.send("servicenow:state", this.#snapshot());
    this.#pushHandle();
  }

  /** Called after settings change live (panel.handle, panel.openOnHover). */
  reconfigure() {
    this.#syncHandle();
  }

  // ── Edge handle: a slim view on the right edge that opens the panel ────────

  #syncHandle() {
    const win = this.#getWindow();
    if (!win || win.isDestroyed() || !this.#poller) return;
    const visible = handleVisible({ enabled: this.isEnabled(), handle: this.#raw.panel?.handle, panelVisible: this.#visible, windowKind: "main", windowVisible: win.isVisible() });
    if (!visible && !this.#handleView) return;
    if (!this.#handleView) this.#createHandle(win);
    if (visible) this.#handleView.setBounds(handleBounds(win.getContentBounds()));
    this.#handleView.setVisible(visible);
    if (visible) this.#pushHandle();
  }

  #createHandle(win) {
    this.#handleView = new WebContentsView({
      webPreferences: { preload: path.join(PANEL_DIR, "handlePreload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.contentView.addChildView(this.#handleView);
    this.#handleView.webContents.loadFile(path.join(PANEL_DIR, "handle.html"));
    this.#handleView.webContents.on("will-navigate", (e) => e.preventDefault());
    this.#handleView.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("resize", () => this.#syncHandle());
    win.on("show", () => this.#syncHandle());
    win.on("hide", () => this.#syncHandle());
  }

  #pushHandle() {
    const wc = this.#handleView?.webContents;
    if (!wc || wc.isDestroyed() || !this.#poller) return;
    wc.send("servicenow:handle-state", { ...summarize({ ...this.#poller.state, colors: this.#cfg?.colors }), openOnHover: this.#raw.panel?.openOnHover === true });
  }

  // ── IPC (only the panel's own page may call these) ─────────────────────────

  #registerIpc() {
    const mine = (event) => this.#view && event.sender === this.#view.webContents;
    const ticketOf = (filterId, number) => this.#poller.state.filters.find((f) => f.id === filterId)?.tickets.find((t) => t.number === number);
    const filterOf = (id) => this.#poller.state.filters.find((f) => f.id === id);

    // The panel page asks for the current state.
    ipcMain.handle("servicenow:get-state", (event) => (mine(event) ? this.#snapshot() : null));
    // Poll now.
    ipcMain.handle("servicenow:refresh", async (event) => mine(event) && (await this.#poller.refresh({ force: true }), true));
    // Sign in the way the auth mode says: the browser window, the OAuth window, or the settings for basic.
    ipcMain.handle("servicenow:signin", (event) => mine(event) && (this.#signIn(), true));
    // Pin or unpin the panel.
    ipcMain.handle("servicenow:set-pinned", (event, pinned) => mine(event) && (this.setPinned(pinned === true), true));
    // Remember the width after a drag.
    ipcMain.handle("servicenow:set-width", (event, width) => {
      if (!mine(event) || !Number.isFinite(width)) return false;
      this.#prefs.width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
      this.#savePrefs();
      this.#layout();
      return true;
    });
    // Hide the panel (Escape, the close button).
    ipcMain.handle("servicenow:hide", (event) => mine(event) && (this.hide(), true));
    // Copy a ticket or a list: kind is "ticket" | "markdown" | "list" | "table".
    ipcMain.handle("servicenow:copy", (event, req) => mine(event) && this.#copy(req, ticketOf, filterOf));
    // Put the text into the Teams compose box (pasted, never sent).
    ipcMain.handle("servicenow:insert", (event, req) => mine(event) && this.#insert(req, ticketOf, filterOf));
    // Open Teams' own search with the ticket number pasted in (not submitted).
    ipcMain.handle("servicenow:search-teams", (event, number) => mine(event) && this.#searchInTeams(String(number ?? "")));
    // Search ticket numbers and descriptions across all filters.
    ipcMain.handle("servicenow:search", (event, query) => {
      if (!mine(event)) return [];
      const hits = [];
      for (const f of this.#poller.state.filters) {
        for (const t of searchTickets(f.tickets, String(query).slice(0, 100))) hits.push({ filterId: f.id, filterName: f.name, number: t.number, description: t.description, url: t.url, state: t.state, priority: t.priority });
      }
      return hits.slice(0, 50);
    });
    // The edge handle: it is ready for its first state, or asks to open the panel (unpinned).
    ipcMain.handle("servicenow:handle-ready", (event) => event.sender === this.#handleView?.webContents && (this.#pushHandle(), true));
    ipcMain.handle("servicenow:handle-open", (event) => event.sender === this.#handleView?.webContents && (this.show(), true));
    // Open the settings window on the ServiceNow section (the unreachable-instance banner's button).
    ipcMain.handle("servicenow:open-settings", (event) => mine(event) && (this.#openSettings("servicenow"), true));
    // Open a ticket in the browser.
    ipcMain.handle("servicenow:open", (event, url) => mine(event) && this.#isTicketUrl(url) && (shell.openExternal(url), true));
  }

  #isTicketUrl(url) {
    return typeof url === "string" && url.startsWith(`${this.#cfg.instance}/`);
  }

  /** The clipboard payload a request asks for, built from this process's own data. */
  #payload(req, ticketOf, filterOf) {
    if (req?.kind === "ticket" || req?.kind === "markdown") {
      const t = ticketOf(req.filterId, req.number);
      if (!t) return null;
      return req.kind === "markdown" ? { text: ticketMarkdown(t), html: ticketHtml(t) } : { text: ticketText(t), html: ticketHtml(t) };
    }
    const f = filterOf(req?.filterId);
    if (!f || f.tickets.length === 0) return null;
    if (req.kind === "table") {
      const { markdown, tsv } = ticketsTable(f.tickets);
      return { text: tsv, html: `<pre>${markdown.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre>` };
    }
    if (req.kind === "list") return { text: f.tickets.map(ticketText).join("\n"), html: f.tickets.map(ticketHtml).join("<br>") };
    return null;
  }

  #copy(req, ticketOf, filterOf) {
    const p = this.#payload(req, ticketOf, filterOf);
    if (!p) return false;
    clipboard.write({ text: p.text, html: p.html });
    return true;
  }

  async #insert(req, ticketOf, filterOf) {
    const p = this.#payload(req, ticketOf, filterOf);
    const teams = this.#getTeams();
    if (!p || !teams || teams.isDestroyed()) return false;
    const previous = { text: clipboard.readText(), html: clipboard.readHTML() };
    clipboard.write({ text: p.text, html: p.html });
    // Focus goes back to the Teams page, whose compose box still holds the caret; paste never presses Enter.
    teams.focus();
    teams.paste();
    setTimeout(() => clipboard.write(previous), CLIPBOARD_RESTORE_MS);
    return true;
  }

  async #searchInTeams(number) {
    const teams = this.#getTeams();
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(number) || !teams || teams.isDestroyed()) return false;
    const previous = { text: clipboard.readText(), html: clipboard.readHTML() };
    teams.focus();
    // Ctrl+E is Teams' "search" shortcut. Only pasted, never submitted: if the shortcut did not land, the
    // text sits in the compose box and nothing is sent.
    teams.sendInputEvent({ type: "keyDown", keyCode: "E", modifiers: ["control"] });
    teams.sendInputEvent({ type: "keyUp", keyCode: "E", modifiers: ["control"] });
    await new Promise((r) => setTimeout(r, 300));
    clipboard.writeText(number);
    teams.paste();
    setTimeout(() => clipboard.write(previous), CLIPBOARD_RESTORE_MS);
    return true;
  }

  // ── Sign-in (a normal window, so SSO and MFA work) ─────────────────────────

  async #signIn() {
    if (this.#auth.mode === "basic") return this.#openSettings("servicenow");
    if (this.#auth.mode === "oauth") {
      const result = await this.#authService.signIn(this.#raw);
      if (!result.ok) console.warn("[ServiceNow] OAuth sign-in:", result.message);
      return this.#poller.refresh({ force: true });
    }
    return this.#openSignin();
  }

  #openSignin() {
    if (this.#signin && !this.#signin.isDestroyed()) {
      this.#signin.focus();
      return;
    }
    this.#signin = new BrowserWindow({
      width: 960,
      height: 720,
      title: "Sign in to ServiceNow",
      autoHideMenuBar: true,
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const url = normalizeInstance(this.#cfg.instance);
    this.#signin.loadURL(`${url}/login.do`);
    // Poll once it is closed, and shortly after each navigation (a finished SSO hop).
    let timer = null;
    this.#signin.webContents.on("did-navigate", () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.#poller.refresh({ force: true }), 2500);
    });
    this.#signin.on("closed", () => {
      clearTimeout(timer);
      this.#signin = null;
      this.#poller.refresh({ force: true });
    });
  }

  // ── Persistence and config import ──────────────────────────────────────────

  #loadPrefs() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.#stateFile, "utf8"));
      this.#prefs = {
        pinned: saved.pinned === true,
        width: Number.isFinite(saved.width) ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, saved.width)) : DEFAULT_WIDTH,
      };
    } catch {
      // first run
    }
  }

  #savePrefs() {
    try {
      fs.writeFileSync(this.#stateFile, JSON.stringify(this.#prefs));
    } catch (error) {
      console.debug("[ServiceNow] Could not save panel state:", error.message);
    }
  }
}

module.exports = ServiceNowPanel;
