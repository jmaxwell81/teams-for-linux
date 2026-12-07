// One-time move of the queues from a Ticket Monitor file into servicenow.filters.
// config.json is the single source of truth for filters; servicenow.importFile
// stays only as the path the Import button opens. Pure Node, tested against a temp dir.
const fs = require("node:fs");
const { fieldIndex, readPath } = require("../../teams2-settings/schema");
const { validateChanges, mergeChanges, readConfigFile, writeConfigFile } = require("../../teams2-settings/store");
const { monitorToChanges } = require("../config");
const { setPath } = require("../../teams2-settings/live");

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** Reads a Ticket Monitor file; throws with a message fit to log. */
function readMonitorFile(file) {
  if (fs.statSync(file).size > MAX_IMPORT_BYTES) throw new Error("the file is larger than 5 MB");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * When importFile is set, filters is empty and no migration ran yet: copy the queues (and the monitor's
 * settings the config does not set itself) into config.json, mark it done, and mirror it into the running config.
 * Never throws.
 * @param {string} configFile
 * @param {object} [running] - config.servicenow of the running app, updated in place
 * @param {{info: Function, warn: Function}} [log]
 * @returns {{migrated: boolean, count?: number, skipped?: {name: string, reason: string}[]}}
 */
function migrateImportFile(configFile, running = null, log = console, index = fieldIndex()) {
  try {
    const data = readConfigFile(configFile);
    const sn = data.servicenow ?? {};
    if (typeof sn.importFile !== "string" || sn.importFile === "" || sn.importMigrated === true) return { migrated: false };
    if (Array.isArray(sn.filters) && sn.filters.length > 0) return { migrated: false };
    let monitor;
    try {
      monitor = readMonitorFile(sn.importFile);
    } catch (error) {
      log.warn(`[ServiceNow] Could not read the Ticket Monitor file to move its queues into config.json (${error.message}); will try again next start`);
      return { migrated: false };
    }
    const { changes, filters, skippedQueues } = monitorToChanges(monitor, sn.instance);
    const wanted = { "servicenow.filters": filters };
    for (const [p, v] of Object.entries(changes)) if (readPath(data, p) === undefined || readPath(data, p) === "") wanted[p] = v;
    const { errors, clean } = validateChanges(wanted, index);
    for (const p of Object.keys(errors)) log.warn(`[ServiceNow] Not migrated: ${p} ${errors[p]}`);
    clean["servicenow.importMigrated"] = true;
    writeConfigFile(configFile, mergeChanges(data, clean));
    if (running) for (const [p, v] of Object.entries(clean)) setPath({ servicenow: running }, p, v);
    log.info(`[ServiceNow] Moved ${filters.length} queues (${skippedQueues.length} not importable) from the Ticket Monitor file into servicenow.filters in config.json; the file is no longer read at runtime`);
    return { migrated: true, count: filters.length, skipped: skippedQueues };
  } catch (error) {
    log.warn(`[ServiceNow] Queue migration failed: ${error.message}`);
    return { migrated: false };
  }
}

/** Queues of the importFile that cannot become filters and are not yet fixed (a filter with that name exists). For display only. */
function pendingSkipped(sn, filters) {
  if (typeof sn?.importFile !== "string" || sn.importFile === "") return [];
  try {
    const have = new Set((filters ?? []).map((f) => String(f.name).trim().toLowerCase()));
    return monitorToChanges(readMonitorFile(sn.importFile), sn.instance).skippedQueues.filter((q) => !have.has(q.name.trim().toLowerCase()));
  } catch {
    return [];
  }
}

module.exports = { migrateImportFile, pendingSkipped, readMonitorFile };
