const { guardNavigation } = require("./guardNavigation");
const { BrowserWindow, dialog, shell } = require("electron");
const { createIpcScope } = require("./ipcScope");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { buildShotsZip } = require("./shotsExport");
const { toMarkdown, toCsv } = require("./actionItems");
const { loadItems, setItemState } = require("./actionState");
const { listOpenItems, groupOpenItems, countOpenItems } = require("./openItems");
const { renameRecording } = require("./rename");
const { listRecordings, searchRecordings, isInsideSaveDir } = require("./search");
const { MAX_IMAGE_BYTES } = require("./snap/image");
const { SHOT_FILE } = require("./snap/entry");
const { registerFollowUpIpc } = require("./followUpIpc");
const { askMeetings, askErrorResult, MAX_QUESTION_CHARS } = require("./askMeetings");
const { completeOnce } = require("./summarizer");
const { registerMaintenanceIpc } = require("./viewerMaintenance");
const { registerPackIpc } = require("./viewerPack");
const { registerCropIpc } = require("./viewerCropIpc");
const { registerDemoIpc } = require("./viewerDemoIpc");
const { MAX_NOTE_CHARS } = require("./notes");
const { registerChaptersIpc } = require("./viewerChapters");
const { registerRelatedIpc } = require("./viewerRelated");
const { loadChapters } = require("./chapters");
const { registerSearchIpc, FOCUS_BLOCKS } = require("./viewerSearchIpc");

const ASK_TIMEOUT_MS = 60 * 1000;
const VIEWER_DIR = path.join(__dirname, "viewer");

/** Everything the viewer page needs, with file:// URLs for the media. */
function loadFolderData(folder) {
  const meta = JSON.parse(fs.readFileSync(path.join(folder, "meta.json"), "utf8"));
  if (!Array.isArray(meta.transcript)) throw new Error("meta.json has no transcript");
  meta.shots = Array.isArray(meta.shots) ? meta.shots : [];
  meta.participants = Array.isArray(meta.participants) ? meta.participants : [];
  const url = (rel) => pathToFileURL(path.join(folder, rel)).href;
  // A cropped image keeps its name, so its URL carries the file's mtime to defeat the page's image cache.
  const imageUrl = (rel) => {
    try {
      return `${url(rel)}?v=${Math.round(fs.statSync(path.join(folder, rel)).mtimeMs)}`;
    } catch {
      return url(rel);
    }
  };
  // Images added by hand are files beside the transcript; a name that is not manual-NNNN or screenshot-NNNN (.png|jpg|webp) is never turned into a URL.
  for (const entry of meta.transcript) {
    if (!Array.isArray(entry.images)) continue;
    for (const im of entry.images) if (typeof im?.file === "string" && SHOT_FILE.test(im.file) && fs.existsSync(path.join(folder, im.file))) im.url = imageUrl(im.file);
  }
  let summary = "";
  try {
    summary = fs.readFileSync(path.join(folder, "summary.md"), "utf8");
  } catch {
    // no summary yet
  }
  let notes = "";
  try {
    notes = fs.readFileSync(path.join(folder, "notes.md"), "utf8").replace(/^# [^\n]*\n+/, "");
  } catch {
    // no notes pulled
  }
  let brief = "";
  try {
    brief = fs.readFileSync(path.join(folder, "brief.md"), "utf8").replace(/^# [^\n]*\n+/, "");
  } catch {
    // no pre-meeting brief
  }
  return {
    folder,
    meta,
    notes,
    brief,
    shotUrls: meta.shots.map((s) => imageUrl(s.file)),
    audioUrl: meta.hasAudio && fs.existsSync(path.join(folder, "audio.webm")) ? url("audio.webm") : null,
    summary,
    chapters: loadChapters(folder).chapters,
  };
}

/**
 * The recording viewer window: a local file page (no network, CSP-locked,
 * context-isolated and sandboxed) that shows one recording folder, and searches
 * all of them. One window, reused. Sender checks: only this window's own
 * webContents may use the recorder:viewer-* channels.
 */
class ViewerWindow {
  #getSaveDir;
  #summarize;
  #makeChapters;
  #listTemplates;
  #getSummaryStatus;
  #cancelSummary;
  #addImage;
  #readText;
  #cancelReadText;
  #editEntry;
  #bookmarks;
  #notes;
  #getNoteAuthor;
  #vocabulary;
  #getRecentCount;
  #retention;
  #getPackFormat;
  #getPackRedact;
  #getDemoConfig;
  #publish;
  #getAskConfig;
  #askAbort = null;
  #search;
  #window = null;
  #openPack = false;
  #openFollow = false;
  #insertCompose = null;
  #folder = null;
  #focusIndex = null;
  #focus = null; // "summary": scroll to the summary when the recording opens
  #view = null; // "open-items": the library opens on the open items list
  #ipcRegistered = false;
  #ipc = createIpcScope();

  /**
   * @param {object} o
   * @param {() => string} o.getSaveDir
   * @param {(folder: string) => Promise<{ok: boolean, text?: string, error?: string}>} [o.summarize]
   * @param {(folder: string, bytes: Uint8Array) => {ok: boolean, error?: string}} [o.addImage] - add an image to a recording (RecorderManager.addManualShot)
   * @param {(folder: string, req: object) => {ok: boolean, entry?: object, error?: string}} [o.editEntry] - replace a row's text (RecorderManager.editEntry)
   * @param {(folder: string, onProgress: (p: object) => void) => Promise<object>} [o.readText] - read the text on the recording's screenshots (RecorderManager.readTextFromScreenshots); null when unavailable
   * @param {(folder: string) => boolean} [o.cancelReadText] - stop that run (RecorderManager.cancelReadText)
   * @param {() => {enabled: boolean, maxChunks?: number, summary?: object}} [o.getAskConfig] - recorder.ask and recorder.summary, read at each question
   * @param {{add: (folder: string, timestamp: number, text: string, author: string) => object, remove: (folder: string, uid: string) => object}} [o.notes] - add and delete notes of the open recording (RecorderManager.addNote / deleteNote)
   * @param {() => string} [o.getNoteAuthor] - recorder.notes.author, the label the note composer starts with
   * @param {{add: (folder: string, timestamp: number, label: string) => object, remove: (folder: string, uid: string) => object}} [o.bookmarks] - add and delete bookmarks of the open recording (RecorderManager.addBookmark / deleteBookmark)
   * @param {(op: string, req: object) => object} [o.vocabulary] - the names-and-terms list (RecorderManager.vocabulary)
   * @param {() => string} [o.getPackFormat] - recorder.pack.defaultFormat
   * @param {() => {enabled: boolean, names: string[]}} [o.getPackRedact] - recorder.pack.redact and redactNames
   * @param {() => object} [o.getDemoConfig] - recorder.demo (maxSteps, tts, video)
   * @param {(msg: object) => void} [o.publish] - AppBus publisher (recorder.pack.ready)
   * @param {(folder: string, opts: {force: boolean}) => Promise<object>} [o.makeChapters] - RecorderManager.generateChapters (null: no summary model)
   * @param {object} [o.search] - the search index service (RecorderManager.searchIndex), for the Meaning search and its status
   */
  constructor({ getSaveDir, summarize = null, listTemplates = () => [], getSummaryStatus = () => ({ phase: "idle" }), cancelSummary = () => false, getRecentCount = () => 15, addImage = null, editEntry = null, bookmarks = null, notes = null, getNoteAuthor = () => "Note", readText = null, cancelReadText = () => false, vocabulary = null, search = null, getAskConfig = () => ({ enabled: false }), retention = { getRetentionPlan: () => ({ days: 0, count: 0, bytes: 0 }), pruneNow: () => ({ pruned: 0, bytes: 0 }) }, getPackFormat = () => "both", getPackRedact = () => ({ enabled: false, names: [] }), getDemoConfig = () => ({}), publish = () => {}, makeChapters = null, insertCompose = null }) {
    this.#getPackFormat = getPackFormat;
    this.#getPackRedact = getPackRedact;
    this.#getDemoConfig = getDemoConfig;
    this.#makeChapters = makeChapters;
    this.#insertCompose = insertCompose;
    this.#publish = publish;
    this.#getAskConfig = getAskConfig;
    this.#search = search;
    this.#vocabulary = vocabulary;
    this.#retention = retention;
    this.#getSummaryStatus = getSummaryStatus;
    this.#cancelSummary = cancelSummary;
    this.#addImage = addImage;
    this.#editEntry = editEntry;
    this.#bookmarks = bookmarks;
    this.#notes = notes;
    this.#getNoteAuthor = getNoteAuthor;
    this.#readText = readText;
    this.#cancelReadText = cancelReadText;
    this.#getSaveDir = getSaveDir;
    this.#getRecentCount = getRecentCount;
    this.#summarize = summarize;
    this.#listTemplates = listTemplates;
  }

  registerIpc() {
    if (this.#ipcRegistered) return;
    this.#ipcRegistered = true;
    const fromViewer = (event) => this.#window && !this.#window.isDestroyed() && event.sender === this.#window.webContents;

    // The viewer page asks for the folder it was opened on.
    this.#ipc.handle("plugin:recorder:local-viewer-load", (event) => {
      if (!fromViewer(event)) return null;
      if (!this.#folder) return this.#view ? { view: this.#view } : null;
      try {
        return { ...loadFolderData(this.#folder), focusIndex: this.#focusIndex, focus: this.#focus, focusBlock: this.#focus, view: this.#view, openPack: this.#takeOpenPack(), openFollow: this.#takeOpenFollow(), canReadText: this.#readText !== null, canNote: this.#notes !== null, noteAuthor: this.#getNoteAuthor(), canSummarize: this.#summarize !== null, canChapters: this.#makeChapters !== null, ask: this.#getAskConfig().enabled === true && this.#getAskConfig().summary?.enabled === true, templates: this.#listTemplates(), summaryStatus: this.#getSummaryStatus(this.#folder) };
      } catch (error) {
        console.warn("[Recorder] Viewer could not read the recording", { code: error.code });
        return null;
      }
    });

    // Search transcript.md in every recording folder under the save directory.
    this.#ipc.handle("plugin:recorder:local-viewer-search", (event, query) => {
      if (!fromViewer(event)) return [];
      return searchRecordings(this.#getSaveDir(), String(query).slice(0, 200));
    });

    // Ask your meetings: answer a question (max 500 characters) from the recordings with the summary model, with clickable sources.
    // scope "open" limits it to the open recording. Nothing is sent to the model unless recorder.summary is enabled and recorder.ask is on.
    // A new question cancels the one still running.
    this.#ipc.handle("plugin:recorder:local-viewer-ask", async (event, question, scope) => {
      if (!fromViewer(event)) return { ok: false, error: "unavailable" };
      if (typeof question !== "string" || question.trim().length === 0 || question.length > MAX_QUESTION_CHARS) return { ok: false, error: `Type a question of up to ${MAX_QUESTION_CHARS} characters.` };
      const cfg = this.#getAskConfig();
      if (cfg.enabled !== true) return { ok: false, error: "Ask your meetings is switched off (recorder.ask.enabled)." };
      if (cfg.summary?.enabled !== true) return { ok: false, error: "No summary model is set up. Turn on the summary (recorder.summary.enabled) and point it at a model you run; the question is not sent anywhere until then." };
      if (scope === "open" && !(this.#folder && isInsideSaveDir(this.#getSaveDir(), this.#folder))) return { ok: false, error: "Open a recording first, or ask all your recordings." };
      const scopeDir = scope === "open" ? this.#folder : null;
      this.#askAbort?.abort();
      const controller = new AbortController();
      this.#askAbort = controller;
      try {
        return await askMeetings(question, {
          saveDir: this.#getSaveDir(),
          scopeDir,
          maxChunks: cfg.maxChunks,
          signal: controller.signal,
          semantic: cfg.semantic ?? null,
          complete: (prompt, signal) => completeOnce(prompt, cfg.summary, { timeoutMs: ASK_TIMEOUT_MS, signal, ...(cfg.fetchFn ? { fetchFn: cfg.fetchFn } : {}) }),
        });
      } catch (error) {
        console.warn("[Recorder] Ask failed", { code: error.code, name: error.name });
        return askErrorResult(error, controller.signal.aborted);
      } finally {
        if (this.#askAbort === controller) this.#askAbort = null;
      }
    });

    // Cancel the question that is still being answered.
    this.#ipc.handle("plugin:recorder:local-viewer-ask-cancel", (event) => {
      if (!fromViewer(event) || !this.#askAbort) return false;
      this.#askAbort.abort();
      return true;
    });

    // The recording list: newest `limit`, or every match of a filter over title, attendees and date.
    this.#ipc.handle("plugin:recorder:local-viewer-list", (event, query, limit) => {
      if (!fromViewer(event)) return { items: [], limit: 15, ask: false };
      const fallback = this.#getRecentCount();
      return { items: listRecordings(this.#getSaveDir(), { query: String(query ?? "").slice(0, 200), limit: Number(limit) || fallback }), limit: Number(limit) || fallback, ask: this.#getAskConfig().enabled === true };
    });

    // Back to the recording list.
    this.#ipc.handle("plugin:recorder:local-viewer-home", (event) => {
      if (!fromViewer(event)) return false;
      this.open(null);
      return true;
    });

    // Open another recording (a search hit) at a transcript row, or (focus "summary" or "notes") at that section.
    this.#ipc.handle("plugin:recorder:local-viewer-open", (event, folder, index, focus) => {
      if (!fromViewer(event) || !isInsideSaveDir(this.#getSaveDir(), folder)) return false;
      this.open(folder, Number.isInteger(index) && index >= 0 ? index : null, { focus: FOCUS_BLOCKS.has(focus) ? focus : null });
      return true;
    });

    // Show the recording folder in the file manager.
    this.#ipc.handle("plugin:recorder:local-viewer-reveal", (event) => {
      if (!fromViewer(event) || !this.#folder) return false;
      shell.showItemInFolder(path.join(this.#folder, "meta.json"));
      return true;
    });

    // Save the recording's screenshots, de-duplicated, as one zip chosen in a save dialog.
    this.#ipc.handle("plugin:recorder:local-viewer-export-shots", async (event) => {
      if (!fromViewer(event) || !this.#folder) return { ok: false, error: "unavailable" };
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(this.#folder, "meta.json"), "utf8"));
        const { count, zip } = buildShotsZip(this.#folder, Array.isArray(meta.shots) ? meta.shots : []);
        if (!count) return { ok: false, error: "This recording has no screenshots." };
        const pick = await dialog.showSaveDialog(this.#window, { title: "Export screenshots", defaultPath: `${path.basename(this.#folder)} screenshots.zip`, filters: [{ name: "Zip", extensions: ["zip"] }] });
        if (pick.canceled || !pick.filePath) return { ok: false, canceled: true };
        fs.writeFileSync(pick.filePath, zip);
        return { ok: true, count, file: pick.filePath };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });

    // Rename the open recording (title, files and folder).
    this.#ipc.handle("plugin:recorder:local-viewer-rename", (event, title) => {
      if (!fromViewer(event) || !this.#folder || !isInsideSaveDir(this.#getSaveDir(), this.#folder)) return { ok: false, error: "unavailable" };
      const result = renameRecording(this.#folder, title);
      if (result.ok) this.#folder = result.folder;
      return result;
    });

    // Rename a recording picked in the library (right-click > Rename): title, files and folder. The folder must be inside the
    // save dir; a recording still in progress is refused by renameRecording. The open recording follows its renamed folder.
    this.#ipc.handle("plugin:recorder:local-viewer-rename-folder", (event, dir, title) => {
      if (!fromViewer(event) || typeof dir !== "string" || !isInsideSaveDir(this.#getSaveDir(), dir)) return { ok: false, error: "unavailable" };
      const result = renameRecording(dir, title);
      if (result.ok && this.#folder === dir) this.#folder = result.folder;
      return result;
    });

    // Add an image (pasted or dropped on the page) to the open recording. The bytes are checked in the main process.
    this.#ipc.handle("plugin:recorder:local-viewer-add-image", (event, bytes, caption) => {
      if (!fromViewer(event) || !this.#folder || !this.#addImage || !(bytes instanceof Uint8Array)) return { ok: false, error: "unavailable" };
      return this.#addImage(this.#folder, bytes, String(caption ?? "").slice(0, 500));
    });

    // Add an image chosen in a file dialog (the main process reads it, so the page never names a path).
    this.#ipc.handle("plugin:recorder:local-viewer-pick-image", async (event, caption) => {
      if (!fromViewer(event) || !this.#folder || !this.#addImage) return { ok: false, error: "unavailable" };
      const pick = await dialog.showOpenDialog(this.#window, { title: "Add image", properties: ["openFile"], filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }] });
      if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true };
      try {
        if (fs.statSync(pick.filePaths[0]).size > MAX_IMAGE_BYTES) return { ok: false, error: "The image is larger than 25 MB." };
        return this.#addImage(this.#folder, fs.readFileSync(pick.filePaths[0]), String(caption ?? "").slice(0, 500));
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });

    // Replace the text of one transcript row of the open recording. The folder is the one this window was opened on,
    // never a path from the page; the manager routes a recording that is still running to its live session.
    this.#ipc.handle("plugin:recorder:local-viewer-edit-entry", (event, req) => {
      if (!fromViewer(event) || !this.#folder || !this.#editEntry || !isInsideSaveDir(this.#getSaveDir(), this.#folder)) return { ok: false, error: "unavailable" };
      if (typeof req?.text !== "string") return { ok: false, error: "The text must be a string." };
      const uid = typeof req.uid === "string" && req.uid.length <= 64 ? req.uid : undefined;
      const index = Number.isInteger(req.index) ? req.index : undefined;
      const expected = typeof req.expected === "string" ? req.expected : undefined;
      const done = this.#editEntry(this.#folder, { uid, index, expected, text: req.text });
      return done.ok ? { ok: true, entry: { uid: done.entry.uid, text: done.entry.text, corrected: true }, suggestions: done.suggestions ?? [] } : { ok: false, error: String(done.error ?? "failed") };
    });

    // Drop a bookmark into the open recording at the playhead (ms into the recording) with an optional label. The folder is the one this
    // window was opened on, never a path from the page.
    this.#ipc.handle("plugin:recorder:local-viewer-add-bookmark", (event, ms, label) => {
      if (!fromViewer(event) || !this.#folder || !this.#bookmarks || !isInsideSaveDir(this.#getSaveDir(), this.#folder) || !Number.isFinite(ms)) return { ok: false, error: "unavailable" };
      const done = this.#bookmarks.add(this.#folder, Math.max(0, ms), String(label ?? "").slice(0, 500));
      return done.ok ? { ok: true, entry: done.entry } : { ok: false, error: String(done.error ?? "failed") };
    });

    // Delete one bookmark (by uid) of the open recording.
    this.#ipc.handle("plugin:recorder:local-viewer-delete-bookmark", (event, uid) => {
      if (!fromViewer(event) || !this.#folder || !this.#bookmarks || !isInsideSaveDir(this.#getSaveDir(), this.#folder) || typeof uid !== "string" || uid.length === 0 || uid.length > 64) return { ok: false, error: "unavailable" };
      const done = this.#bookmarks.remove(this.#folder, uid);
      return done.ok ? { ok: true } : { ok: false, error: String(done.error ?? "failed") };
    });

    // Add a note (Markdown text) to the open recording at `at` ms into it. The folder is the one this window was opened on, never a path
    // from the page; the manager checks the text, the author and the time again (a time past the end of the recording is refused).
    this.#ipc.handle("plugin:recorder:local-viewer-add-note", (event, req) => {
      if (!fromViewer(event) || !this.#folder || !this.#notes || !isInsideSaveDir(this.#getSaveDir(), this.#folder)) return { ok: false, error: "unavailable" };
      if (typeof req?.text !== "string" || req.text.length > MAX_NOTE_CHARS * 2 || (req.author !== undefined && (typeof req.author !== "string" || req.author.length > 200))) return { ok: false, error: "The note is not valid." };
      if (!Number.isFinite(req.at) || req.at < 0) return { ok: false, error: "The time is not valid." };
      const done = this.#notes.add(this.#folder, req.at, req.text, req.author);
      return done.ok ? { ok: true, entry: done.entry } : { ok: false, error: String(done.error ?? "failed") };
    });

    // Delete one note (by uid) of the open recording.
    this.#ipc.handle("plugin:recorder:local-viewer-delete-note", (event, uid) => {
      if (!fromViewer(event) || !this.#folder || !this.#notes || !isInsideSaveDir(this.#getSaveDir(), this.#folder) || typeof uid !== "string" || uid.length === 0 || uid.length > 64) return { ok: false, error: "unavailable" };
      const done = this.#notes.remove(this.#folder, uid);
      return done.ok ? { ok: true } : { ok: false, error: String(done.error ?? "failed") };
    });

    // Read the text on the open recording's screenshots that have none yet (tesseract; see ocrBatch.js). The folder is the one this
    // window was opened on, never a path from the page. Progress is pushed on local-viewer-ocr; the answer is the final result.
    this.#ipc.handle("plugin:recorder:local-viewer-read-text", async (event) => {
      if (!fromViewer(event) || !this.#folder || !this.#readText || !isInsideSaveDir(this.#getSaveDir(), this.#folder)) return { ok: false, error: "unavailable" };
      const folder = this.#folder;
      const push = (state) => {
        if (this.#window && !this.#window.isDestroyed() && this.#folder === folder) this.#window.webContents.send("plugin:recorder:local-viewer-ocr", state);
      };
      const result = await this.#readText(folder, push);
      push({ phase: result.ok ? (result.cancelled ? "cancelled" : "done") : "error", ...result });
      return result;
    });

    // Stop that run; what was read so far is kept.
    this.#ipc.handle("plugin:recorder:local-viewer-cancel-read-text", (event) => (fromViewer(event) && this.#folder ? this.#cancelReadText(this.#folder) : false));

    // The names-and-terms list: op is list, add, update, remove or bulk (see RecorderManager.vocabulary). It belongs to the app, not to the open recording.
    this.#ipc.handle("plugin:recorder:local-viewer-vocabulary", (event, op, req) => {
      if (!fromViewer(event) || !this.#vocabulary || typeof op !== "string") return { ok: false, error: "unavailable", entries: [] };
      return this.#vocabulary(op, req && typeof req === "object" ? req : {});
    });

    // Generate summary.md for the open recording (LLM endpoint from config).
    // An optional template id (from the dropdown) is checked against the known templates; an unknown one is refused.
    // The old summary.md stays until the new one is written.
    this.#ipc.handle("plugin:recorder:local-viewer-summarize", async (event, templateId) => {
      if (!fromViewer(event) || !this.#folder || !this.#summarize) return { ok: false, error: "unavailable" };
      const id = typeof templateId === "string" && templateId ? templateId : null;
      if (id && !this.#listTemplates().some((t) => t.id === id)) return { ok: false, error: "Unknown template." };
      return this.#summarize(this.#folder, id);
    });

    // The open recording's action items parsed from summary.md, as structured items plus ready-made markdown and CSV text.
    this.#ipc.handle("plugin:recorder:local-viewer-action-items", (event) => {
      if (!fromViewer(event) || !this.#folder) return { ok: false, error: "unavailable" };
      return this.#actionItems(this.#folder);
    });

    // Tick an action item off (or back on). The item is one of the open recording's, or of the recording `dir` named by the open items
    // list; the main process checks the folder is inside the save folder and the id is an item of that summary before it writes actions.json.
    this.#ipc.handle("plugin:recorder:local-viewer-action-done", (event, id, done, dir) => {
      if (!fromViewer(event) || typeof done !== "boolean") return { ok: false, error: "unavailable" };
      const folder = typeof dir === "string" && dir ? dir : this.#folder;
      if (!folder) return { ok: false, error: "unavailable" };
      return setItemState(this.#getSaveDir(), folder, id, { done });
    });

    // Every open action item across all recordings, grouped by due date (overdue, today, this week, later, no date), with counts.
    this.#ipc.handle("plugin:recorder:local-viewer-open-items", (event) => {
      if (!fromViewer(event)) return { ok: false, groups: [], counts: { open: 0, overdue: 0, today: 0 } };
      const items = listOpenItems({ saveDir: this.#getSaveDir() });
      return { ok: true, groups: groupOpenItems(items), counts: countOpenItems(items) };
    });

    // Save the action items as .md or .csv through a save dialog (the main process writes the file; the page never names a path).
    this.#ipc.handle("plugin:recorder:local-viewer-save-action-items", async (event, format) => {
      if (!fromViewer(event) || !this.#folder) return { ok: false, error: "unavailable" };
      const kind = format === "csv" ? "csv" : "md";
      const got = this.#actionItems(this.#folder);
      if (!got.ok) return got;
      const pick = await dialog.showSaveDialog(this.#window, { title: "Save action items", defaultPath: path.join(this.#folder, `action-items.${kind}`), filters: [{ name: kind === "csv" ? "CSV" : "Markdown", extensions: [kind] }] });
      if (pick.canceled || !pick.filePath) return { ok: false, canceled: true };
      try {
        fs.writeFileSync(pick.filePath, kind === "csv" ? got.csv : got.markdown);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });

    // Stop the open recording's summary (running or waiting); no automatic retry follows.
    this.#ipc.handle("plugin:recorder:local-viewer-cancel-summary", (event) => (fromViewer(event) && this.#folder ? this.#cancelSummary(this.#folder) : false));

    // Chapters: make with the model, save the user's edits (viewerChapters.js).
    registerChaptersIpc({ ipc: this.#ipc, fromViewer, getFolder: () => this.#folder, getSaveDir: this.#getSaveDir, make: this.#makeChapters });
    // Earlier meetings linked to the open recording (viewerRelated.js).
    registerRelatedIpc({ ipc: this.#ipc, fromViewer, getFolder: () => this.#folder, getSaveDir: this.#getSaveDir });
    // The Follow-up dialog's calls (followUp.js).
    registerFollowUpIpc({ ipc: this.#ipc, fromViewer, getFolder: () => this.#folder, getSaveDir: this.#getSaveDir, getModel: () => ({ summary: this.#getAskConfig().summary, fetchFn: this.#getAskConfig().fetchFn }), insert: this.#insertCompose });
    // The Share pack dialog's calls (meetingPack.js).
    registerPackIpc({ ipc: this.#ipc, fromViewer, getFolder: () => this.#folder, getSaveDir: this.#getSaveDir, getDefaultFormat: this.#getPackFormat, getRedact: this.#getPackRedact, publish: this.#publish });
    // The Crop screenshots dialog's calls (viewerCrop.js).
    registerCropIpc({ ipc: this.#ipc, fromViewer, getFolder: () => this.#folder, getSaveDir: this.#getSaveDir });
    // The Generate a demo dialog's calls (demo/engine.js).
    registerDemoIpc({ ipc: this.#ipc, fromViewer, getFolder: () => this.#folder, getSaveDir: this.#getSaveDir, getWindow: () => this.#window, getModel: () => ({ summary: this.#getAskConfig().summary, fetchFn: this.#getAskConfig().fetchFn }), getConfig: this.#getDemoConfig });
    // Meaning search, index status and rebuild (viewerSearchIpc.js).
    registerSearchIpc({ ipc: this.#ipc, fromViewer, getSaveDir: this.#getSaveDir, search: this.#search });

    // Disk use, star, retention prune and Clean up names (viewerMaintenance.js).
    registerMaintenanceIpc({ ipc: this.#ipc, fromViewer, getWindow: () => this.#window, getSaveDir: this.#getSaveDir, retention: this.#retention });
  }

  #actionItems(folder) {
    try {
      const items = loadItems(folder);
      return { ok: true, items, markdown: toMarkdown(items), csv: toCsv(items) };
    } catch {
      return { ok: false, error: "There is no summary yet." };
    }
  }

  /** True once after open(folder, null, { pack: true }): the page then opens its Share pack dialog. */
  #takeOpenPack() {
    const v = this.#openPack;
    this.#openPack = false;
    return v;
  }

  /** True once after open(folder, null, { follow: true }): the page then opens its Follow-up dialog. */
  #takeOpenFollow() {
    const v = this.#openFollow;
    this.#openFollow = false;
    return v;
  }

  /** Remove the IPC handlers and close the window. */
  dispose() {
    this.#askAbort?.abort();
    this.#ipc.dispose();
    this.#ipcRegistered = false;
    if (this.#window && !this.#window.isDestroyed()) this.#window.destroy();
    this.#window = null;
  }

  /** Reload the viewer without raising it, when it is showing `folder`. */
  reloadIfShowing(folder) {
    if (this.#window && !this.#window.isDestroyed() && this.#folder === folder) this.#window.webContents.reload();
  }

  /** Tell the viewer showing `folder` where its summary stands (queued, running, failed, or the finished text), without reloading it. */
  pushSummaryState(folder) {
    if (!this.#window || this.#window.isDestroyed() || this.#folder !== folder) return;
    let summary = "";
    try {
      summary = fs.readFileSync(path.join(folder, "summary.md"), "utf8");
    } catch {
      // not written (yet)
    }
    this.#window.webContents.send("plugin:recorder:local-viewer-summary", { status: this.#getSummaryStatus(folder), summary });
  }

  /** Open the viewer on the open action items list (the digest notification's click). */
  openItems() {
    this.open(null, null, { view: "open-items" });
  }

  /**
   * Open (or re-point) the viewer. `folder` null opens search-only; `focus` "summary" or "notes" scrolls to that section; `view` "open-items"
   * starts on that list; with `pack` the Share pack dialog opens on the recording.
   */
  open(folder = null, focusIndex = null, { pack: openPack = false, follow: openFollow = false, focus = null, view = null } = {}) {
    this.#askAbort?.abort(); // the page reloads on another recording: its pending question would only hold the model
    this.#folder = folder;
    this.#openPack = openPack && folder !== null;
    this.#openFollow = openFollow && folder !== null;
    this.#focusIndex = focusIndex;
    this.#focus = focus;
    this.#view = view;
    if (this.#window && !this.#window.isDestroyed()) {
      this.#window.webContents.reload();
      this.#window.show();
      this.#window.focus();
      return;
    }
    this.#window = new BrowserWindow({
      width: 1280,
      height: 800,
      title: "Meeting Recording",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(VIEWER_DIR, "viewerPreload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // The viewer is a single local page: no navigation, no new windows.
    guardNavigation(this.#window.webContents);
    this.#window.on("closed", () => {
      this.#askAbort?.abort(); // a question still waiting for the model stops with its window
      this.#window = null;
    });
    this.#window.loadFile(path.join(VIEWER_DIR, "viewer.html"));
  }
}

module.exports = ViewerWindow;
module.exports.loadFolderData = loadFolderData;
