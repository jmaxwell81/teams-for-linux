"use strict";

// "Names & terms": the dialog that lists, adds, edits and deletes the saved names and terms, and the small "Save as" prompt
// shown after an edit. Plain script shared by the CSP-locked live panel and viewer (<script src="../vocabDialog.js">); all DOM
// is built with textContent. `call(op, req)` is each page's bridge to RecorderManager.vocabulary and answers { ok, error?, entries }.
(function (root) {
  const el = (tag, className, text) => {
    const e = root.document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  };

  const describe = (e) => (e.kind === "term" ? e.term : `${e.from} → ${e.to}${e.wholeWord ? "" : " (inside words)"}${e.caseSensitive ? " (match case)" : ""}`);

  function init({ call }) {
    let dialog = null;
    let entries = [];
    let editingId = null;
    let opener = null;

    const field = (label, input) => {
      const l = el("label", "vd-field");
      l.append(el("span", null, label), input);
      return l;
    };
    const check = (label) => {
      const l = el("label", "vd-check");
      const box = el("input");
      box.type = "checkbox";
      l.append(box, el("span", null, label));
      return { l, box };
    };

    function build() {
      const d = el("div", "vd-overlay");
      d.hidden = true;
      const box = el("div", "vd-box");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.setAttribute("aria-label", "Names and terms");
      box.tabIndex = -1;
      const head = el("div", "vd-head");
      head.append(el("h2", null, "Names & terms"));
      const close = el("button", "vd-btn", "Close");
      close.type = "button";
      close.addEventListener("click", hide);
      head.append(close);
      const hint = el("p", "vd-hint", "A replacement fixes a word the captions get wrong. A name or term is a spelling to keep: a near miss of it (one letter off, 5+ letters) is fixed and the summary uses it. Applied to new captions as they are recorded; existing lines stay as they are.");
      const note = el("p", "vd-off", "Names and terms are turned off (recorder.vocabulary.enabled).");
      note.hidden = true;
      const list = el("ul", "vd-list");
      list.setAttribute("aria-label", "Saved names and terms");

      const form = el("div", "vd-form");
      const kind = el("select");
      for (const [v, t] of [["rule", "Replace a word"], ["term", "Name or term"]]) {
        const o = el("option", null, t);
        o.value = v;
        kind.append(o);
      }
      const from = el("input");
      from.maxLength = 200;
      const to = el("input");
      to.maxLength = 200;
      const whole = check("Whole word only");
      whole.box.checked = true;
      const matchCase = check("Match case");
      const err = el("div", "vd-err");
      err.setAttribute("role", "alert");
      err.hidden = true;
      const save = el("button", "vd-btn primary", "Add");
      save.type = "button";
      const cancel = el("button", "vd-btn", "Cancel edit");
      cancel.type = "button";
      cancel.hidden = true;
      const fromField = field("Heard as", from);
      const toField = field("Write as", to);
      const opts = el("div", "vd-opts");
      opts.append(whole.l, matchCase.l);
      const buttons = el("div", "vd-row");
      buttons.append(save, cancel);
      form.append(field("Type", kind), fromField, toField, opts, err, buttons);

      const bulk = el("details", "vd-bulk");
      bulk.append(el("summary", null, "Add many at once"));
      const ta = el("textarea");
      ta.rows = 5;
      ta.placeholder = "One per line:\nMcmullen => McMullen\nKubernetes";
      ta.setAttribute("aria-label", "Names and terms, one per line: wrong => right, or just a term");
      const addBulk = el("button", "vd-btn", "Add lines");
      addBulk.type = "button";
      const bulkOut = el("span", "vd-hint");
      bulkOut.setAttribute("role", "status");
      bulk.append(ta, addBulk, bulkOut);

      box.append(head, hint, note, list, form, bulk);
      d.append(box);
      d.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          hide();
        }
      });
      d.addEventListener("mousedown", (e) => {
        if (e.target === d) hide();
      });
      root.document.body.append(d);

      const sync = () => {
        const rule = kind.value === "rule";
        fromField.querySelector("span").textContent = rule ? "Heard as" : "Name or term";
        toField.hidden = !rule;
        opts.hidden = !rule;
      };
      kind.addEventListener("change", sync);

      const reset = () => {
        editingId = null;
        from.value = to.value = "";
        whole.box.checked = true;
        matchCase.box.checked = false;
        kind.disabled = false;
        save.textContent = "Add";
        cancel.hidden = true;
        err.hidden = true;
        sync();
      };
      cancel.addEventListener("click", reset);

      const draw = (res) => {
        entries = res?.entries ?? [];
        note.hidden = res?.enabled !== false;
        list.replaceChildren();
        if (entries.length === 0) list.append(el("li", "vd-empty", "Nothing saved yet."));
        for (const e of entries) {
          const li = el("li", "vd-item");
          li.append(el("span", "vd-text", describe(e)));
          const edit = el("button", "vd-btn", "Edit");
          edit.type = "button";
          edit.setAttribute("aria-label", `Edit ${describe(e)}`);
          edit.addEventListener("click", () => {
            editingId = e.id;
            kind.value = e.kind;
            kind.disabled = true;
            from.value = e.kind === "term" ? e.term : e.from;
            to.value = e.to ?? "";
            whole.box.checked = e.wholeWord !== false;
            matchCase.box.checked = e.caseSensitive === true;
            save.textContent = "Save";
            cancel.hidden = false;
            sync();
            from.focus();
          });
          const del = el("button", "vd-btn", "Delete");
          del.type = "button";
          del.setAttribute("aria-label", `Delete ${describe(e)}`);
          del.addEventListener("click", async () => {
            draw(await call("remove", { id: e.id }).catch(() => null));
            if (editingId === e.id) reset();
          });
          li.append(edit, del);
          list.append(li);
        }
      };

      save.addEventListener("click", async () => {
        const entry = kind.value === "term" ? { term: from.value } : { from: from.value, to: to.value, wholeWord: whole.box.checked, caseSensitive: matchCase.box.checked };
        const res = await call(editingId ? "update" : "add", { id: editingId, entry }).catch(() => ({ ok: false, error: "Could not save." }));
        if (!res?.ok) {
          err.textContent = res?.error || "Could not save.";
          err.hidden = false;
          return;
        }
        draw(res);
        reset();
        from.focus();
      });
      addBulk.addEventListener("click", async () => {
        const res = await call("bulk", { text: ta.value }).catch(() => null);
        if (!res?.ok) {
          bulkOut.textContent = "Could not add them.";
          return;
        }
        draw(res);
        ta.value = "";
        bulkOut.textContent = `Added ${res.added}${res.skipped ? `, skipped ${res.skipped}` : ""}.`;
      });
      dialog = { overlay: d, box, draw, reset, focus: () => from.focus() };
    }

    function hide() {
      if (!dialog) return;
      dialog.overlay.hidden = true;
      dialog.reset();
      opener?.focus?.();
    }

    async function open() {
      opener = root.document.activeElement;
      if (!dialog) build();
      dialog.overlay.hidden = false;
      dialog.draw(await call("list", {}).catch(() => null));
      dialog.focus();
    }

    // ── "Save as" prompt after an edit ──────────────────────────────────────
    let toast = null;
    let timer = null;

    function dismiss() {
      clearTimeout(timer);
      toast?.remove();
      toast = null;
    }

    /** @param {{from: string, to: string}[]} suggestions - what the edit changed (RecorderManager.editEntry); nothing is shown for none */
    function offer(suggestions) {
      dismiss();
      const list = Array.isArray(suggestions) ? suggestions.slice(0, 3) : [];
      if (list.length === 0) return;
      toast = el("div", "vd-toast");
      toast.setAttribute("role", "status");
      for (const s of list) {
        const row = el("div", "vd-toast-row");
        row.append(el("span", "vd-text", `Save “${s.from} → ${s.to}”?`));
        const save = (label, entry, title) => {
          const b = el("button", "vd-btn", label);
          b.type = "button";
          b.title = title;
          b.addEventListener("click", async () => {
            b.disabled = true;
            const res = await call("add", { entry }).catch(() => null);
            row.replaceChildren(el("span", "vd-text", res?.ok ? "Saved." : res?.error || "Could not save."));
            if (!toast?.querySelector("button")) timer = setTimeout(dismiss, 2500);
          });
          return b;
        };
        row.append(save("Replacement", { from: s.from, to: s.to }, `Always change “${s.from}” to “${s.to}” in new captions`), save("Name or term", { term: s.to }, `Keep “${s.to}” as a known spelling`));
        toast.append(row);
      }
      const x = el("button", "vd-btn", "Not now");
      x.type = "button";
      x.addEventListener("click", dismiss);
      toast.append(x);
      root.document.body.append(toast);
      timer = setTimeout(dismiss, 20000);
    }

    return { open, offer };
  }

  root.VocabDialog = { init, describe };
  if (typeof module !== "undefined" && module.exports) module.exports = { describe };
})(typeof window === "undefined" ? globalThis : window);
