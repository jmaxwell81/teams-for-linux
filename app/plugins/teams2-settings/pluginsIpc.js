"use strict";

// IPC for the Plugins tab of Teams II settings. Every handler runs only for the settings window
// (`fromWindow`), and the channels are app-page-only in app/security/ipcValidator.js.

const path = require("node:path");

/**
 * @param {object} o
 * @param {Electron.IpcMain} o.ipcMain
 * @param {Electron.Dialog} o.dialog
 * @param {Electron.Shell} o.shell
 * @param {import("../service").PluginService|undefined} o.service
 * @param {(event: object) => boolean} o.fromWindow
 * @param {() => Electron.BrowserWindow|null} o.getWindow
 * @param {() => void} o.afterChange - refresh menus and the mirrored status file
 */
function registerPluginsIpc({ ipcMain, dialog, shell, service, fromWindow, getWindow, afterChange }) {
  if (!service) return;
  const refused = { ok: false, message: "refused" };
  const guard = (event, fn) => (fromWindow(event) ? fn() : refused);

  // The Plugins tab asks for the installed and built-in plugins with their state.
  ipcMain.handle("plugin:teams2-settings:local-plugins-list", (event) => guard(event, () => ({ ok: true, plugins: service.manager.list() })));

  // Enable or disable a plugin. Enabling one whose permissions are not granted needs `grant: true`, which
  // the page sends only after showing the permissions and the user pressing Allow.
  ipcMain.handle("plugin:teams2-settings:local-plugins-set-enabled", (event, req) => guard(event, async () => {
    const result = await service.manager.setEnabled(String(req?.id ?? ""), req?.enabled === true, { grant: req?.grant === true });
    afterChange();
    return result;
  }));

  // Pick a folder, a .zip or type a URL, then validate and stage it. Nothing is installed or run yet; the reply
  // carries what the install prompt shows (permissions, checksum state, the trust statement).
  ipcMain.handle("plugin:teams2-settings:local-plugins-stage", (event, req) => guard(event, async () => {
    let source;
    if (req?.kind === "url") source = String(req.value ?? "").trim();
    else {
      const picked = await dialog.showOpenDialog(getWindow(), req?.kind === "zip"
        ? { title: "Install plugin from a .zip", properties: ["openFile"], filters: [{ name: "Plugin archive", extensions: ["zip"] }] }
        : { title: "Install plugin from a folder", properties: ["openDirectory"] });
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true };
      source = picked.filePaths[0];
    }
    return service.stage(source);
  }));

  // Install what was staged. `grant` and `enable` are true only after the user accepted the permissions.
  ipcMain.handle("plugin:teams2-settings:local-plugins-commit", (event, req) => guard(event, async () => {
    const result = await service.commit(String(req?.token ?? ""), { grant: req?.grant === true, enable: req?.enable === true });
    afterChange();
    return result;
  }));

  // Drop a staged install the user declined.
  ipcMain.handle("plugin:teams2-settings:local-plugins-cancel", (event, token) => guard(event, () => service.cancel(String(token ?? ""))));

  // Remove an installed plugin; `keepData` decides whether its data and secrets stay.
  ipcMain.handle("plugin:teams2-settings:local-plugins-remove", (event, req) => guard(event, async () => {
    const result = await service.remove(String(req?.id ?? ""), { keepData: req?.keepData !== false });
    afterChange();
    return result;
  }));

  // Show a plugin's folder in the file manager.
  ipcMain.handle("plugin:teams2-settings:local-plugins-reveal", (event, id) => guard(event, () => {
    const rec = service.manager.get(String(id ?? ""));
    if (!rec) return refused;
    shell.showItemInFolder(path.join(rec.dir, "plugin.json"));
    return { ok: true };
  }));
}

module.exports = { registerPluginsIpc };
