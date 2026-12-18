"use strict";

const RecorderManager = require("./index");
const RecorderViewerWindow = require("./viewerWindow");
const RecorderLivePanel = require("./livePanel");
const SnapTool = require("./snap/tool");
const BookmarkShortcut = require("./bookmarkShortcut");
const { ActionDigest } = require("./actionDigest");
const hub = require("../appbus/hub");
const path = require("node:path");
const mcpRegistry = require("../mcp/registry");
const { createRecorderTools } = require("./mcpTools");

/**
 * Entry of the built-in Meeting recorder plugin: the recorder, its live transcript panel, the recordings
 * viewer and the chat archive. Everything the app shows or does for it is registered here and removed
 * again by deactivate() / the framework's disposers, so switching recorder.enabled off leaves nothing
 * behind (shortcut, IPC handlers, panels, timers) and switching it on needs no restart.
 *
 * The renderer half (app/plugins/recorder/renderer/captionRecorder.js, chatArchiver.js, chatSaveButton.js,
 * audioRecorder.js) is loaded by app/browser/preload.js into the Teams page and talks to this plugin over
 * the recorder:* IPC channels. Those tools read recorder.* from the config they are given and stay inert
 * while the plugin is off, because nothing listens on the channels then.
 */
const RANGES = new Set(["today", "week", "all"]);
let manager = null;
let viewer = null;
let live = null;
let snap = null;
let mark = null;
let unregisterMcp = null;
let digest = null;

// The recorder's tray lines (index.js keys: recorder, call, summary, archive) as state-tagged text, plus one overall
// "status" state: idle / recording / summarizing / failed. The recording line carries the elapsed time.
const LINE_STATE = { recorder: "recording", call: "info", summary: "summarizing", archive: "info" };

exports.activate = (ctx) => {
  const lines = new Map();
  let startedAt = 0;
  const overall = () => {
    if (lines.get("recorder")) return "recording";
    if (/failed/i.test(lines.get("summary") ?? "")) return "failed";
    return lines.get("summary") ? "summarizing" : "idle";
  };
  const report = (text, key) => {
    if (key === "recorder") startedAt = text ? startedAt || Date.now() : 0;
    lines.set(key, text || "");
    const failed = key === "summary" && /failed/i.test(text ?? "");
    const state = failed ? "failed" : (LINE_STATE[key] ?? "info");
    const mins = Math.floor((Date.now() - startedAt) / 60000);
    const elapsed = key === "recorder" && text && mins > 0 ? ` (${mins} min)` : "";
    ctx.ui.text(key, { text: text ? `${text}${elapsed}` : "", state });
    ctx.state.set("status", overall(), { text: lines.get("recorder") || lines.get("summary") || "" });
  };
  const core = ctx.core;
  const config = core.config();
  const getTeams = () => core.getWindow()?.webContents ?? null;
  ctx.state.define({ recording: { label: "Recording", color: "#d03a3a" }, summarizing: { label: "Summarizing", color: "#3b82f6" }, failed: { label: "Failed", color: "#d03a3a", glyph: "✖" } });
  ctx.state.set("status", "idle");

  manager = new RecorderManager(config, {
    onStateChange: () => ctx.ui.refreshMenu(),
    getMainWebContents: getTeams,
    setTrayStatus: (text, key = "recorder") => report(text, key),
    onFinished: (folder) => viewer?.open(folder),
    // A saved recording opens the viewer window only when the live panel is not already showing it.
    onRecordingFinished: (folder) => {
      if (!live?.showsRecording()) viewer?.open(folder);
    },
    onLive: (state) => live?.onLive(state),
    openSettings: (section) => core.openSettings(section),
    onSummaryState: (folder) => viewer?.pushSummaryState(folder),
    summaryTemplatesFile: core.stateFile("recorder-summary-templates.json"),
    summaryHistoryFile: core.stateFile("recorder-summary-times.json"),
    vocabularyFile: core.stateFile("recorder-vocabulary.json"),
    searchIndexDir: core.stateFile("recorder-search-index"),
    agendaFile: core.stateFile("recorder-agenda.json"),
    onShotAdded: (folder) => viewer?.reloadIfShowing(folder),
    // Interval screenshots of a saved region: one silent native-resolution grab of a monitor, the same backends as the manual Region.
    grabDisplay: (spec, opts) => snap.grabDisplay(spec, opts),
  });
  viewer = new RecorderViewerWindow({
    getSaveDir: () => manager.getSaveDir(),
    getRecentCount: () => Math.max(1, Math.min(500, Math.round(Number(config.recorder?.recentRecordings)) || 15)),
    summarize: manager.isSummaryEnabled() ? (folder, templateId) => manager.summarizeQueued(folder, templateId) : null,
    listTemplates: () => manager.listSummaryTemplates(),
    getSummaryStatus: (folder) => manager.getSummaryStatus(folder),
    cancelSummary: (folder) => manager.cancelSummary(folder),
    addImage: (folder, bytes, caption) => manager.addManualShot(bytes, { folder, caption, quiet: true }),
    editEntry: (folder, req) => manager.editEntry(req, { folder }),
    bookmarks: { add: (folder, timestamp, label) => manager.addBookmark({ folder, timestamp, label }), remove: (folder, uid) => manager.deleteBookmark(uid, { folder }) },
    notes: { add: (folder, timestamp, text, author) => manager.addNote({ folder, timestamp, text, author }), remove: (folder, uid) => manager.deleteNote(uid, { folder }) },
    getNoteAuthor: () => manager.noteAuthor(),
    readText: (folder, onProgress) => manager.readTextFromScreenshots(folder, onProgress),
    cancelReadText: (folder) => manager.cancelReadText(folder),
    vocabulary: (op, req) => manager.vocabulary(op, req),
    getAskConfig: () => ({ enabled: config.recorder?.ask?.enabled !== false, maxChunks: config.recorder?.ask?.maxChunks, summary: config.recorder?.summary, fetchFn: manager.llmFetch(1), semantic: (q, o) => manager.semanticSearch(q, o) }),
    retention: { getRetentionPlan: () => manager.getRetentionPlan(), pruneNow: () => manager.pruneNow() },
    getPackFormat: () => config.recorder?.pack?.defaultFormat ?? "both",
    getPackRedact: () => ({ enabled: config.recorder?.pack?.redact === true, names: Array.isArray(config.recorder?.pack?.redactNames) ? config.recorder.pack.redactNames : [] }),
    getDemoConfig: () => config.recorder?.demo ?? {},
    publish: (msg) => manager.publishEvent(msg),
    insertCompose: (text) => manager.insertIntoCompose(text),
    search: manager.searchIndex,
    makeChapters: manager.isSummaryEnabled() ? (folder, opts) => manager.generateChapters(folder, opts) : null,
  });
  // By-hand screenshots: Region / Full screen / Teams window / Clipboard, from the panel, the menu and two global shortcuts.
  snap = new SnapTool({
    holdShots: (on) => manager.holdShots(on),
    getConfig: () => config.recorder?.snap,
    getTeams,
    getStageRect: () => manager.getStageRect(),
    getTeamsBounds: () => core.getWindow()?.getContentBounds() ?? null,
    getExcluded: () => live?.excludedRect() ?? null,
    tmpDir: path.join(core.userData, "recorder-snap"),
    deliver: (png, caption) => manager.addManualShot(png, { caption }),
    notify: (title, body) => manager.notify(title, body),
    reservedShortcuts: () => [...core.reservedShortcuts(), config.recorder?.shortcut, config.recorder?.livePanel?.shortcut].filter(Boolean),
  });
  // Bookmark hotkey: flags the current moment of the running recording (no label; add one later by editing the row).
  mark = new BookmarkShortcut({
    getShortcut: () => config.recorder?.bookmarks?.shortcut,
    reservedShortcuts: () => [...core.reservedShortcuts(), config.recorder?.shortcut, config.recorder?.livePanel?.shortcut, config.recorder?.snap?.shortcut, config.recorder?.snap?.fullShortcut].filter(Boolean),
    isRecording: () => manager.isRecording(),
    add: () => manager.addBookmark(),
    notify: (title, body) => manager.notify(title, body),
  });
  live = new RecorderLivePanel({
    recorder: manager,
    getConfig: () => config.recorder,
    getWindow: core.getWindow,
    getTeams,
    stateFile: core.stateFile("recorder-live-panel.json"),
    // Same validate, write and live-apply path as the Settings window, so config.json stays the one source.
    save: core.saveSettings,
    openViewer: (folder, a, b) => (a !== null && typeof a === "object" ? viewer?.open(folder, null, a) : viewer?.open(folder, a, b)), // (folder, { pack }) or (folder, rowIndex)
    onChange: () => ctx.ui.refreshMenu(),
    openSettings: () => core.openSettings("recorder"),
    reservedShortcuts: () => [...core.reservedShortcuts(), config.recorder?.shortcut].filter(Boolean),
    snap,
  });
  // Accelerators this plugin holds, so other panels' shortcuts skip them.
  core.claimShortcuts(() => [config.recorder?.shortcut, config.recorder?.livePanel?.shortcut, config.recorder?.snap?.shortcut, config.recorder?.snap?.fullShortcut, config.recorder?.bookmarks?.shortcut]);

  // MCP tools for agents, served by the MCP plugin when it runs; hidden by the registry while recorder.enabled is off.
  unregisterMcp = mcpRegistry.register(createRecorderTools({ manager, saveDir: () => manager.getSaveDir() }));
  // Daily count of open action items (recorder.actions.*): a desktop notification (counts only; a click opens the open items list)
  // and, with recorder.actions.remind, a recorder.actions.due event on the hub that the Reminders plugin may turn into a reminder.
  digest = new ActionDigest({
    getConfig: () => (manager.isEnabled() ? config.recorder?.actions : { digest: false, remind: false }),
    getSaveDir: () => manager.getSaveDir(),
    stateFile: core.stateFile("recorder-actions-digest.json"),
    notify: (title, body) => manager.notify(title, body, () => viewer?.openItems()),
    emit: (counts) => hub.emit("recorder.actions.due", counts),
  });

  // A Teams meeting link the user opened (Join button, Join-meeting dialog, link click): its thread id links the next recording to the meeting.
  core.appEvents.on("meeting-link-opened", (url) => manager.noteMeetingLink(url));
  manager.registerChatButtonIpc();
  manager.initialize();
  live.initialize();
  viewer.registerIpc();
  digest.start();
  if (manager.isEnabled()) (snap.registerShortcuts(), mark.register());

  // Plugins > Meeting recorder
  ctx.ui.menuItem({ label: () => (manager.isRecording() ? "Stop meeting recording" : "Start meeting recording"), click: () => manager.toggle() });
  ctx.ui.menuItem({ label: "Start a new recording (save this one)", visible: () => manager.isRecording(), click: () => manager.startNew() });
  ctx.ui.menuItem({ label: "Share pack for the last recording...", visible: () => !manager.isRecording() && manager.getLastFolder() !== null, click: () => viewer.open(manager.getLastFolder(), null, { pack: true }) });
  ctx.ui.menuItem({ label: "Live transcript panel", type: "checkbox", visible: () => live.isEnabled(), checked: () => live.isVisible(), click: () => live.toggle() });
  ctx.ui.menuItem({
    label: "Screenshot",
    visible: () => manager.isEnabled() && snap.isEnabled(),
    submenu: [
      { label: "Region...", click: () => snap.capture("region") },
      { label: "Full screen", click: () => snap.capture("full") },
      { label: "Teams window", click: () => snap.capture("teams") },
      { label: "Clipboard image", click: () => snap.capture("clipboard") },
      { type: "separator" },
      // The part of a monitor the interval screenshots (recorder.screenshots) capture; saved in the settings.
      {
        label: "Choose screenshot region...",
        click: async () => {
          const res = await live.chooseRegion();
          if (!res.canceled) manager.notify(res.ok ? "Screenshot region saved" : "Screenshot region not saved", res.ok ? res.message : String(res.error || "Failed."));
        },
      },
    ],
  });
  ctx.ui.menuItem({ label: "Meeting recordings...", click: () => viewer.open(null) });
  // A menu click gives no other sign that it did anything, so say that it started or why it could not.
  const archiveChat = (range) => {
    if (manager.archiveChat(range)) manager.notify("Archiving this chat", "Scrolling back through the open chat; you will be told when it is saved.");
    else manager.notify("Chat archive not started", manager.isEnabled() ? "Open a chat first, or wait for the running archive to finish." : "Turn on the recorder (recorder.enabled) first.");
  };
  ctx.ui.menuItem({ label: "Cancel chat archive", visible: () => manager.isArchiving(), click: () => manager.cancelChatArchive() });
  ctx.ui.menuItem({
    label: "Archive this chat",
    visible: () => !manager.isArchiving(),
    submenu: [
      { label: "Whole chat (back to the start)", click: () => archiveChat("all") },
      { label: "This week", click: () => archiveChat("week") },
      { label: "Today", click: () => archiveChat("today") },
    ],
  });

  // Right-click "Save chat transcript": the quiet way to archive the open chat (recorder.chatSaveMenu), for people who keep
  // the in-page Save chat button off. Not offered over a call, where the recorder owns the chat.
  ctx.ui.contextMenuItem({
    label: "Save chat transcript",
    visible: () => manager.isEnabled() && config.recorder?.chatSaveMenu !== false && !manager.isInCall(),
    submenu: [
      { label: "Whole chat (back to the start)", click: () => archiveChat("all") },
      { label: "This week", click: () => archiveChat("week") },
      { label: "Today", click: () => archiveChat("today") },
    ],
  });

  // teams-for-linux --archive-chat today|week|all
  ctx.cli.flag("archive-chat", (range) => {
    if (!RANGES.has(range)) return;
    if (!manager.archiveChat(range)) ctx.log.warn("--archive-chat needs recorder.enabled and an open chat");
  });

  // Live settings: the recorder re-reads its options on every use and re-arms what it set up at start.
  ctx.config.subscribe(() => {
    manager.reconfigure();
    live.reconfigure();
    if (manager.isEnabled()) (snap.registerShortcuts(), mark.register());
    else (snap.unregisterShortcuts(), mark.unregister());
  });

  return { isInCall: () => manager.isInCall(), isRecording: () => manager.isRecording() };
};

exports.deactivate = async () => {
  // Each disposer runs on its own: one that throws must not leave the others' timers and IPC handlers behind.
  const safely = async (fn) => {
    try {
      await fn();
    } catch (error) {
      console.warn("[Recorder] Cleanup step failed", { code: error.code });
    }
  };
  await safely(() => unregisterMcp?.());
  unregisterMcp = null;
  await safely(() => digest?.stop());
  await safely(() => snap?.dispose());
  await safely(() => mark?.dispose());
  await safely(() => live?.dispose());
  await safely(() => viewer?.dispose());
  await safely(() => manager?.dispose());
  manager = viewer = live = snap = mark = digest = null;
};
