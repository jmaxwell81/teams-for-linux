"use strict";

const fs = require("node:fs");
const { isInsideSaveDir } = require("./search");
const chapters = require("./chapters");

/**
 * The viewer's chapter calls (chapters.js). The recording is always the one this window was opened on, never a path from the page,
 * and it must lie inside the save folder by its real path too.
 * @param {object} o
 * @param {{handle: Function}} o.ipc - the viewer's IPC scope
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string|null} o.getFolder - the open recording
 * @param {() => string} o.getSaveDir
 * @param {((folder: string, opts: {force: boolean}) => Promise<object>)|null} o.make - RecorderManager.generateChapters, null without a summary model
 */
function registerChaptersIpc({ ipc, fromViewer, getFolder, getSaveDir, make }) {
  const safeFolder = () => {
    const folder = getFolder();
    if (!folder || !isInsideSaveDir(getSaveDir(), folder)) return null;
    try {
      return isInsideSaveDir(fs.realpathSync(getSaveDir()), fs.realpathSync(folder)) ? folder : null;
    } catch {
      return null;
    }
  };

  // Make chapters for the open recording with the summary model. force true replaces chapters the user edited; otherwise they are kept.
  ipc.handle("plugin:recorder:local-viewer-chapters-make", async (event, force) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder || !make) return { ok: false, error: "unavailable" };
    const res = await make(folder, { force: force === true, priority: 1 });
    return res.ok ? { ok: true, chapters: res.chapters, kept: res.kept === true } : { ok: false, error: res.error };
  });

  // Save the user's edited chapter list (renamed, deleted) for the open recording; checked like the model's answer.
  ipc.handle("plugin:recorder:local-viewer-chapters-save", (event, list) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    return chapters.saveEdited(folder, list);
  });
}

module.exports = { registerChaptersIpc };
