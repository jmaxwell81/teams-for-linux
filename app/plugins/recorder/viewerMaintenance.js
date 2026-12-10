"use strict";

const { dialog } = require("electron");
const { isInsideSaveDir } = require("./search");
const { renameRecording } = require("./rename");
const { totalUsage, setStarred } = require("./retention");
const { planNameCleanup, readNameRecords } = require("./naming");

/**
 * The viewer's housekeeping calls: disk use, star, the retention prune and "Clean up names". Kept apart from viewerWindow.js's
 * own channels. Nothing here deletes or renames without a confirmation dialog the main process shows itself, and the lists
 * the page saw are never trusted: what is pruned or renamed is selected again at that moment.
 * @param {object} o
 * @param {{handle: Function}} o.ipc - the viewer's IPC scope
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => Electron.BrowserWindow | null} o.getWindow
 * @param {() => string} o.getSaveDir
 * @param {{getRetentionPlan: () => object, pruneNow: () => {pruned: number, bytes: number}}} o.retention
 */
function registerMaintenanceIpc({ ipc, fromViewer, getWindow, getSaveDir, retention }) {
  const confirm = async (message, detail, button) => {
    const win = getWindow();
    const res = await dialog.showMessageBox(win, { type: "warning", message, detail, buttons: ["Cancel", button], defaultId: 0, cancelId: 0, noLink: true });
    return res.response === 1;
  };

  // Disk use of the whole save folder and what the retention setting would remove (nothing is removed by asking).
  ipc.handle("plugin:recorder:local-viewer-maint-status", (event) => {
    if (!fromViewer(event)) return null;
    const plan = retention.getRetentionPlan();
    return { usage: totalUsage(getSaveDir()), retention: { days: plan.days, scope: plan.scope, auto: plan.auto, keepAudio: plan.keepAudio, count: plan.count, bytes: plan.bytes } };
  });

  // Star or unstar a finished recording; a starred one is exempt from the retention prune while recorder.retention.keepStarred is on.
  ipc.handle("plugin:recorder:local-viewer-star", (event, dir, starred) => {
    if (!fromViewer(event) || !isInsideSaveDir(getSaveDir(), dir)) return { ok: false, error: "unavailable" };
    return setStarred(dir, starred === true);
  });

  // Prune now: asks to confirm, then removes what the retention setting selects at this moment.
  ipc.handle("plugin:recorder:local-viewer-prune", async (event) => {
    if (!fromViewer(event)) return { ok: false, error: "unavailable" };
    const plan = retention.getRetentionPlan();
    if (plan.count === 0) return { ok: true, pruned: 0, bytes: 0 };
    const what = plan.scope === "folder" ? "recordings will be deleted completely" : plan.keepAudio ? "recordings will lose their screenshots" : "recordings will lose their audio and screenshots";
    if (!(await confirm(`Prune ${plan.count} recording${plan.count === 1 ? "" : "s"}?`, `${plan.count} ${what}. This cannot be undone.`, "Prune"))) return { ok: false, canceled: true };
    return { ok: true, ...retention.pruneNow() };
  });

  // The renames "Clean up names" would make: old and new title, and the new folder name. Changes nothing.
  ipc.handle("plugin:recorder:local-viewer-names-preview", (event) => {
    if (!fromViewer(event)) return [];
    return planNameCleanup(readNameRecords(getSaveDir())).map(({ dir, folder, from, to, newFolder }) => ({ dir, folder, from, to, newFolder }));
  });

  // Apply the chosen renames (title, files and folder, the same path as Rename). The plan is made again here; a dir that is not in it is ignored.
  ipc.handle("plugin:recorder:local-viewer-names-apply", async (event, dirs) => {
    if (!fromViewer(event) || !Array.isArray(dirs)) return { ok: false, error: "unavailable" };
    const wanted = new Set(dirs.filter((d) => typeof d === "string"));
    const items = planNameCleanup(readNameRecords(getSaveDir())).filter((i) => wanted.has(i.dir));
    if (items.length === 0) return { ok: true, renamed: 0, failed: 0 };
    if (!(await confirm(`Rename ${items.length} recording${items.length === 1 ? "" : "s"}?`, "Titles, files and folder names are changed to start with a letter.", "Rename"))) return { ok: false, canceled: true };
    let renamed = 0;
    for (const i of items) if (renameRecording(i.dir, i.to).ok) renamed++;
    return { ok: true, renamed, failed: items.length - renamed };
  });
}

module.exports = { registerMaintenanceIpc };
