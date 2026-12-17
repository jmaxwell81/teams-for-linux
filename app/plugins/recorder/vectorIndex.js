"use strict";

/*
 * The recordings search index: one persistent vector index over everything the recorder writes (transcript windows, summary
 * sections, action items, notes.md, chat archives, screenshot captions and OCR text).
 *
 * Contract for other code (the MCP tools, "Ask your meetings", the meeting pack):
 *   const index = createVectorIndex({ dir, embedder, log });         // dir: the recorder's own data folder, never a recording folder
 *   await index.sync(saveDir, { signal, onProgress, skip });        // incremental; re-chunks only changed recordings
 *   const hits = await index.query("who owns the AWS renewal", { k: 10, kinds: ["summary", "action"], rec, since, until });
 *      -> [{ rec, title, kind, row, startMs, ts, text, score }]  best first. `rec` is the recording's folder name (never a path),
 *         `row` is the transcript row to open (kind transcript, chat, shot) or a section number, `score` is cosine similarity.
 *   const merged = hybridMerge(bm25Hits, hits, { k: 10, weight: 0.5 });
 *      Both inputs are ranked lists, best first. Hits are matched on recording + row ({rec|folder, row|index}); the result
 *      is the reciprocal-rank fusion (1 / (60 + rank)) of the two lists, so BM25 scores and cosine scores never need
 *      to be put on one scale. `weight` is the vector list's share (0 to 1).
 *   index.removeRecording(rec), index.stats(), index.rebuild() (empties the index; run sync() after it).
 *
 * An embedder is { id, remote, embed(texts, {signal}) -> Promise<Float32Array[]> } with L2-normalised vectors (vectorEmbedders.js). Its id is
 * stored on every passage with the vector's length, and a query only looks at passages with the same id and length: switching
 * provider re-indexes, and vectors from two models are never compared. Passage text is untrusted meeting text: it is stored and
 * returned as data and never logged. Every failure comes out as an Error with a short `code`; a damaged index file is detected
 * (version, integrity check, SQLite errors), deleted and rebuilt.
 */

const nodeFs = require("node:fs");
const path = require("node:path");
const { chunkRecording, textHash } = require("./vectorChunker");
const { loadChapters } = require("./chapters");

const SCHEMA_VERSION = 1;
const CHUNKER_VERSION = 1; // bump when chunking changes: every recording is re-chunked
const FILE_NAME = "recorder-search-index.sqlite";
const SIG_FILES = ["meta.json", "summary.md", "notes.md", "brief.md", "actions.json", "action-items.json"];
const SIG_FILES = ["meta.json", "summary.md", "notes.md", "actions.json", "action-items.json", "chapters.json"];
const MAX_META_BYTES = 60 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MATRIX_IDLE_MS = 5 * 60 * 1000;
const yieldNow = () => new Promise((resolve) => setImmediate(resolve));

/** A recording is a plain folder name: no separators, no dot-names, no control characters. */
function isRecName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && ![...name].some((c) => c === "/" || c === "\\" || c.charCodeAt(0) < 32) && name !== "." && name !== ".." && !name.startsWith(".");
}

function codeError(code, message) {
  return Object.assign(new Error(message ?? code), { code });
}

/** Min-heap of the k best (score, index) pairs; the root is the worst of the kept ones. */
class TopK {
  #k;
  #scores;
  #items;
  size = 0;
  constructor(k) {
    this.#k = k;
    this.#scores = new Float32Array(k);
    this.#items = new Int32Array(k);
  }
  get min() {
    return this.size < this.#k ? -Infinity : this.#scores[0];
  }
  push(score, item) {
    const s = this.#scores;
    const it = this.#items;
    if (this.size < this.#k) {
      let i = this.size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (s[p] <= score) break;
        s[i] = s[p];
        it[i] = it[p];
        i = p;
      }
      s[i] = score;
      it[i] = item;
    } else if (score > s[0]) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= this.#k) break;
        if (c + 1 < this.#k && s[c + 1] < s[c]) c++;
        if (s[c] >= score) break;
        s[i] = s[c];
        it[i] = it[c];
        i = c;
      }
      s[i] = score;
      it[i] = item;
    }
  }
  /** [{score, item}] best first. */
  sorted() {
    return Array.from({ length: this.size }, (_, i) => ({ score: this.#scores[i], item: this.#items[i] })).sort((a, b) => b.score - a.score || a.item - b.item);
  }
}

/**
 * @param {object} o
 * @param {string} o.dir - folder for the index file (created 0700)
 * @param {{id: string, embed: Function}} o.embedder
 * @param {{warn?: Function, info?: Function}} [o.log] - receives short codes only, never text
 * @param {typeof import("node:fs")} [o.fs]
 * @param {() => number} [o.now]
 * @param {number} [o.batchSize=32] - passages per embed call
 */
function createVectorIndex({ dir, embedder, log = {}, fs = nodeFs, now = Date.now, batchSize = 32 }) {
  let current = embedder;
  let db = null;
  let matrix = null;
  let matrixTimer = null;
  let syncing = null;
  const file = path.join(dir, FILE_NAME);

  // ── file ──
  function openDb() {
    if (db) return db;
    const { DatabaseSync } = require("node:sqlite");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // not ours to change
    }
    const attempt = () => {
      // The file exists with mode 0600 before SQLite opens it; its journal and WAL files copy that mode.
      fs.closeSync(fs.openSync(file, "a", 0o600));
      fs.chmodSync(file, 0o600);
      const d = new DatabaseSync(file);
      try {
        d.exec("PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = NORMAL;");
        d.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)");
        const row = d.prepare("SELECT v FROM meta WHERE k = 'version'").get();
        if (row && Number(row.v) !== SCHEMA_VERSION) throw codeError("EINDEXVERSION");
        if (!row) {
          d.exec(`CREATE TABLE IF NOT EXISTS recs (rec TEXT PRIMARY KEY, mtime_sig TEXT NOT NULL, indexed_at INTEGER NOT NULL, title TEXT, ts INTEGER, n INTEGER);
            CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, rec TEXT NOT NULL, kind TEXT NOT NULL, row INTEGER, text_hash TEXT NOT NULL, text TEXT NOT NULL, start_ms INTEGER, ts INTEGER, model TEXT NOT NULL, dim INTEGER NOT NULL, vec BLOB NOT NULL);
            CREATE INDEX IF NOT EXISTS chunks_rec ON chunks(rec);
            CREATE INDEX IF NOT EXISTS chunks_model ON chunks(model, dim);`);
          d.prepare("INSERT INTO meta (k, v) VALUES ('version', ?)").run(String(SCHEMA_VERSION));
        } else if (d.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") {
          throw codeError("EINDEXCORRUPT");
        }
        return d;
      } catch (error) {
        try {
          d.close();
        } catch {
          // already unusable
        }
        throw error;
      }
    };
    try {
      db = attempt();
    } catch (error) {
      // A damaged, foreign or older-format file is replaced by an empty index; the next sync fills it again.
      log.warn?.("[Recorder] Search index file unusable, rebuilding", { code: error.code });
      for (const suffix of ["", "-journal", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
      db = attempt();
    }
    return db;
  }

  function dropMatrix() {
    matrix = null;
    clearTimeout(matrixTimer);
    matrixTimer = null;
  }

  /** Run a database action; a SQLite corruption error resets the file and surfaces as EINDEXCORRUPT (callers degrade to text search). */
  function guard(fn) {
    try {
      return fn(openDb());
    } catch (error) {
      if (/malformed|not a database|corrupt|disk image/i.test(String(error?.message)) && !error.code?.startsWith?.("EINDEX")) {
        log.warn?.("[Recorder] Search index damaged, resetting", { code: error.code });
        try {
          db?.close();
        } catch {
          // gone already
        }
        db = null;
        dropMatrix();
        for (const suffix of ["", "-journal", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
        throw codeError("EINDEXCORRUPT", "search index was damaged and has been reset");
      }
      throw error;
    }
  }

  const transaction = (d, fn) => {
    d.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      d.exec("COMMIT");
      return out;
    } catch (error) {
      try {
        d.exec("ROLLBACK");
      } catch {
        // nothing to roll back
      }
      throw error;
    }
  };

  // ── signatures ──
  function signature(recDir) {
    const parts = [];
    for (const name of SIG_FILES) {
      try {
        const st = fs.statSync(path.join(recDir, name));
        parts.push(`${name}:${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {
        // absent
      }
    }
    return parts.some((p) => p.startsWith("meta.json:")) ? `c${CHUNKER_VERSION}|${current.id}|${parts.join(",")}` : null;
  }

  function readText(file2) {
    try {
      if (fs.statSync(file2).size > MAX_TEXT_FILE_BYTES) return "";
      return fs.readFileSync(file2, "utf8");
    } catch {
      return "";
    }
  }

  // ── writing ──
  async function indexRecording(rec, recDir, sig, { signal, skip }) {
    const metaFile = path.join(recDir, "meta.json");
    if (fs.statSync(metaFile).size > MAX_META_BYTES) return "skipped";
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    } catch {
      return "skipped"; // half-written or not a recording
    }
    if (!meta || typeof meta !== "object" || meta.state === "recording" || skip?.(recDir, meta)) return "skipped";
    const emb = current; // one embedder for this whole recording: a settings change mid-sync must not label model A's vectors as model B's
    const passages = chunkRecording({ meta, summary: readText(path.join(recDir, "summary.md")), notes: readText(path.join(recDir, "notes.md")), brief: readText(path.join(recDir, "brief.md")) });
    const passages = chunkRecording({ meta, summary: readText(path.join(recDir, "summary.md")), notes: readText(path.join(recDir, "notes.md")), chapters: loadChapters(recDir).chapters });
    // Vectors of passages that did not change (same text, same model) are reused, so an appended chat or a re-summary embeds only what is new.
    const known = new Map();
    guard((d) => {
      for (const r of d.prepare("SELECT text_hash, vec FROM chunks WHERE rec = ? AND model = ?").all(rec, emb.id)) known.set(r.text_hash, r.vec);
    });
    const fresh = passages.filter((p) => !known.has(p.hash));
    const vectors = new Map();
    for (let i = 0; i < fresh.length; i += batchSize) {
      signal?.throwIfAborted();
      const batch = fresh.slice(i, i + batchSize);
      const out = await emb.embed(
        batch.map((p) => p.text),
        { signal },
      );
      if (!Array.isArray(out) || out.length !== batch.length) throw codeError("EEMBED", "embedder returned the wrong number of vectors");
      batch.forEach((p, j) => vectors.set(p.hash, out[j]));
      await yieldNow();
    }
    signal?.throwIfAborted();
    const ts = Date.parse(meta.recordedAt) || Number(meta.startTime) || 0;
    const title = String(meta.title || rec).slice(0, 300);
    guard((d) =>
      transaction(d, () => {
        d.prepare("DELETE FROM chunks WHERE rec = ?").run(rec);
        const ins = d.prepare("INSERT INTO chunks (rec, kind, row, text_hash, text, start_ms, ts, model, dim, vec) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        let n = 0;
        let dim = 0;
        for (const p of passages) {
          let blob = known.get(p.hash);
          let len;
          if (blob) {
            len = blob.byteLength / 4;
          } else {
            const v = vectors.get(p.hash);
            if (!(v instanceof Float32Array)) throw codeError("EEMBED", "embedder returned a bad vector");
            blob = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
            len = v.length;
          }
          if (dim && len !== dim) throw codeError("EEMBED", "embedder returned vectors of different lengths");
          dim = len;
          ins.run(rec, p.kind, p.row, p.hash, p.text, Math.max(0, Math.round(p.startMs)), ts, emb.id, len, blob);
          n++;
        }
        d.prepare("INSERT OR REPLACE INTO recs (rec, mtime_sig, indexed_at, title, ts, n) VALUES (?, ?, ?, ?, ?, ?)").run(rec, sig, now(), title, ts, n);
      }),
    );
    dropMatrix();
    return "indexed";
  }

  function removeRecording(rec) {
    if (!isRecName(rec)) throw codeError("EBADREC", "not a recording name");
    guard((d) =>
      transaction(d, () => {
        d.prepare("DELETE FROM chunks WHERE rec = ?").run(rec);
        d.prepare("DELETE FROM recs WHERE rec = ?").run(rec);
      }),
    );
    dropMatrix();
  }

  /**
   * Bring the index up to date with `saveDir`. Recordings whose files (meta.json, summary.md, notes.md, actions.json) are unchanged
   * since they were indexed are skipped without being read; changed ones are re-chunked; folders that are gone are removed.
   * One recording at a time, yielding to the event loop between batches. A recording still being recorded is skipped.
   *
   * @param {string} saveDir
   * @param {{signal?: AbortSignal, onProgress?: (p: {done: number, total: number}) => void, skip?: (dir: string, meta: object) => boolean}} [opts]
   * @returns {Promise<{indexed: number, skipped: number, removed: number, failed: number, aborted: boolean, error?: string}>}
   */
  function sync(saveDir, opts = {}) {
    if (syncing) return syncing; // one at a time: a second call joins the running one
    syncing = runSync(saveDir, opts).finally(() => {
      syncing = null;
    });
    return syncing;
  }

  async function runSync(saveDir, { signal, onProgress, skip } = {}) {
    const result = { indexed: 0, skipped: 0, removed: 0, failed: 0, aborted: false };
    let folders;
    try {
      folders = fs.readdirSync(saveDir, { withFileTypes: true }).filter((e) => e.isDirectory() && isRecName(e.name)).map((e) => e.name);
    } catch (error) {
      // An unreadable save folder is not a reason to empty the index.
      return { ...result, error: error.code ?? "EREAD" };
    }
    try {
      const known = guard((d) => {
        d.prepare("DELETE FROM chunks WHERE model != ?").run(current.id); // another provider's vectors are never compared with ours
        return new Map(d.prepare("SELECT rec, mtime_sig FROM recs").all().map((r) => [r.rec, r.mtime_sig]));
      });
      const present = new Set(folders);
      for (const rec of known.keys()) {
        if (!present.has(rec)) {
          removeRecording(rec);
          result.removed++;
        }
      }
      const todo = [];
      for (const rec of folders) {
        const sig = signature(path.join(saveDir, rec));
        if (sig === null) {
          if (known.has(rec)) (removeRecording(rec), result.removed++);
          continue;
        }
        if (known.get(rec) === sig) result.skipped++;
        else todo.push([rec, sig]);
      }
      let done = 0;
      onProgress?.({ done, total: todo.length });
      for (const [rec, sig] of todo) {
        if (signal?.aborted) {
          result.aborted = true;
          break;
        }
        try {
          const outcome = await indexRecording(rec, path.join(saveDir, rec), sig, { signal, skip });
          result[outcome === "indexed" ? "indexed" : "skipped"]++;
        } catch (error) {
          if (signal?.aborted) {
            result.aborted = true;
            break;
          }
          result.failed++;
          result.error = error.code ?? error.name ?? "EFAIL";
          log.warn?.("[Recorder] Search index could not index a recording", { code: result.error });
          // The embedding server being down fails every recording alike: stop and retry at the next trigger.
          if (error.code === "EEMBED" || error.message?.startsWith("embeddings:") || error.code === "ETIMEDOUT" || error.code === "ECONNREFUSED" || error.cause?.code === "ECONNREFUSED") break;
        }
        onProgress?.({ done: ++done, total: todo.length });
        await yieldNow();
      }
    } catch (error) {
      result.failed++;
      result.error = error.code ?? "EFAIL";
      log.warn?.("[Recorder] Search index sync failed", { code: result.error });
    }
    return result;
  }

  /** Empty the index (the file stays); run sync() afterwards to fill it again. */
  function rebuild() {
    guard((d) => transaction(d, () => d.exec("DELETE FROM chunks; DELETE FROM recs;")));
    dropMatrix();
  }

  // ── reading ──
  /** The vectors of one model and dimension as one Float32Array (row i at i * dim), with what the filters need. Cached until a write. */
  function loadMatrix(model, dim) {
    if (matrix && matrix.model === model && matrix.dim === dim) {
      clearTimeout(matrixTimer); // in use: the idle clock starts again
      matrixTimer = setTimeout(dropMatrix, MATRIX_IDLE_MS);
      matrixTimer.unref?.();
      return matrix;
    }
    const m = guard((d) => {
      const n = d.prepare("SELECT COUNT(*) AS n FROM chunks WHERE model = ? AND dim = ?").get(model, dim).n;
      if (!n) return null;
      const vecs = new Float32Array(n * dim);
      const ids = new Int32Array(n);
      const kinds = new Uint8Array(n);
      const ts = new Float64Array(n);
      const recIdx = new Int32Array(n);
      const kindList = [];
      const recList = [];
      const recMap = new Map();
      let i = 0;
      for (const r of d.prepare("SELECT id, rec, kind, ts, vec FROM chunks WHERE model = ? AND dim = ?").iterate(model, dim)) {
        if (i >= n || r.vec.byteLength !== dim * 4) continue;
        new Uint8Array(vecs.buffer, i * dim * 4, dim * 4).set(r.vec);
        ids[i] = r.id;
        let k = kindList.indexOf(r.kind);
        if (k < 0) k = kindList.push(r.kind) - 1;
        kinds[i] = k;
        ts[i] = r.ts ?? 0;
        let ri = recMap.get(r.rec);
        if (ri === undefined) (ri = recList.push(r.rec) - 1), recMap.set(r.rec, ri);
        recIdx[i] = ri;
        i++;
      }
      return { model, dim, n: i, vecs, ids, kinds, ts, recIdx, kindList, recList, recMap };
    });
    matrix = m;
    clearTimeout(matrixTimer);
    if (m) {
      matrixTimer = setTimeout(dropMatrix, MATRIX_IDLE_MS);
      matrixTimer.unref?.();
    }
    return m;
  }

  /**
   * Brute-force top-k over a loaded matrix. Exported through query(); separate so tests and the benchmark can call it with a query vector.
   * @param {object} m - from loadMatrix
   * @param {Float32Array} q - L2-normalised query
   */
  function scan(m, q, k, { kindMask = -1, recIndex = -1, since = 0, until = Infinity } = {}) {
    const { vecs, dim, n, kinds, recIdx, ts } = m;
    const heap = new TopK(k);
    const filterTs = since > 0 || until < Infinity;
    for (let i = 0, off = 0; i < n; i++, off += dim) {
      if (kindMask !== -1 && !(kindMask & (1 << kinds[i]))) continue;
      if (recIndex !== -1 && recIdx[i] !== recIndex) continue;
      if (filterTs && (ts[i] < since || ts[i] > until)) continue;
      let s = 0;
      for (let j = 0; j < dim; j++) s += vecs[off + j] * q[j];
      if (s > heap.min && s > 1e-4) heap.push(s, i);
    }
    return heap.sorted();
  }

  /**
   * @param {string} text
   * @param {{k?: number, kinds?: string[], rec?: string, since?: number, until?: number, signal?: AbortSignal}} [o] - since/until are epoch ms of the recording
   * @returns {Promise<Array<{rec: string, title: string, kind: string, row: number, startMs: number, ts: number, text: string, score: number}>>}
   */
  async function query(text, { k = 20, kinds, rec, since, until, signal } = {}) {
    const q = String(text ?? "").trim().slice(0, 1000);
    if (!q) return [];
    const limit = Math.max(1, Math.min(200, Math.floor(Number(k)) || 20));
    if (rec !== undefined && !isRecName(rec)) throw codeError("EBADREC", "not a recording name");
    const [qv] = await current.embed([q], { signal });
    if (!(qv instanceof Float32Array)) throw codeError("EEMBED", "embedder returned a bad vector");
    const m = loadMatrix(current.id, qv.length);
    if (!m) return [];
    let kindMask = -1;
    if (Array.isArray(kinds) && kinds.length > 0) {
      kindMask = 0;
      for (const kd of kinds) {
        const i = m.kindList.indexOf(kd);
        if (i >= 0) kindMask |= 1 << i;
      }
    }
    let recIndex = -1;
    if (rec !== undefined) {
      recIndex = m.recMap.get(rec) ?? -2;
      if (recIndex === -2) return [];
    }
    const top = scan(m, qv, limit, { kindMask, recIndex, since: Number(since) || 0, until: Number(until) > 0 ? Number(until) : Infinity });
    if (!top.length) return [];
    return guard((d) => {
      const ids = top.map((t) => m.ids[t.item]);
      const rows = new Map(d.prepare(`SELECT c.id, c.rec, c.kind, c.row, c.start_ms, c.ts, c.text, r.title FROM chunks c LEFT JOIN recs r ON r.rec = c.rec WHERE c.id IN (${ids.map(() => "?").join(",")})`).all(...ids).map((r) => [r.id, r]));
      return top
        .map((t) => ({ r: rows.get(m.ids[t.item]), score: t.score }))
        .filter((x) => x.r)
        .map(({ r, score }) => ({ rec: r.rec, title: r.title ?? r.rec, kind: r.kind, row: r.row, startMs: r.start_ms, ts: r.ts, text: r.text, score }));
    });
  }

  /** @returns {{recordings: number, passages: number, model: string, dim: number, bytes: number}} passages counts the current model only */
  function stats() {
    return guard((d) => {
      const recordings = d.prepare("SELECT COUNT(*) AS n FROM recs").get().n;
      const row = d.prepare("SELECT COUNT(*) AS n, MAX(dim) AS dim FROM chunks WHERE model = ?").get(current.id);
      let bytes = 0;
      try {
        bytes = fs.statSync(file).size;
      } catch {
        // not written yet
      }
      return { recordings, passages: row.n, model: current.id, dim: row.dim ?? 0, bytes };
    });
  }

  function close() {
    dropMatrix();
    try {
      db?.close();
    } catch {
      // already closed
    }
    db = null;
  }

  return {
    sync,
    query,
    removeRecording,
    stats,
    rebuild,
    close,
    /** Use another provider; the next sync re-indexes everything and queries ignore the old vectors at once. */
    setEmbedder(e) {
      current = e;
      dropMatrix();
    },
    get embedder() {
      return current;
    },
    // test and benchmark access
    _loadMatrix: loadMatrix,
    _scan: scan,
    file,
  };
}

/**
 * Fuse a lexical ranking (BM25, substring hits) with the vector ranking by reciprocal rank fusion: score = w / (60 + vectorRank) +
 * (1 - w) / (60 + lexicalRank), ranks starting at 1. A hit in both lists scores higher than the same rank in one. Hits match on
 * recording + row ({rec | folder} and {row | index}), or on `key(hit)` when given. Inputs are not changed.
 *
 * @param {object[]} lexicalHits - best first
 * @param {object[]} vectorHits - best first (vectorIndex.query output)
 * @param {{k?: number, weight?: number, rrfK?: number, key?: (hit: object) => string}} [o]
 * @returns {Array<object>} the fused list, best first, each with `score`, `sources` and the ranks
 */
function hybridMerge(lexicalHits, vectorHits, { k = 20, weight = 0.5, rrfK = 60, key } = {}) {
  const w = Math.max(0, Math.min(1, Number.isFinite(weight) ? weight : 0.5));
  const keyOf = key ?? ((h) => `${h.rec ?? h.folder ?? ""}|${h.row ?? h.index ?? ""}`);
  const merged = new Map();
  const take = (list, name, share) => {
    let rank = 0;
    for (const hit of Array.isArray(list) ? list : []) {
      const id = keyOf(hit);
      const entry = merged.get(id);
      if (entry?.[`${name}Rank`]) continue; // a repeat within one list counts once, at its best rank
      rank++;
      const add = share / (rrfK + rank);
      if (entry) {
        entry.score += add;
        entry[`${name}Rank`] = rank;
        entry.sources.push(name);
        entry.hit = { ...entry.hit, ...hit }; // the fields of both lists, the later list's winning (a new object: inputs are not changed)
      } else {
        merged.set(id, { hit, score: add, sources: [name], [`${name}Rank`]: rank, order: merged.size });
      }
    }
  };
  take(lexicalHits, "lexical", 1 - w);
  take(vectorHits, "vector", w);
  return [...merged.values()]
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, Math.max(1, Math.floor(k) || 20))
    .map((e) => ({ ...e.hit, score: e.score, sources: e.sources, lexicalRank: e.lexicalRank ?? null, vectorRank: e.vectorRank ?? null }));
}

module.exports = { createVectorIndex, hybridMerge, isRecName, TopK, textHash, SCHEMA_VERSION, FILE_NAME };
