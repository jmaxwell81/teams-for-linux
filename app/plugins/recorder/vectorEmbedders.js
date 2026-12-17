"use strict";

// Embedding providers for the recordings search index (vectorIndex.js). Both have one shape:
//   { id: string, remote: boolean, embed(texts: string[], {signal?}) => Promise<Float32Array[]> }
// Every vector is L2-normalised, so cosine similarity is a dot product. `id` names the model and dimension; the index stores it on
// every passage and never compares vectors from different ids.

const LOCAL_DIM = 512;
const LOCAL_ID = `local-ngram-v1-${LOCAL_DIM}`;

/** L2-normalise in place; an all-zero vector stays zero (it matches nothing). */
function normalise(vec) {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  if (sum > 0) {
    const inv = 1 / Math.sqrt(sum);
    for (let i = 0; i < vec.length; i++) vec[i] *= inv;
  }
  return vec;
}

// Very common English words carry little meaning; they count for a fraction of a content word (a stand-in for IDF, which a
// stateless embedder cannot learn from the corpus).
const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "for", "is", "it", "we", "i", "you", "he", "she", "they", "that", "this", "with", "as", "be", "are", "was", "were", "so", "but", "if", "do", "not", "have", "has", "can", "will", "just", "yeah", "um", "uh", "ok", "okay"]);

/** 32-bit FNV-1a over a string; `seed` makes independent hash families. */
function fnv(str, seed = 0x811c9dc5) {
  let h = seed;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

/**
 * The built-in embedder. Hashed features, no model and no download: word unigrams and bigrams plus 3 to 5 character n-grams of
 * each word (with word-boundary markers), counted with a sublinear tf (1 + ln tf), hashed with a signed hash into 512 dimensions
 * and L2-normalised. It matches typos, plurals, word endings and partial overlap ("recieve" ~ "receive", "meeting" ~
 * "meetings"). It does NOT know synonyms or meaning ("car" is not close to "automobile").
 *
 * @param {string} text
 * @returns {Float32Array}
 */
function embedLocalText(text) {
  const feats = new Map(); // feature -> [count, weight]
  const add = (key, weight) => {
    const f = feats.get(key);
    if (f) f[0]++;
    else feats.set(key, [1, weight]);
  };
  const words = String(text ?? "")
    .normalize("NFKD")
    .replaceAll(/\p{M}+/gu, "")
    .toLowerCase()
    .match(WORD_RE) ?? [];
  let prev = "";
  for (const word of words.slice(0, 600)) {
    const w = word.length > 40 ? word.slice(0, 40) : word;
    const weight = STOP.has(w) ? 0.25 : 1;
    add(`w${w}`, weight);
    if (prev) add(`b${prev} ${w}`, 0.2 + 0.4 * Math.min(weight, STOP.has(prev) ? 0.25 : 1));
    prev = w;
    if (w.length < 3) continue;
    const padded = ` ${w} `;
    for (let n = 3; n <= 5; n++) {
      for (let i = 0; i + n <= padded.length; i++) add(`c${padded.slice(i, i + n)}`, 0.35 * weight);
    }
  }
  const vec = new Float32Array(LOCAL_DIM);
  for (const [key, [count, weight]] of feats) {
    const sign = fnv(key, 0x9747b28c) & 1 ? 1 : -1;
    vec[fnv(key) % LOCAL_DIM] += sign * weight * (1 + Math.log(count)); // sublinear tf
  }
  return normalise(vec);
}

/** The offline embedder (see embedLocalText). */
function createLocalEmbedder() {
  return {
    id: LOCAL_ID,
    dim: LOCAL_DIM,
    remote: false,
    async embed(texts) {
      return texts.map(embedLocalText);
    },
  };
}

// ── OpenAI-compatible endpoint ───────────────────────────────────────────────

/** True for localhost, 127.0.0.0/8 and ::1: text sent there never leaves this machine. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

function isLoopbackHost(hostname) {
  const h = String(hostname ?? "").replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/**
 * Validate recorder.search.embeddings; null when unusable. Same rules as the summary endpoint (http or https only), plus: an API key is
 * never sent over plain http to a machine other than this one, and a redirect is never followed.
 *
 * @param {{endpoint?: string, model?: string, apiKey?: string}} cfg
 * @returns {{base: string, model: string, apiKey: string, remote: boolean} | null}
 */
function resolveEmbeddingsConfig(cfg) {
  let url;
  try {
    url = new URL(String(cfg?.endpoint ?? ""));
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null; // credentials in the URL would end up in logs and history
  const remote = !isLoopbackHost(url.hostname);
  const apiKey = typeof cfg?.apiKey === "string" ? cfg.apiKey.trim() : "";
  if (apiKey && remote && url.protocol === "http:") return null;
  return {
    base: url.href.replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\/v1(\/embeddings)?$/, ""),
    model: String(cfg?.model || "").trim() || "text-embedding",
    apiKey,
    remote,
  };
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

/**
 * An embedder that calls any OpenAI-compatible POST {base}/v1/embeddings server (Ollama, llama-server --embeddings, vLLM, OpenAI).
 * Texts go out in batches; a timeout, a network error, a 429 or a 5xx is retried with a short back-off, any other 4xx fails at once.
 * Errors carry a short code only, never the request or response text.
 *
 * @param {object} cfg - recorder.search.embeddings
 * @param {object} [o]
 * @param {typeof fetch} [o.fetchFn]
 * @param {number} [o.batchSize=32]
 * @param {number} [o.timeoutMs=60000]
 * @param {number} [o.retries=2]
 * @param {number} [o.backoffMs=500]
 * @returns {{id: string, remote: boolean, embed: Function} | null} null when the config is unusable
 */
function createEndpointEmbedder(cfg, { fetchFn = fetch, batchSize = 32, timeoutMs = 60000, retries = 2, backoffMs = 500 } = {}) {
  const resolved = resolveEmbeddingsConfig(cfg);
  if (!resolved) return null;
  const size = Math.max(1, Math.min(256, Math.floor(batchSize) || 32));
  let dim = 0;

  async function requestBatch(batch, signal) {
    let lastError = new Error("embeddings: failed");
    for (let attempt = 0; attempt <= retries; attempt++) {
      signal?.throwIfAborted();
      try {
        const headers = { "Content-Type": "application/json" };
        if (resolved.apiKey) headers.Authorization = `Bearer ${resolved.apiKey}`;
        const timeout = AbortSignal.timeout(timeoutMs);
        const res = await fetchFn(`${resolved.base}/v1/embeddings`, {
          method: "POST",
          headers,
          body: JSON.stringify({ model: resolved.model, input: batch, encoding_format: "float" }),
          redirect: "error",
          signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        });
        if (!res.ok) {
          const err = new Error(`embeddings: HTTP ${res.status}`);
          err.retry = res.status === 429 || res.status >= 500;
          throw err;
        }
        if ((Number(res.headers?.get?.("content-length")) || 0) > MAX_RESPONSE_BYTES) throw Object.assign(new Error("embeddings: response too large"), { retry: false });
        const bodyText = await res.text();
        if (bodyText.length > MAX_RESPONSE_BYTES) throw Object.assign(new Error("embeddings: response too large"), { retry: false });
        const json = JSON.parse(bodyText);
        const data = Array.isArray(json?.data) ? [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : [];
        if (data.length !== batch.length) throw Object.assign(new Error("embeddings: wrong number of vectors"), { retry: false });
        return data.map((d) => {
          const e = d?.embedding;
          if (!Array.isArray(e) || e.length === 0 || e.length > 8192 || !e.every(Number.isFinite)) throw Object.assign(new Error("embeddings: bad vector"), { retry: false });
          if (dim && e.length !== dim) throw Object.assign(new Error("embeddings: dimension changed"), { retry: false });
          const f32 = Float32Array.from(e);
          if (!f32.every(Number.isFinite)) throw Object.assign(new Error("embeddings: bad vector"), { retry: false }); // a double beyond float range becomes Infinity
          return normalise(f32);
        });
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        lastError = error;
        const transient = error.retry ?? true; // network errors and timeouts have no flag: retry them
        if (!transient || attempt === retries) break;
        await sleep(backoffMs * 2 ** attempt, signal);
      }
    }
    throw Object.assign(new Error(lastError.message?.startsWith("embeddings:") ? lastError.message : "embeddings: request failed"), { code: lastError.name === "TimeoutError" ? "ETIMEDOUT" : lastError.code });
  }

  return {
    id: `endpoint:${resolved.model}`, // the dimension is stored beside it on every passage
    remote: resolved.remote,
    async embed(texts, { signal } = {}) {
      const out = [];
      for (let i = 0; i < texts.length; i += size) {
        const vectors = await requestBatch(texts.slice(i, i + size), signal);
        dim ||= vectors[0].length;
        out.push(...vectors);
      }
      return out;
    },
  };
}

module.exports = { createLocalEmbedder, createEndpointEmbedder, embedLocalText, resolveEmbeddingsConfig, isLoopbackHost, normalise, LOCAL_DIM, LOCAL_ID };
