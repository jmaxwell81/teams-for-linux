"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { PermissionError } = require("./errors");
const { createHttp } = require("./http");
const { createSecrets } = require("./secrets");
const { readPath } = require("./teams2-settings/schema");
const { requiredTokens } = require("./permissions");
const { validateMenuItem } = require("./menu");
const { createStateHub, cleanText, cleanColor, validName, formatLine, resolveTargets } = require("./state");

const HANDLER_RE = /^[a-z][a-z0-9-]{0,40}$/;

/**
 * Build the `ctx` a plugin's main side receives. Every capability checks the plugin's grants at call
 * time (so a revoke applies at once), logs a denial, and throws PermissionError. Everything a plugin
 * registers through ctx is recorded in `disposers` and torn down when it is deactivated or fails.
 *
 * @param {object} rec - { id, builtin, dir, manifest }
 * @param {object} deps - provided by the manager (see manager.js); Electron-bound pieces come from here
 */
function createContext(rec, deps) {
  const { manifest, id } = rec;
  const disposers = [];
  const own = (fn) => {
    disposers.push(fn);
    return fn;
  };
  const prefix = `[plugin:${id}]`;
  const log = Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, (...args) => deps.log[level](prefix, ...args)]));
  // Built-in plugins are part of the app: granted whatever they declare.
  const granted = () => (rec.builtin ? requiredTokens(manifest) : deps.granted(id));
  const has = (token) => granted().includes(token);
  const deny = (call, token) => {
    const error = new PermissionError(token);
    log.warn(`denied ${call} (needs ${token})`);
    throw error;
  };
  const need = (call, token) => {
    if (!has(token)) deny(call, token);
  };
  const http = createHttp({ manifest, granted, fetchImpl: (...a) => deps.fetchImpl(...a), onDenied: (call) => log.warn(`denied ${call}`) });
  const ns = manifest.configNamespace ?? `plugins.${id}`;
  const listeners = new Set();
  const hub = deps.stateHub ?? createStateHub();
  const stateListeners = new Set();
  const handleSinks = new Set();
  const textEntries = new Map(); // key -> { line, short, color, targets }
  let tabKey = null;
  rec.listeners = listeners;
  const userTargets = () => {
    const v = ctx.config.get("statusText");
    return v && typeof v === "object" ? v : {};
  };
  const applyTab = (value) => {
    for (const p of rec.panels ?? []) p.setHandle?.(value);
    for (const fn of handleSinks) fn(value);
  };
  const dropText = (key) => {
    const prev = textEntries.get(key);
    if (!prev) return;
    textEntries.delete(key);
    hub.removeText(id, key);
    hub.clear(id, key);
    deps.setTrayStatus?.(`${id}:${key}`, "");
    if (prev.targets.includes("menu")) deps.onMenuChange?.();
    if (tabKey === key) {
      tabKey = null;
      applyTab(null);
    }
  };

  deps.pluginActive?.(id, true);
  own(() => deps.pluginActive?.(id, false));

  const ctx = {
    id,
    manifest: Object.freeze({ ...manifest }),
    log,
    config: {
      get(key) {
        const live = readPath(deps.getConfig(), `${ns}.${key}`);
        if (live !== undefined) return live;
        return manifest.options[key]?.default;
      },
      subscribe(fn) {
        listeners.add(fn);
        return own(() => listeners.delete(fn));
      },
    },
    storage: {
      get dir() {
        need("storage.dir", "storage");
        const dir = path.join(deps.dataDir, "plugin-data", id);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        return dir;
      },
    },
    secrets: new Proxy({}, {
      get(_t, name) {
        if (!["status", "has", "set", "get", "delete"].includes(name)) return undefined;
        return (...args) => {
          need(`secrets.${name}`, "secrets");
          return (rec.secrets ??= createSecrets({ dir: deps.dataDir, id, safeStorage: deps.safeStorage }))[name](...args);
        };
      },
    }),
    http,
    handle(name, fn) {
      if (typeof name !== "string" || !HANDLER_RE.test(name) || typeof fn !== "function") throw new Error("bad handler name");
      const channel = `plugin:${id}:${name}`;
      deps.ipc.handle(channel, (event, payload) => (rec.panels.some((p) => p.owns(event.sender)) ? fn(payload) : null));
      return own(() => deps.ipc.remove(channel));
    },
    setInterval(fn, ms) {
      const t = setInterval(() => {
        try {
          fn();
        } catch (error) {
          log.error("timer callback failed:", error.message);
        }
      }, Math.max(100, ms));
      t.unref?.();
      return own(() => clearInterval(t));
    },
    state: {
      /** Add states of your own: { name: { label, color: "#rrggbb", glyph? } }. Built in: ok, info, warn, critical, idle, off. */
      define: (defs) => hub.define(id, defs),
      /** Report that `key` is in state `name`, with optional text. Visible to plugins that hold the state.read permission. */
      set(key, name, { text } = {}) {
        hub.set(id, key, name, text);
        for (const fn of stateListeners) fn(key, hub.get(id, key));
      },
      get: (key) => hub.get(id, key),
      onChange(fn) {
        stateListeners.add(fn);
        return own(() => stateListeners.delete(fn));
      },
      /** Another plugin's reported state: { state, text } or null. Needs state.read. */
      read(pluginId, key) {
        need("state.read", "state.read");
        return hub.get(String(pluginId), String(key));
      },
    },
    ui: {
      panel(opts = {}) {
        need("ui.panel", "ui.panel");
        const shortcut = ctx.config.get("shortcut") || opts.shortcut || "";
        const panel = deps.createPanel({ id, title: opts.title ?? manifest.name, uiFile: path.join(rec.dir, manifest.ui), shortcut, handle: opts.handle !== false, config: () => deps.getConfig() });
        rec.panels.push(panel);
        own(() => {
          rec.panels = rec.panels.filter((p) => p !== panel);
          panel.dispose();
        });
        return panel;
      },
      /** Add an entry (or a nested submenu) under Plugins > <this plugin>. Returns a function that removes it. See menu.js for the accepted keys. */
      menuItem(item) {
        need("ui.menuItem", "ui.tray");
        const entry = { ...validateMenuItem(item), plugin: id };
        rec.menu.push(entry);
        deps.onMenuChange();
        return own(() => {
          rec.menu = rec.menu.filter((m) => m !== entry);
          deps.onMenuChange();
        });
      },
      /** Add an entry to the right-click menu of the Teams page (same item shape; use `visible` to show it only when it applies). */
      contextMenuItem(item) {
        need("ui.contextMenuItem", "ui.contextMenu");
        const entry = { ...validateMenuItem(item), plugin: id };
        rec.contextMenu.push(entry);
        return own(() => {
          rec.contextMenu = rec.contextMenu.filter((m) => m !== entry);
        });
      },
      /** Rebuild the app and tray menus now (labels, checked and enabled functions are read again). */
      refreshMenu() {
        deps.onMenuChange();
      },
      /**
       * A generic text indicator: { text, short?, state?, color?, show? }. `state` is a name from ctx.state (built-in or
       * defined by this plugin) and puts its glyph in front. `show` lists where it appears: "tray" (tooltip line),
       * "menu" (read-only row under Plugins > this plugin) and "tab" (the panel's edge handle: `short` or `text`, first 4
       * characters, in the state's colour). Default ["tray", "menu"]; the user can switch each off with the statusText
       * option. Empty text removes the entry. Tray and menu need ui.tray; the tab needs nothing beyond the panel.
       */
      text(key, { text, short, state = null, color, show } = {}) {
        if (!validName(key)) throw new Error("bad text key");
        const body = cleanText(text);
        if (!body) return dropText(key);
        if (state !== null && !hub.resolve(id, state)) throw new Error(`unknown state: ${state}`);
        const def = state === null ? null : hub.resolve(id, state);
        const targets = resolveTargets(show, userTargets()).filter((t) => t === "tab" || has("ui.tray"));
        const prev = textEntries.get(key);
        const entry = { text: body, line: formatLine(body, def), short: cleanText(short ?? body, 4), color: cleanColor(color) ?? def?.color ?? null, targets };
        textEntries.set(key, entry);
        hub.setText(id, key, entry);
        if (state !== null) hub.set(id, key, state, body);
        else hub.clear(id, key);
        deps.setTrayStatus?.(`${id}:${key}`, targets.includes("tray") ? entry.line : "");
        const menuLine = (e) => (e?.targets.includes("menu") ? e.line : null);
        if (menuLine(prev) !== menuLine(entry)) deps.onMenuChange?.();
        if (targets.includes("tab")) {
          tabKey = key;
          applyTab({ text: entry.short, color: entry.color });
        } else if (tabKey === key) {
          tabKey = null;
          applyTab(null);
        }
        if (state !== null) for (const fn of stateListeners) fn(key, { state, text: body });
      },
      /** Remove a text entry. */
      clearText(key) {
        dropText(key);
      },
      /** Thin wrapper over text(): a tray tooltip line with no state; empty text removes it. */
      statusLine(text, key = id) {
        need("ui.statusLine", "ui.tray");
        ctx.ui.text(String(key).toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/^[^a-z]+/, "t").slice(0, 32), { text, show: ["tray"] });
      },
      /** For a panel this plugin did not create with ctx.ui.panel: fn({ text, color } | null) is called when a text entry drives the tab. */
      onTab(fn) {
        handleSinks.add(fn);
        return own(() => handleSinks.delete(fn));
      },
      settingsSection() {
        // Options in the manifest get their settings section automatically; nothing to register.
      },
      notify({ title, body } = {}) {
        need("ui.notify", "notifications");
        deps.notify(String(title ?? manifest.name).slice(0, 100), String(body ?? "").slice(0, 300));
      },
      badge(text) {
        need("ui.badge", "ui.panel");
        for (const p of rec.panels) p.setBadge(text);
      },
    },
    teams: {
      paste: (text) => (need("teams.paste", "teams.paste"), deps.teams.paste({ text: String(text) })),
      search: (text) => (need("teams.search", "teams.search"), deps.teams.search(String(text))),
      focus: () => (need("teams.focus", "teams.focus"), deps.teams.focus()),
    },
  };
  // Built-in plugins that declare "core" also get the privileged app pieces they were wired with. The manifest check
  // keeps "core" and "cli" out of user plugins, and the builtin test here backs that up.
  if (rec.builtin && manifest.permissions.includes("core")) ctx.core = deps.core?.(id, { own }) ?? null;
  if (rec.builtin && manifest.permissions.includes("cli")) {
    ctx.cli = {
      /** Handle `--<name> <value>` (or `--<name>=<value>`) on the command line of this or a second launch. `status()` text is mirrored for `--<name> status` answered by a second launch. */
      flag(name, handler, { status } = {}) {
        if (typeof name !== "string" || !/^[a-z][a-z-]{1,30}$/.test(name) || typeof handler !== "function") throw new Error("bad cli flag");
        const flag = { name, handler, status: typeof status === "function" ? status : null, plugin: id };
        rec.cliFlags.push(flag);
        return own(() => {
          rec.cliFlags = rec.cliFlags.filter((f) => f !== flag);
        });
      },
    };
  }

  return {
    ctx,
    /** Tear down everything the plugin registered, newest first. Never throws. */
    dispose() {
      while (disposers.length) {
        try {
          disposers.pop()();
        } catch (error) {
          log.warn("cleanup failed:", error.message);
        }
      }
      listeners.clear();
      stateListeners.clear();
      handleSinks.clear();
      for (const key of [...textEntries.keys()]) dropText(key);
      hub.drop(id);
    },
  };
}

module.exports = { createContext };
