"use strict";

const crypto = require("node:crypto");
const { parseDate, findDue } = require("./actionDates");

const HEADING_RE = /^#{1,6}\s*action\s+items?\s*:?\s*$/i;
const BULLET_RE = /^\s*(?:[-*+•]|\d+[.)])\s*(?:\[[ xX]\]\s*)?(.+)$/;
const MAX_ITEM_CHARS = 1000;
const NONE_RE = /^(none|n\/a|no action items?)\.?$/i;

/** The bullet texts of the Action Items section, as written (bold markers kept). Shared by both parsers. */
function actionLines(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => HEADING_RE.test(l.trim()));
  if (start < 0) return [];
  const out = [];
  for (const raw of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(raw.trim())) break;
    const m = BULLET_RE.exec(raw);
    if (!m) continue;
    const text = m[1].replaceAll(/\s+/g, " ").trim().slice(0, MAX_ITEM_CHARS); // collapsed and bounded: the patterns below must never see a huge run
    if (NONE_RE.test(text.replaceAll(/\*\*|__/g, ""))) continue;
    out.push(text);
  }
  return out;
}

/**
 * Parse the "## Action Items" section of summary.md into [{owner, task, due}].
 * Tolerant: any bullet style, "Owner: task (due: date)", "Task (Owner: Dana, due: date)", no owner ("Unassigned"), and "- None" gives no items.
 * `due` is the date as written. extractItems() is the structured version (ids, resolved dates).
 */
function parseActionItems(markdown) {
  return extractItems(markdown).map((i) => ({ owner: i.owner || "Unassigned", task: i.task, due: i.due || i.dueText }));
}

// ── Structured items: owner, due date and a stable id ───────────────────────────────────────────────────────────────
const NAME_WORD = "\\p{Lu}[\\p{L}'’.-]*";
const NAME = `${NAME_WORD}(?:\\s+${NAME_WORD}){0,2}`;
const NAMES = `${NAME}(?:\\s*(?:,|&|and|/)\\s*${NAME}){0,3}`;
const NAME_ONLY_RE = new RegExp(`^@?(${NAMES})$`, "u");
const PREFIX_RE = new RegExp(`^\\[?@?(${NAMES})\\]?\\s*(?::|\\s[-–—]\\s)\\s*(.+)$`, "u");
const LABELLED_PREFIX_RE = /^(?:owner|assignee|assigned to)\s*[:=]\s*([^:–—]+?)\s*(?:[-–—:]\s+)(.+)$/i;
const SUBJECT_RE = new RegExp(`^(${NAME})\\s+(?:to|will|should|must|can|shall|has to|needs? to|is going to|agreed to|volunteered to|offered to)\\s`, "u");
const TAIL_RE = /\s*(?:[-–—,;]|\s)\s*(?:owner|assignee|assigned to)\s*[:=]\s*(.+?)(?:\s*[,;]\s*(?:due(?:\s+date)?|by|deadline)\s*[:=]?\s*(.+?))?\s*[.!]?$/i;
const GROUP_RE = /\s*[([]([^()[\]]{1,120})[)\]]\s*[.!]?$/;
const OWNER_LABEL_RE = /^(?:owner|assignee|assigned(?:\s+to)?|who|responsible)\s*[:=-]\s*(.+)$/i;
const DUE_LABEL_RE = /^(?:due(?:\s+date|\s+by|\s+on)?|deadline|by)\s*[:=]?\s*(.+)$/i;
// Words that start a sentence or a label, never a person.
const NOT_A_NAME = new Set(["we", "i", "you", "they", "he", "she", "it", "everyone", "everybody", "someone", "anyone", "nobody", "all", "team", "the", "a", "an", "this", "that", "these", "those", "our", "my", "your", "their", "please", "also", "then", "action", "todo", "to-do", "note", "notes", "follow", "follow-up", "followup", "next", "step", "steps", "reminder", "remember", "hotfix", "task", "decision", "question", "update", "risk", "blocker", "review", "owner", "due", "unassigned", "tbd", "none", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]);
const TASK_VERBS = "fix send update create check add write prepare schedule book confirm share finalize finalise finish plan draft investigate look talk discuss contact email call ping set make get ask follow set up reach review test deploy ship merge read file open close order buy pay submit sign approve publish release clean remove delete move migrate research find".split(" ");
for (const w of TASK_VERBS) NOT_A_NAME.add(w);
const NO_OWNER_RE = /^(unassigned|tbd|tba|n\/a|none|nobody|\?+|-+)$/i;

function cleanOwner(value) {
  const v = String(value ?? "")
    .replace(/^@/, "")
    .replaceAll(/\s+/g, " ")
    .replace(/[\s.,;:!-]+$/, "")
    .trim()
    .slice(0, 60);
  return NO_OWNER_RE.test(v) ? "" : v;
}

/** The words (3+ letters) of the meeting's participants, lower-case: a bare name must be one of them when they are known. */
function participantWords(participants) {
  const words = new Set();
  for (const p of Array.isArray(participants) ? participants : []) for (const w of String(p ?? "").toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= 3) words.add(w);
  return words;
}

/**
 * True for one or several capitalised words that are not a sentence opener or a label. With the meeting's participants known
 * (`people`, from participantWords) a bare name must also match one of them: "Fix login (Safari)" has no owner, "Send deck (Dana)" does.
 */
const looksLikeName = (s, people = null) => {
  if (!NAME_ONLY_RE.test(s)) return false;
  const words = s.split(/[\s,&/]+/);
  if (words.some((w) => NOT_A_NAME.has(w.toLowerCase().replace(/[.:]+$/, "")))) return false;
  if (!people || people.size === 0) return true;
  return words.some((w) => people.has(w.toLowerCase().replace(/[^\p{L}]+/gu, "")));
};

/** A stable id for an item: a hash of its normalised task, so a re-summary keeps the state of items that did not change. */
function itemKey(task) {
  const norm = String(task ?? "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return crypto.createHash("sha1").update(norm).digest("hex").slice(0, 12);
}

/** Peel trailing "(Owner: Dana, due: 2026-12-20)", "(Dana)", "[due: Fri]" groups off the end of an item. */
function peelGroups(text, ref, people = null) {
  let owner = "";
  let dueText = "";
  let rest = text;
  for (let i = 0; i < 3; i++) {
    const g = GROUP_RE.exec(rest);
    if (!g) break;
    const parts = g[1].split(/[;,]/).map((p) => p.trim()).filter(Boolean);
    const found = { owner: "", dueText: "" };
    let ok = parts.length > 0;
    for (const part of parts) {
      let m;
      if ((m = OWNER_LABEL_RE.exec(part)) && !found.owner) found.owner = cleanOwner(m[1]) || "Unassigned";
      else if ((m = DUE_LABEL_RE.exec(part)) && !found.dueText) found.dueText = m[1].trim();
      else if ((looksLikeName(part, people) || /^@[\p{L}][\p{L}'.-]{0,30}$/u.test(part)) && !found.owner) found.owner = cleanOwner(part) || "Unassigned";
      else if (parseDate(part, ref) && !found.dueText) found.dueText = part;
      else ok = false;
    }
    if (!ok) break;
    if (found.owner && !owner) owner = found.owner === "Unassigned" ? "" : found.owner;
    if (found.dueText && !dueText) dueText = found.dueText;
    rest = rest.slice(0, g.index).trim();
  }
  return { rest, owner, dueText };
}

/**
 * The action items of a summary as structured items. Nothing is guessed: an owner or date that is not clearly written stays "".
 * @param {string} markdown - summary.md
 * @param {{recordedAt?: (Date|string|number|null), participants?: string[]}} [opts] - when the meeting happened (relative dates resolve against it) and who was in it (a bare name must be one of them)
 * @returns {Array<{id: string, text: string, task: string, owner: string, due: string, dueText: string}>}
 *   text = the item as written; task = without the owner and due parts; due = yyyy-mm-dd or ""; dueText = the date as written.
 */
function extractItems(markdown, { recordedAt = null, participants = null } = {}) {
  const ref = recordedAt;
  const people = participants ? participantWords(participants) : null;
  const seen = new Map();
  const items = [];
  for (const text of actionLines(markdown)) {
    let body = text.replaceAll(/\*\*|__/g, "").trim();
    const peeled = peelGroups(body, ref, people);
    body = peeled.rest;
    let owner = peeled.owner;
    let dueText = peeled.dueText;
    const tail = owner ? null : TAIL_RE.exec(body);
    if (tail && tail[1].length <= 60) {
      owner = cleanOwner(tail[1]);
      dueText ||= (tail[2] ?? "").trim();
      body = body.slice(0, tail.index).trim();
    }
    let task = body;
    const labelled = LABELLED_PREFIX_RE.exec(task);
    const prefixed = labelled ?? PREFIX_RE.exec(task);
    if (prefixed && (labelled || looksLikeName(prefixed[1], people) || /^unassigned$/i.test(prefixed[1]))) {
      owner ||= cleanOwner(prefixed[1]);
      task = prefixed[2].trim();
    } else if (!owner) {
      const subject = SUBJECT_RE.exec(task);
      if (subject && looksLikeName(subject[1], people)) owner = cleanOwner(subject[1]);
    }
    task = task.replace(/[\s,;:-]+$/, "").trim();
    if (!task) continue;
    let due = "";
    if (dueText) due = parseDate(dueText, ref) || findDue(dueText, ref)?.date || "";
    else {
      const inText = findDue(task, ref);
      if (inText) {
        due = inText.date;
        dueText = inText.phrase;
      }
    }
    const key = itemKey(task);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    items.push({ id: n > 1 ? `${key}-${n}` : key, text, task, owner, due, dueText });
  }
  return items;
}

/** A markdown checklist: "- [ ] Owner: task (due: date)". Items from extractItems() add their state: "- [x]". */
const toMarkdown = (items) => items.map((i) => `- [${i.done ? "x" : " "}] ${i.owner || "Unassigned"}: ${i.task}${i.due || i.dueText ? ` (due: ${i.due || i.dueText})` : ""}`).join("\n") + (items.length ? "\n" : "");

const csvCell = (v) => {
  const s = String(v ?? "");
  // A leading = + - @ would run as a formula in a spreadsheet: prefix it with a quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** CSV with a header row: Owner,Task,Due (and Status, "done" or "open", for items that carry their state). */
const toCsv = (items) => {
  const withState = items.some((i) => typeof i.done === "boolean");
  const row = (i) => [i.owner || "Unassigned", i.task, i.due || i.dueText, ...(withState ? [i.done ? "done" : "open"] : [])].map(csvCell).join(",");
  return [withState ? "Owner,Task,Due,Status" : "Owner,Task,Due", ...items.map(row)].join("\r\n") + "\r\n";
};

module.exports = { parseActionItems, extractItems, itemKey, toMarkdown, toCsv };
