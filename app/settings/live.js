// Applies the settings that can change without a relaunch to the running app.
// The modules read their config object on every use (recorder, keep-alive,
// reminders), so writing the new leaf into that same object is the change; the
// modules' reconfigure() then re-arms whatever was set up at start.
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
 * @param {{recorder?: object, recorderLive?: object, keepAlive?: object, reminders?: object, serviceNow?: object, plugins?: object}} o.modules
 * @returns {{live: string[], restart: string[]}}
 */
function applyLive({ config, clean, written, modules = {}, index = fieldIndex() }) {
  // Plugin options can be live too (applyMode in their manifest), so ask the index, not only LIVE_PATHS.
  const result = classify(written, new Set(written.filter((p) => LIVE_PATHS.has(p) || index.get(p)?.apply === "live")));
  for (const p of result.live) {
    setPath(config, p, clean[p] === null ? index.get(p)?.default : clean[p]);
  }
  const touched = (root) => result.live.some((p) => p.startsWith(`${root}.`));
  for (const root of ["recorder", "keepAlive", "reminders"]) {
    if (touched(root)) modules[root]?.reconfigure?.();
  }
  if (touched("recorder")) modules.recorderLive?.reconfigure?.();
  if (touched("servicenow.panel")) modules.serviceNow?.reconfigure?.();
  if (touched("plugins")) modules.plugins?.onConfigChanged?.(result.live);
  return result;
}

module.exports = { applyLive, classify, setPath };
