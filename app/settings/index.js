const { BrowserWindow, dialog, ipcMain, net, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { buildSchema, fieldIndex, pluginSections, readPath } = require("./schema");
const { saveChanges, readConfigFile, validateChanges } = require("./store");
const { monitorToChanges, exportMonitorConfig, mergeFilters } = require("../plugins/servicenow/config");
const { probeInstance } = require("../plugins/servicenow/probe");
const { migrateImportFile, pendingSkipped } = require("./migrate");
const { applyLive } = require("./live");
const { registerPluginsIpc } = require("./pluginsIpc");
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
  #authService;
  #restart;
  #onChange;
  #window = null;
  #plugins;
  #ipcRegistered = false;
  #section = null;

  /**
   * @param {object} o
   * @param {object} o.config - the running startup config (live options are written into it)
   * @param {string} o.configFile - absolute path of the user's config.json
   * @param {() => boolean} [o.isWatching] - true when saving relaunches the app (watchConfigFile)
   * @param {() => {recorder?: object, keepAlive?: object, reminders?: object}} o.getModules
   * @param {() => void} o.restart
   * @param {() => void} [o.onChange] - menu refresh
   * @param {import("../plugins/servicenow/authService").AuthService} [o.authService] - ServiceNow credentials (secrets never pass through here)
   * @param {object} [o.plugins] - the plugin system ({manager, service}); its options join the form
   */
  constructor({ config, configFile, isWatching = () => false, getModules, restart, onChange = () => {}, authService = null, plugins = null }) {
    this.#plugins = plugins;
    this.#authService = authService;
    this.#config = config;
    this.#configFile = configFile;
    this.#isWatching = isWatching;
    this.#getModules = getModules;
    this.#restart = restart;
    this.#onChange = onChange;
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
        modules: this.#getModules(),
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
    migrateImportFile(this.#configFile, this.#config.servicenow);
    const file = readConfigFile(this.#configFile);
    const values = {};
    const pendingRestart = [];
    for (const [p, field] of this.#idx()) {
      const saved = readPath(file, p);
      values[p] = saved === undefined ? (field.default ?? null) : saved;
      const running = readPath(this.#config, p) ?? field.default ?? null;
      if (field.apply === "restart" && JSON.stringify(values[p]) !== JSON.stringify(running)) pendingRestart.push(p);
    }
    const version = process.versions.chrome;
    const preset = detectPreset(
      { ua: values[UA_KEY], emulate: values[EMULATE_KEY], defaultUa: this.#idx().get(UA_KEY)?.default },
      version
    );
    return {
      schema: buildSchema(),
      pluginSections: this.#pluginSections(),
      plugins: this.#plugins?.manager.list() ?? [],
      presets: platformPresets(version),
      preset,
      values,
      pendingRestart,
      skippedQueues: pendingSkipped(file.servicenow, values["servicenow.filters"]),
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
      this.#window.webContents.send("teams2-settings:goto", this.#section);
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
    // Import: pick a Ticket Monitor config file; answers with proposed changes, nothing is saved here.
    ipcMain.handle("teams2-settings:import-monitor", async (event, opts) => {
      if (!fromWindow(event)) return { ok: false, message: "refused" };
      const picked = await dialog.showOpenDialog(this.#window, {
        title: "Import Ticket Monitor config",
        properties: ["openFile"],
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true };
      try {
        const file = picked.filePaths[0];
        if (fs.statSync(file).size > 5 * 1024 * 1024) throw new Error("the file is larger than 5 MB");
        const parsed = monitorToChanges(JSON.parse(fs.readFileSync(file, "utf8")), readConfigFile(this.#configFile).servicenow?.instance);
        // Merge by name here, so the form gets the final list; existing filters win unless the user asked to overwrite.
        const merged = mergeFilters(Array.isArray(opts?.current) ? opts.current : [], parsed.filters, opts?.overwrite === true);
        return { ok: true, ...parsed, ...merged };
      } catch (error) {
        return { ok: false, message: `Could not read that file (${error.message}).` };
      }
    });
    // Export: write the form's current ServiceNow values in the Ticket Monitor's file format.
    ipcMain.handle("teams2-settings:export-monitor", async (event, values) => {
      if (!fromWindow(event)) return { ok: false, message: "refused" };
      const { errors, clean } = validateChanges(values ?? {}, this.#idx());
      if (Object.keys(errors).length > 0) return { ok: false, message: "Fix the highlighted ServiceNow values first.", errors };
      const picked = await dialog.showSaveDialog(this.#window, {
        title: "Export Ticket Monitor config",
        defaultPath: "servicenow-ticket-monitor-config.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
      try {
        const get = (p) => clean[p] ?? this.#idx().get(p)?.default;
        const data = exportMonitorConfig({
          instance: get("servicenow.instance"),
          pollSec: get("servicenow.pollSec"),
          additionalFields: get("servicenow.additionalFields"),
          tableFields: get("servicenow.tableFields"),
          colors: { red: get("servicenow.colors.red"), yellow: get("servicenow.colors.yellow"), green: get("servicenow.colors.green") },
          debug: get("servicenow.debug"),
          filters: get("servicenow.filters"),
        });
        fs.writeFileSync(picked.filePath, JSON.stringify(data, null, 2) + "\n");
        return { ok: true, message: `Exported ${data.queues.length} queues.` };
      } catch (error) {
        return { ok: false, message: `Could not write the file (${error.message}).` };
      }
    });
    // Test connection: one unauthenticated GET to the instance (a 401 means it is reachable).
    ipcMain.handle("teams2-settings:test-instance", (event, input) => (fromWindow(event) ? probeInstance(String(input ?? ""), (url, init) => net.fetch(url, init)) : { ok: false, message: "refused" }));
    // ServiceNow credentials. Replies carry yes/no and messages only, never a password, secret or token, and
    // the saved values (not the unsaved form) are what sign-in and test use.
    const saved = () => readConfigFile(this.#configFile).servicenow ?? {};
    const guard = (event, fn) => (fromWindow(event) && this.#authService ? fn() : { ok: false, message: "refused" });
    // What is stored (booleans), whether the keyring works, and the redirect URI to register.
    ipcMain.handle("teams2-settings:auth-status", (event) => guard(event, () => ({ ok: true, ...this.#authService.status(saved()) })));
    // Store the basic password or the OAuth client secret, encrypted. The value is never echoed back.
    ipcMain.handle("teams2-settings:secret-set", (event, req) => guard(event, () => ({ ...this.#authService.setSecret(req?.name, req?.value), status: this.#authService.status(saved()) })));
    // Delete a stored secret.
    ipcMain.handle("teams2-settings:secret-clear", (event, name) => guard(event, () => ({ ...this.#authService.clearSecret(name), status: this.#authService.status(saved()) })));
    // OAuth sign-in in a dedicated window.
    ipcMain.handle("teams2-settings:oauth-signin", async (event) => (guard(event, () => true) === true ? { ...(await this.#authService.signIn(saved())), status: this.#authService.status(saved()) } : { ok: false, message: "refused" }));
    // Forget the OAuth tokens.
    ipcMain.handle("teams2-settings:oauth-signout", (event) => guard(event, () => ({ ...this.#authService.signOut(), status: this.#authService.status(saved()) })));
    // One authenticated GET with the saved sign-in settings.
    ipcMain.handle("teams2-settings:test-auth", async (event) => (guard(event, () => true) === true ? this.#authService.test(saved()) : { ok: false, message: "refused" }));
    registerPluginsIpc({ ipcMain, dialog, shell, service: this.#plugins?.service, fromWindow, getWindow: () => this.#window, afterChange: () => { this.#plugins?.mirror(); this.#onChange(); } });
    // The settings page asks for a relaunch to apply the restart-only changes.
    ipcMain.on("teams2-settings:restart", (event) => {
      if (fromWindow(event)) this.#restart();
    });
  }
}

module.exports = TeamsIISettings;
