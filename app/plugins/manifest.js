"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { PERMISSIONS, BUILTIN_ONLY } = require("./permissions");

const API_VERSION = 1;
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const OPTION_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,40}(?:\.[A-Za-z][A-Za-z0-9]{0,40}){0,2}$/;
const NAMESPACE_RE = /^[A-Za-z][A-Za-z0-9]{0,30}$/;
const RESERVED_KEYS = new Set(["enabled", "granted", "shortcut"]);
const OPTION_TYPES = new Set(["boolean", "number", "string"]);
// A settings widget entry names exactly one thing it draws: a field path, a widget name, a section id or a group "extra".
const WIDGET_TARGETS = { path: /^[A-Za-z][A-Za-z0-9]{0,40}(?:\.[A-Za-z][A-Za-z0-9]{0,40}){0,4}$/, widget: /^[a-z][a-z0-9-]{0,30}$/, section: /^[a-z][a-z0-9-]{0,40}$/, extra: /^[a-z][a-z0-9-]{0,30}$/ };
const WIDGETS = new Set(["toggle", "number", "select", "text", "url", "shortcut", "color"]);
const KNOWN_KEYS = new Set(["id", "name", "version", "apiVersion", "description", "author", "license", "main", "ui", "renderer", "permissions", "network", "networkPost", "options", "configNamespace", "config", "alwaysOn", "rendererTools", "settingsWidgets", "settingsHost", "$schema"]);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v, max) => typeof v === "string" && v.trim() !== "" && v.length <= max && !CONTROL.test(v);

/**
 * A relative path that stays inside `root`: POSIX separators only, no "..", not absolute,
 * a regular file (after resolving symlinks) that is still under root.
 * @returns {string|null} a problem, or null
 */
function checkEntryPath(root, rel, ext) {
  if (typeof rel !== "string" || rel === "" || rel.length > 200 || CONTROL.test(rel)) return "must be a relative path";
  if (rel.includes("\\") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return "must be a relative POSIX path";
  const parts = rel.split("/");
  if (parts.some((p) => p === ".." || p === "." || p === "")) return "must not contain .. or empty segments";
  if (!rel.endsWith(ext)) return `must end in ${ext}`;
  try {
    const real = fs.realpathSync(path.join(root, rel));
    const realRoot = fs.realpathSync(root);
    if (!real.startsWith(realRoot + path.sep)) return "resolves outside the plugin folder";
    if (!fs.statSync(real).isFile()) return "is not a file";
  } catch {
    return "does not exist";
  }
  return null;
}

function validateOptions(options, errors) {
  const clean = {};
  if (!isObject(options)) {
    errors.push("options must be an object");
    return clean;
  }
  const keys = Object.keys(options);
  if (keys.length > 50) errors.push("options: at most 50");
  for (const key of keys) {
    const o = options[key];
    const at = `options.${key}`;
    if (!OPTION_KEY_RE.test(key) || RESERVED_KEYS.has(key.split(".")[0])) {
      errors.push(`${at}: bad or reserved key`);
      continue;
    }
    if (!isObject(o) || !OPTION_TYPES.has(o.type)) {
      errors.push(`${at}: type must be boolean, number or string`);
      continue;
    }
    if (typeof o.default !== o.type) errors.push(`${at}: default must be a ${o.type}`);
    if (!text(o.describe, 300)) errors.push(`${at}: describe is required (up to 300 characters)`);
    if (o.choices !== undefined && !(Array.isArray(o.choices) && o.choices.length > 0 && o.choices.length <= 50 && o.choices.every((c) => typeof c === o.type))) errors.push(`${at}: choices must be a list of ${o.type}`);
    if (o.applyMode !== undefined && !["live", "restart"].includes(o.applyMode)) errors.push(`${at}: applyMode must be live or restart`);
    const ui = o.ui ?? {};
    if (!isObject(ui)) errors.push(`${at}: ui must be an object`);
    else {
      if (ui.widget !== undefined && !WIDGETS.has(ui.widget)) errors.push(`${at}: unknown widget`);
      for (const k of ["min", "max"]) if (ui[k] !== undefined && !Number.isFinite(ui[k])) errors.push(`${at}: ui.${k} must be a number`);
      for (const k of ["label", "note"]) if (ui[k] !== undefined && !text(ui[k], 200)) errors.push(`${at}: ui.${k} must be short text`);
    }
    clean[key] = { type: o.type, default: o.default, describe: o.describe, choices: o.choices, applyMode: o.applyMode ?? "restart", ui };
  }
  return clean;
}

/**
 * Validate a parsed plugin.json against its folder. Pure data checks plus file-existence checks;
 * nothing from the folder is ever required or executed here.
 * @param {unknown} raw parsed JSON
 * @param {{dir: string, builtin?: boolean}} o
 * @returns {{ok: true, manifest: object, warnings: string[]} | {ok: false, errors: string[]}}
 */
function validateManifest(raw, { dir, builtin = false }) {
  const errors = [];
  const warnings = [];
  if (!isObject(raw)) return { ok: false, errors: ["plugin.json must be a JSON object"] };

  if (!ID_RE.test(String(raw.id ?? ""))) errors.push("id must match ^[a-z][a-z0-9-]{1,31}$");
  if (!text(raw.name, 60)) errors.push("name is required (up to 60 characters)");
  if (!VERSION_RE.test(String(raw.version ?? ""))) errors.push("version must look like 1.2.3");
  if (raw.apiVersion !== API_VERSION) errors.push(`apiVersion ${JSON.stringify(raw.apiVersion)} is not supported (this app supports ${API_VERSION})`);
  if (!text(raw.description, 300)) errors.push("description is required (up to 300 characters)");
  if (!text(raw.author, 100)) errors.push("author is required");
  if (!text(raw.license, 60)) errors.push("license is required");
  for (const key of Object.keys(raw)) if (!KNOWN_KEYS.has(key)) warnings.push(`unknown key ${key.slice(0, 40)} ignored`);

  for (const [key, ext] of [["main", ".js"], ["renderer", ".js"], ["ui", ".html"]]) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const problem = checkEntryPath(dir, raw[key], ext);
    if (problem) errors.push(`${key}: ${problem}`);
  }

  const permissions = raw.permissions ?? [];
  if (!Array.isArray(permissions) || permissions.length > 20 || !permissions.every((p) => typeof p === "string" && Object.hasOwn(PERMISSIONS, p))) {
    errors.push(`permissions must be a list of: ${Object.keys(PERMISSIONS).join(", ")}`);
  }
  const perms = Array.isArray(permissions) ? [...new Set(permissions)] : [];
  if (!builtin) for (const p of perms) if (BUILTIN_ONLY.has(p)) errors.push(`permission ${p} is only available to built-in plugins`);
  if (perms.includes("ui.panel") && !raw.ui) errors.push("ui.panel needs a ui page");
  if (perms.includes("renderer.inject") && !raw.renderer) errors.push("renderer.inject needs a renderer entry");
  if (raw.renderer && !perms.includes("renderer.inject")) errors.push("renderer needs the renderer.inject permission");

  const network = raw.network ?? [];
  const hostOk = (h) => typeof h === "string" && HOST_RE.test(h) && !/^\d+(\.\d+){3}$/.test(h);
  if (!Array.isArray(network) || network.length > 20 || !network.every(hostOk)) errors.push("network must be a list of exact hostnames (lowercase, no scheme, port or wildcard)");
  if (perms.includes("network") && Array.isArray(network) && network.length === 0) errors.push("the network permission needs at least one host in network");
  if (!perms.includes("network") && Array.isArray(network) && network.length > 0) errors.push("network hosts need the network permission");

  const post = raw.networkPost ?? [];
  if (!Array.isArray(post) || post.length > 10 || !post.every((p) => isObject(p) && hostOk(p.host) && text(p.reason, 200) && p.reason.trim().length >= 10)) {
    errors.push("networkPost must be a list of {host, reason} (reason 10 to 200 characters)");
  } else if (post.some((p) => !network.includes(p.host))) errors.push("networkPost hosts must also be listed in network");

  let configNamespace = null;
  if (raw.configNamespace !== undefined) {
    if (!builtin) errors.push("configNamespace is only allowed for built-in plugins");
    else if (typeof raw.configNamespace !== "string" || !NAMESPACE_RE.test(raw.configNamespace)) errors.push("configNamespace must be a single config key");
    else configNamespace = raw.configNamespace;
  }
  // Built-in only: a config fragment module (see builtinConfig.js), an always-on switch (no enabled toggle, for
  // plugins that are just a part of the app's config), and page-side tools that get a plugin-scoped ipc bridge.
  let config = null;
  let rendererTools = [];
  let alwaysOn = false;
  if (raw.config !== undefined || raw.alwaysOn !== undefined || raw.rendererTools !== undefined) {
    if (!builtin) errors.push("config, alwaysOn and rendererTools are only allowed for built-in plugins");
    else {
      if (raw.config !== undefined) {
        const problem = checkEntryPath(dir, raw.config, ".js");
        if (problem) errors.push(`config: ${problem}`);
        else config = raw.config;
      }
      if (raw.alwaysOn !== undefined) alwaysOn = raw.alwaysOn === true;
      if (raw.rendererTools !== undefined) {
        if (!Array.isArray(raw.rendererTools) || raw.rendererTools.length > 20) errors.push("rendererTools must be a list of up to 20 .js files");
        else for (const rel of raw.rendererTools) {
          const problem = checkEntryPath(dir, rel, ".js");
          if (problem) errors.push(`rendererTools ${String(rel).slice(0, 60)}: ${problem}`);
          else rendererTools.push(rel);
        }
      }
    }
  }
  // Built-in only: renderer scripts for the Teams II settings window, each declaring what it draws (see
  // teams2-settings/ui/registry.js), and an optional main-side module with their data and IPC handlers.
  let settingsWidgets = [];
  let settingsHost = null;
  if (raw.settingsWidgets !== undefined || raw.settingsHost !== undefined) {
    if (!builtin) errors.push("settingsWidgets and settingsHost are only allowed for built-in plugins");
    else {
      if (raw.settingsWidgets !== undefined) {
        if (!Array.isArray(raw.settingsWidgets) || raw.settingsWidgets.length > 30) errors.push("settingsWidgets must be a list of up to 30 entries");
        else for (const w of raw.settingsWidgets) {
          const kinds = isObject(w) ? Object.keys(WIDGET_TARGETS).filter((k) => w[k] !== undefined) : [];
          const problem = kinds.length !== 1 ? "needs exactly one of path, widget, section, extra" : !WIDGET_TARGETS[kinds[0]].test(String(w[kinds[0]])) ? `bad ${kinds[0]}` : checkEntryPath(dir, w.script, ".js");
          if (problem) errors.push(`settingsWidgets ${String(isObject(w) ? w.script : w).slice(0, 60)}: ${problem}`);
          else settingsWidgets.push({ kind: kinds[0], key: w[kinds[0]], script: w.script });
        }
      }
      if (raw.settingsHost !== undefined) {
        const problem = checkEntryPath(dir, raw.settingsHost, ".js");
        if (problem) errors.push(`settingsHost: ${problem}`);
        else settingsHost = raw.settingsHost;
      }
    }
  }
  let options = {};
  if (raw.options !== undefined) {
    if (configNamespace) errors.push("options are defined in options.js when configNamespace is used");
    else options = validateOptions(raw.options, errors);
  }

  if (errors.length > 0) return { ok: false, errors, id: ID_RE.test(String(raw.id ?? "")) ? raw.id : null };
  return {
    ok: true,
    warnings,
    manifest: {
      id: raw.id, name: raw.name, version: raw.version, apiVersion: raw.apiVersion, description: raw.description,
      author: raw.author, license: raw.license,
      main: raw.main ?? null, ui: raw.ui ?? null, renderer: raw.renderer ?? null,
      permissions: perms, network: [...network], networkPost: post.map((p) => ({ host: p.host, reason: p.reason })),
      options, configNamespace, config, alwaysOn, rendererTools, settingsWidgets, settingsHost,
    },
  };
}

/** Read and validate <dir>/plugin.json. Never throws. */
function readManifest(dir, opts = {}) {
  let raw;
  try {
    const file = path.join(dir, "plugin.json");
    if (fs.statSync(file).size > 64 * 1024) return { ok: false, errors: ["plugin.json is larger than 64 KB"] };
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { ok: false, errors: [error.code === "ENOENT" ? "plugin.json is missing" : "plugin.json is not valid JSON"] };
  }
  return validateManifest(raw, { dir, ...opts });
}

module.exports = { API_VERSION, ID_RE, validateManifest, readManifest, checkEntryPath };
