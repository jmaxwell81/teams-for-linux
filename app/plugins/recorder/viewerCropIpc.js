"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { nativeImage } = require("electron");
const { isInsideSaveDir } = require("./search");
const crop = require("./viewerCrop");

/**
 * The viewer's "Crop screenshots" calls (viewerCrop.js). The recording is always the one this window was opened on, never a path
 * from the page; it must lie inside the save folder by its real path too. The page sends a scope, image names and a rectangle in
 * fractions; every one is checked again in viewerCrop.js.
 * @param {object} o
 * @param {{handle: Function}} o.ipc - the viewer's IPC scope
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string|null} o.getFolder - the open recording
 * @param {() => string} o.getSaveDir
 */
function registerCropIpc({ ipc, fromViewer, getFolder, getSaveDir }) {
  const safeFolder = () => {
    const folder = getFolder();
    if (!folder || !isInsideSaveDir(getSaveDir(), folder)) return null;
    try {
      return isInsideSaveDir(fs.realpathSync(getSaveDir()), fs.realpathSync(folder)) ? folder : null;
    } catch {
      return null;
    }
  };

  // What the Crop screenshots dialog offers for the open recording: every screenshot (kind, time, file: URL with a cache-busting
  // version, whether a backup exists) and the number of logged crops.
  ipc.handle("plugin:recorder:local-viewer-crop-info", (event) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    const info = crop.cropInfo({ folder, saveDir: getSaveDir() });
    if (!info.ok) return info;
    const images = info.images.map((i) => {
      const file = path.join(folder, i.file);
      let v = 0;
      try {
        v = Math.round(fs.statSync(file).mtimeMs);
      } catch {
        // keep 0
      }
      return { ...i, url: `${pathToFileURL(file).href}?v=${v}` };
    });
    return { ...info, images };
  });

  // Crop the screenshots of a scope (all, timed, manual, selected, time range) to one rectangle given as fractions of the image.
  // Originals are copied to originals/ once before the first change. Answers { cropped, skipped, failed }.
  ipc.handle("plugin:recorder:local-viewer-crop-apply", async (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    return crop.applyCrop({ folder, saveDir: getSaveDir(), req, createFromBuffer: (buf) => nativeImage.createFromBuffer(buf) });
  });

  // Copy the backed-up originals of a scope back over the cropped images. Answers { restored, skipped, failed }.
  ipc.handle("plugin:recorder:local-viewer-crop-restore", async (event, req) => {
    const folder = safeFolder();
    if (!fromViewer(event) || !folder) return { ok: false, error: "unavailable" };
    return crop.restoreOriginals({ folder, saveDir: getSaveDir(), req });
  });
}

module.exports = { registerCropIpc };
