"use strict";

const ServiceNowPanel = require("./controller");
const { migrateImportFile } = require("../../settings/migrate");

/**
 * Entry of the built-in ServiceNow plugin. The panel keeps its own request guard (guard.js: https, the
 * configured instance only, GET plus the OAuth token POST) and its own encrypted credentials
 * (secrets.js), because it signs in with session cookies and OAuth, which ctx.http does not do.
 * What it takes from the plugin framework is the panel host (pin, width, handle, shortcut), the Teams
 * bridge, the config namespace, the menu entries and the lifecycle.
 */
let panel = null;

exports.activate = (ctx) => {
  const core = ctx.core;
  const config = core.config();
  // One-time: queues from a Ticket Monitor importFile move into servicenow.filters in config.json.
  if (config?.enabled) migrateImportFile(core.configFile, config);
  panel = new ServiceNowPanel({
    config,
    getWindow: core.getWindow,
    getTeams: core.getTeams,
    teams: core.teamsBridge,
    stateFile: core.stateFile,
    onChange: core.onChange,
    openSettings: core.openSettings,
    authService: core.authService,
    reservedShortcuts: core.reservedShortcuts,
  });
  panel.initialize();
  core.setServiceNow(panel);
  return panel;
};

exports.deactivate = () => {
  panel?.dispose();
  panel = null;
};
