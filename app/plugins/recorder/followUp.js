"use strict";

// "Follow-up draft": a ready-to-send recap of a recording, built from its summary.md. Pure and deterministic: no model, no I/O.
// An optional model pass may reword the tone (polishPrompt / acceptPolished); the result is only taken when every action item
// still appears word for word. Everything read from a recording is untrusted text; the dialog shows it with textContent only.

const STYLES = ["email", "chat"];
const MAX_TEXT = 12000; // the whole draft
const MAX_LINE = 400; // one bullet
const MAX_SECTION_LINES = 20;
const MAX_ITEMS = 40;
const MAX_TITLE = 120;
const SENDER = "[Your name]";

const clip = (s, n) => {
  const t = String(s ?? "").replaceAll(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 3).trimEnd()}...` : t;
};
/** One line of Markdown as plain text: emphasis markers, code ticks, link syntax and HTML tags go. */
const plain = (s) =>
  String(s ?? "")
    .replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/<[^>]*>/g, "")
    .replaceAll(/\*\*|__|`/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();

/**
 * The bullet lines of the "## Name" section of a summary (the first heading whose text matches `names`), as plain text.
 * @param {string} markdown
 * @param {RegExp} names
 */
function sectionLines(markdown, names) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l.trim()) && names.test(l.trim().replace(/^#+\s*/, "").replace(/:$/, "")));
  if (start < 0) return [];
  const out = [];
  for (const raw of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(raw.trim())) break;
    const m = /^\s*(?:[-*+•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?(.+)$/.exec(raw);
    const text = plain(m ? m[1] : raw);
    if (!text || /^(none|n\/a|no decisions?)\.?$/i.test(text)) continue;
    out.push(clip(text, MAX_LINE));
    if (out.length >= MAX_SECTION_LINES) break;
  }
  return out;
}

const SUMMARY_RE = /^(summary|overview|recap|key points)$/i;
const DECISIONS_RE = /^decisions?$/i;

/** The pieces a follow-up is built from, from summary.md. */
function parseSummary(markdown) {
  return { summary: sectionLines(markdown, SUMMARY_RE), decisions: sectionLines(markdown, DECISIONS_RE) };
}

/** "Dana: send the deck (due 2026-12-20)", done items prefixed so they read as finished. */
function itemLine(item, { chat = false } = {}) {
  const task = clip(plain(item.task), MAX_LINE);
  const owner = item.owner ? clip(plain(item.owner), 60) : "";
  const due = item.due || clip(plain(item.dueText), 40);
  const base = owner ? `${owner}: ${task}` : task;
  const tail = due ? ` (due ${due})` : "";
  return item.done ? `${base}${tail}${chat ? " [done]" : " - done"}` : `${base}${tail}`;
}

/**
 * Build the draft.
 * @param {object} o
 * @param {string} o.title - meeting title
 * @param {string} [o.date] - yyyy-mm-dd, shown when known
 * @param {string} o.summary - summary.md
 * @param {{task: string, owner?: string, due?: string, dueText?: string, done?: boolean}[]} o.items - actionState.loadItems
 * @param {"email"|"chat"} o.style
 * @param {string} [o.sender] - sign-off name, a placeholder when empty
 * @returns {{subject: string, body: string, text: string, empty: boolean}} text is the whole draft (email: "Subject: ..." first)
 */
function composeFollowUp({ title, date = "", summary = "", items = [], style = "email", sender = "" } = {}) {
  const chat = style === "chat";
  const name = clip(plain(title), MAX_TITLE) || "our meeting";
  const { summary: sum, decisions } = parseSummary(summary);
  const list = (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS);
  const open = list.filter((i) => !i.done);
  const done = list.filter((i) => i.done);
  const ordered = [...open, ...done];
  const empty = sum.length === 0 && decisions.length === 0 && ordered.length === 0;
  const when = /^\d{4}-\d{2}-\d{2}$/.test(date) ? ` (${date})` : "";
  const subject = `Follow-up: ${name}`;
  const bullets = (arr) => arr.map((l) => `- ${l}`);
  const parts = [];
  if (chat) {
    parts.push(`Follow-up from ${name}${when}:`);
    if (sum.length) parts.push(...bullets(sum.slice(0, 4)));
    if (decisions.length) parts.push("Decisions:", ...bullets(decisions));
    if (ordered.length) parts.push("Actions:", ...bullets(ordered.map((i) => itemLine(i, { chat: true }))));
    if (empty) parts.push("No summary or action items were recorded.");
    parts.push("Tell me if I missed anything.");
  } else {
    parts.push("Hi all,", "", `Thank you for your time in ${name}${when}. Here is a short recap.`);
    if (sum.length) parts.push("", "Summary", ...bullets(sum));
    if (decisions.length) parts.push("", "Decisions", ...bullets(decisions));
    if (ordered.length) parts.push("", "Action items", ...bullets(ordered.map((i) => itemLine(i))));
    if (empty) parts.push("", "No summary or action items were recorded for this meeting.");
    parts.push("", "Let me know if I missed anything.", "", "Best regards,", clip(plain(sender), 60) || SENDER);
  }
  let body = parts.join("\n");
  if (body.length > MAX_TEXT) body = `${body.slice(0, MAX_TEXT - 3).trimEnd()}...`;
  return { subject, body, text: chat ? body : `Subject: ${subject}\n\n${body}`, empty };
}

// ── Optional polish ───────────────────────────────────────────────────────────

/** The prompt that rewords the tone of a finished draft and nothing else. */
function polishPrompt(body, style) {
  return `Reword the ${style === "chat" ? "short Teams chat message" : "email"} below so it reads warm, natural and professional. Rules: keep every line that starts with "- " as a bullet; keep every owner name, due date and task wording in the bullets exactly as written; keep "[done]" and "- done" marks; do not add facts, names or dates; keep the greeting and sign-off placeholders (such as ${SENDER}); keep it about the same length. Reply with the rewritten text only, no commentary.\n\n${body}`;
}

const norm = (s) => String(s ?? "").toLowerCase().replaceAll(/\s+/g, " ");

/**
 * The polished text when it is safe to use, else null: non-empty, within bounds, and every action item (owner, task and due date
 * as built by itemLine) still appears in it.
 */
function acceptPolished(polished, items) {
  const text = String(polished ?? "").replace(/^```[a-z]*\n?|\n?```$/g, "").trim();
  if (!text || text.length > MAX_TEXT) return null;
  const hay = norm(text);
  for (const i of (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS)) {
    const need = [clip(plain(i.task), MAX_LINE), i.owner ? clip(plain(i.owner), 60) : "", i.due || clip(plain(i.dueText), 40)].filter(Boolean);
    if (need.some((n) => !hay.includes(norm(n)))) return null;
  }
  return text;
}

module.exports = { composeFollowUp, parseSummary, sectionLines, itemLine, polishPrompt, acceptPolished, STYLES, MAX_TEXT, SENDER };
