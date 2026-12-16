"use strict";

const { msToTimestamp } = require("./format");

const REQUEST_TIMEOUT_MS = 120000;
const MAX_QUEUE = 10;
const DEFAULT_MODEL = "whisper-1";

/**
 * Full URL of an OpenAI-compatible transcription endpoint, from either a base
 * URL ("http://localhost:8080") or the full path. Only http(s) is accepted.
 * Returns null for anything else.
 */
function normalizeEndpoint(endpoint) {
  if (typeof endpoint !== "string" || endpoint.trim() === "") return null;
  let url;
  try {
    url = new URL(endpoint.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!/\/audio\/transcriptions\/?$/.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/audio/transcriptions`;
  }
  return url.href;
}

/**
 * POST one audio file to an OpenAI-compatible /v1/audio/transcriptions server
 * (whisper.cpp server, faster-whisper-server, ...). Plain fetch, no dependency.
 *
 * @returns {Promise<Array<{start: number, end: number, text: string}>>} segments in seconds
 * @throws on a network error or a non-2xx reply
 */
async function transcribeChunk(data, { endpoint, model = DEFAULT_MODEL, language, fetchFn = fetch, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const form = new FormData();
  form.append("file", new Blob([data], { type: "audio/webm" }), "chunk.webm");
  form.append("model", model || DEFAULT_MODEL);
  form.append("response_format", "verbose_json");
  if (language) form.append("language", language);
  const res = await fetchFn(endpoint, { method: "POST", body: form, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseTranscription(await res.json());
}

/** Segments from a verbose_json reply, or one segment from a plain {text} reply. */
function parseTranscription(body) {
  const segments = Array.isArray(body?.segments)
    ? body.segments
        .filter((s) => typeof s?.text === "string" && s.text.trim())
        .map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: s.text.trim() }))
    : [];
  if (segments.length > 0) return segments;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  return text ? [{ start: 0, end: 0, text }] : [];
}

/**
 * True when captions (or chat) already cover [startMs, endMs] of the meeting,
 * in which case speech-to-text is skipped. Pure.
 */
function windowHasCaptions(transcript, startMs, endMs) {
  return transcript.some((e) => !e.source && e.timestamp >= startMs - 5000 && e.timestamp <= endMs);
}

/** Transcript rows (source "asr") for the segments of a chunk that began at chunkStartMs. */
function segmentsToEntries(segments, chunkStartMs, author = "Speaker") {
  return segments.map((s) => {
    const timestamp = Math.max(0, Math.round(chunkStartMs + s.start * 1000));
    return { elapsed: msToTimestamp(timestamp), timestamp, author, text: s.text, source: "asr" };
  });
}

/**
 * Serial queue that sends audio chunks to the endpoint and hands the resulting
 * rows to `onEntries`. It degrades quietly: a failing endpoint logs ONE warning
 * per outage (not one per chunk) and the recording carries on without text.
 */
class TranscriptionQueue {
  #opts;
  #queue = [];
  #running = false;
  #failing = false;

  /**
   * @param {object} o
   * @param {string} o.endpoint - normalized URL
   * @param {string} [o.model]
   * @param {string} [o.language]
   * @param {(entries: object[]) => void} o.onEntries
   * @param {(startMs: number, endMs: number) => boolean} o.skip - true when captions already cover the window
   * @param {Function} [o.fetchFn]
   */
  constructor(o) {
    this.#opts = o;
  }

  /** @returns {boolean} false when the queue is full and the chunk was dropped */
  push(data, startMs, endMs) {
    if (this.#queue.length >= MAX_QUEUE) return false;
    this.#queue.push({ data, startMs, endMs });
    this.#run();
    return true;
  }

  async #run() {
    if (this.#running) return;
    this.#running = true;
    try {
      while (this.#queue.length > 0) {
        const { data, startMs, endMs } = this.#queue.shift();
        if (this.#opts.skip(startMs, endMs)) continue;
        try {
          const segments = await transcribeChunk(data, this.#opts);
          this.#failing = false;
          const entries = segmentsToEntries(segments, startMs);
          if (entries.length > 0) this.#opts.onEntries(entries);
        } catch (error) {
          if (!this.#failing) {
            this.#failing = true;
            console.warn("[Recorder] Speech-to-text endpoint unavailable; continuing without it", { code: error.code });
          }
        }
      }
    } finally {
      this.#running = false;
    }
  }

  /** Resolves when everything queued so far has been handled. */
  async idle() {
    while (this.#running || this.#queue.length > 0) await new Promise((r) => setTimeout(r, 10));
  }
}

module.exports = { normalizeEndpoint, transcribeChunk, parseTranscription, windowHasCaptions, segmentsToEntries, TranscriptionQueue };
