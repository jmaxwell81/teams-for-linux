// Validate, merge and write Teams II settings into the user's config.json.
// Pure Node (no Electron) so it can be tested against a temp directory.
//
// Only paths in the schema (schema.js) can be written, which is also what keeps
// secrets out: nothing in that list is a credential. Only the changed keys are
// touched; every other key in the file is kept as it was.
const fs = require("node:fs");
const path = require("node:path");
const { fieldIndex, readPath } = require("./schema");
const { parseInstanceInput, filterTarget, LINK_TYPES } = require("../servicenow/config");
const { validateRegion } = require("../recorder/snap/geometry");

const MAX_FILTERS = 50;
const FIELD_NAME = /^[\w.]{1,80}$/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const FILTER_TABLE = /^[a-z][a-z0-9_]{0,79}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function checkUrl(value, protocols) {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function validateFilters(value) {
  if (!Array.isArray(value)) return "must be a list";
  if (value.length > MAX_FILTERS) return `at most ${MAX_FILTERS} filters`;
  const names = new Set();
  for (const [i, f] of value.entries()) {
    const n = i + 1;
    if (!isPlainObject(f)) return `filter ${n} must be an object`;
    if (typeof f.name !== "string" || f.name.trim() === "" || f.name.length > 80 || CONTROL_CHARS.test(f.name)) {
      return `filter ${n} needs a name of up to 80 characters`;
    }
    const key = f.name.trim().toLowerCase();
    if (names.has(key)) return `filter ${n}: the name "${f.name.trim()}" is used twice`;
    names.add(key);
    if (f.id !== undefined && (typeof f.id !== "string" || f.id.length > 80 || CONTROL_CHARS.test(f.id))) return `filter ${n}: id must be short text`;
    if (f.link_type !== undefined && !LINK_TYPES.includes(f.link_type)) return `filter ${n}: link type must be ${LINK_TYPES.join(" or ")}`;
    for (const key of ["url", "jsonUri"]) {
      if (f[key] !== undefined && (typeof f[key] !== "string" || f[key].length > 4000 || CONTROL_CHARS.test(f[key]) || !checkUrl(f[key], ["https:"]))) return `filter ${n}: ${key} must be an https:// address`;
    }
    if (f.table !== undefined && (typeof f.table !== "string" || !FILTER_TABLE.test(f.table))) return `filter ${n} needs a table such as incident (lowercase letters, digits, underscore)`;
    if (f.query !== undefined && (typeof f.query !== "string" || f.query.length > 2000 || CONTROL_CHARS.test(f.query))) return `filter ${n} needs a query of up to 2000 characters`;
    if (f.link_type !== "bookmark" && !filterTarget(f)) return `filter ${n} needs a table (and query), or a ServiceNow list address (jsonUri or url)`;
    if (f.enabled !== undefined && typeof f.enabled !== "boolean") return `filter ${n}: enabled must be on or off`;
    if (f.fields !== undefined && !(Array.isArray(f.fields) && f.fields.every((x) => typeof x === "string" && FIELD_NAME.test(x)))) return `filter ${n}: fields must be a list of field names`;
    if (f.groupBy !== undefined) {
      const g = f.groupBy;
      if (!(Array.isArray(g) && g.length <= 2 && g.every((x) => typeof x === "string" && FIELD_NAME.test(x)) && new Set(g).size === g.length)) return `filter ${n}: group by takes up to two different field names`;
    }
    if (f.thresholds !== undefined) {
      const t = f.thresholds;
      const bad = !isPlainObject(t) || Object.entries(t).some(([k, v]) => !["warn", "critical"].includes(k) || !Number.isFinite(v) || v < 0);
      if (bad || (t.warn !== undefined && t.critical !== undefined && t.warn > t.critical)) return `filter ${n}: thresholds need yellow and red counts, yellow not above red`;
    }
  }
  return null;
}

/**
 * @returns {string|null} an error message, or null when the value is acceptable.
 */
function validateValue(field, value) {
  switch (field.widget) {
    case "toggle":
      return typeof value === "boolean" ? null : "must be on or off";
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
      if (field.integer && !Number.isInteger(value)) return "must be a whole number";
      if (field.min !== undefined && value < field.min) return `must be at least ${field.min}`;
      if (field.max !== undefined && value > field.max) return `must be at most ${field.max}`;
      return null;
    }
    case "select":
      return field.choices.includes(value) ? null : `must be one of ${field.choices.join(", ")}`;
    case "multi":
      return Array.isArray(value) && value.every((v) => field.choices.includes(v)) ? null : `choose from ${field.choices.join(", ")}`;
    case "days": {
      const ok = Array.isArray(value) && value.length > 0 && value.every((d) => Number.isInteger(d) && d >= 1 && d <= 7);
      return ok ? null : "choose at least one day";
    }
    case "filters":
      return validateFilters(value);
    case "tags":
      return Array.isArray(value) && value.length <= 100 && value.every((x) => typeof x === "string" && FIELD_NAME.test(x)) ? null : "must be field names such as caller_id, separated by commas";
    case "tablefields": {
      if (!isPlainObject(value) || Object.keys(value).length > 50) return "must be a table with its field names";
      const ok = Object.entries(value).every(([t, v]) => FILTER_TABLE.test(t) && Array.isArray(v) && v.every((x) => typeof x === "string" && FIELD_NAME.test(x)));
      return ok ? null : "needs a table name (lowercase) and field names for each row";
    }
    case "region":
      return validateRegion(value) ? null : "must be { monitor, x, y, width, height } with x, y, width and height between 0 and 1 (choose it with the Choose region button)";
    case "color":
      return value === "" || (typeof value === "string" && HEX_COLOR.test(value)) ? null : "must be a colour like #ff0000";
    case "instance": {
      if (typeof value !== "string") return "must be text";
      return value.trim() === "" ? null : (parseInstanceInput(value).error ?? null);
    }
    case "regex":
    case "url":
    case "path":
    case "shortcut":
    case "text": {
      if (typeof value !== "string") return "must be text";
      if (value.length > 1024 || CONTROL_CHARS.test(value)) return "is too long or has control characters";
      if (value === "") return field.allowEmpty ? null : "must not be empty";
      if (field.noColon && value.includes(":")) return "must not contain a colon";
      if (field.widget === "url" && !checkUrl(value, ["http:", "https:"])) return "must be an http:// or https:// URL";
      if (field.widget === "regex") {
        try {
          new RegExp(value, "i");
        } catch {
          return "is not a valid regular expression";
        }
      }
      return null;
    }
    default:
      return "has no editor";
  }
}

// Canonical form: days sorted and unique, text trimmed, filter names trimmed.
function normalize(field, value) {
  if (field.widget === "region") return validateRegion(value);
  if (field.widget === "days") return [...new Set(value)].sort((a, b) => a - b);
  if (field.widget === "multi") return field.choices.filter((c) => value.includes(c));
  if (field.widget === "instance" && value.trim() !== "") return parseInstanceInput(value).instance;
  if (field.widget === "tags") return [...new Set(value)];
  if (typeof value === "string") return value.trim();
  if (field.widget === "filters") return value.map(({ groupBy, ...f }) => ({ ...f, ...(groupBy?.length ? { groupBy } : {}), name: f.name.trim(), ...(typeof f.query === "string" ? { query: f.query.trim() } : {}) }));
  return value;
}

/**
 * Check a { "recorder.audio": true, ... } map against the schema.
 * A null value means "remove the key, fall back to the default".
 * @returns {{ errors: Record<string,string>, clean: Record<string, unknown> }}
 */
function validateChanges(changes, index = fieldIndex()) {
  const errors = {};
  const clean = {};
  if (!isPlainObject(changes)) return { errors: { "": "changes must be an object" }, clean };
  for (const [p, raw] of Object.entries(changes)) {
    const field = index.get(p);
    if (!field) {
      errors[p] = "is not a setting you can change here";
      continue;
    }
    if (raw === null) {
      clean[p] = null;
      continue;
    }
    const problem = validateValue(field, raw);
    if (problem) {
      errors[p] = problem;
      continue;
    }
    const value = normalize(field, raw);
    // An empty optional text with no default means "unset": drop the key.
    clean[p] = value === "" && field.default === undefined ? null : value;
  }
  return { errors, clean };
}

/** Sets or removes dotted paths on a copy of the config file object. */
function mergeChanges(data, clean) {
  const result = structuredClone(data);
  for (const [dotted, value] of Object.entries(clean)) {
    const parts = dotted.split(".");
    const leaf = parts.pop();
    const trail = [];
    let node = result;
    for (const part of parts) {
      if (value === null && !isPlainObject(node[part])) {
        node = null;
        break;
      }
      if (node[part] === undefined) node[part] = {};
      if (!isPlainObject(node[part])) throw new Error(`config.json: "${part}" is not an object, fix it by hand first`);
      trail.push([node, part]);
      node = node[part];
    }
    if (node === null) continue;
    if (value === null) {
      delete node[leaf];
      // Drop parents that this removal emptied, so the file stays tidy.
      for (const [parent, key] of trail.reverse()) {
        if (Object.keys(parent[key]).length > 0) break;
        delete parent[key];
      }
    } else {
      node[leaf] = value;
    }
  }
  return result;
}

/** Cross-field rules, checked on what the file would hold after the change. */
function validateCombined(data, index = fieldIndex()) {
  const errors = {};
  const eff = (p) => readPath(data, p) ?? index.get(p)?.default;
  const warn = eff("servicenow.thresholds.warn");
  const critical = eff("servicenow.thresholds.critical");
  if (typeof warn === "number" && typeof critical === "number" && warn > critical) {
    errors["servicenow.thresholds.warn"] = "must not be above the red threshold";
  }
  const start = eff("keepAlive.schedule.startHour");
  const end = eff("keepAlive.schedule.endHour");
  if (typeof start === "number" && typeof end === "number" && start >= end) {
    errors["keepAlive.schedule.endHour"] = "must be later than the start hour";
  }
  return errors;
}

/** Reads the user's config.json: {} when missing, an error when it is not a JSON object. */
function readConfigFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  if (text.trim() === "") return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("config.json is not valid JSON; fix or remove it before using the settings window");
  }
  if (!isPlainObject(data)) throw new Error("config.json must hold a JSON object");
  return data;
}

/** Atomic write that follows a symlinked config.json and keeps its mode. */
function writeConfigFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
  const temp = path.join(path.dirname(target), `.config-settings-${process.pid}-${Date.now()}.tmp`);
  const fd = fs.openSync(temp, "wx", mode);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(data, null, 2) + "\n");
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

/**
 * Validate and persist a change set.
 * @returns {{ok: false, errors: Record<string,string>} | {ok: true, written: string[], clean: object}}
 */
function saveChanges(file, changes, index = fieldIndex()) {
  const { errors, clean } = validateChanges(changes, index);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const before = readConfigFile(file);
  const after = mergeChanges(before, clean);
  const combined = validateCombined(after, index);
  if (Object.keys(combined).length > 0) return { ok: false, errors: combined };
  const written = Object.keys(clean).filter((p) => JSON.stringify(readPath(before, p)) !== JSON.stringify(readPath(after, p)));
  if (written.length > 0) writeConfigFile(file, after);
  return { ok: true, written, clean };
}

module.exports = { validateChanges, validateValue, validateCombined, mergeChanges, readConfigFile, writeConfigFile, saveChanges };
