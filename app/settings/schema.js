// Settings schema for the Teams II window, derived from app/config/options.js
// so the form's types, choices, defaults and help text cannot drift from the
// real option definitions. Pure data module (no Electron), unit tested.
//
// options.js does not carry numeric ranges, the grouping or the widget a field
// wants, so those live in SECTIONS and LIMITS below. Everything else (type,
// choices, describe, default) is read from options.js.
const options = require("../config/options");

const DAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];
const REMINDER_EVENTS = ["meetingStarted", "meetingReminder", "incomingCall", "mention"];

// Options whose change is picked up by the running app without a relaunch: the
// module reads its config object on every use, or settings/live.js re-arms it.
// Everything else is "restart", like the applyMode in options.js.
const LIVE_PATHS = new Set([
  "recorder.enabled",
  "recorder.saveDir",
  "recorder.screenshots",
  "recorder.screenshotIntervalSec",
  "recorder.audio",
  "recorder.autoStartOnMeeting",
  "recorder.weekStart",
  "recorder.chatSaveButton", "recorder.chatSaveMenu",
  "recorder.transcribe.endpoint",
  "recorder.transcribe.model",
  "recorder.summary.provider",
  "recorder.summary.endpoint",
  "recorder.summary.model",
  "recorder.livePanel.enabled",
  "recorder.livePanel.autoShow",
  "recorder.livePanel.handle",
  "recorder.captureMeetingChat",
  "keepAlive.enabled",
  "keepAlive.nudgeIntervalSec",
  "reminders.enabled",
  "reminders.urgency",
  "reminders.sound",
  "servicenow.enabled",
  "servicenow.panel.handle",
  "servicenow.panel.openOnHover",
]);

// Extra per-field facts: range, widget, label, a note shown under the help.
const LIMITS = {
  "recorder.screenshotIntervalSec": { min: 1, max: 3600, integer: true },
  "recorder.weekStart": {
    widget: "select",
    choices: [0, 1, 2, 3, 4, 5, 6],
    choiceLabels: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  },
  "recorder.endGraceSec": { min: 0, max: 3600, integer: true },
  "recorder.enabled": {
    note: "Turning it on applies at once, but captions are only captured once the Teams page has reloaded (Ctrl+R).",
  },
  "recorder.saveDir": { widget: "path" },
  "recorder.chatSaveButton": { label: "Save chat button" },
  "recorder.chatSaveMenu": { label: "Save chat in right-click menu" },
  "recorder.recentRecordings": { label: "Recordings shown in the list", min: 1, max: 500, integer: true },
  "recorder.livePanel.enabled": { label: "Live transcript panel" },
  "recorder.livePanel.autoShow": { label: "Open the panel when recording starts" },
  "recorder.livePanel.handle": { label: "Edge handle" },
  "recorder.livePanel.shortcut": { widget: "shortcut", allowEmpty: true, label: "Shortcut", note: "Default Ctrl+Alt+T, restart to apply. Empty turns it off." },
  "recorder.transcribe.endpoint": { widget: "url", allowEmpty: true },
  "recorder.summary.endpoint": { widget: "url", allowEmpty: true },
  "keepAlive.nudgeIntervalSec": { min: 5, max: 3600, integer: true },
  "keepAlive.schedule.days": { widget: "days", choices: DAYS },
  "keepAlive.schedule.startHour": { min: 0, max: 23, integer: true },
  "keepAlive.schedule.endHour": { min: 0, max: 24, integer: true },
  "reminders.events": { widget: "multi", choices: REMINDER_EVENTS },
  "reminders.repeatEverySec": { min: 1, max: 3600, integer: true },
  "reminders.maxRepeats": { min: 0, max: 100, integer: true },
  "servicenow.instance": { widget: "instance", allowEmpty: true, note: "An https:// address, or a bare name ending in .service-now.com. Saved as https://host." },
  "servicenow.additionalFields": { widget: "tags", label: "Extra fields (all tables)" },
  "servicenow.tableFields": { widget: "tablefields", label: "Extra fields per table" },
  "servicenow.colors.red": { widget: "color", allowEmpty: true, label: "Red colour" },
  "servicenow.colors.yellow": { widget: "color", allowEmpty: true, label: "Yellow colour" },
  "servicenow.colors.green": { widget: "color", allowEmpty: true, label: "Green colour" },
  "servicenow.debug": { label: "Debug logging" },
  "servicenow.importFile": { widget: "path" },
  "servicenow.pollSec": { min: 30, max: 86400, integer: true, label: "Refresh interval (seconds)" },
  "servicenow.maxTickets": { min: 1, max: 100, integer: true },
  "servicenow.thresholds.warn": { min: 0, max: 100000, integer: true, label: "Yellow at (tickets)" },
  "servicenow.thresholds.critical": { min: 0, max: 100000, integer: true, label: "Red at (tickets)" },
  "servicenow.filters": { widget: "filters" },
  "servicenow.panel.shortcut": { widget: "shortcut", allowEmpty: true, note: "Default Ctrl+Alt+S, restart to apply. Empty turns it off. Left alone when another Teams II shortcut or another application uses it." },
  "servicenow.auth.mode": { widget: "select", label: "Sign-in method", choiceLabels: ["Browser sign-in (SSO, MFA)", "Basic (username and password)", "OAuth 2.0 (SSO, MFA)"] },
  "servicenow.auth.username": { widget: "text", allowEmpty: true, noColon: true, label: "Username (basic)" },
  "servicenow.auth.oauth.clientId": { widget: "text", allowEmpty: true, label: "Client ID (OAuth)" },
  "servicenow.auth.oauth.scope": { widget: "text", allowEmpty: true, label: "Scope (OAuth)" },
  "servicenow.panel.handle": { label: "Edge handle" },
  "servicenow.panel.openOnHover": { label: "Open the panel on hover" },
  "media.microphone.preferredDevicePattern": { widget: "regex" },
  "platform.chromeUserAgent": { widget: "text", allowEmpty: false, label: "User agent" },
  "platform.emulateWindowsChromium": { label: "Report a Windows platform to the page" },
};

const SECTIONS = [
  {
    id: "recorder",
    title: "Plugin: Meeting recorder",
    toggle: "recorder.enabled",
    groups: [
      { title: "Recording", fields: ["recorder.saveDir", "recorder.autoStartOnMeeting", "recorder.captureMeetingChat", "recorder.endGraceSec", "recorder.weekStart", "recorder.chatSaveButton", "recorder.chatSaveMenu", "recorder.recentRecordings"] },
      { title: "Screenshots and audio", fields: ["recorder.screenshots", "recorder.screenshotIntervalSec", "recorder.audio"] },
      { title: "Live transcript panel", fields: ["recorder.livePanel.enabled", "recorder.livePanel.autoShow", "recorder.livePanel.shortcut", "recorder.livePanel.handle"] },
      { title: "Speech-to-text fallback", fields: ["recorder.transcribe.endpoint", "recorder.transcribe.model"] },
      { title: "Summary", fields: ["recorder.summary.enabled", "recorder.summary.provider", "recorder.summary.endpoint", "recorder.summary.model"] },
    ],
  },
  {
    id: "keepAlive",
    title: "Keep-alive",
    toggle: "keepAlive.enabled",
    groups: [
      { title: "Behaviour", fields: ["keepAlive.startOnLaunch", "keepAlive.nudgeIntervalSec"] },
      { title: "Working hours", fields: ["keepAlive.schedule.enabled", "keepAlive.schedule.days", "keepAlive.schedule.startHour", "keepAlive.schedule.endHour", "keepAlive.schedule.skipHolidays"] },
    ],
  },
  {
    id: "reminders",
    title: "Reminders",
    toggle: "reminders.enabled",
    groups: [
      { title: "What and how often", fields: ["reminders.events", "reminders.repeatEverySec", "reminders.maxRepeats"] },
      { title: "How they look", fields: ["reminders.urgency", "reminders.sound"] },
    ],
  },
  {
    id: "servicenow",
    title: "Plugin: ServiceNow",
    toggle: "servicenow.enabled",
    groups: [
      { title: "Connection", fields: ["servicenow.instance", "servicenow.importFile", "servicenow.pollSec", "servicenow.maxTickets"] },
      { title: "Sign-in", fields: ["servicenow.auth.mode", "servicenow.auth.username", "servicenow.auth.oauth.clientId", "servicenow.auth.oauth.scope"], extra: "auth" },
      { title: "Fields requested", fields: ["servicenow.additionalFields", "servicenow.tableFields"] },
      { title: "Tile colours", fields: ["servicenow.thresholds.warn", "servicenow.thresholds.critical", "servicenow.colors.green", "servicenow.colors.yellow", "servicenow.colors.red"] },
      { title: "Panel", fields: ["servicenow.panel.shortcut", "servicenow.panel.handle", "servicenow.panel.openOnHover", "servicenow.panel.reserveSpace", "servicenow.debug"] },
      { title: "Filters", fields: ["servicenow.filters"] },
    ],
  },
  {
    id: "platform",
    title: "Platform / user agent",
    preset: true,
    note: "Changes what Teams' web app is told about the client, so features can differ. It does not enable Windows-only native features.",
    groups: [{ title: "Custom values", fields: ["platform.chromeUserAgent", "platform.emulateWindowsChromium"] }],
  },
  {
    id: "microphone",
    title: "Microphone noise suppression",
    groups: [{ title: "Noise suppression", fields: ["media.microphone.noiseSuppression", "media.microphone.preferredDevicePattern"] }],
  },
];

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

module.exports = { pluginSections, SECTIONS, LIVE_PATHS, LIMITS, DAYS, REMINDER_EVENTS, buildSchema, describeField, fieldIndex, readPath };
