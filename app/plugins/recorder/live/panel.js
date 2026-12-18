"use strict";

// Live transcript page. All DOM is built with textContent; the main process owns the transcript, the
// settings and the folder, and this page only names a switch or a button.
(function () {
  const api = window.recorderLive;
  const $ = (id) => document.getElementById(id);
  const NEAR_BOTTOM_PX = 40;

  let state = null;
  let lastKey = "";
  let stick = true; // follow the newest row until the user scrolls up
  let tick = null;
  let consentDismissedFor = 0; // startTime of the recording whose "tell attendees" banner was dismissed
  let summaryStale = false; // a line was corrected after the summary was written; summary.md is not regenerated

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  function clock(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const pad = (n) => String(n).padStart(2, "0");
    return (h > 0 ? `${pad(h)}:` : "") + `${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  }

  // A screenshot's thumbnail is kept by its file URL, so a new state moves the same loaded <img> into the redrawn row.
  const thumbs = new Map(); // src -> wrapper element
  function shotThumb(r) {
    const label = `Screenshot ${r.elapsed}${r.text ? `: ${r.text}` : ""}`;
    let wrap = thumbs.get(r.src);
    if (!wrap) {
      wrap = el("div", "shot-thumb");
      const img = el("img");
      img.decoding = "async";
      img.tabIndex = 0;
      img.setAttribute("role", "button");
      img.src = r.src;
      const miss = el("span", "shot-miss", "Image unavailable");
      miss.hidden = true;
      img.addEventListener("error", () => {
        img.hidden = true;
        miss.hidden = false;
      });
      img.addEventListener("load", () => {
        if (stick && !editing) $("rows").scrollTop = $("rows").scrollHeight; // a late-loading image must not push the newest row out of view
      });
      wrap.append(img, miss);
      thumbs.set(r.src, wrap);
    }
    const img = wrap.firstChild;
    img.alt = label;
    img.title = "Click to view full size";
    wrap.dataset.src = r.src;
    return wrap;
  }

  // ── Full-size view ────────────────────────────────────────────────────────
  let lightboxFrom = null;
  function openLightbox(img) {
    lightboxFrom = img;
    $("lightbox-stage").classList.remove("zoom");
    $("lightbox-img").alt = img.alt;
    $("lightbox-img").src = img.src;
    $("lightbox").hidden = false;
    $("lightbox-close").focus();
  }
  function closeLightbox() {
    if ($("lightbox").hidden) return;
    $("lightbox").hidden = true;
    $("lightbox-img").removeAttribute("src");
    const from = lightboxFrom;
    lightboxFrom = null;
    const live = from?.isConnected ? from : $("rows").querySelector(`.shot-thumb[data-src="${CSS.escape(from?.src ?? "")}"] img`);
    live?.focus();
  }
  $("lightbox-close").addEventListener("click", closeLightbox);
  $("lightbox-viewer").addEventListener("click", () => {
    api.openTranscript();
    closeLightbox();
  });
  $("lightbox-img").addEventListener("click", (e) => {
    e.stopPropagation();
    $("lightbox-stage").classList.toggle("zoom");
  });
  $("lightbox-stage").addEventListener("click", closeLightbox);
  $("rows").addEventListener("click", (e) => {
    const img = e.target.closest?.(".shot-thumb img");
    if (img) openLightbox(img);
  });
  $("rows").addEventListener("keydown", (e) => {
    const img = e.target.closest?.(".shot-thumb img");
    if (img && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openLightbox(img);
    }
  });

  // Interval screenshots can be hundreds: only the newest few load their picture into the page, older ones show a "View" button
  // that opens the same full-size view (a decoded 1920 px picture per row would hold the panel's memory for nothing).
  const AUTO_THUMBS = 12;
  let recentAuto = new Set();
  function oldShotButton(r) {
    const b = el("button", "shot-old", "\u{1F4F7} View");
    b.type = "button";
    b.dataset.src = r.src;
    b.title = "Open this screenshot full size";
    b.setAttribute("aria-label", `View the screenshot at ${r.elapsed}`);
    b.addEventListener("click", () => openLightbox({ src: r.src, alt: `Screenshot ${r.elapsed}` }));
    return b;
  }

  // Two clicks (notes, bookmarks, and screenshots when recorder.screenshotDeleteOneClick is off): the first asks "Delete?", the second (within 4 seconds) removes the screenshot and its file. The armed row is
  // remembered here, not in the button: the rows are redrawn every second while recording, which replaces the button.
  let armed = null; // { uid, timer }
  const ARM_MS = 4000;
  function paintDelete(b, uid, elapsed) {
    const on = armed?.uid === uid;
    const what = b.dataset.kind === "mark" ? "bookmark" : b.dataset.kind === "note" ? "note" : "screenshot";
    b.textContent = on ? "Delete?" : "Delete";
    b.setAttribute("aria-label", on ? `Press again to delete the ${what} at ${elapsed}` : `Delete the ${what} at ${elapsed}`);
    b.classList.toggle("armed", on);
  }
  function disarm() {
    if (!armed) return;
    clearTimeout(armed.timer);
    const uid = armed.uid;
    armed = null;
    for (const node of document.querySelectorAll(".del-btn")) if (node.closest(".row")?.dataset.uid === uid) paintDelete(node, uid, node.closest(".row")?.querySelector(".time")?.textContent ?? "");
  }
  function deleteButton(r) {
    const b = el("button", "edit-btn del-btn", "Delete");
    b.type = "button";
    b.dataset.kind = r.source;
    b.title = r.source === "mark" ? "Delete this bookmark" : r.source === "note" ? "Delete this note" : "Delete this screenshot";
    paintDelete(b, r.uid, r.elapsed);
    b.addEventListener("click", async (event) => {
      event.stopPropagation();
      // recorder.screenshotDeleteOneClick (default on): a screenshot goes at the first click; notes and bookmarks still ask.
      const oneClick = r.source !== "mark" && r.source !== "note" && state?.live?.screenshotDeleteOneClick !== false;
      if (!oneClick && armed?.uid !== r.uid) {
        disarm();
        armed = { uid: r.uid, timer: setTimeout(disarm, ARM_MS) };
        paintDelete(b, r.uid, r.elapsed);
        return;
      }
      if (armed) clearTimeout(armed.timer);
      armed = null;
      b.disabled = true;
      let res;
      try {
        res = await (r.source === "mark" ? api.deleteBookmark(r.uid) : r.source === "note" ? api.deleteNote(r.uid) : api.deleteShot(r.uid));
      } catch {
        res = { ok: false, error: "Could not delete." };
      }
      if (res?.ok === false) {
        b.disabled = false;
        paintDelete(b, r.uid, r.elapsed);
        b.title = String(res.error || "Could not delete.");
      }
    });
    return b;
  }

  // A note's text is Markdown (MiniMarkdown builds DOM nodes, never HTML); every other row is plain text with its addresses as links.
  function textNode(r, text) {
    if (r.source === "note") return window.MiniMarkdown.render(el("div", "text md"), text);
    return window.Linkify.fill(el("div", "text"), text);
  }

  function row(r) {
    const e = el("div", `row ${r.source === "mark" ? "bookmark" : r.source}${r.auto ? " auto" : ""}`);
    if (r.uid) e.dataset.uid = r.uid;
    const head = el("div", "row-head");
    head.append(el("span", "author", r.source === "shot" ? "\u{1F4F7} Screenshot" : r.source === "mark" ? "\u{1F516} Bookmark" : r.source === "note" ? `\u{1F4DD} ${r.author || "Note"}` : r.author || "Unknown"), el("span", "time", r.elapsed));
    if (r.corrected) {
      const mark = el("span", "mark", "\u270E");
      mark.title = "corrected by you";
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", "corrected by you");
      head.append(mark);
    }
    if (r.source === "chat") head.append(el("span", "tag", r.sentAt ? `chat ${new Date(r.sentAt).toTimeString().slice(0, 5)}` : "chat"));
    else if (r.source === "asr") head.append(el("span", "tag", "speech-to-text"));
    else if (r.source === "note") head.append(el("span", "tag", "note"));
    if (r.uid && (r.source === "shot" || r.source === "mark" || r.source === "note")) head.append(deleteButton(r));
    if (r.uid && !r.cut) {
      const pencil = el("button", "edit-btn", "Edit");
      pencil.type = "button";
      pencil.title = "Edit this line (or double-click it)";
      pencil.setAttribute("aria-label", `Edit the ${r.source === "shot" ? "caption" : r.source === "mark" ? "bookmark label" : r.source === "note" ? "note" : "line"} by ${r.author || "Unknown"} at ${r.elapsed}`);
      head.append(pencil);
    }
    if (r.replyTo) e.append(el("div", "reply", `↪ ${r.replyTo}`));
    e.append(head, textNode(r, r.text));
    if (r.src) e.append(r.auto && !recentAuto.has(r.src) ? oldShotButton(r) : shotThumb(r));
    if (r.attachments?.length) e.append(el("div", "files", `📎 ${r.attachments.join(", ")}`));
    return e;
  }

  // A cheap fingerprint of every row's text, so a changed word (same length) still redraws.
  function fingerprint(rows) {
    let h = 0;
    for (const r of rows) {
      for (let i = 0; i < r.text.length; i++) h = (h * 31 + r.text.charCodeAt(i)) | 0;
      h = (h * 31 + (r.corrected ? 7 : 3)) | 0;
      for (let i = 0; i < (r.src?.length ?? 0); i++) h = (h * 31 + r.src.charCodeAt(i)) | 0;
    }
    return h;
  }

  function renderRows(rows) {
    const box = $("rows");
    // Cheap change test: the count, the newest row and the text (captions grow in place).
    const last = rows.at(-1);
    const key = `${rows.length}|${last?.author}|${fingerprint(rows)}`;
    if (key === lastKey) return;
    lastKey = key;
    recentAuto = new Set(rows.filter((r) => r.auto && r.src).slice(-AUTO_THUMBS).map((r) => r.src));
    for (const k of [...thumbs.keys()]) if (!rows.some((r) => r.src === k && (!r.auto || recentAuto.has(r.src)))) thumbs.delete(k);
    if (editing && !rows.some((r) => r.uid === editing.uid)) editing = null; // the row left the window
    if (rows.length === 0) {
      box.replaceChildren(el("div", "empty", "Nothing yet. Captions and chat appear here during a recording."));
      return;
    }
    if (editing) {
      // Redraw around the row being edited without moving it: moving a node would drop its focus and caret.
      let cur = box.firstChild;
      for (const r of rows) {
        if (r.uid === editing.uid) {
          while (cur && cur !== editing.node) {
            const next = cur.nextSibling;
            cur.remove();
            cur = next;
          }
          cur = editing.node.nextSibling;
        } else {
          box.insertBefore(row(r), cur);
        }
      }
      while (cur) {
        const next = cur.nextSibling;
        cur.remove();
        cur = next;
      }
      return; // no auto-scroll while typing
    }
    box.replaceChildren(...rows.map(row));
    if (stick) box.scrollTop = box.scrollHeight;
    $("jump").hidden = stick;
  }

  // ── Inline edit ───────────────────────────────────────────────────────────
  // Double-click a line's text, or its Edit button: the text becomes a textarea. Enter saves, Shift+Enter adds a
  // line break, Esc cancels, leaving the box (a click elsewhere) saves only when the text changed. The old wording is
  // not kept anywhere. The line being edited is never redrawn by a new state (see renderRows).
  let editing = null; // { uid, node, ta, err, original, busy }

  function startEdit(node) {
    if (editing || !node?.dataset.uid) return;
    const r = state?.live.rows.find((x) => x.uid === node.dataset.uid);
    const text = node.querySelector(".text");
    if (!r || r.cut || !text) return;
    const ta = el("textarea", "edit-box");
    ta.value = r.text;
    ta.rows = 1;
    ta.setAttribute("aria-label", `Edit the ${r.source === "shot" ? "caption" : r.source === "mark" ? "bookmark label" : r.source === "note" ? "note" : "line"} by ${r.author || "Unknown"} at ${r.elapsed}. ${r.source === "note" ? "Ctrl+Enter saves, Enter adds a line" : "Enter saves, Shift+Enter adds a line"}, Escape cancels.`);
    const err = el("div", "edit-err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    text.replaceWith(ta);
    ta.after(err);
    const ed = (editing = { uid: r.uid, node, ta, err, original: r.text, busy: false });
    const saveKey = r.source === "note" ? (e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) : (e) => e.key === "Enter" && !e.shiftKey; // a note is multi-line Markdown: Enter adds a line
    const fit = () => {
      ta.style.height = "auto";
      ta.style.height = `${ta.scrollHeight}px`;
    };
    ta.addEventListener("input", fit);
    ta.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (saveKey(e)) {
        e.preventDefault();
        commit(ed, true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation(); // Escape here cancels the edit; it must not also close the panel
        if (!ed.busy) endEdit(ed, true);
      }
    });
    ta.addEventListener("blur", () => {
      if (editing === ed && !ed.busy) commit(ed, false);
    });
    fit();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function endEdit(ed, refocus) {
    if (editing !== ed) return;
    editing = null;
    lastKey = "";
    const uid = ed.uid;
    render();
    if (refocus) $("rows").querySelector(`.row[data-uid="${CSS.escape(uid)}"] .edit-btn:not(.del-btn)`)?.focus();
  }

  async function commit(ed, viaKey) {
    if (editing !== ed || ed.busy) return;
    const value = ed.ta.value;
    if (value.trim() === ed.original.trim()) return endEdit(ed, viaKey);
    ed.busy = true;
    ed.ta.readOnly = true;
    let res;
    try {
      res = await api.edit(ed.uid, value);
    } catch {
      res = { ok: false, error: "Could not save the change." };
    }
    if (editing !== ed) return;
    if (!res?.ok) {
      ed.busy = false;
      ed.ta.readOnly = false;
      ed.err.textContent = res?.error || "Could not save the change.";
      ed.err.hidden = false;
      ed.ta.focus();
      return;
    }
    const r = state?.live.rows.find((x) => x.uid === ed.uid);
    if (r) Object.assign(r, { text: res.text, corrected: true }); // until the next state arrives
    if (!state?.live.recording && state?.live.summary?.phase === "done") summaryStale = true;
    endEdit(ed, viaKey);
    vocab?.offer(res.suggestions);
  }

  $("rows").addEventListener("dblclick", (e) => {
    if (e.target.closest(".text")) startEdit(e.target.closest(".row"));
  });
  $("rows").addEventListener("click", (e) => {
    if (e.target.closest(".edit-btn:not(.del-btn)")) startEdit(e.target.closest(".row"));
  });

  function setChecked(id, value) {
    const input = $(id);
    if (document.activeElement !== input) input.checked = value;
  }

  function renderElapsed() {
    const live = state?.live;
    if (!live) return;
    $("elapsed").textContent = live.recording ? clock(Date.now() - live.startTime) : live.startTime ? clock(live.elapsed) : "";
  }

  // A catch-up belongs to the meeting it was asked in: it closes out when that recording stops or another starts.
  let catchFor = null;
  // recorder.catchUpSeconds is the drop-down's default; once you pick a span yourself it stays yours.
  let catchPicked = false;
  let catchDefault = 0;
  function syncCatchSpan(seconds) {
    const select = $("catch-secs");
    if (!seconds || catchPicked || seconds === catchDefault) return;
    catchDefault = seconds;
    if (![...select.options].some((o) => Number(o.value) === seconds)) {
      const option = document.createElement("option");
      option.value = String(seconds);
      option.textContent = seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sec`;
      const after = [...select.options].find((o) => Number(o.value) > seconds);
      select.insertBefore(option, after || null);
    }
    select.value = String(seconds);
  }
  $("catch-secs").addEventListener("change", () => {
    catchPicked = true;
  });

  function clearCatchUp() {
    catchFor = null;
    const out = $("catch-out");
    out.hidden = true;
    out.className = "catch-out";
    out.replaceChildren();
  }

  // The "Saved." line: where the summary stands, with the elapsed time and an estimate while it runs (ticks from startedAt).
  let sumTick = null;
  function renderSaved() {
    const live = state?.live;
    const saved = Boolean(live) && !live.recording && live.rows.length > 0 && Boolean(live.folder);
    const sum = live?.summary ?? { phase: "idle" };
    const busy = sum.phase === "queued" || sum.phase === "running";
    $("saved-text").textContent = !saved
      ? ""
      : sum.phase === "queued"
        ? "Saved. Waiting to summarize..."
        : sum.phase === "running"
          ? `Saved. Summarizing... ${window.SummaryProgress.progressText(sum)}`.trim()
          : sum.phase === "done"
            ? `Saved. Summary ready${summaryStale ? " (not updated for your edits)" : ""}.`
            : sum.phase === "failed"
              ? `Saved. Summary failed: ${sum.error || "see the log"}`
              : sum.phase === "cancelled"
                ? "Saved. Summary cancelled."
                : "Saved.";
    $("btn-cancel-summary").hidden = !(saved && busy);
  }
  $("btn-consent-ok").addEventListener("click", () => {
    consentDismissedFor = state?.live?.startTime ?? 0;
    render();
  });
  $("btn-cancel-summary").addEventListener("click", () => api.cancelSummary());

  // Ask: a question about this meeting. While recording it reads the rows in memory; after Stop it reads the saved folder, same box.
  // The answer belongs to the meeting it was asked in (startTime), which stays the same across Stop.
  let askFor = null;
  let askSeq = 0;
  function clearAsk() {
    if (askFor !== null) api.cancelAsk?.(); // a question for a meeting that is over must not keep the model busy
    askFor = null;
    askSeq++;
    const out = $("ask-out");
    out.hidden = true;
    out.replaceChildren();
    out.className = "catch-out";
    $("ask-go").disabled = false;
    $("ask-cancel").hidden = true;
  }
  function openSource(s) {
    const row = state?.live.recording && s.uid ? [...document.querySelectorAll("#rows .row")].find((n) => n.dataset.uid === s.uid) : null;
    if (!row) {
      api.openTranscript(Number.isInteger(s.index) ? s.index : undefined);
      return;
    }
    row.scrollIntoView({ block: "center" });
    stick = false;
    row.classList.add("flash");
    setTimeout(() => row.classList.remove("flash"), 1800);
  }
  function showAskResult(out, res) {
    out.replaceChildren();
    out.className = res.ok ? "catch-out" : "catch-out err";
    if (!res.ok) {
      out.textContent = res.error || "Could not answer.";
      return;
    }
    const body = out.appendChild(el("div", "catch-line md"));
    window.MiniMarkdown.render(body, res.answer);
    if (res.sources.length === 0) return;
    const list = el("ol", "ask-src");
    for (const s of res.sources) {
      const li = el("li", null, `${s.title}${s.time ? ` at ${s.time}` : s.source === "summary" || s.source === "notes" ? ` (${s.source})` : ""}`);
      li.value = s.n;
      li.tabIndex = 0;
      li.title = s.snippet;
      li.addEventListener("click", () => openSource(s));
      li.addEventListener("keydown", (e) => e.key === "Enter" && openSource(s));
      list.append(li);
    }
    out.append(list);
  }
  api.onAskStatus?.((status) => {
    const out = $("ask-out");
    if (status === "waiting" && out.classList.contains("busy")) out.textContent = "Waiting for the model...";
  });
  $("ask-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = $("ask-q").value.trim();
    if (!q) return;
    const out = $("ask-out");
    const meeting = state?.live?.startTime ?? null;
    const seq = ++askSeq;
    askFor = meeting;
    $("ask-go").disabled = true;
    $("ask-cancel").hidden = false;
    out.hidden = false;
    out.className = "catch-out busy";
    out.textContent = "Asking...";
    let res;
    try {
      res = await api.ask(q, $("ask-scope").value);
    } catch {
      res = { ok: false, error: "Could not answer." };
    }
    if (seq !== askSeq || res.canceled) return; // canceled, replaced, or the meeting changed meanwhile
    $("ask-go").disabled = false;
    $("ask-cancel").hidden = true;
    showAskResult(out, res);
  });
  $("ask-cancel").addEventListener("click", () => {
    api.cancelAsk();
    clearAsk();
  });

  // The pre-meeting brief: a card (open) until the meeting starts or the x is pressed, then a collapsed block for the rest of the meeting.
  let briefShown = "";
  function renderBrief(brief) {
    const box = $("brief");
    box.hidden = !brief;
    if (!brief) {
      briefShown = "";
      return;
    }
    const sig = `${brief.title}\n${brief.markdown}`;
    if (sig !== briefShown) {
      briefShown = sig;
      $("brief-label").textContent = brief.title ? `Pre-meeting brief: ${brief.title}` : "Pre-meeting brief";
      window.MiniMarkdown.render($("brief-body"), brief.markdown);
      box.open = brief.state === "card";
    } else if (brief.state === "collapsed" && box.dataset.state === "card") {
      box.open = false;
    }
    box.dataset.state = brief.state;
  }
  $("btn-brief-close").addEventListener("click", async (e) => {
    e.preventDefault(); // the x sits inside <summary>: it must not toggle the block
    $("brief").hidden = true;
    await window.recorderLive.dismissBrief();
  });

  function render() {
    if (!state) return;
    const { live } = state;
    if (catchFor !== null && (!live.recording || live.startTime !== catchFor)) clearCatchUp();
    if (askFor !== null && live.startTime !== askFor) clearAsk();
    $("ask-box").hidden = !(live.recording || (live.rows.length > 0 && Boolean(live.folder)));
    document.documentElement.dataset.theme = state.dark ? "dark" : "light";
    $("btn-pin").setAttribute("aria-pressed", String(state.pinned));
    $("btn-pin").title = state.pinned ? "Unpin the panel" : "Pin the panel";
    const saved = !live.recording && live.rows.length > 0 && Boolean(live.folder);
    $("state").textContent = live.recording ? (live.paused ? "Paused" : "Recording") : saved ? "Saved" : "Idle";
    $("state").dataset.state = live.recording ? "recording" : saved ? "saved" : "idle";
    // Outside a call the main button saves the open chat (with its pictures and files); in a call it records the meeting.
    const chatMode = !live.recording && !live.inCall;
    $("btn-toggle").textContent = live.recording ? "Stop recording" : chatMode ? "Record this chat" : "Start recording";
    $("btn-toggle").title = chatMode ? "Save the open chat as a transcript, back as far as the range below says" : "";
    if (!$("catch-out").classList.contains("busy")) $("btn-catchup").disabled = !live.recording;
    syncCatchSpan(live.catchUpSeconds);
    if ($("pull-out").textContent !== "Reading the chat...") $("btn-pull").disabled = !live.recording;
    if ($("pull-out").textContent !== "Reading the notes...") $("btn-notes").disabled = !live.recording;
    if (!clearBusy) $("btn-clear").disabled = !live.recording;
    $("btn-mark").disabled = !live.recording;
    $("btn-note").disabled = !live.recording;
    if (!live.recording && !$("note-box").hidden) closeNote();
    noteAuthorDefault = live.noteAuthor || "Note";
    $("btn-toggle").dataset.recording = String(live.recording);
    $("btn-new").hidden = !live.recording;
    $("btn-pause").hidden = !live.recording;
    $("btn-pause").textContent = live.paused ? "Resume" : "Pause";
    $("btn-pause").dataset.paused = String(live.paused === true);
    $("chat-save").hidden = !chatMode;
    $("live-tools").hidden = !live.recording; // Catch me up and the pulls only mean something during a recording
    $("title").textContent = live.title;
    renderBrief(live.brief);
    $("consent").hidden = !(live.recording && live.consentReminder && consentDismissedFor !== live.startTime);
    $("saved").hidden = !saved;
    $("cap-warn").hidden = !live.captionWarning;
    $("cap-warn").textContent = live.captionWarning || "";
    if (live.recording) summaryStale = false;
    renderSaved();
    clearInterval(sumTick);
    sumTick = !live.recording && live.summary?.phase === "running" ? setInterval(renderSaved, 1000) : null;
    renderElapsed();
    clearInterval(tick);
    tick = live.recording ? setInterval(renderElapsed, 1000) : null;
    renderRows(live.rows);

    setChecked("opt-screenshots", live.screenshots);
    setChecked("opt-audio", live.audio);
    setChecked("opt-chat", live.captureMeetingChat);
    setChecked("opt-auto", live.autoStartOnMeeting);
    if (document.activeElement !== $("opt-interval")) $("opt-interval").value = live.screenshotIntervalSec;
    $("opt-interval").disabled = !live.screenshots;
    $("btn-folder").disabled = !live.folder;
    $("snap").hidden = state.snap !== true;
    renderMonitors(state.monitors);
    renderRegion(live);
    const hint = $("hint");
    hint.hidden = !(live.recording && live.audio);
    hint.textContent = "Audio starts at once only if Teams was loaded with audio on; otherwise reload the Teams page (Ctrl+R).";
  }

  // Interval screenshots: where they come from (the Teams window or the saved part of a monitor) and why a region was not used.
  function renderRegion(live) {
    const region = live.screenshotRegionText || "";
    const fromRegion = live.screenshotSource === "region";
    if (document.activeElement !== $("opt-source")) $("opt-source").value = fromRegion ? "region" : "teams";
    $("region-text").textContent = region ? `Saved region: ${region}` : fromRegion ? "No region chosen yet." : "";
    $("btn-edit-region").hidden = !region;
    $("btn-choose-region").textContent = region ? "New region..." : "Choose region...";
    $("btn-snap-saved").hidden = !region; // on-demand shot of the saved region
    $("region-hint").hidden = !live.screenshotHint;
    $("region-hint").textContent = live.screenshotHint || "";
    setChecked("opt-inline", live.screenshotsInline);
    setChecked("opt-skipcam", live.screenshotsSkipCameras);
    $("cam-hint").hidden = !live.cameraGridSkipping;
    $("cam-hint").textContent = live.cameraGridSkipping ? `Camera grid: not capturing${live.skippedCameraShots ? ` (${live.skippedCameraShots} skipped)` : ""}` : "";
    const ev = live.stageEvidence;
    $("stage-diag").hidden = !(live.screenshotsSkipCameras && ev);
    $("stage-diag").textContent = live.screenshotsSkipCameras && ev ? `Stage: ${live.stageView} (tiles ${ev.tiles}, videos ${ev.videos}, grid ${ev.gridTiles})` : "";
    setChecked("opt-ocr", live.ocr);
    $("ocr-hint").hidden = !live.ocrHint;
    $("ocr-hint").textContent = live.ocrHint || "";
  }

  // The monitor dropdowns: the keywords, then one entry per real display; a value set by hand in the settings file is kept as an extra entry.
  function renderMonitors(m) {
    if (!m) return;
    renderPickerSize(m);
    for (const [id, key, keywords] of [["snap-picker-monitor", "pickerMonitor", [["primary", "Primary monitor"], ["cursor", "Monitor under the cursor"], ["teams", "Monitor with Teams"]]], ["snap-capture-monitor", "captureMonitor", [["teams", "Monitor with Teams"], ["primary", "Primary monitor"], ["cursor", "Monitor under the cursor"]]]]) {
      const select = $(id);
      if (document.activeElement === select) continue;
      const options = [...keywords, ...m.displays.map((d) => [d.value, d.label])];
      if (!options.some(([v]) => v === m[key])) options.push([m[key], m[key]]);
      select.replaceChildren(...options.map(([value, label]) => Object.assign(el("option", "", label), { value })));
      select.value = m[key];
    }
  }
  const sizeSelect = $("snap-picker-size");
  function renderPickerSize(m) {
    if (!m || document.activeElement === sizeSelect) return;
    const values = [...new Set([30, 40, 50, 60, 70, 75, 80, 90, 100, m.pickerSizePercent])].sort((a, b) => a - b);
    sizeSelect.replaceChildren(...values.map((v) => Object.assign(el("option", "", v === 100 ? "100% (fullscreen)" : `${v}%`), { value: String(v) })));
    sizeSelect.value = String(m.pickerSizePercent);
  }
  sizeSelect.addEventListener("change", async (e) => {
    if (!(await api.setOption("pickerSizePercent", Number(e.target.value)))) renderPickerSize(state?.monitors);
  });
  for (const [id, key] of [["snap-picker-monitor", "pickerMonitor"], ["snap-capture-monitor", "captureMonitor"]]) {
    $(id).addEventListener("change", async (e) => {
      if (!(await api.setOption(key, e.target.value))) renderMonitors(state?.monitors);
    });
  }

  // ── Controls ───────────────────────────────────────────────────────────────
  for (const [id, key] of [["opt-screenshots", "screenshots"], ["opt-audio", "audio"], ["opt-chat", "captureMeetingChat"], ["opt-auto", "autoStartOnMeeting"], ["opt-inline", "screenshotsInline"], ["opt-skipcam", "screenshotsSkipCameras"], ["opt-ocr", "ocr"]]) {
    $(id).addEventListener("change", async (e) => {
      const ok = await api.setOption(key, e.target.checked);
      if (!ok) e.target.checked = !e.target.checked;
    });
  }
  $("opt-interval").addEventListener("change", async (e) => {
    const value = Number(e.target.value);
    if (!Number.isInteger(value) || value < 1 || value > 3600 || !(await api.setOption("screenshotIntervalSec", value))) e.target.value = state?.live.screenshotIntervalSec ?? 5;
  });
  // Interval screenshots of a part of a monitor: the same picker as Region, but the choice is saved, not captured.
  // "Choose region" starts from nothing; "Edit region" opens the picker with the saved region already selected.
  for (const [id, edit] of [["btn-choose-region", false], ["btn-edit-region", true]]) {
    $(id).addEventListener("click", async () => {
      const out = $("region-out");
      const button = $(id);
      button.disabled = true;
      out.textContent = "Choosing...";
      try {
        const res = await api.chooseRegion(edit);
        out.textContent = res.ok ? res.message : res.canceled ? "" : res.error || "Failed";
      } catch {
        out.textContent = "Failed";
      } finally {
        button.disabled = false;
      }
    });
  }
  // Timed shots of the Teams window or of the saved region; choosing the region with none saved opens the picker at once.
  $("opt-source").addEventListener("change", async (e) => {
    const want = e.target.value;
    if (!(await api.setOption("screenshotSource", want))) return renderRegion(state.live);
    if (want === "region" && !state?.live.screenshotRegionText) $("btn-choose-region").click();
  });
  // Start over: two clicks (the second within 4 seconds), since it deletes what was recorded so far.
  let clearBusy = false;
  let clearTimer = null;
  const disarmClear = () => {
    clearTimeout(clearTimer);
    clearTimer = null;
    $("btn-clear").textContent = "Start over";
  };
  $("btn-clear").addEventListener("click", async () => {
    const button = $("btn-clear");
    if (!clearTimer) {
      button.textContent = "Delete it all?";
      clearTimer = setTimeout(disarmClear, ARM_MS);
      return;
    }
    disarmClear();
    clearBusy = true;
    button.disabled = true;
    $("pull-out").textContent = "Starting over...";
    try {
      const res = await api.clearRecording();
      $("pull-out").textContent = res?.ok ? "Cleared. Recording again from now." : String(res?.error || "Could not start over.");
    } catch {
      $("pull-out").textContent = "Could not start over.";
    } finally {
      clearBusy = false;
      button.disabled = !state?.live.recording;
    }
  });
  $("btn-pause").addEventListener("click", () => api.pause());
  // Mark: flags this moment at once; a small box then takes an optional label, saved onto the same row through the edit path.
  let markUid = null;
  const markBox = $("mark-label");
  async function saveMarkLabel() {
    const uid = markUid;
    const label = markBox.value.trim();
    markUid = null;
    markBox.hidden = true;
    markBox.value = "";
    if (uid && label) {
      const res = await api.edit(uid, label).catch(() => null);
      if (!res?.ok) $("pull-out").textContent = "Could not save the label.";
    }
  }
  $("btn-mark").addEventListener("click", async () => {
    if (markUid) await saveMarkLabel(); // text typed for the last one goes to it first
    let res;
    try {
      res = await api.addBookmark("");
    } catch {
      res = null;
    }
    $("pull-out").textContent = res?.ok ? `Bookmark added at ${res.elapsed}.` : String(res?.error || "Could not add the bookmark.");
    if (!res?.ok) return;
    markUid = res.uid;
    markBox.hidden = false;
    markBox.focus();
  });
  markBox.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      saveMarkLabel();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // dismisses the box, not the panel
      markUid = null;
      markBox.hidden = true;
      markBox.value = "";
    }
  });
  markBox.addEventListener("blur", () => {
    if (markUid) saveMarkLabel();
  });
  // ── Add note ──────────────────────────────────────────────────────────────
  // A compact composer inside the panel: Markdown text, a label, Now or a time in this recording, a preview. The main process checks
  // everything again (a time past the end of the recording so far is refused).
  let noteAuthorDefault = "Note";
  let composer = null;
  function closeNote() {
    $("note-box").hidden = true;
    $("btn-note").setAttribute("aria-expanded", "false");
    if (composer) composer.reset();
  }
  $("btn-note").addEventListener("click", () => {
    if (!composer) {
      composer = window.NoteComposer.create({
        host: $("note-box"),
        live: true,
        add: async (req) => {
          const res = await api.addNote(req);
          if (res?.ok) $("pull-out").textContent = `Note added at ${res.elapsed}.`;
          return res;
        },
        getMaxMs: () => (state?.live.recording ? Date.now() - state.live.startTime : Number.NaN),
        getAuthor: () => noteAuthorDefault,
        onAdded: () => {
          closeNote();
          $("btn-note").focus();
        },
        onCancel: () => {
          closeNote();
          $("btn-note").focus();
        },
      });
    }
    const show = $("note-box").hidden;
    if (!show) return closeNote();
    $("note-box").hidden = false;
    $("btn-note").setAttribute("aria-expanded", "true");
    composer.open();
  });
  $("btn-notes").addEventListener("click", async () => {
    const button = $("btn-notes");
    const out = $("pull-out");
    button.disabled = true;
    out.textContent = "Reading the notes...";
    try {
      const res = await api.pullNotes();
      out.textContent = res?.ok ? `Saved the notes (${res.chars} characters).` : String(res?.error || "Could not read the notes.");
    } catch {
      out.textContent = "Could not read the notes.";
    } finally {
      button.disabled = !state?.live.recording;
    }
  });
  let savingChat = false;
  const saveChat = async () => {
    if (savingChat) return; // a double click must not start two
    savingChat = true;
    const out = $("chat-save-out");
    out.textContent = "Starting...";
    try {
      const res = await api.archiveChat($("chat-range").value);
      out.textContent = res?.ok ? "Saving; you will be told when it is done." : String(res?.error || "Could not start.");
    } catch {
      out.textContent = "Could not start.";
    } finally {
      savingChat = false;
    }
  };
  $("btn-toggle").addEventListener("click", () => {
    if (state && !state.live.recording && !state.live.inCall) saveChat();
    else api.toggle();
  });
  $("btn-start-meeting").addEventListener("click", () => api.toggle());
  $("btn-new").addEventListener("click", () => api.startNew());
  const vocab = window.VocabDialog.init({ call: (op, req) => api.vocabulary(op, req) });
  $("btn-vocab").addEventListener("click", () => vocab.open());
  $("btn-folder").addEventListener("click", () => api.openFolder());
  // Pull chat: open the meeting chat in Teams first; its messages are added with who sent them and when.
  $("btn-pull").addEventListener("click", async () => {
    const button = $("btn-pull");
    const out = $("pull-out");
    button.disabled = true;
    out.textContent = "Reading the chat...";
    try {
      const res = await api.pullChat();
      out.textContent = res.ok ? `Added ${res.captured} message${res.captured === 1 ? "" : "s"}` : res.error || "Failed";
    } catch {
      out.textContent = "Failed";
    } finally {
      button.disabled = !state?.live?.recording;
    }
  });
  // Screenshot: the result (or why it failed) is shown beside the buttons; a cancelled picker says nothing.
  for (const button of document.querySelectorAll("[data-snap]")) {
    button.addEventListener("click", async () => {
      const out = $("snap-out");
      const buttons = document.querySelectorAll("[data-snap]");
      for (const b of buttons) b.disabled = true;
      out.textContent = "Capturing...";
      try {
        const res = await api.snap(button.dataset.snap, $("snap-caption").value.trim());
        out.textContent = res.ok ? res.message : res.canceled ? "" : res.error || "Failed";
        if (res.ok) $("snap-caption").value = "";
      } catch {
        out.textContent = "Failed";
      } finally {
        for (const b of buttons) b.disabled = false;
      }
    });
  }
  $("btn-viewer").addEventListener("click", () => api.openTranscript());
  $("btn-transcript").addEventListener("click", () => api.openTranscript());
  $("btn-pack").addEventListener("click", () => api.openPack());
  $("btn-followup").addEventListener("click", () => api.openFollowUp());
  // Catch me up: the last N seconds of this recording, summarized by the configured model.
  $("btn-catchup").addEventListener("click", async () => {
    const out = $("catch-out");
    const button = $("btn-catchup");
    button.disabled = true;
    const meeting = state?.live?.startTime ?? null;
    catchFor = meeting;
    out.hidden = false;
    out.className = "catch-out busy";
    out.textContent = "Summarizing...";
    try {
      const res = await api.catchUp($("catch-secs").value);
      if (catchFor !== meeting) return; // the meeting ended or changed while the summary was running
      out.className = res.ok ? "catch-out" : "catch-out err";
      out.replaceChildren();
      if (res.ok) for (const line of res.text.split("\n").filter((l) => l.trim())) out.append(el("div", "catch-line", line.replace(/^\s*[-*\u2022]\s*/, "\u2022 ")));
      else out.textContent = res.error || "Could not summarize.";
    } catch {
      out.className = "catch-out err";
      out.textContent = "Could not summarize.";
    } finally {
      button.disabled = state?.recording !== true;
    }
  });
  $("btn-pin").addEventListener("click", () => api.setPinned(!state.pinned));
  $("btn-close").addEventListener("click", () => api.hide());
  $("jump").addEventListener("click", () => {
    stick = true;
    lastKey = "";
    render();
  });

  $("rows").addEventListener("scroll", () => {
    const box = $("rows");
    stick = box.scrollHeight - box.scrollTop - box.clientHeight <= NEAR_BOTTOM_PX;
    $("jump").hidden = stick;
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("lightbox").hidden) {
      e.stopPropagation();
      closeLightbox(); // Escape closes the full-size view first, not the panel
      return;
    }
    if (e.key === "Escape" && state && !state.pinned) api.hide();
  });

  // ── Resize ────────────────────────────────────────────────────────────────
  const handle = $("resize");
  handle.addEventListener("pointerdown", (e) => {
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
    const startX = e.screenX;
    const startWidth = window.innerWidth;
    const move = (ev) => api.setWidth(startWidth + (startX - ev.screenX));
    const up = () => {
      handle.classList.remove("dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });

  api.onState((s) => { state = s; render(); });
  api.getState().then((s) => { state = s; render(); });
})();
