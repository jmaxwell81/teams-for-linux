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
      if (entry.corrected) head.append(correctedMark());
      else if (entry.vocab) head.append(vocabMark());
      if (entry.source === "chat") head.append(el("span", "e-tag", entry.sentAt ? `chat ${new Date(entry.sentAt).toTimeString().slice(0, 8)}${entry.pulled ? " (pulled)" : ""}` : "chat"));
      if (entry.source === "asr") head.append(el("span", "e-tag", "speech-to-text"));
      if (entry.replyTo) row.append(el("div", "e-reply", `↪ ${entry.replyTo}`));
      if (entry.source === "shot") {
        row.classList.add("shot");
        if (entry.auto) row.classList.add("auto");
        head.append(el("span", "e-tag", "screenshot"));
      }
      if (canEdit()) head.append(editButton(entry));
      row.append(head, el("div", "e-text", entry.text));
      for (const im of entry.images ?? []) if (im.url) row.append(shotImage(im, entry));
      if (entry.attachments?.length) row.append(el("div", "e-files", `📎 ${entry.attachments.join(", ")}`));
      if (entry.reactions?.length) row.append(el("div", "e-files", entry.reactions.join("; ")));
      entryEls.push(row);
      frag.append(row);
    });
    list.append(frag);
    $("caption-count").textContent = `${entryEls.length} lines`;
  }

  // ── Inline edit ───────────────────────────────────────────────────────────
  // Double-click a line's text, or its Edit button: the text becomes a textarea. Enter saves, Shift+Enter adds a line
  // break, Esc cancels, leaving the box (a click elsewhere) saves only when the text changed. The old wording is not
  // kept. The row is patched in place, so the scroll position, the active line and the search filter stay as they are.
  let editing = null; // { row, entry, ta, err, original, busy }

  const canEdit = () => data?.meta?.kind !== "chat";

  const vocab = window.VocabDialog.init({ call: (op, req) => window.recorderViewer.vocabulary(op, req) });
  $("btn-vocab").addEventListener("click", () => vocab.open());

  function correctedMark() {
    const mark = el("span", "e-mark", "\u270E");
    mark.title = "corrected by you";
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "corrected by you");
    return mark;
  }

  function vocabMark() {
    const mark = el("span", "e-mark", "\u2713");
    mark.title = "fixed from your names and terms";
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "fixed from your names and terms");
    return mark;
  }

  function editButton(entry) {
    const b = el("button", "e-edit");
    b.type = "button";
    b.title = "Edit this line (or double-click it)";
    b.setAttribute("aria-label", `Edit the ${entry.source === "shot" ? "caption" : "line"} by ${entry.author} at ${entry.elapsed}`);
    return b;
  }

  function startEdit(row) {
    if (editing || !canEdit()) return;
    const entry = data.meta.transcript[Number(row.dataset.idx)];
    const text = row.querySelector(".e-text");
    if (!entry || !text) return;
    const ta = el("textarea", "e-edit-box");
    ta.value = entry.text;
    ta.rows = 1;
    ta.setAttribute("aria-label", `Edit the ${entry.source === "shot" ? "caption" : "line"} by ${entry.author} at ${entry.elapsed}. Enter saves, Shift+Enter adds a line, Escape cancels.`);
    const err = el("div", "e-edit-err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    text.replaceWith(ta);
    ta.after(err);
    const ed = (editing = { row, entry, ta, err, original: entry.text, busy: false });
    const fit = () => {
      ta.style.height = "auto";
      ta.style.height = `${ta.scrollHeight}px`;
    };
    ta.addEventListener("input", fit);
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        commitEdit(ed, true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (!ed.busy) endEdit(ed, ed.original, true);
      }
    });
    ta.addEventListener("blur", () => {
      if (editing === ed && !ed.busy) commitEdit(ed, false);
    });
    fit();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  // Put the text back as a plain row (saved or cancelled).
  function endEdit(ed, text, refocus) {
    if (editing !== ed) return;
    editing = null;
    ed.err.remove();
    ed.ta.replaceWith(el("div", "e-text", text));
    if (ed.entry.corrected) {
      delete ed.entry.vocab;
      ed.row.querySelector(".e-mark")?.remove();
      ed.row.querySelector(".e-author").after(correctedMark());
    }
    filterTranscript();
    if (refocus) ed.row.querySelector(".e-edit")?.focus();
  }

  async function commitEdit(ed, viaKey) {
    if (editing !== ed || ed.busy) return;
    const value = ed.ta.value;
    if (value.trim() === ed.original.trim()) return endEdit(ed, ed.original, viaKey);
    ed.busy = true;
    ed.ta.readOnly = true;
    const req = { uid: ed.entry.uid, index: Number(ed.row.dataset.idx), expected: ed.original, text: value };
    const res = await window.recorderViewer.editEntry(req).catch(() => ({ ok: false, error: "Could not save the change." }));
    if (editing !== ed) return;
    if (!res?.ok) {
      ed.busy = false;
      ed.ta.readOnly = false;
      ed.err.textContent = res?.error || "Could not save the change.";
      ed.err.hidden = false;
      ed.ta.focus();
      return;
    }
    // data.meta is what the search, the timeline and the rest of this page read, so it changes with the row.
    Object.assign(ed.entry, { text: res.entry.text, corrected: true, uid: res.entry.uid ?? ed.entry.uid });
    $("edit-note").hidden = !data.summary;
    endEdit(ed, ed.entry.text, viaKey);
    vocab.offer(res.suggestions);
  }

  $("transcript-list").addEventListener("dblclick", (e) => {
    if (e.target.closest(".e-text")) startEdit(e.target.closest(".entry"));
  });
  $("transcript-list").addEventListener("click", (e) => {
    if (e.target.closest(".e-edit")) startEdit(e.target.closest(".entry"));
  });

  // An image saved beside the transcript: a thumbnail you can click (or focus and press Enter) to enlarge.
  function shotImage(im, entry) {
    const img = el("img", "e-shot");
    img.src = im.url;
    if (entry.auto) img.loading = "lazy"; // hundreds of interval pictures: only the ones scrolled near are loaded
    img.alt = entry.auto ? `${im.alt || "Screenshot"}${entry.text ? `: ${entry.text}` : ""}` : entry.text ? `${im.alt || "Screenshot"} ${entry.elapsed}: ${entry.text}` : `${im.alt || "Screenshot"} ${entry.elapsed}`;
    img.tabIndex = 0;
    img.setAttribute("role", "button");
    const open = (e) => {
      e.stopPropagation();
      openLightbox(img);
    };
    img.addEventListener("click", open);
    img.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open(e)));
    return img;
  }

  let lightboxFrom = null;
  function openLightbox(img) {
    lightboxFrom = img;
    $("lightbox-img").src = img.src;
    $("lightbox-img").alt = img.alt;
    $("lightbox").hidden = false;
    $("lightbox-close").focus();
  }
  function closeLightbox() {
    if ($("lightbox").hidden) return;
    $("lightbox").hidden = true;
    $("lightbox-img").removeAttribute("src");
    lightboxFrom?.focus();
    lightboxFrom = null;
  }
  $("lightbox").addEventListener("click", closeLightbox);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeLightbox();
  });

  // ── Add an image (button, paste, drop) ────────────────────────────────────
  const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
  async function reloadTranscript(scrollToLast) {
    const fresh = await window.recorderViewer.load();
    if (!fresh?.meta) return;
    data = { ...data, ...fresh };
    activeIdx = -1;
    buildTranscript();
    if (scrollToLast) entryEls.findLast((r) => r.classList.contains("shot") && !r.classList.contains("auto"))?.scrollIntoView({ block: "center" });
  }

  async function afterAdd(result) {
    $("meta-line").textContent = result.ok ? "Image added to the transcript." : result.canceled ? $("meta-line").textContent : `Could not add the image: ${result.error || "failed"}`;
    if (result.ok) await reloadTranscript(true);
  }

  async function addImageFile(file) {
    if (!data?.meta || !file) return;
    if (!IMAGE_TYPES.has(file.type)) return afterAdd({ ok: false, error: "Only PNG, JPEG and WebP images can be added." });
    if (file.size > 25 * 1024 * 1024) return afterAdd({ ok: false, error: "The image is larger than 25 MB." });
    const result = await window.recorderViewer.addImage(new Uint8Array(await file.arrayBuffer()), "").catch(() => ({ ok: false, error: "failed" }));
    await afterAdd(result);
  }

  $("btn-addimg").addEventListener("click", async () => afterAdd(await window.recorderViewer.pickImage("").catch(() => ({ ok: false, error: "failed" }))));
  document.addEventListener("paste", (e) => {
    if (e.target.closest?.("input, textarea")) return;
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
    if (file) {
      e.preventDefault();
      addImageFile(file);
    }
  });
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  document.addEventListener("dragover", (e) => {
    if (!data?.meta || !hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add("drop-target");
  });
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) document.body.classList.remove("drop-target");
  });
  document.addEventListener("drop", (e) => {
    document.body.classList.remove("drop-target");
    if (!hasFiles(e)) return;
    e.preventDefault(); // never let the window navigate to a dropped file
    if (data?.meta) addImageFile(e.dataTransfer.files[0]);
  });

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
    summaryHasText = body.childNodes.length > 0;
    $("summary-actions").hidden = !/^#{1,6}\s*action\s+items?/im.test(String(text || ""));
    syncSummaryBlock();
  }

  // The summary block shows when there is a summary or a status to tell (summarizing, waiting, failed).
  let summaryHasText = false;
  function syncSummaryBlock() {
    $("summary-block").hidden = !(summaryHasText || !$("summary-status").hidden);
  }

  const summarizeLabel = () => (data?.summary ? "Re-summarize" : "Summarize");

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
      const retry = status.retrying ? " Trying again automatically." : data?.summary ? " The earlier summary is kept. Use Re-summarize to try again." : " Use Summarize to try again.";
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

  // ── Search across recordings ──────────────────────────────────────────────
  let searchTimer = null;
  function runGlobalSearch() {
    const box = $("global-results");
    const q = $("global-search").value.trim();
    if (q.length < 2) {
      box.hidden = true;
      return;
    }
    Promise.all([window.recorderViewer.list(q, 0), window.recorderViewer.search(q)]).then(([listed, found]) => {
      box.replaceChildren();
      const hits = [
        ...listed.items.map((r) => ({ dir: r.dir, folder: r.folder, title: r.title, date: r.date, index: null, line: [r.participants.slice(0, 6).join(", "), `${r.minutes} min`].filter(Boolean).join(" · ") })),
        ...found,
      ];
      if (!hits.length) box.append(el("div", "no-hits", "No matches"));
      for (const hit of hits) {
        const item = el("div", "hit");
        item.tabIndex = 0;
        const head = el("div", "hit-head", hit.title || hit.folder);
        head.append(el("span", "hit-date", hit.date ? new Date(hit.date).toLocaleString() : hit.folder));
        item.append(head, el("div", "hit-line", hit.line.replace(/\*\*/g, "")));
        const open = () => window.recorderViewer.open(hit.dir, hit.index ?? undefined);
        item.addEventListener("click", open);
        item.addEventListener("keydown", (e) => e.key === "Enter" && open());
        box.append(item);
      }
      box.hidden = false;
    });
  }

  // ── Recording list (shown when no recording is open) ──────────────────────
  let libTimer = null;
  function dateLabel(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function recordingRow(r, line) {
    const item = el("div", "lib-item");
    item.setAttribute("role", "listitem");
    item.tabIndex = 0;
    const head = el("div", "lib-head");
    head.append(el("span", "lib-title", r.title));
    if (r.kind === "chat") head.append(el("span", "e-tag", "chat"));
    if (r.summary) head.append(el("span", "e-tag", "summary"));
    head.append(el("span", "lib-date", dateLabel(r.date) || r.folder));
    const sub = el("div", "lib-sub-line", line ?? [r.minutes ? `${r.minutes} min` : "", r.participants.length ? r.participants.slice(0, 8).join(", ") + (r.participants.length > 8 ? ` +${r.participants.length - 8}` : "") : ""].filter(Boolean).join(" · "));
    item.append(head, sub);
    window.viewerMaint?.decorateRow(item, r);
    const open = () => window.recorderViewer.open(r.dir, undefined);
    item.addEventListener("click", () => {
      if (!item.querySelector(".lib-title-edit")) open();
    });
    item.addEventListener("keydown", (e) => {
      if (e.target.closest(".lib-title-edit")) return;
      if (e.key === "Enter") open();
      else if (e.key === "F2") renameInList(item, r);
      else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
        e.preventDefault();
        const box = item.getBoundingClientRect();
        showRecordingMenu(box.left + 24, box.top + box.height / 2, [["Open", open], ["Rename…", () => renameInList(item, r)]], item);
      }
    });
    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showRecordingMenu(e.clientX, e.clientY, [["Open", open], ["Rename…", () => renameInList(item, r)]], item);
    });
    return item;
  }

  // Right-click menu for a recording in the list. One at a time; closes on a click elsewhere, Esc, scroll or resize.
  let recMenu = null;
  function closeRecordingMenu(restoreFocus) {
    if (!recMenu) return;
    const { node, opener } = recMenu;
    recMenu = null;
    node.remove();
    if (restoreFocus) opener?.focus?.();
  }
  function showRecordingMenu(x, y, actions, opener) {
    closeRecordingMenu(false);
    const node = el("div", "rec-menu");
    node.setAttribute("role", "menu");
    for (const [label, run] of actions) {
      const b = el("button", "rec-menu-item", label);
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.addEventListener("click", () => {
        closeRecordingMenu(false);
        run();
      });
      node.append(b);
    }
    document.body.append(node);
    node.style.left = `${Math.max(4, Math.min(x, window.innerWidth - node.offsetWidth - 4))}px`;
    node.style.top = `${Math.max(4, Math.min(y, window.innerHeight - node.offsetHeight - 4))}px`;
    recMenu = { node, opener };
    node.firstChild.focus();
    node.addEventListener("keydown", (e) => {
      const items = [...node.children];
      const i = items.indexOf(document.activeElement);
      if (e.key === "Escape") closeRecordingMenu(true);
      else if (e.key === "ArrowDown") items[(i + 1) % items.length].focus();
      else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length].focus();
      else return;
      e.preventDefault();
    });
  }
  document.addEventListener("mousedown", (e) => {
    if (recMenu && !recMenu.node.contains(e.target)) closeRecordingMenu(false);
  });
  window.addEventListener("resize", () => closeRecordingMenu(false));
  window.addEventListener("blur", () => closeRecordingMenu(false));

  // Rename a recording in the list in place: Enter saves (title, files and folder are renamed), Esc cancels.
  function renameInList(item, r) {
    const titleEl = item.querySelector(".lib-title");
    if (!titleEl || item.querySelector(".lib-title-edit")) return;
    const old = r.title;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "lib-title-edit";
    input.maxLength = 200;
    input.value = old;
    input.setAttribute("aria-label", "Recording name");
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    const err = el("span", "lib-rename-error");
    err.setAttribute("role", "alert");
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      let title = old;
      const wanted = input.value.trim();
      if (save && wanted && wanted !== old) {
        const res = await window.recorderViewer.renameFolder(r.dir, wanted).catch(() => ({ ok: false, error: "Rename failed." }));
        if (res.ok) {
          r.title = res.title;
          r.dir = res.folder;
          r.folder = res.folder.split(/[\\/]/).pop();
          title = res.title;
        } else {
          input.replaceWith(el("span", "lib-title", old));
          const sub = item.querySelector(".lib-sub-line");
          if (sub) sub.append(err), (err.textContent = ` · ${res.error || "Rename failed."}`);
          item.focus();
          return;
        }
      }
      input.replaceWith(el("span", "lib-title", title));
      item.focus();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("blur", () => finish(true));
  }

  async function loadLibrary() {
    const q = $("lib-filter").value.trim();
    const list = $("lib-list");
    const { items, limit } = await window.recorderViewer.list(q, Number($("lib-count").value));
    list.replaceChildren();
    $("lib-note").textContent = q ? `${items.length} match${items.length === 1 ? "" : "es"} for "${q}"` : `The ${items.length} newest recording${items.length === 1 ? "" : "s"}`;
    if (!items.length) list.append(el("div", "no-hits", q ? "No recordings match." : "No recordings yet. Finish one and it shows up here."));
    for (const r of items) list.append(recordingRow(r));
    if (window.viewerMaint) window.viewerMaint.reload = loadLibrary;
    window.viewerMaint?.refresh();
    const hitsBox = $("lib-hits");
    hitsBox.replaceChildren();
    $("lib-hits-title").hidden = true;
    if (q.length >= 2) {
      const found = await window.recorderViewer.search(q);
      $("lib-hits-title").hidden = found.length === 0;
      for (const hit of found.slice(0, 50)) {
        const item = el("div", "lib-item");
        item.tabIndex = 0;
        const head = el("div", "lib-head");
        head.append(el("span", "lib-title", hit.title || hit.folder), el("span", "lib-date", dateLabel(hit.date) || hit.folder));
        item.append(head, el("div", "lib-sub-line", hit.line.replace(/\*\*/g, "")));
        const open = () => window.recorderViewer.open(hit.dir, hit.index);
        item.addEventListener("click", open);
        item.addEventListener("keydown", (e) => e.key === "Enter" && open());
        hitsBox.append(item);
      }
    }
    return limit;
  }

  function initLibrary() {
    $("title").textContent = "Meeting recordings";
    $("lib-filter").addEventListener("input", () => {
      clearTimeout(libTimer);
      libTimer = setTimeout(loadLibrary, 200);
    });
    $("lib-count").addEventListener("change", loadLibrary);
    loadLibrary().then((limit) => {
      const sel = $("lib-count");
      if (![...sel.options].some((o) => Number(o.value) === limit)) sel.add(new Option(String(limit), String(limit)), 0);
      sel.value = String(limit);
      if (Number($("lib-count").value) !== limit) loadLibrary();
    });
    $("lib-filter").focus();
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
    $("btn-rename").hidden = false;
    $("btn-addimg").hidden = false;
    $("btn-export").hidden = meta.shots.length === 0;
    $("btn-library").hidden = false;
    $("btn-summary").hidden = !data.canSummarize;
    const pick = $("summary-template");
    pick.hidden = !data.canSummarize || !data.templates?.length;
    pick.replaceChildren(...(data.templates ?? []).map((t) => Object.assign(el("option", null, t.custom ? `${t.name} (yours)` : t.name), { value: t.id })));
    pick.value = data.meta.summaryTemplate && (data.templates ?? []).some((t) => t.id === data.meta.summaryTemplate) ? data.meta.summaryTemplate : "default";
    $("btn-summary").textContent = summarizeLabel();
    buildTranscript();

    $("transcript-list").addEventListener("click", (e) => {
      const row = e.target.closest(".entry");
      if (row && !e.target.closest(".e-edit, .e-edit-box")) seekTo(Number(row.dataset.idx));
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
    if (data.summary) $("summary-block").open = true; // the summary and action items are what you came for: always shown open
    setSummaryStatus(data.summaryStatus);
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
  $("btn-library").addEventListener("click", () => window.recorderViewer.home());
  $("btn-reveal").addEventListener("click", () => window.recorderViewer.reveal());
  $("btn-export").addEventListener("click", async () => {
    const b = $("btn-export");
    const label = b.textContent;
    b.disabled = true;
    const r = await window.recorderViewer.exportShots().catch(() => ({ ok: false, error: "Export failed." }));
    b.textContent = r.ok ? `Saved ${r.count} images` : r.canceled ? label : r.error || "Export failed.";
    b.disabled = false;
    if (!r.canceled) setTimeout(() => { b.textContent = label; }, 3000);
  });
  $("btn-rename").addEventListener("click", () => {
    const h1 = $("title");
    if (h1.querySelector("input")) return;
    const old = data.meta.title || "";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "title-edit";
    input.maxLength = 200;
    input.value = old;
    h1.textContent = "";
    h1.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      let title = old;
      if (save && input.value.trim() && input.value.trim() !== old) {
        const r = await window.recorderViewer.rename(input.value).catch(() => ({ ok: false, error: "Rename failed." }));
        if (r.ok) {
          data.meta.title = r.title;
          data.folder = r.folder;
          title = r.title;
        } else {
          $("meta-line").textContent = r.error || "Rename failed.";
        }
      }
      h1.textContent = title || "Meeting recording";
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  });
  // Pushed from the main process: the summary was queued, started, failed, or arrived (no reload, so scroll and edits stay).
  window.recorderViewer.onSummary?.((state) => {
    if (!data) return;
    setSummaryStatus(state?.status);
    if (state?.status?.phase === "done" && state.summary) {
      data.summary = state.summary;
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
        data.summary = result.text;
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

  window.recorderViewer.load().then((loaded) => {
    data = loaded;
    if (data && data.meta) init();
    else initLibrary();
  });
})();
