"use strict";

// Pure rules for the panel's edge handle and shortcut, so they can be tested without Electron.

const HANDLE_WIDTH = 22;
const HANDLE_HEIGHT = 96;
const DEFAULT_COLORS = { ok: "#2e9d4f", warn: "#d9a300", critical: "#d03a3a", none: "#6b7280" };
const RANK = { ok: 0, warn: 1, critical: 2 };

/**
 * The handle shows only on the Teams main window (a view of it, so never in a meeting pop-out or
 * picture-in-picture window), while the panel is enabled, closed, and the handle setting is on.
 * @param {{enabled: boolean, handle: boolean, panelVisible: boolean, windowKind: string, windowVisible?: boolean}} s
 */
function handleVisible({ enabled, handle, panelVisible, windowKind, windowVisible = true }) {
  return enabled === true && handle !== false && panelVisible !== true && windowKind === "main" && windowVisible !== false;
}

/** Position of the handle: on the right edge, vertically centred. */
function handleBounds({ width, height }) {
  const h = Math.min(HANDLE_HEIGHT, Math.max(40, height));
  return { x: Math.max(0, width - HANDLE_WIDTH), y: Math.max(0, Math.round((height - h) / 2)), width: HANDLE_WIDTH, height: h };
}

/** What the handle shows: the total count, the worst level, and its colour (the user's colours win over the defaults). */
function summarize(state) {
  const colors = { ...DEFAULT_COLORS, ...(state.colors ?? {}) };
  if (state.status !== "ok" && state.status !== "paused") return { label: "!", level: "none", color: colors.none, title: state.error || "ServiceNow" };
  let total = 0;
  let worst = "ok";
  let counted = false;
  for (const f of state.filters ?? []) {
    if (typeof f.count !== "number") continue;
    counted = true;
    total += f.count;
    if ((RANK[f.level] ?? 0) > RANK[worst]) worst = f.level;
  }
  if (!counted) return { label: "SN", level: "none", color: colors.none, title: "ServiceNow" };
  return { label: total > 99 ? "99+" : String(total), level: worst, color: colors[worst], title: `ServiceNow: ${total} tickets` };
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

module.exports = { HANDLE_WIDTH, HANDLE_HEIGHT, DEFAULT_COLORS, handleVisible, handleBounds, summarize, registerPanelShortcut };
