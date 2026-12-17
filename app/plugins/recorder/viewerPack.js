"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { shell } = require("electron");
const { isInsideSaveDir } = require("./search");
const pack = require("./meetingPack");
const { normalizeRedact, createRedactor, redactFileName } = require("./redact");

/**
 * The viewer's "Share pack" calls (meetingPack.js). The recording is always the one this window was opened on, never a path
 * from the page; it must lie inside the save folder by its real path too. Every field of a request is checked by
 * normalizeOptions. Nothing is uploaded: the pack is written inside the recording's folder.
 * @param {object} o
 * @param {{handle: Function}} o.ipc - the viewer's IPC scope
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string|null} o.getFolder - the open recording
 * @param {() => string} o.getSaveDir
 * @param {() => string} o.getDefaultFormat - recorder.pack.defaultFormat
 * @param {() => {enabled: boolean, names: string[]}} [o.getRedact] - recorder.pack.redact and recorder.pack.redactNames
 * @param {(msg: object) => void} o.publish - AppBus publisher
 */
function registerPackIpc({ ipc, fromViewer, getFolder, getSaveDir, getDefaultFormat, getRedact = () => ({ enabled: false, names: [] }), publish }) {
  /** The open recording's folder when it really is inside the save folder (symlinks followed), else null. */
  const safeFolder = () => {
    const folder = getFolder();
    if (!folder || !isInsideSaveDir(getSaveDir(), folder)) return null;
    try {
      return isInsideSaveDir(fs.realpathSync(getSaveDir()), fs.realpathSync(folder)) ? folder : null;
    } catch {
      return null;
    }
  };
  const readMeta = (io) => {
    try {
      return JSON.parse(io.read("meta.json"));
    } catch {
      return null;
    }
  };

  // What the Share pack dialog offers for the open recording: which parts exist, every image (with a file: URL for its thumbnail) and the default format.
  ipc.handle("plugin:recorder:local-viewer-pack-info", (event) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const io = pack.folderIo(folder);
    const meta = readMeta(io);
    if (!meta) return { ok: false, error: "The recording could not be read." };
    const images = pack.listPackImages(meta).flatMap((i) => {
      const file = io.imagePath(i.file);
      return file ? [{ ...i, url: pathToFileURL(file).href }] : [];
    });
    const packDir = path.join(folder, pack.packDirName(folder));
    return {
      ok: true,
      title: String(meta.title ?? ""),
      hasSummary: Boolean(io.read("summary.md")?.trim()),
      hasNotes: Boolean(io.read("notes.md")?.replace(/^# [^\n]*\n+/, "").trim()),
      rows: Array.isArray(meta.transcript) ? meta.transcript.length : 0,
      durationMs: Number(meta.duration) || 0,
      images,
      defaultFormat: getDefaultFormat(),
      redactDefault: getRedact().enabled === true,
      redactNames: getRedact().names,
      packExists: fs.existsSync(packDir),
    };
  });

  // Create the pack (Markdown folder and/or PDF) inside the open recording's folder.
  ipc.handle("plugin:recorder:local-viewer-pack-create", async (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const meta = readMeta(pack.folderIo(folder));
    if (!meta) return { ok: false, error: "The recording could not be read." };
    const checked = pack.normalizeOptions(req, meta, getDefaultFormat(), getRedact().names);
    if (!checked.ok) return checked;
    const done = await pack.createPack({ folder, options: checked.options, publish });
    return done.ok ? { ok: true, packName: done.packName, hasMarkdown: done.hasMarkdown, hasPdf: done.hasPdf } : done;
  });

  // Count what "Hide sensitive details" would replace (per kind, with a few masked samples) before the pack is saved. Writes nothing.
  ipc.handle("plugin:recorder:local-viewer-pack-redact-preview", (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const meta = readMeta(pack.folderIo(folder));
    if (!meta) return { ok: false, error: "The recording could not be read." };
    const checked = pack.normalizeOptions(req, meta, getDefaultFormat(), getRedact().names);
    if (!checked.ok) return checked;
    return pack.previewRedaction({ folder, options: checked.options });
  });

  // Show the pack folder of the open recording in the file manager.
  ipc.handle("plugin:recorder:local-viewer-pack-open", (event) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const packDir = path.join(folder, pack.packDirName(folder));
    if (!fs.existsSync(packDir)) return { ok: false, error: "There is no pack yet. Create one first." };
    shell.openPath(packDir);
    return { ok: true };
  });

  // Open the mail client with a draft: subject is the meeting title, body the summary (cut short). No recipient. Only a mailto: link is ever opened.
  ipc.handle("plugin:recorder:local-viewer-pack-email", async (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const io = pack.folderIo(folder);
    const meta = readMeta(io);
    const summary = io.read("summary.md")?.trim();
    if (!meta || !summary) return { ok: false, error: "There is no summary yet to put in the email." };
    const rd = req?.redact ? createRedactor(normalizeRedact(req.redact, getRedact().names)) : null; // the draft follows the dialog's "Hide sensitive details"
    const { url, truncated } = pack.buildMailto(rd ? { title: rd.text(meta.title), summary: rd.text(summary), folderName: redactFileName(rd, path.basename(folder)) } : { title: meta.title, summary, folderName: path.basename(folder) });
    if (!pack.isMailtoUrl(url)) return { ok: false, error: "unavailable" };
    try {
      await shell.openExternal(url);
      return { ok: true, truncated };
    } catch {
      return { ok: false, error: "No email program could be opened." };
    }
  });
}

module.exports = { registerPackIpc };
