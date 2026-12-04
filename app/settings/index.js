const { BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const { buildSchema, fieldIndex, readPath } = require("./schema");
const { saveChanges, readConfigFile } = require("./store");
const { applyLive } = require("./live");
const { platformPresets, detectPreset, UA_KEY, EMULATE_KEY } = require("./presets");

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
  #getModules;
  #restart;
  #onChange;
  #window = null;
  #index = fieldIndex();
  #ipcRegistered = false;

  /**
   * @param {object} o
   * @param {object} o.config - the running startup config (live options are written into it)
   * @param {string} o.configFile - absolute path of the user's config.json
   * @param {() => boolean} [o.isWatching] - true when saving relaunches the app (watchConfigFile)
   * @param {() => {recorder?: object, keepAlive?: object, reminders?: object}} o.getModules
   * @param {() => void} o.restart
   * @param {() => void} [o.onChange] - menu refresh
   */
  constructor({ config, configFile, isWatching = () => false, getModules, restart, onChange = () => {} }) {
    this.#config = config;
    this.#configFile = configFile;
    this.#isWatching = isWatching;
    this.#getModules = getModules;
    this.#restart = restart;
    this.#onChange = onChange;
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
      const saved = saveChanges(this.#configFile, changes, this.#index);
      if (!saved.ok) return saved;
      const applied = applyLive({
        config: this.#config,
        clean: saved.clean,
        written: saved.written,
        modules: this.#getModules(),
        index: this.#index,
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
    const file = readConfigFile(this.#configFile);
    const values = {};
    const pendingRestart = [];
    for (const [p, field] of this.#index) {
      const saved = readPath(file, p);
      values[p] = saved === undefined ? (field.default ?? null) : saved;
      const running = readPath(this.#config, p) ?? field.default ?? null;
      if (field.apply === "restart" && JSON.stringify(values[p]) !== JSON.stringify(running)) pendingRestart.push(p);
    }
    const version = process.versions.chrome;
    const preset = detectPreset(
      { ua: values[UA_KEY], emulate: values[EMULATE_KEY], defaultUa: this.#index.get(UA_KEY)?.default },
      version
    );
    return {
      schema: buildSchema(),
      presets: platformPresets(version),
      preset,
      values,
      pendingRestart,
      configFile: this.#configFile,
      relaunchesOnSave: this.#isWatching(),
    };
  }

  show() {
    this.#registerIpc();
    if (this.#window && !this.#window.isDestroyed()) {
      if (this.#window.isMinimized()) this.#window.restore();
      this.#window.show();
      this.#window.focus();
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
    ipcMain.handle("teams2-settings:load", (event) => {
      if (!fromWindow(event)) return null;
      try {
        return this.load();
      } catch (error) {
        return { error: error.message };
      }
    });
    // The settings page saves a map of changed settings; main validates it again and answers with errors or what applied.
    ipcMain.handle("teams2-settings:save", (event, changes) => (fromWindow(event) ? this.save(changes) : { ok: false, errors: { "": "refused" } }));
    // The settings page asks for a relaunch to apply the restart-only changes.
    ipcMain.on("teams2-settings:restart", (event) => {
      if (fromWindow(event)) this.#restart();
    });
  }
}

module.exports = TeamsIISettings;
