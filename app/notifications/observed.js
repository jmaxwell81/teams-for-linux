"use strict";

const MAX_TITLE = 300;
const MAX_BODY = 4000;

/**
 * Every notification Teams raises is reported once by the preload (any method: web, custom or electron) and re-emitted
 * as the app event `teams-notification-observed` { title, body, type, sender? }. Separate from `teams-notification`
 * (electron method only, emitted by NotificationService), so the existing consumers are unchanged and nothing is
 * emitted twice. Listeners must not log the text.
 */
function registerNotificationObserved({ ipcMain, app }) {
  // A notification Teams raised in the page, reported by the preload whichever method shows it (fire and forget).
  ipcMain.on("teams-notification-observed", (_event, n) => {
    if (!n || typeof n !== "object") return;
    const out = { title: String(n.title ?? "").slice(0, MAX_TITLE), body: String(n.body ?? "").slice(0, MAX_BODY), type: String(n.type ?? "").slice(0, 40) };
    if (typeof n.sender === "string" && n.sender) out.sender = n.sender.slice(0, MAX_TITLE);
    app.emit("teams-notification-observed", out);
  });
}

module.exports = { registerNotificationObserved };
