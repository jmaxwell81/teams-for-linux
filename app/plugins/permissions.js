"use strict";

// Permission names a manifest may declare, and the grant tokens they expand to.
// A grant token is a string: "secrets", "network:api.example.com", "networkPost:api.example.com".
// plugins.<id>.granted holds the tokens the user accepted.

const PERMISSIONS = {
  network: "Make HTTPS GET requests to the listed hosts",
  secrets: "Store encrypted secrets (system keyring) of its own",
  storage: "Keep files in its own data folder",
  notifications: "Show desktop notifications",
  "ui.panel": "Show a docked side panel with an edge handle",
  "ui.tray": "Add entries to the Plugins menu (app menu and tray) and a tray tooltip line",
  "ui.contextMenu": "Add entries to the right-click menu of the Teams page",
  "teams.paste": "Paste text into the Teams compose box (never sends)",
  "teams.search": "Open Teams search with text (never submits)",
  "teams.focus": "Move focus to the Teams page",
  "state.read": "Read the states other plugins report (ok, warn, ... and their text)",
  "renderer.inject": "Run a script inside the Teams page (sees what the page sees)",
  cli: "Handle its own command-line flags (built-in plugins only)",
  core: "Use the app's internal services: the window, settings, main-process IPC (built-in plugins only)",
};

// Never grantable to a plugin the user installs: only a manifest inside the app may declare these.
const BUILTIN_ONLY = new Set(["cli", "core"]);

/** Tokens a manifest needs granted before it may run. */
function requiredTokens(manifest) {
  const tokens = new Set(manifest.permissions);
  for (const host of manifest.network ?? []) tokens.add(`network:${host}`);
  for (const { host } of manifest.networkPost ?? []) tokens.add(`networkPost:${host}`);
  return [...tokens].sort();
}

/** Required tokens that are not in `granted`. Empty means the plugin may run. */
function missingTokens(manifest, granted) {
  const have = new Set(Array.isArray(granted) ? granted : []);
  return requiredTokens(manifest).filter((t) => !have.has(t));
}

/** Lines for the install / enable prompt. */
function describeTokens(manifest) {
  const lines = [];
  for (const p of manifest.permissions) {
    if (p === "network") continue;
    lines.push({ token: p, text: PERMISSIONS[p] });
  }
  for (const host of manifest.network ?? []) lines.push({ token: `network:${host}`, text: `Read from https://${host} (GET)` });
  for (const { host, reason } of manifest.networkPost ?? []) lines.push({ token: `networkPost:${host}`, text: `Send data (POST) to https://${host}: ${reason}` });
  return lines;
}

module.exports = { PERMISSIONS, BUILTIN_ONLY, requiredTokens, missingTokens, describeTokens };
