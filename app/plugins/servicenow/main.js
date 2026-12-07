"use strict";

const ServiceNowPanel = require("./controller");
const { getAuthService } = require("./authFactory");
const { migrateImportFile } = require("./settings/migrate");

/**
 * Entry of the built-in ServiceNow plugin. The panel keeps its own request guard (guard.js: https, the
 * configured instance only, GET plus the OAuth token POST) and its own encrypted credentials
 * (secrets.js), because it signs in with session cookies and OAuth, which ctx.http does not do.
 * What it takes from the plugin framework is the panel host (pin, width, handle, shortcut), the Teams
 * bridge, the config namespace, the menu entries and the lifecycle (ctx.core is the framework's built-in-only door).
 */
let panel = null;

exports.activate = (ctx) => {
  const core = ctx.core;
  const config = core.config().servicenow;
  // One-time: queues from a Ticket Monitor importFile move into servicenow.filters in config.json.
  if (config?.enabled) migrateImportFile(core.configFile, config);
  core.claimShortcuts(() => [config?.panel?.shortcut]);
  panel = new ServiceNowPanel({
    config,
    getWindow: core.getWindow,
    getTeams: core.getTeams,
    teams: core.teamsBridge,
    stateFile: core.stateFile("servicenow-panel.json"),
    onChange: core.onChange,
    onSummary: (entry) => ctx.ui.text("tickets", entry),
    openSettings: core.openSettings,
    authService: getAuthService(),
    reservedShortcuts: core.reservedShortcuts,
  });
  panel.initialize();
  ctx.ui.onTab((value) => panel?.setHandle(value));
  // Live settings (edge handle, open on hover, ...) re-arm the running panel.
  ctx.config.subscribe((paths) => {
    if (paths.some((p) => p.startsWith("panel."))) panel?.reconfigure();
  });
  ctx.ui.menuItem({ label: "Show panel", click: () => panel.show() });
  ctx.ui.menuItem({ label: "Panel visible", type: "checkbox", checked: () => panel.isVisible(), click: () => panel.toggle() });
  ctx.ui.menuItem({ label: "Pin panel", type: "checkbox", checked: () => panel.isPinned(), click: () => panel.setPinned(!panel.isPinned()) });
  return panel;
};

exports.deactivate = () => {
  panel?.dispose();
  panel = null;
};
