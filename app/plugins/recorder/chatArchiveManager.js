const { createIpcScope } = require("./ipcScope");
const { downloadFile } = require("./fileDownload");
const { computeSince, findPreviousArchive, ChatArchiveSession } = require("./chatArchive");

const CHECKPOINT_MS = 2000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 500 * 1024 * 1024; // all the files of one archive
const FINISH_WAIT_MS = 120000; // the longest the end of an archive waits for downloads still running

/**
 * "Archive this chat": asks the renderer to scroll the open chat back over a
 * range (today / this week / all) and writes what comes back. Independent of
 * the meeting recorder, so both can run at once into separate folders.
 */
class ChatArchiveManager {
  #getSaveDir;
  #getTarget;
  #config;
  #hooks;
  #session = null;
  #sender = null;
  #timer = null;
  #registered = false;
  #ipc = createIpcScope();
  #params = null;
  #interactive = false;
  #lastDir = null;
  #fetching = new Set();
  #fileBytes = 0;
  #epoch = 0; // bumped when an archive ends, so a download still running for it is ignored
  #unwatch = null;
  #finishing = false;
  #downloads = Promise.resolve();

  /**
   * @param {object} o
   * @param {object} o.config - config.recorder
   * @param {() => string} o.getSaveDir
   * @param {() => Electron.WebContents | null} o.getTarget - the Teams page whose open chat is archived
   * @param {{ setStatus?: (text: string) => void, notify?: (title: string, body: string) => void, onFinished?: (dir: string) => void, onChange?: () => void, onState?: (state: {phase: string, captured?: number, dir?: string, count?: number, message?: string}) => void }} [o.hooks]
   */
  constructor({ config, getSaveDir, getTarget, hooks = {} }) {
    this.#config = config ?? {};
    this.#getSaveDir = getSaveDir;
    this.#getTarget = getTarget;
    this.#hooks = hooks;
  }

  isRunning() {
    return this.#session !== null;
  }

  registerIpc() {
    if (this.#registered) return;
    this.#registered = true;
    const mine = (event) => this.#sender && event.sender === this.#sender;

    // The renderer found the open chat: its thread id and title.
    this.#ipc.on("plugin:recorder:archive-start", (event, info) => {
      if (!mine(event) || !this.#session) return;
      this.#bindThread(String(info?.threadId ?? "").slice(0, 200), info?.title);
    });
    // New messages from the scroll-back, already limited to the bound thread.
    this.#ipc.on("plugin:recorder:archive-batch", (event, payload) => {
      if (!mine(event) || !this.#session || !Array.isArray(payload?.messages)) return;
      this.#session.add(payload.messages.slice(0, 500));
      this.#schedule();
      this.#fetchFiles();
    });
    // Progress: how many messages so far.
    this.#ipc.on("plugin:recorder:archive-progress", (event, p) => {
      if (!mine(event) || !this.#session) return;
      this.#hooks.setStatus?.(`Archiving chat: ${Number(p?.captured) || 0} messages, scrolling...`);
      this.#hooks.onState?.({ phase: "running", captured: Number(p?.captured) || 0 });
    });
    // The run ended (finished, cancelled, failed, nothing open). Always saves what was captured.
    this.#ipc.on("plugin:recorder:archive-done", (event, result) => {
      if (!mine(event) || !this.#session) return;
      this.#finish(result).catch(() => {});
    });
  }

  /** The folder of the last archive this run finished, for the in-page Save chat button. */
  getLastDir() {
    return this.#lastDir;
  }

  /**
   * @param {"today"|"week"|"all"} range
   * @param {{interactive?: boolean}} [opts] - interactive (the in-page button): do not open the viewer by itself, report state instead
   * @returns {boolean} false when it could not start
   */
  start(range, { interactive = false } = {}) {
    if (this.isRunning()) return false;
    const target = this.#getTarget();
    if (!target || target.isDestroyed()) return false;
    let since;
    try {
      since = computeSince(range, Date.now(), this.#config.weekStart ?? 1);
    } catch {
      return false;
    }
    this.#params = { range, since };
    this.#interactive = interactive;
    this.#session = new ChatArchiveSession({ baseDir: this.#getSaveDir(), range, since, threadId: "" });
    this.#sender = target;
    this.#hooks.setStatus?.("Archiving chat: scrolling...");
    this.#hooks.onState?.({ phase: "running", captured: 0 });
    this.#hooks.onChange?.();
    this.#watch(target);
    target.send("plugin:recorder:archive-command", { action: "start", sinceMs: since });
    return true;
  }

  // The Teams page going away (closed, crashed, reloaded) ends the run: its scroller will never report done.
  #watch(target) {
    const lost = () => this.#finish({ reason: "error" }).catch(() => {});
    // did-navigate fires only for a committed, non-in-page main-frame navigation (a reload or a new page); Teams moving between
    // chats stays in the document and does not reach it.
    const onNavigate = () => lost();
    target.once("render-process-gone", lost);
    target.once("destroyed", lost);
    target.on("did-navigate", onNavigate);
    this.#unwatch = () => {
      target.removeListener?.("render-process-gone", lost);
      target.removeListener?.("destroyed", lost);
      target.removeListener?.("did-navigate", onNavigate);
    };
  }

  /** Remove the IPC listeners; a running archive is asked to stop first. */
  dispose() {
    this.cancel();
    this.#ipc.dispose();
    this.#registered = false;
  }

  cancel() {
    if (!this.isRunning() || !this.#sender || this.#sender.isDestroyed()) return false;
    this.#sender.send("plugin:recorder:archive-command", { action: "cancel" });
    return true;
  }

  // Incremental mode: once the renderer reports which conversation is open, an
  // earlier archive of it that already covers the requested range is extended
  // with newer messages only (the scroll-back then stops at its newest message).
  #bindThread(threadId, title) {
    const { range, since } = this.#params;
    const prev = findPreviousArchive(this.#getSaveDir(), threadId);
    // The earlier archive already covers the range (it reached the start of the history, or began no later than this range does):
    // only what is newer than its newest message is scrolled for.
    const contiguous = prev && (prev.meta.reachedTopOfHistory === true || (prev.meta.since != null && since != null && prev.meta.since <= since));
    // One that stopped early (cancelled) is still added to when the whole chat is asked for: the full history is read again and
    // messages already saved are skipped by id, so the gap is filled and nothing is saved twice.
    const appendable = Boolean(prev) && (contiguous || since == null);
    this.#session = new ChatArchiveSession({ baseDir: this.#getSaveDir(), range, since, threadId, previous: appendable ? prev : null });
    this.#session.setTitle(title);
    if (contiguous) {
      const newest = prev.meta.transcript.reduce((a, e) => Math.max(a, e.timestamp), 0);
      this.#sender?.send("plugin:recorder:archive-command", { action: "since", sinceMs: Math.max(since ?? 0, newest) });
    }
  }

  #schedule() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      try {
        this.#session?.checkpoint();
      } catch (error) {
        console.warn("[ChatArchive] Checkpoint failed", { code: error.code });
      }
    }, CHECKPOINT_MS);
  }

  // Files linked from messages are downloaded with the Teams session's own sign-in; one at a time, each capped in size.
  #fetchFiles() {
    const session = this.#session;
    const target = this.#sender;
    if (!session || !target || target.isDestroyed() || !target.session?.fetch) return;
    for (const f of session.pendingFiles()) {
      const key = `${f.id}\n${f.href}`;
      if (this.#fetching.has(key)) continue;
      this.#fetching.add(key);
      const epoch = this.#epoch;
      this.#downloads = this.#downloads.then(async () => {
        try {
          if (epoch !== this.#epoch) return;
          const room = MAX_TOTAL_FILE_BYTES - this.#fileBytes;
          const bytes = room > 0 ? await downloadFile((url) => require("electron").net.request({ url, session: target.session, redirect: "manual", useSessionCookies: true }), f.href, { maxBytes: Math.min(MAX_FILE_BYTES, room) }) : null;
          if (epoch !== this.#epoch) return; // the archive finished while this ran: its files are not part of it
          if (bytes) this.#fileBytes += bytes.length;
          session.setFile(f.id, f.href, bytes);
        } catch {
          session.setFile(f.id, f.href, null);
        }
      });
    }
  }

  async #finish(result) {
    if (this.#finishing || !this.#session) return; // a second done (cancel racing the natural end) must not finish twice
    this.#finishing = true;
    const session = this.#session;
    try {
      await Promise.race([this.#downloads.catch(() => {}), new Promise((resolve) => setTimeout(resolve, FINISH_WAIT_MS).unref?.())]);
      this.#complete(session, result);
    } finally {
      this.#finishing = false;
    }
  }

  #complete(session, result) {
    this.#epoch++;
    this.#unwatch?.();
    this.#unwatch = null;
    this.#fetching.clear();
    this.#fileBytes = 0;
    this.#downloads = Promise.resolve();
    clearTimeout(this.#timer);
    this.#timer = null;
    if (typeof result?.notes === "string" && result.notes.trim()) session.setNotes(result.notes.trim());
    let dir = null;
    try {
      dir = session.finish({ reason: String(result?.reason ?? "error"), reachedTop: result?.reachedTop === true });
    } catch (error) {
      console.error("[ChatArchive] Could not write the archive", { code: error.code });
    }
    this.#session = null;
    this.#sender = null;
    this.#hooks.setStatus?.("");
    this.#hooks.onChange?.();
    if (dir) this.#lastDir = dir;
    this.#hooks.onState?.(dir ? { phase: "done", dir, count: session.count } : { phase: "failed", message: result?.reason === "no-chat-open" ? "Open a chat first." : "No messages were captured." });
    if (dir) {
      const partial = result?.reason === "cancelled" || result?.reason === "error";
      this.#hooks.notify?.(
        `${session.appended ? "Chat archive updated" : "Chat archive saved"}${partial ? " (partial)" : ""}`,
        `${session.count} messages${session.added !== session.count ? `, ${session.added} new` : ""}`,
      );
      if (!this.#interactive) this.#hooks.onFinished?.(dir);
    } else {
      this.#hooks.notify?.("Chat archive", result?.reason === "no-chat-open" ? "Open a chat first." : "No messages were captured.");
    }
  }
}

module.exports = ChatArchiveManager;
