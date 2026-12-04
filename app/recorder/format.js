"use strict";

const pad = (n) => String(n).padStart(2, "0");

/** 125000 -> "02:05", 3725000 -> "01:02:05". */
function msToTimestamp(ms) {
  const s = Math.floor((ms || 0) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

module.exports = { msToTimestamp, pad };
