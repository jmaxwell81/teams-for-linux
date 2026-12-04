"use strict";

// Pure rules for a panel's edge handle and shortcut, so they can be tested without Electron.

const HANDLE_WIDTH = 22;
const HANDLE_HEIGHT = 96;

/**
 * The handle shows only on the Teams main window (a view of it, so never in a meeting pop-out or
 * picture-in-picture window), while the panel is enabled, closed, and the handle setting is on.
 * @param {{enabled: boolean, handle: boolean, panelVisible: boolean, windowKind: string, windowVisible?: boolean}} s
 */
function handleVisible({ enabled, handle, panelVisible, windowKind, windowVisible = true }) {
  return enabled === true && handle !== false && panelVisible !== true && windowKind === "main" && windowVisible !== false;
}

/** Position of the handle: on the right edge, vertically centred; slot `index` of `count` handles stacks them so none covers another. */
function handleBounds({ width, height }, index = 0, count = 1) {
  const h = Math.min(HANDLE_HEIGHT, Math.max(40, height));
  const centred = (height - h) / 2 + (index - (count - 1) / 2) * (h + 8);
  return { x: Math.max(0, width - HANDLE_WIDTH), y: Math.max(0, Math.min(Math.round(centred), height - h)), width: HANDLE_WIDTH, height: h };
}

const norm = (accelerator) => String(accelerator ?? "").toLowerCase().replace(/commandorcontrol|cmdorctrl|control|command|cmd/g, "ctrl").split("+").map((p) => p.trim()).sort().join("+");

/**
 * Register the panel shortcut unless it is empty, already held by another app feature (`reserved`), or
 * taken by something else on the desktop. Never throws.
 * @returns {{ok: boolean, reason: "" | "disabled" | "reserved" | "taken" | "invalid"}}
 */
function registerPanelShortcut({ globalShortcut, accelerator, reserved = [], onTrigger }) {
  if (typeof accelerator !== "string" || accelerator.trim() === "") return { ok: false, reason: "disabled" };
  if (reserved.some((r) => r && norm(r) === norm(accelerator))) return { ok: false, reason: "reserved" };
  try {
    return globalShortcut.register(accelerator, onTrigger) ? { ok: true, reason: "" } : { ok: false, reason: "taken" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

module.exports = { HANDLE_WIDTH, HANDLE_HEIGHT, handleVisible, handleBounds, registerPanelShortcut };
