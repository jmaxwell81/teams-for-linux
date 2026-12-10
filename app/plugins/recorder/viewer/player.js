"use strict";

// Recording viewer, playback: the screenshot timeline, audio sync, seeking and the click-to-play clock.
// Loaded by viewer.html before viewer.js; shares state through window.ViewerCommon.
(function () {
  const { S, $, fns } = window.ViewerCommon;
  const T = window.RecorderTimeline;
  const { setActive } = fns;
  // ── Screenshots ───────────────────────────────────────────────────────────
  function showShot(idx) {
    const shots = S.data.meta.shots;
    if (!shots.length) return;
    S.shotIdx = Math.max(0, Math.min(idx, shots.length - 1));
    const s = shots[S.shotIdx];
    $("scrubber").value = String(S.shotIdx);
    $("tl-time").textContent = `${S.shotIdx + 1} / ${shots.length}  [${s.elapsed}]`;
    const img = $("shot-img");
    img.src = S.data.shotUrls[S.shotIdx];
    img.hidden = false;
    $("shot-ts").textContent = s.elapsed;
    $("shot-ts").hidden = false;
  }

  // ── Time sync ─────────────────────────────────────────────────────────────
  // One clock for everything: milliseconds since the recording started.
  function audioMs() {
    return $("audio").currentTime * 1000 + (S.data.meta.audioOffsetMs || 0);
  }

  function syncTo(ms) {
    setActive(T.entryIndexAt(S.data.meta.transcript, ms));
    const i = T.shotIndexAt(S.data.meta.shots, ms);
    if (i >= 0 && i !== S.shotIdx) showShot(i);
  }

  function seekTo(entryIndex) {
    const entry = S.data.meta.transcript[entryIndex];
    if (!entry) return;
    stopPlay();
    if (S.data.audioUrl) {
      const audio = $("audio");
      audio.currentTime = T.audioSeconds(entry.timestamp, S.data.meta.audioOffsetMs);
      audio.play().catch(() => {}); // autoplay can be refused; the click still moved the position
    }
    setActive(entryIndex);
    const i = T.closestShotIndex(S.data.meta.shots, entry.timestamp);
    if (i >= 0) showShot(i);
  }

  function stopPlay() {
    clearTimeout(S.playTimer);
    S.playTimer = null;
    $("tl-play").textContent = "▶";
  }

  function startPlay() {
    if (S.data.audioUrl) {
      $("audio").play().catch(() => {});
      return;
    }
    $("tl-play").textContent = "⏸";
    const step = () => {
      const shots = S.data.meta.shots;
      if (S.shotIdx + 1 >= shots.length) return stopPlay();
      showShot(S.shotIdx + 1);
      syncTo(shots[S.shotIdx].timestamp);
      const wait = Math.min(3000, Math.max(300, shots[S.shotIdx + 1] ? shots[S.shotIdx + 1].timestamp - shots[S.shotIdx].timestamp : 1000));
      S.playTimer = setTimeout(step, wait);
    };
    step();
  }
  fns.showShot = showShot;
  fns.syncTo = syncTo;
  fns.seekTo = seekTo;
  fns.stopPlay = stopPlay;
  fns.startPlay = startPlay;
  fns.audioMs = audioMs;
})();
