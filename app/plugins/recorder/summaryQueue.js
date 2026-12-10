const fs = require("node:fs");
const path = require("node:path");
const summaryHistory = require("./summaryHistory");
const busEvents = require("./busEvents");
const { summarizeMissing } = require("./summarizer");

const SUMMARY_RETRY_MS = 3 * 60 * 1000;
const SUMMARY_SWEEP_MS = 15 * 60 * 1000;
const SWEEP_FIRST_MS = 45000;

/**
 * The summary queue of the recorder: one summary at a time, its per-folder status (the one source for the viewer window and
 * the live panel), the ETA from past runs, retries, cancel and the sweep for recordings that still have no summary.
 */
class SummaryQueue {
  #d;
  #queue = Promise.resolve();
  #pending = 0;
  #byFolder = new Map();
  #run = null; // { folder, controller } of the summary in flight, so Cancel can abort its request
  #template = new Map(); // folder -> template id chosen for the queued or running summary (by hand); absent means the recording's own or auto
  #dropped = new Set(); // queued folders cancelled before their turn
  #cancelled = new Set(); // folders the user cancelled: the sweep leaves them alone until Summarize is used by hand
  #sweepTimer = null;

  /**
   * @param {object} deps
   * @param {() => boolean} deps.isEnabled - summaries are configured
   * @param {() => object} deps.getSummaryConfig - recorder.summary
   * @param {() => string} deps.getSaveDir
   * @param {object} deps.hooks - setTrayStatus, onSummaryState, onSummary, summaryHistoryFile
   * @param {(title: string, body: string) => void} deps.notify
   * @param {(msg: object) => void} deps.publish - AppBus publisher
   * @param {Function & {flush: Function}} deps.notifyLive - the throttled live-panel push
   * @param {(folder: string, signal: AbortSignal) => Promise<object>} deps.summarize - resolves { ok, text | error }
   */
  constructor(deps) {
    this.#d = deps;
  }

  /** The template id picked by hand for a queued or running summary of `folder` (undefined when none). */
  templateId(folder) {
    return this.#template.get(folder);
  }

  /** True when the user cancelled the summary of `folder` (until Summarize is used by hand again). */
  isCancelled(folder) {
    return this.#cancelled.has(folder);
  }

  /** @returns {{phase: "idle"|"queued"|"running"|"done"|"failed"|"cancelled", attempt?: number, startedAt?: number, etaMs?: number|null, error?: string, retrying?: boolean}} */
  getStatus(folder) {
    return this.#byFolder.get(folder) ?? { phase: "idle" };
  }

  // The summary state of each folder: queued, running + startedAt/etaMs, done, failed + error, cancelled.
  #setFolderSummary(folder, state) {
    this.#byFolder.set(folder, state);
    this.#d.hooks.onSummaryState?.(folder);
    this.#d.notifyLive();
  }

  // Summaries run on a local model and take a minute or two, so say that one has started, show it in the
  // tray and the live panel, and say how it ended: a silent wait looks like nothing happened.
  // One summary at a time, in order. The model server has a single slot, so two requests at once queue behind each other and
  // the later one can hit its timeout while it only waited; a recording started meanwhile must not matter either.
  enqueue(folder, attempt = 1, done = null) {
    this.#pending++;
    this.#setFolderSummary(folder, { phase: "queued", attempt });
    this.#showQueue();
    this.#queue = this.#queue
      .then(() => (this.#dropped.delete(folder) ? { ok: false, cancelled: true, error: "cancelled" } : this.#summarizeInBackground(folder, attempt)))
      .then((result) => {
        done?.(result);
        // A failure (server busy or restarting) is tried again twice, a few minutes apart, whatever is recording by then.
        // A summary someone asked for by hand (done) is not retried behind their back, and neither is a cancelled one.
        if (!result.ok && !result.cancelled && attempt < 3 && !done) {
          this.#setFolderSummary(folder, { phase: "failed", attempt, error: String(result.error ?? "").slice(0, 200), retrying: true });
          const retry = setTimeout(() => this.enqueue(folder, attempt + 1), SUMMARY_RETRY_MS);
          retry.unref?.();
        }
      })
      .catch((error) => console.warn("[Recorder] Summary queue error:", error.message))
      .finally(() => {
        this.#pending--;
        this.#showQueue();
      });
  }

  /** A summary asked for by hand (the viewer's button): waits its turn behind running ones; resolves with { ok, text | error }. */
  summarizeQueued(folder, templateId = null) {
    if (!this.#d.isEnabled()) return Promise.resolve({ ok: false, error: "Summaries are not enabled." });
    this.#cancelled.delete(folder);
    if (templateId) this.#template.set(folder, templateId);
    else this.#template.delete(folder);
    return new Promise((resolve) => this.enqueue(folder, 1, resolve)).finally(() => this.#template.delete(folder));
  }

  /** Cancel the summary of `folder`: abort the request when it is running, drop it when it is queued. No retry follows. */
  cancel(folder) {
    const phase = this.getStatus(folder).phase;
    if (phase !== "queued" && phase !== "running") return false;
    this.#cancelled.add(folder);
    this.#setFolderSummary(folder, { phase: "cancelled" });
    if (this.#run?.folder === folder) this.#run.controller.abort();
    else this.#dropped.add(folder);
    this.#showQueue();
    return true;
  }

  #showQueue() {
    const n = this.#pending - this.#dropped.size;
    this.#d.hooks.setTrayStatus?.(n > 0 ? `Summarizing meeting${n > 1 ? ` (${n} waiting)` : ""}...` : "", "summary");
  }

  /** Start the periodic sweep for summaries missed because the model server was down or busy when a recording ended. */
  startSweeps() {
    const first = setTimeout(() => this.#sweepMissing(), SWEEP_FIRST_MS);
    first.unref?.();
    this.#sweepTimer = setInterval(() => this.#sweepMissing(), SUMMARY_SWEEP_MS);
    this.#sweepTimer.unref?.();
  }

  dispose() {
    clearInterval(this.#sweepTimer);
  }

  // Finished recordings still without a summary (a failure that ran out of retries, or an app restart mid-summary).
  async #sweepMissing() {
    if (!this.#d.isEnabled() || this.#pending > 0) return;
    this.#pending++;
    try {
      const n = await summarizeMissing(this.#d.getSaveDir(), this.#d.getSummaryConfig(), {
        shouldStop: () => this.#pending > 1,
        skip: (folder) => this.#cancelled.has(folder),
        summarize: (folder) => this.#summarizeInBackground(folder, 1, true),
      });
      if (n) this.#d.notify("Meeting summaries caught up", `${n} earlier recording${n === 1 ? "" : "s"} now ${n === 1 ? "has" : "have"} a summary.md.`);
    } finally {
      this.#pending--;
    }
  }

  /** @returns {Promise<{ok: boolean, text?: string, error?: string, cancelled?: boolean}>} */
  async #summarizeInBackground(folder, attempt = 1, quiet = false) {
    const { hooks, notify, publish } = this.#d;
    console.info("[Recorder] Summarizing the recording");
    const startedAt = Date.now();
    const file = hooks.summaryHistoryFile;
    let size = 0;
    try {
      size = fs.statSync(path.join(folder, "meta.json")).size;
    } catch {
      // the summarizer reports a missing meta.json
    }
    const etaMs = file ? summaryHistory.estimate(summaryHistory.load(file), size) : null;
    const controller = new AbortController();
    this.#run = { folder, controller };
    this.#setFolderSummary(folder, { phase: "running", attempt, startedAt, etaMs });
    if (!quiet) notify("Summarizing the meeting", "summary.md will appear next to the transcript in a minute or two.");
    const result = await this.#d.summarize(folder, controller.signal);
    this.#run = null;
    if (controller.signal.aborted) {
      console.info("[Recorder] Summary cancelled");
      return { ok: false, cancelled: true, error: "cancelled" };
    }
    if (result.ok) {
      console.info("[Recorder] Summary saved");
      if (file) summaryHistory.record(file, { ms: Math.max(1, Date.now() - startedAt), size });
      this.#setFolderSummary(folder, { phase: "done" });
      if (!quiet) notify("Meeting summary saved", "summary.md is next to the transcript.");
      hooks.onSummary?.(folder);
      publish(busEvents.summaryReady(folder));
    } else {
      console.warn(`[Recorder] Summary failed: ${result.error}`);
      this.#setFolderSummary(folder, { phase: "failed", attempt, error: String(result.error ?? "").slice(0, 200), retrying: false });
      publish(busEvents.summaryFailed(folder, result.error));
      hooks.setTrayStatus?.("Summary failed, trying again later (or retry from the recordings viewer)", "summary");
      if (!quiet) notify("Meeting summary failed", "The transcript was saved. Is the summary server (Strata) running? Retry from the recording viewer.");
    }
    this.#d.notifyLive.flush();
    return result;
  }
}

module.exports = SummaryQueue;
