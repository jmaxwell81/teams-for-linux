"use strict";

// "Generate demo": turns a range of the open recording (its screenshots and the speech around them) into a step-by-step demo:
// Markdown always, PDF and a narrated video on request. The page picks the range (fields, a strip with draggable ends, thumbnails of
// the first and last screenshot) and shows progress; the main process does the work (it keeps running if this dialog is closed, and
// the last progress is kept here, so reopening shows it). Built with textContent only (the page's CSP allows no inline script).
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  const R = window.DemoRange;
  const PHASES = { steps: "Choosing steps", summaries: "Writing the steps", markdown: "Writing the Markdown", pdf: "Making the PDF" };
  const KIND_LABEL = { markdown: "Markdown", pdf: "PDF", video: "Video" };

  let overlay = null;
  let opener = null;
  let plan = null;
  let form = null; // what the user set; kept between openings
  let job = { state: "idle", progress: null, result: null, error: "" }; // idle | running | done | error | canceled
  let unsubscribe = null;

  const btn = (label, fn, cls = "vd-btn") => {
    const b = el("button", cls, label);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  };
  const row = (...kids) => {
    const d = el("div", "vd-row pk-row");
    d.append(...kids);
    return d;
  };
  const check = (label, on) => {
    const l = el("label", "vd-check");
    const i = el("input");
    i.type = "checkbox";
    i.checked = on;
    l.append(i, el("span", null, label));
    return { l, i };
  };

  function phaseLabel(p) {
    if (!p) return "Starting";
    if (p.phase === "speech") return `Recording the narration (${p.done} of ${p.total})`;
    if (p.phase === "video") return `Making the video (${p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0}%)`;
    return PHASES[p.phase] ?? "Working";
  }

  function build() {
    overlay = el("div", "vd-overlay");
    overlay.hidden = true;
    const box = el("div", "vd-box pk-box dm-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Generate demo");
    box.tabIndex = -1;
    const head = el("div", "vd-head");
    head.append(el("h2", null, "Generate demo"), btn("Close", requestClose));
    const hint = el("p", "vd-hint", "Makes a step-by-step demo from the screenshots and what was said around them. Markdown is always made; PDF and a narrated video are optional.");
    const loadErr = el("div", "vd-err");
    loadErr.setAttribute("role", "alert");
    loadErr.hidden = true;

    // Form view
    const formView = el("div", "dm-form");
    const rangeSet = el("fieldset", "pk-set");
    rangeSet.append(el("legend", null, "Range"));
    const mkTime = (label) => {
      const l = el("label", "dm-time");
      const i = el("input");
      i.size = 9;
      i.setAttribute("inputmode", "numeric");
      l.append(el("span", null, label), i);
      return { l, i };
    };
    const from = mkTime("From (mm:ss)");
    const to = mkTime("To (mm:ss)");
    const thumb = (label) => {
      const f = el("figure", "dm-thumb");
      const img = el("img");
      img.alt = "";
      const cap = el("figcaption", "vd-hint");
      f.append(el("span", "dm-thumb-label", label), img, cap);
      return { f, img, cap };
    };
    const tFirst = thumb("Starts at");
    const tLast = thumb("Stops at");
    const fieldsRow = el("div", "dm-fields");
    fieldsRow.append(from.l, to.l, tFirst.f, tLast.f);

    const strip = el("div", "dm-strip");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "Range of the recording. Drag the two handles, or focus one and use the arrow keys (Shift for bigger steps).");
    const track = el("div", "dm-track");
    const sel = el("div", "dm-sel");
    strip.append(track, sel);
    const mkHandle = (which, label) => {
      const h = el("div", `dm-handle dm-handle-${which}`);
      h.tabIndex = 0;
      h.setAttribute("role", "slider");
      h.setAttribute("aria-label", label);
      h.setAttribute("aria-orientation", "horizontal");
      h.dataset.which = which;
      strip.append(h);
      return h;
    };
    const hStart = mkHandle("start", "Start of the demo");
    const hEnd = mkHandle("end", "End of the demo");
    const ends = el("div", "dm-ends vd-hint");
    const endL = el("span");
    const endR = el("span");
    ends.append(endL, endR);

    const live = el("div", "dm-live");
    live.setAttribute("role", "status");
    const rangeErr = el("div", "vd-err");
    rangeErr.setAttribute("role", "alert");
    rangeErr.hidden = true;
    const resetBtn = btn("First to last screenshot", () => setRange(R.defaultRange(plan)));
    const wholeBtn = btn("Whole recording", () => setRange(R.wholeRange(plan.durationMs)));
    const headStart = btn("Use the playhead as start", () => usePlayhead("start"));
    const headEnd = btn("Use the playhead as end", () => usePlayhead("end"));
    rangeSet.append(fieldsRow, strip, ends, live, rangeErr, row(resetBtn, wholeBtn), row(headStart, headEnd));

    const optSet = el("fieldset", "pk-set");
    optSet.append(el("legend", null, "What to make"));
    const md = check("Markdown (always made)", true);
    md.i.disabled = true;
    const pdf = check("PDF", false);
    const video = check("Video", false);
    const narrate = check("Narrate with text to speech", true);
    narrate.l.classList.add("dm-indent");
    const optNote = el("div", "vd-hint");
    optNote.setAttribute("role", "status");
    const steps = el("input");
    steps.type = "number";
    steps.min = "3";
    steps.max = "40";
    steps.step = "1";
    steps.setAttribute("aria-label", "Number of steps (3 to 40)");
    steps.className = "dm-steps";
    const stepsL = el("label", "vd-check");
    stepsL.append(el("span", null, "Number of steps (at most)"), steps);
    const title = el("input");
    title.type = "text";
    title.maxLength = 200;
    title.placeholder = "Optional, the recording's title is used otherwise";
    title.setAttribute("aria-label", "Demo title (optional)");
    title.className = "dm-title";
    const titleL = el("label", "vd-field");
    titleL.append(el("span", null, "Title"), title);
    const sumNote = el("div", "vd-hint");
    sumNote.hidden = true;
    optSet.append(md.l, pdf.l, video.l, narrate.l, optNote, stepsL, titleL, sumNote);

    const existSet = el("fieldset", "pk-set");
    existSet.append(el("legend", null, "Made before"));
    const existList = el("div", "dm-exist");
    existSet.append(existList, el("div", "vd-hint", "Making the demo again replaces these files."));

    const go = btn("Generate", () => start(), "vd-btn primary");
    formView.append(rangeSet, optSet, existSet, row(go));

    // Progress view
    const progView = el("div", "dm-prog");
    progView.hidden = true;
    const progLabel = el("div", "dm-prog-label");
    progLabel.setAttribute("role", "status");
    const bar = el("progress", "dm-bar");
    bar.max = 100;
    bar.setAttribute("aria-label", "Progress");
    const progMsg = el("div", "vd-hint");
    progView.append(progLabel, bar, progMsg, row(btn("Cancel", cancelJob)));

    // Result view
    const resView = el("div", "dm-res");
    resView.hidden = true;
    const resHead = el("div", "dm-res-head");
    resHead.setAttribute("role", "status");
    const resFiles = el("div", "dm-files");
    const resWarn = el("ul", "dm-warn");
    const resErr = el("div", "vd-err");
    resErr.setAttribute("role", "alert");
    resErr.hidden = true;
    resView.append(resHead, resFiles, resWarn, resErr, row(btn("Show folder", () => open("folder")), btn("Generate again", again, "vd-btn primary")));

    box.append(head, hint, loadErr, formView, progView, resView);
    overlay.append(box);
    document.body.append(overlay);

    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        requestClose();
      }
    });
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) requestClose();
    });

    // Range fields: apply on every valid edit, flag a bad one without moving anything.
    const onTime = () => {
      const a = R.parseTime(from.i.value);
      const b = R.parseTime(to.i.value);
      if (Number.isNaN(a) || Number.isNaN(b)) {
        rangeErr.textContent = "Write the times as mm:ss (or h:mm:ss), for example 05:30.";
        rangeErr.hidden = false;
        go.disabled = true;
        return;
      }
      setRange(R.clampRange({ startMs: a, endMs: b }, plan.durationMs), true);
    };
    from.i.addEventListener("input", onTime);
    to.i.addEventListener("input", onTime);
    // Leaving a field writes the clamped value back.
    from.i.addEventListener("change", () => setRange(form.range));
    to.i.addEventListener("change", () => setRange(form.range));

    // Handles: mouse drag (pointer capture), keys.
    let drag = null;
    const msAt = (e) => {
      const r = strip.getBoundingClientRect();
      return R.fromFrac(r.width > 0 ? (e.clientX - r.left) / r.width : 0, plan.durationMs);
    };
    strip.addEventListener("pointerdown", (e) => {
      if (job.state === "running") return;
      let which = e.target?.dataset?.which;
      const ms = msAt(e);
      if (!which) which = Math.abs(ms - form.range.startMs) <= Math.abs(ms - form.range.endMs) ? "start" : "end";
      e.preventDefault();
      strip.setPointerCapture(e.pointerId);
      drag = which;
      (which === "start" ? hStart : hEnd).focus();
      setRange(R.moveHandle(form.range, which, ms, plan.durationMs));
    });
    strip.addEventListener("pointermove", (e) => {
      if (drag) setRange(R.moveHandle(form.range, drag, msAt(e), plan.durationMs));
    });
    const end = () => {
      drag = null;
    };
    strip.addEventListener("pointerup", end);
    strip.addEventListener("pointercancel", end);
    for (const h of [hStart, hEnd]) {
      h.addEventListener("keydown", (e) => {
        const next = R.keyTarget(form.range, h.dataset.which, e.key, e.shiftKey, plan.durationMs);
        if (!next) return;
        e.preventDefault();
        e.stopPropagation();
        setRange(next);
      });
    }

    // Options
    const syncOpts = () => {
      form.pdf = pdf.i.checked;
      form.video = video.i.checked;
      form.narrate = narrate.i.checked;
      form.title = title.value;
      narrate.i.disabled = !video.i.checked || !plan.tts?.available;
      optNote.textContent = optionNote();
      refreshLive();
    };
    const onSteps = () => {
      const v = Number(steps.value);
      if (Number.isInteger(v) && v >= 3 && v <= 40) form.maxSteps = v;
      refreshLive();
    };
    for (const c of [pdf, video, narrate]) c.i.addEventListener("change", syncOpts);
    title.addEventListener("input", syncOpts);
    steps.addEventListener("input", onSteps);
    steps.addEventListener("change", () => {
      steps.value = String(form.maxSteps);
    });

    overlay.refs = { box, loadErr, formView, progView, resView, from, to, tFirst, tLast, strip, sel, hStart, hEnd, endL, endR, live, rangeErr, go, resetBtn, wholeBtn, headStart, headEnd, pdf, video, narrate, steps, title, optNote, sumNote, existSet, existList, progLabel, bar, progMsg, resHead, resFiles, resWarn, resErr, syncOpts };
  }

  function optionNote() {
    if (!plan) return "";
    const notes = [];
    if (!plan.video?.available) notes.push(plan.video?.hint || "The video cannot be made on this computer.");
    else if (form.video && !plan.tts?.available) notes.push(`${plan.tts?.hint || "Text to speech is not set up."} The video will be silent.`);
    else if (form.video && !form.narrate) notes.push("The video will be silent.");
    return notes.join(" ");
  }

  function setRange(range, fromField) {
    form.range = R.clampRange(range, plan.durationMs);
    paintRange(fromField === true);
  }

  function refreshLive() {
    if (!overlay || !plan || !form) return;
    const r = overlay.refs;
    const sum = R.summarize(plan.shots, form.range, form.maxSteps);
    r.live.textContent = sum.text;
    r.live.classList.toggle("dm-warn-line", sum.warn);
    r.go.disabled = sum.count === 0 || !r.rangeErr.hidden;
  }

  function paintRange(fromField) {
    const r = overlay.refs;
    const { startMs, endMs } = form.range;
    const d = plan.durationMs;
    r.rangeErr.hidden = true;
    if (!fromField) {
      r.from.i.value = R.formatTime(startMs);
      r.to.i.value = R.formatTime(endMs);
    }
    const a = R.toFrac(startMs, d) * 100;
    const b = R.toFrac(endMs, d) * 100;
    r.sel.style.left = `${a}%`;
    r.sel.style.width = `${b - a}%`;
    for (const [h, ms, pos] of [[r.hStart, startMs, a], [r.hEnd, endMs, b]]) {
      h.style.left = `${pos}%`;
      h.setAttribute("aria-valuemin", "0");
      h.setAttribute("aria-valuemax", String(d));
      h.setAttribute("aria-valuenow", String(ms));
      h.setAttribute("aria-valuetext", R.formatTime(ms));
    }
    r.hStart.setAttribute("aria-valuemax", String(endMs));
    r.hEnd.setAttribute("aria-valuemin", String(startMs));
    (r.ticks ?? []).forEach((t, i) => t.classList.toggle("in", plan.shots[i].timestampMs >= startMs && plan.shots[i].timestampMs <= endMs));
    const edges = R.edgeShots(plan.shots, form.range);
    for (const [t, s] of [[r.tFirst, edges.first], [r.tLast, edges.last]]) {
      const url = s ? S.data.shotUrls?.[s.index] : null;
      t.img.hidden = !url;
      if (url) {
        if (t.img.getAttribute("src") !== url) t.img.src = url;
        t.img.alt = `Screenshot at ${R.formatTime(s.timestampMs)}`;
        t.cap.textContent = R.formatTime(s.timestampMs);
      } else {
        t.img.removeAttribute("src");
        t.cap.textContent = "No screenshot in the range";
      }
    }
    refreshLive();
  }

  function playheadMs() {
    const audio = $("audio");
    if (S.data.audioUrl && audio && !audio.hidden && audio.currentTime > 0 && fns.audioMs) return fns.audioMs();
    const row = S.data.meta.transcript[S.activeIdx];
    return row && Number.isFinite(row.timestamp) ? row.timestamp : fns.audioMs?.() ?? 0;
  }

  function usePlayhead(which) {
    setRange(R.moveHandle(form.range, which, playheadMs(), plan.durationMs));
  }

  function showView(name) {
    const r = overlay.refs;
    r.formView.hidden = name !== "form";
    r.progView.hidden = name !== "progress";
    r.resView.hidden = name !== "result";
  }

  function fillForm() {
    const r = overlay.refs;
    const d = plan.defaults ?? {};
    if (!form) {
      form = { range: R.defaultRange(plan), pdf: Boolean(d.pdf), video: Boolean(d.video), narrate: d.narrate !== false, maxSteps: Number(d.maxSteps) || 20, title: "" };
    }
    form.range = R.clampRange(form.range, plan.durationMs);
    r.pdf.i.checked = form.pdf;
    const videoOk = Boolean(plan.video?.available);
    r.video.i.disabled = !videoOk;
    if (!videoOk) form.video = false;
    r.video.i.checked = form.video;
    const ttsOk = Boolean(plan.tts?.available);
    if (!ttsOk) form.narrate = false;
    r.narrate.i.checked = form.narrate;
    r.steps.value = String(form.maxSteps);
    r.title.value = form.title;
    r.sumNote.hidden = Boolean(plan.canSummarize);
    r.sumNote.textContent = "No summary model is set up, so each step uses a plain excerpt of what was said instead of a written summary.";
    r.existList.replaceChildren();
    const existing = Array.isArray(plan.existing) ? plan.existing : [];
    r.existSet.hidden = existing.length === 0;
    for (const f of existing) {
      const line = el("div", "dm-file");
      line.append(el("span", "dm-file-name", `${KIND_LABEL[f.kind] ?? f.kind}: ${f.name} (${Math.max(1, Math.round((f.bytes || 0) / 1024))} KB, ${new Date(f.mtimeMs).toLocaleString()})`), btn("Open", () => open(f.kind)));
      r.existList.append(line);
    }
    for (const t of r.ticks ?? []) t.remove();
    r.ticks = plan.shots.map((s) => {
      const t = el("div", "dm-tick");
      t.style.left = `${R.toFrac(s.timestampMs, plan.durationMs) * 100}%`;
      r.strip.insertBefore(t, r.hStart);
      return t;
    });
    r.endL.textContent = "00:00";
    r.endR.textContent = R.formatTime(plan.durationMs);
    r.syncOpts();
    paintRange(false);
  }

  function renderJob() {
    if (!overlay) return;
    const r = overlay.refs;
    if (job.state === "running") {
      showView("progress");
      const p = job.progress;
      r.progLabel.textContent = `${phaseLabel(p)}...`;
      const pct = p && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
      if (pct === null) r.bar.removeAttribute("value");
      else r.bar.value = pct;
      r.progMsg.textContent = p?.message ?? "";
      return;
    }
    if (job.state === "idle") {
      showView("form");
      return;
    }
    showView("result");
    r.resFiles.replaceChildren();
    r.resWarn.replaceChildren();
    r.resErr.hidden = true;
    if (job.state === "done") {
      const res = job.result ?? {};
      r.resHead.textContent = `Done: ${res.steps ?? 0} steps.`;
      for (const f of res.files ?? []) {
        const line = el("div", "dm-file");
        line.append(el("span", "dm-file-name", `${KIND_LABEL[f.kind] ?? f.kind}: ${f.name}`), btn("Open", () => open(f.kind)));
        r.resFiles.append(line);
      }
      for (const w of res.warnings ?? []) r.resWarn.append(el("li", null, String(w)));
    } else if (job.state === "canceled") {
      r.resHead.textContent = "Canceled. Nothing was changed.";
    } else {
      r.resHead.textContent = "The demo could not be made.";
      r.resErr.textContent = job.error || "That did not work. Try again.";
      r.resErr.hidden = false;
    }
  }

  function onProgress(p) {
    if (!p || typeof p !== "object") return;
    if (p.phase === "done") job = { state: p.result?.ok === false ? "error" : "done", progress: p, result: p.result ?? null, error: p.result?.error ?? p.message ?? "" };
    else if (p.phase === "error") job = { state: "error", progress: p, result: null, error: p.message || "" };
    else if (p.phase === "canceled") job = { state: "canceled", progress: p, result: null, error: "" };
    else job = { state: "running", progress: p, result: null, error: "" };
    renderJob();
  }

  async function start() {
    const r = overlay.refs;
    r.loadErr.hidden = true;
    const req = {
      range: { ...form.range },
      formats: { markdown: true, pdf: form.pdf, video: form.video },
      narrate: form.video && form.narrate && Boolean(plan.tts?.available),
      maxSteps: form.maxSteps,
    };
    if (form.title.trim()) req.title = form.title.trim();
    r.go.disabled = true;
    const res = await window.recorderViewer.demoGenerate(req).catch(() => null);
    if (!res?.ok) {
      r.loadErr.textContent = res?.error === "busy" ? "A demo is already being made." : res?.error || "That did not work. Try again.";
      r.loadErr.hidden = false;
      refreshLive();
      return;
    }
    job = { state: "running", progress: null, result: null, error: "" };
    renderJob();
  }

  async function cancelJob() {
    await window.recorderViewer.demoCancel().catch(() => null);
  }

  const open = (kind) => window.recorderViewer.demoOpen(kind).catch(() => null);

  async function again() {
    job = { state: "idle", progress: null, result: null, error: "" };
    await load();
  }

  function requestClose() {
    if (job.state === "running" && !window.confirm("The demo is still being made. Close this window and keep it running? Open Generate demo again to see how it is going.")) return;
    hide();
  }

  function hide() {
    if (!overlay) return;
    overlay.hidden = true;
    opener?.focus?.();
  }

  async function load() {
    const r = overlay.refs;
    r.loadErr.hidden = true;
    if (job.state !== "idle") {
      renderJob();
      return;
    }
    showView("form");
    const res = await window.recorderViewer.demoPlan().catch(() => null);
    if (!res?.ok) {
      r.loadErr.textContent = res?.error || "The recording could not be read.";
      r.loadErr.hidden = false;
      r.formView.hidden = true;
      return;
    }
    plan = res;
    fillForm();
  }

  async function openDialog() {
    opener = document.activeElement;
    if (!overlay) build();
    overlay.hidden = false;
    overlay.refs.box.focus();
    await load();
    if (job.state === "idle" && plan) overlay.refs.from.i.focus();
  }

  fns.initDemoDialog = () => {
    const meta = S.data.meta;
    const has = meta.kind !== "chat" && meta.state !== "recording" && meta.shots.length > 0 && typeof window.recorderViewer.demoPlan === "function";
    $("btn-demo").hidden = !has;
    if (!has) return;
    $("btn-demo").addEventListener("click", openDialog);
    // Progress is kept even while the dialog is closed.
    unsubscribe?.();
    unsubscribe = window.recorderViewer.onDemoProgress(onProgress);
  };
})();
