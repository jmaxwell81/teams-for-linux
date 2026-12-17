"use strict";

/**
 * One model request at a time, higher priority first (FIFO within a priority). The local model serves a single request at a
 * time, so a live question must not run beside a summary chunk or a catch-up; between two HTTP requests of a long summary
 * the waiting question goes first. `wrapFetch` makes any fetch-like function pass through the gate.
 */
class LlmGate {
  #busy = false;
  #waiting = [];

  /** How many requests wait behind the running one. */
  get waiting() {
    return this.#waiting.length;
  }

  /**
   * Wait for a turn. Resolves with a release function; rejects when `signal` aborts first.
   * @param {number} [priority] - higher runs first; summaries use 0, questions 1
   * @param {AbortSignal} [signal]
   * @param {() => void} [onQueued] - called when the turn is not immediate
   * @returns {Promise<() => void>}
   */
  acquire(priority = 0, signal, onQueued) {
    signal?.throwIfAborted();
    if (!this.#busy) {
      this.#busy = true;
      return Promise.resolve(() => this.#release());
    }
    onQueued?.();
    return new Promise((resolve, reject) => {
      const waiter = { priority, resolve: () => resolve(() => this.#release()) };
      const onAbort = () => {
        this.#waiting = this.#waiting.filter((w) => w !== waiter);
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      waiter.resolve = ((go) => () => {
        signal?.removeEventListener("abort", onAbort);
        go();
      })(waiter.resolve);
      signal?.addEventListener("abort", onAbort, { once: true });
      const at = this.#waiting.findIndex((w) => w.priority < priority);
      this.#waiting.splice(at === -1 ? this.#waiting.length : at, 0, waiter);
    });
  }

  #release() {
    const next = this.#waiting.shift();
    if (next) next.resolve();
    else this.#busy = false;
  }

  /**
   * A fetch-like function that holds the gate for the whole request. `init.timeoutMs` starts counting when the turn comes, not
   * while waiting for it, so a question queued behind a long summary is not timed out for being polite.
   */
  wrapFetch(fetchFn, priority = 0, onQueued) {
    const gated = async (url, init) => {
      const { timeoutMs, ...rest } = init ?? {};
      const release = await this.acquire(priority, rest.signal, onQueued);
      try {
        const signals = [rest.signal, Number.isFinite(timeoutMs) ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
        return await fetchFn(url, { ...rest, signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0] });
      } finally {
        release();
      }
    };
    gated.gated = true; // postJson hands such a function the timeout separately
    return gated;
  }
}

module.exports = LlmGate;
