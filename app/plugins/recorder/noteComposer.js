"use strict";

// "Add note": the box where the user types a note (Markdown) to put into a transcript, now or at a chosen time. Plain script shared by
// the CSP-locked live panel (inline in the panel) and the viewer (inside a dialog): <script src="../noteComposer.js">. All DOM is built
// with createElement and textContent; the preview is rendered by window.MiniMarkdown (DOM only), never with innerHTML. The main process
// checks the text, the author and the time again; this only gives quick feedback.
(function (root) {
  const MAX_CHARS = 8000;
  const SLACK_MS = 5000;
  const AUTHOR_KEY = "teamsii.recorder.noteAuthor";

  /** "05:30" or "1:05:30" as milliseconds; anything else is NaN. */
  function parseClock(value) {
    const m = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]?\d)$/.exec(String(value ?? "").trim());
    return m ? ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 : Number.NaN;
  }

  /** 125000 -> "02:05", 3725000 -> "1:02:05". */
  function formatClock(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const pad = (n) => String(n).padStart(2, "0");
    const h = Math.floor(s / 3600);
    return h > 0 ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  }

  /** The reason `ms` cannot be the time of a note when `maxMs` has been recorded (null: unknown), or "". */
  function timeProblem(ms, maxMs) {
    if (!Number.isFinite(ms)) return "Type the time as mm:ss or h:mm:ss.";
    if (Number.isFinite(maxMs) && ms > maxMs + SLACK_MS) return `That is later than the recording (${formatClock(maxMs)}).`;
    return "";
  }

  /** The reason `text` cannot be a note, or "". */
  function textProblem(text) {
    const t = String(text ?? "").trim();
    if (!t) return "Type a note first.";
    if (t.length > MAX_CHARS) return `The note is longer than ${MAX_CHARS} characters.`;
    return "";
  }

  const store = {
    get() {
      try {
        return root.localStorage?.getItem(AUTHOR_KEY) ?? "";
      } catch {
        return "";
      }
    },
    set(value) {
      try {
        root.localStorage?.setItem(AUTHOR_KEY, value);
      } catch {
        // storage is blocked: the label is simply not remembered
      }
    },
  };

  /**
   * Build the composer into `host`.
   * @param {object} o
   * @param {Element} o.host
   * @param {boolean} o.live - true: a running recording (choices Now and At); false: any recording (the time field only, starting at the playhead)
   * @param {(req: {text: string, author: string, at?: number}) => Promise<{ok: boolean, error?: string}>} o.add - sends the note; `at` is ms, left out for Now
   * @param {() => number} o.getMaxMs - ms recorded so far (live) or the length of the recording; NaN when unknown
   * @param {() => number} [o.getDefaultMs] - where the time field starts (the playhead)
   * @param {() => string} [o.getAuthor] - the configured label
   * @param {(res: object) => void} [o.onAdded]
   * @param {() => void} [o.onCancel]
   */
  function create({ host, live, add, getMaxMs, getDefaultMs = () => 0, getAuthor = () => "Note", onAdded = () => {}, onCancel = () => {} }) {
    const doc = host.ownerDocument;
    const el = (tag, className, text) => {
      const e = doc.createElement(tag);
      if (className) e.className = className;
      if (text != null) e.textContent = text;
      return e;
    };
    const box = el("div", "nc");
    const ta = el("textarea", "nc-text");
    ta.rows = 4;
    ta.placeholder = "Type a note. Markdown works: **bold**, - lists, `code`, [links](https://...).";
    ta.setAttribute("aria-label", "Note text (Markdown). Ctrl+Enter adds the note, Escape cancels.");
    const preview = el("div", "nc-preview");
    preview.hidden = true;
    preview.setAttribute("aria-label", "Preview of the note");
    const tools = el("div", "nc-row");
    const previewBtn = el("button", "nc-btn", "Preview");
    previewBtn.type = "button";
    previewBtn.setAttribute("aria-pressed", "false");
    const counter = el("span", "nc-count");
    counter.setAttribute("aria-live", "polite");
    tools.append(previewBtn, counter);

    const author = el("input", "nc-author");
    author.type = "text";
    author.maxLength = 60;
    author.setAttribute("aria-label", "Label for the note");
    const authorRow = el("label", "nc-field");
    authorRow.append(el("span", null, "Label"), author);

    const timeRow = el("div", "nc-row nc-time");
    const group = `nc-time-${Math.random().toString(36).slice(2, 8)}`;
    const radio = (value, label) => {
      const l = el("label", "nc-radio");
      const r = el("input");
      r.type = "radio";
      r.name = group;
      r.value = value;
      l.append(r, el("span", null, label));
      return { l, r };
    };
    const now = radio("now", "Now");
    const at = radio("at", live ? "At" : "At time");
    const clock = el("input", "nc-clock");
    clock.type = "text";
    clock.size = 8;
    clock.placeholder = "mm:ss";
    clock.setAttribute("aria-label", "Time of the note in the recording (mm:ss or h:mm:ss)");
    if (live) timeRow.append(now.l);
    timeRow.append(at.l, clock);

    const err = el("div", "nc-err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    const actions = el("div", "nc-row nc-actions");
    const addBtn = el("button", "nc-btn nc-primary", "Add note");
    addBtn.type = "button";
    const cancelBtn = el("button", "nc-btn", "Cancel");
    cancelBtn.type = "button";
    actions.append(addBtn, cancelBtn, el("span", "nc-hint", "Ctrl+Enter adds"));
    box.append(ta, preview, tools, authorRow, timeRow, err, actions);
    host.append(box);

    let busy = false;
    const showError = (message) => {
      err.textContent = message;
      err.hidden = !message;
    };
    const paintCount = () => {
      const n = ta.value.trim().length;
      counter.textContent = `${n} / ${MAX_CHARS}`;
      counter.classList.toggle("nc-over", n > MAX_CHARS);
    };
    const syncTime = () => {
      clock.disabled = live && now.r.checked;
    };
    const showPreview = (on) => {
      previewBtn.setAttribute("aria-pressed", String(on));
      previewBtn.textContent = on ? "Edit" : "Preview";
      ta.hidden = on;
      preview.hidden = !on;
      if (!on) return ta.focus();
      if (!ta.value.trim()) preview.replaceChildren(el("em", null, "Nothing to preview."));
      else if (root.MiniMarkdown) root.MiniMarkdown.render(preview, ta.value, doc);
      else preview.textContent = ta.value;
    };
    const reset = () => {
      ta.value = "";
      showError("");
      showPreview(false);
      paintCount();
      author.value = store.get() || getAuthor() || "Note";
      if (live) now.r.checked = true;
      else at.r.checked = true;
      clock.value = live ? "" : formatClock(getDefaultMs());
      syncTime();
    };

    async function submit() {
      if (busy) return;
      const bad = textProblem(ta.value);
      if (bad) return showError(bad);
      const req = { text: ta.value, author: author.value.trim() || getAuthor() || "Note" };
      if (!(live && now.r.checked)) {
        const ms = parseClock(clock.value);
        const problem = timeProblem(ms, getMaxMs());
        if (problem) return showError(problem);
        req.at = ms;
      }
      busy = true;
      addBtn.disabled = true;
      showError("");
      let res;
      try {
        res = await add(req);
      } catch {
        res = { ok: false, error: "Could not add the note." };
      }
      busy = false;
      addBtn.disabled = false;
      if (!res?.ok) return showError(String(res?.error || "Could not add the note."));
      if (author.value.trim()) store.set(author.value.trim());
      onAdded(res);
    }

    ta.addEventListener("input", paintCount);
    ta.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submit();
      }
    });
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation(); // closes the composer, not the panel or the dialog around it
      onCancel();
    });
    previewBtn.addEventListener("click", () => showPreview(preview.hidden));
    addBtn.addEventListener("click", submit);
    cancelBtn.addEventListener("click", () => onCancel());
    now.r.addEventListener("change", syncTime);
    at.r.addEventListener("change", () => {
      if (!clock.value) clock.value = formatClock(getMaxMs());
      syncTime();
      clock.focus();
    });
    clock.addEventListener("input", () => {
      if (live) at.r.checked = true;
    });

    reset();
    return {
      el: box,
      /** Show the composer empty and ready; the time field starts at getDefaultMs() (the viewer's playhead). */
      open() {
        reset();
        ta.focus();
      },
      reset,
      focus: () => ta.focus(),
    };
  }

  const api = { create, parseClock, formatClock, timeProblem, textProblem, MAX_CHARS, SLACK_MS, AUTHOR_KEY };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NoteComposer = api;
})(typeof window === "undefined" ? globalThis : window);
