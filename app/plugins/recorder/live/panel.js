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

  function row(r) {
    const e = el("div", `row ${r.source}`);
    const head = el("div", "row-head");
    head.append(el("span", "author", r.source === "shot" ? "\u{1F4F7} Screenshot" : r.author || "Unknown"), el("span", "time", r.elapsed));
    if (r.source === "chat") head.append(el("span", "tag", r.sentAt ? `chat ${new Date(r.sentAt).toTimeString().slice(0, 5)}` : "chat"));
    else if (r.source === "asr") head.append(el("span", "tag", "speech-to-text"));
    if (r.replyTo) e.append(el("div", "reply", `↪ ${r.replyTo}`));
    e.append(head, el("div", "text", r.text));
    if (r.attachments?.length) e.append(el("div", "files", `📎 ${r.attachments.join(", ")}`));
    return e;
  }

  function renderRows(rows) {
    const box = $("rows");
    // Cheap change test: the count and the newest row (captions grow in place).
    const last = rows.at(-1);
    const key = `${rows.length}|${last?.author}|${rows.reduce((n, r) => n + r.text.length, 0)}`;
    if (key === lastKey) return;
    lastKey = key;
    if (rows.length === 0) {
      box.replaceChildren(el("div", "empty", "Nothing yet. Turn on Live Captions in the meeting and the words appear here."));
      return;
    }
    box.replaceChildren(...rows.map(row));
    if (stick) box.scrollTop = box.scrollHeight;
    $("jump").hidden = stick;
  }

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
  function clearCatchUp() {
    catchFor = null;
    const out = $("catch-out");
    out.hidden = true;
    out.className = "catch-out";
    out.replaceChildren();
  }

  function render() {
    if (!state) return;
    const { live } = state;
    if (catchFor !== null && (!live.recording || live.startTime !== catchFor)) clearCatchUp();
    document.documentElement.dataset.theme = state.dark ? "dark" : "light";
    $("btn-pin").setAttribute("aria-pressed", String(state.pinned));
    $("btn-pin").title = state.pinned ? "Unpin the panel" : "Pin the panel";
    const saved = !live.recording && live.rows.length > 0 && Boolean(live.folder);
    $("state").textContent = live.recording ? "Recording" : saved ? "Saved" : "Idle";
    $("state").dataset.state = live.recording ? "recording" : saved ? "saved" : "idle";
    $("btn-toggle").textContent = live.recording ? "Stop recording" : "Start recording";
    if (!$("catch-out").classList.contains("busy")) $("btn-catchup").disabled = !live.recording;
    if ($("pull-out").textContent !== "Reading the chat...") $("btn-pull").disabled = !live.recording;
    $("btn-toggle").dataset.recording = String(live.recording);
    $("title").textContent = live.title;
    $("saved").hidden = !saved;
    const sum = live.summary ?? { phase: "idle" };
    $("saved-text").textContent = !saved ? "" : sum.phase === "running" ? "Saved. Summarizing..." : sum.phase === "done" ? "Saved. Summary ready." : sum.phase === "failed" ? `Saved. Summary failed: ${sum.error || "see the log"}` : "Saved.";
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
    const hint = $("hint");
    hint.hidden = !(live.recording && live.audio);
    hint.textContent = "Audio starts at once only if Teams was loaded with audio on; otherwise reload the Teams page (Ctrl+R).";
  }

  // The monitor dropdowns: the keywords, then one entry per real display; a value set by hand in the settings file is kept as an extra entry.
  function renderMonitors(m) {
    if (!m) return;
    for (const [id, key, keywords] of [["snap-picker-monitor", "pickerMonitor", [["primary", "Primary monitor"], ["cursor", "Monitor under the cursor"], ["teams", "Monitor with Teams"]]], ["snap-capture-monitor", "captureMonitor", [["teams", "Monitor with Teams"], ["primary", "Primary monitor"], ["cursor", "Monitor under the cursor"]]]]) {
      const select = $(id);
      if (document.activeElement === select) continue;
      const options = [...keywords, ...m.displays.map((d) => [d.value, d.label])];
      if (!options.some(([v]) => v === m[key])) options.push([m[key], m[key]]);
      select.replaceChildren(...options.map(([value, label]) => Object.assign(el("option", "", label), { value })));
      select.value = m[key];
    }
  }
  for (const [id, key] of [["snap-picker-monitor", "pickerMonitor"], ["snap-capture-monitor", "captureMonitor"]]) {
    $(id).addEventListener("change", async (e) => {
      if (!(await api.setOption(key, e.target.value))) renderMonitors(state?.monitors);
    });
  }

  // ── Controls ───────────────────────────────────────────────────────────────
  for (const [id, key] of [["opt-screenshots", "screenshots"], ["opt-audio", "audio"], ["opt-chat", "captureMeetingChat"], ["opt-auto", "autoStartOnMeeting"]]) {
    $(id).addEventListener("change", async (e) => {
      const ok = await api.setOption(key, e.target.checked);
      if (!ok) e.target.checked = !e.target.checked;
    });
  }
  $("opt-interval").addEventListener("change", async (e) => {
    const value = Number(e.target.value);
    if (!Number.isInteger(value) || value < 1 || value > 3600 || !(await api.setOption("screenshotIntervalSec", value))) e.target.value = state?.live.screenshotIntervalSec ?? 5;
  });
  $("btn-toggle").addEventListener("click", () => api.toggle());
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
