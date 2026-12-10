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
      if (entry.source === "chat") head.append(el("span", "e-tag", entry.sentAt ? `chat ${new Date(entry.sentAt).toTimeString().slice(0, 8)}${entry.pulled ? " (pulled)" : ""}` : "chat"));
      if (entry.source === "asr") head.append(el("span", "e-tag", "speech-to-text"));
      if (entry.replyTo) row.append(el("div", "e-reply", `↪ ${entry.replyTo}`));
      if (entry.source === "shot") {
        row.classList.add("shot");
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

  function correctedMark() {
    const mark = el("span", "e-mark", "\u270E");
    mark.title = "corrected by you";
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "corrected by you");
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
    if (ed.entry.corrected && !ed.row.querySelector(".e-mark")) ed.row.querySelector(".e-author").after(correctedMark());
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
    img.alt = entry.text ? `${im.alt || "Screenshot"} ${entry.elapsed}: ${entry.text}` : `${im.alt || "Screenshot"} ${entry.elapsed}`;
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
    if (scrollToLast) entryEls.findLast((r) => r.classList.contains("shot"))?.scrollIntoView({ block: "center" });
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
    $("summary-block").hidden = !body.childNodes.length;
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
    const open = () => window.recorderViewer.open(r.dir, undefined);
    item.addEventListener("click", open);
    item.addEventListener("keydown", (e) => e.key === "Enter" && open());
    return item;
  }

  async function loadLibrary() {
    const q = $("lib-filter").value.trim();
    const list = $("lib-list");
    const { items, limit } = await window.recorderViewer.list(q, Number($("lib-count").value));
    list.replaceChildren();
    $("lib-note").textContent = q ? `${items.length} match${items.length === 1 ? "" : "es"} for "${q}"` : `The ${items.length} newest recording${items.length === 1 ? "" : "s"}`;
    if (!items.length) list.append(el("div", "no-hits", q ? "No recordings match." : "No recordings yet. Finish one and it shows up here."));
    for (const r of items) list.append(recordingRow(r));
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
  $("btn-summary").addEventListener("click", async () => {
    const btn = $("btn-summary");
    btn.disabled = true;
    btn.textContent = "Summarizing…";
    try {
      const result = await window.recorderViewer.summarize();
      renderSummary(result.ok ? result.text : `Could not summarize: ${result.error}`);
      if (result.ok) {
        data.summary = result.text;
        $("edit-note").hidden = true; // a fresh summary reads the corrected transcript
      }
      $("summary-block").open = true;
    } finally {
      btn.disabled = false;
      btn.textContent = "Summarize";
    }
  });

  window.recorderViewer.load().then((loaded) => {
    data = loaded;
    if (data && data.meta) init();
    else initLibrary();
  });
})();
