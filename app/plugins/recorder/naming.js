"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { startAtLetter } = require("./format");
// session.js requires this file, so its sanitizeFileName is looked up on use
const sanitizeFileName = (name) => require("./session").sanitizeFileName(name);

const STAMP = /^\d{4}-\d{2}-\d{2}_\d{4}/;
const GENERIC = [/^(microsoft )?teams$/i, /^(meeting|call|chat|calendar|meet now|meeting now)$/i, /^(meeting|call) (with|in) /i, /^meeting: /i];

/** A name Teams (or this recorder) falls back to when the meeting has none: "", "Meeting", "Call with Don", "Microsoft Teams". */
function isGenericName(name) {
  const n = startAtLetter(name).replaceAll(/\s+/g, " ");
  return n === "" || GENERIC.some((re) => re.test(n));
}

/** "McMullen, Don" -> "Don McMullen". */
const firstLast = (a) => a.replace(/^([^,]+),\s*(.+)$/, "$2 $1");

/**
 * A title for a recording nobody named: "Call with A, B and N more" from the people on it other than the signed-in user,
 * else "Meeting: <first words>" from the first caption. "" when there is nothing to go on.
 * @param {{participants?: string[], selfName?: string, firstText?: string}} o
 */
function deriveTitle({ participants = [], selfName = "", firstText = "" }) {
  const self = String(selfName ?? "").trim().toLowerCase();
  const others = [...new Set(participants.map((a) => String(a ?? "").trim()))].filter((a) => a && a !== "Unknown" && a.toLowerCase() !== self).map(firstLast);
  if (others.length > 0) return `Call with ${others.slice(0, 3).join(", ")}${others.length > 3 ? ` and ${others.length - 3} more` : ""}`;
  const words = startAtLetter(String(firstText ?? "").replaceAll(/\s+/g, " ")).split(" ").filter(Boolean).slice(0, 6).join(" ");
  return words ? `Meeting: ${words}` : "";
}

/**
 * recorder.splitOnNameChange: when the Teams meeting name changes mid-recording to a different real name (a breakout room),
 * the recording in progress is finished and a new one begins. A generic name on either side never splits, so the first real
 * name just becomes the title and a fallback ("Meeting", "Microsoft Teams") never cuts a recording in two.
 */
function shouldSplitOnNameChange({ enabled, current, next }) {
  if (enabled !== true) return false;
  const norm = (s) => startAtLetter(s).replaceAll(/\s+/g, " ").toLowerCase();
  if (isGenericName(current) || isGenericName(next)) return false;
  return norm(current) !== norm(next);
}

/**
 * What "Clean up names" would change. `records` are {dir, folder, title, participants, firstText, state}. A title is brought to
 * the letter-first form (startAtLetter); an untitled recording gets deriveTitle(); a folder whose name after the date stamp still
 * starts with a non-letter is renamed to match. Anything in progress, or with nothing better to offer, is left alone.
 * @returns {Array<{dir: string, folder: string, from: string, to: string, newFolder: string}>}
 */
function planNameCleanup(records) {
  const items = [];
  for (const r of records) {
    if (r.state === "recording") continue;
    const from = String(r.title ?? "").trim();
    let to = from ? startAtLetter(from) : "";
    if (!to) to = deriveTitle({ participants: r.participants, firstText: r.firstText });
    if (!to) continue;
    const stamp = r.folder.match(STAMP)?.[0] ?? "";
    const rest = r.folder.slice(stamp.length).replace(/\s*\(\d+\)$/, "").trim();
    const messyFolder = rest !== "" && startAtLetter(rest) !== rest;
    if (to === from && !messyFolder) continue;
    items.push({ dir: r.dir, folder: r.folder, from, to, newFolder: [stamp, sanitizeFileName(to)].filter(Boolean).join(" ") });
  }
  return items;
}

/** The recordings under saveDir as planNameCleanup wants them. */
function readNameRecords(saveDir) {
  const out = [];
  let folders;
  try {
    folders = fs.readdirSync(saveDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const f of folders) {
    const dir = path.join(saveDir, f.name);
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
      const first = (Array.isArray(meta.transcript) ? meta.transcript : []).find((e) => !e.source && e.text);
      out.push({ dir, folder: f.name, title: meta.title, state: meta.state, participants: Array.isArray(meta.participants) ? meta.participants : [], firstText: first?.text ?? "" });
    } catch {
      // not a recording folder
    }
  }
  return out.sort((a, b) => a.folder.localeCompare(b.folder));
}

module.exports = { isGenericName, deriveTitle, shouldSplitOnNameChange, planNameCleanup, readNameRecords };
