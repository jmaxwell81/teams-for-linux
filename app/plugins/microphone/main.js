"use strict";

/**
 * Entry of the built-in Microphone plugin. The page-side tool (renderer/microphoneFilter.js) picks the
 * noise-suppressed input and reports which one it chose; this shows it as a line in the tray tooltip.
 */
exports.activate = (ctx) => {
  ctx.core.ipc.on("plugin:microphone:status", (_event, status) => {
    const label = typeof status?.device === "string" ? status.device.slice(0, 120) : "";
    let text = "";
    if (status?.mode === "device" && label) text = `Microphone: ${label} (filtered)`;
    else if (status?.mode === "builtin") text = "Microphone: built-in noise suppression";
    ctx.ui.statusLine(text);
  });
};
