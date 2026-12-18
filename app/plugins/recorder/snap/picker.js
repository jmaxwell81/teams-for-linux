"use strict";

// Region picker page. Everything is built with textContent; the main process owns the grab and the crop, and this page
// only reports a rectangle (window DIP inside the picture's frame). The selection is kept in pixels of the NATIVE grab,
// so the magnifier, the label and the crop all agree on the same pixel whatever size the picture is shown at.
(function () {
  const api = window.snapPicker;
  const M = window.loupeMath;
  const $ = (id) => document.getElementById(id);
  const DRAG_PX = 4;
  const LOUPE_SIZE = 220;
  const BORDER = 4; // loupe box border, both sides
  const LABEL_H = 24;

  let init = null;
  let imageSize = { width: 1, height: 1 };
  let preset = 0; // index into init.presets
  let sel = null; // pixel rect { x, y, width, height }
  let corner = null; // { anchor, cur } while the selection came from a drag: the corner the keys move
  let drag = null;
  let hover = null; // the pixel under the pointer, or the one the keys moved
  let pointer = null; // last pointer position, window px
  let zoom = M.DEFAULT_ZOOM;
  let loupeOn = true;
  const img = $("src"); // the native-resolution picture: the loupe and the preview both draw from it
  const view = $("shot");
  const loupe = $("loupe");

  // The picture is shown whole, never stretched: its frame is the largest rectangle of its aspect that fits the window,
  // centred. Whatever size the window turns out to be (the picker may sit on a monitor other than the picture's), a
  // selection can never leave the picture.
  let frame = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const win = () => ({ width: window.innerWidth, height: window.innerHeight });
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

  function layout() {
    if (!init) return;
    frame = M.fitFrame(win(), imageSize);
    Object.assign(view.style, { left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.width}px`, height: `${frame.height}px` });
    drawPreview();
  }

  // The preview is drawn once per layout into a canvas of the frame's size in device pixels with the high-quality
  // resampler, so a 4K grab shown smaller stays crisp instead of getting the browser's fast bilinear shrink.
  function drawPreview() {
    if (!img.complete || !img.naturalWidth) return;
    const dpr = window.devicePixelRatio || 1;
    view.width = Math.max(1, Math.round(frame.width * dpr));
    view.height = Math.max(1, Math.round(frame.height * dpr));
    const ctx = view.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, view.width, view.height);
  }

  function render() {
    const box = $("sel");
    box.hidden = !sel;
    $("dim").hidden = Boolean(sel); // the selection's own shadow dims the rest
    $("btn-ok").disabled = !sel;
    if (sel) {
      const s = M.pixelRectToSelection(sel, frame, imageSize);
      Object.assign(box.style, { left: `${frame.left + s.x}px`, top: `${frame.top + s.y}px`, width: `${s.width}px`, height: `${s.height}px` });
      $("dims").textContent = `${sel.width} x ${sel.height}`;
    }
    renderLoupe();
  }

  function renderLoupe() {
    const box = $("loupe-box");
    const show = loupeOn && init && hover && pointer;
    box.hidden = !show;
    if (!show) return;
    const view = M.loupeView(hover, LOUPE_SIZE, zoom, imageSize);
    loupe.width = view.canvas;
    loupe.height = view.canvas;
    const ctx = loupe.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, view.canvas, view.canvas);
    if (view.src.width > 0 && view.src.height > 0) ctx.drawImage(img, view.src.x, view.src.y, view.src.width, view.src.height, view.dst.x, view.dst.y, view.dst.width, view.dst.height);
    const c = view.centre;
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.strokeRect(c.x + 0.5, c.y + 0.5, c.size - 1, c.size - 1);
    ctx.strokeStyle = "rgba(0,0,0,0.9)";
    ctx.strokeRect(c.x - 0.5, c.y - 0.5, c.size + 1, c.size + 1);
    const mid = c.x + Math.floor(c.size / 2) + 0.5;
    ctx.strokeStyle = "rgba(255,70,70,0.85)";
    ctx.beginPath();
    ctx.moveTo(mid, 0);
    ctx.lineTo(mid, c.y - 1);
    ctx.moveTo(mid, c.y + c.size + 1);
    ctx.lineTo(mid, view.canvas);
    ctx.moveTo(0, mid);
    ctx.lineTo(c.x - 1, mid);
    ctx.moveTo(c.x + c.size + 1, mid);
    ctx.lineTo(view.canvas, mid);
    ctx.stroke();
    $("loupe-label").textContent = `x ${hover.x}, y ${hover.y}${sel ? `  |  ${sel.width} x ${sel.height}` : ""}  |  ${zoom}x`;
    const size = box.getBoundingClientRect(); // the label can be wider than the picture
    const at = M.loupePlacement(pointer, { width: size.width || view.canvas + BORDER, height: size.height || view.canvas + BORDER + LABEL_H }, win());
    Object.assign(box.style, { left: `${at.x}px`, top: `${at.y}px` });
  }

  function renderZoom() {
    $("zoom-label").textContent = `${zoom}x`;
    $("btn-loupe").setAttribute("aria-pressed", String(loupeOn));
    renderLoupe();
  }

  function renderPresets() {
    const holder = $("presets");
    holder.replaceChildren(
      ...init.presets.map((p, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = `${i + 1}: ${p.label}`;
        b.setAttribute("aria-pressed", String(i === preset));
        b.addEventListener("click", () => choosePreset(i));
        return b;
      }),
    );
  }

  const pixelOf = (e) => M.pixelAt({ x: e.clientX, y: e.clientY }, frame, imageSize);

  // A preset-size rectangle (image pixels) centred on a pixel, slid back inside the picture.
  function place(pixel) {
    const p = init.presets[preset];
    if (!p) return;
    sel = M.centredRect(pixel, p.width, p.height, imageSize);
    corner = null;
    render();
  }

  // The monitor switcher (two or more monitors). The main process hides this window, grabs the chosen monitor and answers
  // with the new picture; on an error the old picture stays. A new picture clears the selection, except that switching back
  // to the monitor the picker opened on restores the saved region being edited.
  let switching = false;
  let home = null; // { index, initial } of the monitor the picker opened on
  const hintText = $("hint").textContent;

  function renderMonitors() {
    const list = init.monitors ?? [];
    const holder = $("monitors");
    holder.hidden = list.length < 2;
    holder.replaceChildren(
      ...list.map((m) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = m.label;
        b.title = `Capture monitor ${m.index} (Alt+${m.index})`;
        b.setAttribute("aria-pressed", String(m.current));
        b.addEventListener("click", () => switchMonitor(m.index));
        return b;
      }),
    );
  }

  const currentMonitor = () => (init.monitors ?? []).find((m) => m.current)?.index ?? 0;

  async function switchMonitor(index) {
    const list = init.monitors ?? [];
    if (switching || list.length < 2 || index === currentMonitor() || !list.some((m) => m.index === index)) return;
    switching = true;
    $("bar").classList.add("busy");
    $("hint").textContent = `Capturing monitor ${index}...`;
    let answer;
    try {
      answer = await api.switchMonitor(index);
    } catch {
      answer = null;
    }
    switching = false;
    $("bar").classList.remove("busy");
    if (!answer?.ok) {
      $("hint").textContent = `Could not capture monitor ${index}: ${answer?.error || "no answer"}`;
      return;
    }
    $("hint").textContent = hintText;
    init = { ...init, ...answer, ok: undefined };
    imageSize = init.imageSize;
    sel = home && home.index === index ? home.initial : null;
    corner = null;
    drag = null;
    hover = null;
    layout();
    img.addEventListener("load", () => { drawPreview(); renderLoupe(); }, { once: true });
    img.src = init.image;
    $("btn-teams").hidden = !init.teams;
    renderMonitors();
    render();
  }

  function cycleMonitor(step) {
    const list = init.monitors ?? [];
    if (list.length < 2) return;
    const at = list.findIndex((m) => m.current);
    switchMonitor(list[(at + step + list.length) % list.length].index);
  }

  function choosePreset(i) {
    if (!init.presets[i]) return;
    preset = i;
    renderPresets();
    if (sel) place({ x: sel.x + Math.floor(sel.width / 2), y: sel.y + Math.floor(sel.height / 2) });
  }

  function confirm() {
    if (sel) api.done(M.pixelRectToSelection(sel, frame, imageSize));
  }
  const cancel = () => api.done(null);

  function pointTo(e) {
    pointer = { x: e.clientX, y: e.clientY };
    hover = e.target.closest?.("#bar") ? null : pixelOf(e);
  }

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest?.("#bar")) return;
    pointTo(e);
    drag = { anchor: pixelOf(e), x: e.clientX, y: e.clientY, moved: false };
  });
  document.addEventListener("mousemove", (e) => {
    pointTo(e);
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_PX) return renderLoupe();
      drag.moved = true;
      const cur = pixelOf(e);
      corner = { anchor: drag.anchor, cur };
      sel = M.rectFromCorners(drag.anchor, cur);
      return render();
    }
    renderLoupe();
  });
  document.addEventListener("mouseup", (e) => {
    if (!drag) return;
    if (!drag.moved) place(pixelOf(e));
    drag = null;
  });
  document.addEventListener("mouseleave", () => {
    hover = null;
    renderLoupe();
  });
  document.addEventListener("dblclick", (e) => {
    if (!e.target.closest?.("#bar")) confirm();
  });
  document.addEventListener(
    "wheel",
    (e) => {
      if (e.target.closest?.("#bar") || e.deltaY === 0) return;
      e.preventDefault();
      setZoom(M.stepZoom(zoom, e.deltaY < 0 ? 1 : -1));
    },
    { passive: false },
  );

  function setZoom(z) {
    zoom = z;
    renderZoom();
  }

  // Arrow keys: move the corner being adjusted by one image pixel (ten with Shift). With a dragged selection that is the
  // corner the pointer last held; a preset or full-screen selection slides whole; with none, the magnifier's pixel moves.
  function nudge(dx, dy) {
    if (corner) {
      corner = { anchor: corner.anchor, cur: M.nudgePixel(corner.cur, dx, dy, imageSize) };
      sel = M.rectFromCorners(corner.anchor, corner.cur);
      hover = corner.cur;
    } else if (sel) {
      sel = M.shiftRect(sel, dx, dy, imageSize);
      hover = { x: sel.x, y: sel.y };
    } else {
      hover = M.nudgePixel(hover ?? { x: Math.floor(imageSize.width / 2), y: Math.floor(imageSize.height / 2) }, dx, dy, imageSize);
    }
    const p = M.pixelCentre(hover, frame, imageSize);
    pointer = { x: p.x, y: p.y };
    render();
  }

  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  document.addEventListener("keydown", (e) => {
    if (!init) return;
    if (e.key === "Escape") return cancel();
    if (e.key === "Enter" && !e.target.closest?.("button")) return confirm();
    if (Object.hasOwn(ARROWS, e.key)) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      return nudge(ARROWS[e.key][0] * step, ARROWS[e.key][1] * step);
    }
    if (switching) return e.preventDefault();
    // Monitors: Alt+1..9 (plain digits are the presets; with no presets they switch monitor too), Tab and Shift+Tab cycle.
    const digit = /^Digit([1-9])$/.exec(e.code ?? "");
    if (digit && !e.ctrlKey && !e.metaKey && (e.altKey || init.presets.length === 0) && (init.monitors ?? []).length > 1) {
      e.preventDefault();
      return switchMonitor(Number(digit[1]));
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey && (init.monitors ?? []).length > 1) {
      e.preventDefault();
      return cycleMonitor(e.shiftKey ? -1 : 1);
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "[" || e.key === "-" || e.key === "_") setZoom(M.stepZoom(zoom, -1));
    else if (e.key === "]" || e.key === "+" || e.key === "=") setZoom(M.stepZoom(zoom, 1));
    else if (e.key === "l" || e.key === "L") toggleLoupe();
    else if (/^[1-9]$/.test(e.key)) choosePreset(Number(e.key) - 1);
    else if (e.key === "f" || e.key === "F") selectFull();
    else if ((e.key === "t" || e.key === "T") && init.teams) selectTeams();
  });

  function toggleLoupe() {
    loupeOn = !loupeOn;
    renderZoom();
  }
  function selectFull() {
    sel = { x: 0, y: 0, width: imageSize.width, height: imageSize.height };
    corner = null;
    render();
  }
  // The Teams window is given in DIP of the captured display; the picture is that display's grab.
  function selectTeams() {
    const t = init.teams;
    if (!t) return;
    const kx = imageSize.width / init.displaySize.width;
    const ky = imageSize.height / init.displaySize.height;
    const x0 = clamp(Math.round(t.x * kx), 0, imageSize.width - 1);
    const y0 = clamp(Math.round(t.y * ky), 0, imageSize.height - 1);
    const x1 = clamp(Math.round((t.x + t.width) * kx), x0 + 1, imageSize.width);
    const y1 = clamp(Math.round((t.y + t.height) * ky), y0 + 1, imageSize.height);
    sel = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    corner = null;
    render();
  }

  $("btn-full").addEventListener("click", selectFull);
  $("btn-teams").addEventListener("click", selectTeams);
  $("btn-ok").addEventListener("click", confirm);
  $("btn-cancel").addEventListener("click", cancel);
  $("btn-loupe").addEventListener("click", toggleLoupe);
  $("btn-zoom-in").addEventListener("click", () => setZoom(M.stepZoom(zoom, 1)));
  $("btn-zoom-out").addEventListener("click", () => setZoom(M.stepZoom(zoom, -1)));

  window.addEventListener("resize", () => {
    layout();
    sel = null; // a resize invalidates the rectangle
    corner = null;
    render();
  });

  api.init().then((data) => {
    if (!data) return;
    init = data;
    imageSize = data.imageSize;
    layout();
    img.addEventListener("load", () => { drawPreview(); renderLoupe(); }, { once: true });
    img.src = data.image;
    $("btn-teams").hidden = !data.teams;
    // Editing a saved region: it starts selected (confirm keeps it, the arrow keys slide it, a new drag replaces it).
    if (data.initial) sel = data.initial;
    home = { index: (data.monitors ?? []).find((m) => m.current)?.index ?? 0, initial: data.initial };
    renderMonitors();
    renderPresets();
    renderZoom();
    render();
  });
})();
