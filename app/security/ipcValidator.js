/**
 * IPC Security Validation Module
 * 
 * Provides security validation for IPC channels as a compensating control
 * for disabled contextIsolation and sandbox features.
 */

const path = require('node:path');
const { fileURLToPath } = require('node:url');

// Allowlist of legitimate IPC channels used by Teams for Linux
const allowedChannels = new Set([
  // Core application channels
  'config-file-changed',
  'config-changed',
  'get-config',
  'get-system-idle-state',

  // Zoom and display controls
  'get-zoom-level',
  'save-zoom-level',
  // Integrated title bar: renderer reports the Teams top bar's height and colour
  'title-bar-overlay-update',
  
  // Screen sharing and desktop capture (sorted alphabetically)
  'cancel-desktop-media',
  'choose-desktop-media',
  'close-view',
  'desktop-capturer-get-sources',
  'get-screen-sharing-displays',
  'get-screen-sharing-status',
  'resize-preview-window',
  // main → renderer only (webContents.postMessage); not gated by this validator,
  // listed here so the allowlist stays authoritative per AGENTS.md.
  'screen-share-port',
  'screen-sharing-started',
  'screen-sharing-stopped',
  'select-source',
  'selected-source',
  'source-selected',
  'stop-screen-sharing-from-thumbnail',
  
  // Notifications and user interaction
  'play-notification-sound',
  'show-notification',
  // main -> renderer only (webContents.send to the renderer that created the
  // notification). Not gated by this validator, which wraps ipcMain
  // handle/on/once only; listed so the allowlist stays authoritative. No
  // ipcMain handler exists for either, so these entries grant a renderer nothing.
  'notification-closed',
  'notification-clicked',
  'notification-show-toast',
  'notification-toast-click',
  // Handled per toast on its own webContents.ipc, not ipcMain.
  'notification-toast-ready',
  // Multi-account: a user click on a `web`-method toast, reported by the
  // raising renderer so main can bring that profile forward (sender-resolved).
  'notification-web-clicked',
  'user-status-changed',
  'set-badge-count',
  'tray-update',
  'dock-icon-update',

  // Call management (sorted alphabetically)
  'call-connected',
  'call-disconnected',
  'incoming-call-action',
  'incoming-call-created',
  'incoming-call-ended',
  'incoming-call-toast-ready',

  // Media status (camera/microphone)
  'camera-state-changed',
  'microphone-state-changed',

  // Scheduled-meeting-start toast detection for MQTT (#2587)
  'meeting-started',

  // Call participants and who is speaking, for the opt-in D-Bus Control API
  'call-participants-changed',
  
  // Authentication and forms
  'submitForm',
  
  // Settings management
  'get-teams-settings',
  'set-teams-settings',
  
  // Custom stickers
  'get-sticker-list',
  'import-sticker-url',
  'delete-sticker',
  
  // Navigation controls
  'navigate-back',
  'navigate-forward',
  'get-navigation-state',
  'navigation-state-changed',

  // Microsoft Graph API integration
  'graph-api-get-user-profile',
  'graph-api-get-calendar-events',
  'graph-api-get-calendar-view',
  'graph-api-create-calendar-event',
  'graph-api-get-mail-messages',
  'graph-api-search-people',
  'graph-api-send-chat-message',

  // Join meeting dialog
  'join-meeting-submit',
  'join-meeting-cancel',

  // Quick Chat modal
  'quick-chat:hide',

  // Microphone filter tool: which noise-suppressed input it chose (tray tooltip).
  'mic-filter-status',

  // Plugin panels (app/plugins): the panel page calls its own plugin's channels, named plugin:<id>:<name> and
  // added at run time by registerPluginChannel below; these fixed ones are the page's panel controls and the
  // edge handle. Each handler checks that the sender is that plugin's own panel or handle.
  'plugin-panel:hide',
  'plugin-panel:set-pinned',
  'plugin-panel:get-pinned',
  'plugin-panel:set-width',
  'plugin-handle:ready',
  'plugin-handle:open',
  // main -> plugin page only (webContents.send); not gated, listed so the allowlist stays authoritative.
  'plugin-event',
  'plugin-handle-state',

  // Live transcript panel (recorder.livePanel): its page and edge handle are local files; the handlers check the
  // sender is that panel. `recorder-live:state` and `recorder-live:handle-state` are main -> page (not gated).
  'recorder-live:get-state',
  'recorder-live:state',
  'recorder-live:toggle',
  'recorder-live:set-option',
  'recorder-live:open-folder',
  'recorder-live:open-transcript',
  'recorder-live:catch-up',
  'recorder-live:set-pinned',
  'recorder-live:set-width',
  'recorder-live:hide',
  'recorder-live:handle-state',
  'recorder-live:handle-ready',
  'recorder-live:handle-open',

  // ServiceNow panel (servicenow.enabled): the panel page, a local file, reads state and asks the
  // main process to copy, insert or search; `servicenow:state` is main -> panel (not gated).
  'servicenow:get-state',
  'servicenow:state',
  'servicenow:refresh',
  'servicenow:signin',
  'servicenow:handle-state',
  'servicenow:handle-ready',
  'servicenow:handle-open',
  'servicenow:set-pinned',
  'servicenow:set-width',
  'servicenow:hide',
  'servicenow:copy',
  'servicenow:insert',
  'servicenow:search-teams',
  'servicenow:search',
  'servicenow:open',
  'servicenow:open-settings',
  'servicenow:group-tickets',

  // Meeting recorder (recorder.enabled). The captionRecorder renderer tool
  // registers itself and reports caption/chat rows, the meeting title and
  // call start/end; main answers with `recorder:command` (send direction, not
  // gated; listed so the allowlist stays authoritative).
  'recorder:register',
  'recorder:captions',
  'recorder:chat',
  'recorder:target-status',
  'recorder:call-signal',
  // Chat archive ("Archive this chat"): the renderer scrolls the open chat back and reports it.
  'recorder:archive-command',
  'recorder:archive-start',
  'recorder:archive-batch',
  'recorder:archive-progress',
  'recorder:archive-done',
  // In-page "Save chat" button: ready/save/cancel/open go renderer -> main; config and state come back.
  'recorder:chat-button-ready',
  'recorder:chat-button-config',
  'recorder:chat-save',
  'recorder:chat-save-cancel',
  'recorder:chat-save-open',
  'recorder:chat-save-state',
  'recorder:meta',
  'recorder:audio-chunk',
  'recorder:asr-chunk',
  'recorder:command',
  // Recording viewer window (app/plugins/recorder/viewer). Reads a saved recording and
  // searches the others; only that local page may use them (appPageOnlyChannels).
  'recorder:viewer-load',
  'recorder:viewer-search',
  'recorder:viewer-list',
  'recorder:viewer-home',
  'recorder:viewer-open',
  'recorder:viewer-reveal',
  'recorder:viewer-summarize',
  // Teams II settings window (app/settings): reads the option schema and saved
  // values, saves validated changes to config.json, asks for a relaunch. App
  // pages only: a Teams page must never be able to rewrite the config.
  'teams2-settings:load',
  'teams2-settings:save',
  // main -> renderer only (scroll to a section); not gated, listed for the authoritative allowlist.
  'teams2-settings:goto',
  'teams2-settings:restart',
  'teams2-settings:import-monitor',
  'teams2-settings:export-monitor',
  'teams2-settings:test-instance',
  'teams2-settings:auth-status',
  'teams2-settings:secret-set',
  'teams2-settings:secret-clear',
  'teams2-settings:oauth-signin',
  'teams2-settings:oauth-signout',
  'teams2-settings:test-auth',
  'teams2-settings:plugins-list',
  'teams2-settings:plugins-set-enabled',
  'teams2-settings:plugins-stage',
  'teams2-settings:plugins-commit',
  'teams2-settings:plugins-cancel',
  'teams2-settings:plugins-remove',
  'teams2-settings:plugins-reveal',

  // Renderer-side error forwarding (registered in app/browser/preload.js)
  'unhandled-rejection',
  'window-error',

  // Multi-account profile switcher (ADR-020 Phase 1).
  // Handlers are registered only when `multiAccount.enabled === true`;
  // listing them here keeps the allowlist authoritative for the channels
  // the feature uses end-to-end.
  'profile-list',
  'profile-get-active',
  'profile-switch',
  'profile-add',
  'profile-update',
  'profile-remove',

  // Add-profile dialog (Phase 1c.2). Same `ipcMain.on` shape as
  // `join-meeting-*`; submit forwards the form record to
  // `ProfilesManager.add()`, cancel destroys the dialog.
  'add-profile-submit',
  'add-profile-cancel',

  // WebAuthn / FIDO2 security key support
  'webauthn:create',
  'webauthn:get',
  'webauthn:pin-submit',
  'webauthn:pin-cancel',
  'webauthn:touch-cancel',

  // Shared secure-prompt dialog (smartcard / PKCS#11 client-certificate PIN)
  'secure-prompt:submit',
  'secure-prompt:cancel',

  // Manage-profiles dialog (Phase 1c.2). Inline rename forwards to
  // `ProfilesManager.update()`; remove triggers a native confirmation
  // before calling `ProfilesManager.remove()`. Close dismisses the
  // dialog. State pushes flow main → renderer over `manage-profile-state`
  // (no allowlist needed for that direction).
  'manage-profile-rename',
  // Pin/unpin toggle (Phase 1c.2 shortcuts). Forwards to
  // `ProfilesManager.update(id, { pinned })`; main enforces the max-5 cap
  // (the Ctrl+Alt+1…5 shortcut slots) and rejects past it.
  'manage-profile-pin',
  // Per-profile notification/sound toggles (Phase 2). Forwards to
  // `ProfilesManager.update(id, { disableNotifications, muted })`.
  'manage-profile-notifications',
  'manage-profile-remove',
  'manage-profile-close',

  // Bottom-left switcher pill (Phase 1c.2). The pill reuses the
  // `profile-list` / `profile-get-active` / `profile-switch` channels above
  // for its data; these are the pill-specific additions. open-add/open-manage
  // open the existing dialogs (handled in `Menus`); set-expanded grows the view
  // to full-window while the dropdown is open (handled in `ProfileViewManager`).
  // State flows main → renderer over `profile-switcher-state` (send direction,
  // not gated; listed for an authoritative allowlist per AGENTS.md). All are
  // registered only when `multiAccount.enabled === true`.
  'profile-switcher-open-add',
  'profile-switcher-open-manage',
  'profile-switcher-set-expanded',
  'profile-switcher-state',
  // main → renderer: per-profile unread counts for the pill's dot and row
  // badges (ADR-020 Phase 2). Own channel so badge ticks never re-read the
  // settings store the full state push needs.
  'profile-switcher-unread',

  // Per-profile notification flags (ADR-020 Phase 2). A Teams renderer pulls
  // its own profile's { disableNotifications, muted } (resolved from the
  // sender); main pushes `profile-notification-flags` (send direction,
  // listed for completeness) when that profile is updated.
  'profile-get-notification-flags',
  'profile-notification-flags',

  // Aggregate tray badge (ADR-020 Phase 2). The renderer's reply to main's
  // render-aggregate-badge request: the summed unread count composited onto
  // the tray icon by trayIconRenderer's canvas path. Matched by requestId
  // and sender identity in main; registered only when multi-account is on.
  'aggregate-badge-rendered',
  // main → renderer only (webContents.send); not gated by this validator,
  // listed so the allowlist stays authoritative per AGENTS.md.
  'render-aggregate-badge'
]);

const DANGEROUS_PROPS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SANITIZE_DEPTH = 10;

/**
 * Recursively sanitizes an object to remove prototype pollution vectors.
 * @param {any} obj - The object to sanitize
 * @param {number} depth - Current recursion depth (prevents stack overflow on circular refs)
 */
function sanitizePayload(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > MAX_SANITIZE_DEPTH) {
    return;
  }

  for (const prop of DANGEROUS_PROPS) {
    if (Object.hasOwn(obj, prop)) {
      delete obj[prop];
    }
  }

  for (const key of Object.keys(obj)) {
    if (obj[key] && typeof obj[key] === 'object') {
      sanitizePayload(obj[key], depth + 1);
    }
  }
}

/**
 * Validates an IPC channel request
 * @param {string} channel - The IPC channel name
 * @param {any} payload - The payload being sent
 * @returns {boolean} - True if request is valid, false if blocked
 */
function validateIpcChannel(channel, payload = null) {
  // Check channel allowlist (plugin channels are added while their plugin is active)
  if (!allowedChannels.has(channel) && !pluginChannels.has(channel)) {
    console.warn(`[IPC Security] Blocked unauthorized channel: ${channel}`);
    return false;
  }

  // Recursive payload sanitization to prevent prototype pollution
  sanitizePayload(payload);

  return true;
}

// Channels of active plugins, plugin:<id>:<name>. A plugin adds one with ctx.handle() and the plugin
// manager removes it again on deactivate, so a disabled plugin has no callable channel at all.
const PLUGIN_CHANNEL = /^plugin:[a-z][a-z0-9-]{1,31}:[a-z][a-z0-9-]{0,40}$/;
const pluginChannels = new Set();

function registerPluginChannel(channel) {
  if (!PLUGIN_CHANNEL.test(channel)) throw new Error('bad plugin channel name');
  pluginChannels.add(channel);
}

function unregisterPluginChannel(channel) {
  pluginChannels.delete(channel);
}

// Channels only local app pages may use, never a web page in the Teams window.
// The screen-share picker (app/screenSharing/index.html): capturing the screen
// or picking a source (GHSA-3vg9-cwq9-p773). The profile switcher, the profile
// dialogs and Quick Chat (app/profileSwitcher, app/profileDialogs,
// app/quickChat): adding a profile would let a page persist a URL that loads
// with the preload on every start and is trusted for device permissions, and
// the Graph channels send messages as the user (GHSA-58j7-22f8-6xqp).
const appPageOnlyChannels = new Set([
  'recorder:viewer-load',
  'recorder:viewer-search',
  'recorder:viewer-list',
  'recorder:viewer-home',
  'recorder:viewer-open',
  'recorder:viewer-reveal',
  'recorder:viewer-summarize',
  'teams2-settings:load',
  'teams2-settings:save',
  'teams2-settings:restart',
  'teams2-settings:import-monitor',
  'teams2-settings:export-monitor',
  'teams2-settings:test-instance',
  'teams2-settings:auth-status',
  'teams2-settings:secret-set',
  'teams2-settings:secret-clear',
  'teams2-settings:oauth-signin',
  'teams2-settings:oauth-signout',
  'teams2-settings:test-auth',
  'teams2-settings:plugins-list',
  'teams2-settings:plugins-set-enabled',
  'teams2-settings:plugins-stage',
  'teams2-settings:plugins-commit',
  'teams2-settings:plugins-cancel',
  'teams2-settings:plugins-remove',
  'teams2-settings:plugins-reveal',
  'recorder-live:get-state',
  'recorder-live:toggle',
  'recorder-live:set-option',
  'recorder-live:open-folder',
  'recorder-live:open-transcript',
  'recorder-live:catch-up',
  'recorder-live:set-pinned',
  'recorder-live:set-width',
  'recorder-live:hide',
  'recorder-live:handle-ready',
  'recorder-live:handle-open',
  'servicenow:get-state',
  'servicenow:refresh',
  'servicenow:signin',
  'servicenow:handle-ready',
  'servicenow:handle-open',
  'servicenow:set-pinned',
  'servicenow:set-width',
  'servicenow:hide',
  'servicenow:copy',
  'servicenow:insert',
  'servicenow:search-teams',
  'servicenow:search',
  'servicenow:open',
  'servicenow:open-settings',
  'servicenow:group-tickets',
  'close-view',
  'desktop-capturer-get-sources',
  'get-screen-sharing-displays',
  'selected-source',
  'source-selected',
  'profile-list',
  'profile-get-active',
  'profile-switch',
  'profile-add',
  'profile-update',
  'profile-remove',
  'add-profile-submit',
  'add-profile-cancel',
  'manage-profile-rename',
  'manage-profile-pin',
  'manage-profile-notifications',
  'manage-profile-remove',
  'manage-profile-close',
  'graph-api-get-user-profile',
  'graph-api-get-calendar-events',
  'graph-api-get-calendar-view',
  'graph-api-create-calendar-event',
  'graph-api-get-mail-messages',
  'graph-api-search-people',
  'graph-api-send-chat-message',
]);

const APP_ROOT = path.join(__dirname, '..');

/**
 * Check that the frame sending an IPC message may use the channel.
 * Channels outside appPageOnlyChannels accept any sender; those inside accept
 * only frames showing a file shipped in the app directory.
 *
 * @param {string} channel
 * @param {{ senderFrame?: { url?: string } | null }} event
 * @returns {boolean}
 */
function isSenderAllowed(channel, event) {
  if (!appPageOnlyChannels.has(channel)) return true;
  // senderFrame is a getter that throws once the frame is disposed, so it is
  // read inside the try: a gone frame is simply refused.
  try {
    const url = event?.senderFrame?.url;
    if (typeof url !== 'string' || !url.startsWith('file:')) return false;
    return fileURLToPath(url).startsWith(APP_ROOT + path.sep);
  } catch {
    return false;
  }
}

module.exports = { validateIpcChannel, isSenderAllowed, allowedChannels, appPageOnlyChannels, registerPluginChannel, unregisterPluginChannel };