"use strict";

const TeamsIISettings = require("./index");

/**
 * Entry of the built-in Teams II settings plugin: the settings window (local page, context isolated, sandboxed) and
 * its menu entry. Sections come from the config fragments of the built-in plugins (builtinConfig.js) and from the
 * options of other plugins' manifests. Its api (show, save, toggle) is what the host's openSettings/saveSettings call.
 */
let settings = null;

exports.activate = (ctx) => {
  const core = ctx.core;
  settings = new TeamsIISettings({
    config: core.config(),
    configFile: core.configFile,
    isWatching: core.isWatching,
    plugins: core.pluginSystem(),
    restart: core.restart,
    onChange: core.onChange,
  });
  ctx.ui.menuItem({ label: "Teams II settings...", click: () => settings.show() });
  return { show: (section) => settings.show(section), save: (changes) => settings.save(changes), toggle: (dotted) => settings.toggle(dotted) };
};

exports.deactivate = () => {
  settings = null;
};
