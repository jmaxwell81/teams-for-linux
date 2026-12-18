"use strict";

const fs = require("node:fs");
const { isInsideSaveDir } = require("./search");
const { relatedToRecording } = require("./relatedMeetings");

/**
 * The viewer's "Earlier meetings in this series" call. The recording is always the one this window was opened on, never a path from
 * the page, and it must lie inside the save folder by its real path too.
 * @param {object} o
 * @param {{handle: Function}} o.ipc - the viewer's IPC scope
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string|null} o.getFolder - the open recording
 * @param {() => string} o.getSaveDir
 */
function registerRelatedIpc({ ipc, fromViewer, getFolder, getSaveDir }) {
  // Earlier recordings linked to the open one (same meeting chat, series, subject, title or people), strongest link first.
  ipc.handle("plugin:recorder:local-viewer-related", (event) => {
    const folder = getFolder();
    if (!fromViewer(event) || !folder || !isInsideSaveDir(getSaveDir(), folder)) return { ok: false, error: "unavailable" };
    try {
      if (!isInsideSaveDir(fs.realpathSync(getSaveDir()), fs.realpathSync(folder))) return { ok: false, error: "unavailable" };
      return { ok: true, items: relatedToRecording({ saveDir: getSaveDir(), dir: folder }) };
    } catch {
      return { ok: false, error: "unavailable" };
    }
  });
}

module.exports = { registerRelatedIpc };
