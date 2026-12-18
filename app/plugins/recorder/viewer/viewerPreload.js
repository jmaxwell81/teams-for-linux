const { contextBridge, ipcRenderer } = require("electron");

// The viewer page (CSP-locked, no network) gets exactly these calls and nothing else.
contextBridge.exposeInMainWorld("recorderViewer", {
  load: () => ipcRenderer.invoke("plugin:recorder:local-viewer-load"),
  search: (query) => ipcRenderer.invoke("plugin:recorder:local-viewer-search", String(query ?? "")),
  list: (query, limit) => ipcRenderer.invoke("plugin:recorder:local-viewer-list", String(query ?? ""), Number(limit) || 0),
  ask: (question, scope) => ipcRenderer.invoke("plugin:recorder:local-viewer-ask", String(question ?? ""), scope === "open" ? "open" : "all"),
  cancelAsk: () => ipcRenderer.invoke("plugin:recorder:local-viewer-ask-cancel"),
  home: () => ipcRenderer.invoke("plugin:recorder:local-viewer-home"),
  open: (folder, index, block) => ipcRenderer.invoke("plugin:recorder:local-viewer-open", String(folder ?? ""), Number(index), block ? String(block) : undefined),
  semanticSearch: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-semantic-search", { query: req?.query, k: req?.k, kinds: req?.kinds, rec: req?.rec }),
  indexStatus: (nudge) => ipcRenderer.invoke("plugin:recorder:local-viewer-index-status", nudge === true),
  rebuildIndex: () => ipcRenderer.invoke("plugin:recorder:local-viewer-index-rebuild"),
  exportShots: () => ipcRenderer.invoke("plugin:recorder:local-viewer-export-shots"),
  reveal: () => ipcRenderer.invoke("plugin:recorder:local-viewer-reveal"),
  renameFolder: (dir, title) => ipcRenderer.invoke("plugin:recorder:local-viewer-rename-folder", String(dir ?? ""), String(title ?? "")),
  rename: (title) => ipcRenderer.invoke("plugin:recorder:local-viewer-rename", title),
  addImage: (bytes, caption) => ipcRenderer.invoke("plugin:recorder:local-viewer-add-image", bytes, String(caption ?? "")),
  pickImage: (caption) => ipcRenderer.invoke("plugin:recorder:local-viewer-pick-image", String(caption ?? "")),
  editEntry: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-edit-entry", { uid: req?.uid, index: req?.index, expected: req?.expected, text: req?.text }),
  addBookmark: (ms, label) => ipcRenderer.invoke("plugin:recorder:local-viewer-add-bookmark", Number(ms), String(label ?? "")),
  addNote: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-add-note", { text: req?.text, author: req?.author, at: Number(req?.at) }),
  deleteNote: (uid) => ipcRenderer.invoke("plugin:recorder:local-viewer-delete-note", String(uid ?? "")),
  deleteBookmark: (uid) => ipcRenderer.invoke("plugin:recorder:local-viewer-delete-bookmark", String(uid ?? "")),
  vocabulary: (op, req) => ipcRenderer.invoke("plugin:recorder:local-viewer-vocabulary", String(op), req),
  onSummary: (callback) => {
    ipcRenderer.on("plugin:recorder:local-viewer-summary", (_event, state) => callback(state));
  },
  readText: () => ipcRenderer.invoke("plugin:recorder:local-viewer-read-text"),
  cancelReadText: () => ipcRenderer.invoke("plugin:recorder:local-viewer-cancel-read-text"),
  onReadText: (callback) => {
    ipcRenderer.on("plugin:recorder:local-viewer-ocr", (_event, state) => callback(state));
  },
  cancelSummary: () => ipcRenderer.invoke("plugin:recorder:local-viewer-cancel-summary"),
  summarize: (templateId) => ipcRenderer.invoke("plugin:recorder:local-viewer-summarize", templateId ? String(templateId) : null),
  actionItems: () => ipcRenderer.invoke("plugin:recorder:local-viewer-action-items"),
  packInfo: () => ipcRenderer.invoke("plugin:recorder:local-viewer-pack-info"),
  packCreate: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-pack-create", req),
  cropInfo: () => ipcRenderer.invoke("plugin:recorder:local-viewer-crop-info"),
  cropApply: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-crop-apply", { scope: req?.scope, files: Array.isArray(req?.files) ? req.files.map(String) : undefined, fromMs: req?.fromMs ?? null, toMs: req?.toMs ?? null, rect: { x: req?.rect?.x, y: req?.rect?.y, w: req?.rect?.w, h: req?.rect?.h } }),
  cropRestore: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-crop-restore", { scope: req?.scope, files: Array.isArray(req?.files) ? req.files.map(String) : undefined, fromMs: req?.fromMs ?? null, toMs: req?.toMs ?? null }),
  demoPlan: () => ipcRenderer.invoke("plugin:recorder:local-viewer-demo-plan"),
  demoGenerate: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-demo-generate", { range: { startMs: req?.range?.startMs, endMs: req?.range?.endMs }, formats: { markdown: req?.formats?.markdown === true, pdf: req?.formats?.pdf === true, video: req?.formats?.video === true }, narrate: req?.narrate === true, maxSteps: req?.maxSteps, title: req?.title === undefined ? undefined : String(req.title) }),
  demoCancel: () => ipcRenderer.invoke("plugin:recorder:local-viewer-demo-cancel"),
  demoOpen: (kind) => ipcRenderer.invoke("plugin:recorder:local-viewer-demo-open", String(kind ?? "")),
  onDemoProgress: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("plugin:recorder:viewer-demo-progress", listener);
    return () => ipcRenderer.removeListener("plugin:recorder:viewer-demo-progress", listener);
  },
  packOpen: () => ipcRenderer.invoke("plugin:recorder:local-viewer-pack-open"),
  chaptersMake: (force) => ipcRenderer.invoke("plugin:recorder:local-viewer-chapters-make", force === true),
  chaptersSave: (list) => ipcRenderer.invoke("plugin:recorder:local-viewer-chapters-save", Array.isArray(list) ? list.map((c) => ({ startMs: Number(c?.startMs), title: String(c?.title ?? "") })) : []),
  related: () => ipcRenderer.invoke("plugin:recorder:local-viewer-related"),
  followUpInfo: () => ipcRenderer.invoke("plugin:recorder:local-viewer-followup-info"),
  followUpBuild: (style, polish) => ipcRenderer.invoke("plugin:recorder:local-viewer-followup-build", { style: style === "chat" ? "chat" : "email", polish: polish === true }),
  followUpCopy: (text) => ipcRenderer.invoke("plugin:recorder:local-viewer-followup-copy", String(text ?? "")),
  followUpInsert: (text) => ipcRenderer.invoke("plugin:recorder:local-viewer-followup-insert", String(text ?? "")),
  packRedactPreview: (req) => ipcRenderer.invoke("plugin:recorder:local-viewer-pack-redact-preview", req),
  actionDone: (id, done, dir) => ipcRenderer.invoke("plugin:recorder:local-viewer-action-done", String(id ?? ""), done === true, dir ? String(dir) : null),
  openItems: () => ipcRenderer.invoke("plugin:recorder:local-viewer-open-items"),
  saveActionItems: (format) => ipcRenderer.invoke("plugin:recorder:local-viewer-save-action-items", format === "csv" ? "csv" : "md"),
});

// Housekeeping calls (viewerMaintenance.js): disk use, star, retention prune, Clean up names.
contextBridge.exposeInMainWorld("recorderMaint", {
  status: () => ipcRenderer.invoke("plugin:recorder:local-viewer-maint-status"),
  star: (dir, starred) => ipcRenderer.invoke("plugin:recorder:local-viewer-star", String(dir ?? ""), starred === true),
  prune: () => ipcRenderer.invoke("plugin:recorder:local-viewer-prune"),
  namesPreview: () => ipcRenderer.invoke("plugin:recorder:local-viewer-names-preview"),
  namesApply: (dirs) => ipcRenderer.invoke("plugin:recorder:local-viewer-names-apply", Array.isArray(dirs) ? dirs.map(String) : []),
});
