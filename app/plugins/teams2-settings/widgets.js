"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");

/**
 * Main side of the settings-widget extension point. A built-in plugin's plugin.json may declare
 *   settingsWidgets: [{ path|widget|section|extra: "<what it draws>", script: "settings/x.js" }]   (renderer scripts)
 *   settingsHost: "settings/host.js"   (exports { beforeLoad?, load?, handlers? })
 * The scripts are loaded into the settings page (see ui/registry.js); the host supplies the plugin's start-up data
 * and the handlers behind its buttons. Handlers run only for a call from the settings window (index.js checks the
 * sender) and only by their own name, so the page cannot reach anything the host did not export.
 */

/** Only manifest-validated, plugin-folder-relative paths reach here; still, hold the line. */
function inside(dir, rel) {
  const full = path.resolve(dir, rel);
  return full.startsWith(path.resolve(dir) + path.sep) ? full : null;
}

/**
 * @param {Array<{id: string, dir: string, widgets: object[], host: string|null}>} entries manager.settingsWidgets()
 * @param {(file: string) => object} [load] module loader (tests inject one)
 */
function createWidgetHosts(entries, load = require) {
  const hosts = new Map(); // id -> module
  for (const e of entries) {
    const file = e.host ? inside(e.dir, e.host) : null;
    if (!file) continue;
    try {
      hosts.set(e.id, load(file));
    } catch (error) {
      console.error(`[Settings] settings host of ${e.id} failed to load:`, error.message);
    }
  }
  return {
    /** The scripts for the page: one item per script file with everything it declared, in plugin order. */
    scripts() {
      const out = [];
      for (const e of entries) {
        const byFile = new Map();
        for (const w of e.widgets) {
          const full = inside(e.dir, w.script);
          if (!full) continue;
          const src = pathToFileURL(full).href;
          if (!byFile.has(src)) byFile.set(src, { id: e.id, src, entries: [] });
          byFile.get(src).entries.push({ kind: w.kind, key: w.key });
        }
        out.push(...byFile.values());
      }
      return out;
    },
    beforeLoad(env) {
      for (const [id, host] of hosts) {
        try {
          host.beforeLoad?.(env);
        } catch (error) {
          console.error(`[Settings] ${id} beforeLoad failed:`, error.message);
        }
      }
    },
    /** { <pluginId>: data } for the widgets' starting state. */
    data(env) {
      const out = {};
      for (const [id, host] of hosts) {
        try {
          if (host.load) out[id] = host.load(env);
        } catch (error) {
          console.error(`[Settings] ${id} load failed:`, error.message);
        }
      }
      return out;
    },
    /** Run handler `name` of plugin `id`. Unknown ids and names answer { ok: false } instead of throwing. */
    async call(id, name, payload, env) {
      const handlers = hosts.get(String(id))?.handlers;
      if (!handlers || typeof name !== "string" || !Object.hasOwn(handlers, name)) return { ok: false, message: "unknown settings call" };
      try {
        return await handlers[name](env, payload);
      } catch (error) {
        return { ok: false, message: error.message };
      }
    },
  };
}

module.exports = { createWidgetHosts };
