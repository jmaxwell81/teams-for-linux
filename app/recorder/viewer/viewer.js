"use strict";

// Recording viewer: synchronised transcript, screenshot timeline and audio,
// plus search across every recording. Reads what the main process hands it
// through the preload bridge (window.recorderViewer); builds all DOM with
// textContent only (no HTML parsing of recording text).
(function () {
  const T = window.RecorderTimeline;
  const $ = (id) => document.getElementById(id);

  let data = null; // { folder, meta, shotUrls, audioUrl, summary, focusIndex, canSummarize }
  let entryEls = [];
  let activeIdx = -1;
  let shotIdx = -1;
  let playTimer = null;

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  // ── Transcript ────────────────────────────────────────────────────────────
  function buildTranscript() {
    const list = $("transcript-list");
    list.replaceChildren();
    entryEls = [];
    const frag = document.createDocumentFragment();
    data.meta.transcript.forEach((entry, i) => {
      const row = el("div", "entry");
      row.dataset.idx = String(i);
      const head = el("div", "e-header");
      head.append(el("span", "e-time", entry.elapsed));
      head.append(el("span", "e-author", entry.author));
      if (entry.source === "chat") head.append(el("span", "e-tag", "chat"));
      if (entry.source === "asr") head.append(el("span", "e-tag", "speech-to-text"));
      row.append(head, el("div", "e-text", entry.text));
      entryEls.push(row);
      frag.append(row);
    });
    list.append(frag);
    $("caption-count").textContent = `${entryEls.length} lines`;
  }

  function setActive(idx) {
    if (idx === activeIdx) return;
    if (activeIdx >= 0) entryEls[activeIdx]?.classList.remove("active");
    if (idx >= 0) {
      entryEls[idx].classList.add("active");
      entryEls[idx].scrollIntoView({ block: "nearest" });
    }
    activeIdx = idx;
  }

  function filterTranscript() {
    const q = $("search-input").value.toLowerCase().trim();
    entryEls.forEach((row) => row.classList.toggle("hidden", Boolean(q) && !row.textContent.toLowerCase().includes(q)));
  }

  // ── Screenshots ───────────────────────────────────────────────────────────
  function showShot(idx) {
    const shots = data.meta.shots;
    if (!shots.length) return;
    shotIdx = Math.max(0, Math.min(idx, shots.length - 1));
    const s = shots[shotIdx];
    $("scrubber").value = String(shotIdx);
    $("tl-time").textContent = `${shotIdx + 1} / ${shots.length}  [${s.elapsed}]`;
    const img = $("shot-img");
    img.src = data.shotUrls[shotIdx];
    img.hidden = false;
    $("shot-ts").textContent = s.elapsed;
    $("shot-ts").hidden = false;
  }

  // ── Time sync ─────────────────────────────────────────────────────────────
  // One clock for everything: milliseconds since the recording started.
  function audioMs() {
    return $("audio").currentTime * 1000 + (data.meta.audioOffsetMs || 0);
  }

  function syncTo(ms) {
    setActive(T.entryIndexAt(data.meta.transcript, ms));
    const i = T.shotIndexAt(data.meta.shots, ms);
    if (i >= 0 && i !== shotIdx) showShot(i);
  }

  function seekTo(entryIndex) {
    const entry = data.meta.transcript[entryIndex];
    if (!entry) return;
    stopPlay();
    if (data.audioUrl) {
      const audio = $("audio");
      audio.currentTime = T.audioSeconds(entry.timestamp, data.meta.audioOffsetMs);
      audio.play().catch(() => {}); // autoplay can be refused; the click still moved the position
    }
    setActive(entryIndex);
    const i = T.closestShotIndex(data.meta.shots, entry.timestamp);
    if (i >= 0) showShot(i);
  }

  function stopPlay() {
    clearTimeout(playTimer);
    playTimer = null;
    $("tl-play").textContent = "▶";
  }

  function startPlay() {
    if (data.audioUrl) {
      $("audio").play().catch(() => {});
      return;
    }
    $("tl-play").textContent = "⏸";
    const step = () => {
      const shots = data.meta.shots;
      if (shotIdx + 1 >= shots.length) return stopPlay();
      showShot(shotIdx + 1);
      syncTo(shots[shotIdx].timestamp);
      const wait = Math.min(3000, Math.max(300, shots[shotIdx + 1] ? shots[shotIdx + 1].timestamp - shots[shotIdx].timestamp : 1000));
      playTimer = setTimeout(step, wait);
    };
    step();
  }

  // ── Summary (tiny markdown subset: ## headings, - bullets, paragraphs) ────
  function renderSummary(text) {
    const body = $("summary-body");
    body.replaceChildren();
    let ul = null;
    for (const raw of String(text || "").split("\n")) {
      const line = raw.trimEnd();
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      if (bullet) {
        ul ??= body.appendChild(el("ul"));
        ul.append(el("li", null, bullet[1]));
        continue;
      }
      ul = null;
      const heading = /^#{1,4}\s+(.*)$/.exec(line);
      if (heading) body.append(el("h3", null, heading[1]));
      else if (line.trim()) body.append(el("p", null, line));
    }
    $("summary-block").hidden = !body.childNodes.length;
  }

  // ── Search across recordings ──────────────────────────────────────────────
  let searchTimer = null;
  function runGlobalSearch() {
    const box = $("global-results");
    const q = $("global-search").value.trim();
    if (q.length < 2) {
      box.hidden = true;
      return;
    }
    window.recorderViewer.search(q).then((hits) => {
      box.replaceChildren();
      if (!hits.length) box.append(el("div", "no-hits", "No matches"));
      for (const hit of hits) {
        const item = el("div", "hit");
        item.tabIndex = 0;
        const head = el("div", "hit-head", hit.title || hit.folder);
        head.append(el("span", "hit-date", hit.date ? new Date(hit.date).toLocaleString() : hit.folder));
        item.append(head, el("div", "hit-line", hit.line.replace(/\*\*/g, "")));
        const open = () => window.recorderViewer.open(hit.dir, hit.index);
        item.addEventListener("click", open);
        item.addEventListener("keydown", (e) => e.key === "Enter" && open());
        box.append(item);
      }
      box.hidden = false;
    });
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  function init() {
    const { meta } = data;
    $("empty").hidden = true;
    $("transcript-panel").hidden = false;
    $("title").textContent = meta.title || "Meeting recording";
    const mins = Math.round((meta.duration || 0) / 60000);
    $("meta-line").textContent = `${new Date(meta.recordedAt).toLocaleString()} · ${mins} min · ${meta.participants.length} participants`;
    $("btn-reveal").hidden = false;
    $("btn-summary").hidden = !data.canSummarize;
    buildTranscript();

    $("transcript-list").addEventListener("click", (e) => {
      const row = e.target.closest(".entry");
      if (row) seekTo(Number(row.dataset.idx));
    });

    const hasShots = meta.shots.length > 0;
    $("screen-panel").hidden = !(hasShots || data.audioUrl);
    $("transcript-panel").classList.toggle("full-width", $("screen-panel").hidden);
    if (hasShots) {
      $("scrubber").max = String(meta.shots.length - 1);
      $("scrubber").addEventListener("input", (e) => {
        stopPlay();
        const i = Number(e.target.value);
        showShot(i);
        syncTo(meta.shots[i].timestamp);
        if (data.audioUrl) $("audio").currentTime = T.audioSeconds(meta.shots[i].timestamp, meta.audioOffsetMs);
      });
      $("tl-prev").addEventListener("click", () => { stopPlay(); showShot(shotIdx - 1); syncTo(meta.shots[shotIdx].timestamp); });
      $("tl-next").addEventListener("click", () => { stopPlay(); showShot(shotIdx + 1); syncTo(meta.shots[shotIdx].timestamp); });
      showShot(0);
    } else {
      for (const id of ["scrubber", "tl-prev", "tl-next", "tl-time", "tl-play"]) $(id).hidden = true;
    }
    $("tl-play").addEventListener("click", () => (playTimer ? stopPlay() : startPlay()));

    if (data.audioUrl) {
      const audio = $("audio");
      audio.src = data.audioUrl;
      audio.hidden = false;
      // Playback drives the highlight: the current line follows the audio.
      audio.addEventListener("timeupdate", () => syncTo(audioMs()));
      audio.addEventListener("play", () => ($("tl-play").textContent = "⏸"));
      audio.addEventListener("pause", () => ($("tl-play").textContent = "▶"));
    }

    renderSummary(data.summary);
    if (Number.isInteger(data.focusIndex) && entryEls[data.focusIndex]) {
      const row = entryEls[data.focusIndex];
      setActive(data.focusIndex);
      row.classList.add("flash");
      row.scrollIntoView({ block: "center" });
    }
  }

  $("search-input").addEventListener("input", filterTranscript);
  $("global-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runGlobalSearch, 250);
  });
  $("btn-reveal").addEventListener("click", () => window.recorderViewer.reveal());
  $("btn-summary").addEventListener("click", async () => {
    const btn = $("btn-summary");
    btn.disabled = true;
    btn.textContent = "Summarizing…";
    try {
      const result = await window.recorderViewer.summarize();
      renderSummary(result.ok ? result.text : `Could not summarize: ${result.error}`);
      $("summary-block").open = true;
    } finally {
      btn.disabled = false;
      btn.textContent = "Summarize";
    }
  });

  window.recorderViewer.load().then((loaded) => {
    data = loaded;
    if (data && data.meta) init();
  });
})();
