"use strict";

// Recording viewer, transcript: the line list, inline edit, image lightbox and add-image (button, paste, drop).
// Loaded by viewer.html before viewer.js; shares state through window.ViewerCommon.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  // ── Transcript ────────────────────────────────────────────────────────────
  function buildTranscript() {
    const list = $("transcript-list");
    list.replaceChildren();
    S.entryEls = [];
    const frag = document.createDocumentFragment();
    S.data.meta.transcript.forEach((entry, i) => {
      const row = el("div", "entry");
      row.dataset.idx = String(i);
      const head = el("div", "e-header");
      head.append(el("span", "e-time", entry.elapsed));
      head.append(el("span", "e-author", entry.source === "mark" ? "\u{1F516} Bookmark" : entry.source === "note" ? `\u{1F4DD} ${entry.author || "Note"}` : entry.author));
      if (entry.corrected) head.append(correctedMark());
      else if (entry.vocab) head.append(vocabMark());
      if (entry.source === "chat") head.append(el("span", "e-tag", entry.sentAt ? `chat ${new Date(entry.sentAt).toTimeString().slice(0, 8)}${entry.pulled ? " (pulled)" : ""}` : "chat"));
      if (entry.source === "asr") head.append(el("span", "e-tag", "speech-to-text"));
      if (entry.replyTo) row.append(el("div", "e-reply", `↪ ${entry.replyTo}`));
      if (entry.source === "shot") {
        row.classList.add("shot");
        if (entry.auto) row.classList.add("auto");
        head.append(el("span", "e-tag", "screenshot"));
        if (canEdit()) head.append(pickBox(entry));
      }
      if (entry.source === "mark") {
        row.classList.add("mark");
        head.append(el("span", "e-tag", "bookmark"));
        if (canEdit() && entry.uid) head.append(deleteMarkButton(entry));
      }
      if (entry.source === "note") {
        row.classList.add("note");
        head.append(el("span", "e-tag", "note added by you"));
        if (canEdit() && entry.uid) head.append(deleteMarkButton(entry));
      }
      if (canEdit()) head.append(editButton(entry));
      row.append(head, textNode(entry, entry.text));
      for (const im of entry.images ?? []) if (im.url) row.append(shotImage(im, entry));
      if (entry.source === "shot" && typeof entry.ocr === "string" && entry.ocr) row.append(ocrDetails(entry.ocr));
      if (entry.attachments?.length) row.append(el("div", "e-files", `📎 ${entry.attachments.join(", ")}`));
      if (entry.reactions?.length) row.append(el("div", "e-files", entry.reactions.join("; ")));
      S.entryEls.push(row);
      frag.append(row);
    });
    list.append(frag);
    $("caption-count").textContent = `${S.entryEls.length} lines`;
  }

  // A note's text is Markdown (MiniMarkdown builds DOM nodes, never HTML); every other row is plain text with its addresses as links.
  function textNode(entry, text) {
    if (entry.source === "note") return window.MiniMarkdown.render(el("div", "e-text md"), text);
    return window.Linkify.fill(el("div", "e-text"), text);
  }

  // A tick on a screenshot row picks it for "Crop screenshots... > Selected screenshots" (S.cropSel holds file names).
  function pickBox(entry) {
    const file = entry.images?.[0]?.file;
    const box = el("input", "e-pick");
    box.type = "checkbox";
    box.dataset.file = file ?? "";
    box.checked = S.cropSel?.has(file) === true;
    box.title = "Select for bulk crop";
    box.setAttribute("aria-label", `Select the screenshot at ${entry.elapsed} for bulk crop`);
    box.addEventListener("change", () => (box.checked ? S.cropSel.add(file) : S.cropSel.delete(file)));
    return box;
  }
  fns.syncShotPicks = () => {
    for (const b of document.querySelectorAll(".e-pick")) b.checked = S.cropSel.has(b.dataset.file);
  };

  // ── Inline edit ───────────────────────────────────────────────────────────
  // Double-click a line's text, or its Edit button: the text becomes a textarea. Enter saves, Shift+Enter adds a line
  // break, Esc cancels, leaving the box (a click elsewhere) saves only when the text changed. The old wording is not
  // kept. The row is patched in place, so the scroll position, the active line and the search filter stay as they are.
  let editing = null; // { row, entry, ta, err, original, busy }

  const canEdit = () => S.data?.meta?.kind !== "chat";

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

  function deleteMarkButton(entry) {
    const b = el("button", "e-del");
    b.type = "button";
    const what = entry.source === "note" ? "note" : "bookmark";
    b.title = `Delete this ${what}`;
    b.setAttribute("aria-label", `Delete the ${what} at ${entry.elapsed}`);
    return b;
  }

  function editButton(entry) {
    const b = el("button", "e-edit");
    b.type = "button";
    b.title = "Edit this line (or double-click it)";
    b.setAttribute("aria-label", `Edit the ${entry.source === "shot" ? "caption" : entry.source === "mark" ? "bookmark label" : entry.source === "note" ? "note" : "line"} by ${entry.author} at ${entry.elapsed}`);
    return b;
  }

  function startEdit(row) {
    if (editing || !canEdit()) return;
    const entry = S.data.meta.transcript[Number(row.dataset.idx)];
    const text = row.querySelector(".e-text");
    if (!entry || !text) return;
    const ta = el("textarea", "e-edit-box");
    ta.value = entry.text;
    ta.rows = 1;
    ta.setAttribute("aria-label", `Edit the ${entry.source === "shot" ? "caption" : entry.source === "mark" ? "bookmark label" : entry.source === "note" ? "note" : "line"} by ${entry.author} at ${entry.elapsed}. ${entry.source === "note" ? "Ctrl+Enter saves, Enter adds a line" : "Enter saves, Shift+Enter adds a line"}, Escape cancels.`);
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
      if (entry.source === "note" ? e.key === "Enter" && (e.ctrlKey || e.metaKey) : e.key === "Enter" && !e.shiftKey) {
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
    ed.ta.replaceWith(ed.entry.source === "note" ? textNode(ed.entry, text) : el("div", "e-text", text));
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
    // S.data.meta is what the search, the timeline and the rest of this page read, so it changes with the row.
    Object.assign(ed.entry, { text: res.entry.text, corrected: true, uid: res.entry.uid ?? ed.entry.uid });
    $("edit-note").hidden = !S.data.summary;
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

  // The text read from a screenshot (ocr.js): collapsed under the thumbnail, shown as plain text only.
  function ocrDetails(text) {
    const box = el("details", "e-ocr");
    box.append(el("summary", null, "Text on screen"));
    box.append(el("pre", "e-ocr-text", text));
    return box;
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
    S.data = { ...S.data, ...fresh };
    S.activeIdx = -1;
    buildTranscript();
    if (scrollToLast) S.entryEls.findLast((r) => r.classList.contains("shot") && !r.classList.contains("auto"))?.scrollIntoView({ block: "center" });
  }

  async function afterAdd(result) {
    $("meta-line").textContent = result.ok ? "Image added to the transcript." : result.canceled ? $("meta-line").textContent : `Could not add the image: ${result.error || "failed"}`;
    if (result.ok) await reloadTranscript(true);
  }

  async function addImageFile(file) {
    if (!S.data?.meta || !file) return;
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
    if (!S.data?.meta || !hasFiles(e)) return;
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
    if (S.data?.meta) addImageFile(e.dataTransfer.files[0]);
  });

  function setActive(idx) {
    if (idx === S.activeIdx) return;
    if (S.activeIdx >= 0) S.entryEls[S.activeIdx]?.classList.remove("active");
    if (idx >= 0) {
      S.entryEls[idx].classList.add("active");
      S.entryEls[idx].scrollIntoView({ block: "nearest" });
    }
    S.activeIdx = idx;
  }

  function filterTranscript() {
    const q = $("search-input").value.toLowerCase().trim();
    S.entryEls.forEach((row) => row.classList.toggle("hidden", Boolean(q) && !row.textContent.toLowerCase().includes(q)));
  }
  // ── Read text from screenshots (button; tesseract runs in the main process, progress is pushed back) ──
  const ocrLabel = "Read text from screenshots";
  let ocrRunning = false;
  function setOcrButton(text, running) {
    const b = $("btn-ocr");
    b.textContent = text;
    ocrRunning = running;
    b.title = running ? "Stop reading; what was read so far is kept" : "Read the text on the screenshots that have none yet and add it to the transcript, where it can be searched and used by the summary";
  }
  window.recorderViewer.onReadText?.(async (state) => {
    if (!S.data?.meta) return;
    if (state?.phase === "running") return setOcrButton(`Reading ${state.done}/${state.total}… (click to stop)`, true);
    setOcrButton(ocrLabel, false);
    if (state?.phase === "error") $("meta-line").textContent = state.error || "Could not read the screenshots.";
    else {
      $("meta-line").textContent = state?.total === 0 ? "Every screenshot has been read already." : `Read ${state?.read ?? 0} of ${state?.total ?? 0} screenshots, text found on ${state?.found ?? 0}${state?.cancelled ? " (stopped)" : ""}${state?.failed ? `, ${state.failed} could not be read` : ""}.`;
      await reloadTranscript(false);
    }
  });
  $("btn-ocr").addEventListener("click", async () => {
    if (ocrRunning) return window.recorderViewer.cancelReadText();
    setOcrButton("Reading…", true);
    const r = await window.recorderViewer.readText().catch(() => ({ ok: false, error: "failed" }));
    if (!r.ok) {
      setOcrButton(ocrLabel, false); // the pushed message shows the reason
      $("meta-line").textContent = r.error || "Could not read the screenshots.";
    }
  });

  fns.reloadTranscript = reloadTranscript;
  fns.startEdit = startEdit;
  fns.buildTranscript = buildTranscript;
  fns.setActive = setActive;
  fns.filterTranscript = filterTranscript;
})();
