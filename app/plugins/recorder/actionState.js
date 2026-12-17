"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./session");
const { extractItems } = require("./actionItems");
const { isInsideSaveDir } = require("./search");

/**
 * Which action items of a recording are ticked off, in actions.json beside summary.md:
 * { version: 1, items: [{ id, done, doneAt, snoozedUntil? }] }. The id is itemKey() of the item's task, so a re-summary keeps
 * the state of items whose text did not change. Only items that are done or snoozed are stored.
 */
const STATE_FILE = "actions.json";
const MAX_ENTRIES = 500;
const ID_RE = /^[0-9a-f]{12}(?:-\d{1,3})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The recording folder as a real path when it is inside the save folder (symlinks resolved on both sides), else null. */
function realFolder(saveDir, folder) {
  try {
    if (typeof folder !== "string" || !folder) return null;
    const real = fs.realpathSync(folder);
    return isInsideSaveDir(fs.realpathSync(saveDir), real) && fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/** @returns {Map<string, {id: string, done: boolean, doneAt: string, snoozedUntil?: string}>} an unreadable or damaged file gives an empty map */
function readState(folder) {
  const map = new Map();
  try {
    const data = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), "utf8"));
    for (const e of Array.isArray(data?.items) ? data.items : []) {
      if (typeof e?.id !== "string" || !ID_RE.test(e.id)) continue;
      const entry = { id: e.id, done: e.done === true, doneAt: typeof e.doneAt === "string" ? e.doneAt.slice(0, 40) : "" };
      if (typeof e.snoozedUntil === "string" && DATE_RE.test(e.snoozedUntil)) entry.snoozedUntil = e.snoozedUntil;
      map.set(e.id, entry);
    }
  } catch {
    // no state yet
  }
  return map;
}

/** Items with their saved state merged in: done, doneAt, snoozedUntil. */
function withState(items, state) {
  return items.map((i) => {
    const s = state.get(i.id);
    return { ...i, done: s?.done === true, doneAt: s?.done ? s.doneAt : "", snoozedUntil: s?.snoozedUntil ?? "" };
  });
}

/** The recording's date for resolving relative due dates (meta.json), or null. */
/** The yyyy-mm-dd a recording folder's name starts with, or null. */
const nameDate = (folder) => /^(\d{4}-\d{2}-\d{2})/.exec(path.basename(folder))?.[1] ?? null;

function recordedAtOf(folder) {
  return itemOptions(folder).recordedAt;
}

/** What extractItems needs about a recording: when it happened and who was in it. Every caller uses this, so ids agree. */
function itemOptions(folder) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
    return { recordedAt: meta.recordedAt ?? meta.startTime ?? nameDate(folder), participants: Array.isArray(meta.participants) ? meta.participants.filter((p) => typeof p === "string") : null };
  } catch {
    return { recordedAt: nameDate(folder), participants: null };
  }
}

/** The recording's action items with their state; throws when there is no summary.md. */
function loadItems(folder) {
  const summary = fs.readFileSync(path.join(folder, "summary.md"), "utf8");
  return withState(extractItems(summary, itemOptions(folder)), readState(folder));
}

/**
 * Tick an item off (or back on), or snooze it. The folder is checked against the save folder here; `id` must be an item of
 * the folder's current summary, so nothing the page invents reaches the file.
 * @param {string} saveDir
 * @param {string} folder
 * @param {string} id
 * @param {{done?: boolean, snoozedUntil?: string}} patch - snoozedUntil "" clears a snooze
 * @param {number} [now]
 * @returns {{ok: boolean, error?: string, done?: boolean, doneAt?: string}}
 */
function setItemState(saveDir, folder, id, patch, now = Date.now()) {
  const real = realFolder(saveDir, folder);
  if (!real) return { ok: false, error: "unavailable" };
  if (typeof id !== "string" || !ID_RE.test(id)) return { ok: false, error: "Unknown action item." };
  if (patch?.snoozedUntil && !(typeof patch.snoozedUntil === "string" && DATE_RE.test(patch.snoozedUntil))) return { ok: false, error: "Bad date." };
  let known;
  try {
    known = extractItems(fs.readFileSync(path.join(real, "summary.md"), "utf8"), itemOptions(real)).some((i) => i.id === id);
  } catch {
    known = false;
  }
  if (!known) return { ok: false, error: "Unknown action item." };
  const state = readState(real);
  const entry = { ...(state.get(id) ?? { id, done: false, doneAt: "" }) };
  if (typeof patch?.done === "boolean") {
    entry.done = patch.done;
    entry.doneAt = patch.done ? new Date(now).toISOString() : "";
  }
  if (typeof patch?.snoozedUntil === "string") {
    if (patch.snoozedUntil) entry.snoozedUntil = patch.snoozedUntil;
    else delete entry.snoozedUntil;
  }
  if (entry.done || entry.snoozedUntil) state.set(id, entry);
  else state.delete(id);
  const items = [...state.values()].slice(-MAX_ENTRIES).map((e) => ({ id: e.id, done: e.done, doneAt: e.doneAt, ...(e.snoozedUntil ? { snoozedUntil: e.snoozedUntil } : {}) }));
  try {
    writeFileAtomic(path.join(real, STATE_FILE), JSON.stringify({ version: 1, items }, null, 2));
  } catch (error) {
    console.warn("[Recorder] Could not save action item state", { code: error.code });
    return { ok: false, error: "Could not save." };
  }
  return { ok: true, done: entry.done, doneAt: entry.doneAt };
}

module.exports = { itemOptions, STATE_FILE, realFolder, readState, withState, loadItems, recordedAtOf, setItemState };
