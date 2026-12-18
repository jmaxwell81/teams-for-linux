"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { loadCandidates, matchAmong, LINK_LABELS } = require("./preMeetingBrief");
const { threadIdFromJoinUrl, isMeetingThread } = require("./meetingIdentity");

// Earlier recordings of the same meeting, for the viewer's "Earlier meetings in this series" list and the MCP tools. The same linking
// as the pre-meeting brief (preMeetingBrief.js matchKind): thread, series, subject, title, attendees.

const MAX_RELATED = 10;
const MAX_META = 64 * 1024 * 1024;

/** What links a recording to others: its title, people, calendar identity and meeting chat thread, read from meta.json. Null when unreadable. */
function identityOfRecording(dir) {
  try {
    const file = path.join(dir, "meta.json");
    if (fs.statSync(file).size > MAX_META) return null;
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    const c = m?.calendar && typeof m.calendar === "object" ? m.calendar : {};
    const threads = Array.isArray(m?.threads) ? m.threads.filter(isMeetingThread) : [];
    const threadId = threadIdFromJoinUrl(c.joinUrl) || (isMeetingThread(c.seriesKey) ? c.seriesKey : "") || threads[0] || "";
    return {
      title: typeof m?.title === "string" ? m.title : "",
      attendees: Array.isArray(m?.participants) ? m.participants.filter((p) => typeof p === "string") : [],
      before: Date.parse(m?.recordedAt ?? ""),
      calendar: { threadId, seriesKey: typeof c.seriesKey === "string" ? c.seriesKey : "", joinUrl: typeof c.joinUrl === "string" ? c.joinUrl : "", subject: typeof c.subject === "string" ? c.subject : "" },
    };
  } catch {
    return null;
  }
}

/** The result row for a match: how it was linked, in words. */
const row = (r) => ({ dir: r.dir, folder: r.folder, title: r.title, recordedAt: r.recordedAt, by: r.by, label: LINK_LABELS[r.by] ?? r.by, hasSummary: r.hasSummary });

/**
 * Earlier recordings linked to the recording in `dir`, strongest link first. Summaries are not required.
 * @returns {Array<{dir, folder, title, recordedAt, by, label, hasSummary}>}
 */
function relatedToRecording({ saveDir, dir, max = MAX_RELATED, candidates = null }) {
  const id = identityOfRecording(dir);
  if (!id) return [];
  return matchAmong(candidates ?? loadCandidates(saveDir), { ...id, before: Number.isFinite(id.before) ? id.before : Date.now(), exclude: dir, max, requireSummary: false }).map(row);
}

/**
 * Earlier recordings linked to an agenda or calendar event ({ subject, start, attendees, threadId, seriesKey, joinUrl }).
 * @returns {Array<{dir, folder, title, recordedAt, by, label, hasSummary}>}
 */
function relatedToEvent({ saveDir, event, max = MAX_RELATED, candidates = null }) {
  const calendar = { threadId: event.threadId || "", seriesKey: event.seriesKey || "", joinUrl: event.joinUrl || "", subject: event.subject || "" };
  return matchAmong(candidates ?? loadCandidates(saveDir), { title: event.subject, attendees: event.attendees ?? [], calendar, before: event.start, max, requireSummary: false }).map(row);
}

module.exports = { identityOfRecording, relatedToRecording, relatedToEvent, MAX_RELATED };
