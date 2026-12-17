"use strict";

// Recording viewer, summary: the summary text, its status line, the Summarize button and the action-item exports.
// Loaded by viewer.html before viewer.js; shares state through window.ViewerCommon.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  // ── Summary (tiny markdown subset: ## headings, - bullets, paragraphs) ────
  function renderSummary(text) {
    const body = $("summary-body");
    body.replaceChildren();
    let ul = null;
    let inActions = false; // the Action Items bullets are drawn as a checklist (actions.js), not as plain bullets
    let actionsBox = null;
    for (const raw of String(text || "").split("\n")) {
      const line = raw.trimEnd();
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      if (inActions && !/^#{1,4}\s+/.test(line)) continue;
      if (bullet) {
        ul ??= body.appendChild(el("ul"));
        ul.append(el("li", null, bullet[1]));
        continue;
      }
      ul = null;
      const heading = /^#{1,4}\s+(.*)$/.exec(line);
      inActions = false;
      if (heading && /^action\s+items?\s*:?$/i.test(heading[1].trim()) && fns.renderActionList) {
        body.append(el("h3", null, heading[1]));
        actionsBox = body.appendChild(el("div", "ai-box"));
        inActions = true;
      } else if (heading) body.append(el("h3", null, heading[1]));
      else if (line.trim()) body.append(el("p", null, line));
    }
    if (actionsBox) fns.renderActionList(actionsBox);
    summaryHasText = body.childNodes.length > 0;
    $("summary-actions").hidden = !/^#{1,6}\s*action\s+items?/im.test(String(text || ""));
    syncSummaryBlock();
  }

  // The summary block shows when there is a summary or a status to tell (summarizing, waiting, failed).
  let summaryHasText = false;
  function syncSummaryBlock() {
    $("summary-block").hidden = !(summaryHasText || !$("summary-status").hidden);
  }

  const summarizeLabel = () => (S.data?.summary ? "Re-summarize" : "Summarize");

  // Where this recording's summary stands: waiting for another, running, failed (with the reason). Finished and idle show nothing here.
  let summaryTick = null;
  function setSummaryStatus(status) {
    const box = $("summary-status");
    const phase = status?.phase ?? "idle";
    clearInterval(summaryTick);
    box.replaceChildren();
    box.dataset.phase = phase;
    const cancel = () => {
      const btn = el("button", "btn", "Cancel summary");
      btn.type = "button";
      btn.addEventListener("click", () => window.recorderViewer.cancelSummary());
      return btn;
    };
    if (phase === "queued") {
      box.append(el("span", "spin"), el("span", null, "Waiting for another summary to finish…"), cancel());
    } else if (phase === "running") {
      // Ticks once a second from the start time the main process recorded: no pushes needed for the clock.
      const text = el("span");
      const draw = () => (text.textContent = `Summarizing this recording… ${window.SummaryProgress.progressText(status) || "it can take a few minutes"}. The summary appears here when it is ready.`);
      draw();
      summaryTick = setInterval(draw, 1000);
      box.append(el("span", "spin"), text, cancel());
    } else if (phase === "failed") {
      const retry = status.retrying ? " Trying again automatically." : S.data?.summary ? " The earlier summary is kept. Use Re-summarize to try again." : " Use Summarize to try again.";
      box.append(el("span", null, `Summary failed: ${status.error || "the summary server did not answer"}.${retry}`));
    } else if (phase === "cancelled") {
      box.append(el("span", null, "Summary cancelled. Use Summarize to try again."));
    }
    box.hidden = !["queued", "running", "failed", "cancelled"].includes(phase);
    if (!box.hidden) $("summary-block").open = true; // someone is waiting for it: show the status
    const btn = $("btn-summary");
    if (!btn.hidden) {
      const busy = phase === "queued" || phase === "running";
      btn.disabled = busy;
      btn.textContent = busy ? "Summarizing…" : summarizeLabel();
    }
    syncSummaryBlock();
  }

  // Pushed from the main process: the summary was queued, started, failed, or arrived (no reload, so scroll and edits stay).
  window.recorderViewer.onSummary?.((state) => {
    if (!S.data) return;
    setSummaryStatus(state?.status);
    if (state?.status?.phase === "done" && state.summary) {
      S.data.summary = state.summary;
      renderSummary(state.summary);
      $("edit-note").hidden = true;
      $("summary-block").open = true;
      $("summary-block").scrollIntoView?.({ block: "nearest" });
    }
  });
  $("btn-summary").addEventListener("click", async () => {
    const btn = $("btn-summary");
    btn.disabled = true;
    btn.textContent = "Summarizing…";
    try {
      const result = await window.recorderViewer.summarize($("summary-template").value || null);
      // A failure is shown by the status line (pushed from the main process), not as summary text.
      if (result.ok) {
        renderSummary(result.text);
        S.data.summary = result.text;
        $("edit-note").hidden = true; // a fresh summary reads the corrected transcript
      }
      $("summary-block").open = true;
    } finally {
      btn.disabled = false;
      btn.textContent = summarizeLabel();
    }
  });

  // Action items from the summary: copy as a markdown checklist, or save as .md / .csv.
  const aiNote = (text) => {
    $("ai-note").textContent = text;
    setTimeout(() => ($("ai-note").textContent = ""), 3000);
  };
  $("btn-ai-copy").addEventListener("click", async () => {
    const got = await window.recorderViewer.actionItems();
    if (!got.ok) return aiNote(got.error);
    try {
      await navigator.clipboard.writeText(got.markdown);
      aiNote(got.items.length ? `Copied ${got.items.length} action item${got.items.length === 1 ? "" : "s"}.` : "No action items.");
    } catch {
      aiNote("The clipboard is not available.");
    }
  });
  for (const [id, format] of [["btn-ai-md", "md"], ["btn-ai-csv", "csv"]]) {
    $(id).addEventListener("click", async () => {
      const r = await window.recorderViewer.saveActionItems(format);
      if (r.ok) aiNote("Saved.");
      else if (!r.canceled) aiNote(r.error || "Could not save.");
    });
  }
  fns.renderSummary = renderSummary;
  fns.setSummaryStatus = setSummaryStatus;
  fns.summarizeLabel = summarizeLabel;
})();
