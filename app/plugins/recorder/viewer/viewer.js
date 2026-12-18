"use strict";

// Recording viewer: synchronised transcript, screenshot timeline and audio, plus search across every recording. Reads what the
// main process hands it through the preload bridge (window.recorderViewer). This file opens the recording and wires the page;
// the features are in transcript.js, player.js, summary.js and library.js (shared state: viewerCommon.js).
(function () {
  const T = window.RecorderTimeline;
  const { S, $, el, fns } = window.ViewerCommon;
  const { buildTranscript, setActive, filterTranscript } = fns;
  const { showShot, syncTo, seekTo, stopPlay, startPlay, audioMs } = fns;
  const { renderSummary, setSummaryStatus, summarizeLabel, initLibrary } = fns;

  // ── Init ──────────────────────────────────────────────────────────────────
  function init() {
    const { meta } = S.data;
    $("empty").hidden = true;
    $("transcript-panel").hidden = false;
    $("title").textContent = meta.title || "Meeting recording";
    const mins = Math.round((meta.duration || 0) / 60000);
    $("meta-line").textContent = `${new Date(meta.recordedAt).toLocaleString()} · ${mins} min · ${meta.participants.length} participants`;
    $("btn-reveal").hidden = false;
    $("btn-rename").hidden = false;
    $("btn-addimg").hidden = false;
    $("btn-export").hidden = meta.shots.length === 0;
    $("btn-ocr").hidden = !S.data.canReadText || meta.kind === "chat" || !meta.transcript.some((e) => e.source === "shot");
    $("btn-library").hidden = false;
    fns.initPackDialog();
    fns.initCropDialog();
    fns.initDemoDialog();
    fns.initFollowUpDialog();
    $("btn-summary").hidden = !S.data.canSummarize;
    const pick = $("summary-template");
    pick.hidden = !S.data.canSummarize || !S.data.templates?.length;
    pick.replaceChildren(...(S.data.templates ?? []).map((t) => Object.assign(el("option", null, t.custom ? `${t.name} (yours)` : t.name), { value: t.id })));
    pick.value = S.data.meta.summaryTemplate && (S.data.templates ?? []).some((t) => t.id === S.data.meta.summaryTemplate) ? S.data.meta.summaryTemplate : "default";
    $("btn-summary").textContent = summarizeLabel();
    buildTranscript();
    $("btn-mark").hidden = meta.kind === "chat";
    fns.initNotes?.();
    fns.renderPins();
    // Ask about this recording: only a finished one (a recording still running has no complete file), and only when the summary model is set up.
    if (S.data.ask && meta.state !== "recording") {
      $("rec-ask").hidden = false;
      fns.initRecordingAsk();
    }

    $("transcript-list").addEventListener("click", (e) => {
      const row = e.target.closest(".entry");
      if (row && !e.target.closest(".e-edit, .e-del, .e-edit-box, .e-ocr, .e-pick")) seekTo(Number(row.dataset.idx));
    });

    const hasShots = meta.shots.length > 0;
    $("screen-panel").hidden = !(hasShots || S.data.audioUrl);
    $("transcript-panel").classList.toggle("full-width", $("screen-panel").hidden);
    if (hasShots) {
      $("scrubber").max = String(meta.shots.length - 1);
      $("scrubber").addEventListener("input", (e) => {
        stopPlay();
        const i = Number(e.target.value);
        showShot(i);
        syncTo(meta.shots[i].timestamp);
        if (S.data.audioUrl) $("audio").currentTime = T.audioSeconds(meta.shots[i].timestamp, meta.audioOffsetMs);
      });
      $("tl-prev").addEventListener("click", () => { stopPlay(); showShot(S.shotIdx - 1); syncTo(meta.shots[S.shotIdx].timestamp); });
      $("tl-next").addEventListener("click", () => { stopPlay(); showShot(S.shotIdx + 1); syncTo(meta.shots[S.shotIdx].timestamp); });
      showShot(0);
    } else {
      for (const id of ["scrubber", "tl-prev", "tl-next", "tl-time", "tl-play"]) $(id).hidden = true;
    }
    $("tl-play").addEventListener("click", () => (S.playTimer ? stopPlay() : startPlay()));

    if (S.data.audioUrl) {
      const audio = $("audio");
      audio.src = S.data.audioUrl;
      audio.hidden = false;
      // Playback drives the highlight: the current line follows the audio.
      audio.addEventListener("timeupdate", () => syncTo(audioMs()));
      audio.addEventListener("play", () => ($("tl-play").textContent = "⏸"));
      audio.addEventListener("pause", () => ($("tl-play").textContent = "▶"));
    }

    renderSummary(S.data.summary);
    $("brief-block").hidden = !S.data.brief;
    if (S.data.brief) window.MiniMarkdown.render($("brief-body"), S.data.brief);
    fns.initChapters();
    fns.initRelated();
    $("notes-block").hidden = !S.data.notes;
    window.Linkify.fill($("notes-body"), S.data.notes || "");
    if (S.data.summary) $("summary-block").open = true; // the summary and action items are what you came for: always shown open
    if (S.data.focus === "summary" && S.data.summary) $("summary-block").scrollIntoView?.({ block: "start" });
    setSummaryStatus(S.data.summaryStatus);
    // A summary, action item or notes hit opens its section and scrolls to it.
    const block = S.data.focusBlock ? $(`${S.data.focusBlock}-block`) : null;
    if (block && !block.hidden) {
      block.open = true;
      block.scrollIntoView({ block: "start" });
    }
    if (Number.isInteger(S.data.focusIndex) && S.entryEls[S.data.focusIndex]) {
      const row = S.entryEls[S.data.focusIndex];
      setActive(S.data.focusIndex);
      row.classList.add("flash");
      row.scrollIntoView({ block: "center" });
    }
  }

  $("search-input").addEventListener("input", filterTranscript);
  $("btn-library").addEventListener("click", () => window.recorderViewer.home());
  $("btn-reveal").addEventListener("click", () => window.recorderViewer.reveal());
  $("btn-export").addEventListener("click", async () => {
    const b = $("btn-export");
    const label = b.textContent;
    b.disabled = true;
    const r = await window.recorderViewer.exportShots().catch(() => ({ ok: false, error: "Export failed." }));
    b.textContent = r.ok ? `Saved ${r.count} images` : r.canceled ? label : r.error || "Export failed.";
    b.disabled = false;
    if (!r.canceled) setTimeout(() => { b.textContent = label; }, 3000);
  });
  $("btn-rename").addEventListener("click", () => {
    const h1 = $("title");
    if (h1.querySelector("input")) return;
    const old = S.data.meta.title || "";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "title-edit";
    input.maxLength = 200;
    input.value = old;
    h1.textContent = "";
    h1.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      let title = old;
      if (save && input.value.trim() && input.value.trim() !== old) {
        const r = await window.recorderViewer.rename(input.value).catch(() => ({ ok: false, error: "Rename failed." }));
        if (r.ok) {
          S.data.meta.title = r.title;
          S.data.folder = r.folder;
          title = r.title;
        } else {
          $("meta-line").textContent = r.error || "Rename failed.";
        }
      }
      h1.textContent = title || "Meeting recording";
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  });

  fns.meaning.init();
  window.recorderViewer.load().then((loaded) => {
    S.data = loaded;
    if (S.data && S.data.meta) init();
    else initLibrary();
  });
})();
