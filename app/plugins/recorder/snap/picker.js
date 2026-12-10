"use strict";

// Region picker page. Everything is built with textContent; the main process owns the grab and the crop, and this page
// only reports a rectangle in window DIP (plus the preset it was placed from, if any).
(function () {
  const api = window.snapPicker;
  const $ = (id) => document.getElementById(id);
  const DRAG_PX = 4;

  let init = null;
  let scale = 1; // image pixels per window DIP
  let preset = 0; // index into init.presets
  let sel = null; // { x, y, width, height, preset? }
  let drag = null;

  // The picture is shown whole, never stretched: its frame is the largest rectangle of its aspect that fits the
  // window, centred. Whatever the window size turns out to be (a compositor may not honour the display's size),
  // a selection can never leave the picture. Positions inside it are reported relative to the frame.
  let frame = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const vw = () => frame.width;
  const vh = () => frame.height;
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

  function layout() {
    if (!init) return;
    const ratio = Math.min(window.innerWidth / init.imageSize.width, window.innerHeight / init.imageSize.height);
    const width = init.imageSize.width * ratio;
    const height = init.imageSize.height * ratio;
    frame = { left: (window.innerWidth - width) / 2, top: (window.innerHeight - height) / 2, width, height };
    Object.assign($("shot").style, { left: `${frame.left}px`, top: `${frame.top}px`, width: `${width}px`, height: `${height}px` });
    scale = init.imageSize.width / width;
  }

  function render() {
    const box = $("sel");
    box.hidden = !sel;
    $("dim").hidden = Boolean(sel); // the selection's own shadow dims the rest
    $("btn-ok").disabled = !sel;
    if (!sel) return;
    Object.assign(box.style, { left: `${frame.left + sel.x}px`, top: `${frame.top + sel.y}px`, width: `${sel.width}px`, height: `${sel.height}px` });
    $("dims").textContent = `${Math.round(sel.width * scale)} x ${Math.round(sel.height * scale)}`;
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

  // A preset-size rectangle centred on (cx, cy), slid back inside the screen.
  function place(cx, cy) {
    const p = init.presets[preset];
    if (!p) return;
    const width = Math.min(p.width / scale, vw());
    const height = Math.min(p.height / scale, vh());
    const fits = width === p.width / scale && height === p.height / scale;
    sel = { x: clamp(cx - width / 2, 0, vw() - width), y: clamp(cy - height / 2, 0, vh() - height), width, height, ...(fits ? { preset: { width: p.width, height: p.height } } : {}) };
    render();
  }

  function choosePreset(i) {
    if (!init.presets[i]) return;
    preset = i;
    renderPresets();
    if (sel) place(sel.x + sel.width / 2, sel.y + sel.height / 2);
  }

  function confirm() {
    if (sel) api.done({ ...sel, viewport: { width: vw(), height: vh() } });
  }
  const cancel = () => api.done(null);

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest?.("#bar")) return;
    drag = { x: clamp(e.clientX - frame.left, 0, vw()), y: clamp(e.clientY - frame.top, 0, vh()), moved: false };
  });
  document.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const px = clamp(e.clientX - frame.left, 0, vw());
    const py = clamp(e.clientY - frame.top, 0, vh());
    if (!drag.moved && Math.hypot(px - drag.x, py - drag.y) < DRAG_PX) return;
    drag.moved = true;
    const x = Math.min(drag.x, px);
    const y = Math.min(drag.y, py);
    sel = { x, y, width: Math.max(drag.x, px) - x, height: Math.max(drag.y, py) - y };
    render();
  });
  document.addEventListener("mouseup", (e) => {
    if (!drag) return;
    if (!drag.moved) place(clamp(e.clientX - frame.left, 0, vw()), clamp(e.clientY - frame.top, 0, vh()));
    else if (sel && (sel.width < DRAG_PX || sel.height < DRAG_PX)) {
      sel = null;
      render();
    }
    drag = null;
  });
  document.addEventListener("dblclick", (e) => {
    if (!e.target.closest?.("#bar")) confirm();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") cancel();
    else if (e.key === "Enter" && !e.target.closest?.("button")) confirm();
    else if (/^[1-9]$/.test(e.key)) choosePreset(Number(e.key) - 1);
    else if (e.key === "f" || e.key === "F") selectFull();
    else if ((e.key === "t" || e.key === "T") && init?.teams) selectTeams();
  });

  function selectFull() {
    sel = { x: 0, y: 0, width: vw(), height: vh() };
    render();
  }
  function selectTeams() {
    const t = init.teams;
    if (!t) return;
    const kx = vw() / init.displaySize.width;
    const ky = vh() / init.displaySize.height;
    const x = clamp(t.x * kx, 0, vw());
    const y = clamp(t.y * ky, 0, vh());
    sel = { x, y, width: clamp((t.x + t.width) * kx, 0, vw()) - x, height: clamp((t.y + t.height) * ky, 0, vh()) - y };
    render();
  }

  $("btn-full").addEventListener("click", selectFull);
  $("btn-teams").addEventListener("click", selectTeams);
  $("btn-ok").addEventListener("click", confirm);
  $("btn-cancel").addEventListener("click", cancel);

  window.addEventListener("resize", () => {
    layout();
    sel = null; // a resize invalidates the rectangle
    render();
  });

  api.init().then((data) => {
    if (!data) return;
    init = data;
    layout();
    $("shot").src = data.image;
    $("btn-teams").hidden = !data.teams;
    renderPresets();
    render();
  });
})();
