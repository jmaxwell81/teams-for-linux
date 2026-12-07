"use strict";

const { Notification, app, clipboard, ClipboardItem, ipcMain, net, safeStorage, session } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { writeStatuses } = require("./cliStatus");
const { PluginManager } = require("./manager");
const { PluginService } = require("./service");
const { PanelHost } = require("./panelHost");
const { createClipboard } = require("./clipboard");
const { createTeamsBridge } = require("./teamsBridge");
const { serveFolder, SCHEME } = require("./ui/protocol");
const { registerPluginChannel, unregisterPluginChannel, setPluginActive } = require("../security/ipcValidator");
const { readConfigFile, writeConfigFile, mergeChanges } = require("./teams2-settings/store");
const { setPath } = require("./teams2-settings/live");
const { createStateHub } = require("./state");

const UI_DIR = path.join(__dirname, "ui");

/**
 * Create the plugin system: the manager, the install service, and the Electron-bound pieces `ctx` needs.
 * The `plugin` scheme must be registered before app ready (app/index.js); start() runs after the main window exists.
 *
 * @param {object} o
 * @param {object} o.config - the running config (live options are written into it)
 * @param {string} o.configFile
 * @param {() => Electron.BrowserWindow | null} o.getWindow
 * @param {() => void} o.onChange - menu refresh
 * @param {() => ({setStatusLine(key: string, text: string): void} | null)} [o.getTray]
 * @param {() => void} [o.restart] - relaunch the app
 * @param {() => boolean} [o.isWatching] - true when saving the config file relaunches the app (watchConfigFile)
 */
function createPluginSystem({ config, configFile, getWindow, getTray = () => null, onChange, restart = () => {}, isWatching = () => false }) {
  const userData = app.getPath("userData");
  const getTeams = () => getWindow()?.webContents ?? null;
  const panels = new Set();

  // Write dotted paths to config.json and into the running config. null removes the key.
  const persist = (changes) => {
    writeConfigFile(configFile, mergeChanges(readConfigFile(configFile), changes));
    for (const [p, v] of Object.entries(changes)) {
      if (v === null) {
        const parts = p.split(".");
        const leaf = parts.pop();
        let node = config;
        for (const part of parts) node = node?.[part];
        if (node && typeof node === "object") delete node[leaf];
      } else setPath(config, p, v);
    }
  };

  // Channel names given at run time: the ipcMain allow-list in app/index.js still decides whether they may be registered.
  const registerHandler = ipcMain.handle.bind(ipcMain);
  const addListener = ipcMain.on.bind(ipcMain);

  // Accelerators other features hold, so a panel's own shortcut never takes one. Built-in plugins add theirs with core.claimShortcuts.
  const claims = new Map();
  const reservedShortcuts = (exceptOwner = null) => [config.quickChat?.shortcut, ...[].concat(config.globalShortcuts ?? [], config.shortcuts?.global ?? []), ...[...claims].filter(([owner]) => owner !== exceptOwner).flatMap(([, get]) => get())].filter((v) => typeof v === "string" && v !== "");

  // The privileged pieces a built-in plugin that declares the "core" permission receives (never user plugins).
  const core = (id, { own }) => {
    const track = (fn) => own(fn);
    return {
      config: () => config,
      configFile,
      getWindow,
      getTeams,
      teamsBridge: teams,
      userData,
      stateFile: (name) => path.join(userData, name),
      onChange,
      openSettings,
      saveSettings,
      restart,
      isWatching,
      /** The plugin system itself ({manager, service}), for the settings plugin's Plugins tab. */
      pluginSystem: () => system,
      reservedShortcuts: () => reservedShortcuts(id),
      claimShortcuts(get) {
        claims.set(id, get);
        return track(() => claims.delete(id));
      },
      /** Another active plugin's api (what its activate() returned), or null. */
      api: (otherId) => manager.api(otherId),
      /** Main-process IPC under a fixed channel name (the channel must also be allow-listed in security/ipcValidator.js). */
      ipc: {
        on(channel, fn) {
          addListener(channel, fn);
          return track(() => ipcMain.removeListener(channel, fn));
        },
        handle(channel, fn) {
          registerHandler(channel, fn);
          return track(() => ipcMain.removeHandler(channel));
        },
      },
      /** Events the app emits (teams-notification, teams-call-connected, ...). */
      appEvents: {
        on(event, fn) {
          app.on(event, fn);
          return track(() => app.removeListener(event, fn));
        },
      },
    };
  };

  // The Teams II settings window is the built-in teams2-settings plugin; its api is what its activate() returned.
  const openSettings = (section) => manager.api("teams2-settings")?.show(section);
  const saveSettings = (changes) => manager.api("teams2-settings")?.save(changes) ?? { ok: false };

  const teams = createTeamsBridge({ getTeams, clipboard: createClipboard({ clipboard, ClipboardItem }) });

  const deps = {
    stateHub: createStateHub(),
    log: { debug: console.debug, info: console.info, warn: console.warn, error: console.error },
    fetchImpl: (url, init) => net.fetch(url, init),
    safeStorage,
    dataDir: userData,
    ipc: {
      // Plugin channels are named at run time (plugin:<id>:<name>), so the allowlist grows through
      // registerPluginChannel (which only accepts that shape) instead of a literal in ipcValidator.js.
      handle(channel, fn) {
        registerPluginChannel(channel);
        registerHandler(channel, fn);
      },
      remove(channel) {
        ipcMain.removeHandler(channel);
        unregisterPluginChannel(channel);
      },
    },
    pluginActive: setPluginActive,
    onMenuChange: () => {
      onChange();
      mirrorCli();
    },
    notify: (title, body) => new Notification({ title, body }).show(),
    teams: { paste: ({ text }) => teams.paste({ text }), search: (text) => teams.search(text), focus: () => teams.focus() },
    core,
    openSettings,
    setTrayStatus: (key, text) => getTray()?.setStatusLine(key, text),
    createPanel({ id, title, uiFile, shortcut, handle }) {
      const root = path.dirname(uiFile);
      const page = path.basename(uiFile);
      const partition = `plugin-${id}`; // not "persist:", so nothing it stores outlives the session
      const ses = session.fromPartition(partition);
      let served = false;
      const panel = new PanelHost({
        title,
        getWindow,
        getTeams,
        stateFile: path.join(userData, `plugin-panel-${id}.json`),
        onChange,
        openSettings: () => openSettings(manager.get(id)?.manifest?.configNamespace ?? id),
        webPreferences: { preload: path.join(UI_DIR, "preload.js"), partition },
        setupPage: () => {
          if (!served) serveFolder(ses, id, root);
          served = true;
        },
        loadPage: (wc) => wc.loadURL(`${SCHEME}://${id}/${page}`),
        handle: handle ? { webPreferences: { preload: path.join(UI_DIR, "handlePreload.js") }, load: (wc) => wc.loadFile(path.join(UI_DIR, "handle.html")) } : false,
        handleEvent: "plugin-handle-state",
        shortcut,
        reservedShortcuts: () => reservedShortcuts(id),
        onShortcutProblem: (reason) => console.warn(`[plugin:${id}] shortcut ${reason === "reserved" ? "is used by another Teams II feature" : "is not available"}`),
        getPanelConfig: () => ({ handle, reserveSpace: true }),
      });
      panels.add(panel);
      const dispose = panel.dispose.bind(panel);
      panel.dispose = () => {
        panels.delete(panel);
        dispose();
      };
      // The panel is shown, pinned and sized from its own page and handle; start() restores pin state and registers the shortcut.
      setImmediate(() => panel.start());
      return panel;
    },
  };

  const manager = new PluginManager({ builtinDir: __dirname, userDir: path.join(userData, "plugins"), getConfig: () => config, persist, deps });
  const service = new PluginService(manager, { stageRoot: path.join(userData, "plugins", ".staging"), fetchImpl: deps.fetchImpl, execFile, dataDir: userData, safeStorage, persist });

  // The panel controls and edge handle of plugin pages. The sender must be that panel's own page or handle.
  const owner = (sender, handle = false) => [...panels].find((p) => (handle ? p.ownsHandle(sender) : p.owns(sender)));
  // The page asks its panel to hide.
  ipcMain.handle("plugin-panel:hide", (event) => (owner(event.sender)?.hide(), true));
  // The page pins or unpins its panel.
  ipcMain.handle("plugin-panel:set-pinned", (event, pinned) => (owner(event.sender)?.setPinned(pinned === true), owner(event.sender)?.isPinned() === true));
  ipcMain.handle("plugin-panel:get-pinned", (event) => owner(event.sender)?.isPinned() === true);
  // The page reports a new width after a drag.
  ipcMain.handle("plugin-panel:set-width", (event, width) => owner(event.sender)?.setWidth(Number(width)) ?? false);
  // The edge handle is ready for its first label.
  ipcMain.handle("plugin-handle:ready", (event) => (owner(event.sender, true)?.pushHandle(), true));
  // The edge handle asks to open its panel.
  ipcMain.handle("plugin-handle:open", (event) => (owner(event.sender, true)?.show(), true));

  // The page-side tools of active plugins, for the Teams page's preload. Answered only to the Teams window itself.
  ipcMain.handle("plugin-renderer:tools", (event) => (getTeams() && event.sender === getTeams() ? manager.rendererTools() : []));

  // Where `--plugin list` reads from: the running instance mirrors the list here (the second launch exits at once).
  const statusFile = path.join(userData, "plugins-status.txt");
  const mirror = () => {
    try {
      fs.writeFileSync(statusFile, manager.list().map((p) => `${p.id}\t${p.version}\t${p.source}\t${p.state}${p.error ? ` (${p.error})` : ""}`).join("\n") + "\n");
    } catch (error) {
      console.debug("[Plugins] Could not write the status file:", error.message);
    }
  };

  let cliNames = new Set();
  function mirrorCli() {
    cliNames = writeStatuses(userData, manager.cliStatus(), cliNames);
  }

  const system = {
    manager,
    service,
    /** Run the command-line flags active plugins registered (ctx.cli.flag). */
    handleCli: (argv) => manager.handleCli(argv),
    statusFile,
    /** Activate the enabled plugins, then inject renderer tools whenever the Teams page (re)loads. */
    async start() {
      await manager.start();
      mirror();
      mirrorCli();
      const wc = getTeams();
      const inject = () => {
        for (const { id, code } of manager.rendererScripts()) wc.executeJavaScript(code).catch((e) => console.warn(`[plugin:${id}] renderer script failed: ${e.message}`));
      };
      if (wc) {
        wc.on("did-finish-load", inject);
        if (!wc.isLoading()) inject();
      }
    },
    async cli(command) {
      const message = await service.cli(command);
      console.info(`[CLI] plugin ${command.action}: ${message.split("\n")[0]}`);
      mirror();
      onChange();
      return message;
    },
    mirror,
    shutdown: async () => {
      await manager.shutdown();
      mirrorCli();
    },
  };
  return system;
}

module.exports = { createPluginSystem };
