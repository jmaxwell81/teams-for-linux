"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * Config fragments of the built-in plugins. A built-in plugin.json may name a `config` module that exports
 *   { order?: number,
 *     options?: { <topLevelKey>: <option definition as in app/config/options.js> },
 *     extend?: { <existingKey>: { default?: object, fields?: object } },   // add nested keys to a core option
 *     settings?: { sections?: [...], limits?: { "<path>": {...} }, livePaths?: ["<path>"] } }   // Teams II settings window
 * app/config/options.js and app/plugins/teams2-settings/schema.js merge them, so no core file names a feature's options.
 * Read straight from disk (no Electron, no manifest validation) because the config is parsed before the app is ready.
 */
let cache = null;

function fragments(dir = __dirname) {
  if (cache && dir === __dirname) return cache;
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, name, "plugin.json"), "utf8"));
      if (typeof manifest.config === "string" && /^[\w./-]+\.js$/.test(manifest.config) && !manifest.config.includes("..")) {
        found.push({ id: name, ...require(path.join(dir, name, manifest.config)) });
      }
    } catch {
      // not a plugin folder, or no config module
    }
  }
  found.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
  if (dir === __dirname) cache = found;
  return found;
}

const merge = (into, from) => {
  for (const [k, v] of Object.entries(from ?? {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && into[k] && typeof into[k] === "object") merge(into[k], v);
    else into[k] = v;
  }
  return into;
};

// The plugin host's own option: plugins.safeMode, plus freeform per-plugin keys under plugins.<id>.*.
const HOST_OPTIONS = {
  plugins: {
    default: { safeMode: false },
    describe: "Plugins (see the Plugins page in the docs). Per-plugin settings live under plugins.<id>.* and are managed in Teams II settings > Plugins; do not edit plugins.<id>.granted by hand.",
    type: "object",
    freeform: true,
    fields: {
      safeMode: { type: "boolean", describe: "Start without any user-installed plugin (a recovery switch). Built-in plugins still follow their own settings." },
    },
    applyMode: "restart",
  },
};

/** The core option definitions plus the host's own and every built-in plugin's options and extensions. */
function extendOptions(core, frags = fragments()) {
  Object.assign(core, HOST_OPTIONS);
  for (const f of frags) {
    Object.assign(core, f.options);
    for (const [key, ext] of Object.entries(f.extend ?? {})) {
      const def = core[key];
      if (!def) continue;
      merge((def.default ??= {}), ext.default);
      Object.assign((def.fields ??= {}), ext.fields);
    }
  }
  return core;
}

/** { sections, limits, livePaths } of all fragments, in plugin order. */
function settingsParts(frags = fragments()) {
  return {
    sections: frags.flatMap((f) => f.settings?.sections ?? []),
    limits: Object.assign({}, ...frags.map((f) => f.settings?.limits)),
    livePaths: frags.flatMap((f) => f.settings?.livePaths ?? []),
  };
}

module.exports = { fragments, extendOptions, settingsParts };
