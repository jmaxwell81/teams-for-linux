"use strict";

// Recording viewer, Meaning search: the Text | Meaning switch beside the search box, results from the search index grouped by
// recording, and the index status line with its Rebuild button. Everything from the index is meeting text: it is put on the page with
// textContent only. Loaded before library.js.
(function () {
  const { $, el, fns } = window.ViewerCommon;
  const BADGE = { transcript: "transcript", chat: "chat", summary: "summary", action: "action item", notes: "notes", brief: "pre-meeting brief", shot: "screenshot text" };
  const BADGE = { transcript: "transcript", chat: "chat", summary: "summary", action: "action item", notes: "notes", shot: "screenshot text", chapter: "chapter" };
  const NOTE = {
    off: "Meaning search is off (recorder.search.mode). Showing text matches.",
    "not-ready": "The search index is not built yet. Showing text matches.",
    error: "Meaning search is not available right now. Showing text matches.",
    "bad-request": "That search cannot be run as a meaning search. Showing text matches.",
  };

  let mode = "text";
  try {
    if (localStorage.getItem("searchMode") === "meaning") mode = "meaning";
  } catch {
    // storage unavailable: the default is fine
  }

  function setMode(next) {
    mode = next;
    $("mode-text").setAttribute("aria-pressed", String(next === "text"));
    $("mode-meaning").setAttribute("aria-pressed", String(next === "meaning"));
    try {
      localStorage.setItem("searchMode", next);
    } catch {
      // not remembered
    }
    $("global-search").dispatchEvent(new Event("input"));
  }

  const when = (ts) => (ts ? new Date(ts).toLocaleString() : "");

  /** Where a hit opens: a transcript row, or the summary or notes block. */
  function openHit(h) {
    if (h.kind === "summary" || h.kind === "action") return window.recorderViewer.open(h.dir, undefined, "summary");
    if (h.kind === "brief") return window.recorderViewer.open(h.dir, undefined, "brief");
    if (h.kind === "notes") return window.recorderViewer.open(h.dir, undefined, "notes");
    return window.recorderViewer.open(h.dir, h.row >= 0 ? h.row : undefined);
  }

  /**
   * Run a meaning search and fill `box`. Resolves false when it could not (off, not ready, error): the caller shows the text search
   * instead and passes the reason's note.
   */
  async function runMeaning(box, q) {
    const res = await window.recorderViewer.semanticSearch({ query: q, k: 30 }).catch(() => ({ ok: false, reason: "error" }));
    if (!res.ok) return { ok: false, note: NOTE[res.reason] ?? NOTE.error };
    box.replaceChildren();
    if (res.remote) box.append(el("div", "note", "Search text is sent to the embeddings server you configured on another machine."));
    if (!res.hits.length) box.append(el("div", "no-hits", "No similar passages"));
    const groups = new Map();
    for (const h of res.hits) {
      if (!groups.has(h.dir)) groups.set(h.dir, { title: h.title, ts: h.ts, hits: [] });
      groups.get(h.dir).hits.push(h);
    }
    for (const g of groups.values()) {
      const head = el("div", "hit-group", g.title);
      head.append(el("span", "hit-date", when(g.ts)));
      box.append(head);
      for (const h of g.hits) {
        const item = el("div", "hit kind-row");
        item.tabIndex = 0;
        item.append(el("span", `kind-badge kind-${BADGE[h.kind] ? h.kind : "transcript"}`, BADGE[h.kind] ?? h.kind), el("span", "hit-line", h.text.replaceAll(/\s+/g, " ").slice(0, 220)));
        const open = () => openHit(h);
        item.addEventListener("click", open);
        item.addEventListener("keydown", (e) => e.key === "Enter" && open());
        box.append(item);
      }
    }
    box.hidden = false;
    return { ok: true };
  }

  // ── index status ──
  let pollTimer = null;
  function describe(s) {
    if (s.mode === "off") return "Meaning search is off.";
    if (s.building) return s.progress?.total ? `Indexing: ${s.progress.done} of ${s.progress.total} recordings` : "Looking for changes…";
    const kind = s.mode === "local" ? "local mode: fuzzy wording, not true meaning" : `endpoint mode${s.model ? ` (${s.model.replace(/^endpoint:/, "")})` : ""}`;
    const base = s.passages ? `Indexed ${s.recordings.toLocaleString()} recording${s.recordings === 1 ? "" : "s"}, ${s.passages.toLocaleString()} passages, ${kind}` : "The search index is empty.";
    return s.error ? `${base}. Last update failed (${s.error}).` : base;
  }

  async function refreshStatus(nudge) {
    clearTimeout(pollTimer);
    const s = await window.recorderViewer.indexStatus(nudge === true).catch(() => null);
    const line = $("index-status");
    if (!s) return;
    line.replaceChildren(document.createTextNode(describe(s)));
    if (s.remote) line.append(el("span", "warn", " Passage text is sent to an embeddings server on another machine."));
    $("btn-rebuild").hidden = s.mode === "off";
    $("btn-rebuild").disabled = s.building;
    $("index-row").hidden = s.mode === "off" && !s.passages;
    if (s.building) pollTimer = setTimeout(refreshStatus, 1500);
  }

  function init() {
    $("mode-text").addEventListener("click", () => setMode("text"));
    $("mode-meaning").addEventListener("click", () => setMode("meaning"));
    $("btn-rebuild").addEventListener("click", async () => {
      $("btn-rebuild").disabled = true;
      await window.recorderViewer.rebuildIndex().catch(() => null);
      refreshStatus();
    });
    setMode(mode);
    refreshStatus(true);
  }

  fns.meaning = { mode: () => mode, run: runMeaning, init };
})();
