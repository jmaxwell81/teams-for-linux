"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isInsideSaveDir } = require("./search");
const { KINDS } = require("./vectorChunker");
const { isRecName } = require("./vectorIndex");

const MAX_QUERY = 300;
const MAX_K = 50;
const DEFAULT_K = 20;
const FOCUS_BLOCKS = new Set(["summary", "notes", "brief"]);

/** True when `rec` is a folder directly inside saveDir, also after resolving symlinks (a link out of the save folder is refused). */
function recInsideSaveDir(saveDir, rec) {
  if (!isRecName(rec)) return false;
  const dir = path.join(saveDir, rec);
  if (!isInsideSaveDir(saveDir, dir)) return false;
  try {
    const real = fs.realpathSync(dir);
    const root = fs.realpathSync(saveDir);
    return path.dirname(real) === root;
  } catch {
    return false;
  }
}

/**
 * Check what the page sent for a semantic search. Nothing from the page is trusted: the query is a string of 2 to 300 characters,
 * k is bounded, kinds come from an allowlist, rec is a plain folder name inside the save folder.
 *
 * @param {unknown} raw - { query, k, kinds, rec }
 * @param {string} saveDir
 * @returns {{ok: true, query: string, opts: {k: number, kinds?: string[], rec?: string}} | {ok: false, error: string}}
 */
function parseSearchRequest(raw, saveDir) {
  if (!raw || typeof raw !== "object") return { ok: false, error: "bad request" };
  if (typeof raw.query !== "string") return { ok: false, error: "bad query" };
  const query = raw.query.trim();
  if (query.length < 2 || query.length > MAX_QUERY) return { ok: false, error: "bad query" };
  const k = Number.isInteger(raw.k) ? Math.max(1, Math.min(MAX_K, raw.k)) : DEFAULT_K;
  const opts = { k };
  if (raw.kinds !== undefined && raw.kinds !== null) {
    if (!Array.isArray(raw.kinds) || raw.kinds.length > KINDS.length || !raw.kinds.every((x) => KINDS.includes(x))) return { ok: false, error: "bad kinds" };
    if (raw.kinds.length > 0) opts.kinds = [...new Set(raw.kinds)];
  }
  if (raw.rec !== undefined && raw.rec !== null && raw.rec !== "") {
    if (typeof raw.rec !== "string" || !recInsideSaveDir(saveDir, raw.rec)) return { ok: false, error: "bad recording" };
    opts.rec = raw.rec;
  }
  return { ok: true, query, opts };
}

/**
 * The viewer's search channels. `search` is the SearchIndexService (vectorSearch.js).
 * @param {object} o
 * @param {{handle: Function}} o.ipc
 * @param {(event: object) => boolean} o.fromViewer
 * @param {() => string} o.getSaveDir
 * @param {object} o.search
 */
function registerSearchIpc({ ipc, fromViewer, getSaveDir, search }) {
  // Semantic search across everything indexed: { query, k, kinds, rec } -> { ok, hits } | { ok: false, reason }. A hit's dir is built here from its recording name.
  ipc.handle("plugin:recorder:local-viewer-semantic-search", async (event, raw) => {
    if (!fromViewer(event) || !search) return { ok: false, reason: "off" };
    const saveDir = getSaveDir();
    const req = parseSearchRequest(raw, saveDir);
    if (!req.ok) return { ok: false, reason: "bad-request" };
    const res = await search.semanticSearch(req.query, req.opts);
    if (!res.ok) return res;
    const hits = res.hits
      .filter((h) => recInsideSaveDir(saveDir, h.rec))
      .map((h) => ({ dir: path.join(saveDir, h.rec), rec: h.rec, title: h.title, kind: h.kind, row: h.row, startMs: h.startMs, ts: h.ts, text: h.text.slice(0, 600), score: h.score }));
    return { ok: true, hits, remote: res.remote === true };
  });

  // The index status (mode, counts, build progress); asking also nudges a refresh, so edits made since the last build get picked up.
  ipc.handle("plugin:recorder:local-viewer-index-status", (event, nudge) => {
    if (!fromViewer(event) || !search) return { mode: "off", building: false, recordings: 0, passages: 0, progress: { done: 0, total: 0 } };
    if (nudge === true) search.trigger();
    return search.status();
  });

  // Empty the search index and build it again from the recordings.
  ipc.handle("plugin:recorder:local-viewer-index-rebuild", async (event) => {
    if (!fromViewer(event) || !search) return { mode: "off", building: false, recordings: 0, passages: 0, progress: { done: 0, total: 0 } };
    return search.rebuild();
  });
}

module.exports = { registerSearchIpc, parseSearchRequest, recInsideSaveDir, FOCUS_BLOCKS };
