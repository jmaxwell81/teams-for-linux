"use strict";

// Recording viewer: what its page scripts share. Loaded first by viewer.html. The state lives in S (the open recording and
// the transcript and playback cursors); each script adds the functions others call to `fns`. Builds DOM with textContent only.
window.ViewerCommon = (() => {
  const $ = (id) => document.getElementById(id);
  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }
  const S = {
    data: null, // { folder, meta, shotUrls, audioUrl, summary, focusIndex, canSummarize }
    entryEls: [],
    activeIdx: -1,
    shotIdx: -1,
    playTimer: null,
    cropSel: new Set(), // file names of the screenshots ticked for "Crop screenshots... > Selected screenshots"
  };
  return { S, $, el, fns: {} };
})();
