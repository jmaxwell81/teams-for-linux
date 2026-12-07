// Applies the settings that can change without a relaunch to the running app.
// Plugins read their config object on every use, so writing the new leaf into
// that same object is the change; the plugin manager then tells each plugin
// which of its paths changed (ctx.config.subscribe) so it can re-arm.
const { LIVE_PATHS, fieldIndex } = require("./schema");

function setPath(object, dotted, value) {
  const parts = dotted.split(".");
  const leaf = parts.pop();
  let node = object;
  for (const part of parts) {
    if (node[part] === null || typeof node[part] !== "object") node[part] = {};
    node = node[part];
  }
  node[leaf] = value;
}

/** Splits written paths into those applied live and those waiting for a restart. */
function classify(written, live = LIVE_PATHS) {
  return {
    live: written.filter((p) => live.has(p)),
    restart: written.filter((p) => !live.has(p)),
  };
}

/**
 * @param {object} o
 * @param {object} o.config - the running startup config
 * @param {Record<string, unknown>} o.clean - validated changes (null = back to default)
 * @param {string[]} o.written - paths that actually changed on disk
 * @param {{plugins?: {onConfigChanged: (paths: string[]) => void}}} o.modules
 * @returns {{live: string[], restart: string[]}}
 */
function applyLive({ config, clean, written, modules = {}, index = fieldIndex() }) {
  // Plugin options can be live too (applyMode in their manifest), so ask the index, not only LIVE_PATHS.
  const result = classify(written, new Set(written.filter((p) => LIVE_PATHS.has(p) || index.get(p)?.apply === "live")));
  for (const p of result.live) {
    setPath(config, p, clean[p] === null ? index.get(p)?.default : clean[p]);
  }
  // Plugins (built-in ones keep their option paths, e.g. recorder.*) hear their own changed paths through ctx.config.subscribe.
  if (result.live.length > 0) modules.plugins?.onConfigChanged?.(result.live);
  return result;
}

module.exports = { applyLive, classify, setPath };
