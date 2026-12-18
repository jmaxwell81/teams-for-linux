"use strict";

// Recording viewer, "Earlier meetings in this series": a short list above the summary of the recordings linked to the open one
// (same meeting chat, series, subject, title or people), asked from the main process. Click one to open it. Text is shown with
// textContent only. Loaded by viewer.html after chapters.js.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;

  function dateLabel(iso) {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "";
  }

  function render(items) {
    const list = $("related-list");
    list.textContent = "";
    for (const r of items) {
      const li = el("li");
      li.append(el("span", "related-date", dateLabel(r.recordedAt)));
      const open = el("button", "related-link", r.title || r.folder);
      open.type = "button";
      open.addEventListener("click", () => window.recorderViewer.open(r.dir, NaN, r.hasSummary ? "summary" : undefined));
      li.append(open, el("span", "related-how", r.label || ""));
      list.append(li);
    }
    $("related-block").hidden = items.length === 0;
  }

  async function initRelated() {
    $("related-block").hidden = true;
    const folder = S.data.folder;
    const res = await window.recorderViewer.related().catch(() => null);
    if (S.data.folder !== folder) return; // another recording was opened meanwhile
    render(res?.ok && Array.isArray(res.items) ? res.items : []);
  }

  fns.initRelated = initRelated;
})();
