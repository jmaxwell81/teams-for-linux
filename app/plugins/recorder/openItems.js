"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { extractItems } = require("./actionItems");
const { itemOptions, readState, withState } = require("./actionState");

/**
 * Every open action item across the recordings under a save folder: newest recording first, bounded, and cached per folder
 * until summary.md, meta.json or actions.json changes (compared by modification time), so a digest or the viewer's list
 * does not re-read hundreds of summaries each time.
 */
const MAX_FOLDERS = 300;
const MAX_ITEMS = 500;
const cache = new Map(); // dir -> { key, title, recordedAt, items }

const mtime = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

const pad = (n) => String(n).padStart(2, "0");
/** Local calendar date as yyyy-mm-dd. */
const isoDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** A file's size, 0 when it is missing: part of the cache key, because a coarse clock can give two writes one mtime. */
const size = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

function readFolder(dir, name) {
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  } catch {
    // the folder name still dates it
  }
  const options = itemOptions(dir); // the same options every other caller uses, so an item has the same id everywhere
  const recordedAt = typeof meta.recordedAt === "string" && meta.recordedAt ? meta.recordedAt : (options.recordedAt ? String(options.recordedAt) : "");
  const all = withState(extractItems(fs.readFileSync(path.join(dir, "summary.md"), "utf8"), options), readState(dir));
  return { title: String(meta.title || name).slice(0, 200), recordedAt, items: all.filter((i) => !i.done) };
}

/**
 * @param {{saveDir: string, maxFolders?: number, maxItems?: number}} o
 * @returns {Array<{dir: string, folder: string, title: string, recordedAt: string, id: string, task: string, owner: string, due: string, dueText: string, snoozedUntil: string}>}
 *   open (not ticked) items, newest recording first, in the order they are written in each summary
 */
function listOpenItems({ saveDir, maxFolders = MAX_FOLDERS, maxItems = MAX_ITEMS }) {
  let folders;
  try {
    folders = fs.readdirSync(saveDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  folders.sort((a, b) => b.name.localeCompare(a.name)); // names start with the date: newest first
  const out = [];
  const seen = new Set();
  for (const f of folders.slice(0, maxFolders)) {
    const dir = path.join(saveDir, f.name);
    const summaryTime = mtime(path.join(dir, "summary.md"));
    if (!summaryTime) continue;
    seen.add(dir);
    const key = `${summaryTime}:${mtime(path.join(dir, "meta.json"))}:${mtime(path.join(dir, "actions.json"))}:${size(path.join(dir, "summary.md"))}:${size(path.join(dir, "actions.json"))}`;
    let entry = cache.get(dir);
    if (entry?.key !== key) {
      try {
        entry = { key, ...readFolder(dir, f.name) };
      } catch {
        continue;
      }
      cache.set(dir, entry);
    }
    for (const i of entry.items) {
      out.push({ dir, folder: f.name, title: entry.title, recordedAt: entry.recordedAt, id: i.id, task: i.task, owner: i.owner, due: i.due, dueText: i.dueText, snoozedUntil: i.snoozedUntil });
      if (out.length >= maxItems) break;
    }
    if (out.length >= maxItems) break;
  }
  for (const dir of cache.keys()) if (!seen.has(dir) && path.dirname(dir) === path.resolve(saveDir)) cache.delete(dir);
  return out;
}

const GROUPS = [
  ["overdue", "Overdue"],
  ["today", "Due today"],
  ["week", "This week"],
  ["later", "Later"],
  ["none", "No date"],
];

/**
 * Sort open items into overdue, due today, this week (up to Sunday), later and no date. Dated groups run earliest due
 * first, then newest recording; the undated group keeps the newest-recording-first order.
 * @param {Array<{due: string}>} items
 * @param {number} [now]
 */
function groupOpenItems(items, now = Date.now()) {
  const today = isoDay(now);
  const d = new Date(now);
  const toSunday = (7 - d.getDay()) % 7;
  const weekEnd = isoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + toSunday).getTime());
  const groups = Object.fromEntries(GROUPS.map(([key]) => [key, []]));
  for (const i of items) {
    const key = !i.due ? "none" : i.due < today ? "overdue" : i.due === today ? "today" : i.due <= weekEnd ? "week" : "later";
    groups[key].push(i);
  }
  for (const key of ["overdue", "today", "week", "later"]) groups[key].sort((a, b) => a.due.localeCompare(b.due));
  return GROUPS.map(([key, label]) => ({ key, label, items: groups[key] }));
}

/** Counts for a digest: open, overdue, due today. Snoozed items (snoozedUntil today or later) do not count. */
function countOpenItems(items, now = Date.now()) {
  const today = isoDay(now);
  const live = items.filter((i) => !i.snoozedUntil || i.snoozedUntil < today);
  return { open: live.length, overdue: live.filter((i) => i.due && i.due < today).length, today: live.filter((i) => i.due === today).length };
}

module.exports = { listOpenItems, groupOpenItems, countOpenItems, isoDay };
