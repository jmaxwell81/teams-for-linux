const { BrowserWindow, dialog, ipcMain, net, shell } = require("electron");
const path = require("node:path");
const { buildSchema, fieldIndex, pluginSections, readPath } = require("./schema");
const { saveChanges, readConfigFile, validateChanges } = require("./store");
const { applyLive } = require("./live");
const { registerPluginsIpc } = require("./pluginsIpc");
const { createWidgetHosts } = require("./widgets");

const UI_DIR = path.join(__dirname, "ui");

/**
 * Teams II settings: one window that edits the recorder, keep-alive, reminders,
 * ServiceNow and microphone options in the user's config.json, plus the tray
 * quick toggles that go through the same save path. A local file page, CSP
 * locked, context isolated and sandboxed; its channels are app-page-only (see
 * app/security/ipcValidator.js).
 */
class TeamsIISettings {
  #config;
  #configFile;
  #isWatching;
  #restart;
  #onChange;
  #window = null;
  #plugins;
  #ipcRegistered = false;
  #section = null;
  #widgetHosts = null;

  /**
   * @param {object} o
   * @param {object} o.config - the running startup config (live options are written into it)
   * @param {string} o.configFile - absolute path of the user's config.json
   * @param {() => boolean} [o.isWatching] - true when saving relaunches the app (watchConfigFile)
   * @param {() => void} o.restart
   * @param {() => void} [o.onChange] - menu refresh
   * @param {object} [o.plugins] - the plugin system ({manager, service}); its options join the form
   */
  constructor({ config, configFile, isWatching = () => false, restart, onChange = () => {}, plugins = null }) {
    this.#plugins = plugins;
        this.#config = config;
    this.#configFile = configFile;
    this.#isWatching = isWatching;
    this.#restart = restart;
    this.#onChange = onChange;
  }

  /** The settings widgets of the plugins (their scripts, start-up data and button handlers), built on first use. */
  #widgets() {
    this.#widgetHosts ??= createWidgetHosts(this.#plugins?.manager?.settingsWidgets() ?? []);
    return this.#widgetHosts;
  }

  /** Core fields plus the options of every valid plugin (their paths are plugins.<id>.<key>). */
  #idx() {
    const index = fieldIndex();
    for (const section of this.#pluginSections()) {
      if (section.toggle) index.set(section.toggle.path, section.toggle);
      for (const group of section.groups) for (const field of group.fields) index.set(field.path, field);
    }
    return index;
  }

  #pluginSections() {
    const manager = this.#plugins?.manager;
    if (!manager) return [];
    return pluginSections(manager.optionDefs(), new Map(manager.list().map((p) => [p.id, p.name])));
  }

  /** Current running value of a setting (what the tray checkmarks show). */
  getValue(dotted) {
    return readPath(this.#config, dotted);
  }

  /** Flip a boolean setting from the tray; same validation, write and live apply as the window. */
  toggle(dotted) {
    const result = this.save({ [dotted]: !this.getValue(dotted) });
    if (!result.ok) console.warn("[Settings] Toggle refused:", Object.keys(result.errors).join(", "));
    return result;
  }

  /** Validate, write, and apply what can be applied live. Never throws. */
  save(changes) {
    try {
      const saved = saveChanges(this.#configFile, changes, this.#idx());
      if (!saved.ok) return saved;
      const applied = applyLive({
        config: this.#config,
        clean: saved.clean,
        written: saved.written,
        modules: { plugins: this.#plugins?.manager },
        index: this.#idx(),
      });
      this.#onChange();
      return { ok: true, ...applied, relaunching: saved.written.length > 0 && this.#isWatching() };
    } catch (error) {
      console.error("[Settings] Save failed:", error.message);
      return { ok: false, errors: { "": error.message } };
    }
  }

  /** What the window shows: schema, the saved values, and which restart-only values differ from the running ones. */
  load() {
    this.#widgets().beforeLoad({ configFile: this.#configFile, config: this.#config });
    const file = readConfigFile(this.#configFile);
    const values = {};
    const pendingRestart = [];
    for (const [p, field] of this.#idx()) {
      const saved = readPath(file, p);
      values[p] = saved === undefined ? (field.default ?? null) : saved;
      const running = readPath(this.#config, p) ?? field.default ?? null;
      if (field.apply === "restart" && JSON.stringify(values[p]) !== JSON.stringify(running)) pendingRestart.push(p);
    }
    const widgetData = this.#widgets().data({ file, values, index: this.#idx() });
    return {
      schema: buildSchema(),
      pluginSections: this.#pluginSections(),
      plugins: this.#plugins?.manager.list() ?? [],
      widgets: this.#widgets().scripts(),
      widgetData,
      values,
      pendingRestart,
      section: this.#section,
      configFile: this.#configFile,
      relaunchesOnSave: this.#isWatching(),
    };
  }

  /** @param {string} [section] - section id to scroll to, e.g. "servicenow" */
  show(section = null) {
    this.#registerIpc();
    this.#section = typeof section === "string" ? section : null;
    if (this.#window && !this.#window.isDestroyed()) {
      if (this.#window.isMinimized()) this.#window.restore();
      this.#window.show();
      this.#window.focus();
      this.#window.webContents.send("plugin:teams2-settings:local-goto", this.#section);
      return;
    }
    this.#window = new BrowserWindow({
      width: 820,
      height: 860,
      minWidth: 560,
      title: "Teams II Settings",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(UI_DIR, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.#window.webContents.on("will-navigate", (e) => e.preventDefault());
    this.#window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    this.#window.on("closed", () => {
      this.#window = null;
    });
    this.#window.loadFile(path.join(UI_DIR, "settings.html"));
  }

  #registerIpc() {
    if (this.#ipcRegistered) return;
    this.#ipcRegistered = true;
    const fromWindow = (event) => this.#window && !this.#window.isDestroyed() && event.sender === this.#window.webContents;
    // The settings page asks for the schema and the saved values.
    ipcMain.handle("plugin:teams2-settings:local-load", (event) => {
      if (!fromWindow(event)) return null;
      try {
        return this.load();
      } catch (error) {
        return { error: error.message };
      }
    });
    // The settings page saves a map of changed settings; main validates it again and answers with errors or what applied.
    ipcMain.handle("plugin:teams2-settings:local-save", (event, changes) => (fromWindow(event) ? this.save(changes) : { ok: false, errors: { "": "refused" } }));
    // Buttons of the plugins' settings widgets (see widgets.js): { id, name, payload } to that plugin's settings host.
    ipcMain.handle("plugin:teams2-settings:local-widget-call", (event, req) => {
      if (!fromWindow(event) || !req || typeof req !== "object") return { ok: false, message: "refused" };
      return this.#widgets().call(req.id, req.name, req.payload, {
        window: this.#window,
        dialog,
        net,
        readConfig: () => readConfigFile(this.#configFile),
        validate: (values) => validateChanges(values, this.#idx()),
        defaultOf: (p) => this.#idx().get(p)?.default,
      });
    });
    registerPluginsIpc({ ipcMain, dialog, shell, service: this.#plugins?.service, fromWindow, getWindow: () => this.#window, afterChange: () => { this.#plugins?.mirror(); this.#onChange(); } });
    // The settings page asks for a relaunch to apply the restart-only changes.
    ipcMain.on("plugin:teams2-settings:local-restart", (event) => {
      if (fromWindow(event)) this.#restart();
    });
  }
}

module.exports = TeamsIISettings;
