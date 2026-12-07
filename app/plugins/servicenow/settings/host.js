"use strict";

// Main-side half of the servicenow settings widgets (plugin.json settingsHost): the data the widgets start from and
// the handlers behind their buttons. The settings window calls them through one channel,
// plugin:teams2-settings:local-widget-call, and only from a page of its own.
const fs = require("node:fs");
const { monitorToChanges, exportMonitorConfig, mergeFilters } = require("../config");
const { probeInstance } = require("../probe");
const { getAuthService } = require("../authFactory");
const { migrateImportFile, pendingSkipped } = require("./migrate");

/** Runs before the settings file is read, so a Ticket Monitor file named in the config is copied in first. */
function beforeLoad({ configFile, config }) {
  migrateImportFile(configFile, config.servicenow);
}

/** The queues of a Ticket Monitor import that could not be turned into filters yet. */
function load({ file, values }) {
  return { skippedQueues: pendingSkipped(file.servicenow, values["servicenow.filters"]) };
}

// env: { window, dialog, net, readConfig(), validate(values), defaultOf(path) } from teams2-settings/widgets.js
const saved = (env) => env.readConfig().servicenow ?? {};
// Replies carry yes/no and messages only, never a password, secret or token; sign-in and test use the saved
// values (not the unsaved form).
const withStatus = (env, result) => ({ ...result, status: getAuthService().status(saved(env)) });

const handlers = {
  // Import: pick a Ticket Monitor config file; answers with proposed changes, nothing is saved here.
  "import-monitor": async (env, opts) => {
    const picked = await env.dialog.showOpenDialog(env.window, {
      title: "Import Ticket Monitor config",
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true };
    try {
      const file = picked.filePaths[0];
      if (fs.statSync(file).size > 5 * 1024 * 1024) throw new Error("the file is larger than 5 MB");
      const parsed = monitorToChanges(JSON.parse(fs.readFileSync(file, "utf8")), saved(env).instance);
      // Merge by name here, so the form gets the final list; existing filters win unless the user asked to overwrite.
      const merged = mergeFilters(Array.isArray(opts?.current) ? opts.current : [], parsed.filters, opts?.overwrite === true);
      return { ok: true, ...parsed, ...merged };
    } catch (error) {
      return { ok: false, message: `Could not read that file (${error.message}).` };
    }
  },
  // Export: write the form's current ServiceNow values in the Ticket Monitor's file format.
  "export-monitor": async (env, values) => {
    const { errors, clean } = env.validate(values ?? {});
    if (Object.keys(errors).length > 0) return { ok: false, message: "Fix the highlighted ServiceNow values first.", errors };
    const picked = await env.dialog.showSaveDialog(env.window, {
      title: "Export Ticket Monitor config",
      defaultPath: "servicenow-ticket-monitor-config.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    try {
      const get = (p) => clean[p] ?? env.defaultOf(p);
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
  },
  // Test connection: one unauthenticated GET to the instance (a 401 means it is reachable).
  "test-instance": (env, input) => probeInstance(String(input ?? ""), (url, init) => env.net.fetch(url, init)),
  // What is stored (booleans), whether the keyring works, and the redirect URI to register.
  "auth-status": (env) => ({ ok: true, ...getAuthService().status(saved(env)) }),
  // Store the basic password or the OAuth client secret, encrypted. The value is never echoed back.
  "secret-set": (env, req) => withStatus(env, getAuthService().setSecret(req?.name, req?.value)),
  "secret-clear": (env, name) => withStatus(env, getAuthService().clearSecret(name)),
  // OAuth sign-in in a dedicated window; sign-out forgets the tokens.
  "oauth-signin": async (env) => withStatus(env, await getAuthService().signIn(saved(env))),
  "oauth-signout": (env) => withStatus(env, getAuthService().signOut()),
  // One authenticated GET with the saved sign-in settings.
  "test-auth": (env) => getAuthService().test(saved(env)),
};

module.exports = { beforeLoad, load, handlers };
