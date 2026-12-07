"use strict";

// Menu entries a plugin may add (ctx.ui.menuItem, ctx.ui.contextMenuItem). A plain subset of the Electron
// menu template: no accelerator, role or other key, so a plugin cannot bind keys or reach built-in actions.
// label, checked, enabled and visible may be a value or a function evaluated each time the menu is built.

const ALLOWED = new Set(["type", "label", "checked", "enabled", "visible", "click", "submenu"]);
const TYPES = new Set(["normal", "checkbox", "separator"]);
const MAX_DEPTH = 3;
const MAX_ITEMS = 30;
const MAX_LABEL = 80;

/** @returns {object} a cleaned copy of the item; throws Error on anything outside the subset. */
function validateMenuItem(item, depth = 1) {
  if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error("a menu item must be an object");
  for (const key of Object.keys(item)) if (!ALLOWED.has(key)) throw new Error(`menu item key "${String(key).slice(0, 30)}" is not allowed`);
  const type = item.type ?? "normal";
  if (!TYPES.has(type)) throw new Error("menu item type must be normal, checkbox or separator");
  if (type === "separator") return { type };
  const label = item.label;
  if (!(typeof label === "string" || typeof label === "function")) throw new Error("a menu item needs a label (text or function)");
  for (const key of ["checked", "enabled", "visible"]) {
    if (item[key] !== undefined && typeof item[key] !== "boolean" && typeof item[key] !== "function") throw new Error(`menu item ${key} must be a boolean or a function`);
  }
  if (item.click !== undefined && typeof item.click !== "function") throw new Error("menu item click must be a function");
  const clean = { type, label, checked: item.checked, enabled: item.enabled, visible: item.visible, click: item.click };
  if (item.submenu !== undefined) {
    if (depth >= MAX_DEPTH) throw new Error(`menus nest at most ${MAX_DEPTH} levels`);
    if (type !== "normal") throw new Error("only a normal item can have a submenu");
    if (!Array.isArray(item.submenu) || item.submenu.length === 0 || item.submenu.length > MAX_ITEMS) throw new Error(`a submenu holds 1 to ${MAX_ITEMS} items`);
    clean.submenu = item.submenu.map((s) => validateMenuItem(s, depth + 1));
  } else if (clean.click === undefined) {
    throw new Error("a menu item needs a click function or a submenu");
  }
  return clean;
}

const value = (v, fallback, log) => {
  if (typeof v !== "function") return v ?? fallback;
  try {
    return v() ?? fallback;
  } catch (error) {
    log?.(error.message);
    return fallback;
  }
};

/** Evaluate validated items into an Electron template. Never throws; a failing function falls back, a failing click is logged. */
function resolveMenuItems(items, log) {
  const out = [];
  for (const item of items) {
    if (item.type === "separator") {
      out.push({ type: "separator" });
      continue;
    }
    if (value(item.visible, true, log) === false) continue;
    const entry = { type: item.type, label: String(value(item.label, "", log)).slice(0, MAX_LABEL), enabled: value(item.enabled, true, log) !== false };
    if (item.type === "checkbox") entry.checked = value(item.checked, false, log) === true;
    if (item.submenu) {
      entry.submenu = resolveMenuItems(item.submenu, log);
      if (entry.submenu.length === 0) continue;
    } else {
      entry.click = () => {
        try {
          const r = item.click();
          if (r && typeof r.catch === "function") r.catch((e) => log?.(e.message));
        } catch (error) {
          log?.(`menu click failed: ${error.message}`);
        }
      };
    }
    out.push(entry);
  }
  return out;
}

module.exports = { validateMenuItem, resolveMenuItems, MAX_DEPTH, MAX_ITEMS, MAX_LABEL };
