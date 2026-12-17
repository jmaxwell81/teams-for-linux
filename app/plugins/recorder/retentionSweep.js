const retention = require("./retention");

const RETENTION_FIRST_MS = 90 * 1000;
const RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;

/** What a prune would remove (recorder.retention.*), the prune itself and the daily sweep that runs it or logs a dry run. */
class RetentionSweep {
  #d;
  #timers = [];

  /**
   * @param {object} deps
   * @param {object} deps.config - the recorder config (read per use)
   * @param {() => string} deps.getSaveDir
   * @param {(dir: string, meta: object) => boolean} deps.isBusy - a recording that must not be pruned
   * @param {() => boolean} deps.isActive - the recorder is enabled and not recording (the sweep runs only then)
   * @param {(title: string, body: string) => void} deps.notify
   * @param {() => void} [deps.onPruned] - a prune ran (the search index drops what is gone)
   */
  constructor(deps) {
    this.#d = deps;
  }

  #options() {
    const r = this.#d.config.retention ?? {};
    return {
      days: Math.max(0, Math.floor(Number(r.days)) || 0),
      scope: r.scope === "folder" ? "folder" : "media",
      keepAudio: r.keepAudio === true,
      keepStarred: r.keepStarred !== false,
      auto: r.auto === true,
    };
  }

  /** What a prune would remove right now (nothing when recorder.retention.days is 0). */
  getPlan() {
    const o = this.#options();
    const items = o.days > 0 ? retention.selectPrunable(retention.readRetentionRecords(this.#d.getSaveDir(), (d, m) => this.#d.isBusy(d, m)), o) : [];
    return { ...o, items, count: items.length, bytes: items.reduce((n, i) => n + i.bytes, 0) };
  }

  /** Delete what getPlan lists, selected afresh now. */
  pruneNow() {
    const plan = this.getPlan();
    const done = retention.applyPrune(this.#d.getSaveDir(), plan.items, plan);
    this.#d.onPruned?.();
    console.info(`[Recorder] Retention pruned ${done.pruned} recording${done.pruned === 1 ? "" : "s"}`);
    return done;
  }

  // Dry run unless recorder.retention.auto: it only logs how many recordings a prune would remove.
  #sweep() {
    if (!this.#d.isActive()) return;
    const plan = this.getPlan();
    if (plan.days <= 0 || plan.count === 0) return;
    if (plan.auto) {
      const done = this.pruneNow();
      if (done.pruned > 0) this.#d.notify("Old recordings pruned", `${done.pruned} recording${done.pruned === 1 ? "" : "s"} older than ${plan.days} days.`);
    } else {
      console.info(`[Recorder] Retention (dry run): ${plan.count} recording${plan.count === 1 ? "" : "s"} would be pruned`);
    }
  }

  start() {
    const first = setTimeout(() => this.#sweep(), RETENTION_FIRST_MS);
    const daily = setInterval(() => this.#sweep(), RETENTION_SWEEP_MS);
    this.#timers = [first, daily];
    for (const t of this.#timers) t.unref?.();
  }

  dispose() {
    for (const t of this.#timers) clearTimeout(t);
    this.#timers = [];
  }
}

module.exports = RetentionSweep;
