"use strict";

/**
 * Parse the "## Action Items" section of summary.md into [{owner, task, due}].
 * Tolerant: any bullet style, "Owner: task (due: date)", "Owner - task", no owner ("Unassigned"), and "- None" gives no items.
 */
function parseActionItems(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*action\s+items?\s*:?\s*$/i.test(l.trim()));
  if (start < 0) return [];
  const items = [];
  for (const raw of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(raw.trim())) break;
    const m = /^\s*(?:[-*+•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?(.+)$/.exec(raw);
    if (!m) continue;
    let text = m[1].trim().replaceAll(/\*\*|__/g, "");
    if (/^(none|n\/a|no action items?)\.?$/i.test(text)) continue;
    let due = "";
    const d = /\s*[([]\s*due:?\s*([^)\]]*?)\s*[)\]]\s*\.?$/i.exec(text);
    if (d) {
      due = d[1].trim();
      text = text.slice(0, d.index).trim();
    }
    let owner = "Unassigned";
    const o = /^\[?([^:\]\n]{1,60}?)\]?\s*(?::|\s[-–—]\s)\s*(.+)$/.exec(text);
    if (o) {
      owner = o[1].trim() || owner;
      text = o[2].trim();
    }
    if (text) items.push({ owner, task: text, due });
  }
  return items;
}

/** A markdown checklist: "- [ ] Owner: task (due: date)". */
const toMarkdown = (items) => items.map((i) => `- [ ] ${i.owner}: ${i.task}${i.due ? ` (due: ${i.due})` : ""}`).join("\n") + (items.length ? "\n" : "");

const csvCell = (v) => {
  const s = String(v ?? "");
  // A leading = + - @ would run as a formula in a spreadsheet: prefix it with a quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** CSV with a header row: Owner,Task,Due. */
const toCsv = (items) => ["Owner,Task,Due", ...items.map((i) => [i.owner, i.task, i.due].map(csvCell).join(","))].join("\r\n") + "\r\n";

module.exports = { parseActionItems, toMarkdown, toCsv };
