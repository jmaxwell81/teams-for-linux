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
  if (!counted) return { label: "SN", level: "none", color: colors.none, title: "ServiceNow" };
  return { label: total > 99 ? "99+" : String(total), level: worst, color: colors[worst], title: `ServiceNow: ${total} tickets` };
}

module.exports = { DEFAULT_COLORS, summarize };
