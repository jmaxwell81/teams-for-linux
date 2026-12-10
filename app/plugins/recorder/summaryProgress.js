"use strict";

// "1:12 elapsed, about 2 min left" for a running summary. Plain script (no modules) so the CSP-locked viewer and live panel
// can load it with a <script src>; also exported for node --test. Both pages tick it once a second from status.startedAt.
(function (root) {
  const clock = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  /** status: { startedAt, etaMs? } of a running summary. No history (no etaMs): elapsed only. */
  function progressText(status, now = Date.now()) {
    if (!status?.startedAt) return "";
    const elapsed = Math.max(0, now - status.startedAt);
    const text = `${clock(elapsed)} elapsed`;
    if (!(status.etaMs > 0)) return text;
    const left = status.etaMs - elapsed;
    return left < 30000 ? `${text}, a little longer` : `${text}, about ${Math.ceil(left / 60000)} min left`;
  }

  const api = { progressText };
  root.SummaryProgress = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window === "undefined" ? globalThis : window);
