// Settings schema for the Teams II window, derived from app/config/options.js
// so the form's types, choices, defaults and help text cannot drift from the
// real option definitions. Pure data module (no Electron), unit tested.
//
// options.js does not carry numeric ranges, the grouping or the widget a field
// wants, so those live in SECTIONS and LIMITS below. Everything else (type,
// choices, describe, default) is read from options.js.
const options = require("../config/options");

// Live-apply paths, field limits/widgets and the form sections of the built-in plugins come from their config
// fragments (app/plugins/*/config.js); the window only knows how to render them.
const parts = require("../plugins/builtinConfig").settingsParts();
const LIVE_PATHS = new Set(parts.livePaths);
const LIMITS = parts.limits;
const SECTIONS = parts.sections;

function readPath(object, dotted) {
  let node = object;
  for (const part of dotted.split(".")) {
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

// "recorder.screenshotIntervalSec" -> "Screenshot interval sec"
function labelFor(key) {
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Describes one setting by its full dot path. The first segment is the
 * top-level option; the rest is the key inside options[root].fields.
 * Returns null when options.js does not know the path.
 */
function describeField(fullPath, optionDefs = options) {
  const [root, ...rest] = fullPath.split(".");
  const def = optionDefs[root];
  const leaf = rest.join(".");
  const fieldDef = def?.fields?.[leaf];
  if (!fieldDef) return null;
  // A plugin option carries its own limits in `ui`; core options use LIMITS.
  const extra = LIMITS[fullPath] ?? fieldDef.ui ?? {};
  const choices = extra.choices ?? fieldDef.choices;
  const widget =
    extra.widget ??
    (choices ? "select" : { boolean: "toggle", number: "number", array: "list" }[fieldDef.type] ?? "text");
  return {
    path: fullPath,
    label: extra.label ?? labelFor(rest.at(-1)),
    type: fieldDef.type,
    widget,
    choices,
    choiceLabels: extra.choiceLabels,
    describe: fieldDef.describe ?? "",
    note: extra.note,
    default: readPath(def.default, leaf),
    min: extra.min,
    max: extra.max,
    integer: extra.integer === true,
    noColon: extra.noColon === true,
    allowEmpty: extra.allowEmpty ?? fieldDef.type === "string",
    apply: LIVE_PATHS.has(fullPath) || fieldDef.applyMode === "live" ? "live" : "restart",
  };
}

/** The whole form model: sections, groups, fields. */
function buildSchema(optionDefs = options) {
  return SECTIONS.map((section) => ({
    id: section.id,
    title: section.title,
    preset: section.preset === true,
    note: section.note ?? null,
    toggle: section.toggle ? describeField(section.toggle, optionDefs) : null,
    groups: section.groups.map((group) => ({
      title: group.title,
      extra: group.extra ?? null,
      fields: group.fields.map((p) => describeField(p, optionDefs)).filter(Boolean),
    })),
  }));
}

/**
 * Settings sections for plugins: one per plugin that declares options, built from the plugin manager's
 * option definitions (`plugins.<id>.<key>`), so they get the same widgets, validation and apply modes.
 * @param {{default: object, fields: object}} pluginDefs - PluginManager.optionDefs()
 * @param {Map<string,string>} titles - id -> plugin name
 */
function pluginSections(pluginDefs, titles = new Map()) {
  const defs = { ...options, plugins: pluginDefs };
  return Object.keys(pluginDefs.default).map((id) => {
    const prefix = `plugins.${id}.`;
    const paths = Object.keys(pluginDefs.fields).filter((k) => k.startsWith(`${id}.`)).map((k) => `plugins.${k}`);
    return {
      id: `plugin-${id}`,
      title: titles.get(id) ?? id,
      preset: false,
      note: null,
      toggle: describeField(`${prefix}enabled`, defs),
      groups: [{ title: "Options", extra: null, fields: paths.filter((p) => p !== `${prefix}enabled`).map((p) => describeField(p, defs)).filter(Boolean) }],
    };
  });
}

/** Flat map path -> field, for validation and for the allow-list of writable keys. */
function fieldIndex(optionDefs = options) {
  const index = new Map();
  for (const section of buildSchema(optionDefs)) {
    if (section.toggle) index.set(section.toggle.path, section.toggle);
    for (const group of section.groups) for (const field of group.fields) index.set(field.path, field);
  }
  return index;
}

module.exports = { pluginSections, SECTIONS, LIVE_PATHS, LIMITS, buildSchema, describeField, fieldIndex, readPath };
