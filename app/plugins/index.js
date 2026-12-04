"use strict";

const { Notification, app, clipboard, ClipboardItem, ipcMain, net, safeStorage, session } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { PluginManager } = require("./manager");
const { PluginService } = require("./service");
const { PanelHost } = require("./panelHost");
const { createClipboard } = require("./clipboard");
const { createTeamsBridge } = require("./teamsBridge");
const { serveFolder, SCHEME } = require("./ui/protocol");
const { registerPluginChannel, unregisterPluginChannel } = require("../security/ipcValidator");
const { readConfigFile, writeConfigFile, mergeChanges } = require("../settings/store");
const { setPath } = require("../settings/live");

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
 * @param {(id: string) => object} o.core - privileged pieces for built-in plugins (never handed to user plugins)
 */
function createPluginSystem({ config, configFile, getWindow, onChange, core }) {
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

  const registerHandler = ipcMain.handle.bind(ipcMain);
  const teams = createTeamsBridge({ getTeams, clipboard: createClipboard({ clipboard, ClipboardItem }) });

  const deps = {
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
    onMenuChange: onChange,
    notify: (title, body) => new Notification({ title, body }).show(),
    teams: { paste: ({ text }) => teams.paste({ text }), search: (text) => teams.search(text), focus: () => teams.focus() },
    core: (id) => core(id, { teams }),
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
        webPreferences: { preload: path.join(UI_DIR, "preload.js"), partition },
        setupPage: () => {
          if (!served) serveFolder(ses, id, root);
          served = true;
        },
        loadPage: (wc) => wc.loadURL(`${SCHEME}://${id}/${page}`),
        handle: handle ? { webPreferences: { preload: path.join(UI_DIR, "handlePreload.js") }, load: (wc) => wc.loadFile(path.join(UI_DIR, "handle.html")) } : false,
        handleEvent: "plugin-handle-state",
        shortcut,
        reservedShortcuts: () => [config.quickChat?.shortcut, config.recorder?.shortcut, config.servicenow?.panel?.shortcut, ...[].concat(config.globalShortcuts ?? [], config.shortcuts?.global ?? []).filter((v) => typeof v === "string")],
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

  // Where `--plugin list` reads from: the running instance mirrors the list here (the second launch exits at once).
  const statusFile = path.join(userData, "plugins-status.txt");
  const mirror = () => {
    try {
      fs.writeFileSync(statusFile, manager.list().map((p) => `${p.id}\t${p.version}\t${p.source}\t${p.state}${p.error ? ` (${p.error})` : ""}`).join("\n") + "\n");
    } catch (error) {
      console.debug("[Plugins] Could not write the status file:", error.message);
    }
  };

  return {
    manager,
    service,
    statusFile,
    /** Activate the enabled plugins, then inject renderer tools whenever the Teams page (re)loads. */
    async start() {
      await manager.start();
      mirror();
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
    shutdown: () => manager.shutdown(),
  };
}

module.exports = { createPluginSystem };
