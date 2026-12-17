"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { extractItems } = require("./actionItems");

// Payloads the recorder publishes on AppBus (spec: docs-site/docs/development/appbus-spec.md, "Recorder events").
// Only names and titles that the user's own apps already hold; never transcript text.

const cut = (v, n) => String(v ?? "").slice(0, n);

/** Action items from the "## Action Items" section of a summary.md (see actionItems.js); owner "" when unassigned, due as an ISO date when one could be worked out. */
function parseActionItems(markdown, recordedAt = null, participants = null) {
  return extractItems(markdown, { recordedAt, participants })
    .slice(0, 50)
    .map((i) => ({ owner: cut(i.owner, 100), task: cut(i.task, 500), due: cut(i.due || i.dueText, 100) }));
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

const base = (folder) => path.basename(String(folder ?? ""));

function recordingStarted({ title, startedAt, folder }) {
  const data = { title: cut(title, 200), startedAt: Number(startedAt) || 0 };
  if (folder) data.folder = base(folder);
  return { type: "recorder.recording.started", data };
}

/** From the saved meta.json; null when it cannot be read. */
function recordingEnded(folder) {
  const meta = readJson(path.join(String(folder ?? ""), "meta.json"));
  if (!meta) return null;
  const rows = Array.isArray(meta.transcript) ? meta.transcript.length : 0;
  const participants = (Array.isArray(meta.participants) ? meta.participants : []).filter((p) => typeof p === "string" && p).slice(0, 100).map((p) => cut(p, 200));
  return {
    type: "recorder.recording.ended",
    data: { folder: base(folder), title: cut(meta.title, 200), startedAt: Number(meta.startTime) || 0, endedAt: Number(meta.endTime) || 0, participants, rows },
  };
}

function summaryReady(folder) {
  const file = path.join(String(folder ?? ""), "summary.md");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // the path is still worth sending
  }
  const meta = readJson(path.join(String(folder ?? ""), "meta.json"));
  const data = { folder: base(folder), title: cut(meta?.title, 200), summaryPath: file };
  const actionItems = parseActionItems(text, meta?.recordedAt, Array.isArray(meta?.participants) ? meta.participants : null);
  if (actionItems.length > 0) data.actionItems = actionItems;
  return { type: "recorder.summary.ready", data };
}

const summaryFailed = (folder, error) => ({ type: "recorder.summary.failed", data: { folder: base(folder), error: cut(error, 200) } });

/** A meeting pack was written inside the recording's folder (meetingPack.js). `folder` is the recording folder's name, never a path. */
const packReady = ({ title, folder, hasPdf }) => ({ type: "recorder.pack.ready", data: { title: cut(title, 200), folder: base(folder), hasPdf: hasPdf === true } });

module.exports = { parseActionItems, recordingStarted, recordingEnded, summaryReady, summaryFailed, packReady };
