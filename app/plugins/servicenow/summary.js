"use strict";

// What the ServiceNow edge handle shows.

const DEFAULT_COLORS = { ok: "#2e9d4f", warn: "#d9a300", critical: "#d03a3a", none: "#6b7280" };
const RANK = { ok: 0, warn: 1, critical: 2 };

/** What the handle shows: the total count, the worst level, and its colour (the user's colours win over the defaults). */
function summarize(state) {
  const colors = { ...DEFAULT_COLORS, ...(state.colors ?? {}) };
  if (state.status !== "ok" && state.status !== "paused") return { label: "!", level: "none", color: colors.none, title: state.error || "ServiceNow" };
  let total = 0;
  let worst = "ok";
  let counted = false;
  for (const f of state.filters ?? []) {
    if (typeof f.count !== "number" || f.badge === false) continue;
    counted = true;
    total += f.count;
    if ((RANK[f.level] ?? 0) > RANK[worst]) worst = f.level;
  }
  const alert = (state.filters ?? []).find((f) => f.alerting && f.alert);
  if (alert && counted) return { label: total > 99 ? "99+" : String(total), level: "alert", color: alert.alert.color, title: `ServiceNow: ${total} tickets, ${alert.name} needs attention` };
  if (!counted) return { label: "SN", level: "none", color: colors.none, title: "ServiceNow" };
  return { label: total > 99 ? "99+" : String(total), level: worst, color: colors[worst], title: `ServiceNow: ${total} tickets` };
}

const LEVEL_STATE = { ok: "ok", warn: "warn", critical: "critical" };

/** The same facts as a ctx.ui.text entry: tray / menu text, the edge-tab label and colour, and a state (sign-in needed is a warning). */
function describe(state) {
  const s = summarize(state);
  const base = { short: s.label, color: s.color, show: ["tray", "menu", "tab"] };
  if (state.status === "signin") return { ...base, text: "ServiceNow: sign in needed", state: "warn" };
  if (state.status !== "ok" && state.status !== "paused") return { ...base, text: s.title, state: "critical" };
  if (s.level === "none") return { ...base, text: "ServiceNow: no queues counted", state: "idle" };
  return { ...base, text: s.title, state: s.level === "alert" ? "critical" : LEVEL_STATE[s.level] ?? "ok" };
}

module.exports = { DEFAULT_COLORS, summarize, describe };
