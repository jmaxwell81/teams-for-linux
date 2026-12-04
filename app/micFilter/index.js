const { ipcMain } = require("electron");

/**
 * Shows which microphone filter Teams ended up with (see
 * browser/tools/microphoneFilter.js) as a line in the tray tooltip.
 *
 * @param {() => ({ setStatusLine: (key: string, text: string) => void } | null | undefined)} getTray
 */
function registerMicFilterStatus(getTray) {
  // The renderer reports which microphone mode/device it chose for getUserMedia.
  ipcMain.on("mic-filter-status", (_event, status) => {
    const label = typeof status?.device === "string" ? status.device.slice(0, 120) : "";
    let text = "";
    if (status?.mode === "device" && label) text = `Microphone: ${label} (filtered)`;
    else if (status?.mode === "builtin") text = "Microphone: built-in noise suppression";
    getTray()?.setStatusLine("microphone", text);
  });
}

module.exports = { registerMicFilterStatus };
