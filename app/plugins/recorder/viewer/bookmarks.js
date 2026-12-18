"use strict";

// Recording viewer, bookmarks: pins on the timeline, "Add bookmark" at the playhead and delete (two clicks). Editing a label goes
// through the transcript's own inline edit. Loaded by viewer.html after player.js; shares state through window.ViewerCommon.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  const T = window.RecorderTimeline;
  const marks = () => S.data.meta.transcript.map((entry, index) => ({ entry, index })).filter((m) => m.entry.source === "mark");

  /** Where the playhead is, in ms since the recording started: the audio clock, else the active line, else the screenshot on show. */
  function playheadMs() {
    const { meta, audioUrl } = S.data;
    if (audioUrl && !Number.isNaN($("audio").currentTime) && ($("audio").currentTime > 0 || !$("audio").paused)) return Math.round(fns.audioMs());
    const active = meta.transcript[S.activeIdx];
    if (active) return Math.round(active.timestamp || 0);
    return Math.round(meta.shots[S.shotIdx]?.timestamp || 0);
  }

  function renderPins() {
    const box = $("pins");
    const list = S.data.meta.kind === "chat" ? [] : marks();
    box.hidden = list.length === 0;
    const duration = Math.max(S.data.meta.duration || 0, ...list.map((m) => m.entry.timestamp || 0));
    box.replaceChildren(
      ...list.map(({ entry, index }) => {
        const b = el("button", "pin", "\u{1F516}");
        b.type = "button";
        b.style.left = `${T.pinPercent(entry.timestamp, duration)}%`;
        b.title = `${entry.elapsed}${entry.text ? ` ${entry.text}` : ""}`;
        b.setAttribute("aria-label", `Bookmark at ${entry.elapsed}${entry.text ? `: ${entry.text}` : ""}. Jump there.`);
        b.addEventListener("click", () => {
          fns.seekTo(index);
          S.entryEls[index]?.scrollIntoView({ block: "center" });
        });
        return b;
      }),
    );
  }

  async function refresh() {
    await fns.reloadTranscript(false);
    renderPins();
  }

  $("btn-mark").addEventListener("click", async () => {
    if (!S.data?.meta) return;
    const res = await window.recorderViewer.addBookmark(playheadMs(), "").catch(() => ({ ok: false, error: "failed" }));
    if (!res?.ok) {
      $("meta-line").textContent = `Could not add the bookmark: ${res?.error || "failed"}`;
      return;
    }
    await refresh();
    const at = S.data.meta.transcript.findIndex((e) => e.uid === res.entry?.uid);
    if (at >= 0) {
      S.entryEls[at].scrollIntoView({ block: "center" });
      fns.startEdit(S.entryEls[at]); // the label is optional: Escape or leaving the box keeps it empty
    }
  });

  // Delete takes two clicks: the first arms the button ("Delete?"), the second (within 4 seconds) removes the bookmark.
  let armed = null;
  $("transcript-list").addEventListener("click", async (e) => {
    const b = e.target.closest(".e-del");
    if (!b) return;
    const row = b.closest(".entry");
    if (armed?.b !== b) {
      armed?.b.classList.remove("armed");
      clearTimeout(armed?.timer);
      b.classList.add("armed");
      armed = { b, timer: setTimeout(() => { b.classList.remove("armed"); armed = null; }, 4000) };
      return;
    }
    clearTimeout(armed.timer);
    armed = null;
    const entry = S.data.meta.transcript[Number(row.dataset.idx)];
    const isNote = entry?.source === "note";
    const res = await (isNote ? window.recorderViewer.deleteNote(entry?.uid) : window.recorderViewer.deleteBookmark(entry?.uid)).catch(() => ({ ok: false, error: "failed" }));
    if (res?.ok) await refresh();
    else {
      b.classList.remove("armed");
      $("meta-line").textContent = `Could not delete the ${isNote ? "note" : "bookmark"}: ${res?.error || "failed"}`;
    }
  });

  fns.renderPins = renderPins;
})();
