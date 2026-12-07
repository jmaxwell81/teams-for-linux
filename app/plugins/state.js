"use strict";

// Plugin states and the generic text indicator (ctx.state, ctx.ui.text). Pure: no Electron. The hub holds every
// plugin's reported states and text entries; context.js feeds it and renders to the tray, the menu and the edge tab.

const MAX_TEXT = 200;
const MAX_CUSTOM = 16;
const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const TARGETS = ["tray", "menu", "tab"];

// The shared vocabulary. A plugin may add its own with ctx.state.define.
const BUILTIN_STATES = Object.freeze({
  ok: { label: "OK", color: "#2e9d4f", glyph: "●" },
  info: { label: "Info", color: "#3b82f6", glyph: "ℹ" },
  warn: { label: "Warning", color: "#d9a300", glyph: "▲" },
  critical: { label: "Critical", color: "#d03a3a", glyph: "✖" },
  idle: { label: "Idle", color: "#6b7280", glyph: "○" },
  off: { label: "Off", color: "#9ca3af", glyph: "–" },
});

/** Text a plugin may show: a string, tags and control characters removed, at most 200 characters. */
function cleanText(value, max = MAX_TEXT) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[<>]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
}

const validName = (name) => typeof name === "string" && NAME_RE.test(name);
const cleanColor = (value) => (typeof value === "string" && COLOR_RE.test(value) ? value.toLowerCase() : null);

/** Normalise the definitions passed to ctx.state.define: { name: { label, color, glyph? } }. Throws on a bad name. */
function cleanDefinitions(defs) {
  const out = {};
  for (const [name, def] of Object.entries(defs ?? {})) {
    if (!validName(name)) throw new Error(`bad state name: ${name}`);
    out[name] = {
      label: cleanText(def?.label, 40) || name,
      color: cleanColor(def?.color) ?? BUILTIN_STATES.info.color,
      glyph: cleanText(def?.glyph, 2) || "●",
    };
  }
  return out;
}

/** A tray / menu line: the state glyph then the text (the state's label when there is no text). A null state has no glyph. */
function formatLine(text, def) {
  const body = cleanText(text) || def?.label || "";
  return def ? `${def.glyph} ${body}`.trim() : body;
}

/** Which of tray / menu / tab apply: the plugin's `show` list, narrowed by the user's statusText switches. */
function resolveTargets(show, user) {
  const wanted = Array.isArray(show) ? show.filter((t) => TARGETS.includes(t)) : ["tray", "menu"];
  return wanted.filter((t) => user?.[t] !== false);
}

function createStateHub() {
  const plugins = new Map();
  const rec = (id) => {
    if (!plugins.has(id)) plugins.set(id, { defs: {}, values: new Map(), text: new Map() });
    return plugins.get(id);
  };
  return {
    define(id, defs) {
      const r = rec(id);
      const next = { ...r.defs, ...cleanDefinitions(defs) };
      if (Object.keys(next).length > MAX_CUSTOM) throw new Error(`at most ${MAX_CUSTOM} custom states`);
      r.defs = next;
    },
    /** The definition of `name` for plugin `id` (its own first, then the built-ins), or null. */
    resolve(id, name) {
      return plugins.get(id)?.defs[name] ?? BUILTIN_STATES[name] ?? null;
    },
    set(id, key, name, text) {
      if (!validName(key)) throw new Error("bad state key");
      if (!this.resolve(id, name)) throw new Error(`unknown state: ${name}`);
      rec(id).values.set(key, { state: name, text: cleanText(text) });
    },
    get(id, key) {
      const v = plugins.get(id)?.values.get(key);
      return v ? { ...v } : null;
    },
    clear(id, key) {
      plugins.get(id)?.values.delete(key);
    },
    /** Text entries: key -> { text, short, state, color, targets }. */
    setText(id, key, entry) {
      rec(id).text.set(key, entry);
    },
    removeText(id, key) {
      plugins.get(id)?.text.delete(key);
    },
    /** Read-only rows for Plugins > <plugin>: [{ label, enabled: false }] in key order. */
    menuRows(id) {
      const r = plugins.get(id);
      if (!r) return [];
      return [...r.text.values()].filter((e) => e.targets.includes("menu")).map((e) => ({ label: e.line, enabled: false }));
    },
    drop(id) {
      plugins.delete(id);
    },
  };
}

module.exports = { BUILTIN_STATES, TARGETS, MAX_TEXT, cleanText, cleanColor, validName, cleanDefinitions, formatLine, resolveTargets, createStateHub };
