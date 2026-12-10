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

  const vw = () => window.innerWidth;
  const vh = () => window.innerHeight;
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

  function render() {
    const box = $("sel");
    box.hidden = !sel;
    $("dim").hidden = Boolean(sel); // the selection's own shadow dims the rest
    $("btn-ok").disabled = !sel;
    if (!sel) return;
    Object.assign(box.style, { left: `${sel.x}px`, top: `${sel.y}px`, width: `${sel.width}px`, height: `${sel.height}px` });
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
    drag = { x: e.clientX, y: e.clientY, moved: false };
  });
  document.addEventListener("mousemove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_PX) return;
    drag.moved = true;
    const x = clamp(Math.min(drag.x, e.clientX), 0, vw());
    const y = clamp(Math.min(drag.y, e.clientY), 0, vh());
    sel = { x, y, width: clamp(Math.max(drag.x, e.clientX), 0, vw()) - x, height: clamp(Math.max(drag.y, e.clientY), 0, vh()) - y };
    render();
  });
  document.addEventListener("mouseup", (e) => {
    if (!drag) return;
    if (!drag.moved) place(e.clientX, e.clientY);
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
    const x = clamp(t.x, 0, vw());
    const y = clamp(t.y, 0, vh());
    sel = { x, y, width: clamp(t.x + t.width, 0, vw()) - x, height: clamp(t.y + t.height, 0, vh()) - y };
    render();
  }

  $("btn-full").addEventListener("click", selectFull);
  $("btn-teams").addEventListener("click", selectTeams);
  $("btn-ok").addEventListener("click", confirm);
  $("btn-cancel").addEventListener("click", cancel);

  window.addEventListener("resize", () => {
    if (!init) return;
    scale = init.imageSize.width / vw();
    render();
  });

  api.init().then((data) => {
    if (!data) return;
    init = data;
    scale = data.imageSize.width / vw();
    $("shot").src = data.image;
    $("btn-teams").hidden = !data.teams;
    renderPresets();
    render();
  });
})();
