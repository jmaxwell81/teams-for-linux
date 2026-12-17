"use strict";

// Recording viewer, library: search across recordings and the recording list shown when none is open.
// Loaded by viewer.html before viewer.js; shares state through window.ViewerCommon.
(function () {
  const { S, $, el, fns } = window.ViewerCommon;
  // ── Search across recordings ──────────────────────────────────────────────
  let searchTimer = null;
  // Text search: the titles, attendees and dates of recordings plus every transcript line that contains the words.
  function runTextSearch(box, q, note) {
    Promise.all([window.recorderViewer.list(q, 0), window.recorderViewer.search(q)]).then(([listed, found]) => {
      box.replaceChildren();
      if (note) box.append(el("div", "note", note));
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

  async function runGlobalSearch() {
    const box = $("global-results");
    const q = $("global-search").value.trim();
    if (q.length < 2) {
      box.hidden = true;
      return;
    }
    if (fns.meaning.mode() === "meaning") {
      const res = await fns.meaning.run(box, q);
      if (res.ok) return;
      runTextSearch(box, q, res.note);
      return;
    }
    runTextSearch(box, q);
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

  // ── Ask your meetings ─────────────────────────────────────────────────────
  // Two boxes share this code: the library's (all recordings, ids ask-*) and the open recording's (that recording only, ids rec-ask-*).
  // The answer is markdown; the numbered list below it opens the recording (or scrolls this transcript) at the cited row.
  function showAsk(prefix, scope, res) {
    const answer = $(`${prefix}-answer`);
    const list = $(`${prefix}-sources`);
    answer.replaceChildren();
    list.replaceChildren();
    $(`${prefix}-result`).hidden = false;
    answer.classList.toggle("ask-error", !res.ok);
    if (!res.ok) {
      answer.textContent = res.error || "Could not answer.";
      return;
    }
    window.MiniMarkdown.render(answer, res.answer);
    for (const s of res.sources) {
      const item = el("li", "ask-source");
      item.value = s.n;
      item.tabIndex = 0;
      const where = [s.kind === "chat" ? "chat" : s.source === "summary" || s.source === "notes" || s.source === "brief" || s.source === "ocr" ? s.source : "", s.time].filter(Boolean).join(" ");
      const head = el("div", "ask-source-head");
      head.append(el("span", "lib-title", s.title), el("span", "lib-date", [dateLabel(s.date), where].filter(Boolean).join(" · ")));
      item.append(head, el("div", "lib-sub-line", s.snippet));
      const open = () => {
        if (scope === "open") {
          // This recording is already open: scroll to the row, or show the summary / notes block the text came from.
          const row = Number.isInteger(s.index) ? window.ViewerCommon.S.entryEls[s.index] : null;
          if (row) {
            window.ViewerCommon.fns.setActive(s.index);
            row.classList.add("flash");
            row.scrollIntoView({ block: "center" });
          } else {
            const block = $(s.source === "notes" ? "notes-block" : s.source === "brief" ? "brief-block" : "summary-block");
            if (!block.hidden) (block.open = true), block.scrollIntoView();
          }
        } else window.recorderViewer.open(s.dir, s.index ?? undefined);
      };
      item.addEventListener("click", open);
      item.addEventListener("keydown", (e) => e.key === "Enter" && open());
      list.append(item);
    }
  }

  function initAsk(prefix, scope) {
    const form = $(prefix === "ask" ? "ask" : "rec-ask");
    const input = $(`${prefix}-input`);
    const setBusy = (busy) => {
      $(`${prefix}-go`).disabled = busy;
      $(`${prefix}-cancel`).hidden = !busy;
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      setBusy(true);
      $(`${prefix}-sources`).replaceChildren();
      $(`${prefix}-result`).hidden = false;
      $(`${prefix}-answer`).classList.remove("ask-error");
      $(`${prefix}-answer`).textContent = "Searching your recordings and asking the model…";
      const res = await window.recorderViewer.ask(q, scope).catch(() => ({ ok: false, error: "Could not answer." }));
      if (res.canceled) {
        setBusy(false); // a newer question (from the other box) or Cancel took over: this box is free again
        return;
      }
      showAsk(prefix, scope, res);
      setBusy(false);
    });
    $(`${prefix}-cancel`).addEventListener("click", () => {
      window.recorderViewer.cancelAsk();
      setBusy(false);
      $(`${prefix}-answer`).textContent = "Canceled.";
    });
  }

  async function loadLibrary() {
    const q = $("lib-filter").value.trim();
    const list = $("lib-list");
    const { items, limit, ask } = await window.recorderViewer.list(q, Number($("lib-count").value));
    $("ask").hidden = ask !== true;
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
        const open = () => window.recorderViewer.open(hit.dir, hit.index ?? undefined);
        item.addEventListener("click", open);
        item.addEventListener("keydown", (e) => e.key === "Enter" && open());
        hitsBox.append(item);
      }
    }
    return limit;
  }

  function initLibrary() {
    $("title").textContent = "Meeting recordings";
    $("btn-open-items").hidden = false;
    fns.reloadLibrary = loadLibrary;
    if (S.data?.view === "open-items") fns.showOpenItems?.();
    $("lib-filter").addEventListener("input", () => {
      clearTimeout(libTimer);
      libTimer = setTimeout(loadLibrary, 200);
    });
    $("lib-count").addEventListener("change", loadLibrary);
    initAsk("ask", "all");
    loadLibrary().then((limit) => {
      const sel = $("lib-count");
      if (![...sel.options].some((o) => Number(o.value) === limit)) sel.add(new Option(String(limit), String(limit)), 0);
      sel.value = String(limit);
      if (Number($("lib-count").value) !== limit) loadLibrary();
    });
    $("lib-filter").focus();
  }

  $("global-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runGlobalSearch, 250);
  });
  fns.initLibrary = initLibrary;
  fns.initRecordingAsk = () => initAsk("rec-ask", "open");
})();
