"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readManifest } = require("./manifest");
const { requiredTokens, missingTokens, describeTokens } = require("./permissions");
const { createContext } = require("./context");
const { readPath } = require("./teams2-settings/schema");
const { resolveMenuItems } = require("./menu");
const { flagValue } = require("../cliCommands");

const ACTIVATE_TIMEOUT_MS = 10000;

const withTimeout = (promise, ms, what) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s`)), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });

/**
 * Finds, validates and runs plugins. A plugin that fails validation is recorded and never loaded; a
 * plugin that throws while activating is marked "error" and cleaned up without touching the others.
 *
 * States: invalid | disabled | needs-approval | active | error
 */
class PluginManager {
  #o;
  #records = new Map();
  #order = [];

  /**
   * @param {object} o
   * @param {string} o.builtinDir - app/plugins
   * @param {string} o.userDir - <userData>/plugins
   * @param {() => object} o.getConfig - the live config object
   * @param {(changes: Record<string, unknown>) => void} o.persist - write dotted paths to config.json and the live config (null removes)
   * @param {object} o.deps - Electron-bound pieces for ctx: log, fetchImpl, safeStorage, dataDir, ipc, createPanel, notify, teams, onMenuChange, core
   * @param {(file: string) => any} [o.load] - require, replaceable in tests
   */
  constructor(o) {
    this.#o = { load: (file) => require(file), ...o };
  }

  get userDir() {
    return this.#o.userDir;
  }
  get builtinIds() {
    return new Set([...this.#records.values()].filter((r) => r.builtin).map((r) => r.id));
  }

  // ── discovery ─────────────────────────────────────────────────────────────

  discover() {
    const found = [];
    const scan = (root, builtin) => {
      let names;
      try {
        names = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
      } catch {
        return;
      }
      for (const name of names) {
        const dir = path.join(root, name);
        if (!fs.existsSync(path.join(dir, "plugin.json"))) continue;
        const result = readManifest(dir, { builtin });
        const id = result.ok ? result.manifest.id : result.id ?? name;
        found.push({ key: `${builtin ? "b" : "u"}:${name}`, id, folder: name, dir, builtin, result });
      }
    };
    scan(this.#o.builtinDir, true);
    scan(this.#o.userDir, false);

    // Keep live records for plugins that are still on disk unchanged; rebuild the rest.
    const next = new Map();
    const ids = new Set();
    for (const f of found) {
      const dup = ids.has(f.id);
      ids.add(f.id);
      const idMismatch = f.result.ok && f.result.manifest.id !== f.folder && !f.builtin;
      const errors = [...(f.result.ok ? [] : f.result.errors)];
      if (dup) errors.push(`id "${f.id}" is already used by another plugin`);
      if (idMismatch) errors.push(`folder name must equal the plugin id "${f.result.manifest.id}"`);
      const old = this.#records.get(f.id);
      const rec = old && old.dir === f.dir && !dup ? old : { id: f.id, dir: f.dir, builtin: f.builtin, panels: [], menu: [], contextMenu: [], cliFlags: [], state: "disabled", error: "", api: null };
      if (dup) {
        rec.id = `${f.id}#dup`;
      }
      rec.dir = f.dir;
      rec.builtin = f.builtin;
      rec.manifest = errors.length === 0 ? f.result.manifest : null;
      rec.warnings = f.result.ok ? f.result.warnings : [];
      rec.errors = errors;
      if (errors.length > 0 && rec.state !== "active") {
        rec.state = "invalid";
        rec.error = errors.join("; ");
      } else if (errors.length === 0 && rec.state === "invalid") {
        rec.state = "disabled";
        rec.error = "";
      }
      next.set(rec.id, rec);
    }
    this.#records = next;
    this.#order = [...next.values()].sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.id.localeCompare(b.id)).map((r) => r.id);
    return this.#order.map((id) => next.get(id));
  }

  // ── config ────────────────────────────────────────────────────────────────

  #ns(rec) {
    return rec.manifest?.configNamespace ?? `plugins.${rec.id}`;
  }
  isEnabled(rec) {
    if (rec.manifest?.alwaysOn === true) return true;
    return readPath(this.#o.getConfig(), `${this.#ns(rec)}.enabled`) === true;
  }
  granted(id) {
    const g = readPath(this.#o.getConfig(), `plugins.${id}.granted`);
    return Array.isArray(g) ? g.filter((x) => typeof x === "string") : [];
  }
  #needsApproval(rec) {
    return !rec.builtin && missingTokens(rec.manifest, this.granted(rec.id));
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  /** Activate every enabled plugin, one after another; a failure stays with that plugin. */
  async start() {
    this.discover();
    const safe = readPath(this.#o.getConfig(), "plugins.safeMode") === true;
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (!rec.manifest) continue;
      if (safe && !rec.builtin) {
        rec.state = "disabled";
        rec.error = "safe mode is on";
        continue;
      }
      if (this.isEnabled(rec)) await this.activate(id);
    }
  }

  async activate(id) {
    const rec = this.#records.get(id);
    if (!rec?.manifest) return false;
    if (rec.state === "active") return true;
    const missing = this.#needsApproval(rec);
    if (missing && missing.length > 0) {
      rec.state = "needs-approval";
      rec.error = `needs approval: ${missing.join(", ")}`;
      return false;
    }
    const log = this.#o.deps.log;
    const { ctx, dispose } = createContext(rec, { ...this.#o.deps, getConfig: this.#o.getConfig, granted: (pid) => this.granted(pid) });
    rec.dispose = dispose;
    rec.panels = [];
    rec.menu = [];
    rec.contextMenu = [];
    rec.cliFlags = [];
    try {
      let mod = {};
      if (rec.manifest.main) {
        const file = path.join(rec.dir, rec.manifest.main);
        delete require.cache[require.resolve(file)];
        mod = this.#o.load(file);
        rec.mod = mod;
        if (typeof mod.activate !== "function") throw new Error("main must export activate(ctx)");
        rec.api = (await withTimeout(Promise.resolve(mod.activate(ctx)), ACTIVATE_TIMEOUT_MS, "activate")) ?? null;
      } else if (rec.manifest.ui && rec.manifest.permissions.includes("ui.panel")) {
        // A UI-only plugin: a panel with its page and nothing else.
        const panel = ctx.ui.panel({ title: rec.manifest.name });
        if (rec.manifest.permissions.includes("ui.tray")) ctx.ui.menuItem({ label: rec.manifest.name, click: () => panel.toggle() });
        rec.api = null;
      }
      rec.state = "active";
      rec.error = "";
      log.info(`[plugin:${id}] activated`);
      return true;
    } catch (error) {
      rec.state = "error";
      rec.error = String(error?.message ?? error).slice(0, 300);
      log.error(`[plugin:${id}] activation failed: ${rec.error}`);
      this.#teardown(rec);
      return false;
    }
  }

  #teardown(rec) {
    try {
      rec.dispose?.();
    } catch (error) {
      this.#o.deps.log.warn(`[plugin:${rec.id}] cleanup failed: ${error.message}`);
    }
    rec.dispose = null;
    rec.api = null;
    rec.mod = null;
    rec.panels = [];
    rec.menu = [];
    rec.contextMenu = [];
    rec.cliFlags = [];
  }

  async deactivate(id) {
    const rec = this.#records.get(id);
    if (!rec || rec.state !== "active") return;
    try {
      await withTimeout(Promise.resolve(rec.mod?.deactivate?.()), 5000, "deactivate");
    } catch (error) {
      this.#o.deps.log.warn(`[plugin:${id}] deactivate failed: ${error.message}`);
    }
    this.#teardown(rec);
    rec.state = "disabled";
    this.#o.deps.onMenuChange?.();
  }

  /** Reverse activation order. */
  async shutdown() {
    for (const id of [...this.#order].reverse()) await this.deactivate(id);
  }

  // ── changes from the settings window and the CLI ──────────────────────────

  /** Turn a plugin on or off now. Enabling a plugin with ungranted permissions needs `grant: true` (a prompt answered yes). */
  async setEnabled(id, enabled, { grant = false } = {}) {
    const rec = this.#records.get(id);
    if (!rec?.manifest) return { ok: false, message: "unknown or invalid plugin" };
    const changes = {};
    if (enabled && !rec.builtin) {
      const missing = missingTokens(rec.manifest, this.granted(id));
      if (missing.length > 0) {
        if (!grant) return { ok: false, needsApproval: describeTokens(rec.manifest), message: "approve its permissions in Teams II settings first" };
        changes[`plugins.${id}.granted`] = requiredTokens(rec.manifest);
      }
    }
    changes[`${this.#ns(rec)}.enabled`] = enabled;
    this.#o.persist(changes);
    if (enabled) await this.activate(id);
    else await this.deactivate(id);
    this.#o.deps.onMenuChange?.();
    return { ok: true, state: rec.state, error: rec.error };
  }

  /** Called with the dotted paths that changed (settings save, live). */
  async onConfigChanged(paths) {
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (!rec?.manifest) continue;
      const ns = `${this.#ns(rec)}.`;
      const mine = paths.filter((p) => p.startsWith(ns));
      if (mine.length === 0) continue;
      const wantsOn = this.isEnabled(rec);
      if (mine.includes(`${ns}enabled`)) {
        if (wantsOn && rec.state !== "active") await this.activate(id);
        else if (!wantsOn && rec.state === "active") await this.deactivate(id);
      }
      for (const fn of [...(rec.listeners ?? [])]) {
        try {
          fn(mine.map((p) => p.slice(ns.length)));
        } catch (error) {
          this.#o.deps.log.warn(`[plugin:${id}] config listener failed: ${error.message}`);
        }
      }
    }
  }

  // ── what the rest of the app reads ────────────────────────────────────────

  get(id) {
    return this.#records.get(id) ?? null;
  }
  /** The value a plugin's activate() returned (used by the built-in ServiceNow plugin for the app menu). */
  api(id) {
    return this.#records.get(id)?.api ?? null;
  }
  menuItems() {
    return this.#order.flatMap((id) => this.#records.get(id)?.menu ?? []);
  }

  /**
   * What Plugins > <name> holds, as Electron templates evaluated now: [{ id, name, items }].
   * An active plugin shows its own entries; a built-in plugin also gets an Enabled switch and a settings entry
   * (and shows only those while it is off, so it can be switched back on). Other plugins with no entries are left out.
   */
  menuGroups() {
    const log = (m) => this.#o.deps.log.warn("[plugin menu]", m);
    const groups = [];
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (!rec?.manifest) continue;
      const active = rec.state === "active";
      if (!active && !rec.builtin) continue;
      const items = active ? resolveMenuItems(rec.menu, log) : [];
      // Read-only text rows (ctx.ui.text with "menu") come first, then a separator before the plugin's own entries.
      const rows = active ? (this.#o.deps.stateHub?.menuRows(id) ?? []) : [];
      if (rows.length > 0) items.unshift(...rows, ...(items.length > 0 ? [{ type: "separator" }] : []));
      if ((!rec.builtin || rec.manifest.alwaysOn) && items.length === 0) continue;
      if (rec.builtin && !rec.manifest.alwaysOn) {
        const name = rec.manifest.name;
        if (rec.state === "error") items.push({ label: `Failed to start: ${rec.error}`.slice(0, 80), enabled: false });
        if (items.length > 0) items.push({ type: "separator" });
        items.push({ label: "Enabled", type: "checkbox", checked: active, click: () => this.setEnabled(id, !active).catch((e) => log(e.message)) });
        items.push({ label: `${name} settings...`, click: () => this.#o.deps.openSettings?.(rec.manifest.configNamespace ?? "plugins") });
      }
      groups.push({ id, name: rec.manifest.name, items });
    }
    return groups;
  }

  /** Right-click entries of active plugins, as Electron templates evaluated now. */
  contextMenuItems() {
    const log = (m) => this.#o.deps.log.warn("[plugin context menu]", m);
    return this.#order.flatMap((id) => {
      const rec = this.#records.get(id);
      return rec?.state === "active" ? resolveMenuItems(rec.contextMenu, log) : [];
    });
  }

  /** Run the handlers of the command-line flags active plugins registered (ctx.cli.flag) for `argv`. */
  handleCli(argv) {
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (rec?.state !== "active") continue;
      for (const flag of [...rec.cliFlags]) {
        const value = flagValue(argv, flag.name);
        if (value === null) continue;
        try {
          Promise.resolve(flag.handler(value)).catch((e) => this.#o.deps.log.warn(`[plugin:${id}] --${flag.name} failed: ${e.message}`));
        } catch (error) {
          this.#o.deps.log.warn(`[plugin:${id}] --${flag.name} failed: ${error.message}`);
        }
      }
    }
  }

  /** Text for `--<flag> status`, by flag name, from active plugins that gave a status(). */
  cliStatus() {
    const out = {};
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (rec?.state !== "active") continue;
      for (const f of rec.cliFlags) if (f.status) {
        try {
          out[f.name] = String(f.status());
        } catch {
          // a status that throws is just absent
        }
      }
    }
    return out;
  }

  /** Page-side tools of active built-in plugins (manifest rendererTools): [{ id, file }] with absolute paths, for the page preload. */
  rendererTools() {
    const out = [];
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (rec?.state !== "active" || !rec.builtin) continue;
      for (const rel of rec.manifest.rendererTools ?? []) out.push({ id, file: path.join(rec.dir, rel) });
    }
    return out;
  }

  /** Settings-window widgets of valid built-in plugins (active or not: the form still shows their fields): [{ id, dir, widgets: [{kind, key, script}], host }]. */
  settingsWidgets() {
    const out = [];
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      const m = rec?.manifest;
      if (!rec?.builtin || !m || (m.settingsWidgets.length === 0 && !m.settingsHost)) continue;
      out.push({ id, dir: rec.dir, widgets: m.settingsWidgets, host: m.settingsHost });
    }
    return out;
  }

  /** Scripts of active plugins that hold renderer.inject, to run in the Teams page. */
  rendererScripts() {
    const out = [];
    for (const id of this.#order) {
      const rec = this.#records.get(id);
      if (rec?.state !== "active" || !rec.manifest.renderer) continue;
      if (!rec.builtin && !this.granted(id).includes("renderer.inject")) continue;
      try {
        out.push({ id, code: fs.readFileSync(path.join(rec.dir, rec.manifest.renderer), "utf8") });
      } catch (error) {
        this.#o.deps.log.warn(`[plugin:${id}] renderer entry unreadable: ${error.message}`);
      }
    }
    return out;
  }

  /** option definitions in the shape schema.js reads for the `plugins` root. Aliased plugins define theirs in options.js. */
  optionDefs() {
    const def = { default: {}, fields: {} };
    for (const rec of this.#records.values()) {
      if (!rec.manifest || rec.manifest.configNamespace) continue;
      const mine = (def.default[rec.id] = { enabled: false });
      def.fields[`${rec.id}.enabled`] = { type: "boolean", describe: "Enable this plugin." };
      const options = { ...rec.manifest.options };
      if (rec.manifest.permissions.includes("ui.panel")) options.shortcut = { type: "string", default: "", describe: "Global shortcut that toggles the panel (empty keeps the plugin's own default).", applyMode: "restart", ui: { widget: "shortcut" } };
      for (const [key, o] of Object.entries(options)) {
        mine[key] = o.default;
        def.fields[`${rec.id}.${key}`] = { type: o.type, describe: o.describe, choices: o.choices, applyMode: o.applyMode, ui: o.ui };
      }
    }
    return def;
  }

  /** Summaries for the Plugins tab. */
  list() {
    return this.#order.map((id) => {
      const rec = this.#records.get(id);
      const m = rec.manifest;
      const config = this.#o.getConfig();
      return {
        id: rec.id, builtin: rec.builtin, dir: rec.dir, state: rec.state, error: rec.error, errors: rec.errors,
        warnings: rec.warnings, enabled: m ? this.isEnabled(rec) : false,
        name: m?.name ?? rec.id, version: m?.version ?? "", description: m?.description ?? "", author: m?.author ?? "", license: m?.license ?? "",
        permissions: m ? describeTokens(m) : [],
        missing: m && !rec.builtin ? missingTokens(m, readPath(config, `plugins.${rec.id}.granted`)) : [],
        hasRenderer: Boolean(m?.renderer),
        alwaysOn: m?.alwaysOn === true,
        settingsPaths: m ? (m.configNamespace ? [] : Object.keys(this.optionDefs().fields).filter((k) => k.startsWith(`${rec.id}.`)).map((k) => `plugins.${k}`)) : [],
        sectionId: m?.alwaysOn ? m.id : m?.configNamespace ? m.configNamespace : null,
        source: rec.builtin ? "built-in" : "user",
      };
    });
  }
}

module.exports = { PluginManager, withTimeout };
