"use strict";

const { parseCallback, REDIRECT_URI } = require("./oauth");

const TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Opens a dedicated window on the instance's OAuth sign-in page (so SSO and MFA
 * work) and resolves with the code once the instance redirects to the
 * registered redirect URI. The redirect is cancelled before it is sent, so no
 * server needs to listen and the code never reaches the network.
 *
 * @returns {Promise<{code: string} | {error: string}>}
 */
function signInWindow({ BrowserWindow, partition, url, state, redirectUri = REDIRECT_URI, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve) => {
    let done = false;
    const win = new BrowserWindow({
      width: 960,
      height: 720,
      title: "Sign in to ServiceNow",
      autoHideMenuBar: true,
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.destroy();
      resolve(result);
    };
    const catchRedirect = (event, target) => {
      const parsed = parseCallback(target, state, redirectUri);
      if (!parsed) return;
      event.preventDefault();
      finish(parsed);
    };
    const timer = setTimeout(() => finish({ error: "the sign-in window timed out" }), timeoutMs);
    win.webContents.on("will-redirect", (event, target) => catchRedirect(event, target ?? event.url));
    win.webContents.on("will-navigate", (event, target) => catchRedirect(event, target ?? event.url));
    win.on("closed", () => finish({ error: "the sign-in window was closed" }));
    win.loadURL(url).catch(() => {}); // an aborted load after the redirect is expected
  });
}

module.exports = { signInWindow };
