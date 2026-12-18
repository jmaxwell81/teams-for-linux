"use strict";

// Recording viewer, notes: "Add note" opens the composer (noteComposer.js) in a dialog. The time starts at the playhead (the audio
// position, else the active line, else the screenshot on show, else the end of the recording) and can be typed. Notes are rows of the
// transcript: they render as Markdown, are edited through the transcript's inline edit and deleted with the two-click Delete button
// (bookmarks.js). Loaded by viewer.html after bookmarks.js; shares state through window.ViewerCommon. DOM is built with textContent only.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  let overlay = null;
  let composer = null;
  let opener = null;

  /** Where the playhead is, in ms since the recording started; the end of the recording when nothing says otherwise. */
  function playheadMs() {
    const { meta, audioUrl } = S.data;
    if (audioUrl && !Number.isNaN($("audio").currentTime) && ($("audio").currentTime > 0 || !$("audio").paused)) return Math.round(fns.audioMs());
    const active = meta.transcript[S.activeIdx];
    if (active) return Math.round(active.timestamp || 0);
    if (S.shotIdx >= 0 && meta.shots[S.shotIdx]) return Math.round(meta.shots[S.shotIdx].timestamp || 0);
    return Math.round(meta.duration || 0);
  }

  // A recording that is still running has no fixed end: the main process checks the time against what is recorded so far.
  const maxMs = () => (S.data.meta.state === "recording" ? Number.NaN : Number(S.data.meta.duration) || 0);

  function hide() {
    if (!overlay) return;
    overlay.hidden = true;
    opener?.focus?.();
  }

  function build() {
    overlay = el("div", "vd-overlay");
    overlay.hidden = true;
    const box = el("div", "vd-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Add note");
    box.tabIndex = -1;
    const head = el("div", "vd-head");
    head.append(el("h2", null, "Add note"));
    const close = el("button", "vd-btn", "Close");
    close.type = "button";
    close.addEventListener("click", hide);
    head.append(close);
    const host = el("div");
    box.append(head, el("p", "vd-hint", "Markdown text added to this transcript by you. The summary, search and the share pack include it, marked as a note and not as something said."), host);
    overlay.append(box);
    overlay.addEventListener("mousedown", (e) => e.target === overlay && hide());
    document.body.append(overlay);
    composer = window.NoteComposer.create({
      host,
      live: false,
      add: (req) => window.recorderViewer.addNote(req),
      getMaxMs: maxMs,
      getDefaultMs: playheadMs,
      getAuthor: () => S.data?.noteAuthor || "Note",
      onAdded: async (res) => {
        hide();
        await fns.reloadTranscript(false);
        $("meta-line").textContent = "Note added to the transcript.";
        const at = S.data.meta.transcript.findIndex((e) => e.uid === res.entry?.uid);
        if (at >= 0) S.entryEls[at]?.scrollIntoView({ block: "center" });
      },
      onCancel: hide,
    });
  }

  function open() {
    if (!S.data?.meta) return;
    opener = document.activeElement;
    if (!overlay) build();
    overlay.hidden = false;
    composer.open(); // after the dialog is shown, so the text box can take the focus
  }

  fns.initNotes = () => {
    $("btn-note").hidden = S.data.meta.kind === "chat" || S.data.canNote !== true;
  };
  $("btn-note").addEventListener("click", open);
})();
