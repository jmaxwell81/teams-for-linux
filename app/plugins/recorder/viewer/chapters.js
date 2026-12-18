"use strict";

// Recording viewer, chapters: the chapter bar over the player (click a part to jump there), the list with Rename and Delete, and
// the Make chapters button. The chapters come from chapters.json through the main process, which checks every save; titles are
// shown with textContent only. Loaded by viewer.html after summary.js.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  const T = window.RecorderTimeline;
  let chapters = [];

  const stamp = (ms) => {
    const s = Math.floor(ms / 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  };
  const note = (text) => {
    $("chapters-note").textContent = text || "";
  };

  /** Jump to a chapter: the transcript opens on its first line at or after the chapter's start (scrolled to the top of the list, search filter cleared), the audio seeks there, else the audio alone. */
  function jump(ms) {
    const rows = S.data.meta.transcript;
    const idx = T.chapterRowIndex(rows, ms);
    if (idx >= 0) {
      const search = $("search-input");
      if (search.value) {
        search.value = "";
        search.dispatchEvent(new Event("input")); // a filter would hide the row
      }
      $("transcript-panel").hidden = false;
      fns.seekTo(idx);
      const row = S.entryEls[idx];
      if (row) {
        row.scrollIntoView({ block: "start" }); // seekTo only brings it into view; a chapter should open at the top
        row.classList.add("flash");
        setTimeout(() => row.classList.remove("flash"), 1800);
      }
    } else if (S.data.audioUrl) {
      $("audio").currentTime = T.audioSeconds(ms, S.data.meta.audioOffsetMs);
      $("audio").play().catch(() => {});
    }
    mark(ms);
  }

  /** Highlight the chapter on air at ms in the bar and the list. */
  function mark(ms) {
    const at = T.chapterIndexAt(chapters, ms);
    document.querySelectorAll(".chapter-seg").forEach((b, i) => b.classList.toggle("on", i === at));
    document.querySelectorAll(".chapter-item").forEach((b, i) => b.classList.toggle("on", i === at));
  }

  async function save(next, doneText) {
    const r = await window.recorderViewer.chaptersSave(next).catch(() => ({ ok: false, error: "Could not save the chapters." }));
    if (r.ok) {
      chapters = r.chapters;
      render();
      note(doneText);
    } else note(r.error || "Could not save the chapters.");
  }

  function rename(item, c) {
    const input = el("input", "chapter-edit");
    input.type = "text";
    input.maxLength = 80;
    input.value = c.title;
    input.setAttribute("aria-label", "Chapter title");
    item.querySelector(".chapter-name").replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      const title = input.value.trim();
      if (ok && title && title !== c.title) save(chapters.map((x) => (x === c ? { startMs: x.startMs, title } : x)), "Chapter renamed.");
      else render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  }

  function render() {
    const bar = $("chapter-bar");
    const list = $("chapter-list");
    bar.replaceChildren();
    list.replaceChildren();
    bar.hidden = chapters.length === 0;
    const spans = T.chapterSpans(chapters, S.data.meta.duration);
    chapters.forEach((c, i) => {
      const seg = el("button", "chapter-seg", c.title);
      seg.type = "button";
      seg.style.flex = `${spans[i]} 1 0`;
      seg.title = `${stamp(c.startMs)} ${c.title}`;
      seg.addEventListener("click", () => jump(c.startMs));
      bar.append(seg);
      const item = el("li", "chapter-item");
      const go = el("button", "chapter-go", stamp(c.startMs));
      go.type = "button";
      go.addEventListener("click", () => jump(c.startMs));
      const renameBtn = el("button", "chapter-act", "Rename");
      renameBtn.type = "button";
      renameBtn.addEventListener("click", () => rename(item, c));
      const del = el("button", "chapter-act", "Delete");
      del.type = "button";
      del.addEventListener("click", () => save(chapters.filter((x) => x !== c), "Chapter deleted."));
      item.append(go, el("span", "chapter-name", c.title), renameBtn, del);
      list.append(item);
    });
    const can = S.data.canChapters === true;
    $("chapters").hidden = chapters.length === 0 && !can;
    $("btn-chapters").hidden = !can || chapters.length > 0;
    $("btn-chapters-redo").hidden = !can || chapters.length === 0;
  }

  async function make(force) {
    const buttons = [$("btn-chapters"), $("btn-chapters-redo")];
    buttons.forEach((b) => (b.disabled = true));
    note("Making chapters…");
    const r = await window.recorderViewer.chaptersMake(force).catch(() => ({ ok: false, error: "Making chapters failed." }));
    buttons.forEach((b) => (b.disabled = false));
    if (r.ok) {
      chapters = r.chapters;
      render();
      note(r.kept ? "Your edited chapters were kept." : chapters.length ? "" : "No chapters.");
    } else note(r.error || "Making chapters failed.");
  }

  function initChapters() {
    chapters = Array.isArray(S.data.chapters) ? S.data.chapters : [];
    render();
    $("btn-chapters").addEventListener("click", () => make(true));
    $("btn-chapters-redo").addEventListener("click", () => make(true));
    if (S.data.audioUrl) $("audio").addEventListener("timeupdate", () => mark(fns.audioMs()));
  }

  fns.initChapters = initChapters;
})();
