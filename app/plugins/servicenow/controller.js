const { BrowserWindow, clipboard, ClipboardItem, ipcMain, powerMonitor, session, shell } = require("electron");
const path = require("node:path");
const { resolveConfig, normalizeInstance } = require("./config");
const { createClient, UnauthenticatedError } = require("./api");
const { Poller } = require("./poller");
const { ConfigError, instanceProblem } = require("./errors");
const { authSettings, MODE_LABEL } = require("./auth");
const { guardedFetch } = require("./guard");
const { summarize, describe } = require("./summary");
const { PanelHost } = require("../panelHost");
const { createClipboard } = require("../clipboard");
const { ticketText, ticketMarkdown, ticketHtml, ticketsTable, searchTickets } = require("./format");

const PARTITION = "persist:servicenow";
const PANEL_DIR = path.join(__dirname, "panel");
const IDLE_SECONDS = 300;
// Every channel #registerIpc handles; dispose() removes them so the plugin can be turned off and on (a test keeps this list honest).
const CHANNELS = ["plugin:servicenow:local-get-state", "plugin:servicenow:local-refresh", "plugin:servicenow:local-signin", "plugin:servicenow:local-set-pinned", "plugin:servicenow:local-set-width", "plugin:servicenow:local-hide", "plugin:servicenow:local-copy", "plugin:servicenow:local-insert", "plugin:servicenow:local-search-teams", "plugin:servicenow:local-search", "plugin:servicenow:local-handle-ready", "plugin:servicenow:local-handle-open", "plugin:servicenow:local-open-settings", "plugin:servicenow:local-open", "plugin:servicenow:local-group-tickets"];

const publicTicket = ({ number, description, state, assignee, priority, openedMs, url }) => ({ number, description, state, assignee, priority, openedMs, url });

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
  #onSummary;
  #openSettings;
  #reservedShortcuts;
  #teams;
  #host = null;
  #authService;
  #auth = authSettings(null);
  #cfg = null;
  #poller = null;
  #signin = null;

  /**
   * @param {object} o
   * @param {object} o.config - config.servicenow
   * @param {() => Electron.BrowserWindow | null} o.getWindow
   * @param {() => Electron.WebContents | null} o.getTeams - the Teams page (insert and search act on it)
   * @param {{paste: Function, search: Function}} o.teams - the plugin API's Teams bridge (paste and search, never send)
   * @param {string} o.stateFile - where pin state and width are remembered
   * @param {() => void} [o.onChange] - menu refresh
   * @param {(section: string) => void} [o.openSettings] - opens the settings window on a section
   * @param {import("./authService").AuthService} [o.authService] - basic and OAuth credentials
   * @param {() => string[]} [o.reservedShortcuts] - accelerators other app features use; the panel shortcut skips them
   */
  constructor({ config, getWindow, getTeams, teams, stateFile, onChange = () => {}, onSummary = () => {}, openSettings = () => {}, authService = null, reservedShortcuts = () => [] }) {
    this.#raw = config ?? {};
    this.#getWindow = getWindow;
    this.#getTeams = getTeams;
    this.#teams = teams;
    this.#stateFile = stateFile;
    this.#onChange = onChange;
    this.#onSummary = onSummary;
    this.#openSettings = openSettings;
    this.#authService = authService;
    this.#reservedShortcuts = reservedShortcuts;
  }

  isEnabled() {
    return this.#raw.enabled === true;
  }
  isPinned() {
    return this.#host?.isPinned() === true;
  }
  isVisible() {
    return this.#host?.isVisible() === true;
  }

  initialize() {
    if (!this.isEnabled()) return;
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
      client.fetchGroups = client.fetchFn;
      client.fetchGroupRecords = client.fetchFn;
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
    this.#host = new PanelHost({
      title: "ServiceNow",
      getWindow: this.#getWindow,
      getTeams: this.#getTeams,
      stateFile: this.#stateFile,
      onChange: this.#onChange,
      openSettings: () => this.#openSettings("servicenow"),
      webPreferences: { preload: path.join(PANEL_DIR, "panelPreload.js") },
      loadPage: (wc) => wc.loadFile(path.join(PANEL_DIR, "panel.html")),
      onOpenWindow: (url) => this.#isTicketUrl(url) && shell.openExternal(url),
      handle: { webPreferences: { preload: path.join(PANEL_DIR, "handlePreload.js") }, load: (wc) => wc.loadFile(path.join(PANEL_DIR, "handle.html")) },
      handleEvent: "plugin:servicenow:local-handle-state",
      getHandleState: () => summarize({ ...this.#poller.state, colors: this.#cfg?.colors }),
      stateEvent: "plugin:servicenow:local-state",
      getPageState: () => this.#snapshot(),
      shortcut: this.#raw.panel?.shortcut,
      reservedShortcuts: this.#reservedShortcuts,
      getPanelConfig: () => this.#raw.panel ?? {},
      isEnabled: () => this.isEnabled(),
      onShortcutProblem: (reason) => console.warn(`[ServiceNow] Panel shortcut ${reason === "reserved" ? "is used by another Teams II feature" : "not available (in use by another application, or not a valid shortcut)"}; use the tray menu or the edge handle`),
    });
    this.#registerIpc();
    this.#poller.start();
    this.#host.start();
    console.info(`[ServiceNow] Ready (${this.#cfg.filters.length} filters)`);
  }

  // ── Visibility (layout, handle and shortcut live in PanelHost) ─────────────

  show() {
    if (this.#poller) {
      this.#host?.show();
      this.#poller.acknowledge();
    }
  }

  hide() {
    this.#host?.hide();
  }

  toggle() {
    if (this.isVisible()) this.hide();
    else this.show();
  }

  setPinned(pinned) {
    this.#host?.setPinned(pinned);
  }

  // ── State to the panel ─────────────────────────────────────────────────────

  #snapshot() {
    return {
      instanceConfigured: Boolean(this.#cfg?.instance),
      host: this.#poller?.state.host ?? "",
      colors: this.#cfg?.colors ?? {},
      pinned: this.#host?.isPinned() === true,
      width: this.#host?.width,
      dark: this.#host?.theme().dark,
      status: this.#poller?.state.status ?? "ok",
      error: this.#poller?.state.error ?? "",
      reason: this.#poller?.state.reason ?? "",
      authMode: this.#auth.mode,
      authLabel: MODE_LABEL[this.#auth.mode],
      updatedAt: this.#poller?.state.updatedAt ?? null,
      refreshing: this.#poller?.state.refreshing === true,
      filters: (this.#poller?.state.filters ?? []).map((f) => ({
        id: f.id, name: f.name, count: f.count, level: f.level, change: f.change, history: f.history, error: f.error,
        tickets: f.tickets.map(publicTicket),
        groupBy: f.groupBy, listUrl: f.listUrl,
        groups: f.groups.map(({ key, label, count, url }) => ({ key, label, count, url })),
      })),
    };
  }

  #push() {
    this.#host?.pushState();
    if (this.#poller) this.#onSummary(describe({ ...this.#poller.state, colors: this.#cfg?.colors }));
  }

  /** A ctx.ui.text entry drives (or, with null, stops driving) the edge tab. */
  setHandle(value) {
    this.#host?.setHandle(value);
  }

  /** Called after settings change live (panel.handle, panel.openOnHover). */
  reconfigure() {
    this.#host?.syncHandle();
  }

  /** Stop polling and remove the panel (plugin deactivate). */
  dispose() {
    this.#poller?.stop?.();
    for (const channel of CHANNELS) ipcMain.removeHandler(channel);
    this.#host?.dispose();
    this.#host = null;
  }

  // ── IPC (only the panel's own page may call these) ─────────────────────────

  #registerIpc() {
    const mine = (event) => this.#host?.owns(event.sender) === true;
    const ticketOf = (filterId, number) => this.#poller.findTicket(filterId, number);
    const filterOf = (id) => this.#poller.state.filters.find((f) => f.id === id);

    // The panel page asks for the current state.
    ipcMain.handle("plugin:servicenow:local-get-state", (event) => (mine(event) ? this.#snapshot() : null));
    // Poll now.
    ipcMain.handle("plugin:servicenow:local-refresh", async (event) => mine(event) && (await this.#poller.refresh({ force: true }), true));
    // Sign in the way the auth mode says: the browser window, the OAuth window, or the settings for basic.
    ipcMain.handle("plugin:servicenow:local-signin", (event) => mine(event) && (this.#signIn(), true));
    // Pin or unpin the panel.
    ipcMain.handle("plugin:servicenow:local-set-pinned", (event, pinned) => mine(event) && (this.setPinned(pinned === true), true));
    // Remember the width after a drag.
    ipcMain.handle("plugin:servicenow:local-set-width", (event, width) => mine(event) && this.#host.setWidth(width));
    // Hide the panel (Escape, the close button).
    ipcMain.handle("plugin:servicenow:local-hide", (event) => mine(event) && (this.hide(), true));
    // Copy a ticket or a list: kind is "ticket" | "markdown" | "list" | "table".
    ipcMain.handle("plugin:servicenow:local-copy", (event, req) => mine(event) && this.#copy(req, ticketOf, filterOf));
    // Put the text into the Teams compose box (pasted, never sent).
    ipcMain.handle("plugin:servicenow:local-insert", (event, req) => mine(event) && this.#insert(req, ticketOf, filterOf));
    // Open Teams' own search with the ticket number pasted in (not submitted).
    ipcMain.handle("plugin:servicenow:local-search-teams", (event, number) => mine(event) && this.#searchInTeams(String(number ?? "")));
    // Search ticket numbers and descriptions across all filters.
    ipcMain.handle("plugin:servicenow:local-search", (event, query) => {
      if (!mine(event)) return [];
      const hits = [];
      for (const f of this.#poller.state.filters) {
        for (const t of searchTickets(f.tickets, String(query).slice(0, 100))) hits.push({ filterId: f.id, filterName: f.name, number: t.number, description: t.description, url: t.url, state: t.state, priority: t.priority });
      }
      return hits.slice(0, 50);
    });
    // The edge handle: it is ready for its first state, or asks to open the panel (unpinned).
    ipcMain.handle("plugin:servicenow:local-handle-ready", (event) => this.#host?.ownsHandle(event.sender) === true && (this.#host.pushHandle(), true));
    ipcMain.handle("plugin:servicenow:local-handle-open", (event) => this.#host?.ownsHandle(event.sender) === true && (this.show(), true));
    // Open the settings window on the ServiceNow section (the unreachable-instance banner's button).
    ipcMain.handle("plugin:servicenow:local-open-settings", (event) => mine(event) && (this.#openSettings("servicenow"), true));
    // The tickets of one group of a grouped queue, read on demand. The panel names the group by the key a poll gave it.
    ipcMain.handle("plugin:servicenow:local-group-tickets", async (event, req) => {
      if (!mine(event)) return null;
      try {
        const tickets = await this.#poller.groupTickets(String(req?.filterId ?? ""), String(req?.key ?? ""));
        return tickets ? { ok: true, tickets: tickets.map(publicTicket) } : { ok: false, error: "That group is gone; refresh." };
      } catch (error) {
        return { ok: false, error: error instanceof UnauthenticatedError ? "Sign in needed." : error.message };
      }
    });
    // Open a ticket in the browser.
    ipcMain.handle("plugin:servicenow:local-open", (event, url) => mine(event) && this.#isTicketUrl(url) && (shell.openExternal(url), true));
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

  async #copy(req, ticketOf, filterOf) {
    const p = this.#payload(req, ticketOf, filterOf);
    if (!p) return false;
    await createClipboard({ clipboard, ClipboardItem }).write(p);
    return true;
  }

  async #insert(req, ticketOf, filterOf) {
    const p = this.#payload(req, ticketOf, filterOf);
    return p ? this.#teams.paste({ text: p.text, html: p.html }) : false;
  }

  async #searchInTeams(number) {
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(number)) return false;
    return this.#teams.search(number);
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
}

module.exports = ServiceNowPanel;
module.exports.CHANNELS = CHANNELS;
