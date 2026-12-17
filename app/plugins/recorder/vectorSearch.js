"use strict";

const { createVectorIndex } = require("./vectorIndex");
const { createLocalEmbedder, createEndpointEmbedder, resolveEmbeddingsConfig } = require("./vectorEmbedders");

const START_DELAY_MS = 30 * 1000;
const TRIGGER_DELAY_MS = 5 * 1000;
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;

/** recorder.search.mode: off, local (default) or endpoint. */
function searchMode(cfg) {
  const m = cfg?.mode;
  return m === "off" || m === "endpoint" ? m : "local";
}

/**
 * Keeps the recordings search index (vectorIndex.js) up to date in the background and answers semantic queries for the viewer and for
 * other code. It reads recorder.search.* on every use, so a settings change takes effect at the next sync. Nothing is published on AppBus.
 */
class SearchIndexService {
  #d;
  #index = null;
  #embedderKey = "";
  #embedder = null;
  #timer = null;
  #abort = null;
  #building = false;
  #progress = { done: 0, total: 0 };
  #lastError = "";
  #lastSync = 0;
  #disposed = false;
  #again = false;
  #running = null; // the sync in flight

  /**
   * @param {object} deps
   * @param {() => object} deps.getConfig - recorder.search
   * @param {() => string} deps.getSaveDir
   * @param {string} deps.dir - the recorder's own data folder for the index file
   * @param {(dir: string, meta: object) => boolean} [deps.isLive] - true for a recording still in progress
   * @param {typeof fetch} [deps.fetchFn]
   * @param {object} [deps.log]
   */
  constructor(deps) {
    this.#d = deps;
  }

  mode() {
    return searchMode(this.#d.getConfig());
  }

  /** The embedder for the current settings, or null when search is off or the endpoint settings are unusable. */
  #resolveEmbedder() {
    const cfg = this.#d.getConfig() ?? {};
    const mode = searchMode(cfg);
    if (mode === "off") return null;
    const key = mode === "local" ? "local" : JSON.stringify([cfg.embeddings?.endpoint, cfg.embeddings?.model, cfg.embeddings?.apiKey]);
    if (key === this.#embedderKey) return this.#embedder;
    this.#embedderKey = key;
    this.#embedder = mode === "local" ? createLocalEmbedder() : createEndpointEmbedder(cfg.embeddings, { fetchFn: this.#d.fetchFn });
    return this.#embedder;
  }

  #ensureIndex(embedder) {
    if (this.#disposed) throw Object.assign(new Error("search service stopped"), { code: "EDISPOSED" }); // a late search must not reopen the file
    if (!this.#index) this.#index = createVectorIndex({ dir: this.#d.dir, embedder, log: this.#d.log ?? {} });
    else if (this.#index.embedder !== embedder) {
      this.#index.setEmbedder(embedder);
      if (this.#building) {
        this.#abort?.abort(); // the running sync belongs to the old provider: stop it and start again with the new one
        this.#again = true;
      }
    }
    return this.#index;
  }

  /** First sync shortly after the app starts. */
  start() {
    this.#schedule(START_DELAY_MS);
  }

  /** Something changed (a recording or summary was saved, a recording pruned or opened): sync soon, once for a burst of triggers. */
  trigger() {
    if (this.#disposed || this.mode() === "off") return;
    if (this.#building) this.#again = true;
    else this.#schedule(TRIGGER_DELAY_MS);
  }

  #schedule(ms) {
    if (this.#disposed) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#start(), ms);
    this.#timer.unref?.();
  }

  #start() {
    this.#running = this.#run().finally(() => (this.#running = null));
    return this.#running;
  }

  async #run() {
    if (this.#disposed || this.#building) return;
    const embedder = this.#resolveEmbedder();
    if (!embedder) {
      this.#lastError = this.mode() === "off" ? "" : "bad-endpoint";
      return;
    }
    this.#building = true;
    this.#abort = new AbortController();
    this.#progress = { done: 0, total: 0 };
    try {
      const index = this.#ensureIndex(embedder);
      const r = await index.sync(this.#d.getSaveDir(), {
        signal: this.#abort.signal,
        skip: this.#d.isLive,
        onProgress: (p) => (this.#progress = p),
      });
      this.#lastError = r.error ?? "";
      this.#lastSync = Date.now();
      if (r.failed > 0) this.#schedule(RETRY_AFTER_FAILURE_MS);
    } catch (error) {
      this.#lastError = error.code ?? "EFAIL";
      this.#d.log?.warn?.("[Recorder] Search index sync failed", { code: this.#lastError });
      this.#schedule(RETRY_AFTER_FAILURE_MS);
    } finally {
      this.#building = false;
      this.#abort = null;
      if (this.#disposed) {
        this.#index?.close();
        this.#index = null;
      } else if (this.#again && !this.#disposed) {
        this.#again = false;
        this.#schedule(TRIGGER_DELAY_MS);
      }
    }
  }

  /** Empty the index and build it again from the recordings (the viewer's Rebuild index button). */
  async rebuild() {
    if (this.#disposed) return this.status();
    const embedder = this.#resolveEmbedder();
    if (!embedder) return this.status();
    clearTimeout(this.#timer);
    this.#abort?.abort();
    await this.#running; // the aborted sync unwinds first
    try {
      this.#ensureIndex(embedder).rebuild();
    } catch (error) {
      this.#lastError = error.code ?? "EFAIL";
    }
    this.#start();
    return this.status();
  }

  /**
   * Passages that mean the same as `text`, best first, for the viewer and other code.
   * @returns {Promise<{ok: true, hits: object[], model: string} | {ok: false, reason: "off"|"not-ready"|"error"}>}
   */
  async semanticSearch(text, opts = {}) {
    const embedder = this.#resolveEmbedder();
    if (!embedder) return { ok: false, reason: "off" };
    try {
      const index = this.#ensureIndex(embedder);
      if (index.stats().passages === 0) return { ok: false, reason: "not-ready" };
      return { ok: true, hits: await index.query(text, opts), model: embedder.id, remote: embedder.remote === true };
    } catch (error) {
      this.#d.log?.warn?.("[Recorder] Semantic search failed", { code: error.code });
      return { ok: false, reason: "error" };
    }
  }

  /** What the viewer shows: mode, counts, progress while building, whether passage text goes to another machine. */
  status() {
    const mode = this.mode();
    const cfg = this.#d.getConfig()?.embeddings;
    const base = { mode, building: this.#building, progress: this.#progress, error: this.#lastError, lastSync: this.#lastSync, remote: mode === "endpoint" && (resolveEmbeddingsConfig(cfg)?.remote ?? false), recordings: 0, passages: 0 };
    const embedder = this.#resolveEmbedder();
    if (!embedder) return base;
    try {
      const s = this.#ensureIndex(embedder).stats();
      return { ...base, recordings: s.recordings, passages: s.passages, model: s.model, dim: s.dim };
    } catch (error) {
      return { ...base, error: error.code ?? "EFAIL" };
    }
  }

  /** The recording is gone (retention, delete): drop its passages now. */
  removeRecording(rec) {
    try {
      this.#index?.removeRecording(rec);
    } catch {
      // the next sync finds it
    }
  }

  dispose() {
    this.#disposed = true;
    clearTimeout(this.#timer);
    this.#abort?.abort();
    if (!this.#building) {
      this.#index?.close();
      this.#index = null;
    }
  }
}

module.exports = SearchIndexService;
module.exports.searchMode = searchMode;
