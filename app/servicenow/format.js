"use strict";

/** A record value: display text and raw value of a `sysparm_display_value=all` field, or a plain string. */
function text(v) {
  if (v && typeof v === "object") return String(v.display_value ?? v.value ?? "");
  return v == null ? "" : String(v);
}
function raw(v) {
  return v && typeof v === "object" ? String(v.value ?? "") : text(v);
}

/** Normalised ticket for the panel and for copying. */
function toTicket(record, filter, instance) {
  const sysId = raw(record.sys_id) || "";
  const opened = raw(record.opened_at) || raw(record.sys_created_on);
  const openedMs = opened ? Date.parse(`${opened.replace(" ", "T")}Z`) : NaN; // ServiceNow stores UTC
  return {
    number: text(record.number),
    description: text(record.short_description),
    state: text(record.state),
    assignee: text(record.assigned_to),
    priority: text(record.priority),
    openedMs: Number.isFinite(openedMs) ? openedMs : null,
    url: sysId ? `${instance}/${encodeURIComponent(filter.table)}.do?sys_id=${encodeURIComponent(sysId)}` : "",
    extra: Object.fromEntries(
      filter.fields
        .filter((f) => !["number", "short_description", "state", "assigned_to", "priority", "opened_at", "sys_id"].includes(f))
        .map((f) => [f, text(record[f])]),
    ),
  };
}

/** "INC0012345 - short description (state, priority) <url>" */
function ticketText(t) {
  const detail = [t.state, t.priority].filter(Boolean).join(", ");
  return [`${t.number} - ${t.description}`, detail ? `(${detail})` : "", t.url ? `<${t.url}>` : ""].filter(Boolean).join(" ");
}

/** The same ticket as a Markdown link. */
function ticketMarkdown(t) {
  const label = `${t.number} - ${t.description}`.replaceAll(/([[\]])/g, "\\$1");
  const detail = [t.state, t.priority].filter(Boolean).join(", ");
  return `${t.url ? `[${label}](${t.url})` : label}${detail ? ` (${detail})` : ""}`;
}

/** HTML for the clipboard's rich flavour (Teams' compose box turns it into a link). */
function ticketHtml(t) {
  const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const detail = [t.state, t.priority].filter(Boolean).join(", ");
  const label = esc(`${t.number} - ${t.description}`);
  return `${t.url ? `<a href="${esc(t.url)}">${label}</a>` : label}${detail ? ` (${esc(detail)})` : ""}`;
}

/** A list as a Markdown table plus a tab-separated version for spreadsheets. */
function ticketsTable(tickets, now = Date.now()) {
  const head = ["Number", "Description", "State", "Assignee", "Priority", "Age"];
  const rows = tickets.map((t) => [t.number, t.description, t.state, t.assignee, t.priority, formatAge(t.openedMs, now)]);
  const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
  const md = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
  const tsv = [head, ...rows].map((r) => r.map((c) => String(c).replaceAll(/[\t\n]/g, " ")).join("\t")).join("\n");
  return { markdown: md, tsv };
}

/** "5m", "3h", "2d" since `openedMs`. */
function formatAge(openedMs, now = Date.now()) {
  if (!Number.isFinite(openedMs)) return "";
  const s = Math.max(0, Math.floor((now - openedMs) / 1000));
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** "ok" | "warn" | "critical" from a count and the filter's thresholds. */
function levelFor(count, { warn, critical }) {
  if (count >= critical) return "critical";
  if (count >= warn) return "warn";
  return "ok";
}

/** Change since the previous poll: { delta, direction }. */
function changeSince(history) {
  if (history.length < 2) return { delta: 0, direction: "flat" };
  const delta = history.at(-1) - history.at(-2);
  return { delta, direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat" };
}

/** SVG polyline points ("x,y x,y ...") for a sparkline in a width x height box. */
function sparklinePoints(history, width = 60, height = 16) {
  if (history.length === 0) return "";
  const min = Math.min(...history);
  const max = Math.max(...history);
  const span = max - min || 1;
  const step = history.length > 1 ? width / (history.length - 1) : 0;
  return history.map((v, i) => `${(i * step).toFixed(1)},${(height - 1 - ((v - min) / span) * (height - 2)).toFixed(1)}`).join(" ");
}

/** Tickets whose number or description contains every word of `query`. */
function searchTickets(tickets, query) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return tickets.filter((t) => {
    const hay = `${t.number} ${t.description}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

module.exports = { toTicket, ticketText, ticketMarkdown, ticketHtml, ticketsTable, formatAge, levelFor, changeSince, sparklinePoints, searchTickets };
