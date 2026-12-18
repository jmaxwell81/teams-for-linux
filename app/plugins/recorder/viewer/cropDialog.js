"use strict";

// "Crop screenshots": the dialog that crops some or all of the open recording's screenshots to one rectangle (kept as fractions of
// the image, so it fits images of different sizes), and restores the originals. Built with textContent only (the page's CSP allows
// no inline script). The page sends a scope, image names the main process listed and the rectangle; the main process checks them
// again (viewerCrop.js). Selected screenshots are the ticks on the transcript rows (S.cropSel, file names).
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  const G = window.CropGeometry;
  let overlay = null;
  let opener = null;
  let info = null;
  let rect = { ...G.PRESETS.center };
  let previewIdx = 0;

  /** "05:30" or "1:05:30" as milliseconds; "" is no limit (null); anything else is NaN. */
  function parseTime(value) {
    const v = String(value).trim();
    if (!v) return null;
    const m = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]?\d)$/.exec(v);
    return m ? ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 : Number.NaN;
  }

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
  const numField = (label) => {
    const l = el("label", "cr-num");
    const i = el("input");
    i.type = "number";
    i.min = "0";
    i.max = "100";
    i.step = "0.5";
    l.append(el("span", null, label), i);
    return { l, i };
  };
  const pct = (v) => Math.round(v * 1000) / 10;

  /** Mirror of the scope choice in viewerCrop.js (the main process decides again). */
  function scopeRequest(r) {
    const req = { scope: r.scope.value, rect: { ...rect } };
    if (req.scope === "selected") req.files = [...S.cropSel];
    if (req.scope === "time") {
      req.fromMs = parseTime(r.from.value);
      req.toMs = parseTime(r.to.value);
    }
    return req;
  }
  function scopeImages(r) {
    const req = scopeRequest(r);
    if (Number.isNaN(req.fromMs) || Number.isNaN(req.toMs)) return null;
    return info.images.filter((i) => {
      if (req.scope === "timed" || req.scope === "manual") return i.kind === req.scope;
      if (req.scope === "selected") return S.cropSel.has(i.file);
      if (req.scope === "time") return (req.fromMs === null || i.ms >= req.fromMs) && (req.toMs === null || i.ms <= req.toMs);
      return true;
    });
  }

  function build() {
    overlay = el("div", "vd-overlay");
    overlay.hidden = true;
    const box = el("div", "vd-box pk-box cr-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "Crop screenshots");
    box.tabIndex = -1;
    const head = el("div", "vd-head");
    head.append(el("h2", null, "Crop screenshots"), btn("Close", hide));
    const hint = el("p", "vd-hint", "Crops the chosen screenshots to one rectangle. The untouched original of each image is kept in the recording's originals folder, so you can restore it.");

    // Scope
    const scopeSet = el("fieldset", "pk-set");
    scopeSet.append(el("legend", null, "Which screenshots"));
    const scope = el("select");
    scope.setAttribute("aria-label", "Which screenshots to crop");
    for (const [v, t] of [["all", "All screenshots"], ["timed", "Timed screenshots only"], ["manual", "Manual screenshots only"], ["selected", "Selected screenshots"], ["time", "Between times"]]) {
      const o = el("option", null, t);
      o.value = v;
      scope.append(o);
    }
    const from = el("input");
    from.placeholder = "00:00";
    from.size = 8;
    from.setAttribute("aria-label", "From (mm:ss, empty for the start)");
    const to = el("input");
    to.placeholder = "end";
    to.size = 8;
    to.setAttribute("aria-label", "To (mm:ss, empty for the end)");
    const timeRow = row(el("span", "vd-hint", "From"), from, el("span", "vd-hint", "to"), to);
    const selRow = row(
      btn("Select all", () => setSel(true)),
      btn("Select none", () => setSel(false)),
      el("span", "vd-hint", "Tick screenshots in the transcript list, or use these."),
    );
    const count = el("div", "vd-hint");
    count.setAttribute("role", "status");
    scopeSet.append(scope, timeRow, selRow, count);

    // Picker
    const pickSet = el("fieldset", "pk-set");
    pickSet.append(el("legend", null, "Crop area"));
    const stage = el("div", "cr-stage");
    const img = el("img", "cr-img");
    img.alt = "Preview of the screenshot to crop";
    img.draggable = false;
    const box2 = el("div", "cr-rect");
    box2.tabIndex = 0;
    box2.setAttribute("role", "group");
    box2.setAttribute("aria-label", "Crop rectangle. Arrow keys move it, Shift with arrow keys resizes it.");
    for (const h of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
      const d = el("div", `cr-h cr-h-${h}`);
      d.dataset.h = h;
      box2.append(d);
    }
    stage.append(img, box2);
    const prev = btn("Previous", () => step(-1));
    const next = btn("Next", () => step(1));
    const which = el("span", "vd-hint");
    which.setAttribute("aria-live", "polite");
    const nav = row(prev, which, next);
    const fx = numField("X %");
    const fy = numField("Y %");
    const fw = numField("Width %");
    const fh = numField("Height %");
    const fields = { x: fx, y: fy, w: fw, h: fh };
    const nums = row(fx.l, fy.l, fw.l, fh.l);
    const presets = row(...[["Full", "full"], ["Top half", "top"], ["Bottom half", "bottom"], ["Left half", "left"], ["Right half", "right"], ["Center 80%", "center"]].map(([t, k]) => btn(t, () => setRect({ ...G.PRESETS[k] }))));
    const readout = el("div", "vd-hint");
    readout.setAttribute("role", "status");
    pickSet.append(stage, nav, nums, presets, readout);

    const status = el("div", "vd-hint");
    status.setAttribute("role", "status");
    const err = el("div", "vd-err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    const apply = btn("Crop", () => run("crop"), "vd-btn primary");
    const restore = btn("Restore originals (this selection)", () => run("restore"));
    const restoreAll = btn("Restore all originals", () => run("restore-all"));
    box.append(head, hint, scopeSet, pickSet, row(apply, restore, restoreAll), status, err);
    overlay.append(box);
    document.body.append(overlay);

    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        hide();
      }
    });
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) hide();
    });
    scope.addEventListener("change", refresh);
    from.addEventListener("input", refresh);
    to.addEventListener("input", refresh);
    img.addEventListener("load", paint);
    for (const k of Object.keys(fields)) fields[k].i.addEventListener("input", () => setRect(G.setField(rect, k, fields[k].i.value / 100), true));

    // Drag the rectangle (body moves, a handle resizes), pointer capture keeps the drag when the mouse leaves it.
    let drag = null;
    box2.addEventListener("pointerdown", (e) => {
      const bounds = img.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      e.preventDefault();
      box2.setPointerCapture(e.pointerId);
      box2.focus();
      drag = { h: e.target.dataset?.h ?? "", x: e.clientX, y: e.clientY, start: { ...rect }, w: bounds.width, hgt: bounds.height };
    });
    box2.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = (e.clientX - drag.x) / drag.w;
      const dy = (e.clientY - drag.y) / drag.hgt;
      setRect(drag.h ? G.resizeRect(drag.start, drag.h, dx, dy) : G.moveRect(drag.start, dx, dy));
    });
    const end = () => {
      drag = null;
    };
    box2.addEventListener("pointerup", end);
    box2.addEventListener("pointercancel", end);
    box2.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      const unit = e.altKey ? 0.001 : 0.01;
      setRect(e.shiftKey ? G.setField(G.setField(rect, "w", rect.w + d[0] * unit), "h", rect.h + d[1] * unit) : G.moveRect(rect, d[0] * unit, d[1] * unit));
    });

    overlay.refs = { scope, from, to, timeRow, selRow, count, img, box2, which, prev, next, fields, readout, status, err, apply, restore, restoreAll };
  }

  function setSel(on) {
    S.cropSel = on ? new Set(info.images.map((i) => i.file)) : new Set();
    fns.syncShotPicks?.();
    refresh();
  }

  function setRect(r, fromField) {
    rect = r;
    paint(fromField);
  }

  function paint(fromField) {
    if (!overlay || overlay.hidden) return;
    const { box2, fields, readout, img } = overlay.refs;
    box2.style.left = `${rect.x * 100}%`;
    box2.style.top = `${rect.y * 100}%`;
    box2.style.width = `${rect.w * 100}%`;
    box2.style.height = `${rect.h * 100}%`;
    if (fromField !== true) for (const k of Object.keys(fields)) fields[k].i.value = String(pct(rect[k]));
    if (img.naturalWidth > 0) {
      const size = G.resultSize(rect, img.naturalWidth, img.naturalHeight);
      readout.textContent = `The result will be ${size.width} x ${size.height} px on this image (now ${img.naturalWidth} x ${img.naturalHeight} px). Images of other sizes are cropped to the same part.`;
    } else readout.textContent = "";
  }

  function step(d) {
    const list = scopeImages(overlay.refs) ?? [];
    if (list.length === 0) return;
    previewIdx = (previewIdx + d + list.length) % list.length;
    showPreview(list);
  }

  function showPreview(list) {
    const { img, which, prev, next } = overlay.refs;
    prev.disabled = next.disabled = list.length < 2;
    if (list.length === 0) {
      img.removeAttribute("src");
      img.hidden = true;
      which.textContent = "No screenshots to show";
      return;
    }
    previewIdx = Math.min(previewIdx, list.length - 1);
    const i = list[previewIdx];
    which.textContent = `${previewIdx + 1} of ${list.length} (${i.elapsed || "0:00"}${i.original ? ", cropped before" : ""})`;
    img.hidden = false;
    if (img.getAttribute("src") !== i.url) img.src = i.url;
    else paint();
  }

  /** Redraw what depends on the scope: the count, the preview, which buttons are on. */
  function refresh() {
    const r = overlay.refs;
    r.timeRow.hidden = r.scope.value !== "time";
    r.selRow.hidden = r.scope.value !== "selected";
    const list = scopeImages(r);
    r.err.hidden = true;
    if (list === null) {
      r.count.textContent = "Write the times as mm:ss, for example 05:30.";
      r.apply.disabled = true;
      return;
    }
    r.count.textContent = `${list.length} of ${info.images.length} screenshots in this selection.`;
    r.apply.disabled = list.length === 0;
    r.restore.disabled = !list.some((i) => i.original);
    r.restoreAll.hidden = !info.hasOriginals;
    r.restore.hidden = !info.hasOriginals;
    previewIdx = 0;
    showPreview(list);
  }

  async function run(kind) {
    const r = overlay.refs;
    r.err.hidden = true;
    r.status.textContent = "";
    const req = scopeRequest(r);
    if (kind === "restore-all") req.scope = "all";
    if (kind === "crop" && !window.confirm(`Crop ${scopeImages(r)?.length ?? 0} screenshots? The originals are kept so you can restore them.`)) return;
    for (const b of [r.apply, r.restore, r.restoreAll]) b.disabled = true;
    try {
      const res = kind === "crop" ? await window.recorderViewer.cropApply(req) : await window.recorderViewer.cropRestore(req);
      if (!res?.ok) {
        r.err.textContent = res?.error || "That did not work. Try again.";
        r.err.hidden = false;
        return;
      }
      r.status.textContent = kind === "crop" ? `Cropped ${res.cropped}, skipped ${res.skipped}, failed ${res.failed}.` : `Restored ${res.restored}, no backup for ${res.skipped}, failed ${res.failed}.`;
      if (kind === "crop" && res.cropped > 0) r.status.textContent += " Text read from those screenshots was cleared; use Read text from screenshots to read it again.";
      await fns.reloadTranscript(false);
      info = await window.recorderViewer.cropInfo().catch(() => null);
      if (info?.ok) refresh();
      if (S.data?.meta?.shots?.length) fns.showShot(Math.max(0, S.shotIdx));
    } catch {
      r.err.textContent = "That did not work. Try again.";
      r.err.hidden = false;
    } finally {
      if (info?.ok) refresh();
    }
  }

  function hide() {
    if (!overlay) return;
    overlay.hidden = true;
    opener?.focus?.();
  }

  async function open() {
    opener = document.activeElement;
    if (!overlay) build();
    const r = overlay.refs;
    r.err.hidden = true;
    r.status.textContent = "";
    overlay.hidden = false;
    info = await window.recorderViewer.cropInfo().catch(() => null);
    if (!info?.ok) {
      r.err.textContent = info?.error || "The recording could not be read.";
      r.err.hidden = false;
      r.apply.disabled = true;
      return;
    }
    if (S.cropSel.size > 0) r.scope.value = "selected";
    refresh();
    r.box2.focus();
  }

  fns.initCropDialog = () => {
    const has = S.data.meta.kind !== "chat" && S.data.meta.state !== "recording" && S.data.meta.transcript.some((e) => e.source === "shot");
    $("btn-crop").hidden = !has;
    if (has) $("btn-crop").addEventListener("click", open);
  };
})();
